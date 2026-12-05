'use strict';
// Callback dari agent (ditandatangani HMAC dengan Secret Key website).
const fb = require('../lib/firebase');
const backup = require('../lib/backup');

module.exports = (api) => {
  api.post('/agent/backup-complete', { auth: 'agent' }, async (ctx) => backup.completeBackup(ctx.site, ctx.body));
  api.post('/agent/restore-complete', { auth: 'agent' }, async (ctx) => backup.completeRestore(ctx.site, ctx.body));
  api.post('/agent/heartbeat', { auth: 'agent' }, async (ctx) => {
    await fb.db().collection('sites').doc(ctx.site.id).update({ 'connection.agentLastOk': Date.now(), 'connection.agentVersion': String(ctx.body.version || '').slice(0, 20) });
    return { ok: true };
  });
};
