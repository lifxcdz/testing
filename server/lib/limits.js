'use strict';
// Pembatas laju dalam memori (best-effort per instance serverless) + pembatas harian berbasis Firestore.
const fb = require('./firebase');
const { tooMany } = require('./errors');

const buckets = new Map();
let lastSweep = 0;

// true jika masih diizinkan
function hit(key, limit, windowMs) {
  const now = Date.now();
  if (now - lastSweep > 60000) {
    lastSweep = now;
    for (const [k, v] of buckets) if (v.reset < now) buckets.delete(k);
  }
  let b = buckets.get(key);
  if (!b || b.reset < now) {
    b = { n: 0, reset: now + windowMs };
    buckets.set(key, b);
  }
  b.n += 1;
  return b.n <= limit;
}

function enforce(key, limit, windowMs, msg) {
  if (!hit(key, limit, windowMs)) throw tooMany(msg);
}

// Penghitung harian persisten (mis. kuota AI). Mengembalikan jumlah setelah ditambah.
async function dailyCounter(scope, id, limit) {
  const day = new Date().toISOString().slice(0, 10);
  const ref = fb.db().collection('counters').doc(`${scope}_${id}_${day}`);
  const used = await fb.db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const n = (snap.exists ? snap.data().n : 0) + 1;
    if (n > limit) return -1;
    tx.set(ref, { n, scope, id, day, expireAt: Date.now() + 3 * 86400000 });
    return n;
  });
  if (used < 0) throw tooMany(`Kuota harian (${limit}) habis. Coba lagi besok.`);
  return used;
}

module.exports = { hit, enforce, dailyCounter };
