'use strict';
// Firestore + Auth + Storage tiruan dalam memori untuk pengujian & pengembangan lokal (BUKAN untuk produksi).
const http = require('http');

const DEL = { __delete: true };
const docIdSentinel = { __docId: true };
const isInc = (v) => v && v.__inc !== undefined;
const clone = (o) => (o === undefined ? undefined : JSON.parse(JSON.stringify(o)));

function getPath(obj, p) {
  let o = obj;
  for (const k of p.split('.')) { if (o == null) return undefined; o = o[k]; }
  return o;
}
function setPath(obj, p, v) {
  const ks = p.split('.');
  let o = obj;
  for (let i = 0; i < ks.length - 1; i++) { if (typeof o[ks[i]] !== 'object' || o[ks[i]] === null) o[ks[i]] = {}; o = o[ks[i]]; }
  const last = ks[ks.length - 1];
  if (v === DEL) delete o[last]; else if (isInc(v)) o[last] = (typeof o[last] === 'number' ? o[last] : 0) + v.__inc; else o[last] = v;
}
function mergeDeep(target, src) {
  for (const [k, v] of Object.entries(src)) {
    if (v === DEL) delete target[k];
    else if (isInc(v)) target[k] = (typeof target[k] === 'number' ? target[k] : 0) + v.__inc;
    else if (v && typeof v === 'object' && !Array.isArray(v)) { if (typeof target[k] !== 'object' || target[k] === null) target[k] = {}; mergeDeep(target[k], v); }
    else target[k] = v;
  }
  return target;
}
function resolveSentinels(o) {
  if (Array.isArray(o)) return o.map(resolveSentinels);
  if (o && typeof o === 'object') {
    if (isInc(o)) return o.__inc;
    const out = {};
    for (const [k, v] of Object.entries(o)) if (v !== DEL) out[k] = resolveSentinels(v);
    return out;
  }
  return o;
}

