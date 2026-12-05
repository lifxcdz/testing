'use strict';
// Agregasi statistik. Setiap request ingest menulis SATU dokumen "shard" harian dengan increment;
// cron memadatkan shard hari-hari lampau menjadi satu dokumen per hari + rollup bulanan.
const fb = require('./firebase');
const env = require('./env');

const DAY = 86400000;
const dayId = (ts = Date.now()) => new Date(ts).toISOString().slice(0, 10);
const addDays = (id, n) => dayId(Date.parse(id + 'T00:00:00Z') + n * DAY);
const monthId = (ts) => new Date(ts).toISOString().slice(0, 7);

const enc = (s) => encodeURIComponent(String(s)).replace(/\./g, '%2E').slice(0, 120).replace(/%[0-9A-Fa-f]?$/, '') || '_';
const dec = (k) => { try { return decodeURIComponent(k); } catch (e) { return k; } };

// ---------- akumulator bertingkat ----------
function add(obj, path, n = 1) {
  let o = obj;
  for (let i = 0; i < path.length - 1; i++) o = o[path[i]] = o[path[i]] || {};
  o[path[path.length - 1]] = (o[path[path.length - 1]] || 0) + n;
}

function toInc(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) out[k] = typeof v === 'number' ? fb.inc(v) : toInc(v);
  return out;
}

function deepSum(target, src) {
  for (const [k, v] of Object.entries(src || {})) {
    if (typeof v === 'number') target[k] = (target[k] || 0) + v;
    else if (v && typeof v === 'object' && !Array.isArray(v)) target[k] = deepSum(target[k] && typeof target[k] === 'object' ? target[k] : {}, v);
  }
  return target;
}

const dailyCol = (siteId) => fb.db().collection('sites').doc(siteId).collection('daily');

async function writeShard(siteId, day, acc, shard) {
  if (!Object.keys(acc).length) return;
  const s = shard == null ? Math.floor(Math.random() * env.shards()) : shard;
  await dailyCol(siteId).doc(`${day}~${s}`).set({ day, isShard: true, ...toInc(acc) }, { merge: true });
}

// ---------- histogram Web Vitals ----------
const HIST = {
  lcp: { edges: [500, 1000, 1500, 2000, 2500, 3000, 4000, 5000, 7500, 10000], good: 2500, poor: 4000, unit: 'ms', max: 120000 },
  fcp: { edges: [500, 1000, 1500, 1800, 2200, 3000, 4000, 6000], good: 1800, poor: 3000, unit: 'ms', max: 120000 },
  ttfb: { edges: [100, 200, 400, 600, 800, 1000, 1800, 3000], good: 800, poor: 1800, unit: 'ms', max: 120000 },
  inp: { edges: [50, 100, 200, 300, 500, 750, 1000, 2000], good: 200, poor: 500, unit: 'ms', max: 60000 },
  cls: { edges: [10, 25, 50, 75, 100, 150, 250, 500], good: 100, poor: 250, unit: 'x1000', max: 10, scale: 1000 },
  load: { edges: [500, 1000, 2000, 3000, 4000, 6000, 8000, 12000], good: 3000, poor: 6000, unit: 'ms', max: 180000 },
};

function bucketIndex(edges, v) {
  let i = 0;
  while (i < edges.length && v >= edges[i]) i++;
  return i;
}

