'use strict';
// Analytics + Overview (dashboard utama). Semua angka berasal dari data nyata SDK/monitor.
const fb = require('../lib/firebase');
const stats = require('../lib/stats');
const S = require('../lib/sites');

async function mySites(ctx) {
  const snap = await fb.db().collection('sites').where(`members.${ctx.user.uid}`, 'in', ['owner', 'admin', 'viewer']).get();
  const out = [];
  snap.forEach((d) => {
    if (ctx.user.siteIds && !ctx.user.siteIds.includes(d.id)) return;
    out.push({ id: d.id, ...d.data() });
  });
  return out;
}

module.exports = (api) => {
  api.get('/sites/:id/analytics', async (ctx) => {
    const { site } = await S.requireSite(ctx, ctx.params.id);
    const range = stats.RANGES[ctx.query.range] ? ctx.query.range : '30d';
    const gran = ['day', 'week', 'month'].includes(ctx.query.granularity) ? ctx.query.granularity : undefined;
    const [data, active] = await Promise.all([stats.buildAnalytics(site.id, range, gran), stats.activeVisitors(site.id)]);
    return { ...data, active, sdkConnected: !!(site.connection && site.connection.sdkLastSeen) };
  });

  api.get('/sites/:id/realtime', async (ctx) => {
    const { site } = await S.requireSite(ctx, ctx.params.id);
    const snap = await fb.db().collection('sites').doc(site.id).collection('live').where('lastSeen', '>', Date.now() - 60000).limit(200).get();
    const pages = {};
    const countries = {};
    snap.forEach((d) => {
      const v = d.data();
      pages[v.path] = (pages[v.path] || 0) + 1;
      countries[v.cc] = (countries[v.cc] || 0) + 1;
    });
    return { active: snap.size, pages: stats.topN(pages, 8, false), countries: stats.topN(countries, 8, false) };
  });

  // Ringkasan seluruh website milik pengguna untuk dashboard Overview.
  api.get('/overview', async (ctx) => {
    const sites = await mySites(ctx);
    const today = stats.dayId();
    const from = stats.addDays(today, -13);
    const perSite = await Promise.all(sites.map(async (s) => {
      const [days, active, openErrs, lastBackup] = await Promise.all([
        stats.readDaily(s.id, from, today),
        stats.activeVisitors(s.id),
        fb.db().collection('sites').doc(s.id).collection('errorGroups').where('status', '==', 'open').orderBy('lastSeen', 'desc').limit(50).get(),
        fb.db().collection('sites').doc(s.id).collection('backups').orderBy('createdAt', 'desc').limit(1).get(),
      ]);
      return { s, days, active, openErrs, lastBackup: lastBackup.empty ? null : { id: lastBackup.docs[0].id, ...lastBackup.docs[0].data() } };
    }));

    const dayList = stats.rangeDays(from, today);
    const series = dayList.map((d) => ({ t: d, pv: 0, vis: 0, errs: 0 }));
    const perfAcc = dayList.map(() => ({ n: 0, ok: 0, ms: 0 }));
    let totals = { pv: 0, vis: 0, ses: 0, errs: 0 };
    let active = 0, online = 0, offline = 0, unknown = 0;
    const alerts = [];
    const sitesOut = [];
    let sevenDay = { pv: 0, vis: 0 };

    for (const { s, days, active: a, openErrs, lastBackup } of perSite) {
      active += a;
      const st = s.monitor && s.monitor.state;
      if (st === 'up') online++; else if (st === 'down') offline++; else unknown++;
      const t = { pv: 0, vis: 0, ses: 0, errs: 0 };
      dayList.forEach((d, i) => {
        const v = days.get(d);
        if (!v) return;
        series[i].pv += v.pv || 0; series[i].vis += v.vis || 0; series[i].errs += v.errs || 0;
        if (v.mon) { perfAcc[i].n += v.mon.n || 0; perfAcc[i].ok += v.mon.ok || 0; perfAcc[i].ms += v.mon.ms || 0; }
        t.pv += v.pv || 0; t.vis += v.vis || 0; t.ses += v.ses || 0; t.errs += v.errs || 0;
      });
      for (const k of Object.keys(totals)) totals[k] += t[k];
      sevenDay.pv += t.pv; sevenDay.vis += t.vis;
      const open = openErrs.docs.map((d) => d.data());
      const crit = open.filter((g) => (g.severity === 'critical' || g.severity === 'high') && !(st === 'down' && g.kind === 'downtime'));
      if (st === 'down') alerts.push({ siteId: s.id, site: s.name, severity: 'critical', title: 'Website tidak dapat diakses', detail: (s.monitor && s.monitor.lastError) || 'Pemeriksaan terakhir gagal', ts: s.monitor && s.monitor.lastCheck });
      for (const g of crit.slice(0, 3)) alerts.push({ siteId: s.id, site: s.name, severity: g.severity, title: g.message || g.kind, detail: `${g.count}× · terakhir ${new Date(g.lastSeen).toISOString()}`, ts: g.lastSeen, fp: g.fp });
      if (s.monitor && s.monitor.lastMs > ((s.settings && s.settings.alertThresholds && s.settings.alertThresholds.responseMs) || 3000) && st === 'up') {
        alerts.push({ siteId: s.id, site: s.name, severity: 'medium', title: 'Waktu respons tinggi', detail: `${s.monitor.lastMs} ms`, ts: s.monitor.lastCheck });
      }
      if (lastBackup && lastBackup.status === 'failed') alerts.push({ siteId: s.id, site: s.name, severity: 'high', title: 'Backup terakhir gagal', detail: lastBackup.error || '', ts: lastBackup.createdAt });
      sitesOut.push({
        id: s.id, name: s.name, domain: s.domain, state: st || 'unknown', lastCheck: s.monitor && s.monitor.lastCheck || null, lastMs: s.monitor && s.monitor.lastMs || null,
        active: a, pv: t.pv, vis: t.vis, openErrors: open.length, lastBackup: lastBackup ? { status: lastBackup.status, createdAt: lastBackup.createdAt, size: lastBackup.size || 0 } : null,
        connected: !!(s.connection && (s.connection.sdkLastSeen || s.connection.agentLastOk)),
      });
    }
    alerts.sort((a, b) => ['critical', 'high', 'medium', 'low'].indexOf(a.severity) - ['critical', 'high', 'medium', 'low'].indexOf(b.severity) || (b.ts || 0) - (a.ts || 0));

    // Aktivitas terbaru lintas website
    const actSnap = await fb.db().collection('users').doc(ctx.user.uid).collection('activity').orderBy('ts', 'desc').limit(12).get();
    const activity = actSnap.docs.map((d) => d.data());

    // Status backup terakhir secara keseluruhan
    const backups = sitesOut.map((s) => s.lastBackup).filter(Boolean).sort((a, b) => b.createdAt - a.createdAt);

    return {
      totals: { sites: sites.length, online, offline, unknown, visitors: totals.vis, pageViews: totals.pv, errors: totals.errs, active },
      periodDays: 14,
      series, sites: sitesOut, alerts: alerts.slice(0, 15), activity,
      performance: dayList.map((d, i) => ({ t: d, responseMs: perfAcc[i].n ? Math.round(perfAcc[i].ms / perfAcc[i].n) : null, uptime: perfAcc[i].n ? Math.round((perfAcc[i].ok / perfAcc[i].n) * 10000) / 100 : null, checks: perfAcc[i].n })),
      lastBackup: backups[0] || null,
    };
  });
};
