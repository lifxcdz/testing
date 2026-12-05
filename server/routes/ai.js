'use strict';
// AI Developer Assistant. AI hanya MENGUSULKAN; tidak ada jalur yang membuatnya mengubah file.
// Penerapan perubahan selalu lewat PUT /files/content dengan confirm:true dari pengguna.
const fb = require('../lib/firebase');
const S = require('../lib/sites');
const ai = require('../lib/ai');
const env = require('../lib/env');
const limits = require('../lib/limits');
const stats = require('../lib/stats');
const paths = require('../lib/paths');
const audit = require('../lib/audit');
const { callAgent } = require('../lib/agentClient');
const { recommendPerformance } = require('../lib/recommend');
const { randomId } = require('../lib/crypto');
const { HttpError, bad, notFound } = require('../lib/errors');

const tcol = () => fb.db().collection('aiThreads');
const MAX_CODE = 60000;

const fence = (s) => String(s || '').replace(/```/g, "'''");

async function buildContext(ctx, site, c) {
  const parts = [];
  parts.push(`Website: ${site.name} (${site.domain})`);
  if (c.errorFp) {
    const g = await fb.db().collection('sites').doc(site.id).collection('errorGroups').doc(String(c.errorFp)).get();
    if (g.exists) {
      const e = g.data();
      const ev = await fb.db().collection('sites').doc(site.id).collection('errorLog').where('fp', '==', e.fp).orderBy('ts', 'desc').limit(3).get();
      parts.push(`## Laporan error\nJenis: ${e.kind}\nSeverity: ${e.severity}\nJumlah kejadian: ${e.count}\nPertama: ${new Date(e.firstSeen).toISOString()}\nTerakhir: ${new Date(e.lastSeen).toISOString()}\nPesan: ${fence(e.message)}\nURL halaman: ${fence((e.urls || []).join(', '))}\nRequest: ${fence(e.method || '')} ${fence(e.requestUrl || '')} ${e.httpStatus || ''}\nStack:\n${fence(e.stack).slice(0, 2500)}`);
      ev.forEach((d) => { const x = d.data(); parts.push(`Sampel: ${new Date(x.ts).toISOString()} ${x.browser}/${x.os}/${x.device} @ ${fence(x.url)}`); });
    }
  }
  if (c.filePath) {
    const path = paths.normalize(c.filePath);
    paths.assertAllowed(path, site);
    const f = await callAgent(site, 'readFile', { path, maxBytes: MAX_CODE }, { timeoutMs: 20000 });
    const buf = Buffer.from(f.contentBase64, 'base64');
    if (buf.subarray(0, 4096).includes(0)) throw bad('binary_file', 'File biner tidak dapat dianalisis');
    parts.push(`## File: ${path}\n\`\`\`\n${fence(buf.toString('utf8')).slice(0, MAX_CODE)}\n\`\`\``);
  }
  if (c.code) parts.push(`## Kode dari pengguna\n\`\`\`\n${fence(String(c.code).slice(0, MAX_CODE))}\n\`\`\``);
  if (c.includePerformance) {
    const today = stats.dayId();
    const days = await stats.readDaily(site.id, stats.addDays(today, -6), today);
    const perf = {}; const mon = { n: 0, ok: 0, ms: 0 };
    for (const v of days.values()) { stats.deepSum(perf, JSON.parse(JSON.stringify(v.perf || {}))); const m = v.mon || {}; mon.n += m.n || 0; mon.ok += m.ok || 0; mon.ms += m.ms || 0; }
    const vitals = stats.summarizeVitals(perf);
    parts.push(`## Performa 7 hari (data nyata)\n${JSON.stringify({ vitals, uptimePct: mon.n ? +((mon.ok / mon.n) * 100).toFixed(2) : null, avgResponseMs: mon.n ? Math.round(mon.ms / mon.n) : null, ruleBasedFindings: recommendPerformance({ vitals, monitor: mon }).map((r) => r.title) })}`);
  }
  return parts.join('\n\n');
}

