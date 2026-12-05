'use strict';
// Manajemen API key (read-only, dibatasi ke website tertentu). Hanya hash yang disimpan.
const fb = require('../lib/firebase');
const S = require('../lib/sites');
const audit = require('../lib/audit');
const { randomId, sha256 } = require('../lib/crypto');
const { bad, notFound } = require('../lib/errors');
const { requireSecondFactor } = require('../lib/twofactor');
const auth = require('../lib/auth');

const col = () => fb.db().collection('apiKeys');
const MAX_KEYS = 10;

module.exports = (api) => {
  api.get('/keys', async (ctx) => {
    if (ctx.user.via === 'apikey') throw bad('not_allowed', 'Tidak tersedia untuk API key');
    const snap = await col().where('uid', '==', ctx.user.uid).get();
    const keys = snap.docs.map((d) => {
      const k = d.data();
      return { id: d.id, name: k.name, prefix: `wck_${d.id}_…${k.last4}`, scopes: k.scopes, siteIds: k.siteIds, createdAt: k.createdAt, lastUsedAt: k.lastUsedAt || null, revoked: !!k.revoked };
    }).sort((a, b) => b.createdAt - a.createdAt);
    return { keys };
  });

  api.post('/keys', async (ctx) => {
    if (ctx.user.via === 'apikey') throw bad('not_allowed', 'Tidak tersedia untuk API key');
    const name = String(ctx.body.name || '').trim().slice(0, 60);
    if (!name) throw bad('invalid_name', 'Nama API key wajib diisi');
    const siteIds = Array.isArray(ctx.body.siteIds) ? ctx.body.siteIds.map(String) : [];
    if (!siteIds.length) throw bad('sites_required', 'Pilih minimal satu website untuk API key ini');
    for (const id of siteIds) await S.requireSite(ctx, id, 'viewer');
    await requireSecondFactor(ctx);
    const active = (await col().where('uid', '==', ctx.user.uid).get()).docs.filter((d) => !d.data().revoked);
    if (active.length >= MAX_KEYS) throw bad('key_limit', `Maksimum ${MAX_KEYS} API key aktif`);
    const id = randomId(8).replace(/[^A-Za-z0-9_-]/g, 'x').slice(0, 10).padEnd(10, 'k');
    const token = `wck_${id}_${randomId(24)}`;
    await col().doc(id).set({ uid: ctx.user.uid, name, hash: sha256(token), last4: token.slice(-4), scopes: ['read'], siteIds, createdAt: Date.now(), revoked: false });
    await audit.log(ctx, 'apikey.create', { name, id }, null);
    ctx.status = 201;
    return { id, name, token, note: 'Simpan token ini sekarang. Token tidak akan ditampilkan lagi.' };
  });

  api.del('/keys/:id', async (ctx) => {
    if (ctx.user.via === 'apikey') throw bad('not_allowed', 'Tidak tersedia untuk API key');
    const s = await col().doc(ctx.params.id).get();
    if (!s.exists || s.data().uid !== ctx.user.uid) throw notFound('API key tidak ditemukan');
    await s.ref.update({ revoked: true, revokedAt: Date.now() });
    auth.keyCacheDrop(ctx.params.id);
    await audit.log(ctx, 'apikey.revoke', { id: ctx.params.id }, null);
    return { ok: true };
  });
};
