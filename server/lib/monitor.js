'use strict';
// Pemeriksaan uptime/respons dari server WebControl + crawler tautan rusak.
const fb = require('./firebase');
const stats = require('./stats');
const errorStore = require('./errorStore');
const audit = require('./audit');
const { safeFetch, describeNetError } = require('./safeFetch');
const env = require('./env');

const checksCol = (id) => fb.db().collection('sites').doc(id).collection('checks');

async function checkSite(site) {
  const m = (site.settings && site.settings.monitoring) || { path: '/', expectStatus: 0, keyword: '' };
  const scheme = env.allowPrivateTargets() ? 'http' : 'https';
  const url = `${scheme}://${site.domain}${m.path || '/'}`;
  const t0 = Date.now();
  let ok = false, status = null, ms = null, ttfb = null, error = null, size = null;
  try {
    const r = await safeFetch(url, { timeoutMs: 15000, maxBytes: 1024 * 1024, headers: { Accept: 'text/html,*/*' } });
    status = r.status; ms = r.totalMs; ttfb = r.ttfb; size = r.size;
    ok = m.expectStatus ? status === m.expectStatus : status >= 200 && status < 400;
    if (!ok) error = `Status HTTP ${status}`;
    if (ok && m.keyword && !r.body.toString('utf8').includes(m.keyword)) { ok = false; error = `Kata kunci "${m.keyword}" tidak ditemukan`; }
  } catch (e) {
    error = describeNetError(e);
    ms = Date.now() - t0;
  }
  return { ok, status, ms, ttfb, error, size, ts: Date.now(), url };
}

async function recordCheck(site, res) {
  const day = stats.dayId(res.ts);
  const acc = {};
  stats.add(acc, ['mon', 'n'], 1);
  if (res.ok) stats.add(acc, ['mon', 'ok'], 1);
  if (res.ms != null) stats.add(acc, ['mon', 'ms'], res.ms);
  if (res.ttfb != null) stats.add(acc, ['mon', 'ttfb'], res.ttfb);
  await stats.writeShard(site.id, day, acc);
  await checksCol(site.id).add({ ts: res.ts, ok: res.ok, status: res.status, ms: res.ms, error: res.error || null, expireAt: res.ts + 14 * 86400000 });

  const prev = site.monitor && site.monitor.state;
  const state = res.ok ? 'up' : 'down';
  const monitor = {
    state, lastCheck: res.ts, lastMs: res.ms, lastStatus: res.status, lastError: res.error || null,
    since: prev === state && site.monitor.since ? site.monitor.since : res.ts,
  };
  await fb.db().collection('sites').doc(site.id).update({ monitor });
  if (!res.ok) {
    await errorStore.record(site.id, { kind: 'downtime', message: res.error || 'Website tidak dapat diakses', url: res.url, status: res.status, ts: res.ts });
  }
  if (prev && prev !== state) await audit.logSystem(site.id, state === 'down' ? 'monitor.down' : 'monitor.up', { error: res.error || null });
  return monitor;
}

// ---------- crawler tautan rusak (halaman beranda + tautan internal) ----------
function extractLinks(html, base) {
  const out = new Set();
  const re = /<a\s[^>]*href\s*=\s*["']([^"'#]+)["']/gi;
  let m;
  while ((m = re.exec(html)) && out.size < 300) {
    try {
      const u = new URL(m[1], base);
      if (/^https?:$/.test(u.protocol)) { u.hash = ''; out.add(u.toString()); }
    } catch (e) { /* abaikan */ }
  }
  return [...out];
}

async function crawlBrokenLinks(site, { maxPages = 6, maxLinks = 60 } = {}) {
  const scheme = env.allowPrivateTargets() ? 'http' : 'https';
  const start = `${scheme}://${site.domain}/`;
  const queue = [start];
  const seenPages = new Set();
  const checked = new Map();
  const found = [];
  const sameHost = (u) => { const h = new URL(u).hostname; return h === site.domain || h.endsWith('.' + site.domain); };

  while (queue.length && seenPages.size < maxPages) {
    const page = queue.shift();
    if (seenPages.has(page)) continue;
    seenPages.add(page);
    let html;
    try {
      const r = await safeFetch(page, { timeoutMs: 10000, maxBytes: 1024 * 1024 });
      if (r.status >= 400) { found.push({ page, link: page, status: r.status }); continue; }
      html = r.body.toString('utf8');
    } catch (e) { continue; }
    for (const link of extractLinks(html, page)) {
      if (checked.size >= maxLinks) break;
      if (checked.has(link)) continue;
      let status = null, err = null;
      try {
        let r = await safeFetch(link, { method: 'HEAD', timeoutMs: 8000, discardBody: true });
        if (r.status === 405 || r.status === 501 || r.status === 403) r = await safeFetch(link, { timeoutMs: 8000, discardBody: true });
        status = r.status;
      } catch (e) { err = describeNetError(e); }
      checked.set(link, status || err);
      if ((status && status >= 400 && status !== 429 && status !== 999) || (!status && err)) found.push({ page, link, status, error: err });
      const isBroken = found.some((f) => f.link === link);
      if (!isBroken && sameHost(link) && !queue.includes(link) && !seenPages.has(link) && seenPages.size + queue.length < maxPages) queue.push(link);
    }
  }
  for (const f of found) {
    await errorStore.record(site.id, {
      kind: 'broken_link', message: `Tautan rusak: ${f.link} (${f.status || f.error})`, url: f.page, requestUrl: f.link, status: f.status || null, ts: Date.now(),
    });
  }
  await fb.db().collection('sites').doc(site.id).update({ 'monitor.lastCrawl': { ts: Date.now(), pages: seenPages.size, links: checked.size, broken: found.length } });
  return { pages: seenPages.size, links: checked.size, broken: found };
}

module.exports = { checkSite, recordCheck, crawlBrokenLinks, extractLinks };