function create() {
  const store = new Map(); // "a/b/c/d" -> data
  const bucketFiles = new Map(); // path -> { buf, contentType }
  const users = new Map();
  let storageServer = null, storageBase = '';

  class DocSnap {
    constructor(ref, data) { this.ref = ref; this.id = ref.id; this._d = data; this.exists = data !== undefined; }
    data() { return clone(this._d); }
  }
  class DocRef {
    constructor(path) { this.path = path; this.id = path.split('/').pop(); }
    collection(n) { return new ColRef(`${this.path}/${n}`); }
    async get() { return new DocSnap(this, store.get(this.path)); }
    async set(data, opts) {
      if (opts && opts.merge) { const cur = store.get(this.path) || {}; store.set(this.path, clone(mergeDeep(cur, resolveSentinelsKeep(data)))); }
      else store.set(this.path, clone(resolveSentinels(data)));
    }
    async create(data) { if (store.has(this.path)) { const e = new Error('already exists'); e.code = 6; throw e; } store.set(this.path, clone(resolveSentinels(data))); }
    async update(data) {
      if (!store.has(this.path)) { const e = new Error('NOT_FOUND'); e.code = 5; throw e; }
      const cur = store.get(this.path);
      for (const [k, v] of Object.entries(data)) setPath(cur, k, v);
      store.set(this.path, clone(cur));
    }
    async delete() { store.delete(this.path); }
  }
  function resolveSentinelsKeep(o) { return o; }

  class Query {
    constructor(path, filters = [], order = null, lim = null) { this.path = path; this.filters = filters; this.order = order; this.lim = lim; }
    where(f, op, v) { return new Query(this.path, [...this.filters, { f, op, v }], this.order, this.lim); }
    orderBy(f, dir = 'asc') { return new Query(this.path, this.filters, { f, dir }, this.lim); }
    limit(n) { return new Query(this.path, this.filters, this.order, n); }
    _run() {
      const depth = this.path.split('/').length + 1;
      let rows = [];
      for (const [p, d] of store) if (p.startsWith(this.path + '/') && p.split('/').length === depth) rows.push([p, d]);
      rows = rows.filter(([p, d]) => this.filters.every(({ f, op, v }) => {
        const val = f && f.__docId ? p.split('/').pop() : getPath(d, f);
        if (op === '==') return val === v;
        if (val === undefined || val === null) return false;
        if (op === '<') return val < v; if (op === '<=') return val <= v;
        if (op === '>') return val > v; if (op === '>=') return val >= v;
        if (op === 'in') return v.includes(val);
        if (op === 'array-contains') return Array.isArray(val) && val.includes(v);
        throw new Error('op tidak didukung: ' + op);
      }));
      if (this.order) {
        const { f, dir } = this.order;
        rows = rows.filter(([, d]) => getPath(d, f) !== undefined);
        rows.sort((a, b) => { const x = getPath(a[1], f), y = getPath(b[1], f); return (x < y ? -1 : x > y ? 1 : 0) * (dir === 'desc' ? -1 : 1); });
      } else rows.sort((a, b) => (a[0] < b[0] ? -1 : 1));
      if (this.lim != null) rows = rows.slice(0, this.lim);
      return rows;
    }
    async get() {
      const rows = this._run();
      const docs = rows.map(([p, d]) => new DocSnap(new DocRef(p), d));
      return { docs, size: docs.length, empty: !docs.length, forEach: (fn) => docs.forEach(fn) };
    }
    count() { return { get: async () => ({ data: () => ({ count: this._run().length }) }) }; }
  }
  class ColRef extends Query {
    constructor(path) { super(path); }
    doc(id) { return new DocRef(`${this.path}/${id}`); }
    async add(data) { const id = 'auto' + Math.random().toString(36).slice(2, 12); await this.doc(id).set(data); return this.doc(id); }
  }

  const db = {
    collection: (n) => new ColRef(n),
    settings() {},
    async runTransaction(fn) {
      const tx = { get: (ref) => ref.get(), set: (ref, d, o) => ref.set(d, o), update: (ref, d) => ref.update(d), delete: (ref) => ref.delete() };
      return fn(tx);
    },
    batch() {
      const ops = [];
      return {
        set: (r, d, o) => ops.push(() => r.set(d, o)), update: (r, d) => ops.push(() => r.update(d)), delete: (r) => ops.push(() => r.delete()),
        commit: async () => { for (const o of ops) await o(); },
      };
    },
    async recursiveDelete(ref) { for (const p of [...store.keys()]) if (p === ref.path || p.startsWith(ref.path + '/')) store.delete(p); },
  };

  const auth = {
    async verifyIdToken(token) {
      const m = /^test\|([^|]+)\|([^|]*)\|([01])$/.exec(token);
      if (!m) throw new Error('token tidak valid');
      users.set(m[1], { uid: m[1], email: m[2] });
      return { uid: m[1], email: m[2], email_verified: m[3] === '1' };
    },
    async getUser(uid) { if (!users.has(uid)) throw new Error('tidak ada'); return users.get(uid); },
    async getUserByEmail(email) { for (const u of users.values()) if (u.email === email) return u; throw new Error('tidak ada'); },
    async updateUser() {}, async deleteUser(uid) { users.delete(uid); },
  };

  const bucket = {
    file: (p) => ({
      async save(buf, o) { bucketFiles.set(p, { buf: Buffer.from(buf), contentType: o && o.contentType }); },
      async download() { const f = bucketFiles.get(p); if (!f) throw new Error('tidak ada'); return [f.buf]; },
      async exists() { return [bucketFiles.has(p)]; },
      async getMetadata() { const f = bucketFiles.get(p); return [{ size: String(f.buf.length), contentType: f.contentType }]; },
      async delete() { bucketFiles.delete(p); },
      async getSignedUrl(o) { return [`${storageBase}/o/${encodeURIComponent(p)}?action=${o.action}`]; },
    }),
    async deleteFiles({ prefix }) { for (const k of [...bucketFiles.keys()]) if (k.startsWith(prefix)) bucketFiles.delete(k); },
  };

  function startStorageServer() {
    return new Promise((resolve) => {
      storageServer = http.createServer((req, res) => {
        const u = new URL(req.url, 'http://x');
        const p = decodeURIComponent(u.pathname.replace(/^\/o\//, ''));
        if (req.method === 'PUT') {
          const chunks = [];
          req.on('data', (c) => chunks.push(c));
          req.on('end', () => { bucketFiles.set(p, { buf: Buffer.concat(chunks), contentType: req.headers['content-type'] }); res.statusCode = 200; res.end(); });
        } else if (req.method === 'GET') {
          const f = bucketFiles.get(p);
          if (!f) { res.statusCode = 404; return res.end(); }
          res.statusCode = 200; res.end(f.buf);
        } else { res.statusCode = 405; res.end(); }
      });
      storageServer.listen(0, '127.0.0.1', () => { storageBase = `http://127.0.0.1:${storageServer.address().port}`; resolve(storageBase); });
    });
  }

  return {
    db: () => db, auth: () => auth, bucket: () => bucket,
    FieldValue: { increment: (n) => ({ __inc: n }), delete: () => DEL },
    docId: () => docIdSentinel,
    _store: store, _files: bucketFiles, _users: users,
    startStorageServer, stopStorageServer: () => storageServer && storageServer.close(),
  };
}

module.exports = { create };
