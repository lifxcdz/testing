// Helper UI: pembuat DOM aman (tanpa innerHTML), ikon, toast, modal, state, format.
const SVGNS = 'http://www.w3.org/2000/svg';

export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else if (k === 'checked' || k === 'disabled' || k === 'selected') el[k] = !!v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  append(el, kids);
  return el;
}
function append(el, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false) continue;
    el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
}
export const clear = (el) => { while (el.firstChild) el.removeChild(el.firstChild); return el; };
export const mount = (el, ...kids) => { clear(el); append(el, kids); return el; };
export const $ = (sel, root = document) => root.querySelector(sel);

// ---------- ikon (path SVG statis) ----------
const ICONS = {
  overview: 'M3 12l9-8 9 8M5 10v10h5v-6h4v6h5V10',
  globe: 'M12 21a9 9 0 100-18 9 9 0 000 18zM3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z',
  chart: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  bug: 'M8 9a4 4 0 018 0v6a4 4 0 01-8 0V9zM12 5V3M4 13h4M16 13h4M5 7l3 2M19 7l-3 2M5 19l3-2M19 19l-3-2',
  backup: 'M12 3v12m0 0l-4-4m4 4l4-4M4 17v2a2 2 0 002 2h12a2 2 0 002-2v-2',
  speed: 'M12 14l4-5M3 14a9 9 0 1118 0M12 14h.01',
  spark: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16z',
  folder: 'M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V7z',
  file: 'M6 3h8l4 4v14H6V3zM14 3v4h4',
  plug: 'M9 3v5M15 3v5M6 8h12v3a6 6 0 01-12 0V8zM12 17v4',
  log: 'M5 4h14M5 9h14M5 14h9M5 19h6',
  settings: 'M12 15a3 3 0 100-6 3 3 0 000 6zM19.4 15a1.7 1.7 0 00.3 1.9l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.9-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.9.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.9 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.9l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.9.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.9-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.9V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z',
  menu: 'M4 6h16M4 12h16M4 18h16',
  x: 'M6 6l12 12M18 6L6 18',
  plus: 'M12 5v14M5 12h14',
  check: 'M5 12l5 5 9-10',
  copy: 'M9 9h10v10H9zM5 15V5h10',
  refresh: 'M20 11a8 8 0 10-2.3 5.7M20 4v7h-7',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  download: 'M12 4v12m0 0l-4-4m4 4l4-4M5 20h14',
  upload: 'M12 16V4m0 0L8 8m4-4l4 4M5 20h14',
  alert: 'M12 4l9 16H3L12 4zM12 10v4M12 17h.01',
  lock: 'M6 11h12v10H6zM8 11V8a4 4 0 118 0v3',
  logout: 'M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10',
  empty: 'M4 7l2-3h12l2 3v12H4V7zM4 7h16M9 12h6',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 15a3 3 0 100-6 3 3 0 000 6z',
  edit: 'M4 20h4L19 9l-4-4L4 16v4zM13 7l4 4',
  send: 'M4 12l16-8-6 16-3-7-7-1z',
  history: 'M3 12a9 9 0 109-9 9 9 0 00-7 3.5M3 4v4h4M12 8v5l3 2',
  logo: 'M4 17l5-5 3 3 8-9M20 6v5h-5',
};
export function icon(name, size = 18) {
  const s = document.createElementNS(SVGNS, 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('width', size); s.setAttribute('height', size);
  s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor'); s.setAttribute('stroke-width', '1.7');
  s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round'); s.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(SVGNS, 'path');
  p.setAttribute('d', ICONS[name] || ICONS.file);
  s.append(p);
  return s;
}
export function svgEl(tag, attrs = {}) {
  const e = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
}

// ---------- format ----------
const nf = new Intl.NumberFormat('id-ID');
export const fmtNum = (n) => (n == null ? '–' : nf.format(Math.round(n)));
export function fmtCompact(n) {
  if (n == null) return '–';
  if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace('.', ',') + ' jt';
  if (n >= 1e4) return (n / 1e3).toFixed(0) + ' rb';
  return nf.format(Math.round(n));
}
export function fmtBytes(b) {
  if (b == null) return '–';
  if (b < 1024) return `${b} B`;
  const u = ['KB', 'MB', 'GB', 'TB'];
  let i = -1;
  do { b /= 1024; i++; } while (b >= 1024 && i < u.length - 1);
  return `${b.toFixed(b >= 100 ? 0 : 1).replace('.', ',')} ${u[i]}`;
}
export const fmtMs = (n) => (n == null ? '–' : n >= 1000 ? `${(n / 1000).toFixed(2).replace('.', ',')} dtk` : `${Math.round(n)} ms`);
export function fmtDate(ts, withTime = true) {
  if (!ts) return '–';
  return new Date(ts).toLocaleString('id-ID', { day: 'numeric', month: 'short', year: 'numeric', ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}) });
}
export function ago(ts) {
  if (!ts) return 'belum pernah';
  const s = Math.max(1, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return `${s} dtk lalu`;
  if (s < 3600) return `${Math.round(s / 60)} mnt lalu`;
  if (s < 86400) return `${Math.round(s / 3600)} jam lalu`;
  if (s < 86400 * 30) return `${Math.round(s / 86400)} hari lalu`;
  return fmtDate(ts, false);
}
export function countryName(code) {
  if (!code || code === 'XX') return 'Tidak diketahui';
  try { return new Intl.DisplayNames(['id'], { type: 'region' }).of(code) || code; } catch (e) { return code; }
}
export function flag(code) {
  if (!/^[A-Z]{2}$/.test(code || '')) return '🌐';
  return String.fromCodePoint(...[...code].map((c) => 127397 + c.charCodeAt(0)));
}
export const pctDelta = (cur, prev) => (prev == null || prev === 0 ? null : Math.round(((cur - prev) / prev) * 100));

// ---------- toast ----------
export function toast(msg, kind = 'info') {
  let box = document.getElementById('toasts');
  if (!box) { box = h('div', { id: 'toasts', role: 'status', 'aria-live': 'polite' }); document.body.append(box); }
  const t = h('div', { class: `toast ${kind}` }, msg);
  box.append(t);
  setTimeout(() => t.remove(), kind === 'bad' ? 7000 : 3800);
}

// ---------- modal ----------
export function modal({ title, body, footer, wide = false, onClose }) {
  const bg = h('div', { class: 'modal-bg', role: 'dialog', 'aria-modal': 'true', 'aria-label': title });
  const close = () => { bg.remove(); document.removeEventListener('keydown', esc); onClose && onClose(); };
  const esc = (e) => { if (e.key === 'Escape') close(); };
  const box = h('div', { class: `modal${wide ? ' wide' : ''}` },
    h('div', { class: 'mh' }, h('h2', { text: title }), h('button', { class: 'btn ghost sm', 'aria-label': 'Tutup', onclick: close }, icon('x'))),
    h('div', { class: 'mb' }, body),
    footer ? h('div', { class: 'mf' }, footer) : null);
  bg.append(box);
  bg.addEventListener('mousedown', (e) => { if (e.target === bg) close(); });
  document.addEventListener('keydown', esc);
  document.body.append(bg);
  const first = box.querySelector('input,select,textarea,button.primary');
  if (first) setTimeout(() => first.focus(), 30);
  return { close, el: box };
}

export function confirmDialog({ title, message, confirmText = 'Ya, lanjutkan', danger = false }) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    const m = modal({
      title, body: h('p', { class: 'muted' }, message), onClose: () => finish(false),
      footer: [h('button', { class: 'btn', onclick: () => { finish(false); m.close(); } }, 'Batal'), h('button', { class: `btn ${danger ? 'danger' : 'primary'}`, onclick: () => { finish(true); m.close(); } }, confirmText)],
    });
  });
}

