'use strict';
// Server pengembangan lokal: melayani /public dan /api. `npm run dev`
//   - Dengan kredensial Firebase asli di .env → memakai Firebase sungguhan.
//   - Dengan WEBCONTROL_FAKE=1 → memakai penyimpanan memori (hanya untuk demo/pengembangan, data hilang saat berhenti).
const http = require('http');
const fs = require('fs');
const path = require('path');

// pemuat .env sederhana (tanpa dependensi)
try {
  const envFile = path.join(__dirname, '..', '.env');
  if (fs.existsSync(envFile)) {
    for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
      if (m && !line.trim().startsWith('#') && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
} catch (e) { /* abaikan */ }

const PORT = parseInt(process.env.PORT || '3000', 10);

async function main() {
  if (process.env.WEBCONTROL_FAKE === '1') {
    if (process.env.VERCEL_ENV === 'production' || process.env.NODE_ENV === 'production') {
      console.error('WEBCONTROL_FAKE tidak boleh dipakai di produksi.');
      process.exit(1);
    }
    const fake = require('../test/fakeFirebase').create();
    require('./lib/firebase').__use(fake);
    await fake.startStorageServer();
    process.env.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || Buffer.alloc(32, 7).toString('base64');
    process.env.CRON_SECRET = process.env.CRON_SECRET || 'dev-cron';
    process.env.APP_URL = process.env.APP_URL || `http://localhost:${PORT}`;
    process.env.ALLOW_PRIVATE_TARGETS = process.env.ALLOW_PRIVATE_TARGETS || 'true';
    process.env.ALLOW_INSECURE_AGENT = process.env.ALLOW_INSECURE_AGENT || 'true';
    console.log('⚠  Mode FAKE aktif: data disimpan di memori, login tanpa Firebase (khusus pengembangan).');
  }

  const handler = require('./router');
  const pub = path.join(__dirname, '..', 'public');
  const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/') || url.pathname === '/api') return handler(req, res);
    let rel = decodeURIComponent(url.pathname);
    if (rel.endsWith('/')) rel += 'index.html';
    const file = path.normalize(path.join(pub, rel));
    if (!file.startsWith(pub + path.sep)) { res.statusCode = 403; return res.end('Forbidden'); }
    fs.stat(file, (err, st) => {
      const target = !err && st.isFile() ? file : path.extname(rel) ? null : path.join(pub, 'index.html');
      if (!target) { res.statusCode = 404; return res.end('Not found'); }
      res.setHeader('Content-Type', MIME[path.extname(target)] || 'application/octet-stream');
      if (rel.startsWith('/sdk/')) { res.setHeader('Access-Control-Allow-Origin', '*'); }
      res.setHeader('Cache-Control', 'no-cache');
      fs.createReadStream(target).pipe(res);
    });
  });
  server.listen(PORT, () => console.log(`WebControl berjalan di http://localhost:${PORT}`));
  return server;
}

if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
module.exports = { main };
