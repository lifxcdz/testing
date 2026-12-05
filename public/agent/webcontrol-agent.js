#!/usr/bin/env node
/*!
 * WebControl Agent v1.0.0  (Node.js >= 18, tanpa dependensi)
 *
 * Dipasang di server website Anda. Melayani perintah dari dashboard WebControl:
 * ping, listDir, readFile, writeFile, mkdir, remove, backup, restore.
 *
 * Keamanan:
 *  - Setiap permintaan ditandatangani HMAC-SHA256 dengan Secret Key (tidak pernah dikirim lewat jaringan),
 *    dengan timestamp ±2 menit dan nonce sekali pakai (anti-replay).
 *  - Semua jalur dibatasi pada WEBCONTROL_ROOT (+ opsional WEBCONTROL_ALLOWED), tahan path traversal & symlink escape.
 *  - File sensitif (.env, kunci privat, .git, node_modules, dll.) TIDAK PERNAH dibaca, ditulis, di-backup, atau dipulihkan.
 *  - Backup diunggah langsung ke storage lewat signed URL (host dibatasi); kredensial database hanya ada di server Anda.
 *  - Restore selalu membuat snapshot lokal dari data yang akan ditimpa.
 */
'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { spawn } = require('child_process');

const VERSION = '1.0.0';
const SIG_PATH = '/agent';
const MAX_BODY = 6 * 1024 * 1024;

// ---------------------------------------------------------------- util
const sha256 = (d) => crypto.createHash('sha256').update(d).digest('hex');
const hmac = (k, d) => crypto.createHmac('sha256', k).update(d).digest('hex');
const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
class AgentError extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } }

const DENY_SEGMENTS = new Set(['.git', 'node_modules', '.webcontrol', '.ssh', '.aws', '.gnupg']);
const DENY_NAMES = [/^\.env(\..*)?$/i, /\.pem$/i, /\.key$/i, /\.p12$/i, /\.pfx$/i, /^id_(rsa|dsa|ecdsa|ed25519)/i, /\.kdbx$/i, /^\.htpasswd$/i, /^credentials.*\.json$/i, /^service-?account.*\.json$/i, /^secrets?(\.|$)/i];

function normRel(p) {
  const s = String(p == null ? '' : p).replace(/\\/g, '/');
  if (s.includes('\0') || s.length > 500) throw new AgentError('Jalur tidak valid');
  const out = [];
  for (const seg of s.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') throw new AgentError('Jalur tidak boleh memuat ".."');
    out.push(seg);
  }
  return out.join('/');
}
function isDenied(rel) {
  const segs = rel.split('/').filter(Boolean);
  if (segs.some((s) => DENY_SEGMENTS.has(s.toLowerCase()))) return true;
  const name = segs[segs.length - 1] || '';
  return DENY_NAMES.some((re) => re.test(name));
}

// ---------------------------------------------------------------- config
function configFromEnv(env = process.env) {
  const db = env.WEBCONTROL_DB_TYPE ? {
    type: env.WEBCONTROL_DB_TYPE, host: env.WEBCONTROL_DB_HOST, port: env.WEBCONTROL_DB_PORT, user: env.WEBCONTROL_DB_USER,
    password: env.WEBCONTROL_DB_PASSWORD, name: env.WEBCONTROL_DB_NAME, path: env.WEBCONTROL_DB_PATH, uri: env.WEBCONTROL_DB_URI,
  } : null;
  return {
    siteId: env.WEBCONTROL_SITE_ID,
    secret: env.WEBCONTROL_SECRET,
    root: env.WEBCONTROL_ROOT || process.cwd(),
    allowed: (env.WEBCONTROL_ALLOWED || '').split(',').map((s) => s.trim()).filter(Boolean),
    dataDir: env.WEBCONTROL_DATA_DIR || path.join(os.homedir(), '.webcontrol', env.WEBCONTROL_SITE_ID || 'site'),
    appUrl: (env.WEBCONTROL_APP_URL || '').replace(/\/+$/, ''),
    allowAnyStorage: env.WEBCONTROL_ALLOW_ANY_STORAGE === '1',
    allowInsecure: env.WEBCONTROL_ALLOW_INSECURE === '1',
    maxFileBytes: parseInt(env.WEBCONTROL_MAX_FILE_BYTES || '3145728', 10),
    db,
  };
}

