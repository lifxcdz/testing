'use strict';
// Catatan aktivitas: per akun (users/{uid}/activity) dan per website (sites/{id}/activity).
const fb = require('./firebase');
const { clientIp, header } = require('./http');

async function log(ctx, action, meta = {}, siteId = null) {
  try {
    const user = ctx.user || {};
    const entry = {
      ts: Date.now(),
      action,
      uid: user.uid || null,
      email: user.email || null,
      siteId: siteId || null,
      meta: meta || {},
      ip: ctx.ip || (ctx.req ? clientIp(ctx.req) : ''),
      ua: ctx.req ? String(header(ctx.req, 'user-agent') || '').slice(0, 200) : '',
      via: user.via || 'system',
    };
    const writes = [];
    if (user.uid) writes.push(fb.db().collection('users').doc(user.uid).collection('activity').add(entry));
    if (siteId) writes.push(fb.db().collection('sites').doc(siteId).collection('activity').add(entry));
    await Promise.all(writes);
  } catch (e) {
    console.error('audit gagal:', e.message);
  }
}

// Untuk kejadian sistem (cron, agent) tanpa pengguna.
async function logSystem(siteId, action, meta = {}) {
  return log({ user: { via: 'system' }, ip: '' }, action, meta, siteId);
}

module.exports = { log, logSystem };
