import { h, mount, icon, badge, toast, emptyState, errorState, loading, fmtNum, fmtMs, fmtDate, ago, withBusy } from '../ui.js';
import { get, post } from '../api.js';
import { needSite } from '../app.js';
import { chart, legend, dist } from '../charts.js';
import { figure, stateBadge } from './_common.js';

const VITALS = [
  ['lcp', 'LCP', 'Waktu elemen terbesar tampil', (v) => fmtMs(v)],
  ['inp', 'INP', 'Respons terhadap interaksi (perkiraan)', (v) => fmtMs(v)],
  ['cls', 'CLS', 'Kestabilan tata letak', (v) => String(v).replace('.', ',')],
  ['fcp', 'FCP', 'Waktu konten pertama tampil', (v) => fmtMs(v)],
  ['ttfb', 'TTFB', 'Waktu respons server', (v) => fmtMs(v)],
  ['load', 'Load', 'Waktu muat halaman penuh', (v) => fmtMs(v)],
];
const RATING = { good: ['Baik', 'ok'], 'needs-improvement': ['Perlu perbaikan', 'warn'], poor: ['Buruk', 'bad'] };
const SEVC = { high: 'bad', medium: 'warn', low: '' };

export default async function render(page) {
  const site = needSite(page);
  if (!site) return;
  let range = '7d';
  const body = h('div');
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Rentang waktu' });
  const checkBtn = site.role !== 'viewer' ? h('button', { class: 'btn', onclick: (e) => withBusy(e.currentTarget, async () => {
    try { const r = await post(`/sites/${site.id}/check-now`); toast(r.result.ok ? `Online — ${fmtMs(r.result.ms)}` : `Bermasalah: ${r.result.error}`, r.result.ok ? 'ok' : 'bad'); load(); } catch (ex) { toast(ex.message, 'bad'); }
  }) }, icon('refresh', 15), 'Periksa sekarang') : null;
  const drawSeg = () => mount(seg, [['7d', '7 hari'], ['30d', '30 hari'], ['90d', '90 hari']].map(([k, l]) => h('button', { 'aria-pressed': String(k === range), onclick: () => { range = k; drawSeg(); load(); } }, l)));
  mount(page, h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Performance'), h('p', null, `Uptime dan waktu respons dari pemeriksaan server, Core Web Vitals dari pengunjung nyata ${site.domain}.`)), h('div', { class: 'row wrap' }, seg, checkBtn)), body);
  drawSeg();

  async function load() {
    mount(body, loading());
    try { const d = await get(`/sites/${site.id}/performance?range=${range}`); if (page.isConnected) mount(body, view(d)); } catch (e) { mount(body, errorState(e, load)); }
  }

  function view(d) {
    const m = d.monitor;
    const lab = (l) => l.slice(5).replace('-', '/');
    const cur = m.current;
    return h('div', { class: 'stack', style: { gap: '22px' } },
      h('div', { class: 'figures' },
        figure(m.uptime != null ? `${String(m.uptime).replace('.', ',')}%` : '–', 'Uptime', h('div', { class: 'd faint' }, m.checks ? `${fmtNum(m.checks)} pemeriksaan` : 'Belum ada pemeriksaan')),
        figure(fmtMs(m.avgResponseMs), 'Response time rata-rata'),
        figure(fmtMs(m.avgTtfbMs), 'TTFB server rata-rata'),
        figure(d.vitals.load && d.vitals.load.n ? fmtMs(d.vitals.load.p75) : '–', 'Loading speed (p75)', h('div', { class: 'd faint' }, d.vitals.load && d.vitals.load.n ? `${fmtNum(d.vitals.load.n)} sampel` : 'Belum ada data pengunjung')),
        figure(cur && cur.lastCheck ? stateBadge({ state: cur.state }) : '–', 'Status saat ini', cur && cur.lastCheck ? h('div', { class: 'd faint' }, ago(cur.lastCheck)) : null)),
      d.recommendations.length ? h('div', { class: 'panel' }, h('div', { class: 'ph' }, h('h2', null, 'Rekomendasi optimasi'), h('span', { class: 'muted small' }, 'Berdasarkan pengukuran nyata periode ini')),
        h('div', { class: 'list' }, d.recommendations.map((r) => h('div', null, h('div', { class: 'row wrap' }, badge(r.severity === 'high' ? 'Prioritas tinggi' : r.severity === 'medium' ? 'Sedang' : 'Rendah', SEVC[r.severity] || ''), badge(r.metric, 'info', true), h('strong', null, r.title)), h('div', { class: 'muted', style: { marginTop: '5px' } }, r.detail))))) : (d.hasRum || m.checks ? h('div', { class: 'notice ok' }, 'Tidak ada masalah performa yang terdeteksi pada periode ini.') : null),
      h('div', { class: 'cols c2' },
        h('div', { class: 'panel' }, h('div', { class: 'ph' }, h('h2', null, 'Waktu respons'), legend([{ name: 'Rata-rata harian' }])), h('div', { class: 'pb' }, chart({ labels: d.timeline.map((x) => x.t), series: [{ name: 'Respons', values: d.timeline.map((x) => x.responseMs) }], height: 190, fmt: fmtMs, labelFmt: lab, tipLabel: (l) => fmtDate(Date.parse(l), false), empty: 'Belum ada pemeriksaan uptime. Tekan "Periksa sekarang" atau tunggu pemeriksaan terjadwal.' }))),
        h('div', { class: 'panel' }, h('div', { class: 'ph' }, h('h2', null, 'Uptime harian'), legend([{ name: '%', color: '#34c58e' }])), h('div', { class: 'pb' }, chart({ labels: d.timeline.map((x) => x.t), series: [{ name: 'Uptime', values: d.timeline.map((x) => x.uptime), color: '#34c58e' }], height: 190, yMin: Math.min(95, ...d.timeline.map((x) => x.uptime).filter((v) => v != null)), yMax: 100, fmt: (v) => `${Math.round(v)}%`, tipFmt: (v) => `${String(v).replace('.', ',')}%`, labelFmt: lab, tipLabel: (l) => fmtDate(Date.parse(l), false), empty: 'Belum ada data uptime.' })))),
      h('div', { class: 'panel' }, h('div', { class: 'ph' }, h('h2', null, 'Core Web Vitals'), h('span', { class: 'muted small' }, 'Persentil ke-75 dari pengunjung nyata')),
        d.hasRum ? h('div', { class: 'pb' }, h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: '22px' } }, VITALS.map(([k, name, desc, fmt]) => {
          const v = d.vitals[k];
          if (!v || !v.n) return h('div', null, h('div', { class: 'row' }, h('strong', null, name), badge('Belum ada data', '', true)), h('div', { class: 'muted small' }, desc));
          const [rl, rc] = RATING[v.rating];
          return h('div', null, h('div', { class: 'row between' }, h('strong', null, name), badge(rl, rc)), h('div', { style: { fontFamily: 'var(--display)', fontSize: '26px', fontWeight: 600, margin: '4px 0' }, class: 'num' }, fmt(v.p75)), h('div', { class: 'muted small', style: { marginBottom: '8px' } }, `${desc} · ${fmtNum(v.n)} sampel`), dist(v.good, v.needs, v.poor), h('div', { class: 'faint small', style: { marginTop: '5px' } }, `Baik ${String(v.good).replace('.', ',')}% · Perlu perbaikan ${String(v.needs).replace('.', ',')}% · Buruk ${String(v.poor).replace('.', ',')}%`));
        }))) : emptyState({ ic: 'speed', title: 'Belum ada data Web Vitals', text: site.connection.sdkConnected ? 'SDK aktif; metrik dikirim saat pengunjung meninggalkan halaman. Data muncul setelah ada kunjungan nyata.' : 'Pasang SDK untuk mengukur performa dari pengunjung nyata.', action: site.connection.sdkConnected ? null : h('a', { class: 'btn', href: `#/sites/${site.id}?tab=pemasangan` }, 'Pasang SDK') })),
      d.hasRum ? h('div', { class: 'cols c2' },
        h('div', { class: 'panel' }, h('div', { class: 'ph' }, h('h2', null, 'Performa halaman'), h('span', { class: 'muted small' }, 'Paling lambat dulu')), h('div', { class: 'pb flush tbl-wrap' }, h('table', null, h('thead', null, h('tr', null, ['Halaman', 'LCP', 'Muat', 'Sampel'].map((x, i) => h('th', { class: i ? 'r' : '' }, x)))), h('tbody', null, d.pages.map((p) => h('tr', null, h('td', null, h('code', null, p.path)), h('td', { class: 'r num' }, fmtMs(p.lcp)), h('td', { class: 'r num' }, fmtMs(p.load)), h('td', { class: 'r num' }, fmtNum(p.n)))))))),
        h('div', { class: 'panel' }, h('div', { class: 'ph' }, h('h2', null, 'Respons API'), h('span', { class: 'muted small' }, 'Dari panggilan fetch/XHR pengunjung')), d.apis.length ? h('div', { class: 'pb flush tbl-wrap' }, h('table', null, h('thead', null, h('tr', null, ['Endpoint', 'Rata-rata', 'Gagal', 'Panggilan'].map((x, i) => h('th', { class: i ? 'r' : '' }, x)))), h('tbody', null, d.apis.map((a) => h('tr', null, h('td', null, h('code', null, a.key)), h('td', { class: 'r num' }, fmtMs(a.avgMs)), h('td', { class: `r num ${a.failRate > 5 ? 'down' : ''}` }, `${String(a.failRate).replace('.', ',')}%`), h('td', { class: 'r num' }, fmtNum(a.n))))))) : emptyState({ title: 'Belum ada panggilan API', text: 'Endpoint dengan jalur /api, /graphql, atau .json akan tercatat otomatis.' }))) : null,
      d.timeline.some((x) => x.lcp != null) ? h('div', { class: 'panel' }, h('div', { class: 'ph' }, h('h2', null, 'Tren LCP'), legend([{ name: 'Rata-rata harian', color: '#b48cff' }])), h('div', { class: 'pb' }, chart({ labels: d.timeline.map((x) => x.t), series: [{ name: 'LCP', values: d.timeline.map((x) => x.lcp), color: '#b48cff' }], height: 180, fmt: fmtMs, labelFmt: lab, tipLabel: (l) => fmtDate(Date.parse(l), false) }))) : null);
  }
  await load();
}
