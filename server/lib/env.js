'use strict';
// Semua pembacaan env dilakukan lazy supaya mudah diuji dan tidak bergantung urutan require.

const flag = (v, d = false) => (v == null || v === '' ? d : /^(1|true|yes|on)$/i.test(String(v)));
const int = (v, d) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : d;
};

module.exports = {
  appUrl: () => (process.env.APP_URL || '').replace(/\/+$/, ''),
  maxSitesPerUser: () => int(process.env.MAX_SITES_PER_USER, 10),
  sessionMaxMs: () => int(process.env.SESSION_MAX_HOURS, 336) * 3600 * 1000,
  shards: () => Math.min(Math.max(int(process.env.ANALYTICS_SHARDS, 4), 1), 20),
  allowPrivateTargets: () => flag(process.env.ALLOW_PRIVATE_TARGETS),
  allowInsecureAgent: () => flag(process.env.ALLOW_INSECURE_AGENT),
  aiDailyLimit: () => int(process.env.AI_DAILY_LIMIT, 60),
  cronSecret: () => process.env.CRON_SECRET || '',
  isProd: () => process.env.VERCEL_ENV === 'production' || process.env.NODE_ENV === 'production',
  firebaseWebConfig: () => ({
    apiKey: process.env.FIREBASE_WEB_API_KEY || '',
    authDomain: process.env.FIREBASE_WEB_AUTH_DOMAIN || '',
    projectId: process.env.FIREBASE_WEB_PROJECT_ID || process.env.FIREBASE_PROJECT_ID || '',
    appId: process.env.FIREBASE_WEB_APP_ID || '',
    messagingSenderId: process.env.FIREBASE_WEB_MESSAGING_SENDER_ID || '',
  }),
  ai: () => ({
    provider: (process.env.AI_PROVIDER || 'anthropic').toLowerCase(),
    key: process.env.AI_API_KEY || '',
    model: process.env.AI_MODEL || '',
    baseUrl: (process.env.AI_BASE_URL || '').replace(/\/+$/, ''),
  }),
};
