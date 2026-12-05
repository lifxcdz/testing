'use strict';
// Error Monitoring: kelompok error, log kejadian, pencarian/filter, status, rekomendasi.
const fb = require('../lib/firebase');
const S = require('../lib/sites');
const audit = require('../lib/audit');
const { bad, notFound } = require('../lib/errors');
const { recommendError, KIND_LABEL } = require('../lib/recommend');
const { KINDS } = require('../lib/errorStore');

const groupsCol = (id) => fb.db().collection('sites').doc(id).collection('errorGroups');

const present = (g) => ({ ...g, label: KIND_LABEL[g.kind] || g.kind, recommendations: recommendError(g.kind, g.message, { referrer: g.referrer }) });

module.exports = (api) => {
  api.get('/sites/:id/errors', async (ctx) => {
    const { site } = await S.requireSite(ctx, ctx.params.id);
    const q = ctx.query;
    let ref = groupsCol(site.id);
    if (q.status && ['open', 'resolved', 'ignored'].includes(q.status)) ref = ref.where('status', '==', q.status);
    if (q.kind && KINDS.includes(q.kind)) ref = ref.where('kind', '==', q.kind);
    if (q.severity && ['low', 'medium', 'high', 'critical'].includes(q.severity)) ref = ref.where('severity', '==', q.severity);
    // Pengurutan dilakukan di memori agar tidak butuh indeks komposit; batas 500 kelompok terbaru.
    const snap = await ref.orderBy('lastSeen', 'desc').limit(500).get();
    let groups = snap.docs.map((d) => d.data());
    const needle = String(q.q || '').trim().toLowerCase();
    if (needle) groups = groups.filter((g) => [g.message, g.sampleUrl, g.requestUrl, ...(g.urls || [])].join(' ').toLowerCase().includes(needle));
    const sort = q.sort || 'recent';
    if (sort === 'count') groups.sort((a, b) => b.count - a.count);
    else if (sort === 'severity') {
      const o = ['critical', 'high', 'medium', 'low'];
      groups.sort((a, b) => o.indexOf(a.severity) - o.indexOf(b.severity) || b.lastSeen - a.lastSeen);
    }
    const summary = { total: groups.length, byKind: {}, bySeverity: {}, byStatus: {} };
    for (const g of groups) {
      summary.byKind[g.kind] = (summary.byKind[g.kind] || 0) + 1;
      summary.bySeverity[g.severity] = (summary.bySeverity[g.severity] || 0) + 1;
      summary.byStatus[g.status] = (summary.byStatus[g.status] || 0) + 1;
    }
    const page = Math.max(parseInt(q.page, 10) || 1, 1);
    const size = 25;
    return { groups: groups.slice((page - 1) * size, page * size).map(present), page, pages: Math.max(Math.ceil(groups.length / size), 1), summary, labels: KIND_LABEL };
  });

  api.get('/sites/:id/errors/:fp', async (ctx) => {
    const { site } = await S.requireSite(ctx, ctx.params.id);
    const g = await groupsCol(site.id).doc(ctx.params.fp).get();
    if (!g.exists) throw notFound('Kelompok error tidak ditemukan');
    const ev = await fb.db().collection('sites').doc(site.id).collection('errorLog').where('fp', '==', ctx.params.fp).orderBy('ts', 'desc').limit(30).get();
    return { group: present(g.data()), events: ev.docs.map((d) => d.data()) };
  });

  api.patch('/sites/:id/errors/:fp', async (ctx) => {
    const { site } = await S.requireSite(ctx, ctx.params.id, 'admin');
    const status = ctx.body.status;
    if (!['open', 'resolved', 'ignored'].includes(status)) throw bad('invalid_status', 'Status harus open, resolved, atau ignored');
    const ref = groupsCol(site.id).doc(ctx.params.fp);
    if (!(await ref.get()).exists) throw notFound('Kelompok error tidak ditemukan');
    await ref.update({ status, statusChangedAt: Date.now() });
    await audit.log(ctx, 'error.status', { fp: ctx.params.fp, status }, site.id);
    return { ok: true };
  });

  api.post('/sites/:id/errors/bulk', async (ctx) => {
    const { site } = await S.requireSite(ctx, ctx.params.id, 'admin');
    const { status, fps } = ctx.body;
    if (!['open', 'resolved', 'ignored'].includes(status) || !Array.isArray(fps) || !fps.length) throw bad('invalid_request', 'Pilih error dan status yang valid');
    const batch = fb.db().batch();
    for (const fp of fps.slice(0, 200)) batch.update(groupsCol(site.id).doc(String(fp)), { status, statusChangedAt: Date.now() });
    await batch.commit();
    await audit.log(ctx, 'error.bulk_status', { count: Math.min(fps.length, 200), status }, site.id);
    return { ok: true };
  });
};
