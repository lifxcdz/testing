'use strict';
// Orkestrasi backup & restore. Data backup TIDAK melewati server WebControl:
// agent di server pengguna mengunggah langsung ke Firebase Storage lewat signed URL berumur pendek,
// lalu memanggil balik (HMAC) untuk menandai selesai. Bucket tetap privat sepenuhnya.
const fb = require('./firebase');
const env = require('./env');
const storage = require('./storage');
const audit = require('./audit');
const { randomId } = require('./crypto');
const { HttpError, bad, conflict } = require('./errors');
const { callAgent } = require('./agentClient');

const MAX_PART_BYTES = 1024 * 1024 * 1024; // 1 GB per bagian
const STALE_MS = 45 * 60000;

const col = (siteId) => fb.db().collection('sites').doc(siteId).collection('backups');
const partPath = (siteId, bid, part) => `sites/${siteId}/backups/${bid}/${part}.tar.gz`;

async function triggerBackup(site, { type = 'manual', files = true, database = false, createdBy = null, ctx = null } = {}) {
  if (!files && !database) throw bad('nothing_selected', 'Pilih minimal satu: file website atau database');
  if (!env.appUrl()) throw new HttpError(500, 'config_error', 'APP_URL belum diatur; diperlukan agar agent dapat melapor balik');

  // Hanya satu backup berjalan per website pada satu waktu.
  const running = await col(site.id).where('status', 'in', ['pending', 'running']).limit(5).get();
  const live = running.docs.filter((d) => Date.now() - d.data().createdAt < STALE_MS);
  if (live.length) throw conflict('Masih ada backup yang sedang berjalan untuk website ini', 'backup_in_progress');

  const bid = 'b_' + randomId(9);
  const b = (site.settings && site.settings.backup) || {};
  const ref = col(site.id).doc(bid);
  await ref.set({
    id: bid, type, status: 'pending', includeFiles: !!files, includeDatabase: !!database, createdAt: Date.now(),
    createdBy, parts: {}, size: 0,
  });

  const parts = {};
  if (files) parts.files = { uploadUrl: await storage.signedUrl(partPath(site.id, bid, 'files'), 'write', { contentType: 'application/gzip', expiresMs: 2 * 3600000 }), include: b.includePaths || [], exclude: b.excludePaths || [] };
  if (database) parts.database = { uploadUrl: await storage.signedUrl(partPath(site.id, bid, 'database'), 'write', { contentType: 'application/gzip', expiresMs: 2 * 3600000 }) };

  try {
    await callAgent(site, 'backup', {
      backupId: bid, maxBytes: MAX_PART_BYTES, parts,
      callbackUrl: `${env.appUrl()}/api/agent/backup-complete`,
    }, { timeoutMs: 20000 });
    await ref.update({ status: 'running', startedAt: Date.now() });
  } catch (e) {
    await ref.update({ status: 'failed', error: e.message, completedAt: Date.now() });
    await audit.log(ctx || { user: { via: 'system' } }, 'backup.failed', { id: bid, error: e.message }, site.id);
    throw e;
  }
  await audit.log(ctx || { user: { via: 'system' } }, 'backup.start', { id: bid, type, files: !!files, database: !!database }, site.id);
  return { id: bid };
}

// Dipanggil route callback agent (sudah lolos verifikasi HMAC).
async function completeBackup(site, body) {
  const bid = String(body.backupId || '');
  const ref = col(site.id).doc(bid);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpError(404, 'not_found', 'Backup tidak ditemukan');
  const cur = snap.data();
  if (cur.status === 'completed' || cur.status === 'failed') return { ok: true, duplicate: true };

  if (!body.ok) {
    await ref.update({ status: 'failed', error: String(body.error || 'Agent melaporkan kegagalan').slice(0, 500), completedAt: Date.now() });
    await audit.logSystem(site.id, 'backup.failed', { id: bid, error: String(body.error || '').slice(0, 200) });
    return { ok: true };
  }
  const parts = {};
  let total = 0;
  for (const name of ['files', 'database']) {
    if (!(name === 'files' ? cur.includeFiles : cur.includeDatabase)) continue;
    const rep = (body.parts || {})[name];
    const path = partPath(site.id, bid, name);
    const st = await storage.stat(path);
    if (!rep || !st) {
      await ref.update({ status: 'failed', error: `Bagian "${name}" tidak ditemukan di penyimpanan`, completedAt: Date.now() });
      return { ok: true };
    }
    if (rep.size && Number(rep.size) !== st.size) {
      await ref.update({ status: 'failed', error: `Ukuran bagian "${name}" tidak cocok (terunggah ${st.size} B, dilaporkan ${rep.size} B)`, completedAt: Date.now() });
      await storage.remove(path);
      return { ok: true };
    }
    parts[name] = { path, size: st.size, sha256: String(rep.sha256 || '').slice(0, 64), count: Number(rep.count) || null, engine: rep.engine || null };
    total += st.size;
  }
  await ref.update({ status: 'completed', parts, size: total, completedAt: Date.now(), error: fb.del() });
  await audit.logSystem(site.id, 'backup.complete', { id: bid, size: total });
  await applyRetention(site).catch((e) => console.error('retensi:', e.message));
  return { ok: true };
}

