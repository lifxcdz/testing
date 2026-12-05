'use strict';
// Akun, sesi, dan autentikasi dua langkah (TOTP).
const fb = require('../lib/firebase');
const env = require('../lib/env');
const audit = require('../lib/audit');
const totp = require('../lib/totp');
const limits = require('../lib/limits');
const { randomId, randomHex, encrypt, decrypt } = require('../lib/crypto');
const { bad, forbidden, HttpError } = require('../lib/errors');
const { dropSession, getSession } = require('../lib/auth');
const { userRef, getUserDoc, checkSecondFactor, requireSecondFactor, recoveryHash } = require('../lib/twofactor');
const storage = require('../lib/storage');

function pubUser(u, user) {
  const sec = (u && u.security) || {};
  return {
    uid: user.uid, email: user.email, emailVerified: user.emailVerified, name: (u && u.displayName) || user.name || '',
    createdAt: u && u.createdAt, twoFactorEnabled: !!sec.totpEnabled, recoveryCodesLeft: (sec.recoveryHashes || []).length,
  };
}

function newRecoveryCodes() {
  const codes = [];
  for (let i = 0; i < 8; i++) { const h = randomHex(5); codes.push(`${h.slice(0, 5)}-${h.slice(5)}`); }
  return codes;
}

module.exports = (api) => {
  // Membuat sesi server setelah login Firebase. Bila 2FA aktif, sesi menunggu verifikasi.
  api.post('/session', { auth: 'token', allowUnverified: true }, async (ctx) => {
    const { uid } = ctx.user;
    limits.enforce('sess:' + ctx.ip, 40, 600000, 'Terlalu banyak percobaan login');
    let u = await getUserDoc(uid);
    if (!u) {
      u = { email: ctx.user.email, displayName: ctx.user.name || '', createdAt: Date.now(), security: { totpEnabled: false } };
      await userRef(uid).set(u);
    }
    const sid = randomId(24);
    const need2fa = !!(u.security && u.security.totpEnabled);
    const ua = String(ctx.req.headers['user-agent'] || '').slice(0, 200);
    await fb.db().collection('sessions').doc(sid).set({
      uid, createdAt: Date.now(), lastSeenAt: Date.now(), expiresAt: Date.now() + env.sessionMaxMs(),
      verified2fa: !need2fa, revoked: false, ip: ctx.ip, ua,
    });
    await audit.log({ ...ctx, user: { ...ctx.user, via: 'session' } }, 'auth.login', { twoFactor: need2fa });
    return { sessionId: sid, twoFactorRequired: need2fa, user: pubUser(u, ctx.user) };
  });

  api.post('/session/verify-2fa', { auth: 'user', allow2faPending: true, allowUnverified: true }, async (ctx) => {
    limits.enforce('2fa:' + ctx.user.uid, 8, 600000, 'Terlalu banyak percobaan kode. Tunggu beberapa menit.');
    const ok = await checkSecondFactor(ctx.user.uid, ctx.body);
    if (!ok) throw new HttpError(403, 'second_factor_invalid', 'Kode tidak valid atau sudah dipakai');
    await fb.db().collection('sessions').doc(ctx.user.sessionId).update({ verified2fa: true });
    dropSession(ctx.user.sessionId);
    await audit.log(ctx, 'auth.2fa_verified', { recovery: !!ctx.body.recoveryCode });
    return { ok: true };
  });

  api.post('/session/logout', { auth: 'user', allow2faPending: true, allowUnverified: true }, async (ctx) => {
    await fb.db().collection('sessions').doc(ctx.user.sessionId).update({ revoked: true });
    dropSession(ctx.user.sessionId);
    await audit.log(ctx, 'auth.logout');
    return { ok: true };
  });

  api.get('/me', { auth: 'user', allow2faPending: true, allowUnverified: true }, async (ctx) => {
    const u = await getUserDoc(ctx.user.uid);
    return { user: pubUser(u, ctx.user) };
  });

  api.patch('/me', { auth: 'user' }, async (ctx) => {
    const name = String(ctx.body.displayName || '').trim().slice(0, 80);
    if (!name) throw bad('invalid_name', 'Nama tidak boleh kosong');
    await userRef(ctx.user.uid).update({ displayName: name });
    try { await fb.auth().updateUser(ctx.user.uid, { displayName: name }); } catch (e) { /* abaikan */ }
    await audit.log(ctx, 'account.update', { displayName: name });
    return { ok: true };
  });

  // ---------- sesi aktif ----------
  api.get('/sessions', { auth: 'user' }, async (ctx) => {
    const snap = await fb.db().collection('sessions').where('uid', '==', ctx.user.uid).get();
    const list = [];
    snap.forEach((d) => {
      const s = d.data();
      if (s.revoked || Date.now() > s.expiresAt) return;
      list.push({ id: d.id, current: d.id === ctx.user.sessionId, createdAt: s.createdAt, lastSeenAt: s.lastSeenAt, ip: s.ip, ua: s.ua, verified: s.verified2fa });
    });
    list.sort((a, b) => b.lastSeenAt - a.lastSeenAt);
    return { sessions: list };
  });

  api.del('/sessions/:id', { auth: 'user' }, async (ctx) => {
    const s = await getSession(ctx.params.id);
    if (!s || s.uid !== ctx.user.uid) throw new HttpError(404, 'not_found', 'Sesi tidak ditemukan');
    await fb.db().collection('sessions').doc(ctx.params.id).update({ revoked: true });
    dropSession(ctx.params.id);
    await audit.log(ctx, 'session.revoke', { id: ctx.params.id.slice(0, 6) });
    return { ok: true };
  });

  api.post('/sessions/revoke-others', { auth: 'user' }, async (ctx) => {
    const snap = await fb.db().collection('sessions').where('uid', '==', ctx.user.uid).get();
    const batch = fb.db().batch();
    let n = 0;
    snap.forEach((d) => {
      if (d.id !== ctx.user.sessionId && !d.data().revoked) { batch.update(d.ref, { revoked: true }); dropSession(d.id); n++; }
    });
    if (n) await batch.commit();
    await audit.log(ctx, 'session.revoke_others', { count: n });
    return { revoked: n };
  });

  // ---------- 2FA ----------
  api.post('/2fa/setup', { auth: 'user' }, async (ctx) => {
    const u = await getUserDoc(ctx.user.uid);
    if (u && u.security && u.security.totpEnabled) throw bad('already_enabled', '2FA sudah aktif');
    const secret = totp.generateSecret();
    await userRef(ctx.user.uid).update({ 'security.pendingSecretEnc': encrypt(secret, ctx.user.uid), 'security.pendingAt': Date.now() });
    return { secret, otpauthUrl: totp.otpauthUrl({ secret, account: ctx.user.email || ctx.user.uid }) };
  });

  api.post('/2fa/enable', { auth: 'user' }, async (ctx) => {
    limits.enforce('2faen:' + ctx.user.uid, 10, 600000);
    const u = await getUserDoc(ctx.user.uid);
    const sec = (u && u.security) || {};
    if (sec.totpEnabled) throw bad('already_enabled', '2FA sudah aktif');
    if (!sec.pendingSecretEnc || Date.now() - (sec.pendingAt || 0) > 15 * 60000) throw bad('no_pending_setup', 'Mulai ulang pengaturan 2FA');
    const secret = decrypt(sec.pendingSecretEnc, ctx.user.uid);
    const step = totp.verify(secret, ctx.body.code);
    if (step == null) throw new HttpError(403, 'second_factor_invalid', 'Kode tidak cocok. Periksa jam perangkat Anda lalu coba lagi.');
    const codes = newRecoveryCodes();
    await userRef(ctx.user.uid).update({
      'security.totpEnabled': true, 'security.totpSecretEnc': encrypt(secret, ctx.user.uid), 'security.lastTotpStep': step,
      'security.recoveryHashes': codes.map(recoveryHash), 'security.pendingSecretEnc': fb.del(), 'security.pendingAt': fb.del(),
    });
    await audit.log(ctx, 'auth.2fa_enabled');
    return { recoveryCodes: codes };
  });

  api.post('/2fa/disable', { auth: 'user' }, async (ctx) => {
    limits.enforce('2fadis:' + ctx.user.uid, 10, 600000);
    await requireSecondFactor(ctx);
    await userRef(ctx.user.uid).update({
      'security.totpEnabled': false, 'security.totpSecretEnc': fb.del(), 'security.recoveryHashes': fb.del(), 'security.lastTotpStep': fb.del(),
    });
    await audit.log(ctx, 'auth.2fa_disabled');
    return { ok: true };
  });

  api.post('/2fa/recovery-codes', { auth: 'user' }, async (ctx) => {
    limits.enforce('2farc:' + ctx.user.uid, 10, 600000);
    const u = await getUserDoc(ctx.user.uid);
    if (!u || !u.security || !u.security.totpEnabled) throw bad('not_enabled', '2FA belum aktif');
    await requireSecondFactor(ctx);
    const codes = newRecoveryCodes();
    await userRef(ctx.user.uid).update({ 'security.recoveryHashes': codes.map(recoveryHash) });
    await audit.log(ctx, 'auth.recovery_regenerated');
    return { recoveryCodes: codes };
  });

  // ---------- hapus akun ----------
  api.post('/account/delete', { auth: 'user' }, async (ctx) => {
    if (ctx.body.confirm !== 'HAPUS AKUN') throw bad('confirm_required', 'Ketik "HAPUS AKUN" untuk konfirmasi');
    await requireSecondFactor(ctx);
    const owned = await fb.db().collection('sites').where(`members.${ctx.user.uid}`, '==', 'owner').get();
    for (const d of owned.docs) {
      const site = d.data();
      const others = Object.keys(site.members || {}).filter((u) => u !== ctx.user.uid);
      if (others.length) throw forbidden(`Website ${site.domain} masih memiliki anggota lain. Transfer atau hapus website terlebih dahulu.`, 'owns_shared_site');
    }
    const { deleteSiteData } = require('./sites');
    for (const d of owned.docs) await deleteSiteData(d.id);
    const sess = await fb.db().collection('sessions').where('uid', '==', ctx.user.uid).get();
    const keys = await fb.db().collection('apiKeys').where('uid', '==', ctx.user.uid).get();
    const batch = fb.db().batch();
    sess.forEach((d) => batch.delete(d.ref));
    keys.forEach((d) => batch.delete(d.ref));
    await batch.commit();
    await fb.db().recursiveDelete(userRef(ctx.user.uid));
    try { await fb.auth().deleteUser(ctx.user.uid); } catch (e) { /* abaikan */ }
    return { ok: true };
  });
};
