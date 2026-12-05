// Pemeriksaan sintaks seluruh kode + tes. Jalankan: npm run check
const fs = require('fs'), path = require('path'), { spawnSync } = require('child_process');
const root = path.join(__dirname, '..');
const files = [];
(function walk(d) {
  for (const f of fs.readdirSync(d, { withFileTypes: true })) {
    if (['node_modules', '.git'].includes(f.name)) continue;
    const p = path.join(d, f.name);
    if (f.isDirectory()) walk(p); else if (/\.(js|mjs)$/.test(f.name)) files.push(p);
  }
})(root);
let fail = 0;
for (const f of files) {
  const isEsm = f.includes(`${path.sep}public${path.sep}js${path.sep}`);
  const r = isEsm ? spawnSync(process.execPath, ['--input-type=module', '--check'], { input: fs.readFileSync(f) }) : spawnSync(process.execPath, ['--check', f]);
  if (r.status !== 0) { fail++; console.error(`✗ ${path.relative(root, f)}\n${r.stderr}`); }
}
console.log(fail ? `${fail} berkas gagal` : `${files.length} berkas sintaks OK`);
if (fail) process.exit(1);
const t = spawnSync(process.execPath, ['--test', 'test/integration.test.js', 'test/unit.test.js'], { cwd: root, stdio: 'inherit' });
process.exit(t.status);
