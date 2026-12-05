'use strict';
// fetch keluar yang aman terhadap SSRF. Dipakai untuk SEMUA URL yang dikendalikan pengguna
// (monitor uptime, crawler tautan rusak, pemanggilan agent). Alamat dicek saat koneksi dibuat
// (bukan hanya saat validasi) sehingga tahan terhadap DNS rebinding.
const http = require('http');
const https = require('https');
const dns = require('dns');
const net = require('net');
const env = require('./env');

function isPrivateV4(ip) {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = p;
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) return isPrivateV4(ip);
  if (net.isIPv6(ip)) {
    const l = ip.toLowerCase();
    if (l === '::' || l === '::1') return true;
    const mapped = l.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateV4(mapped[1]);
    return /^f[cd]/.test(l) || /^fe[89ab]/.test(l) || l.startsWith('ff');
  }
  return true;
}

function guardedLookup(hostname, options, cb) {
  if (typeof options === 'function') { cb = options; options = {}; }
  dns.lookup(hostname, { all: true, verbatim: true }, (err, addrs) => {
    if (err) return cb(err);
    const list = env.allowPrivateTargets() ? addrs : addrs.filter((a) => !isPrivateIp(a.address));
    if (!list.length) {
      const e = new Error('Alamat tujuan privat/internal tidak diizinkan');
      e.code = 'EBLOCKED';
      return cb(e);
    }
    if (options && options.all) return cb(null, list);
    return cb(null, list[0].address, list[0].family);
  });
}

function assertUrlAllowed(u, { allowHttp }) {
  if (u.protocol !== 'https:' && !(allowHttp && u.protocol === 'http:')) {
    const e = new Error('Protokol tidak diizinkan (gunakan https)');
    e.code = 'EPROTO_BLOCKED';
    throw e;
  }
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && !env.allowPrivateTargets() && isPrivateIp(host)) {
    const e = new Error('Alamat tujuan privat/internal tidak diizinkan');
    e.code = 'EBLOCKED';
    throw e;
  }
}

function once(u, { method, headers, body, timeoutMs, maxBytes, discardBody }) {
  return new Promise((resolve, reject) => {
    const lib = u.protocol === 'https:' ? https : http;
    const t0 = Date.now();
    let ttfb = null;
    const req = lib.request(
      {
        protocol: u.protocol,
        hostname: u.hostname.replace(/^\[|\]$/g, ''),
        port: u.port || undefined,
        path: u.pathname + u.search,
        method,
        headers,
        lookup: guardedLookup,
      },
      (res) => {
        ttfb = Date.now() - t0;
        const chunks = [];
        let size = 0;
        let truncated = false;
        res.on('data', (c) => {
          if (discardBody) { size += c.length; return; }
          size += c.length;
          if (size > maxBytes) {
            truncated = true;
            res.destroy();
            return;
          }
          chunks.push(c);
        });
        const done = () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks), size, ttfb, ms: Date.now() - t0, truncated });
        res.on('end', done);
        res.on('close', () => { if (truncated) done(); });
        res.on('error', reject);
      }
    );
    req.setTimeout(timeoutMs, () => {
      const e = new Error('Waktu tunggu habis');
      e.code = 'ETIMEDOUT';
      req.destroy(e);
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function safeFetch(url, opts = {}) {
  const {
    method = 'GET', headers = {}, body, timeoutMs = 10000, maxBytes = 2 * 1024 * 1024,
    maxRedirects = 3, allowHttp = true, discardBody = false,
  } = opts;
  let u = new URL(url);
  let m = method;
  let b = body;
  const startedAt = Date.now();
  for (let i = 0; i <= maxRedirects; i++) {
    assertUrlAllowed(u, { allowHttp });
    const remaining = Math.max(1000, timeoutMs - (Date.now() - startedAt));
    const r = await once(u, {
      method: m,
      headers: { 'User-Agent': 'WebControlMonitor/1.0', Accept: '*/*', ...headers },
      body: b,
      timeoutMs: remaining,
      maxBytes,
      discardBody,
    });
    if ([301, 302, 303, 307, 308].includes(r.status) && r.headers.location && i < maxRedirects) {
      u = new URL(r.headers.location, u);
      if (r.status === 303 || ((r.status === 301 || r.status === 302) && m === 'POST')) { m = 'GET'; b = undefined; }
      continue;
    }
    r.finalUrl = u.toString();
    r.totalMs = Date.now() - startedAt;
    return r;
  }
  const e = new Error('Terlalu banyak pengalihan (redirect)');
  e.code = 'EREDIRECTS';
  throw e;
}

// Pesan galat yang ramah untuk ditampilkan.
function describeNetError(e) {
  const map = {
    ENOTFOUND: 'DNS tidak ditemukan',
    ECONNREFUSED: 'Koneksi ditolak',
    ECONNRESET: 'Koneksi terputus',
    ETIMEDOUT: 'Waktu tunggu habis',
    EBLOCKED: 'Alamat tujuan diblokir (privat/internal)',
    EPROTO_BLOCKED: 'Protokol tidak diizinkan',
    CERT_HAS_EXPIRED: 'Sertifikat TLS kedaluwarsa',
    DEPTH_ZERO_SELF_SIGNED_CERT: 'Sertifikat TLS self-signed',
    UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'Rantai sertifikat TLS tidak valid',
    ERR_TLS_CERT_ALTNAME_INVALID: 'Nama pada sertifikat TLS tidak cocok',
  };
  return map[e && e.code] || (e && e.message) || 'Galat jaringan';
}

module.exports = { safeFetch, isPrivateIp, describeNetError };
