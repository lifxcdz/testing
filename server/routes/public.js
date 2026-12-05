'use strict';
// Endpoint publik: konfigurasi untuk frontend dan ingest data dari SDK.
const fb = require('../lib/firebase');
const env = require('../lib/env');
const ai = require('../lib/ai');
const limits = require('../lib/limits');
const { header } = require('../lib/http');
const { HttpError } = require('../lib/errors');
const { getPublicSite, originAllowed } = require('../lib/sites');
const { parseUA } = require('../lib/ua');
const stats = require('../lib/stats');
const errorStore = require('../lib/errorStore');

const ID_RE = /^[A-Za-z0-9_-]{6,48}$/;
const seenVisitors = new Set();
const sdkTouch = new Map();

function normPath(p) {
  let s = String(p || '/').slice(0, 300);
  try { s = new URL(s, 'http://x').pathname; } catch (e) { s = '/'; }
  s = s.replace(/\/(\d{5,}|[0-9a-f]{8}-[0-9a-f-]{27,})(?=\/|$)/gi, '/:id');
  return s || '/';
}

function sourceOf(ev, siteHost) {
  try {
    const u = new URL(ev.u || '', 'http://x');
    const utm = u.searchParams.get('utm_source');
    if (utm) return 'utm:' + utm.slice(0, 40).toLowerCase();
  } catch (e) { /* abaikan */ }
  if (!ev.r) return 'Langsung';
  let host;
  try { host = new URL(ev.r).hostname.replace(/^www\./, ''); } catch (e) { return 'Langsung'; }
  if (host === siteHost || host.endsWith('.' + siteHost)) return null; // navigasi internal
  const map = [[/google\./, 'Google'], [/bing\.com/, 'Bing'], [/duckduckgo/, 'DuckDuckGo'], [/yahoo\./, 'Yahoo'], [/baidu/, 'Baidu'], [/yandex/, 'Yandex'],
    [/facebook\.com|fb\.com/, 'Facebook'], [/(^|\.)t\.co$|twitter\.com|(^|\.)x\.com$/, 'X/Twitter'], [/instagram/, 'Instagram'], [/linkedin|lnkd\.in/, 'LinkedIn'],
    [/youtube|youtu\.be/, 'YouTube'], [/tiktok/, 'TikTok'], [/whatsapp|wa\.me/, 'WhatsApp'], [/telegram|t\.me/, 'Telegram'], [/reddit/, 'Reddit']];
  for (const [re, name] of map) if (re.test(host)) return name;
  return host.slice(0, 60);
}

function getOrigin(req) {
  const o = header(req, 'origin');
  if (o && o !== 'null') return o;
  const r = header(req, 'referer');
  if (r) { try { return new URL(r).origin; } catch (e) { /* abaikan */ } }
  return null;
}

