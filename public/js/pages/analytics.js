import { h, mount, emptyState, errorState, loading, fmtNum, fmtCompact, fmtDate, countryName, flag, pctDelta } from '../ui.js';
import { get } from '../api.js';
import { needSite } from '../app.js';
import { chart, legend, hbars } from '../charts.js';
import { figure, deltaEl } from './_common.js';

const RANGES = [['7d', '7 hari'], ['30d', '30 hari'], ['90d', '90 hari'], ['12m', '12 bulan']];
const GRANS = [['day', 'Harian'], ['week', 'Mingguan'], ['month', 'Bulanan']];

export default async function render(page, ctx) {
  const site = needSite(page);
  if (!site) return;
  let range = '30d', gran = '';
  let timer;
  const body = h('div');
  const rangeSeg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Rentang waktu' });
  const granSeg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Interval' });
  const drawSegs = () => {
    mount(rangeSeg, RANGES.map(([k, l]) => h('button', { 'aria-pressed': String(k === range), onclick: () => { range = k; gran = ''; drawSegs(); load(); } }, l)));
    const auto = range === '7d' || range === '30d' ? 'day' : range === '90d' ? 'week' : 'month';
    mount(granSeg, GRANS.map(([k, l]) => h('button', { 'aria-pressed': String(k === (gran || auto)), onclick: () => { gran = k; drawSegs(); load(); } }, l)));
  };
  mount(page, h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Analytics'), h('p', null, `Statistik pengunjung ${site.domain} dari data nyata SDK.`)), h('div', { class: 'row wrap' }, rangeSeg, granSeg)), body);
  drawSegs();

  async function load(silent) {
    if (!silent) mount(body, loading());
    try {
      const d = await get(`/sites/${site.id}/analytics?range=${range}${gran ? `&granularity=${gran}` : ''}`);
      if (!page.isConnected) return;
      mount(body, view(d, site));
    } catch (e) { if (!silent) mount(body, errorState(e, () => load())); }
  }
  await load();
  timer = setInterval(() => { if (!document.hidden) load(true); }, 45000);
  return () => clearInterval(timer);
}

function view(d, site) {
  if (!d.hasData) {
    return h('div', { class: 'panel' }, emptyState({
      ic: 'chart', title: d.sdkConnected ? 'Belum ada kunjungan pada periode ini' : 'SDK belum terpasang',
      text: d.sdkConnected ? 'SDK aktif. Data akan muncul begitu ada pengunjung. Coba rentang waktu yang lebih panjang.' : `Pasang snippet SDK di ${site.domain}. Statistik hanya berasal dari pengunjung nyata, tanpa angka contoh.`,
      action: h('a', { class: 'btn', href: `#/sites/${site.id}?tab=pemasangan` }, 'Lihat panduan pemasangan'),
    }));
  }
  const t = d.totals, p = d.previous;
  const fmtL = d.granularity === 'month' ? (l) => { const [y, m] = l.split('-'); return new Date(Date.UTC(+y, +m - 1, 1)).toLocaleDateString('id-ID', { month: 'short', year: '2-digit', timeZone: 'UTC' }); } : (l) => l.slice(5).replace('-', '/');
  const tipL = d.granularity === 'month' ? fmtL : (l) => (d.granularity === 'week' ? `Minggu ${fmtDate(Date.parse(l), false)}` : fmtDate(Date.parse(l), false));
  const pv = d.series.map((s) => s.pv), vis = d.series.map((s) => s.vis);
  const peak = Math.max(...d.hours);
  const nameRow = (r) => `${flag(r.key)}  ${countryName(r.key)}`;
  const panel = (title, content, sub) => h('div', { class: 'panel' }, h('div', { class: 'ph' }, h('h2', null, title), sub ? h('span', { class: 'muted small' }, sub) : null), h('div', { class: 'pb' }, content));
  return h('div', { class: 'stack', style: { gap: '22px' } },
    h('div', { class: 'figures' },
      figure(fmtCompact(t.pv), 'Page views', deltaEl(p && pctDelta(t.pv, p.pv))),
      figure(fmtCompact(t.vis), 'Unique visitors', deltaEl(p && pctDelta(t.vis, p.vis))),
      figure(fmtCompact(t.ses), 'Sesi', deltaEl(p && pctDelta(t.ses, p.ses))),
      figure(fmtNum(d.active), 'Active visitors', h('div', { class: 'd faint' }, 'dalam 1 menit terakhir')),
      figure(t.ses ? (t.pv / t.ses).toFixed(1).replace('.', ',') : '–', 'Halaman per sesi')),
    h('div', { class: 'panel' }, h('div', { class: 'ph' }, h('h2', null, 'Trafik'), legend([{ name: 'Page views' }, { name: 'Unique visitors', color: '#34c58e' }])),
      h('div', { class: 'pb' }, chart({ labels: d.series.map((s) => s.t), series: [{ name: 'Page views', values: pv }, { name: 'Unique visitors', values: vis, color: '#34c58e', area: false }], height: 260, fmt: fmtCompact, labelFmt: fmtL, tipLabel: tipL }),
        d.granularity === 'month' ? h('p', { class: 'muted small', style: { marginTop: '8px' } }, 'Unique visitors bulanan adalah jumlah pengunjung unik per hari, sehingga orang yang sama pada hari berbeda terhitung lebih dari sekali.') : null)),
    h('div', { class: 'cols c2' },
      panel('Halaman paling populer', hbars(d.pages, { label: (r) => h('code', { style: { background: 'none', border: 0, padding: 0 } }, r.key) }), 'Page views'),
      panel('Sumber trafik', hbars(d.sources.map((s) => ({ key: s.key.startsWith('utm:') ? `utm: ${s.key.slice(4)}` : s.key, value: s.value }))), 'Sesi')),
    h('div', { class: 'cols c2' },
      panel('Negara pengunjung', hbars(d.countries, { label: nameRow }), 'Pengunjung unik'),
      panel('Jam kunjungan (UTC)', chart({ kind: 'bar', labels: d.hours.map((_, i) => String(i).padStart(2, '0')), series: [{ name: 'Page views', values: d.hours }], height: 180, fmt: fmtCompact, labelFmt: (l) => l, tipLabel: (l) => `Pukul ${l}:00 UTC`, empty: 'Belum ada data jam.' }), peak ? `Puncak pukul ${String(d.hours.indexOf(peak)).padStart(2, '0')}:00` : null)),
    h('div', { class: 'cols c3' },
      panel('Browser', hbars(d.browsers)), panel('Perangkat', hbars(d.devices.map((x) => ({ key: { desktop: 'Desktop', mobile: 'Ponsel', tablet: 'Tablet' }[x.key] || x.key, value: x.value })))), panel('Sistem operasi', hbars(d.os))),
    h('p', { class: 'muted small' }, d.granularity === 'month' ? 'Rincian dimensi (halaman, negara, dll.) dihitung dari 90 hari terakhir.' : 'Bot dan crawler dikecualikan. Unique visitor dihitung per hari dari ID acak di browser (tanpa cookie).'));
}