async function applyRetention(site) {
  const keep = ((site.settings && site.settings.backup && site.settings.backup.retention) || 7);
  const snap = await col(site.id).where('type', '==', 'scheduled').where('status', '==', 'completed').orderBy('createdAt', 'desc').get();
  const old = snap.docs.slice(keep);
  for (const d of old) await deleteBackup(site.id, d.id);
  return old.length;
}

async function deleteBackup(siteId, bid) {
  await storage.removePrefix(`sites/${siteId}/backups/${bid}/`);
  await col(siteId).doc(bid).delete();
}

async function triggerRestore(site, backup, { parts, ctx }) {
  if (backup.status !== 'completed') throw bad('backup_not_ready', 'Hanya backup berstatus selesai yang dapat dipulihkan');
  const want = parts && parts.length ? parts : Object.keys(backup.parts || {});
  const req = {};
  for (const p of want) {
    if (!backup.parts || !backup.parts[p]) throw bad('part_missing', `Backup ini tidak memuat bagian "${p}"`);
    req[p] = { downloadUrl: await storage.signedUrl(backup.parts[p].path, 'read', { expiresMs: 2 * 3600000 }), sha256: backup.parts[p].sha256, size: backup.parts[p].size };
  }
  const ref = col(site.id).doc(backup.id);
  const restoreId = 'r_' + randomId(8);
  await ref.update({ restore: { id: restoreId, status: 'running', startedAt: Date.now(), by: ctx.user.email || ctx.user.uid, parts: want } });
  try {
    await callAgent(site, 'restore', { restoreId, backupId: backup.id, parts: req, callbackUrl: `${env.appUrl()}/api/agent/restore-complete` }, { timeoutMs: 20000 });
  } catch (e) {
    await ref.update({ 'restore.status': 'failed', 'restore.error': e.message, 'restore.completedAt': Date.now() });
    throw e;
  }
  await audit.log(ctx, 'backup.restore_start', { id: backup.id, parts: want }, site.id);
  return { restoreId };
}

async function completeRestore(site, body) {
  const ref = col(site.id).doc(String(body.backupId || ''));
  const snap = await ref.get();
  if (!snap.exists || !snap.data().restore || snap.data().restore.id !== body.restoreId) throw new HttpError(404, 'not_found', 'Proses restore tidak ditemukan');
  await ref.update({
    'restore.status': body.ok ? 'completed' : 'failed', 'restore.completedAt': Date.now(),
    'restore.error': body.ok ? fb.del() : String(body.error || 'Gagal').slice(0, 500),
    'restore.safetySnapshot': body.safetySnapshot ? String(body.safetySnapshot).slice(0, 300) : null,
    'restore.restoredFiles': Number(body.restoredFiles) || null,
  });
  await audit.logSystem(site.id, body.ok ? 'backup.restore_complete' : 'backup.restore_failed', { id: body.backupId, error: body.ok ? undefined : String(body.error || '').slice(0, 200) });
  return { ok: true };
}

// Tandai proses yang macet (agent mati / callback hilang) sebagai gagal.
async function failStale(siteId) {
  const snap = await col(siteId).where('status', 'in', ['pending', 'running']).get();
  let n = 0;
  for (const d of snap.docs) {
    if (Date.now() - d.data().createdAt > STALE_MS) { await d.ref.update({ status: 'failed', error: 'Tidak ada laporan dari agent (kedaluwarsa)', completedAt: Date.now() }); n++; }
  }
  const rs = await col(siteId).where('restore.status', '==', 'running').get();
  for (const d of rs.docs) {
    if (Date.now() - d.data().restore.startedAt > STALE_MS) { await d.ref.update({ 'restore.status': 'failed', 'restore.error': 'Tidak ada laporan dari agent (kedaluwarsa)' }); n++; }
  }
  return n;
}

module.exports = { triggerBackup, completeBackup, completeRestore, triggerRestore, deleteBackup, applyRetention, failStale, partPath, MAX_PART_BYTES };
