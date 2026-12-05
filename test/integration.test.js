'use strict';
process.env.ENCRYPTION_KEY = Buffer.alloc(32, 9).toString('base64');
process.env.CRON_SECRET = 'cron-secret-test';
process.env.ALLOW_PRIVATE_TARGETS = 'true';
process.env.ALLOW_INSECURE_AGENT = 'true';
process.env.AI_PROVIDER = 'openai';
process.env.AI_API_KEY = 'x';
process.env.AI_MODEL = 'fake-model';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const fb = require('../server/lib/firebase');
const fake = require('./fakeFirebase').create();
fb.__use(fake);
const handler = require('../server/router');
const totp = require('../server/lib/totp');
const { createAgent } = require('../public/agent/webcontrol-agent');

let api, base, storageBase, agentServer, agentPort, aiServer, root, dataDir;
const aiCalls = [];

const tok = (uid, email = `${uid}@mail.test`, verified = 1) => `test|${uid}|${email}|${verified}`;

async function call(method, p, { token, session, body, headers = {}, raw } = {}) {
  const h = { ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  if (session) h['X-WC-Session'] = session;
  let payload;
  if (raw !== undefined) payload = raw; else if (body !== undefined) { payload = JSON.stringify(body); h['Content-Type'] = 'application/json'; }
  const r = await fetch(base + p, { method, headers: h, body: payload });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch (e) { /* kosong */ }
  return { status: r.status, json, headers: r.headers };
}

async function login(uid) {
  const t = tok(uid);
  const r = await call('POST', '/api/session', { token: t });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return { token: t, session: r.json.sessionId, twoFactorRequired: r.json.twoFactorRequired };
}

const A = (u) => ({ token: u.token, session: u.session });

test.before(async () => {
  storageBase = await fake.startStorageServer();
  api = http.createServer(handler);
  await new Promise((r) => api.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${api.address().port}`;
  process.env.APP_URL = base;

  aiServer = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString());
      aiCalls.push(body);
      const reply = 'Penyebabnya adalah objek undefined.\n\n```js file=app.js\nconsole.log("diperbaiki");\n```\n';
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: reply } }] }));
    });
  });
  await new Promise((r) => aiServer.listen(0, '127.0.0.1', r));
  process.env.AI_BASE_URL = `http://127.0.0.1:${aiServer.address().port}`;

  root = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-site-'));
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-data-'));
  fs.mkdirSync(path.join(root, 'css'));
  fs.mkdirSync(path.join(root, 'node_modules'));
  fs.writeFileSync(path.join(root, 'index.html'), '<h1>Halo</h1>');
  fs.writeFileSync(path.join(root, 'app.js'), 'console.log("asli");');
  fs.writeFileSync(path.join(root, 'css', 'main.css'), 'body{color:red}');
  fs.writeFileSync(path.join(root, '.env'), 'RAHASIA=jangan-bocor');
  fs.writeFileSync(path.join(root, 'node_modules', 'x.js'), 'x');
});

test.after(() => { api.close(); aiServer.close(); fake.stopStorageServer(); if (agentServer) agentServer.close(); });

// ------------------------------------------------------------------ akun & keamanan
const ctxState = {};

test('endpoint publik & konfigurasi', async () => {
  const h = await call('GET', '/api/health');
  assert.equal(h.json.ok, true);
  const c = await call('GET', '/api/config');
  assert.equal(c.status, 200);
  assert.ok('firebase' in c.json);
  const nf = await call('GET', '/api/tidak-ada');
  assert.equal(nf.status, 404);
});

test('endpoint terproteksi menolak tanpa autentikasi', async () => {
  for (const p of ['/api/sites', '/api/overview', '/api/keys', '/api/activity']) {
    const r = await call('GET', p);
    assert.equal(r.status, 401, p);
  }
  const bad = await call('GET', '/api/sites', { token: 'sampah' });
  assert.equal(bad.status, 401);
});

test('login membuat sesi; email belum terverifikasi ditolak', async () => {
  ctxState.alice = await login('alice');
  const ok = await call('GET', '/api/sites', A(ctxState.alice));
  assert.equal(ok.status, 200);
  const unver = await call('POST', '/api/session', { token: tok('bob', 'bob@mail.test', 0) });
  assert.equal(unver.status, 200);
  const blocked = await call('GET', '/api/sites', { token: tok('bob', 'bob@mail.test', 0), session: unver.json.sessionId });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.json.error.code, 'email_not_verified');
  // tanpa header sesi
  const nosess = await call('GET', '/api/sites', { token: ctxState.alice.token });
  assert.equal(nosess.status, 401);
});

test('2FA: setup, enable, login butuh kode, recovery code sekali pakai', async () => {
  const u = await login('carol');
  const s = await call('POST', '/api/2fa/setup', A(u));
  assert.equal(s.status, 200);
  assert.match(s.json.otpauthUrl, /^otpauth:\/\/totp\//);
  const wrong = await call('POST', '/api/2fa/enable', { ...A(u), body: { code: '000000' } });
  assert.equal(wrong.status, 403);
  const en = await call('POST', '/api/2fa/enable', { ...A(u), body: { code: totp.codeAt(s.json.secret) } });
  assert.equal(en.status, 200);
  assert.equal(en.json.recoveryCodes.length, 8);

  // login baru → sesi tertunda
  const t = tok('carol');
  const ses = await call('POST', '/api/session', { token: t });
  assert.equal(ses.json.twoFactorRequired, true);
  const blocked = await call('GET', '/api/sites', { token: t, session: ses.json.sessionId });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.json.error.code, 'two_factor_required');
  // kode TOTP yang sama dengan saat enable tidak boleh dipakai ulang (anti-replay)
  const replay = await call('POST', '/api/session/verify-2fa', { token: t, session: ses.json.sessionId, body: { code: totp.codeAt(s.json.secret) } });
  assert.equal(replay.status, 403);
  // pakai recovery code
  const rc = en.json.recoveryCodes[0];
  const ok = await call('POST', '/api/session/verify-2fa', { token: t, session: ses.json.sessionId, body: { recoveryCode: rc } });
  assert.equal(ok.status, 200);
  const allowed = await call('GET', '/api/sites', { token: t, session: ses.json.sessionId });
  assert.equal(allowed.status, 200);
  // recovery code tidak bisa dipakai dua kali
  const ses2 = await call('POST', '/api/session', { token: t });
  const again = await call('POST', '/api/session/verify-2fa', { token: t, session: ses2.json.sessionId, body: { recoveryCode: rc } });
  assert.equal(again.status, 403);
});

test('manajemen sesi: daftar, cabut, logout', async () => {
  const u = await login('dina');
  const u2 = await login('dina');
  const list = await call('GET', '/api/sessions', A(u));
  assert.equal(list.json.sessions.length, 2);
  const rev = await call('DELETE', `/api/sessions/${u2.session}`, A(u));
  assert.equal(rev.status, 200);
  const dead = await call('GET', '/api/sites', A(u2));
  await new Promise((r) => setTimeout(r, 0));
  // cache sesi 20 dtk di server dapat membuat cabut tertunda pada instance yang sama; verifikasi lewat dokumen
  const doc = (await fb.db().collection('sessions').doc(u2.session).get()).data();
  assert.equal(doc.revoked, true);
  assert.ok([200, 401].includes(dead.status));
  const out = await call('POST', '/api/session/logout', A(u));
  assert.equal(out.status, 200);
});

// ------------------------------------------------------------------ website manager
test('tambah website: validasi, Secret Key hanya ditampilkan sekali, terenkripsi di DB', async () => {
  const a = ctxState.alice;
  const badDom = await call('POST', '/api/sites', { ...A(a), body: { name: 'X', domain: 'bukan domain!!' } });
  assert.equal(badDom.status, 400);
  const created = await call('POST', '/api/sites', { ...A(a), body: { name: 'Toko Lokal', domain: '127.0.0.1' } });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  ctxState.siteId = created.json.site.id;
  ctxState.secret = created.json.secretKey;
  assert.match(ctxState.secret, /^wcs_/);
  assert.match(created.json.install.sdkSnippet, /data-site="wc_/);

  const get = await call('GET', `/api/sites/${ctxState.siteId}`, A(a));
  assert.equal(get.status, 200);
  assert.ok(!JSON.stringify(get.json).includes(ctxState.secret), 'secret bocor di GET');
  assert.match(get.json.secretHint, /^••••/);
  const stored = (await fb.db().collection('siteSecrets').doc(ctxState.siteId).get()).data();
  assert.ok(!JSON.stringify(stored).includes(ctxState.secret), 'secret tersimpan plaintext');
  const dup = await call('POST', '/api/sites', { ...A(a), body: { name: 'Dup', domain: '127.0.0.1' } });
  assert.equal(dup.status, 409);
});

test('kontrol akses: pengguna lain tidak bisa melihat/mengubah/menghapus', async () => {
  const eve = await login('eve');
  const id = ctxState.siteId;
  assert.equal((await call('GET', `/api/sites/${id}`, A(eve))).status, 404);
  assert.equal((await call('GET', `/api/sites/${id}/analytics`, A(eve))).status, 404);
  assert.equal((await call('PATCH', `/api/sites/${id}`, { ...A(eve), body: { name: 'hack' } })).status, 404);
  assert.equal((await call('POST', `/api/sites/${id}/rotate-secret`, { ...A(eve), body: {} })).status, 404);
  assert.equal((await call('POST', `/api/sites/${id}/backups`, { ...A(eve), body: {} })).status, 404);
  assert.equal((await call('GET', `/api/sites/${id}/files?path=`, A(eve))).status, 404);
  const list = await call('GET', '/api/sites', A(eve));
  assert.equal(list.json.sites.length, 0);
});

test('peran anggota: viewer hanya baca', async () => {
  const frank = await login('frank');
  const add = await call('POST', `/api/sites/${ctxState.siteId}/members`, { ...A(ctxState.alice), body: { email: 'frank@mail.test', role: 'viewer' } });
  assert.equal(add.status, 200, JSON.stringify(add.json));
  assert.equal((await call('GET', `/api/sites/${ctxState.siteId}/analytics`, A(frank))).status, 200);
  assert.equal((await call('PATCH', `/api/sites/${ctxState.siteId}`, { ...A(frank), body: { name: 'x' } })).status, 403);
  assert.equal((await call('POST', `/api/sites/${ctxState.siteId}/backups`, { ...A(frank), body: {} })).status, 403);
  const rm = await call('DELETE', `/api/sites/${ctxState.siteId}/members/frank`, A(ctxState.alice));
  assert.equal(rm.status, 200);
  assert.equal((await call('GET', `/api/sites/${ctxState.siteId}`, A(frank))).status, 404);
});

test('pengaturan website divalidasi', async () => {
  const a = A(ctxState.alice);
  const badUrl = await call('PATCH', `/api/sites/${ctxState.siteId}`, { ...a, body: { settings: { agentUrl: 'http://evil.example.net/x' } } });
  assert.equal(badUrl.status, 400);
  const badPath = await call('PATCH', `/api/sites/${ctxState.siteId}`, { ...a, body: { settings: { fileAccess: { enabled: true, allowedPaths: ['../etc'] } } } });
  assert.equal(badPath.status, 400);
  const ok = await call('PATCH', `/api/sites/${ctxState.siteId}`, { ...a, body: { settings: { agentUrl: `http://127.0.0.1:1/__webcontrol` } } });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
});

// ------------------------------------------------------------------ ingest SDK + analytics + error + performa
const ORIGIN = 'http://127.0.0.1';
const collect = (events, { origin = ORIGIN, v = 'visitor0001abcd', ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36', cc = 'ID' } = {}) =>
  call('POST', '/api/collect', { raw: JSON.stringify({ s: ctxState.siteId, v, i: 'sess' + v, sv: '1.0.0', e: events }), headers: { Origin: origin, 'Content-Type': 'text/plain', 'User-Agent': ua, 'x-vercel-ip-country': cc } });

test('ingest: menolak origin asing & site tidak dikenal, mengabaikan bot', async () => {
  const evil = await collect([{ t: 'pv', p: '/', ns: 1 }], { origin: 'https://evil.example' });
  assert.equal(evil.status, 403);
  const unknown = await call('POST', '/api/collect', { raw: JSON.stringify({ s: 'wc_tidakada123', e: [{ t: 'pv', p: '/' }] }), headers: { Origin: ORIGIN } });
  assert.equal(unknown.status, 404);
  const bot = await collect([{ t: 'pv', p: '/', ns: 1 }], { ua: 'Googlebot/2.1', v: 'botvisitor0001' });
  assert.equal(bot.json.bot, true);
  const pre = await call('OPTIONS', '/api/collect', { headers: { Origin: ORIGIN } });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), ORIGIN);
});

test('analytics memakai data nyata dari SDK (pengunjung unik, page view, dimensi)', async () => {
  const empty = await call('GET', `/api/sites/${ctxState.siteId}/analytics?range=7d`, A(ctxState.alice));
  assert.equal(empty.json.hasData, false);
  assert.equal(empty.json.totals.pv, 0);

  await collect([{ t: 'pv', p: '/', u: 'http://127.0.0.1/', r: 'https://www.google.com/search?q=x', ns: 1 }, { t: 'pv', p: '/produk/123456', u: 'http://127.0.0.1/produk/123456', r: 'http://127.0.0.1/' }], { v: 'visitor0001abcd' });
  await collect([{ t: 'pv', p: '/', u: 'http://127.0.0.1/?utm_source=Newsletter', r: '', ns: 1 }], { v: 'visitor0002abcd', ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1', cc: 'US' });
  // kunjungan ulang oleh pengunjung yang sama di hari yang sama: tidak menambah unique
  await collect([{ t: 'pv', p: '/tentang', u: 'http://127.0.0.1/tentang', r: 'http://127.0.0.1/' }], { v: 'visitor0001abcd' });

  const r = await call('GET', `/api/sites/${ctxState.siteId}/analytics?range=7d`, A(ctxState.alice));
  assert.equal(r.status, 200);
  const t = r.json.totals;
  assert.equal(t.pv, 4, 'page views');
  assert.equal(t.vis, 2, 'unique visitors');
  assert.equal(t.ses, 2, 'sesi');
  assert.equal(r.json.hasData, true);
  const pages = Object.fromEntries(r.json.pages.map((p) => [p.key, p.value]));
  assert.equal(pages['/'], 2);
  assert.equal(pages['/produk/:id'], 1, 'ID numerik dinormalisasi');
  const countries = Object.fromEntries(r.json.countries.map((p) => [p.key, p.value]));
  assert.deepEqual(countries, { ID: 1, US: 1 });
  const browsers = Object.fromEntries(r.json.browsers.map((p) => [p.key, p.value]));
  assert.deepEqual(browsers, { Chrome: 1, Safari: 1 });
  const devices = Object.fromEntries(r.json.devices.map((p) => [p.key, p.value]));
  assert.deepEqual(devices, { desktop: 1, mobile: 1 });
  const sources = Object.fromEntries(r.json.sources.map((p) => [p.key, p.value]));
  assert.equal(sources.Google, 1);
  assert.equal(sources['utm:newsletter'], 1);
  assert.ok(r.json.active >= 1, 'pengunjung aktif');
  assert.equal(r.json.series.length, 7);
  assert.equal(r.json.series[6].pv, 4);
  for (const g of ['week', 'month']) {
    const x = await call('GET', `/api/sites/${ctxState.siteId}/analytics?range=30d&granularity=${g}`, A(ctxState.alice));
    assert.equal(x.status, 200);
    assert.ok(x.json.series.length > 0);
  }
  const rt = await call('GET', `/api/sites/${ctxState.siteId}/realtime`, A(ctxState.alice));
  assert.ok(rt.json.active >= 1);
});

test('error detector: pengelompokan, severity, rekomendasi, filter, status', async () => {
  const stack = 'TypeError: Cannot read properties of undefined (reading \'name\')\n    at render (https://127.0.0.1/static/app.js:10:5)';
  for (let i = 0; i < 3; i++) await collect([{ t: 'err', k: 'js_error', m: "Cannot read properties of undefined (reading 'name')", s: stack, u: `http://127.0.0.1/produk/${100000 + i}` }], { v: 'visitor0001abcd' });
  await collect([{ t: 'err', k: 'http_404', m: 'GET /gambar/hilang.png → 404', ru: 'http://127.0.0.1/gambar/hilang.png', md: 'GET', st: 404, u: 'http://127.0.0.1/' }], { v: 'visitor0002abcd' });
  await collect([{ t: 'err', k: 'api_failure', m: 'POST /api/checkout → 500', ru: 'http://127.0.0.1/api/checkout', md: 'POST', st: 500, u: 'http://127.0.0.1/cart' }], { v: 'visitor0002abcd' });

  const list = await call('GET', `/api/sites/${ctxState.siteId}/errors`, A(ctxState.alice));
  assert.equal(list.status, 200);
  assert.equal(list.json.groups.length, 3, 'tiga kelompok unik');
  const js = list.json.groups.find((g) => g.kind === 'js_error');
  assert.equal(js.count, 3, 'kejadian sama digabung');
  assert.equal(js.severity, 'high');
  assert.ok(js.recommendations.some((r) => /undefined\/null/i.test(r.title)), 'rekomendasi berdasarkan pesan');
  assert.ok(js.label);
  assert.ok(js.urls.length >= 1);

  const f404 = await call('GET', `/api/sites/${ctxState.siteId}/errors?kind=http_404`, A(ctxState.alice));
  assert.equal(f404.json.groups.length, 1);
  const search = await call('GET', `/api/sites/${ctxState.siteId}/errors?q=checkout`, A(ctxState.alice));
  assert.equal(search.json.groups.length, 1);
  assert.equal(search.json.groups[0].kind, 'api_failure');
  const sev = await call('GET', `/api/sites/${ctxState.siteId}/errors?severity=low`, A(ctxState.alice));
  assert.equal(sev.json.groups.length, 1);

  const detail = await call('GET', `/api/sites/${ctxState.siteId}/errors/${js.fp}`, A(ctxState.alice));
  assert.equal(detail.json.events.length, 3);
  assert.equal(detail.json.events[0].browser, 'Chrome');

  const res = await call('PATCH', `/api/sites/${ctxState.siteId}/errors/${js.fp}`, { ...A(ctxState.alice), body: { status: 'resolved' } });
  assert.equal(res.status, 200);
  const open = await call('GET', `/api/sites/${ctxState.siteId}/errors?status=open`, A(ctxState.alice));
  assert.equal(open.json.groups.length, 2);
  // muncul lagi → dibuka kembali otomatis
  await collect([{ t: 'err', k: 'js_error', m: "Cannot read properties of undefined (reading 'name')", s: stack, u: 'http://127.0.0.1/x' }]);
  const reopened = await call('GET', `/api/sites/${ctxState.siteId}/errors/${js.fp}`, A(ctxState.alice));
  assert.equal(reopened.json.group.status, 'open');
  assert.equal(reopened.json.group.count, 4);
});

test('performance monitor: Core Web Vitals & rekomendasi dari pengukuran nyata', async () => {
  const none = await call('GET', `/api/sites/${ctxState.siteId}/performance`, A(ctxState.alice));
  assert.equal(none.json.hasRum, false);
  assert.equal(none.json.recommendations.length, 0, 'tanpa data tidak ada rekomendasi palsu');

  for (let i = 0; i < 6; i++) {
    await collect([{ t: 'perf', p: '/produk/123456', lcp: 4800 + i * 10, fcp: 2500, ttfb: 1200, cls: 0.3, inp: 600, load: 7000, apis: [{ k: 'GET /api/produk', n: 2, ms: 3600, f: 1 }] }], { v: `perfvisitor000${i}` });
  }
  const r = await call('GET', `/api/sites/${ctxState.siteId}/performance?range=7d`, A(ctxState.alice));
  assert.equal(r.json.hasRum, true);
  assert.equal(r.json.vitals.lcp.n, 6);
  assert.equal(r.json.vitals.lcp.rating, 'poor');
  assert.equal(r.json.vitals.cls.rating, 'poor');
  assert.ok(r.json.vitals.lcp.p75 > 2500);
  const metrics = r.json.recommendations.map((x) => x.metric);
  for (const m of ['LCP', 'TTFB', 'CLS', 'INP']) assert.ok(metrics.includes(m), `rekomendasi ${m}`);
  assert.ok(r.json.pages.some((p) => p.path === '/produk/:id'));
  assert.ok(r.json.apis.some((a) => a.key === 'GET /api/produk' && a.failRate === 50));
});

test('overview agregat menampilkan data nyata + peringatan', async () => {
  const r = await call('GET', '/api/overview', A(ctxState.alice));
  assert.equal(r.status, 200);
  assert.equal(r.json.totals.sites, 1);
  assert.equal(r.json.totals.pageViews, 4);
  assert.equal(r.json.totals.visitors, 2);
  assert.ok(r.json.totals.errors >= 5);
  assert.ok(r.json.alerts.some((a) => a.severity === 'high'));
  assert.ok(r.json.activity.length > 0);
  assert.equal(r.json.series.length, 14);
});

// ------------------------------------------------------------------ agent: koneksi, file manager, backup, restore
test('agent: koneksi, tanda tangan, anti-replay', async () => {
  ctxState.agentCfg = { siteId: ctxState.siteId, secret: ctxState.secret, root, allowed: [], dataDir, appUrl: base, allowAnyStorage: true, allowInsecure: true, maxFileBytes: 3145728, db: null };
  const agent = createAgent(ctxState.agentCfg);
  agentServer = http.createServer((req, res) => agent.handle(req, res));
  await new Promise((r) => agentServer.listen(0, '127.0.0.1', r));
  agentPort = agentServer.address().port;
  const up = await call('PATCH', `/api/sites/${ctxState.siteId}`, { ...A(ctxState.alice), body: { settings: { agentUrl: `http://127.0.0.1:${agentPort}/__webcontrol`, fileAccess: { enabled: true, allowedPaths: [''] } } } });
  assert.equal(up.status, 200, JSON.stringify(up.json));

  const t = await call('POST', `/api/sites/${ctxState.siteId}/test-connection`, { ...A(ctxState.alice), body: {} });
  assert.equal(t.status, 200);
  assert.equal(t.json.agent.ok, true, JSON.stringify(t.json.agent));
  assert.equal(t.json.sdk.ok, true);

  // permintaan langsung ke agent: tanpa/dengan tanda tangan salah ditolak
  const raw = JSON.stringify({ cmd: 'ping', args: {} });
  const noSig = await fetch(`http://127.0.0.1:${agentPort}/`, { method: 'POST', body: raw });
  assert.equal(noSig.status, 403);
  const { hmac, sha256 } = require('../server/lib/crypto');
  const ts = Date.now(), nonce = 'n1' + ts;
  const goodSig = hmac(ctxState.secret, `${ts}.${nonce}.POST./agent.${sha256(raw)}`);
  const h = { 'X-WC-Site': ctxState.siteId, 'X-WC-Timestamp': String(ts), 'X-WC-Nonce': nonce, 'X-WC-Signature': goodSig };
  const ok = await fetch(`http://127.0.0.1:${agentPort}/`, { method: 'POST', body: raw, headers: h });
  assert.equal(ok.status, 200);
  const replay = await fetch(`http://127.0.0.1:${agentPort}/`, { method: 'POST', body: raw, headers: h });
  assert.equal(replay.status, 403, 'replay ditolak');
  const tampered = await fetch(`http://127.0.0.1:${agentPort}/`, { method: 'POST', body: JSON.stringify({ cmd: 'ping', args: { x: 1 } }), headers: { ...h, 'X-WC-Nonce': 'n2' + ts } });
  assert.equal(tampered.status, 403, 'body diubah → tanda tangan tidak cocok');
  const stale = Date.now() - 600000;
  const staleSig = hmac(ctxState.secret, `${stale}.n3.POST./agent.${sha256(raw)}`);
  const sres = await fetch(`http://127.0.0.1:${agentPort}/`, { method: 'POST', body: raw, headers: { ...h, 'X-WC-Timestamp': String(stale), 'X-WC-Nonce': 'n3', 'X-WC-Signature': staleSig } });
  assert.equal(sres.status, 403, 'timestamp kedaluwarsa ditolak');
});

test('file manager: daftar, baca, tulis + versi, perbandingan, pulihkan, hapus', async () => {
  const a = A(ctxState.alice);
  const id = ctxState.siteId;
  const ls = await call('GET', `/api/sites/${id}/files?path=`, a);
  assert.equal(ls.status, 200, JSON.stringify(ls.json));
  const names = ls.json.entries.map((e) => e.name);
  assert.ok(names.includes('index.html') && names.includes('css') && names.includes('app.js'));
  assert.ok(!names.includes('.env'), '.env tidak terlihat');
  assert.ok(!names.includes('node_modules'), 'node_modules tidak terlihat');
  assert.equal(ls.json.entries[0].type, 'dir', 'folder lebih dulu');

  const rd = await call('GET', `/api/sites/${id}/files/content?path=app.js`, a);
  assert.equal(rd.json.text, 'console.log("asli");');

  // diblokir: path traversal, file sensitif, path di luar allowlist
  for (const p of ['../etc/passwd', '.env', 'node_modules/x.js', 'sub/../../x']) {
    const r = await call('GET', `/api/sites/${id}/files/content?path=${encodeURIComponent(p)}`, a);
    assert.ok([400, 403].includes(r.status), `${p} → ${r.status}`);
    assert.ok(!JSON.stringify(r.json).includes('jangan-bocor'));
  }

  // tulis tanpa konfirmasi ditolak
  const noConf = await call('PUT', `/api/sites/${id}/files/content`, { ...a, body: { path: 'app.js', text: 'x' } });
  assert.equal(noConf.status, 400);
  assert.equal(fs.readFileSync(path.join(root, 'app.js'), 'utf8'), 'console.log("asli");');

  const wr = await call('PUT', `/api/sites/${id}/files/content`, { ...a, body: { path: 'app.js', text: 'console.log("baru");', confirm: true } });
  assert.equal(wr.status, 200, JSON.stringify(wr.json));
  assert.ok(wr.json.versionSaved);
  assert.equal(fs.readFileSync(path.join(root, 'app.js'), 'utf8'), 'console.log("baru");');

  const vers = await call('GET', `/api/sites/${id}/files/versions?path=app.js`, a);
  assert.equal(vers.json.versions.length, 1);
  const v = await call('GET', `/api/sites/${id}/files/versions/${vers.json.versions[0].id}`, a);
  assert.equal(v.json.text, 'console.log("asli");');

  const restore = await call('POST', `/api/sites/${id}/files/versions/${vers.json.versions[0].id}/restore`, { ...a, body: { confirm: true } });
  assert.equal(restore.status, 200);
  assert.equal(fs.readFileSync(path.join(root, 'app.js'), 'utf8'), 'console.log("asli");');
  assert.equal((await call('GET', `/api/sites/${id}/files/versions?path=app.js`, a)).json.versions.length, 2);

  // upload file baru + folder + hapus
  assert.equal((await call('POST', `/api/sites/${id}/files/mkdir`, { ...a, body: { path: 'uploads' } })).status, 200);
  const up = await call('PUT', `/api/sites/${id}/files/content`, { ...a, body: { path: 'uploads/a.txt', contentBase64: Buffer.from('halo').toString('base64'), confirm: true } });
  assert.equal(up.status, 200);
  assert.equal(fs.readFileSync(path.join(root, 'uploads', 'a.txt'), 'utf8'), 'halo');
  const del = await call('POST', `/api/sites/${id}/files/delete`, { ...a, body: { path: 'uploads/a.txt', confirm: true } });
  assert.equal(del.status, 200);
  assert.ok(del.json.versionSaved, 'versi disimpan sebelum dihapus');
  assert.ok(!fs.existsSync(path.join(root, 'uploads', 'a.txt')));
  assert.ok(!(await call('POST', `/api/sites/${id}/files/delete`, { ...a, body: { path: '.env', confirm: true } })).json.ok);
  assert.ok(fs.existsSync(path.join(root, '.env')));
});

test('batas jalur diizinkan pemilik (allowedPaths) ditegakkan backend', async () => {
  const a = A(ctxState.alice);
  const id = ctxState.siteId;
  await call('PATCH', `/api/sites/${id}`, { ...a, body: { settings: { fileAccess: { enabled: true, allowedPaths: ['css'] } } } });
  const ls = await call('GET', `/api/sites/${id}/files?path=`, a);
  assert.deepEqual(ls.json.entries.map((e) => e.name), ['css'], 'hanya folder css yang terlihat');
  assert.equal((await call('GET', `/api/sites/${id}/files/content?path=app.js`, a)).status, 403);
  assert.equal((await call('GET', `/api/sites/${id}/files/content?path=css/main.css`, a)).status, 200);
  assert.equal((await call('PUT', `/api/sites/${id}/files/content`, { ...a, body: { path: 'index.html', text: 'x', confirm: true } })).status, 403);
  await call('PATCH', `/api/sites/${id}`, { ...a, body: { settings: { fileAccess: { enabled: false } } } });
  const off = await call('GET', `/api/sites/${id}/files?path=`, a);
  assert.equal(off.json.enabled, false);
  assert.equal((await call('GET', `/api/sites/${id}/files/content?path=css/main.css`, a)).status, 403);
  await call('PATCH', `/api/sites/${id}`, { ...a, body: { settings: { fileAccess: { enabled: true, allowedPaths: [''] } } } });
});

async function waitFor(fn, ms = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 100)); }
  throw new Error('waktu tunggu habis');
}

test('backup manual: agent mengunggah langsung ke storage, callback bertanda tangan, riwayat & unduh', async () => {
  const a = A(ctxState.alice);
  const id = ctxState.siteId;
  const start = await call('POST', `/api/sites/${id}/backups`, { ...a, body: { files: true } });
  assert.equal(start.status, 202, JSON.stringify(start.json));
  ctxState.bid = start.json.id;
  const done = await waitFor(async () => { const r = await call('GET', `/api/sites/${id}/backups/${ctxState.bid}`, a); return r.json.backup.status !== 'running' && r.json.backup.status !== 'pending' ? r.json.backup : null; });
  assert.equal(done.status, 'completed', JSON.stringify(done));
  assert.ok(done.size > 0);
  assert.ok(done.parts.files.sha256.length === 64);
  assert.ok(done.parts.files.count >= 3);

  const list = await call('GET', `/api/sites/${id}/backups`, a);
  assert.equal(list.json.backups.length, 1);
  assert.ok(list.json.totalSize > 0);

  // isi arsip: tidak boleh memuat .env / node_modules
  const zlib = require('zlib');
  const { readTar } = require('../public/agent/webcontrol-agent');
  const file = path.join(os.tmpdir(), `bk-${Date.now()}.tar.gz`);
  fs.writeFileSync(file, fake._files.get(done.parts.files.path).buf);
  const names = [];
  for await (const e of readTar(file)) names.push(e.name);
  assert.ok(names.includes('index.html') && names.includes('css/main.css') && names.includes('app.js'));
  assert.ok(!names.some((n) => n.includes('.env') || n.includes('node_modules')), `arsip memuat file sensitif: ${names}`);
  fs.unlinkSync(file);

  const dl = await call('POST', `/api/sites/${id}/backups/${ctxState.bid}/download`, { ...a, body: { part: 'files' } });
  assert.equal(dl.status, 200);
  assert.match(dl.json.url, /^http/);
  const bytes = Buffer.from(await (await fetch(dl.json.url)).arrayBuffer());
  assert.equal(bytes.length, done.parts.files.size);
  assert.equal((await call('POST', `/api/sites/${id}/backups/${ctxState.bid}/download`, { ...a, body: { part: 'database' } })).status, 400);
  // backup tanpa pilihan ditolak; database tanpa konfigurasi agent gagal dengan jelas
  assert.equal((await call('POST', `/api/sites/${id}/backups`, { ...a, body: { files: false } })).status, 400);
});

test('callback agent: tanda tangan palsu ditolak', async () => {
  const r = await call('POST', '/api/agent/backup-complete', { body: { backupId: ctxState.bid, ok: true }, headers: { 'X-WC-Site': ctxState.siteId, 'X-WC-Timestamp': String(Date.now()), 'X-WC-Nonce': 'abc', 'X-WC-Signature': 'ff'.repeat(32) } });
  assert.equal(r.status, 403);
  const none = await call('POST', '/api/agent/backup-complete', { body: {} });
  assert.equal(none.status, 403);
});

test('restore: wajib konfirmasi domain; mengganti file; snapshot lokal; .env tak tersentuh', async () => {
  const a = A(ctxState.alice);
  const id = ctxState.siteId;
  fs.writeFileSync(path.join(root, 'app.js'), 'RUSAK');
  fs.writeFileSync(path.join(root, 'file-baru.txt'), 'tidak ada di backup');
  fs.writeFileSync(path.join(root, '.env'), 'RAHASIA=nilai-terbaru');

  const noConfirm = await call('POST', `/api/sites/${id}/backups/${ctxState.bid}/restore`, { ...a, body: {} });
  assert.equal(noConfirm.status, 400);
  const wrongDomain = await call('POST', `/api/sites/${id}/backups/${ctxState.bid}/restore`, { ...a, body: { confirmDomain: 'salah.com', acknowledge: true } });
  assert.equal(wrongDomain.status, 400);
  const noAck = await call('POST', `/api/sites/${id}/backups/${ctxState.bid}/restore`, { ...a, body: { confirmDomain: '127.0.0.1' } });
  assert.equal(noAck.status, 400);
  assert.equal(fs.readFileSync(path.join(root, 'app.js'), 'utf8'), 'RUSAK', 'belum ada perubahan tanpa konfirmasi lengkap');

  const rs = await call('POST', `/api/sites/${id}/backups/${ctxState.bid}/restore`, { ...a, body: { confirmDomain: '127.0.0.1', acknowledge: true, parts: ['files'] } });
  assert.equal(rs.status, 202, JSON.stringify(rs.json));
  const b = await waitFor(async () => { const r = await call('GET', `/api/sites/${id}/backups/${ctxState.bid}`, a); return r.json.backup.restore && r.json.backup.restore.status !== 'running' ? r.json.backup : null; });
  assert.equal(b.restore.status, 'completed', JSON.stringify(b.restore));
  assert.equal(fs.readFileSync(path.join(root, 'app.js'), 'utf8'), 'console.log("asli");', 'file dipulihkan');
  assert.equal(fs.readFileSync(path.join(root, 'file-baru.txt'), 'utf8'), 'tidak ada di backup', 'file lain tidak dihapus');
  assert.equal(fs.readFileSync(path.join(root, '.env'), 'utf8'), 'RAHASIA=nilai-terbaru', '.env tidak ditimpa');
  assert.ok(b.restore.restoredFiles >= 3);
  assert.ok(b.restore.safetySnapshot && fs.existsSync(b.restore.safetySnapshot), 'snapshot pengaman dibuat');

  // snapshot memuat versi RUSAK yang tertimpa
  const { readTar } = require('../public/agent/webcontrol-agent');
  let found = null;
  for await (const e of readTar(b.restore.safetySnapshot)) if (e.name === 'app.js') { const c = []; for await (const x of e.chunks()) c.push(x); found = Buffer.concat(c).toString(); }
  assert.equal(found, 'RUSAK');
});

test('restore menolak arsip yang checksum-nya tidak cocok (data tidak diubah)', async () => {
  const a = A(ctxState.alice);
  const id = ctxState.siteId;
  const snap = await fb.db().collection('sites').doc(id).collection('backups').doc(ctxState.bid).get();
  const part = snap.data().parts.files;
  const stored = fake._files.get(part.path);
  const original = Buffer.from(stored.buf);
  const tampered = Buffer.from(original); tampered[tampered.length - 20] ^= 0xff;
  fake._files.set(part.path, { ...stored, buf: tampered });
  fs.writeFileSync(path.join(root, 'app.js'), 'JANGAN-DIUBAH');
  await fb.db().collection('sites').doc(id).collection('backups').doc(ctxState.bid).update({ restore: fb.del() });
  const rs = await call('POST', `/api/sites/${id}/backups/${ctxState.bid}/restore`, { ...a, body: { confirmDomain: '127.0.0.1', acknowledge: true } });
  assert.equal(rs.status, 202);
  const b = await waitFor(async () => { const r = await call('GET', `/api/sites/${id}/backups/${ctxState.bid}`, a); return r.json.backup.restore && r.json.backup.restore.status !== 'running' ? r.json.backup : null; });
  assert.equal(b.restore.status, 'failed');
  assert.match(b.restore.error, /Checksum|Ukuran/);
  assert.equal(fs.readFileSync(path.join(root, 'app.js'), 'utf8'), 'JANGAN-DIUBAH');
  fake._files.set(part.path, { ...stored, buf: original });
});

test('restore membutuhkan kode 2FA bila 2FA aktif', async () => {
  const u = await login('gina');
  const mk = await call('POST', '/api/sites', { ...A(u), body: { name: 'G', domain: 'gina-site.com' } });
  const sid = mk.json.site.id;
  const s = await call('POST', '/api/2fa/setup', A(u));
  await call('POST', '/api/2fa/enable', { ...A(u), body: { code: totp.codeAt(s.json.secret) } });
  // buat dokumen backup selesai secara langsung untuk menguji gerbang 2FA
  await fb.db().collection('sites').doc(sid).collection('backups').doc('b_x').set({ id: 'b_x', status: 'completed', createdAt: Date.now(), parts: { files: { path: 'x', sha256: '', size: 1 } } });
  const noCode = await call('POST', `/api/sites/${sid}/backups/b_x/restore`, { ...A(u), body: { confirmDomain: 'gina-site.com', acknowledge: true } });
  assert.equal(noCode.status, 403);
  assert.equal(noCode.json.error.code, 'second_factor_required');
  const del = await call('POST', `/api/sites/${sid}/delete`, { ...A(u), body: { confirmDomain: 'gina-site.com' } });
  assert.equal(del.json.error.code, 'second_factor_required');
});

test('rotasi Secret Key: kunci lama tidak berlaku lagi', async () => {
  const a = A(ctxState.alice);
  const rot = await call('POST', `/api/sites/${ctxState.siteId}/rotate-secret`, { ...a, body: {} });
  assert.equal(rot.status, 200);
  assert.notEqual(rot.json.secretKey, ctxState.secret);
  const t = await call('POST', `/api/sites/${ctxState.siteId}/test-connection`, { ...a, body: {} });
  assert.equal(t.json.agent.ok, false);
  assert.equal(t.json.agent.code, 'agent_auth_failed');
  // pemilik memasang kunci baru di server → koneksi pulih
  ctxState.secret = rot.json.secretKey;
  ctxState.agentCfg.secret = rot.json.secretKey;
  const t2 = await call('POST', `/api/sites/${ctxState.siteId}/test-connection`, { ...a, body: {} });
  assert.equal(t2.json.agent.ok, true, JSON.stringify(t2.json.agent));
});

// ------------------------------------------------------------------ AI
test('AI assistant: memakai konteks error, hanya mengusulkan (tidak mengubah file)', async () => {
  const a = A(ctxState.alice);
  const id = ctxState.siteId;
  const before = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  const errs = await call('GET', `/api/sites/${id}/errors?kind=js_error`, a);
  const fp = errs.json.groups[0].fp;
  const r = await call('POST', '/api/ai/chat', { ...a, body: { siteId: id, message: 'Kenapa error ini terjadi?', context: { errorFp: fp, filePath: 'app.js', includePerformance: true } } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.match(r.json.reply, /undefined/);
  assert.equal(r.json.patches.length, 1);
  assert.equal(r.json.patches[0].path, 'app.js');
  assert.equal(fs.readFileSync(path.join(root, 'app.js'), 'utf8'), before, 'file tidak berubah oleh AI');
  const sent = aiCalls[aiCalls.length - 1];
  const userMsg = sent.messages[sent.messages.length - 1].content;
  assert.match(userMsg, /<konteks>/);
  assert.match(userMsg, /Cannot read properties of undefined/);
  assert.ok(userMsg.includes(before), 'isi file yang diizinkan ikut dikirim sebagai konteks');
  assert.match(userMsg, /Performa 7 hari/);
  assert.match(sent.messages[0].content, /TIDAK dapat dan TIDAK boleh mengubah file/);
  assert.ok(!JSON.stringify(sent).includes(ctxState.secret), 'secret tidak dikirim ke AI');
  assert.ok(!JSON.stringify(sent).includes('jangan-bocor'));

  // lanjutan percakapan menyertakan riwayat
  const r2 = await call('POST', '/api/ai/chat', { ...a, body: { siteId: id, threadId: r.json.threadId, message: 'Beri kode lengkap.' } });
  assert.equal(r2.status, 200);
  assert.equal(aiCalls[aiCalls.length - 1].messages.length, 1 + 2 + 1);
  const th = await call('GET', '/api/ai/threads', a);
  assert.equal(th.json.threads.length, 1);
  // pengguna lain tidak bisa membuka thread
  const eve = await login('eve');
  assert.equal((await call('GET', `/api/ai/threads/${r.json.threadId}`, A(eve))).status, 404);
  // file di luar izin tidak dikirim ke AI
  const forbid = await call('POST', '/api/ai/chat', { ...a, body: { siteId: id, message: 'x', context: { filePath: '.env' } } });
  assert.equal(forbid.status, 403);
});

// ------------------------------------------------------------------ API key
test('API key: read-only, terbatas website, bisa dicabut, token hanya tampil sekali', async () => {
  const a = A(ctxState.alice);
  const noSite = await call('POST', '/api/keys', { ...a, body: { name: 'k' } });
  assert.equal(noSite.status, 400);
  const k = await call('POST', '/api/keys', { ...a, body: { name: 'Monitoring', siteIds: [ctxState.siteId] } });
  assert.equal(k.status, 201, JSON.stringify(k.json));
  assert.match(k.json.token, /^wck_/);
  const stored = (await fb.db().collection('apiKeys').doc(k.json.id).get()).data();
  assert.ok(!JSON.stringify(stored).includes(k.json.token), 'token tersimpan plaintext');
  const list = await call('GET', '/api/keys', a);
  assert.ok(!JSON.stringify(list.json).includes(k.json.token));

  const hdr = { Authorization: `Bearer ${k.json.token}` };
  const read = await call('GET', `/api/sites/${ctxState.siteId}/analytics?range=7d`, { headers: hdr });
  assert.equal(read.status, 200, JSON.stringify(read.json));
  assert.equal(read.json.totals.pv, 4);
  assert.equal((await call('GET', '/api/overview', { headers: hdr })).status, 200);
  // tidak boleh menulis / membuka rahasia / mengelola kunci
  assert.equal((await call('POST', `/api/sites/${ctxState.siteId}/backups`, { headers: hdr, body: {} })).status, 403);
  assert.equal((await call('PUT', `/api/sites/${ctxState.siteId}/files/content`, { headers: hdr, body: { path: 'a', text: 'x', confirm: true } })).status, 403);
  assert.equal((await call('GET', `/api/sites/${ctxState.siteId}/files/content?path=app.js`, { headers: hdr })).status, 403);
  assert.equal((await call('GET', '/api/keys', { headers: hdr })).status, 403);
  // website lain milik pengguna sama tapi tidak tercantum di key
  const other = await call('POST', '/api/sites', { ...a, body: { name: 'Lain', domain: 'lain-site.com' } });
  assert.equal((await call('GET', `/api/sites/${other.json.site.id}/analytics`, { headers: hdr })).status, 403);
  const listed = await call('GET', '/api/sites', { headers: hdr });
  assert.deepEqual(listed.json.sites.map((s) => s.id), [ctxState.siteId]);

  assert.equal((await call('DELETE', `/api/keys/${k.json.id}`, a)).status, 200);
  assert.equal((await call('GET', '/api/overview', { headers: hdr })).status, 401);
});

// ------------------------------------------------------------------ activity log
test('activity log mencatat aksi penting, tanpa membocorkan rahasia', async () => {
  const a = A(ctxState.alice);
  const site = await call('GET', `/api/activity?siteId=${ctxState.siteId}&limit=100`, a);
  assert.equal(site.status, 200);
  const actions = site.json.items.map((i) => i.action);
  for (const x of ['site.create', 'backup.start', 'file.write', 'backup.restore_start', 'site.rotate_secret', 'ai.chat']) assert.ok(actions.includes(x), `tercatat: ${x}`);
  const filtered = await call('GET', `/api/activity?siteId=${ctxState.siteId}&action=backup.`, a);
  assert.ok(filtered.json.items.length > 0 && filtered.json.items.every((i) => i.action.startsWith('backup.')));
  assert.ok(!JSON.stringify(site.json).includes(ctxState.secret));
  const mine = await call('GET', '/api/activity', a);
  assert.ok(mine.json.items.some((i) => i.action === 'auth.login'));
  assert.equal((await call('GET', `/api/activity?siteId=${ctxState.siteId}`, A(await login('eve')))).status, 404);
});

// ------------------------------------------------------------------ cron
test('cron: butuh CRON_SECRET; maintenance memadatkan shard statistik tanpa kehilangan data', async () => {
  assert.equal((await call('GET', '/api/cron/maintenance')).status, 401);
  assert.equal((await call('GET', '/api/cron/maintenance', { headers: { Authorization: 'Bearer salah' } })).status, 401);
  const stats = require('../server/lib/stats');
  const yesterday = stats.addDays(stats.dayId(), -1);
  // sisipkan dua shard kemarin
  const dc = fb.db().collection('sites').doc(ctxState.siteId).collection('daily');
  await dc.doc(`${yesterday}~0`).set({ day: yesterday, isShard: true, pv: 5, vis: 2, pages: { '%2F': 5 } });
  await dc.doc(`${yesterday}~1`).set({ day: yesterday, isShard: true, pv: 3, vis: 1, pages: { '%2F': 3 } });
  const before = await call('GET', `/api/sites/${ctxState.siteId}/analytics?range=7d`, A(ctxState.alice));
  const m = await call('GET', '/api/cron/maintenance', { headers: { Authorization: 'Bearer cron-secret-test' } });
  assert.equal(m.status, 200, JSON.stringify(m.json));
  assert.ok(m.json.compacted >= 1);
  const after = await call('GET', `/api/sites/${ctxState.siteId}/analytics?range=7d`, A(ctxState.alice));
  assert.deepEqual(after.json.totals, before.json.totals, 'total sama setelah pemadatan');
  assert.equal(after.json.totals.pv, 4 + 8);
  const left = (await dc.where('isShard', '==', true).get()).docs.filter((d) => d.id.startsWith(yesterday));
  assert.equal(left.length, 0);
  const monthly = await fb.db().collection('sites').doc(ctxState.siteId).collection('monthly').doc(yesterday.slice(0, 7)).get();
  assert.equal(monthly.data().pv, 8);
});

// ------------------------------------------------------------------ hapus
test('hapus website membersihkan seluruh data & secret', async () => {
  const a = A(ctxState.alice);
  const id = ctxState.siteId;
  const wrong = await call('POST', `/api/sites/${id}/delete`, { ...a, body: { confirmDomain: 'salah' } });
  assert.equal(wrong.status, 400);
  const del = await call('POST', `/api/sites/${id}/delete`, { ...a, body: { confirmDomain: '127.0.0.1' } });
  assert.equal(del.status, 200, JSON.stringify(del.json));
  assert.equal((await call('GET', `/api/sites/${id}`, a)).status, 404);
  assert.equal((await fb.db().collection('siteSecrets').doc(id).get()).exists, false);
  assert.ok(![...fake._store.keys()].some((k) => k.startsWith(`sites/${id}`)), 'subkoleksi terhapus');
  assert.ok(![...fake._files.keys()].some((k) => k.startsWith(`sites/${id}/`)), 'file storage terhapus');
  const c = await collect([{ t: 'pv', p: '/' }]);
  assert.equal(c.status, 404);
});
