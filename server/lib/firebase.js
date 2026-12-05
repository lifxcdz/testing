'use strict';
// Inisialisasi Firebase Admin (hanya di server). Semua waktu disimpan sebagai epoch milidetik (number).
const { HttpError } = require('./errors');

let impl = null; // dapat diganti saat pengujian lewat __use()

function loadCredential() {
  const b64 = process.env.FIREBASE_SERVICE_ACCOUNT_BASE64;
  if (b64) {
    try {
      return JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
    } catch (e) {
      throw new HttpError(500, 'config_error', 'FIREBASE_SERVICE_ACCOUNT_BASE64 bukan JSON base64 yang valid');
    }
  }
  const { FIREBASE_PROJECT_ID: projectId, FIREBASE_CLIENT_EMAIL: clientEmail, FIREBASE_PRIVATE_KEY: pk } = process.env;
  if (projectId && clientEmail && pk) return { projectId, clientEmail, privateKey: pk.replace(/\\n/g, '\n') };
  throw new HttpError(500, 'config_error', 'Kredensial Firebase Admin belum diatur (lihat .env.example)');
}

function real() {
  if (impl) return impl;
  const { initializeApp, getApps, cert } = require('firebase-admin/app');
  const { getAuth } = require('firebase-admin/auth');
  const { getFirestore, FieldValue, FieldPath } = require('firebase-admin/firestore');
  const { getStorage } = require('firebase-admin/storage');
  if (!getApps().length) {
    initializeApp({ credential: cert(loadCredential()), storageBucket: process.env.FIREBASE_STORAGE_BUCKET });
  }
  const db = getFirestore();
  try { db.settings({ ignoreUndefinedProperties: true }); } catch (e) { /* sudah diset pada instance hangat */ }
  impl = {
    db: () => db,
    auth: () => getAuth(),
    bucket: () => {
      if (!process.env.FIREBASE_STORAGE_BUCKET) throw new HttpError(500, 'config_error', 'FIREBASE_STORAGE_BUCKET belum diatur');
      return getStorage().bucket();
    },
    FieldValue,
    docId: () => FieldPath.documentId(),
  };
  return impl;
}

module.exports = {
  db: () => real().db(),
  auth: () => real().auth(),
  bucket: () => real().bucket(),
  FieldValue: () => real().FieldValue,
  inc: (n = 1) => real().FieldValue.increment(n),
  del: () => real().FieldValue.delete(),
  docId: () => real().docId(),
  __use: (fake) => { impl = fake; },
};
