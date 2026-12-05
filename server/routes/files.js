'use strict';
// File Manager: seluruh operasi dibatasi pada jalur yang diizinkan pemilik (backend + agent sama-sama memeriksa).
const fb = require('../lib/firebase');
const S = require('../lib/sites');
const storage = require('../lib/storage');
const audit = require('../lib/audit');
const paths = require('../lib/paths');
const { callAgent } = require('../lib/agentClient');
const { sha256, randomId } = require('../lib/crypto');
const { bad, notFound, forbidden } = require('../lib/errors');

const MAX_BYTES = 3 * 1024 * 1024;
const BIG = { maxBody: 4.5 * 1024 * 1024 };
const vcol = (id) => fb.db().collection('sites').doc(id).collection('fileVersions');

const cleanPath = (p) => paths.normalize(p);

async function snapshotVersion(site, ctx, path, action, newContent) {
  // Simpan isi lama (bila ada) sebelum ditimpa/dihapus agar bisa dibandingkan & dipulihkan.
  let old = null;
  try {
    old = await callAgent(site, 'readFile', { path, maxBytes: MAX_BYTES }, { timeoutMs: 20000 });
  } catch (e) {
    if (e.code === 'agent_error' && /tidak ditemukan|ENOENT/i.test(e.message)) old = null; else throw e;
  }
  if (!old || old.isDir) return null;
  const buf = Buffer.from(old.contentBase64, 'base64');
  const vid = 'v_' + randomId(8);
  const sp = `sites/${site.id}/versions/${vid}`;
  await storage.writeBuffer(sp, buf);
  await vcol(site.id).doc(vid).set({
    id: vid, path, ts: Date.now(), action, by: ctx.user.email || ctx.user.uid, size: buf.length, sha256: sha256(buf),
    newSha256: newContent ? sha256(newContent) : null, storagePath: sp,
  });
  return vid;
}

