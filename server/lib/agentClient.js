'use strict';
// Klien untuk memanggil agent yang terpasang di server website pengguna.
// Setiap permintaan ditandatangani HMAC-SHA256 dengan Secret Key website (tidak pernah dikirim di jaringan).
const { HttpError } = require('./errors');
const { randomHex, sha256, hmac } = require('./crypto');
const { safeFetch, describeNetError } = require('./safeFetch');
const { getSecret, parseUrlForSite } = require('./sites');
const env = require('./env');

const SIG_PATH = '/agent';

function agentUrl(site) {
  const custom = site.settings && site.settings.agentUrl;
  const url = custom || `https://${site.domain}/__webcontrol`;
  return parseUrlForSite(url, site.domain, 'URL Agent');
}

function sign(secret, siteId, method, path, body) {
  const ts = Date.now();
  const nonce = randomHex(12);
  const signature = hmac(secret, `${ts}.${nonce}.${method}.${path}.${sha256(body || '')}`);
  return { 'X-WC-Site': siteId, 'X-WC-Timestamp': String(ts), 'X-WC-Nonce': nonce, 'X-WC-Signature': signature };
}

async function callAgent(site, cmd, args = {}, { timeoutMs = 25000, maxBytes = 12 * 1024 * 1024 } = {}) {
  const secret = await getSecret(site.id);
  const url = agentUrl(site);
  const body = JSON.stringify({ cmd, args });
  let r;
  try {
    r = await safeFetch(url, {
      method: 'POST',
      allowHttp: env.allowInsecureAgent(),
      timeoutMs,
      maxBytes,
      maxRedirects: 0,
      headers: { 'Content-Type': 'application/json', ...sign(secret, site.id, 'POST', SIG_PATH, body) },
      body,
    });
  } catch (e) {
    throw new HttpError(502, 'agent_unreachable', `Agent tidak dapat dijangkau: ${describeNetError(e)}`);
  }
  let json = null;
  try { json = JSON.parse(r.body.toString('utf8')); } catch (e) { /* bukan JSON */ }
  if (r.status === 401 || r.status === 403) {
    throw new HttpError(502, 'agent_auth_failed', (json && json.error) || 'Agent menolak tanda tangan. Pastikan Secret Key di server sama dan jam server akurat.');
  }
  if (r.status === 404) throw new HttpError(502, 'agent_not_installed', 'Agent tidak ditemukan pada URL tersebut. Pastikan agent sudah dipasang (lihat panduan).');
  if (r.status >= 400 || !json || json.ok === false) {
    throw new HttpError(502, 'agent_error', (json && json.error) || `Agent mengembalikan status ${r.status}`);
  }
  return json.data;
}

module.exports = { callAgent, agentUrl, SIG_PATH };
