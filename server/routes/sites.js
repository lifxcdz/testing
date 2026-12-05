'use strict';
// Website Manager: CRUD website, Site ID + Secret Key, status koneksi, anggota, panduan pemasangan.
const fb = require('../lib/firebase');
const env = require('../lib/env');
const audit = require('../lib/audit');
const storage = require('../lib/storage');
const stats = require('../lib/stats');
const { bad, conflict, forbidden, notFound } = require('../lib/errors');
const S = require('../lib/sites');
const { callAgent, agentUrl } = require('../lib/agentClient');
const { requireSecondFactor } = require('../lib/twofactor');
const { normalize } = require('../lib/paths');
const { safeFetch, describeNetError } = require('../lib/safeFetch');

const sitesCol = () => fb.db().collection('sites');

function publicSite(site, role) {
  const c = site.connection || {};
  const now = Date.now();
  const sdkOk = c.sdkLastSeen && now - c.sdkLastSeen < 24 * 3600000;
  const agentOk = c.agentLastOk && now - c.agentLastOk < 48 * 3600000;
  return {
    id: site.id, name: site.name, domain: site.domain, description: site.description || '', status: site.status || 'active',
    role, createdAt: site.createdAt, settings: site.settings || {},
    connection: {
      sdkLastSeen: c.sdkLastSeen || null, sdkVersion: c.sdkVersion || null, agentLastOk: c.agentLastOk || null,
      agentVersion: c.agentVersion || null, sdkConnected: !!sdkOk, agentConnected: !!agentOk,
      state: sdkOk || agentOk ? 'connected' : 'waiting',
    },
    monitor: site.monitor || null,
    memberCount: Object.keys(site.members || {}).length,
    secretHint: undefined,
  };
}

const DEFAULT_SETTINGS = {
  monitoring: { enabled: true, path: '/', expectStatus: 0, keyword: '' },
  alertThresholds: { responseMs: 3000 },
  allowLocalhost: false,
  extraOrigins: [],
  agentUrl: '',
  fileAccess: { enabled: false, allowedPaths: [] },
  backup: { enabled: false, frequency: 'daily', retention: 7, files: true, database: false, includePaths: [], excludePaths: [] },
};

function sanitizeSettings(input, domain, current = DEFAULT_SETTINGS) {
  const out = JSON.parse(JSON.stringify(current));
  if (!input || typeof input !== 'object') return out;
  if (input.monitoring) {
    const m = input.monitoring;
    if (m.enabled != null) out.monitoring.enabled = !!m.enabled;
    if (m.path != null) {
      const p = String(m.path).trim() || '/';
      if (!p.startsWith('/') || p.length > 200) throw bad('invalid_setting', 'Path monitor harus diawali "/"');
      out.monitoring.path = p;
    }
    if (m.expectStatus != null) {
      const n = parseInt(m.expectStatus, 10);
      if (!(n === 0 || (n >= 100 && n <= 599))) throw bad('invalid_setting', 'Status yang diharapkan harus 0 (2xx/3xx) atau kode 100-599');
      out.monitoring.expectStatus = n;
    }
    if (m.keyword != null) out.monitoring.keyword = String(m.keyword).slice(0, 100);
  }
  if (input.alertThresholds && input.alertThresholds.responseMs != null) {
    const n = parseInt(input.alertThresholds.responseMs, 10);
    if (!(n >= 200 && n <= 60000)) throw bad('invalid_setting', 'Ambang respons 200-60000 ms');
    out.alertThresholds.responseMs = n;
  }
  if (input.allowLocalhost != null) out.allowLocalhost = !!input.allowLocalhost;
  if (Array.isArray(input.extraOrigins)) {
    out.extraOrigins = [...new Set(input.extraOrigins.map((h) => String(h).trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '')).filter(Boolean))].slice(0, 10);
    for (const h of out.extraOrigins) if (!/^[a-z0-9.-]{3,253}$/.test(h)) throw bad('invalid_setting', `Origin tambahan tidak valid: ${h}`);
  }
  if (input.agentUrl != null) out.agentUrl = input.agentUrl ? S.parseUrlForSite(String(input.agentUrl).trim(), domain, 'URL Agent') : '';
  if (input.fileAccess) {
    const f = input.fileAccess;
    if (f.enabled != null) out.fileAccess.enabled = !!f.enabled;
    if (Array.isArray(f.allowedPaths)) {
      out.fileAccess.allowedPaths = [...new Set(f.allowedPaths.map((p) => normalize(p)))].slice(0, 30);
    }
  }
  if (input.backup) {
    const b = input.backup;
    if (b.enabled != null) out.backup.enabled = !!b.enabled;
    if (b.frequency != null) {
      if (!['daily', 'weekly'].includes(b.frequency)) throw bad('invalid_setting', 'Frekuensi backup: daily atau weekly');
      out.backup.frequency = b.frequency;
    }
    if (b.retention != null) {
      const n = parseInt(b.retention, 10);
      if (!(n >= 1 && n <= 60)) throw bad('invalid_setting', 'Retensi backup 1-60');
      out.backup.retention = n;
    }
    if (b.files != null) out.backup.files = !!b.files;
    if (b.database != null) out.backup.database = !!b.database;
    if (Array.isArray(b.includePaths)) out.backup.includePaths = b.includePaths.map((p) => normalize(p)).slice(0, 30);
    if (Array.isArray(b.excludePaths)) out.backup.excludePaths = b.excludePaths.map((p) => normalize(p)).slice(0, 30);
  }
  return out;
}