// Ekstrak blok kode berlabel file= agar UI dapat menawarkan "tinjau & terapkan" (tetap perlu persetujuan).
function extractPatches(text) {
  const out = [];
  const re = /```([\w+-]*)\s+file=([^\s`]+)\n([\s\S]*?)```/g;
  let m;
  while ((m = re.exec(text))) out.push({ lang: m[1], path: m[2], code: m[3] });
  return out;
}

module.exports = (api) => {
  api.get('/ai/status', async () => ({ configured: ai.configured(), limit: env.aiDailyLimit() }));

  api.get('/ai/threads', async (ctx) => {
    const q = tcol().where('uid', '==', ctx.user.uid);
    const snap = await (ctx.query.siteId ? q.where('siteId', '==', ctx.query.siteId) : q).limit(100).get();
    const threads = snap.docs.map((d) => { const t = d.data(); return { id: d.id, title: t.title, siteId: t.siteId, updatedAt: t.updatedAt, count: t.messages.length }; }).sort((a, b) => b.updatedAt - a.updatedAt);
    return { threads };
  });

  api.get('/ai/threads/:tid', async (ctx) => {
    const s = await tcol().doc(ctx.params.tid).get();
    if (!s.exists || s.data().uid !== ctx.user.uid) throw notFound('Percakapan tidak ditemukan');
    return { thread: { id: s.id, ...s.data() } };
  });

  api.del('/ai/threads/:tid', async (ctx) => {
    const s = await tcol().doc(ctx.params.tid).get();
    if (!s.exists || s.data().uid !== ctx.user.uid) throw notFound('Percakapan tidak ditemukan');
    await s.ref.delete();
    return { ok: true };
  });

  api.post('/ai/chat', { maxBody: 200000 }, async (ctx) => {
    if (!ai.configured()) throw new HttpError(503, 'ai_not_configured', 'AI belum dikonfigurasi. Atur AI_PROVIDER, AI_API_KEY, dan AI_MODEL di environment server.');
    const message = String(ctx.body.message || '').trim();
    if (!message) throw bad('empty_message', 'Pesan tidak boleh kosong');
    if (message.length > 20000) throw bad('too_long', 'Pesan terlalu panjang (maks 20.000 karakter)');
    await limits.dailyCounter('ai', ctx.user.uid, env.aiDailyLimit());

    const siteId = ctx.body.siteId || null;
    const site = siteId ? (await S.requireSite(ctx, siteId)).site : null;
    let thread;
    let ref;
    if (ctx.body.threadId) {
      ref = tcol().doc(String(ctx.body.threadId));
      const s = await ref.get();
      if (!s.exists || s.data().uid !== ctx.user.uid) throw notFound('Percakapan tidak ditemukan');
      thread = s.data();
    } else {
      ref = tcol().doc('t_' + randomId(9));
      thread = { uid: ctx.user.uid, siteId, title: message.slice(0, 60), messages: [], createdAt: Date.now() };
    }

    const context = site ? await buildContext(ctx, site, ctx.body.context || {}) : (ctx.body.context && ctx.body.context.code ? `## Kode dari pengguna\n\`\`\`\n${fence(String(ctx.body.context.code).slice(0, MAX_CODE))}\n\`\`\`` : '');
    const history = thread.messages.slice(-12).map((m) => ({ role: m.role, content: m.content }));
    const userContent = context ? `<konteks>\n${context}\n</konteks>\n\n${message}` : message;
    const { text } = await ai.chat({ system: ai.SYSTEM_PROMPT, messages: [...history, { role: 'user', content: userContent }] });

    const now = Date.now();
    thread.messages.push({ role: 'user', content: message, ts: now, ctx: ctx.body.context ? { errorFp: ctx.body.context.errorFp || null, filePath: ctx.body.context.filePath || null } : null });
    thread.messages.push({ role: 'assistant', content: text, ts: Date.now() });
    thread.messages = thread.messages.slice(-60);
    thread.updatedAt = Date.now();
    await ref.set(thread);
    await audit.log(ctx, 'ai.chat', { thread: ref.id }, siteId);
    return { threadId: ref.id, reply: text, patches: extractPatches(text), note: 'AI hanya memberi usulan. Perubahan file memerlukan persetujuan Anda.' };
  });
};

module.exports.extractPatches = extractPatches;
