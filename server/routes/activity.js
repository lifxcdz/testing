'use strict';
// Activity Logs: per akun atau per website, dengan pagination kursor dan filter aksi.
const fb = require('../lib/firebase');
const S = require('../lib/sites');

module.exports = (api) => {
  api.get('/activity', async (ctx) => {
    let ref;
    if (ctx.query.siteId) {
      const { site } = await S.requireSite(ctx, ctx.query.siteId);
      ref = fb.db().collection('sites').doc(site.id).collection('activity');
    } else {
      ref = fb.db().collection('users').doc(ctx.user.uid).collection('activity');
    }
    const limit = Math.min(Math.max(parseInt(ctx.query.limit, 10) || 50, 1), 100);
    let q = ref.orderBy('ts', 'desc');
    const before = parseInt(ctx.query.before, 10);
    if (before) q = q.where('ts', '<', before);
    // Ambil lebih banyak bila ada filter agar halaman tetap terisi.
    const prefix = String(ctx.query.action || '').trim();
    const snap = await q.limit(prefix ? 400 : limit + 1).get();
    let items = snap.docs.map((d) => d.data());
    if (prefix) items = items.filter((i) => i.action.startsWith(prefix));
    const hasMore = items.length > limit;
    items = items.slice(0, limit);
    return { items, next: hasMore || (prefix && snap.size === 400) ? items[items.length - 1] && items[items.length - 1].ts : null };
  });
};
