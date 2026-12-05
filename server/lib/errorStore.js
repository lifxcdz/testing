'use strict';
// Penyimpanan error: pengelompokan berdasarkan fingerprint + log kejadian sampel.
const fb = require('./firebase');
const { sha1 } = require('./crypto');
const { severityFor } = require('./recommend');

const KINDS = ['js_error', 'http_404', 'http_500', 'http_4xx', 'broken_link', 'api_failure', 'network_failure', 'downtime', 'resource_error'];
const RETAIN_MS = 30 * 86400000;

function normMessage(m) {
  return String(m || '')
    .replace(/https?:\/\/[^\s)'"]+/g, (u) => u.split('?')[0].split('#')[0])
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<id>')
    .replace(/0x[0-9a-f]+/gi, '<hex>')
    .replace(/\b\d{3,}\b/g, '<n>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
}

function topFrame(stack) {
  const lines = String(stack || '').split('\n');
  for (const l of lines) {
    const m = /(?:at |@)(?:.*?[(\s])?(?:https?:\/\/[^/]+)?([^\s():]*[\w.-]+\.(?:js|mjs|ts|tsx|jsx|vue)):\d+/.exec(l);
    if (m) return m[1].split('/').pop();
  }
  return '';
}

function normPathname(u) {
  try {
    const p = new URL(u, 'http://x').pathname;
    return p.replace(/\/(\d{4,}|[0-9a-f]{8}-[0-9a-f-]{27,})(?=\/|$)/gi, '/:id').slice(0, 200);
  } catch (e) { return String(u || '').slice(0, 200); }
}

function fingerprint(siteId, e) {
  let basis;
  if (['http_404', 'http_500', 'http_4xx', 'api_failure', 'network_failure', 'broken_link'].includes(e.kind)) {
    basis = [e.kind, e.method || '', normPathname(e.requestUrl || e.url), e.status || ''].join('|');
  } else if (e.kind === 'downtime') {
    basis = 'downtime';
  } else {
    basis = [e.kind, normMessage(e.message), topFrame(e.stack)].join('|');
  }
  return sha1(siteId + '|' + basis).slice(0, 20);
}

const clip = (s, n) => (s == null ? undefined : String(s).slice(0, n));

// Mengembalikan { fp, isNew, count }
async function record(siteId, e) {
  const kind = KINDS.includes(e.kind) ? e.kind : 'js_error';
  const ts = e.ts || Date.now();
  const ev = { ...e, kind };
  const fp = fingerprint(siteId, ev);
  const site = fb.db().collection('sites').doc(siteId);
  const gref = site.collection('errorGroups').doc(fp);

  const res = await fb.db().runTransaction(async (tx) => {
    const snap = await tx.get(gref);
    if (!snap.exists) {
      tx.set(gref, {
        fp, kind, severity: severityFor(kind, 1), status: 'open', count: 1,
        message: clip(ev.message, 300) || '', stack: clip(ev.stack, 2000) || '',
        sampleUrl: clip(ev.url, 300) || '', requestUrl: clip(ev.requestUrl, 300) || '', method: clip(ev.method, 10) || '',
        httpStatus: ev.status || null, urls: ev.url ? [clip(ev.url, 300)] : [],
        firstSeen: ts, lastSeen: ts,
      });
      return { isNew: true, count: 1 };
    }
    const g = snap.data();
    const count = (g.count || 0) + 1;
    const urls = g.urls || [];
    if (ev.url && !urls.includes(clip(ev.url, 300))) urls.push(clip(ev.url, 300));
    const upd = { count, lastSeen: ts, severity: severityFor(kind, count), urls: urls.slice(-8) };
    if (g.status === 'resolved') { upd.status = 'open'; upd.reopenedAt = ts; }
    tx.update(gref, upd);
    return { isNew: false, count };
  });

  if (res.count <= 20 || res.count % 25 === 0) {
    await site.collection('errorLog').add({
      fp, kind, ts, message: clip(ev.message, 500) || '', url: clip(ev.url, 300) || '', stack: clip(ev.stack, 4000) || '',
      requestUrl: clip(ev.requestUrl, 300) || '', method: clip(ev.method, 10) || '', httpStatus: ev.status || null,
      referrer: clip(ev.referrer, 300) || '', browser: ev.browser || '', os: ev.os || '', device: ev.device || '',
      durationMs: ev.durationMs || null, expireAt: ts + RETAIN_MS,
    });
  }
  return { fp, ...res };
}

module.exports = { record, fingerprint, normMessage, KINDS };