// ---------------------------------------------------------------- tar (ustar) tanpa dependensi
function tarHeader(name, size, mtime, mode, type) {
  const h = Buffer.alloc(512);
  let nm = name, prefix = '';
  if (Buffer.byteLength(nm) > 100) {
    const i = nm.lastIndexOf('/', 155 + 100);
    let cut = -1;
    for (let k = nm.indexOf('/'); k !== -1; k = nm.indexOf('/', k + 1)) {
      if (Buffer.byteLength(nm.slice(0, k)) <= 155 && Buffer.byteLength(nm.slice(k + 1)) <= 100) cut = k;
    }
    if (cut < 0 || i < 0) return null;
    prefix = nm.slice(0, cut); nm = nm.slice(cut + 1);
  }
  h.write(nm, 0, 100, 'utf8');
  h.write(((mode & 0o7777) || 0o644).toString(8).padStart(7, '0') + '\0', 100);
  h.write('0000000\0', 108); h.write('0000000\0', 116);
  h.write(size.toString(8).padStart(11, '0') + '\0', 124);
  h.write(Math.floor(mtime / 1000).toString(8).padStart(11, '0') + '\0', 136);
  h.write('        ', 148);
  h.write(type, 156);
  h.write('ustar\0', 257); h.write('00', 263);
  h.write(prefix, 345, 155, 'utf8');
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += h[i];
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  return h;
}

class TarGzWriter {
  constructor(file) {
    this.gz = zlib.createGzip({ level: 6 });
    this.out = fs.createWriteStream(file);
    this.hash = crypto.createHash('sha256');
    this.bytes = 0;
    this.gz.on('data', (d) => { this.hash.update(d); this.bytes += d.length; });
    this.gz.pipe(this.out);
    this.done = new Promise((res, rej) => { this.out.on('finish', res); this.out.on('error', rej); this.gz.on('error', rej); });
    this.count = 0;
  }
  async write(buf) { if (!this.gz.write(buf)) await new Promise((r) => this.gz.once('drain', r)); }
  async addFile(name, abs, stat) {
    const h = tarHeader(name, stat.size, stat.mtimeMs, stat.mode, '0');
    if (!h) return false;
    await this.write(h);
    let sent = 0;
    await new Promise((resolve, reject) => {
      if (stat.size === 0) return resolve();
      const rs = fs.createReadStream(abs, { start: 0, end: stat.size - 1 });
      rs.on('data', async (c) => { rs.pause(); sent += c.length; await this.write(c); rs.resume(); });
      rs.on('end', resolve); rs.on('error', reject);
    });
    if (sent < stat.size) await this.write(Buffer.alloc(stat.size - sent)); // file menyusut saat dibaca
    const pad = (512 - (stat.size % 512)) % 512;
    if (pad) await this.write(Buffer.alloc(pad));
    this.count++;
    return true;
  }
  async addBuffer(name, buf) {
    const h = tarHeader(name, buf.length, Date.now(), 0o644, '0');
    await this.write(h); await this.write(buf);
    const pad = (512 - (buf.length % 512)) % 512;
    if (pad) await this.write(Buffer.alloc(pad));
    this.count++;
  }
  async finish() {
    await this.write(Buffer.alloc(1024));
    this.gz.end();
    await this.done;
    return { size: this.bytes, sha256: this.hash.digest('hex'), count: this.count };
  }
}

async function* readTar(gzPath) {
  const gunzip = fs.createReadStream(gzPath).pipe(zlib.createGunzip());
  const it = gunzip[Symbol.asyncIterator]();
  let buf = Buffer.alloc(0), eof = false;
  const fill = async () => { if (eof) return false; const r = await it.next(); if (r.done) { eof = true; return false; } buf = buf.length ? Buffer.concat([buf, r.value]) : r.value; return true; };
  const take = async (n) => { while (buf.length < n) { if (!(await fill())) break; } const out = buf.subarray(0, Math.min(n, buf.length)); buf = buf.subarray(out.length); return out; };
  while (true) {
    const h = await take(512);
    if (h.length < 512 || h.every((b) => b === 0)) return;
    const str = (a, b) => { const s = h.subarray(a, b); const z = s.indexOf(0); return s.subarray(0, z < 0 ? s.length : z).toString('utf8'); };
    let chk = 0;
    for (let i = 0; i < 512; i++) chk += i >= 148 && i < 156 ? 32 : h[i];
    if (chk !== parseInt(str(148, 156).trim(), 8)) throw new AgentError('Arsip rusak (checksum header tidak cocok)');
    const prefix = str(345, 500);
    const name = (prefix ? prefix + '/' : '') + str(0, 100);
    const size = parseInt(str(124, 136).trim() || '0', 8);
    const type = String.fromCharCode(h[156] || 48);
    let remaining = size;
    const entry = {
      name, size, type, mode: parseInt(str(100, 108).trim() || '644', 8), mtime: parseInt(str(136, 148).trim() || '0', 8) * 1000,
      async *chunks() { while (remaining > 0) { const c = await take(Math.min(65536, remaining)); if (!c.length) throw new AgentError('Arsip terpotong'); remaining -= c.length; yield c; } },
    };
    yield entry;
    while (remaining > 0) { const c = await take(Math.min(65536, remaining)); if (!c.length) throw new AgentError('Arsip terpotong'); remaining -= c.length; }
    const pad = (512 - (size % 512)) % 512;
    if (pad) await take(pad);
  }
}