function numIn(v, min, max) {
  const n = Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

// Menambahkan satu sampel performa ke akumulator.
function perfSample(acc, e, pageKey) {
  let any = false;
  for (const [m, cfg] of Object.entries(HIST)) {
    const raw = numIn(e[m], 0, cfg.max);
    if (raw == null) continue;
    const v = cfg.scale ? raw * cfg.scale : raw;
    add(acc, ['perf', m, 'b' + bucketIndex(cfg.edges, v)], 1);
    add(acc, ['perf', m, 'sum'], Math.round(v));
    add(acc, ['perf', m, 'n'], 1);
    any = true;
  }
  if (any && pageKey) {
    const lcp = numIn(e.lcp, 0, 120000), load = numIn(e.load, 0, 180000);
    add(acc, ['pagePerf', pageKey, 'n'], 1);
    if (lcp != null) { add(acc, ['pagePerf', pageKey, 'lcpS'], Math.round(lcp)); add(acc, ['pagePerf', pageKey, 'lcpN'], 1); }
    if (load != null) { add(acc, ['pagePerf', pageKey, 'loadS'], Math.round(load)); add(acc, ['pagePerf', pageKey, 'loadN'], 1); }
  }
  return any;
}

function histArray(m, edges) {
  const arr = new Array(edges.length + 1).fill(0);
  for (let i = 0; i < arr.length; i++) arr[i] = (m && m['b' + i]) || 0;
  return arr;
}

function percentile(counts, edges, p) {
  const total = counts.reduce((a, b) => a + b, 0);
  if (!total) return null;
  const target = total * p;
  let cum = 0;
  for (let i = 0; i < counts.length; i++) {
    if (cum + counts[i] >= target && counts[i] > 0) {
      const lo = i === 0 ? 0 : edges[i - 1];
      const hi = i < edges.length ? edges[i] : edges[edges.length - 1] * 1.5;
      return lo + ((target - cum) / counts[i]) * (hi - lo);
    }
    cum += counts[i];
  }
  return edges[edges.length - 1];
}

function rate(value, cfg) {
  if (value == null) return null;
  return value <= cfg.good ? 'good' : value <= cfg.poor ? 'needs-improvement' : 'poor';
}

function summarizeVitals(perf) {
  const out = {};
  for (const [m, cfg] of Object.entries(HIST)) {
    const h = perf && perf[m];
    const counts = histArray(h, cfg.edges);
    const n = counts.reduce((a, b) => a + b, 0);
    if (!n) { out[m] = { n: 0 }; continue; }
    const gi = cfg.edges.indexOf(cfg.good), pi = cfg.edges.indexOf(cfg.poor);
    const good = counts.slice(0, gi + 1).reduce((a, b) => a + b, 0);
    const poor = counts.slice(pi + 1).reduce((a, b) => a + b, 0);
    let p75 = percentile(counts, cfg.edges, 0.75);
    let avg = h.sum / n;
    if (cfg.scale) { p75 /= cfg.scale; avg /= cfg.scale; }
    const p75cmp = cfg.scale ? p75 * cfg.scale : p75;
    out[m] = {
      n, p75: round(p75, cfg.scale ? 3 : 0), avg: round(avg, cfg.scale ? 3 : 0),
      good: pct(good, n), needs: pct(n - good - poor, n), poor: pct(poor, n),
      rating: rate(p75cmp, cfg),
      thresholds: { good: cfg.scale ? cfg.good / cfg.scale : cfg.good, poor: cfg.scale ? cfg.poor / cfg.scale : cfg.poor },
    };
  }
  return out;
}

const round = (n, d = 0) => (n == null ? null : Math.round(n * 10 ** d) / 10 ** d);
const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);

// ---------- membaca & menggabungkan ----------
async function readDaily(siteId, fromDay, toDay) {
  const snap = await dailyCol(siteId)
    .where(fb.docId(), '>=', fromDay)
    .where(fb.docId(), '<=', toDay + '~')
    .get();
  const days = new Map();
  snap.forEach((d) => {
    const day = d.id.split('~')[0];
    const data = d.data();
    delete data.day; delete data.isShard; delete data.compactedAt;
    days.set(day, deepSum(days.get(day) || {}, data));
  });
  return days;
}