// ---------- state ----------
export const loading = (rows = 4) => h('div', { class: 'stack', 'aria-busy': 'true', 'aria-label': 'Memuat' }, Array.from({ length: rows }, (_, i) => h('div', { class: 'skeleton', style: { height: i === 0 ? '120px' : '48px' } })));
export function emptyState({ title, text, action, ic = 'empty' }) {
  return h('div', { class: 'state' }, icon(ic, 34), h('h3', { text: title }), text ? h('p', { text }) : null, action || null);
}
export function errorState(err, retry) {
  return h('div', { class: 'state err' }, icon('alert', 34), h('h3', { text: 'Data belum bisa dimuat' }), h('p', { text: (err && err.message) || 'Terjadi kesalahan' }),
    retry ? h('button', { class: 'btn', onclick: retry }, icon('refresh', 15), 'Coba lagi') : null);
}

export async function copyText(text, label = 'Disalin') {
  try { await navigator.clipboard.writeText(text); toast(label, 'ok'); }
  catch (e) {
    const ta = h('textarea', { style: { position: 'fixed', opacity: 0 } }, text);
    document.body.append(ta); ta.select();
    try { document.execCommand('copy'); toast(label, 'ok'); } catch (e2) { toast('Tidak dapat menyalin otomatis; salin manual.', 'bad'); }
    ta.remove();
  }
}
export function codeBlock(text, { lang } = {}) {
  return h('div', { class: 'codeblock' }, h('button', { class: 'btn sm copy', onclick: () => copyText(text) }, icon('copy', 14), 'Salin'), h('pre', null, h('code', { style: { background: 'none', border: 0, padding: 0 }, 'data-lang': lang || null }, text)));
}

export const badge = (text, kind = '', plain = false) => h('span', { class: `badge ${kind}${plain ? ' plain' : ''}` }, text);
export const SEV = { critical: ['Kritis', 'crit'], high: ['Tinggi', 'bad'], medium: ['Sedang', 'warn'], low: ['Rendah', ''] };
export const sevBadge = (s) => badge((SEV[s] || [s])[0], (SEV[s] || [, ''])[1]);

export function field(label, input, hint) {
  return h('label', { class: 'field' }, h('span', { text: label }), input, hint ? h('span', { class: 'hint', text: hint }) : null);
}
export function check(label, checked, onchange, hint) {
  const input = h('input', { type: 'checkbox', checked, onchange: onchange ? (e) => onchange(e.target.checked) : null });
  return h('label', { class: 'check' }, input, h('span', null, label, hint ? h('span', { class: 'hint muted', style: { display: 'block', fontSize: '12.5px' } }, hint) : null));
}

// Gagal ditangani → tampilkan di tombol: jalankan fn dengan status loading.
export async function withBusy(btn, fn) {
  if (btn) { btn.disabled = true; btn.dataset.l = btn.textContent; }
  try { return await fn(); } finally { if (btn) btn.disabled = false; }
}
