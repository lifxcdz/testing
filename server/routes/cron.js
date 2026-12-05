'use strict';
// Tugas terjadwal. Dipicu Vercel Cron (GET + Authorization: Bearer CRON_SECRET) atau pinger eksternal.
const fb = require('../lib/firebase');
const monitor = require('../lib/monitor');
const backup = require('../lib/backup');
const stats = require('../lib/stats');

const BUDGET_MS = 50000;

async function allSites() {
  const snap = await fb.db().collection('sites').get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

async function pool(items, size, fn, deadline) {
  const results = [];
  let i = 0;
  const workers = Array.from({ length: size }, async () => {
    while (i < items.length && Date.now() < deadline) {
      const item = items[i++];
      try { results.push(await fn(item)); } catch (e) { results.push({ error: e.message, id: item.id }); }
    }
  });
  await Promise.all(workers);
  return { results, skipped: Math.max(items.length - i, 0) };
}

async function purge(coll, field, now, limit = 300) {
  const snap = await coll.where(field, '<', now).limit(limit).get();
  if (snap.empty) return 0;
  const b = fb.db().batch();
  snap.forEach((d) => b.delete(d.ref));
  await b.commit();
  return snap.size;
}

module.exports = (api) => {
  const both = (p, h) => { api.get(p, { auth: 'cron' }, h); api.post(p, { auth: 'cron' }, h); };

  both('/cron/monitor', async () => {
    const deadline = Date.now() + BUDGET_MS;
    const sites = (await allSites()).filter((s) => s.status !== 'paused' && !(s.settings && s.settings.monitoring && s.settings.monitoring.enabled === false));
    const r = await pool(sites, 5, async (s) => { const res = await monitor.checkSite(s); await monitor.recordCheck(s, res); return { id: s.id, ok: res.ok }; }, deadline);
    return { checked: r.results.length, skipped: r.skipped, down: r.results.filter((x) => x.ok === false).length };
  });

  both('/cron/backups', async () => {
    const deadline = Date.now() + BUDGET_MS;
    const due = [];
    for (const s of await allSites()) {
      const b = s.settings && s.settings.backup;
      if (!b || !b.enabled || s.status === 'paused') continue;
      const last = await fb.db().collection('sites').doc(s.id).collection('backups').where('type', '==', 'scheduled').orderBy('createdAt', 'desc').limit(1).get();
      const lastTs = last.empty ? 0 : last.docs[0].data().createdAt;
      const gap = b.frequency === 'weekly' ? 6.5 * 86400000 : 20 * 3600000;
      if (Date.now() - lastTs >= gap) due.push(s);
    }
    const r = await pool(due, 3, async (s) => {
      const b = s.settings.backup;
      await backup.triggerBackup(s, { type: 'scheduled', files: b.files !== false, database: !!b.database, createdBy: 'jadwal' });
      return { id: s.id, started: true };
    }, deadline);
    return { due: due.length, started: r.results.filter((x) => x.started).length, failed: r.results.filter((x) => x.error).length };
  });

  both('/cron/crawl', async () => {
    const deadline = Date.now() + BUDGET_MS;
    const sites = (await allSites()).filter((s) => s.status !== 'paused' && s.settings && s.settings.monitoring && s.settings.monitoring.enabled !== false);
    const r = await pool(sites, 2, async (s) => { const c = await monitor.crawlBrokenLinks(s, { maxPages: 4, maxLinks: 40 }); return { id: s.id, broken: c.broken.length }; }, deadline);
    return { crawled: r.results.length, skipped: r.skipped };
  });

  both('/cron/maintenance', async () => {
    const deadline = Date.now() + BUDGET_MS;
    const now = Date.now();
    const sites = await allSites();
    let compacted = 0, purged = 0, stale = 0;
    await pool(sites, 3, async (s) => {
      compacted += await stats.compactSite(s.id);
      stale += await backup.failStale(s.id);
      const base = fb.db().collection('sites').doc(s.id);
      for (const [c, f] of [['errorLog', 'expireAt'], ['checks', 'expireAt'], ['live', 'expireAt'], ['visitorDays', 'expireAt']]) purged += await purge(base.collection(c), f, now);
      return s.id;
    }, deadline);
    purged += await purge(fb.db().collection('counters'), 'expireAt', now);
    purged += await purge(fb.db().collection('sessions'), 'expiresAt', now - 7 * 86400000);
    return { sites: sites.length, compacted, purged, staleBackups: stale };
  });
};
