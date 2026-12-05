// Diff baris (LCS) untuk membandingkan versi file. Aman untuk file hingga beberapa ribu baris.
import { h } from './ui.js';

export function diffLines(a, b) {
  const A = String(a).split('\n'), B = String(b).split('\n');
  // pangkas awalan/akhiran yang sama agar tabel LCS kecil
  let s = 0;
  while (s < A.length && s < B.length && A[s] === B[s]) s++;
  let ea = A.length, eb = B.length;
  while (ea > s && eb > s && A[ea - 1] === B[eb - 1]) { ea--; eb--; }
  const a2 = A.slice(s, ea), b2 = B.slice(s, eb);
  const n = a2.length, m = b2.length;
  const out = A.slice(0, s).map((t) => ({ t: 'ctx', s: t }));
  if (n * m > 4e6) {
    a2.forEach((t) => out.push({ t: 'del', s: t })); b2.forEach((t) => out.push({ t: 'add', s: t }));
  } else {
    const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a2[i] === b2[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (a2[i] === b2[j]) { out.push({ t: 'ctx', s: a2[i] }); i++; j++; }
      else if (L[i + 1][j] >= L[i][j + 1]) out.push({ t: 'del', s: a2[i++] });
      else out.push({ t: 'add', s: b2[j++] });
    }
    while (i < n) out.push({ t: 'del', s: a2[i++] });
    while (j < m) out.push({ t: 'add', s: b2[j++] });
  }
  A.slice(ea).forEach((t) => out.push({ t: 'ctx', s: t }));
  return out;
}

export function diffView(a, b) {
  const d = diffLines(a, b);
  const changed = d.filter((x) => x.t !== 'ctx').length;
  if (!changed) return h('div', { class: 'notice' }, 'Kedua versi identik.');
  // sembunyikan konteks panjang yang tidak berubah
  const keep = new Array(d.length).fill(false);
  d.forEach((x, i) => { if (x.t !== 'ctx') for (let k = Math.max(0, i - 3); k <= Math.min(d.length - 1, i + 3); k++) keep[k] = true; });
  const rows = [];
  let skipped = 0;
  d.forEach((x, i) => {
    if (!keep[i]) { skipped++; return; }
    if (skipped) { rows.push(h('div', { class: 'ctx' }, `⋯ ${skipped} baris tidak berubah`)); skipped = 0; }
    rows.push(h('div', { class: x.t }, (x.t === 'add' ? '+ ' : x.t === 'del' ? '- ' : '  ') + x.s));
  });
  if (skipped) rows.push(h('div', { class: 'ctx' }, `⋯ ${skipped} baris tidak berubah`));
  return h('div', null, h('div', { class: 'small muted', style: { marginBottom: '6px' } }, `${d.filter((x) => x.t === 'add').length} baris ditambah, ${d.filter((x) => x.t === 'del').length} baris dihapus`), h('div', { class: 'diff' }, rows));
}