// ---------------------------------------------------------------- HTTP keluar (upload/download/callback)
function httpRequest(urlStr, { method, headers, body, bodyFile, size, timeoutMs = 600000, toFile, maxBytes }) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(u, { method, headers }, (res) => {
      if (toFile) {
        const hash = crypto.createHash('sha256');
        let total = 0;
        const ws = fs.createWriteStream(toFile);
        res.on('data', (c) => { total += c.length; if (maxBytes && total > maxBytes) { res.destroy(new Error('Ukuran unduhan melebihi batas')); return; } hash.update(c); });
        res.pipe(ws);
        ws.on('finish', () => resolve({ status: res.statusCode, size: total, sha256: hash.digest('hex') }));
        ws.on('error', reject); res.on('error', reject);
      } else {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
      }
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('Waktu tunggu habis')));
    req.on('error', reject);
    if (bodyFile) fs.createReadStream(bodyFile).pipe(req); else { if (body) req.write(body); req.end(); }
  });
}

// ---------------------------------------------------------------- proses eksternal (database)
function run(cmd, args, { env, stdoutFile, stdinFile } = {}) {
  return new Promise((resolve, reject) => {
    const out = stdoutFile ? fs.openSync(stdoutFile, 'w') : 'ignore';
    const inp = stdinFile ? fs.openSync(stdinFile, 'r') : 'ignore';
    const p = spawn(cmd, args, { env: { ...process.env, ...(env || {}) }, stdio: [inp, out, 'pipe'], shell: false });
    let err = '';
    p.stderr.on('data', (d) => { if (err.length < 4000) err += d; });
    p.on('error', (e) => { closeFds(); reject(new AgentError(e.code === 'ENOENT' ? `Perintah "${cmd}" tidak ditemukan di server` : e.message)); });
    p.on('close', (code) => { closeFds(); code === 0 ? resolve() : reject(new AgentError(`${cmd} gagal (kode ${code}): ${err.trim().slice(0, 400)}`)); });
    function closeFds() { try { if (typeof out === 'number') fs.closeSync(out); } catch (e) {} try { if (typeof inp === 'number') fs.closeSync(inp); } catch (e) {} }
  });
}

