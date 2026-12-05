'use strict';
// Router API tunggal untuk seluruh /api/*. Satu fungsi serverless = hemat kuota fungsi Vercel.
const { HttpError } = require('./lib/errors');
const { send, readRaw, clientIp, header } = require('./lib/http');
const { authenticate } = require('./lib/auth');
const { verifyAgentSignature } = require('./lib/sites');
const { safeEq } = require('./lib/crypto');
const limits = require('./lib/limits');
const env = require('./lib/env');

const routes = [];

function add(method, pattern, opts, handler) {
  if (typeof opts === 'function') { handler = opts; opts = {}; }
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:([a-zA-Z]+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '/?$');
  // API key (scope "read") hanya boleh untuk GET data pemantauan.
  const readable = method === 'GET' && /^\/(overview|sites|sites\/:id|sites\/:id\/(analytics|realtime|errors|errors\/:fp|performance|backups))$/.test(pattern);
  routes.push({ method, re, keys, opts: { auth: 'user', maxBody: 262144, ...(readable ? { apiKey: 'read' } : {}), ...opts }, handler, pattern });
}

const api = {
  get: (p, o, h) => add('GET', p, o, h),
  post: (p, o, h) => add('POST', p, o, h),
  put: (p, o, h) => add('PUT', p, o, h),
  patch: (p, o, h) => add('PATCH', p, o, h),
  del: (p, o, h) => add('DELETE', p, o, h),
  options: (p, o, h) => add('OPTIONS', p, o, h),
};

[
  './routes/public', './routes/account', './routes/sites', './routes/analytics', './routes/errors',
  './routes/backups', './routes/performance', './routes/files', './routes/ai', './routes/keys',
  './routes/activity', './routes/agent', './routes/cron',
].forEach((m) => require(m)(api));

function cronAuth(ctx) {
  const secret = env.cronSecret();
  if (!secret) throw new HttpError(503, 'config_error', 'CRON_SECRET belum diatur');
  const m = /^Bearer\s+(.+)$/i.exec(header(ctx.req, 'authorization') || '');
  if (!m || !safeEq(m[1], secret)) throw new HttpError(401, 'unauthorized', 'Cron tidak berwenang');
}

async function handler(req, res) {
  try {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname.replace(/^\/api(?=\/|$)/, '') || '/';
    const method = req.method.toUpperCase();

    let matched = null;
    let params = {};
    let pathExists = false;
    for (const r of routes) {
      const m = r.re.exec(path);
      if (!m) continue;
      pathExists = true;
      if (r.method !== method) continue;
      matched = r;
      r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
      break;
    }
    if (!matched) {
      if (pathExists) throw new HttpError(405, 'method_not_allowed', 'Metode tidak diizinkan');
      throw new HttpError(404, 'not_found', 'Endpoint tidak ditemukan');
    }
    const opts = matched.opts;

    const ctx = {
      req, res, path, method, params, query: Object.fromEntries(url.searchParams),
      ip: clientIp(req), raw: Buffer.alloc(0), body: {}, status: 200, headers: {},
    };

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      ctx.raw = await readRaw(req, opts.maxBody);
    }

    if (opts.auth === 'public') {
      if (!limits.hit('ip:' + ctx.ip, opts.ipLimit || 600, 60000)) throw new HttpError(429, 'rate_limited', 'Terlalu banyak permintaan');
    } else if (opts.auth === 'cron') {
      cronAuth(ctx);
    } else if (opts.auth === 'agent') {
      ctx.site = await verifyAgentSignature(ctx, path);
    } else {
      if (!limits.hit('ipu:' + ctx.ip, 900, 60000)) throw new HttpError(429, 'rate_limited', 'Terlalu banyak permintaan');
      ctx.user = await authenticate(ctx, opts);
      if (!limits.hit('u:' + ctx.user.uid, 600, 60000)) throw new HttpError(429, 'rate_limited', 'Terlalu banyak permintaan');
    }

    if (ctx.raw.length && !opts.rawBody) {
      try {
        ctx.body = JSON.parse(ctx.raw.toString('utf8'));
      } catch (e) {
        throw new HttpError(400, 'invalid_json', 'Body harus berupa JSON yang valid');
      }
      if (ctx.body === null || typeof ctx.body !== 'object') ctx.body = {};
    }

    const out = await matched.handler(ctx);
    if (!res.writableEnded) {
      if (out === undefined) { res.statusCode = 204; for (const [k, v] of Object.entries(ctx.headers)) res.setHeader(k, v); res.end(); }
      else send(res, ctx.status, out, ctx.headers);
    }
  } catch (e) {
    if (e instanceof HttpError) {
      send(res, e.status, { error: { code: e.code, message: e.message, ...(e.extra || {}) } });
    } else {
      console.error('[api] galat tak terduga:', e && e.stack || e);
      send(res, 500, { error: { code: 'internal_error', message: 'Terjadi kesalahan pada server' } });
    }
  }
}

module.exports = handler;
module.exports.routes = routes;
