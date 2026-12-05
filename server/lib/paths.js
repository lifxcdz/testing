'use strict';
// Validasi jalur file. Aturan ini diulang di agent (defense in depth): backend DAN agent sama-sama memeriksa.
const { bad, forbidden } = require('./errors');

const DENY_SEGMENTS = new Set(['.git', 'node_modules', '.webcontrol', '.ssh', '.aws', '.gnupg']);
const DENY_NAMES = [
  /^\.env(\..*)?$/i, /\.pem$/i, /\.key$/i, /\.p12$/i, /\.pfx$/i, /^id_(rsa|dsa|ecdsa|ed25519)/i,
  /\.kdbx$/i, /^\.htpasswd$/i, /^credentials.*\.json$/i, /^service-?account.*\.json$/i, /^secrets?(\.|$)/i,
];

function normalize(p) {
  let s = String(p == null ? '' : p).replace(/\\/g, '/');
  if (s.includes('\0')) throw bad('invalid_path', 'Jalur file tidak valid');
  if (s.length > 500) throw bad('invalid_path', 'Jalur file terlalu panjang');
  const out = [];
  for (const seg of s.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') throw bad('invalid_path', 'Jalur file tidak boleh memuat ".."');
    out.push(seg);
  }
  return out.join('/');
}

function isDenied(path) {
  const segs = path.split('/').filter(Boolean);
  for (const s of segs) {
    if (DENY_SEGMENTS.has(s.toLowerCase())) return true;
  }
  const name = segs[segs.length - 1] || '';
  return DENY_NAMES.some((re) => re.test(name));
}

// Jalur diizinkan bila berada di bawah salah satu allowedPaths dan tidak masuk daftar tolak.
function isAllowed(path, allowedPaths) {
  if (isDenied(path)) return false;
  return (allowedPaths || []).some((a) => a === '' || path === a || path.startsWith(a + '/'));
}

// Direktori terlihat bila diizinkan, atau merupakan induk dari jalur yang diizinkan.
function isVisible(path, allowedPaths) {
  if (isDenied(path)) return false;
  return (allowedPaths || []).some((a) => a === '' || path === a || path.startsWith(a + '/') || (path === '' ) || a.startsWith(path + '/'));
}

function assertAllowed(path, site) {
  const fa = (site.settings && site.settings.fileAccess) || {};
  if (!fa.enabled) throw forbidden('Akses file belum diaktifkan untuk website ini (Pengaturan website → Akses file)', 'file_access_disabled');
  if (!isAllowed(path, fa.allowedPaths || [])) throw forbidden('Jalur file ini tidak termasuk yang diizinkan pemilik website', 'path_not_allowed');
}

module.exports = { normalize, isDenied, isAllowed, isVisible, assertAllowed };
