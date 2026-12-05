'use strict';
// Backup & Restore: manual, riwayat, unduh (signed URL), restore dengan konfirmasi ketat.
const fb = require('../lib/firebase');
const S = require('../lib/sites');
const storage = require('../lib/storage');
const audit = require('../lib/audit');
const backup = require('../lib/backup');
const limits = require('../lib/limits');
const { requireSecondFactor } = require('../lib/twofactor');
const { bad, notFound, forbidden } = require('../lib/errors');

const col = (id) => fb.db().collection('sites').doc(id).collection('backups');

async function loadBackup(siteId, bid) {
  const s = await col(siteId).doc(String(bid)).get();
  if (!s.exists) throw notFound('Backup tidak ditemukan');
  return s.data();
}

module.exports = (api) => {
  api.get('/sites/:id/backups', async (ctx) => {
    const { site } = await S.requireSite(ctx, ctx.params.id);
    await backup.failStale(site.id);
    const snap = await col(site.id).orderBy('createdAt', 'desc').limit(100).get();
    const list = snap.docs.map((d) => d.data());
    return {
      backups: list,
      settings: (site.settings && site.settings.backup) || null,
      agentConnected: !!(site.connection && site.connection.agentLastOk),
      totalSize: list.filter((b) => b.status === 'completed').reduce((a, b) => a + (b.size || 0), 0),
    };
  });

  api.post('/sites/:id/backups', async (ctx) => {
    const { site } = await S.requireSite(ctx, ctx.params.id, 'admin');
    limits.enforce(`bk:${site.id}`, 5, 600000, 'Terlalu sering membuat backup. Tunggu beberapa menit.');
    const files = ctx.body.files !== false;
    const database = !!ctx.body.database;
    const r = await backup.triggerBackup(site, { type: 'manual', files, database, createdBy: ctx.user.email || ctx.user.uid, ctx });
    ctx.status = 202;
    return r;
  });

  api.get('/sites/:id/backups/:bid', async (ctx) => {
    const { site } = await S.requireSite(ctx, ctx.params.id);
    return { backup: await loadBackup(site.id, ctx.params.bid) };
  });

  // URL unduh berumur 10 menit. Dicatat di activity log.
  api.post('/sites/:id/backups/:bid/download', async (ctx) => {
    const { site } = await S.requireSite(ctx, ctx.params.id, 'admin');
    const b = await loadBackup(site.id, ctx.params.bid);
    if (b.status !== 'completed') throw bad('backup_not_ready', 'Backup belum selesai');
    const part = ctx.body.part;
    if (!b.parts || !b.parts[part]) throw bad('invalid_part', 'Bagian backup tidak tersedia (files atau database)');
    const stamp = new Date(b.createdAt).toISOString().slice(0, 19).replace(/[:T]/g, '-');
    const url = await storage.signedUrl(b.parts[part].path, 'read', { expiresMs: 600000, filename: `${site.domain}-${part}-${stamp}.tar.gz` });
    await audit.log(ctx, 'backup.download', { id: b.id, part }, site.id);
    return { url, expiresInSec: 600, size: b.parts[part].size, sha256: b.parts[part].sha256 };
  });

  // Restore: wajib admin/pemilik, konfirmasi mengetik domain, dan 2FA bila aktif.
  api.post('/sites/:id/backups/:bid/restore', async (ctx) => {
    const { site } = await S.requireSite(ctx, ctx.params.id, 'admin');
    if (ctx.body.confirmDomain !== site.domain) throw bad('confirm_required', `Ketik domain "${site.domain}" untuk mengonfirmasi restore`, { confirm: site.domain });
    if (ctx.body.acknowledge !== true) throw bad('ack_required', 'Anda harus menyetujui bahwa data saat ini akan ditimpa');
    await requireSecondFactor(ctx);
    limits.enforce(`rs:${site.id}`, 3, 600000, 'Terlalu sering melakukan restore');
    const b = await loadBackup(site.id, ctx.params.bid);
    if (b.restore && b.restore.status === 'running' && Date.now() - b.restore.startedAt < 45 * 60000) throw bad('restore_in_progress', 'Restore untuk backup ini sedang berjalan');
    const parts = Array.isArray(ctx.body.parts) ? ctx.body.parts.filter((p) => ['files', 'database'].includes(p)) : [];
    const r = await backup.triggerRestore(site, b, { parts, ctx });
    ctx.status = 202;
    return r;
  });

  api.del('/sites/:id/backups/:bid', async (ctx) => {
    const { site } = await S.requireSite(ctx, ctx.params.id, 'admin');
    const b = await loadBackup(site.id, ctx.params.bid);
    if (b.status === 'running' || b.status === 'pending') throw forbidden('Backup yang sedang berjalan tidak dapat dihapus', 'backup_running');
    await backup.deleteBackup(site.id, b.id);
    await audit.log(ctx, 'backup.delete', { id: b.id }, site.id);
    return { ok: true };
  });
};
