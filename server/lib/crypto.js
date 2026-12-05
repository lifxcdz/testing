'use strict';
const crypto = require('crypto');
const { HttpError } = require('./errors');

const randomId = (n = 16) => crypto.randomBytes(n).toString('base64url');
const randomHex = (n = 16) => crypto.randomBytes(n).toString('hex');
const sha256 = (d, enc = 'hex') => crypto.createHash('sha256').update(d).digest(enc);
const sha1 = (d, enc = 'hex') => crypto.createHash('sha1').update(d).digest(enc);
const hmac = (key, data, enc = 'hex') => crypto.createHmac('sha256', key).update(data).digest(enc);

function safeEq(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function encKey() {
  const k = process.env.ENCRYPTION_KEY;
  if (!k) throw new HttpError(500, 'config_error', 'ENCRYPTION_KEY belum diatur di environment server');
  const buf = /^[0-9a-f]{64}$/i.test(k) ? Buffer.from(k, 'hex') : Buffer.from(k, 'base64');
  if (buf.length !== 32) throw new HttpError(500, 'config_error', 'ENCRYPTION_KEY harus tepat 32 byte (base64 atau hex 64 karakter)');
  return buf;
}

// AES-256-GCM. `aad` mengikat ciphertext ke konteks (mis. siteId) sehingga tidak bisa ditukar antar dokumen.
function encrypt(plain, aad = '') {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', encKey(), iv);
  c.setAAD(Buffer.from(String(aad)));
  const ct = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return 'v1.' + [iv, c.getAuthTag(), ct].map((b) => b.toString('base64url')).join('.');
}

function decrypt(token, aad = '') {
  const [v, iv, tag, ct] = String(token || '').split('.');
  if (v !== 'v1' || !iv || !tag || !ct) throw new HttpError(500, 'decrypt_error', 'Format data terenkripsi tidak valid');
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', encKey(), Buffer.from(iv, 'base64url'));
    d.setAAD(Buffer.from(String(aad)));
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8');
  } catch (e) {
    throw new HttpError(500, 'decrypt_error', 'Gagal mendekripsi data (ENCRYPTION_KEY berubah?)');
  }
}

module.exports = { randomId, randomHex, sha256, sha1, hmac, safeEq, encrypt, decrypt };