function rangeDays(from, to) {
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

function topN(map, n = 10, decode = true) {
  return Object.entries(map || {})
    .map(([k, v]) => ({ key: decode ? dec(k) : k, value: v }))
    .sort((a, b) => b.value - a.value)
    .slice(0, n);
}

function sumTotals(days) {
  const t = { pv: 0, vis: 0, ses: 0, errs: 0 };
  for (const d of days) for (const k of Object.keys(t)) t[k] += d[k] || 0;
  return t;
}

const RANGES = { '7d': 7, '30d': 30, '90d': 90, '12m': 365 };

async function buildAnalytics(siteId, range = '30d', granularity) {
  const n = RANGES[range] || 30;
  const gran = granularity || (n <= 30 ? 'day' : n <= 90 ? 'week' : 'month');
  const today = dayId();
  const from = addDays(today, -(n - 1));

  // Seri waktu
  let series = [];
  let dailyMap;
  if (gran === 'month') {
    const months = [];
    const d0 = new Date();
    for (let i = 11; i >= 0; i--) months.push(monthId(Date.UTC(d0.getUTCFullYear(), d0.getUTCMonth() - i, 1)));
    const curMonth = monthId(Date.now());
    const mSnap = await Promise.all(months.filter((m) => m !== curMonth).map((m) => fb.db().collection('sites').doc(siteId).collection('monthly').doc(m).get()));
    const monthly = {};
    mSnap.forEach((s) => { if (s.exists) monthly[s.id] = s.data(); });
    dailyMap = await readDaily(siteId, curMonth + '-01', today);
    const cur = sumTotals([...dailyMap.values()]);
    series = months.map((m) => {
      const v = m === curMonth ? cur : monthly[m] || {};
      return { t: m, pv: v.pv || 0, vis: v.vis || 0, ses: v.ses || 0, errs: v.errs || 0 };
    });
    // dimensi dari 90 hari terakhir
    dailyMap = await readDaily(siteId, addDays(today, -89), today);
  } else {
    const readFrom = addDays(from, -n); // periode sebelumnya untuk perbandingan
    dailyMap = await readDaily(siteId, readFrom, today);
    const days = rangeDays(from, today).map((d) => ({ t: d, ...pick(dailyMap.get(d)) }));
    if (gran === 'week') {
      const weeks = new Map();
      for (const d of days) {
        const dt = new Date(d.t + 'T00:00:00Z');
        const monday = addDays(d.t, -((dt.getUTCDay() + 6) % 7));
        const w = weeks.get(monday) || { t: monday, pv: 0, vis: 0, ses: 0, errs: 0 };
        w.pv += d.pv; w.vis += d.vis; w.ses += d.ses; w.errs += d.errs;
        weeks.set(monday, w);
      }
      series = [...weeks.values()];
    } else series = days;
  }

  const inRange = rangeDays(from, today).map((d) => dailyMap.get(d)).filter(Boolean);
  const prevRange = gran === 'month' ? [] : rangeDays(addDays(from, -n), addDays(from, -1)).map((d) => dailyMap.get(d)).filter(Boolean);
  const dimDays = gran === 'month' ? [...dailyMap.values()] : inRange;
  const dims = {};
  for (const d of dimDays) deepSum(dims, { pages: d.pages, countries: d.countries, browsers: d.browsers, devices: d.devices, os: d.os, sources: d.sources, hours: d.hours });
  const hours = new Array(24).fill(0);
  for (const [h, v] of Object.entries(dims.hours || {})) hours[Number(h)] = v;

  const totals = gran === 'month' ? sumTotals(series) : sumTotals(inRange);
  return {
    range, granularity: gran, from, to: today,
    totals,
    previous: prevRange.length ? sumTotals(prevRange) : null,
    series,
    pages: topN(dims.pages, 10),
    countries: topN(dims.countries, 10),
    browsers: topN(dims.browsers, 8),
    devices: topN(dims.devices, 5),
    os: topN(dims.os, 8),
    sources: topN(dims.sources, 10),
    hours,
    hasData: totals.pv > 0 || (gran === 'month' && series.some((s) => s.pv > 0)),
  };
}

const pick = (d) => ({ pv: (d && d.pv) || 0, vis: (d && d.vis) || 0, ses: (d && d.ses) || 0, errs: (d && d.errs) || 0 });

async function activeVisitors(siteId, windowMs = 60000) {
  const snap = await fb.db().collection('sites').doc(siteId).collection('live').where('lastSeen', '>', Date.now() - windowMs).count().get();
  return snap.data().count;
}

// ---------- pemadatan (dijalankan cron harian) ----------
async function compactSite(siteId, { maxDays = 45 } = {}) {
  const today = dayId();
  const snap = await dailyCol(siteId).where('isShard', '==', true).limit(600).get();
  const byDay = new Map();
  snap.forEach((d) => {
    const day = d.id.split('~')[0];
    if (day >= today) return;
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(d);
  });
  let compacted = 0;
  for (const [day, docs] of [...byDay.entries()].sort().slice(0, maxDays)) {
    const finalRef = dailyCol(siteId).doc(day);
    const finalSnap = await finalRef.get();
    const shardSum = {};
    for (const d of docs) {
      const x = d.data();
      delete x.day; delete x.isShard;
      deepSum(shardSum, x);
    }
    const merged = deepSum(finalSnap.exists ? stripMeta(finalSnap.data()) : {}, shardSum);
    const batch = fb.db().batch();
    batch.set(finalRef, { day, compactedAt: Date.now(), ...merged });
    for (const d of docs) batch.delete(d.ref);
    const inc = {};
    for (const k of ['pv', 'vis', 'ses', 'errs']) if (shardSum[k]) inc[k] = fb.inc(shardSum[k]);
    if (Object.keys(inc).length) {
      batch.set(fb.db().collection('sites').doc(siteId).collection('monthly').doc(day.slice(0, 7)), { month: day.slice(0, 7), ...inc }, { merge: true });
    }
    await batch.commit();
    compacted++;
  }
  return compacted;
}

function stripMeta(d) {
  const x = { ...d };
  delete x.day; delete x.isShard; delete x.compactedAt;
  return x;
}

module.exports = {
  DAY, dayId, addDays, monthId, enc, dec, add, toInc, deepSum, writeShard, readDaily, rangeDays, topN, sumTotals,
  HIST, bucketIndex, perfSample, summarizeVitals, buildAnalytics, activeVisitors, compactSite, RANGES, pct, round,
};