module.exports = (api) => {
  api.get('/sites/:id/files', async (ctx) => {
    const { site } = await S.requireSite(ctx, ctx.params.id);
    const path = cleanPath(ctx.query.path);
    const fa = (site.settings && site.settings.fileAccess) || {};
    if (!fa.enabled) return { enabled: false, path, entries: [], allowedPaths: fa.allowedPaths || [] };
    if (!paths.isVisible(path, fa.allowedPaths)) throw forbidden('Jalur ini di luar area yang diizinkan', 'path_not_allowed');
    const data = await callAgent(site, 'listDir', { path }, { timeoutMs: 20000 });
    const entries = (data.entries || [])
      .map((e) => ({ ...e, path: path ? `${path}/${e.name}` : e.name }))
      .filter((e) => (e.type === 'dir' ? paths.isVisible(e.path, fa.allowedPaths) : paths.isAllowed(e.path, fa.allowedPaths)))
      .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
    return { enabled: true, path, entries, allowedPaths: fa.allowedPaths || [], canWrite: paths.isAllowed(path, fa.allowedPaths) };
  });

  api.get('/sites/:id/files/content', async (ctx) => {
    const { site } = await S.requireSite(ctx, ctx.params.id);
    const path = cleanPath(ctx.query.path);
    paths.assertAllowed(path, site);
    const f = await callAgent(site, 'readFile', { path, maxBytes: MAX_BYTES }, { timeoutMs: 20000 });
    const buf = Buffer.from(f.contentBase64, 'base64');
    const isText = !buf.subarray(0, 4096).includes(0);
    await audit.log(ctx, 'file.read', { path }, site.id);
    return { path, size: buf.length, sha256: sha256(buf), mtime: f.mtime, isText, text: isText ? buf.toString('utf8') : null, contentBase64: ctx.query.download === '1' || !isText ? f.contentBase64 : undefined };
  });

  api.put('/sites/:id/files/content', BIG, async (ctx) => {
    const { site } = await S.requireSite(ctx, ctx.params.id, 'admin');
    const path = cleanPath(ctx.body.path);
    if (!path) throw bad('invalid_path', 'Jalur file wajib diisi');
    paths.assertAllowed(path, site);
    if (ctx.body.confirm !== true) throw bad('confirm_required', 'Perubahan file harus dikonfirmasi pengguna');
    const buf = ctx.body.contentBase64 != null ? Buffer.from(String(ctx.body.contentBase64), 'base64') : Buffer.from(String(ctx.body.text == null ? '' : ctx.body.text), 'utf8');
    if (buf.length > MAX_BYTES) throw bad('too_large', `Ukuran file maksimum ${MAX_BYTES / 1048576} MB`);
    const vid = await snapshotVersion(site, ctx, path, 'write', buf);
    await callAgent(site, 'writeFile', { path, contentBase64: buf.toString('base64') }, { timeoutMs: 30000 });
    await audit.log(ctx, 'file.write', { path, size: buf.length, version: vid, source: ctx.body.source || 'manual' }, site.id);
    return { ok: true, versionSaved: vid, size: buf.length };
  });

  api.post('/sites/:id/files/mkdir', async (ctx) => {
    const { site } = await S.requireSite(ctx, ctx.params.id, 'admin');
    const path = cleanPath(ctx.body.path);
    if (!path) throw bad('invalid_path', 'Nama folder wajib diisi');
    paths.assertAllowed(path, site);
    await callAgent(site, 'mkdir', { path });
    await audit.log(ctx, 'file.mkdir', { path }, site.id);
    return { ok: true };
  });

  api.post('/sites/:id/files/delete', async (ctx) => {
    const { site } = await S.requireSite(ctx, ctx.params.id, 'admin');
    const path = cleanPath(ctx.body.path);
    if (!path) throw bad('invalid_path', 'Jalur file wajib diisi');
    paths.assertAllowed(path, site);
    if (ctx.body.confirm !== true) throw bad('confirm_required', 'Penghapusan harus dikonfirmasi');
    const vid = ctx.body.isDir ? null : await snapshotVersion(site, ctx, path, 'delete', null);
    await callAgent(site, 'remove', { path, recursive: false });
    await audit.log(ctx, 'file.delete', { path, version: vid }, site.id);
    return { ok: true, versionSaved: vid };
  });

  api.get('/sites/:id/files/versions', async (ctx) => {
    const { site } = await S.requireSite(ctx, ctx.params.id);
    const path = cleanPath(ctx.query.path);
    paths.assertAllowed(path, site);
    const snap = await vcol(site.id).where('path', '==', path).limit(100).get();
    const versions = snap.docs.map((d) => { const v = d.data(); delete v.storagePath; return v; }).sort((a, b) => b.ts - a.ts);
    return { path, versions };
  });

  api.get('/sites/:id/files/versions/:vid', async (ctx) => {
    const { site } = await S.requireSite(ctx, ctx.params.id);
    const s = await vcol(site.id).doc(ctx.params.vid).get();
    if (!s.exists) throw notFound('Versi tidak ditemukan');
    const v = s.data();
    paths.assertAllowed(v.path, site);
    const buf = await storage.readBuffer(v.storagePath);
    const isText = !buf.subarray(0, 4096).includes(0);
    return { id: v.id, path: v.path, ts: v.ts, size: v.size, isText, text: isText ? buf.toString('utf8') : null };
  });

  api.post('/sites/:id/files/versions/:vid/restore', async (ctx) => {
    const { site } = await S.requireSite(ctx, ctx.params.id, 'admin');
    if (ctx.body.confirm !== true) throw bad('confirm_required', 'Pemulihan versi harus dikonfirmasi');
    const s = await vcol(site.id).doc(ctx.params.vid).get();
    if (!s.exists) throw notFound('Versi tidak ditemukan');
    const v = s.data();
    paths.assertAllowed(v.path, site);
    const buf = await storage.readBuffer(v.storagePath);
    const vid = await snapshotVersion(site, ctx, v.path, 'restore-version', buf);
    await callAgent(site, 'writeFile', { path: v.path, contentBase64: buf.toString('base64') }, { timeoutMs: 30000 });
    await audit.log(ctx, 'file.restore_version', { path: v.path, from: v.id, backupOfCurrent: vid }, site.id);
    return { ok: true };
  });
};
