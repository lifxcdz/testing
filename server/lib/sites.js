'use strict';
const fb = require('./firebase');
const env = require('./env');
const { bad, forbidden, notFound } = require('./errors');
const { decrypt, encrypt, randomId, sha256, hmac, safeEq } = require('./crypto');

const RANK = { viewer: 1, admin: 2, owner: 3 };
const ROLES = Object.keys(RANK);

const col = () => fb.db().collection('sites');

async function loadSite(siteId) {
  if (!/^wc_[\w-]{8,32}$/.test(String(siteId))) return null;
  const snap = await col().doc(siteId).get();
  return snap.exists ? { id: snap.id, ...snap.data() } : null;
}

async function requireSite(ctx, siteId, minRole = 'viewer') {
  const site = await loadSite(siteId);
  const role = site && site.members && site.members[ctx.user.uid];
  if (!site || !role) throw notFound('Website tidak ditemukan');
  if (ctx.user.via === 'apikey' && ctx.user.siteIds && !ctx.user.siteIds.includes(siteId)) {
    throw forbidden('API key ini tidak berlaku untuk website tersebut');
  }
  if (RANK[role] < RANK[minRole]) throw forbidden(`Diperlukan peran ${minRole === 'admin' ? 'admin atau pemilik' : minRole === 'owner' ? 'pemilik' : minRole}`, 'insufficient_role');
  return { site, role };
}

async function getSecret(siteId) {
  const snap = await fb.db().collection('siteSecrets').doc(siteId).get();
  if (!snap.exists) throw notFound('Secret Key website tidak ditemukan');
  return decrypt(snap.data().secretEnc, siteId);
}

function newSiteId() { return 'wc_' + randomId(9); }
function newSecret() { return 'wcs_' + randomId(32); }

async function storeSecret(siteId, secret, ownerUid) {
  await fb.db().collection('siteSecrets').doc(siteId).set({
    secretEnc: encrypt(secret, siteId),
    hint: secret.slice(-4),
    ownerUid,
    updatedAt: Date.now(),
  });
}

// ---------- domain & URL ----------
function parseDomain(input) {
  let s = String(input || '').trim().toLowerCase();
  if (!s) throw bad('invalid_domain', 'Domain wajib diisi');
  if (!/^https?:\/\//.test(s)) s = 'https://' + s;
  let u;
  try { u = new URL(s); } catch (e) { throw bad('invalid_domain', 'Domain tidak valid'); }
  const host = u.hostname;
  if (host.length > 253) throw bad('invalid_domain', 'Domain terlalu panjang');
  const isIp = /^[\d.]+$/.test(host) || host.includes(':') || host.startsWith('[');
  const isLocal = host === 'localhost' || host.endsWith('.localhost') || isIp;
  if (isLocal && !env.allowPrivateTargets()) throw bad('invalid_domain', 'Gunakan nama domain publik (bukan IP/localhost)');
  if (!isLocal && !/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/.test(host)) {
    throw bad('invalid_domain', 'Format domain tidak valid, contoh: contoh.com');
  }
  return host;
}

const hostMatches = (host, domain) => host === domain || host.endsWith('.' + domain);

function parseUrlForSite(input, domain, label) {
  let u;
  try { u = new URL(String(input)); } catch (e) { throw bad('invalid_url', `${label} bukan URL yang valid`); }
  if (!['https:', 'http:'].includes(u.protocol)) throw bad('invalid_url', `${label} harus http(s)`);
  if (u.protocol === 'http:' && !env.allowInsecureAgent() && label.includes('Agent')) throw bad('invalid_url', `${label} harus menggunakan https`);
  if (!hostMatches(u.hostname, domain)) throw bad('invalid_url', `${label} harus berada pada domain ${domain} atau subdomainnya`);
  return u.toString();
}

function originAllowed(origin, site) {
  let host;
  try { host = new URL(origin).hostname; } catch (e) { return false; }
  const s = site.settings || {};
  if (hostMatches(host, site.domain)) return true;
  if ((s.extraOrigins || []).includes(host)) return true;
  if (s.allowLocalhost && (host === 'localhost' || host === '127.0.0.1')) return true;
  return false;
}

// ---------- cache situs untuk jalur ingest (hemat baca Firestore) ----------
const pubCache = new Map();
async function getPublicSite(siteId) {
  const c = pubCache.get(siteId);
  if (c && Date.now() - c.at < 60000) return c.v;
  const s = await loadSite(siteId);
  const v = s ? { id: s.id, domain: s.domain, status: s.status, ownerUid: s.ownerUid, settings: { allowLocalhost: !!(s.settings || {}).allowLocalhost, extraOrigins: (s.settings || {}).extraOrigins || [] } } : null;
  pubCache.set(siteId, { v, at: Date.now() });
  return v;
}
const dropPublicSite = (id) => pubCache.delete(id);

// ---------- verifikasi permintaan agent (HMAC) ----------
const nonces = new Map();
async function verifyAgentSignature(ctx, sigPath) {
  const h = ctx.req.headers;
  const siteId = h['x-wc-site'];
  const ts = Number(h['x-wc-timestamp']);
  const nonce = h['x-wc-nonce'];
  const sig = h['x-wc-signature'];
  if (!siteId || !ts || !nonce || !sig) throw forbidden('Header tanda tangan agent tidak lengkap', 'bad_signature');
  if (Math.abs(Date.now() - ts) > 120000) throw forbidden('Timestamp agent kedaluwarsa (periksa jam server)', 'stale_timestamp');
  const site = await loadSite(siteId);
  if (!site) throw forbidden('Tanda tangan tidak valid', 'bad_signature');
  const secret = await getSecret(siteId);
  const expect = hmac(secret, `${ts}.${nonce}.${ctx.req.method}.${sigPath}.${sha256(ctx.raw || '')}`);
  if (!safeEq(expect, sig)) throw forbidden('Tanda tangan tidak valid', 'bad_signature');
  const nk = siteId + nonce;
  if (nonces.has(nk)) throw forbidden('Nonce sudah dipakai', 'replay');
  nonces.set(nk, ts);
  if (nonces.size > 5000) for (const [k, t] of nonces) if (Date.now() - t > 120000) nonces.delete(k);
  return site;
}

module.exports = {
  RANK, ROLES, loadSite, requireSite, getSecret, newSiteId, newSecret, storeSecret,
  parseDomain, parseUrlForSite, hostMatches, originAllowed, getPublicSite, dropPublicSite, verifyAgentSignature,
};
