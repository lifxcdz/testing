// Grafik SVG ringan: garis/area dan batang, responsif, dengan tooltip dan crosshair.
import { h, svgEl, mount } from './ui.js';

const PAL = ['#4c8dff', '#34c58e', '#f2b544', '#b48cff', '#ff7aa8'];

function niceMax(v) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}

// opts: { labels:[], series:[{name,values,color?,area?}], height, fmt(v), labelFmt(l), yMin, yMax, kind:'line'|'bar', empty }
export function chart(opts) {
  const box = h('div', { class: 'chart' });
  const tip = h('div', { class: 'tip hidden' });
  const draw = () => {
    const W = Math.max(box.clientWidth, 280);
    const H = opts.height || 220;
    const m = { l: 44, r: 10, t: 10, b: 24 };
    const iw = W - m.l - m.r, ih = H - m.t - m.b;
    const labels = opts.labels;
    const n = labels.length;
    const all = opts.series.flatMap((s) => s.values).filter((v) => v != null);
    const max = opts.yMax != null ? opts.yMax : niceMax(Math.max(...all, 0));
    const min = opts.yMin != null ? opts.yMin : 0;
    const fmt = opts.fmt || ((v) => String(Math.round(v)));
    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, height: H, role: 'img', 'aria-label': opts.title || 'Grafik' });
    const grid = svgEl('g', { class: 'grid' });
    const axis = svgEl('g', { class: 'axis' });
    for (let i = 0; i <= 4; i++) {
      const y = m.t + ih - (ih * i) / 4;
      grid.append(svgEl('line', { x1: m.l, x2: W - m.r, y1: y, y2: y }));
      const t = svgEl('text', { x: m.l - 8, y: y + 4, 'text-anchor': 'end' });
      t.textContent = fmt(min + ((max - min) * i) / 4);
      axis.append(t);
    }
    const step = Math.max(1, Math.ceil(n / Math.floor(iw / 62)));
    const bw = iw / Math.max(n, 1);
    const xAt = (i) => (opts.kind === 'bar' ? m.l + bw * i + bw / 2 : m.l + (n === 1 ? iw / 2 : (iw * i) / (n - 1)));
    const yAt = (v) => m.t + ih - ((v - min) / (max - min || 1)) * ih;
    const shown = [];
    for (let i = 0; i < n; i += step) shown.push(i);
    if (n > 1 && shown[shown.length - 1] !== n - 1 && n - 1 - shown[shown.length - 1] >= step * 0.7) shown.push(n - 1);
    shown.forEach((i) => {
      const l = labels[i];
      const t = svgEl('text', { x: xAt(i), y: H - 6, 'text-anchor': i === 0 && opts.kind !== 'bar' ? 'start' : i === n - 1 && opts.kind !== 'bar' ? 'end' : 'middle' });
      t.textContent = (opts.labelFmt || String)(l);
      axis.append(t);
    });
    svg.append(grid, axis);

    opts.series.forEach((s, si) => {
      const color = s.color || PAL[si % PAL.length];
      if (opts.kind === 'bar') {
        s.values.forEach((v, i) => {
          if (v == null) return;
          const bh = Math.max(((v - min) / (max - min || 1)) * ih, v > 0 ? 1 : 0);
          svg.append(svgEl('rect', { x: m.l + bw * i + bw * 0.15, y: m.t + ih - bh, width: bw * 0.7, height: bh, rx: 2, fill: color, opacity: 0.9 }));
        });
        return;
      }
      let d = '', started = false, lastX = 0, firstX = null;
      s.values.forEach((v, i) => {
        if (v == null) { started = false; return; }
        const x = xAt(i), y = yAt(v);
        d += `${started ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`;
        started = true; lastX = x; if (firstX == null) firstX = x;
      });
      if (!d) return;
      if (s.area !== false && opts.area !== false && firstX != null) {
        const gid = `g${Math.random().toString(36).slice(2, 8)}`;
        const defs = svgEl('defs');
        const lg = svgEl('linearGradient', { id: gid, x1: 0, y1: 0, x2: 0, y2: 1 });
        lg.append(svgEl('stop', { offset: '0%', 'stop-color': color, 'stop-opacity': 0.22 }), svgEl('stop', { offset: '100%', 'stop-color': color, 'stop-opacity': 0 }));
        defs.append(lg);
        svg.append(defs, svgEl('path', { d: `${d}L${lastX.toFixed(1)},${m.t + ih}L${firstX.toFixed(1)},${m.t + ih}Z`, fill: `url(#${gid})`, stroke: 'none' }));
      }
      svg.append(svgEl('path', { d, fill: 'none', stroke: color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
      if (n <= 40) s.values.forEach((v, i) => { if (v != null) svg.append(svgEl('circle', { cx: xAt(i), cy: yAt(v), r: 2.4, fill: color })); });
    });

    const cross = svgEl('line', { y1: m.t, y2: m.t + ih, stroke: '#4c5c85', 'stroke-width': 1, 'stroke-dasharray': '3 3', opacity: 0 });
    svg.append(cross);
    const overlay = svgEl('rect', { x: m.l, y: m.t, width: iw, height: ih, fill: 'transparent' });
    const move = (ev) => {
      const r = svg.getBoundingClientRect();
      const px = ((ev.touches ? ev.touches[0].clientX : ev.clientX) - r.left) * (W / r.width);
      let i = opts.kind === 'bar' ? Math.floor((px - m.l) / bw) : Math.round(((px - m.l) / iw) * (n - 1));
      i = Math.min(Math.max(i, 0), n - 1);
      const x = xAt(i);
      cross.setAttribute('x1', x); cross.setAttribute('x2', x); cross.setAttribute('opacity', opts.kind === 'bar' ? 0 : 1);
      mount(tip,
        h('div', { class: 'muted', style: { marginBottom: '3px' } }, (opts.tipLabel || opts.labelFmt || String)(labels[i])),
        ...opts.series.map((s, si) => h('div', null, h('i', { style: { display: 'inline-block', width: '8px', height: '8px', borderRadius: '2px', background: s.color || PAL[si % PAL.length], marginRight: '6px' } }), opts.series.length > 1 ? `${s.name}: ` : '', h('b', { class: 'num' }, s.values[i] == null ? 'tidak ada data' : (opts.tipFmt || fmt)(s.values[i])))));
      tip.classList.remove('hidden');
      const bx = (x / W) * r.width;
      tip.style.left = `${Math.min(Math.max(bx, 70), r.width - 70)}px`;
      const topV = Math.max(...opts.series.map((s) => (s.values[i] == null ? min : s.values[i])));
      tip.style.top = `${(yAt(topV) / H) * r.height - 8}px`;
    };
    const leave = () => { tip.classList.add('hidden'); cross.setAttribute('opacity', 0); };
    overlay.addEventListener('mousemove', move); overlay.addEventListener('touchmove', move, { passive: true });
    overlay.addEventListener('mouseleave', leave); overlay.addEventListener('touchend', leave);
    svg.append(overlay);
    mount(box, svg, tip);
  };

  if (!opts.labels.length || opts.series.every((s) => s.values.every((v) => v == null))) {
    return h('div', { class: 'state', style: { padding: '30px 10px' } }, h('p', { text: opts.empty || 'Belum ada data pada periode ini.' }));
  }
  requestAnimationFrame(draw);
  if (window.ResizeObserver) { let last = 0; new ResizeObserver(() => { const w = box.clientWidth; if (w && Math.abs(w - last) > 4) { last = w; draw(); } }).observe(box); }
  return box;
}

export const legend = (items) => h('div', { class: 'legend' }, items.map((it, i) => h('span', null, h('i', { style: { background: it.color || PAL[i % PAL.length] } }), it.name)));

// Daftar batang horizontal (top pages, negara, dll.)
export function hbars(rows, { fmt = (v) => new Intl.NumberFormat('id-ID').format(v), label = (r) => r.key, empty = 'Belum ada data' } = {}) {
  if (!rows || !rows.length) return h('div', { class: 'muted small', style: { padding: '14px 0' } }, empty);
  const total = rows.reduce((a, r) => a + r.value, 0) || 1;
  const max = Math.max(...rows.map((r) => r.value));
  return h('div', null, rows.map((r) => h('div', { class: 'hbar' },
    h('div', { class: 'trunc', title: String(r.key) }, label(r)),
    h('div', { class: 'num muted' }, fmt(r.value), h('span', { class: 'faint' }, ` · ${Math.round((r.value / total) * 100)}%`)),
    h('div', { class: 'bar' }, h('i', { style: { width: `${(r.value / max) * 100}%` } })))));
}

// Distribusi baik/perlu perbaikan/buruk
export const dist = (good, needs, poor) => h('div', { class: 'dist', role: 'img', 'aria-label': `Baik ${good}%, perlu perbaikan ${needs}%, buruk ${poor}%` },
  h('i', { style: { width: `${good}%`, background: 'var(--ok)' } }), h('i', { style: { width: `${needs}%`, background: 'var(--warn)' } }), h('i', { style: { width: `${poor}%`, background: 'var(--bad)' } }));
