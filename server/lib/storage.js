'use strict';
// Pembungkus Firebase Storage. Bucket privat; akses klien/agent hanya lewat signed URL berumur pendek.
const fb = require('./firebase');

async function signedUrl(path, action, { contentType, expiresMs = 3600 * 1000, filename } = {}) {
  const opts = { version: 'v4', action, expires: Date.now() + expiresMs };
  if (action === 'write') opts.contentType = contentType || 'application/octet-stream';
  if (action === 'read' && filename) {
    opts.responseDisposition = `attachment; filename="${String(filename).replace(/[^\w.\- ]/g, '_')}"`;
  }
  const [url] = await fb.bucket().file(path).getSignedUrl(opts);
  return url;
}

async function stat(path) {
  const f = fb.bucket().file(path);
  const [exists] = await f.exists();
  if (!exists) return null;
  const [meta] = await f.getMetadata();
  return { size: Number(meta.size || 0), contentType: meta.contentType, updated: meta.updated };
}

async function remove(path) {
  try { await fb.bucket().file(path).delete({ ignoreNotFound: true }); } catch (e) { /* abaikan */ }
}

async function removePrefix(prefix) {
  try { await fb.bucket().deleteFiles({ prefix }); } catch (e) { /* abaikan */ }
}

async function readBuffer(path) {
  const [buf] = await fb.bucket().file(path).download();
  return buf;
}

async function writeBuffer(path, buf, contentType = 'application/octet-stream') {
  await fb.bucket().file(path).save(buf, { contentType, resumable: false });
}

module.exports = { signedUrl, stat, remove, removePrefix, readBuffer, writeBuffer };