// ---------------------------------------------------------------- agen
function createAgent(cfg) {
  if (!cfg.siteId || !cfg.secret) throw new Error('WEBCONTROL_SITE_ID dan WEBCONTROL_SECRET wajib diatur');
  const root = fs.realpathSync(path.resolve(cfg.root));
  const allowed = (cfg.allowed || []).map(normRel);
  const nonces = new Map();
  const busy = { backup: false, restore: false };

  const inAllowed = (rel) => !allowed.length || allowed.some((a) => a === '' || rel === a || rel.startsWith(a + '/'));
  const visible = (rel) => !allowed.length || allowed.some((a) => a === '' || rel === a || rel.startsWith(a + '/') || a.startsWith(rel + '/') || rel === '');

  // Menghasilkan jalur absolut yang dijamin berada di dalam root (termasuk setelah resolusi symlink).
  async function resolveSafe(relInput, { dirOk = true } = {}) {
    const rel = normRel(relInput);
    if (rel && isDenied(rel)) throw new AgentError('Jalur ini termasuk file sensitif dan tidak dapat diakses', 403);
    if (!(dirOk ? visible(rel) : inAllowed(rel))) throw new AgentError('Jalur di luar area yang diizinkan agent', 403);
    const abs = path.join(root, rel);
    let probe = abs;
    while (true) {
      try { const real = await fsp.realpath(probe); if (real !== root && !real.startsWith(root + path.sep)) throw new AgentError('Jalur keluar dari direktori website (symlink)', 403); break; }
      catch (e) { if (e instanceof AgentError) throw e; if (e.code !== 'ENOENT') throw e; const up = path.dirname(probe); if (up === probe) break; probe = up; }
    }
    return { rel, abs };
  }

  // ---- perintah file ----
  const cmds = {
    async ping() {
      return { version: VERSION, time: Date.now(), node: process.version, features: ['files', 'backup', 'restore', cfg.db ? `db:${cfg.db.type}` : null].filter(Boolean), root: path.basename(root), allowed };
    },
    async listDir({ path: p }) {
      const { rel, abs } = await resolveSafe(p);
      let names;
      try { names = await fsp.readdir(abs, { withFileTypes: true }); } catch (e) { throw new AgentError(e.code === 'ENOENT' ? 'Folder tidak ditemukan' : e.code === 'ENOTDIR' ? 'Bukan folder' : e.message); }
      const entries = [];
      for (const d of names) {
        const r = rel ? `${rel}/${d.name}` : d.name;
        if (isDenied(r) || d.isSymbolicLink()) continue;
        if (d.isDirectory() ? !visible(r) : !inAllowed(r)) continue;
        try {
          const st = await fsp.stat(path.join(abs, d.name));
          entries.push({ name: d.name, type: d.isDirectory() ? 'dir' : 'file', size: d.isDirectory() ? null : st.size, mtime: st.mtimeMs });
        } catch (e) { /* abaikan */ }
      }
      return { entries };
    },
    async readFile({ path: p, maxBytes }) {
      const { abs } = await resolveSafe(p, { dirOk: false });
      let st;
      try { st = await fsp.stat(abs); } catch (e) { throw new AgentError('File tidak ditemukan'); }
      if (st.isDirectory()) return { isDir: true };
      const limit = Math.min(maxBytes || cfg.maxFileBytes, cfg.maxFileBytes);
      if (st.size > limit) throw new AgentError(`File terlalu besar (${st.size} B; batas ${limit} B)`);
      const buf = await fsp.readFile(abs);
      return { contentBase64: buf.toString('base64'), size: buf.length, mtime: st.mtimeMs, isDir: false };
    },
    async writeFile({ path: p, contentBase64 }) {
      const { rel, abs } = await resolveSafe(p, { dirOk: false });
      if (!rel) throw new AgentError('Jalur file wajib diisi');
      const buf = Buffer.from(String(contentBase64 || ''), 'base64');
      if (buf.length > cfg.maxFileBytes) throw new AgentError('File terlalu besar');
      await fsp.mkdir(path.dirname(abs), { recursive: true });
      try { const st = await fsp.lstat(abs); if (st.isDirectory()) throw new AgentError('Tujuan adalah folder'); if (st.isSymbolicLink()) throw new AgentError('Menulis ke symlink tidak diizinkan', 403); } catch (e) { if (e instanceof AgentError) throw e; if (e.code !== 'ENOENT') throw e; }
      const tmp = `${abs}.wc-${crypto.randomBytes(4).toString('hex')}.tmp`;
      let mode = 0o644;
      try { mode = (await fsp.stat(abs)).mode & 0o7777; } catch (e) { /* baru */ }
      await fsp.writeFile(tmp, buf, { mode });
      await fsp.rename(tmp, abs);
      return { size: buf.length };
    },
    async mkdir({ path: p }) {
      const { rel, abs } = await resolveSafe(p);
      if (!rel) throw new AgentError('Nama folder wajib diisi');
      await fsp.mkdir(abs, { recursive: true });
      return {};
    },
    async remove({ path: p }) {
      const { rel, abs } = await resolveSafe(p, { dirOk: false });
      if (!rel) throw new AgentError('Tidak dapat menghapus root');
      let st;
      try { st = await fsp.lstat(abs); } catch (e) { throw new AgentError('File tidak ditemukan'); }
      if (st.isDirectory()) { try { await fsp.rmdir(abs); } catch (e) { throw new AgentError('Folder tidak kosong (penghapusan rekursif tidak diizinkan)'); } }
      else await fsp.unlink(abs);
      return {};
    },
    async backup(args) {
      if (busy.backup || busy.restore) throw new AgentError('Agent sedang menjalankan backup/restore lain', 409);
      validateJob(args, 'backup');
      busy.backup = true;
      runBackup(args).catch(() => {}).finally(() => { busy.backup = false; });
      return { accepted: true };
    },
    async restore(args) {
      if (busy.backup || busy.restore) throw new AgentError('Agent sedang menjalankan backup/restore lain', 409);
      validateJob(args, 'restore');
      busy.restore = true;
      runRestore(args).catch(() => {}).finally(() => { busy.restore = false; });
      return { accepted: true };
    },
  };

  // ---- validasi URL pekerjaan ----
  function storageUrlOk(u) {
    let x; try { x = new URL(u); } catch (e) { return false; }
    if (cfg.allowAnyStorage) return x.protocol === 'https:' || (cfg.allowInsecure && x.protocol === 'http:');
    return x.protocol === 'https:' && (x.hostname === 'storage.googleapis.com' || x.hostname.endsWith('.googleapis.com'));
  }
  function callbackOk(u, suffix) {
    let x; try { x = new URL(u); } catch (e) { return false; }
    if (!(x.protocol === 'https:' || (cfg.allowInsecure && x.protocol === 'http:'))) return false;
    if (!x.pathname.endsWith(suffix)) return false;
    return !cfg.appUrl || x.origin === new URL(cfg.appUrl).origin;
  }
  function validateJob(a, kind) {
    const suffix = kind === 'backup' ? '/api/agent/backup-complete' : '/api/agent/restore-complete';
    if (!callbackOk(a.callbackUrl, suffix)) throw new AgentError('callbackUrl tidak valid atau tidak cocok dengan WEBCONTROL_APP_URL', 400);
    const parts = a.parts || {};
    if (!Object.keys(parts).length) throw new AgentError('Tidak ada bagian yang diminta');
    for (const [name, p] of Object.entries(parts)) {
      if (!['files', 'database'].includes(name)) throw new AgentError('Bagian tidak dikenal');
      if (!storageUrlOk(kind === 'backup' ? p.uploadUrl : p.downloadUrl)) throw new AgentError('URL storage tidak diizinkan');
      if (name === 'database' && !cfg.db) throw new AgentError('Database belum dikonfigurasi pada agent (WEBCONTROL_DB_*)');
    }
  }

  async function callback(url, kind, payload) {
    const body = JSON.stringify(payload);
    const sigPath = kind === 'backup' ? '/agent/backup-complete' : '/agent/restore-complete';
    for (let i = 0; i < 4; i++) {
      try {
        const r = await httpRequest(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), ...signHeaders('POST', sigPath, body) }, body, timeoutMs: 30000 });
        if (r.status < 500) return r.status;
      } catch (e) { /* ulangi */ }
      await new Promise((r) => setTimeout(r, 2000 * (i + 1)));
    }
    return 0;
  }
  function signHeaders(method, sigPath, body) {
    const ts = Date.now(), nonce = crypto.randomBytes(12).toString('hex');
    return { 'X-WC-Site': cfg.siteId, 'X-WC-Timestamp': String(ts), 'X-WC-Nonce': nonce, 'X-WC-Signature': hmac(cfg.secret, `${ts}.${nonce}.${method}.${sigPath}.${sha256(body || '')}`) };
  }

  // ---- backup ----
  async function walk(dirRel, out, ctx) {
    let entries;
    try { entries = await fsp.readdir(path.join(root, dirRel), { withFileTypes: true }); } catch (e) { return; }
    for (const d of entries) {
      const rel = dirRel ? `${dirRel}/${d.name}` : d.name;
      if (isDenied(rel) || d.isSymbolicLink()) { ctx.skipped++; continue; }
      if (ctx.exclude.some((x) => rel === x || rel.startsWith(x + '/'))) continue;
      if (d.isDirectory()) { await walk(rel, out, ctx); continue; }
      if (!d.isFile()) continue;
      if (!inAllowed(rel)) continue;
      out.push(rel);
    }
  }

  async function runBackup(a) {
    const work = await fsp.mkdtemp(path.join(os.tmpdir(), 'wc-bk-'));
    const report = { backupId: a.backupId, ok: true, parts: {} };
    try {
      for (const [name, p] of Object.entries(a.parts)) {
        const file = path.join(work, `${name}.tar.gz`);
        const w = new TarGzWriter(file);
        let engine = null, warnings = 0;
        try {
          if (name === 'files') {
            const include = (p.include || []).map(normRel);
            const exclude = (p.exclude || []).map(normRel);
            const list = [];
            const ctx = { exclude, skipped: 0 };
            if (include.length) for (const inc of include) { const st = await fsp.stat(path.join(root, inc)).catch(() => null); if (!st) continue; if (st.isDirectory()) await walk(inc, list, ctx); else if (!isDenied(inc)) list.push(inc); }
            else await walk('', list, ctx);
            let total = 0;
            for (const rel of list) {
              const abs = path.join(root, rel);
              const st = await fsp.lstat(abs).catch(() => null);
              if (!st || !st.isFile()) continue;
              total += st.size;
              if (total > a.maxBytes) throw new AgentError(`Ukuran data melebihi batas ${Math.round(a.maxBytes / 1048576)} MB. Gunakan includePaths/excludePaths.`);
              if (!(await w.addFile(rel, abs, st))) warnings++;
            }
            engine = 'tar.gz';
          } else {
            const dump = path.join(work, 'dump.tmp');
            engine = await dumpDatabase(dump);
            const st = await fsp.stat(dump);
            await w.addFile(dumpName(), dump, st);
          }
          const res = await w.finish();
          if (res.size > a.maxBytes) throw new AgentError('Ukuran arsip melebihi batas');
          const up = await httpRequest(p.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'application/gzip', 'Content-Length': res.size }, bodyFile: file, size: res.size });
          if (up.status < 200 || up.status >= 300) throw new AgentError(`Unggah ke storage gagal (HTTP ${up.status}) ${String(up.body || '').slice(0, 150)}`);
          report.parts[name] = { size: res.size, sha256: res.sha256, count: res.count, engine, warnings };
        } finally { try { w.gz.destroy(); } catch (e) {} }
      }
    } catch (e) {
      report.ok = false; report.error = e.message;
    } finally {
      await fsp.rm(work, { recursive: true, force: true }).catch(() => {});
    }
    await callback(a.callbackUrl, 'backup', report);
  }

  function dumpName() { const t = cfg.db && cfg.db.type; return t === 'sqlite' ? 'database.sqlite' : t === 'mongodb' ? 'database.archive.gz' : 'database.sql'; }

  async function dumpDatabase(outFile) {
    const d = cfg.db;
    if (!d) throw new AgentError('Database belum dikonfigurasi');
    if (d.type === 'mysql' || d.type === 'mariadb') {
      const args = ['--single-transaction', '--routines', '--triggers', '--no-tablespaces', '-h', d.host || '127.0.0.1', '-P', String(d.port || 3306), '-u', d.user, d.name];
      await run('mysqldump', args, { env: { MYSQL_PWD: d.password || '' }, stdoutFile: outFile });
      return 'mysqldump';
    }
    if (d.type === 'postgres') {
      await run('pg_dump', ['--clean', '--if-exists', '--no-owner', '-h', d.host || '127.0.0.1', '-p', String(d.port || 5432), '-U', d.user, d.name], { env: { PGPASSWORD: d.password || '' }, stdoutFile: outFile });
      return 'pg_dump';
    }
    if (d.type === 'sqlite') {
      if (!d.path) throw new AgentError('WEBCONTROL_DB_PATH wajib untuk sqlite');
      try { await run('sqlite3', [d.path, `.backup '${outFile.replace(/'/g, "''")}'`]); return 'sqlite3 .backup'; }
      catch (e) { await fsp.copyFile(d.path, outFile); return 'salin file (hentikan penulisan saat backup)'; }
    }
    if (d.type === 'mongodb') {
      await run('mongodump', [`--uri=${d.uri}`, `--archive=${outFile}`, '--gzip']);
      return 'mongodump';
    }
    throw new AgentError(`Tipe database "${d.type}" belum didukung (mysql, mariadb, postgres, sqlite, mongodb)`);
  }

  async function restoreDatabase(dumpFile) {
    const d = cfg.db;
    if (d.type === 'mysql' || d.type === 'mariadb') return run('mysql', ['-h', d.host || '127.0.0.1', '-P', String(d.port || 3306), '-u', d.user, d.name], { env: { MYSQL_PWD: d.password || '' }, stdinFile: dumpFile });
    if (d.type === 'postgres') return run('psql', ['-h', d.host || '127.0.0.1', '-p', String(d.port || 5432), '-U', d.user, '-d', d.name, '--single-transaction', '-v', 'ON_ERROR_STOP=1', '-f', dumpFile], { env: { PGPASSWORD: d.password || '' } });
    if (d.type === 'sqlite') { const tmp = `${d.path}.wc-restore`; await fsp.copyFile(dumpFile, tmp); await fsp.rename(tmp, d.path); return; }
    if (d.type === 'mongodb') return run('mongorestore', [`--uri=${d.uri}`, `--archive=${dumpFile}`, '--gzip', '--drop']);
    throw new AgentError('Tipe database tidak didukung');
  }

  // ---- restore ----
  async function runRestore(a) {
    const work = await fsp.mkdtemp(path.join(os.tmpdir(), 'wc-rs-'));
    const report = { restoreId: a.restoreId, backupId: a.backupId, ok: true, restoredFiles: 0, safetySnapshot: null };
    try {
      await fsp.mkdir(cfg.dataDir, { recursive: true, mode: 0o700 });
      const snapBase = path.join(cfg.dataDir, `snapshot-${a.restoreId}`);
      for (const [name, p] of Object.entries(a.parts)) {
        const gz = path.join(work, `${name}.tar.gz`);
        const dl = await httpRequest(p.downloadUrl, { method: 'GET', headers: {}, toFile: gz, maxBytes: (p.size || 0) + 1024 });
        if (dl.status !== 200) throw new AgentError(`Unduh backup gagal (HTTP ${dl.status})`);
        if (p.sha256 && dl.sha256 !== p.sha256) throw new AgentError('Checksum backup tidak cocok; restore dibatalkan (data tidak diubah)');
        if (p.size && dl.size !== p.size) throw new AgentError('Ukuran backup tidak cocok; restore dibatalkan (data tidak diubah)');

        if (name === 'files') {
          // Tahap 1: validasi semua entri SEBELUM mengubah apa pun.
          const targets = [];
          for await (const e of readTar(gz)) {
            if (e.type !== '0' && e.type !== '\0' && e.type !== '5') continue;
            if (e.type === '5') continue;
            const rel = normRel(e.name);
            if (!rel || isDenied(rel) || !inAllowed(rel)) continue; // dilewati secara aman
            await resolveSafe(rel, { dirOk: false });
            targets.push(rel);
          }
          // Tahap 2: snapshot lokal isi yang akan ditimpa.
          const snapFile = `${snapBase}-files.tar.gz`;
          const sw = new TarGzWriter(snapFile);
          for (const rel of targets) { const abs = path.join(root, rel); const st = await fsp.lstat(abs).catch(() => null); if (st && st.isFile()) await sw.addFile(rel, abs, st); }
          await sw.finish();
          report.safetySnapshot = snapFile;
          // Tahap 3: ekstrak atomik per file.
          for await (const e of readTar(gz)) {
            if (e.type !== '0' && e.type !== '\0') continue;
            const rel = normRel(e.name);
            if (!rel || isDenied(rel) || !inAllowed(rel)) { continue; }
            const { abs } = await resolveSafe(rel, { dirOk: false });
            await fsp.mkdir(path.dirname(abs), { recursive: true });
            const st0 = await fsp.lstat(abs).catch(() => null);
            if (st0 && st0.isSymbolicLink()) continue;
            const tmp = `${abs}.wc-${crypto.randomBytes(4).toString('hex')}.tmp`;
            const ws = fs.createWriteStream(tmp, { mode: e.mode & 0o777 || 0o644 });
            for await (const c of e.chunks()) { if (!ws.write(c)) await new Promise((r) => ws.once('drain', r)); }
            await new Promise((r, j) => { ws.end(); ws.on('finish', r); ws.on('error', j); });
            await fsp.rename(tmp, abs);
            report.restoredFiles++;
          }
        } else {
          // database: ekstrak dump → snapshot dump saat ini → impor
          const dump = path.join(work, 'restore-dump.tmp');
          let found = false;
          for await (const e of readTar(gz)) {
            if (e.type !== '0' && e.type !== '\0') continue;
            const ws = fs.createWriteStream(dump);
            for await (const c of e.chunks()) { if (!ws.write(c)) await new Promise((r) => ws.once('drain', r)); }
            await new Promise((r, j) => { ws.end(); ws.on('finish', r); ws.on('error', j); });
            found = true; break;
          }
          if (!found) throw new AgentError('Arsip database kosong');
          const safety = `${snapBase}-database-${dumpName()}`;
          await dumpDatabase(safety);
          report.safetySnapshot = report.safetySnapshot ? `${report.safetySnapshot}; ${safety}` : safety;
          await restoreDatabase(dump);
        }
      }
    } catch (e) {
      report.ok = false; report.error = e.message;
    } finally {
      await fsp.rm(work, { recursive: true, force: true }).catch(() => {});
    }
    await callback(a.callbackUrl, 'restore', report);
  }

  // ---- penanganan HTTP ----
  async function readBody(req) {
    if (req.readableEnded || req.complete && !req.readable) {
      if (req.rawBody) return Buffer.from(req.rawBody);
      if (req.body == null) return Buffer.alloc(0);
      return Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body));
    }
    const chunks = []; let n = 0;
    for await (const c of req) { n += c.length; if (n > MAX_BODY) throw new AgentError('Body terlalu besar', 413); chunks.push(c); }
    return Buffer.concat(chunks);
  }
  function reply(res, status, obj) {
    if (res.headersSent) return;
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end(JSON.stringify(obj));
  }

  async function handle(req, res) {
    try {
      if (req.method !== 'POST') return reply(res, 404, { ok: false, error: 'Not found' });
      const raw = await readBody(req);
      const h = req.headers;
      const ts = Number(h['x-wc-timestamp']), nonce = h['x-wc-nonce'], sig = h['x-wc-signature'];
      if (h['x-wc-site'] !== cfg.siteId || !ts || !nonce || !sig) throw new AgentError('Tanda tangan tidak valid', 403);
      if (Math.abs(Date.now() - ts) > 120000) throw new AgentError('Timestamp kedaluwarsa. Pastikan jam server akurat (NTP).', 403);
      const expect = hmac(cfg.secret, `${ts}.${nonce}.POST.${SIG_PATH}.${sha256(raw)}`);
      if (!safeEq(expect, sig)) throw new AgentError('Tanda tangan tidak valid. Periksa Secret Key.', 403);
      if (nonces.has(nonce)) throw new AgentError('Nonce sudah dipakai', 403);
      nonces.set(nonce, ts);
      if (nonces.size > 2000) for (const [k, t] of nonces) if (Date.now() - t > 120000) nonces.delete(k);

      let body;
      try { body = JSON.parse(raw.toString('utf8')); } catch (e) { throw new AgentError('JSON tidak valid'); }
      const fn = cmds[body.cmd];
      if (!fn || !Object.prototype.hasOwnProperty.call(cmds, body.cmd)) throw new AgentError('Perintah tidak dikenal');
      const data = await fn(body.args || {});
      reply(res, 200, { ok: true, data });
    } catch (e) {
      if (!(e instanceof AgentError)) console.error('[webcontrol-agent]', e);
      reply(res, e instanceof AgentError ? e.status : 500, { ok: false, error: e instanceof AgentError ? e.message : 'Galat internal agent' });
    }
  }

  // Heartbeat opsional (mode standalone) supaya dashboard tahu agent hidup.
  function startHeartbeat(intervalMs = 5 * 60000) {
    if (!cfg.appUrl) return null;
    const beat = async () => {
      const body = JSON.stringify({ version: VERSION });
      try { await httpRequest(`${cfg.appUrl}/api/agent/heartbeat`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), ...signHeaders('POST', '/agent/heartbeat', body) }, body, timeoutMs: 15000 }); } catch (e) { /* abaikan */ }
    };
    beat();
    const t = setInterval(beat, intervalMs);
    t.unref();
    return t;
  }

  return {
    handle, startHeartbeat, commands: cmds, version: VERSION,
    middleware: () => (req, res, next) => { handle(req, res).catch(next); },
  };
}

module.exports = { createAgent, configFromEnv, TarGzWriter, readTar, VERSION };

// ---------------------------------------------------------------- mode standalone
if (require.main === module) {
  let agent;
  try { agent = createAgent(configFromEnv()); } catch (e) { console.error('Konfigurasi agent tidak valid:', e.message); process.exit(1); }
  const port = parseInt(process.env.PORT || '4777', 10);
  const host = process.env.HOST || '127.0.0.1';
  http.createServer((req, res) => { agent.handle(req, res); }).listen(port, host, () => {
    console.log(`WebControl Agent v${VERSION} aktif di http://${host}:${port}  (root: ${configFromEnv().root})`);
    console.log('Arahkan reverse proxy: https://DOMAIN-ANDA/__webcontrol  →  http://' + host + ':' + port);
  });
  agent.startHeartbeat();
}