module.exports = (api) => {
  api.get('/health', { auth: 'public' }, () => ({ ok: true, time: Date.now() }));

  api.get('/config', { auth: 'public' }, (ctx) => {
    ctx.headers['Cache-Control'] = 'public, max-age=60';
    const fbc = env.firebaseWebConfig();
    return {
      app: { name: 'WebControl', url: env.appUrl() || null },
      firebase: fbc,
      configured: !!(fbc.apiKey && fbc.authDomain && fbc.projectId && fbc.appId),
      devAuth: process.env.WEBCONTROL_FAKE === '1',
      features: { ai: ai.configured() },
    };
  });

  const cors = (ctx, origin) => {
    ctx.headers['Access-Control-Allow-Origin'] = origin;
    ctx.headers['Access-Control-Allow-Methods'] = 'POST, OPTIONS';
    ctx.headers['Access-Control-Allow-Headers'] = 'Content-Type';
    ctx.headers['Access-Control-Max-Age'] = '86400';
    ctx.headers.Vary = 'Origin';
  };

  api.options('/collect', { auth: 'public' }, (ctx) => {
    const origin = getOrigin(ctx.req);
    if (origin) cors(ctx, origin);
    ctx.status = 204;
    return undefined;
  });

  // Ingest dari SDK browser. Memvalidasi Site ID + Origin; tidak memakai Secret Key.
  api.post('/collect', { auth: 'public', maxBody: 65536, ipLimit: 1200 }, async (ctx) => {
    const b = ctx.body;
    const origin = getOrigin(ctx.req);
    if (!origin) throw new HttpError(403, 'origin_required', 'Origin tidak ada');
    const site = await getPublicSite(String(b.s || ''));
    if (!site) throw new HttpError(404, 'unknown_site', 'Site ID tidak dikenal');
    if (!originAllowed(origin, site)) throw new HttpError(403, 'origin_not_allowed', `Origin tidak diizinkan untuk website ini (domain terdaftar: ${site.domain})`);
    cors(ctx, origin);
    if (site.status === 'paused') { ctx.status = 202; return { ok: true, paused: true }; }

    const vid = ID_RE.test(String(b.v)) ? String(b.v) : null;
    const sid = ID_RE.test(String(b.i)) ? String(b.i) : vid;
    if (!limits.hit('col:' + site.id, 6000, 60000)) throw new HttpError(429, 'rate_limited', 'Batas ingest website tercapai');
    if (vid && !limits.hit(`colv:${site.id}:${vid}`, 150, 60000)) throw new HttpError(429, 'rate_limited', 'Terlalu banyak event');

    const ua = parseUA(header(ctx.req, 'user-agent'));
    if (ua.isBot) { ctx.status = 202; return { ok: true, bot: true }; }

    const events = Array.isArray(b.e) ? b.e.slice(0, 25) : [];
    if (!events.length) { ctx.status = 202; return { ok: true }; }

    const now = Date.now();
    const day = stats.dayId(now);
    const hour = String(new Date(now).getUTCHours()).padStart(2, '0');
    const cc = /^[A-Z]{2}$/.test(String(header(ctx.req, 'x-vercel-ip-country') || '').toUpperCase()) ? String(header(ctx.req, 'x-vercel-ip-country')).toUpperCase() : 'XX';
    const siteHost = site.domain.replace(/^www\./, '');
    const acc = {};
    const tasks = [];
    let sawPv = false;
    let lastPath = null;

    for (const ev of events) {
      if (!ev || typeof ev !== 'object') continue;
      const t = ev.t;
      if (t === 'pv') {
        const path = normPath(ev.p);
        lastPath = path;
        sawPv = true;
        stats.add(acc, ['pv'], 1);
        stats.add(acc, ['pages', stats.enc(path)], 1);
        stats.add(acc, ['hours', hour], 1);
        if (ev.ns) {
          stats.add(acc, ['ses'], 1);
          const src = sourceOf(ev, siteHost);
          if (src) stats.add(acc, ['sources', stats.enc(src)], 1);
        }
      } else if (t === 'hb') {
        lastPath = lastPath || normPath(ev.p);
      } else if (t === 'err') {
        const kind = errorStore.KINDS.includes(ev.k) ? ev.k : 'js_error';
        stats.add(acc, ['errs'], 1);
        stats.add(acc, ['errKinds', kind], 1);
        tasks.push(errorStore.record(site.id, {
          kind, message: ev.m, stack: ev.s, url: String(ev.u || '').slice(0, 300), requestUrl: ev.ru, method: ev.md, status: Number(ev.st) || null,
          referrer: ev.r, browser: ua.browser, os: ua.os, device: ua.device, durationMs: Number(ev.d) || null, ts: now,
        }).catch((e) => console.error('errorStore:', e.message)));
      } else if (t === 'perf') {
        const path = normPath(ev.p);
        stats.perfSample(acc, ev, stats.enc(path));
        if (Array.isArray(ev.apis)) {
          for (const a of ev.apis.slice(0, 20)) {
            const key = stats.enc(String(a.k || '').slice(0, 100));
            const n = Math.min(Math.max(parseInt(a.n, 10) || 0, 0), 1000);
            if (!key || !n) continue;
            stats.add(acc, ['api', key, 'n'], n);
            stats.add(acc, ['api', key, 'ms'], Math.min(Math.round(Number(a.ms) || 0), 3600000));
            stats.add(acc, ['api', key, 'f'], Math.min(parseInt(a.f, 10) || 0, n));
          }
        }
      }
    }

    // Pengunjung unik per hari (dedupe lewat create() dokumen)
    if (sawPv && vid) {
      const key = `${site.id}|${day}|${vid}`;
      let unique = false;
      if (!seenVisitors.has(key)) {
        try {
          await fb.db().collection('sites').doc(site.id).collection('visitorDays').doc(`${day}_${vid}`).create({ day, expireAt: now + 3 * 86400000 });
          unique = true;
        } catch (e) {
          if (!(e && (e.code === 6 || /already exists/i.test(e.message || '')))) throw e;
        }
        seenVisitors.add(key);
        if (seenVisitors.size > 50000) seenVisitors.clear();
      }
      if (unique) {
        stats.add(acc, ['vis'], 1);
        stats.add(acc, ['countries', cc], 1);
        stats.add(acc, ['browsers', stats.enc(ua.browser)], 1);
        stats.add(acc, ['devices', ua.device], 1);
        stats.add(acc, ['os', stats.enc(ua.os)], 1);
      }
    }

    tasks.push(stats.writeShard(site.id, day, acc));
    if (sid && lastPath) {
      tasks.push(fb.db().collection('sites').doc(site.id).collection('live').doc(sid).set({ lastSeen: now, path: lastPath, cc, expireAt: now + 600000 }));
    }
    const lastTouch = sdkTouch.get(site.id) || 0;
    if (now - lastTouch > 60000) {
      sdkTouch.set(site.id, now);
      tasks.push(fb.db().collection('sites').doc(site.id).update({ 'connection.sdkLastSeen': now, 'connection.sdkVersion': String(b.sv || '').slice(0, 20) }).catch(() => {}));
    }
    await Promise.all(tasks);
    ctx.status = 202;
    return { ok: true };
  });
};
