'use strict';
// Performance Monitor: uptime, response time, Core Web Vitals, performa halaman & API, rekomendasi.
const fb = require('../lib/firebase');
const stats = require('../lib/stats');
const S = require('../lib/sites');
const audit = require('../lib/audit');
const monitor = require('../lib/monitor');
const limits = require('../lib/limits');
const { recommendPerformance } = require('../lib/recommend');

module.exports = (api) => {
  api.get('/sites/:id/performance', async (ctx) => {
    const { site } = await S.requireSite(ctx, ctx.params.id);
    const range = stats.RANGES[ctx.query.range] && ctx.query.range !== '12m' ? ctx.query.range : '7d';
    const n = stats.RANGES[range];
    const today = stats.dayId();
    const from = stats.addDays(today, -(n - 1));
    const daysMap = await stats.readDaily(site.id, from, today);
    const dayList = stats.rangeDays(from, today);

    const perf = {};
    const mon = { n: 0, ok: 0, ms: 0, ttfb: 0 };
    const pagePerf = {};
    const api_ = {};
    const timeline = dayList.map((d) => {
      const v = daysMap.get(d) || {};
      const m = v.mon || {};
      mon.n += m.n || 0; mon.ok += m.ok || 0; mon.ms += m.ms || 0; mon.ttfb += m.ttfb || 0;
      stats.deepSum(perf, { ...(v.perf ? clonePerf(v.perf) : {}) });
      stats.deepSum(pagePerf, v.pagePerf || {});
      stats.deepSum(api_, v.api || {});
      const lcp = v.perf && v.perf.lcp;
      const load = v.perf && v.perf.load;
      return {
        t: d,
        uptime: m.n ? Math.round((m.ok / m.n) * 10000) / 100 : null,
        responseMs: m.n ? Math.round(m.ms / m.n) : null,
        lcp: lcp && lcp.n ? Math.round(lcp.sum / lcp.n) : null,
        load: load && load.n ? Math.round(load.sum / load.n) : null,
        checks: m.n || 0,
      };
    });

    const vitals = stats.summarizeVitals(perf);
    const pages = Object.entries(pagePerf).map(([k, v]) => ({
      path: stats.dec(k), n: v.n || 0,
      lcp: v.lcpN ? Math.round(v.lcpS / v.lcpN) : null, load: v.loadN ? Math.round(v.loadS / v.loadN) : null,
    })).filter((p) => p.n > 0).sort((a, b) => (b.load || b.lcp || 0) - (a.load || a.lcp || 0)).slice(0, 15);
    const apis = Object.entries(api_).map(([k, v]) => ({
      key: stats.dec(k), n: v.n || 0, avgMs: v.n ? Math.round(v.ms / v.n) : 0, failRate: v.n ? Math.round(((v.f || 0) / v.n) * 1000) / 10 : 0,
    })).filter((a) => a.n > 0).sort((a, b) => b.n - a.n).slice(0, 15);

    const monitorSummary = {
      checks: mon.n,
      uptime: mon.n ? Math.round((mon.ok / mon.n) * 10000) / 100 : null,
      avgResponseMs: mon.n ? Math.round(mon.ms / mon.n) : null,
      avgTtfbMs: mon.n ? Math.round(mon.ttfb / mon.n) : null,
      current: site.monitor || null,
    };
    const recent = await fb.db().collection('sites').doc(site.id).collection('checks').orderBy('ts', 'desc').limit(30).get();

    return {
      range, vitals, monitor: monitorSummary, timeline, pages, apis,
      recent: recent.docs.map((d) => d.data()).reverse(),
      recommendations: recommendPerformance({ vitals, monitor: mon, pages, apis }),
      hasRum: Object.values(vitals).some((v) => v.n > 0),
    };
  });

  // Pemeriksaan manual (dibatasi agar tidak disalahgunakan).
  api.post('/sites/:id/check-now', async (ctx) => {
    const { site } = await S.requireSite(ctx, ctx.params.id, 'admin');
    limits.enforce(`chk:${site.id}`, 6, 60000, 'Tunggu sebentar sebelum memeriksa lagi');
    const res = await monitor.checkSite(site);
    const mon = await monitor.recordCheck(site, res);
    await audit.log(ctx, 'monitor.check_now', { ok: res.ok }, site.id);
    return { result: { ok: res.ok, status: res.status, ms: res.ms, error: res.error }, monitor: mon };
  });

  api.post('/sites/:id/crawl', async (ctx) => {
    const { site } = await S.requireSite(ctx, ctx.params.id, 'admin');
    limits.enforce(`crawl:${site.id}`, 2, 300000, 'Pemeriksaan tautan hanya dapat dijalankan 2 kali per 5 menit');
    const r = await monitor.crawlBrokenLinks(site);
    await audit.log(ctx, 'monitor.crawl', { broken: r.broken.length }, site.id);
    return r;
  });
};

// agar deepSum tidak mengubah objek sumber
function clonePerf(p) { return JSON.parse(JSON.stringify(p)); }
