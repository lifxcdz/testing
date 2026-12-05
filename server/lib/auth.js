'use strict';
// Autentikasi: ID token Firebase + sesi server (untuk manajemen sesi & 2FA), atau API key.
const fb = require('./firebase');
const { unauthorized, forbidden } = require('./errors');
const { sha256, safeEq } = require('./crypto');

const sessionCache = new Map(); // sid -> { data, at }
const keyCache = new Map(); // keyId -> { data, at }
const CACHE_MS = 20000;
const touched = new Map();

async function getSession(sid) {
  if (!/^[\w-]{16,64}$/.test(String(sid))) return null;
  const c = sessionCache.get(sid);
  if (c && Date.now() - c.at < CACHE_MS) return c.data;
  const snap = await fb.db().collection('sessions').doc(sid).get();
  const data = snap.exists ? snap.data() : null;
  sessionCache.set(sid, { data, at: Date.now() });
  return data;
}

function dropSession(sid) {
  sessionCache.delete(sid);
}

async function authApiKey(token, opts) {
  const m = /^wck_([A-Za-z0-9_-]{10})_[A-Za-z0-9_-]{24,}$/.exec(token);
  if (!m) throw unauthorized('API key tidak valid', 'invalid_api_key');
  const id = m[1];
  let rec = keyCache.get(id);
  if (!rec || Date.now() - rec.at > CACHE_MS) {
    const snap = await fb.db().collection('apiKeys').doc(id).get();
    rec = { data: snap.exists ? snap.data() : null, at: Date.now() };
    keyCache.set(id, rec);
  }
  const k = rec.data;
  if (!k || k.revoked || !safeEq(sha256(token), k.hash)) throw unauthorized('API key tidak valid atau dicabut', 'invalid_api_key');
  if (!opts.apiKey) throw forbidden('Endpoint ini tidak dapat diakses dengan API key', 'api_key_not_allowed');
  if (!(k.scopes || []).includes(opts.apiKey)) throw forbidden(`API key tidak memiliki scope "${opts.apiKey}"`, 'insufficient_scope');
  const last = touched.get(id) || 0;
  if (Date.now() - last > 300000) {
    touched.set(id, Date.now());
    fb.db().collection('apiKeys').doc(id).update({ lastUsedAt: Date.now() }).catch(() => {});
  }
  return { uid: k.uid, email: null, emailVerified: true, via: 'apikey', keyId: id, scopes: k.scopes, siteIds: k.siteIds || null };
}

async function authenticate(ctx, opts) {
  const h = ctx.req.headers;
  const bearer = /^Bearer\s+(.+)$/i.exec(h.authorization || '');
  let token = bearer && bearer[1];
  if (!token && h['x-api-key']) token = String(h['x-api-key']);
  if (!token) throw unauthorized();
  if (token.startsWith('wck_')) return authApiKey(token, opts);

  let decoded;
  try {
    decoded = await fb.auth().verifyIdToken(token);
  } catch (e) {
    throw unauthorized('Token tidak valid atau kedaluwarsa', 'invalid_token');
  }
  const user = { uid: decoded.uid, email: decoded.email || null, emailVerified: !!decoded.email_verified, name: decoded.name || null, via: 'session' };
  if (opts.auth === 'token') return user;

  const sid = h['x-wc-session'];
  if (!sid) throw unauthorized('Sesi tidak ditemukan, silakan login ulang', 'no_session');
  const s = await getSession(sid);
  if (!s || s.uid !== user.uid || s.revoked || Date.now() > s.expiresAt) {
    throw unauthorized('Sesi berakhir, silakan login ulang', 'session_expired');
  }
  if (!s.verified2fa && !opts.allow2faPending) throw forbidden('Verifikasi dua langkah diperlukan', 'two_factor_required');
  user.sessionId = sid;
  const last = touched.get(sid) || 0;
  if (Date.now() - last > 300000) {
    touched.set(sid, Date.now());
    fb.db().collection('sessions').doc(sid).update({ lastSeenAt: Date.now() }).catch(() => {});
  }
  if (!user.emailVerified && !opts.allowUnverified) throw forbidden('Verifikasi email Anda terlebih dahulu', 'email_not_verified');
  return user;
}

module.exports = { authenticate, getSession, dropSession, keyCacheDrop: (id) => keyCache.delete(id) };
