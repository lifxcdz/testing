'use strict';
// Verifikasi faktor kedua (TOTP / kode pemulihan) untuk login dan aksi sensitif.
const fb = require('./firebase');
const totp = require('./totp');
const { decrypt } = require('./crypto');
const { sha256, safeEq } = require('./crypto');
const { HttpError, bad } = require('./errors');

const userRef = (uid) => fb.db().collection('users').doc(uid);

async function getUserDoc(uid) {
  const s = await userRef(uid).get();
  return s.exists ? s.data() : null;
}

const recoveryHash = (code) => sha256(String(code).toLowerCase().replace(/[^a-z0-9]/g, ''));

// Mengembalikan true bila valid (dan mencatat langkah TOTP / menghabiskan kode pemulihan).
async function checkSecondFactor(uid, { code, recoveryCode } = {}) {
  const u = await getUserDoc(uid);
  const sec = u && u.security;
  if (!sec || !sec.totpEnabled) return true;
  if (recoveryCode) {
    const h = recoveryHash(recoveryCode);
    const list = sec.recoveryHashes || [];
    const idx = list.findIndex((x) => safeEq(x, h));
    if (idx < 0) return false;
    const rest = list.filter((_, i) => i !== idx);
    await userRef(uid).update({ 'security.recoveryHashes': rest });
    return true;
  }
  if (!code) return false;
  const secret = decrypt(sec.totpSecretEnc, uid);
  const step = totp.verify(secret, code);
  if (step == null) return false;
  if (sec.lastTotpStep && step <= sec.lastTotpStep) return false; // cegah pemakaian ulang kode yang sama
  await userRef(uid).update({ 'security.lastTotpStep': step });
  return true;
}

// Untuk aksi sensitif: bila 2FA aktif, wajib menyertakan kode yang benar.
async function requireSecondFactor(ctx, body = ctx.body) {
  const u = await getUserDoc(ctx.user.uid);
  if (!u || !u.security || !u.security.totpEnabled) return;
  if (!body.code && !body.recoveryCode) {
    throw new HttpError(403, 'second_factor_required', 'Masukkan kode autentikator 6 digit untuk melanjutkan');
  }
  const ok = await checkSecondFactor(ctx.user.uid, body);
  if (!ok) throw new HttpError(403, 'second_factor_invalid', 'Kode autentikator tidak valid atau sudah dipakai');
}

module.exports = { getUserDoc, userRef, checkSecondFactor, requireSecondFactor, recoveryHash };