async function deleteSiteData(siteId) {
  const ref = sitesCol().doc(siteId);
  await storage.removePrefix(`sites/${siteId}/`).catch(() => {});
  await fb.db().recursiveDelete(ref);
  await fb.db().collection('siteSecrets').doc(siteId).delete();
  const keys = await fb.db().collection('apiKeys').where('siteIds', 'array-contains', siteId).get();
  const batch = fb.db().batch();
  keys.forEach((d) => batch.delete(d.ref));
  await batch.commit();
  S.dropPublicSite(siteId);
}

module.exports = (api) => {
  api.get('/sites', async (ctx) => {
    const snap = await sitesCol().where(`members.${ctx.user.uid}`, 'in', ['owner', 'admin', 'viewer']).get();
    const sites = [];
    snap.forEach((d) => {
      const s = { id: d.id, ...d.data() };
      if (ctx.user.siteIds && !ctx.user.siteIds.includes(s.id)) return;
      sites.push(publicSite(s, s.members[ctx.user.uid]));
    });
    sites.sort((a, b) => a.name.localeCompare(b.name));
    return { sites, limit: env.maxSitesPerUser() };
  });

  api.post('/sites', async (ctx) => {
    const name = String(ctx.body.name || '').trim().slice(0, 80);
    if (!name) throw bad('invalid_name', 'Nama website wajib diisi');
    const domain = S.parseDomain(ctx.body.domain);
    const owned = await sitesCol().where(`members.${ctx.user.uid}`, '==', 'owner').get();
    if (owned.size >= env.maxSitesPerUser()) throw forbidden(`Batas ${env.maxSitesPerUser()} website per akun tercapai`, 'site_limit');
    if (owned.docs.some((d) => d.data().domain === domain)) throw conflict('Anda sudah menambahkan domain ini');

    const id = S.newSiteId();
    const secret = S.newSecret();
    const site = {
      name, domain, description: String(ctx.body.description || '').slice(0, 300), status: 'active',
      ownerUid: ctx.user.uid, members: { [ctx.user.uid]: 'owner' }, memberUids: [ctx.user.uid],
      createdAt: Date.now(), settings: sanitizeSettings(ctx.body.settings, domain), connection: {},
    };
    await sitesCol().doc(id).set(site);
    await S.storeSecret(id, secret, ctx.user.uid);
    await audit.log(ctx, 'site.create', { domain, name }, id);
    ctx.status = 201;
    // Secret Key hanya ditampilkan SEKALI di sini.
    return { site: publicSite({ id, ...site }, 'owner'), secretKey: secret, install: installGuide(id, domain) };
  });

  api.get('/sites/:id', async (ctx) => {
    const { site, role } = await S.requireSite(ctx, ctx.params.id);
    const sec = await fb.db().collection('siteSecrets').doc(site.id).get();
    return { site: publicSite(site, role), secretHint: sec.exists ? '••••' + sec.data().hint : null, install: installGuide(site.id, site.domain) };
  });

  api.patch('/sites/:id', async (ctx) => {
    const { site } = await S.requireSite(ctx, ctx.params.id, 'admin');
    const upd = {};
    if (ctx.body.name != null) {
      const n = String(ctx.body.name).trim().slice(0, 80);
      if (!n) throw bad('invalid_name', 'Nama tidak boleh kosong');
      upd.name = n;
    }
    if (ctx.body.description != null) upd.description = String(ctx.body.description).slice(0, 300);
    if (ctx.body.status != null) {
      if (!['active', 'paused'].includes(ctx.body.status)) throw bad('invalid_status', 'Status harus active atau paused');
      upd.status = ctx.body.status;
    }
    if (ctx.body.domain != null && S.parseDomain(ctx.body.domain) !== site.domain) {
      const { role } = await S.requireSite(ctx, site.id, 'owner');
      if (role !== 'owner') throw forbidden('Hanya pemilik yang boleh mengganti domain');
      upd.domain = S.parseDomain(ctx.body.domain);
    }
    if (ctx.body.settings) upd.settings = sanitizeSettings(ctx.body.settings, upd.domain || site.domain, { ...DEFAULT_SETTINGS, ...(site.settings || {}) });
    if (!Object.keys(upd).length) throw bad('nothing_to_update', 'Tidak ada perubahan');
    await sitesCol().doc(site.id).update(upd);
    S.dropPublicSite(site.id);
    await audit.log(ctx, 'site.update', { fields: Object.keys(upd) }, site.id);
    return { ok: true };
  });

  api.post('/sites/:id/delete', async (ctx) => {
    const { site } = await S.requireSite(ctx, ctx.params.id, 'owner');
    if (ctx.body.confirmDomain !== site.domain) throw bad('confirm_required', `Ketik domain "${site.domain}" untuk konfirmasi`);
    await requireSecondFactor(ctx);
    await audit.log(ctx, 'site.delete', { domain: site.domain });
    await deleteSiteData(site.id);
    return { ok: true };
  });

  // Rotasi Secret Key: kunci lama langsung tidak berlaku. Ditampilkan sekali.
  api.post('/sites/:id/rotate-secret', async (ctx) => {
    const { site } = await S.requireSite(ctx, ctx.params.id, 'owner');
    await requireSecondFactor(ctx);
    const secret = S.newSecret();
    await S.storeSecret(site.id, secret, site.ownerUid);
    await sitesCol().doc(site.id).update({ 'connection.agentLastOk': fb.del() });
    await audit.log(ctx, 'site.rotate_secret', {}, site.id);
    return { secretKey: secret };
  });

  // Uji koneksi: SDK (data masuk) dan Agent (ping bertanda tangan).
  api.post('/sites/:id/test-connection', async (ctx) => {
    const { site } = await S.requireSite(ctx, ctx.params.id, 'admin');
    const result = { sdk: { ok: false }, agent: { ok: false }, http: { ok: false } };
    const c = site.connection || {};
    if (c.sdkLastSeen) result.sdk = { ok: Date.now() - c.sdkLastSeen < 24 * 3600000, lastSeen: c.sdkLastSeen, version: c.sdkVersion };
    else result.sdk.message = 'Belum ada data dari SDK. Pasang snippet lalu buka website Anda sekali.';

    try {
      const r = await safeFetch(`https://${site.domain}/`, { timeoutMs: 10000, maxBytes: 512 * 1024, allowHttp: env.allowPrivateTargets() });
      const html = r.body.toString('utf8');
      result.http = { ok: r.status < 500, status: r.status, ms: r.totalMs, snippetFound: html.includes(site.id) };
    } catch (e) {
      result.http = { ok: false, message: describeNetError(e) };
    }

    try {
      const info = await callAgent(site, 'ping', {}, { timeoutMs: 12000 });
      result.agent = { ok: true, version: info.version, features: info.features, time: info.time };
      await sitesCol().doc(site.id).update({ 'connection.agentLastOk': Date.now(), 'connection.agentVersion': String(info.version || '') });
    } catch (e) {
      result.agent = { ok: false, code: e.code, message: e.message };
    }
    await audit.log(ctx, 'site.test_connection', { sdk: result.sdk.ok, agent: result.agent.ok }, site.id);
    return result;
  });

  // ---------- anggota ----------
  api.get('/sites/:id/members', async (ctx) => {
    const { site } = await S.requireSite(ctx, ctx.params.id);
    const members = [];
    for (const [uid, role] of Object.entries(site.members || {})) {
      let email = null;
      try { email = (await fb.auth().getUser(uid)).email; } catch (e) { /* abaikan */ }
      members.push({ uid, role, email });
    }
    return { members };
  });

  api.post('/sites/:id/members', async (ctx) => {
    const { site } = await S.requireSite(ctx, ctx.params.id, 'owner');
    const role = ctx.body.role;
    if (!['admin', 'viewer'].includes(role)) throw bad('invalid_role', 'Peran harus admin atau viewer');
    let target;
    try { target = await fb.auth().getUserByEmail(String(ctx.body.email || '').trim().toLowerCase()); } catch (e) { throw notFound('Pengguna dengan email tersebut belum terdaftar di WebControl'); }
    if (site.members[target.uid]) throw conflict('Pengguna sudah menjadi anggota');
    await sitesCol().doc(site.id).update({ [`members.${target.uid}`]: role, memberUids: [...site.memberUids, target.uid] });
    await audit.log(ctx, 'site.member_add', { email: target.email, role }, site.id);
    return { ok: true };
  });

  api.del('/sites/:id/members/:uid', async (ctx) => {
    const { site } = await S.requireSite(ctx, ctx.params.id, 'owner');
    if (ctx.params.uid === site.ownerUid) throw bad('cannot_remove_owner', 'Pemilik tidak dapat dihapus');
    if (!site.members[ctx.params.uid]) throw notFound('Anggota tidak ditemukan');
    await sitesCol().doc(site.id).update({ [`members.${ctx.params.uid}`]: fb.del(), memberUids: site.memberUids.filter((u) => u !== ctx.params.uid) });
    await audit.log(ctx, 'site.member_remove', { uid: ctx.params.uid }, site.id);
    return { ok: true };
  });
};

function installGuide(siteId, domain) {
  const base = env.appUrl();
  return {
    siteId,
    sdkSnippet: `<script async src="${base}/sdk/webcontrol.js" data-site="${siteId}"></script>`,
    agentDownload: `${base}/agent/webcontrol-agent.js`,
    collectEndpoint: `${base}/api/collect`,
    agentUrlDefault: `https://${domain}/__webcontrol`,
  };
}

module.exports.deleteSiteData = deleteSiteData;
module.exports.sanitizeSettings = sanitizeSettings;
module.exports.DEFAULT_SETTINGS = DEFAULT_SETTINGS;
module.exports.publicSite = publicSite;
