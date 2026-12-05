import { h, mount, icon, badge, toast, emptyState, errorState, loading, fmtNum, fmtDate, ago, sevBadge, codeBlock, withBusy, modal } from '../ui.js';
import { get, post, patch, qs } from '../api.js';
import { needSite, navigate, store } from '../app.js';

const STATUS = { open: ['Terbuka', 'warn'], resolved: ['Selesai', 'ok'], ignored: ['Diabaikan', ''] };
const SORTS = [['recent', 'Terbaru'], ['count', 'Paling sering'], ['severity', 'Tingkat keparahan']];

export default async function render(page, ctx) {
  const site = needSite(page);
  if (!site) return;
  const f = { q: '', kind: '', severity: '', status: 'open', sort: 'recent', page: 1 };
  const selected = new Set();
  const listBox = h('div');
  const summaryBox = h('div');
  const bulkBar = h('div', { class: 'row wrap hidden', style: { marginBottom: '10px' } });
  let labels = {}, groups = [];

  const q = h('input', { type: 'search', placeholder: 'Cari pesan error atau URL…', 'aria-label': 'Cari error', oninput: debounce((e) => { f.q = e.target.value.trim(); f.page = 1; load(); }, 300) });
  const sel = (key, opts, label) => h('select', { 'aria-label': label, onchange: (e) => { f[key] = e.target.value; f.page = 1; load(); } }, opts.map(([v, l]) => h('option', { value: v, selected: f[key] === v }, l)));
  const kindSel = h('select', { 'aria-label': 'Jenis error', onchange: (e) => { f.kind = e.target.value; f.page = 1; load(); } }, h('option', { value: '' }, 'Semua jenis'));

  const crawlBtn = h('button', { class: 'btn', onclick: (e) => withBusy(e.currentTarget, async () => {
    toast('Memindai tautan beranda dan halaman internal…');
    try { const r = await post(`/sites/${site.id}/crawl`); toast(`${r.links} tautan di ${r.pages} halaman diperiksa: ${r.broken.length} rusak`, r.broken.length ? 'bad' : 'ok'); load(); } catch (ex) { toast(ex.message, 'bad'); }
  }) }, icon('refresh', 15), 'Pindai tautan rusak');

  mount(page, h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Error Monitoring'), h('p', null, `Error JavaScript, HTTP 404/500, tautan rusak, API gagal, dan downtime ${site.domain}, dikelompokkan otomatis.`)), site.role !== 'viewer' ? crawlBtn : null),
    summaryBox,
    h('div', { class: 'row wrap page-filters', style: { marginBottom: '12px' } }, h('div', { class: 'grow', style: { minWidth: '220px' } }, q), kindSel,
      sel('severity', [['', 'Semua tingkat'], ['critical', 'Kritis'], ['high', 'Tinggi'], ['medium', 'Sedang'], ['low', 'Rendah']], 'Tingkat keparahan'),
      sel('status', [['', 'Semua status'], ['open', 'Terbuka'], ['resolved', 'Selesai'], ['ignored', 'Diabaikan']], 'Status'), sel('sort', SORTS, 'Urutan')),
    bulkBar, listBox);

  function drawBulk() {
    bulkBar.classList.toggle('hidden', !selected.size || site.role === 'viewer');
    mount(bulkBar, h('span', { class: 'muted' }, `${selected.size} dipilih`), ...[['resolved', 'Tandai selesai'], ['ignored', 'Abaikan'], ['open', 'Buka kembali']].map(([s, l]) => h('button', { class: 'btn sm', onclick: (e) => withBusy(e.currentTarget, async () => { try { await post(`/sites/${site.id}/errors/bulk`, { status: s, fps: [...selected] }); selected.clear(); toast('Status diperbarui', 'ok'); load(); } catch (ex) { toast(ex.message, 'bad'); } }) }, l)));
  }

  async function load() {
    mount(listBox, loading(3));
    try {
      const r = await get(`/sites/${site.id}/errors${qs({ q: f.q, kind: f.kind, severity: f.severity, status: f.status, sort: f.sort, page: f.page })}`);
      if (!page.isConnected) return;
      labels = r.labels; groups = r.groups;
      if (kindSel.options.length === 1) Object.entries(labels).forEach(([k, l]) => kindSel.append(h('option', { value: k }, l)));
      drawSummary(r.summary); drawList(r);
    } catch (e) { mount(listBox, errorState(e, load)); }
  }

  function drawSummary(s) {
    const sevs = ['critical', 'high', 'medium', 'low'];
    mount(summaryBox, h('div', { class: 'row wrap', style: { marginBottom: '14px' } }, h('span', { class: 'muted' }, `${fmtNum(s.total)} kelompok error`), ...sevs.filter((k) => s.bySeverity[k]).map((k) => h('span', null, sevBadge(k), h('span', { class: 'muted small' }, ` ${s.bySeverity[k]}`)))));
  }

  function drawList(r) {
    if (!r.groups.length) {
      const filtered = f.q || f.kind || f.severity || f.status !== 'open';
      return mount(listBox, h('div', { class: 'panel' }, emptyState({ ic: filtered ? 'bug' : 'check', title: filtered ? 'Tidak ada error yang cocok' : 'Tidak ada error terbuka', text: filtered ? 'Ubah atau hapus filter untuk melihat lebih banyak.' : (site.connection.sdkConnected ? 'Tidak ada error yang terdeteksi. Bagus.' : 'SDK belum terpasang, jadi error belum bisa terdeteksi.') })));
    }
    mount(listBox, h('div', { class: 'panel' }, h('div', { class: 'pb flush tbl-wrap' }, h('table', null,
      h('thead', null, h('tr', null, [site.role !== 'viewer' ? h('th', { style: { width: '34px' } }, h('input', { type: 'checkbox', 'aria-label': 'Pilih semua', onchange: (e) => { groups.forEach((g) => (e.target.checked ? selected.add(g.fp) : selected.delete(g.fp))); drawList(r); drawBulk(); } })) : null, ...['Error', 'Jenis', 'Tingkat', 'Kejadian', 'Terakhir', 'Status'].map((x, i) => h('th', { class: i === 3 ? 'r' : '' }, x))])),
      h('tbody', null, r.groups.map((g) => h('tr', { class: 'click', onclick: (e) => { if (e.target.tagName !== 'INPUT') openDetail(g.fp); } },
        site.role !== 'viewer' ? h('td', null, h('input', { type: 'checkbox', checked: selected.has(g.fp), 'aria-label': 'Pilih', onchange: (e) => { e.target.checked ? selected.add(g.fp) : selected.delete(g.fp); drawBulk(); } })) : null,
        h('td', { style: { maxWidth: '420px' } }, h('div', { class: 'trunc', title: g.message }, g.message || '(tanpa pesan)'), h('div', { class: 'muted small trunc' }, g.requestUrl || g.sampleUrl || '')),
        h('td', null, badge(g.label, '', true)), h('td', null, sevBadge(g.severity)), h('td', { class: 'r num' }, fmtNum(g.count)), h('td', { class: 'muted' }, ago(g.lastSeen)), h('td', null, badge(STATUS[g.status][0], STATUS[g.status][1])))))))),
      r.pages > 1 ? h('div', { class: 'row', style: { justifyContent: 'center', marginTop: '12px' } }, h('button', { class: 'btn sm', disabled: r.page <= 1, onclick: () => { f.page--; load(); } }, 'Sebelumnya'), h('span', { class: 'muted small' }, `Halaman ${r.page} dari ${r.pages}`), h('button', { class: 'btn sm', disabled: r.page >= r.pages, onclick: () => { f.page++; load(); } }, 'Berikutnya')) : null);
    drawBulk();
  }

  async function openDetail(fp) {
    const body = h('div', null, loading(2));
    const m = modal({ title: 'Detail error', body, wide: true });
    try {
      const r = await get(`/sites/${site.id}/errors/${fp}`);
      const g = r.group;
      const setStatus = (s) => withBusy(null, async () => { try { await patch(`/sites/${site.id}/errors/${fp}`, { status: s }); toast('Status diperbarui', 'ok'); m.close(); load(); } catch (ex) { toast(ex.message, 'bad'); } });
      mount(body,
        h('div', { class: 'row wrap' }, sevBadge(g.severity), badge(g.label, '', true), badge(STATUS[g.status][0], STATUS[g.status][1]), h('span', { class: 'muted small' }, `${fmtNum(g.count)} kejadian · pertama ${fmtDate(g.firstSeen)} · terakhir ${fmtDate(g.lastSeen)}`)),
        h('div', null, h('h3', null, 'Pesan'), h('p', { style: { marginTop: '4px', overflowWrap: 'anywhere' } }, g.message || '(tanpa pesan)')),
        g.stack ? h('div', null, h('h3', { style: { marginBottom: '6px' } }, 'Stack trace'), codeBlock(g.stack)) : null,
        g.requestUrl ? h('div', null, h('h3', null, 'Request'), h('p', { class: 'muted', style: { overflowWrap: 'anywhere' } }, `${g.method || ''} ${g.requestUrl} ${g.httpStatus ? `→ ${g.httpStatus}` : ''}`)) : null,
        g.urls && g.urls.length ? h('div', null, h('h3', null, 'Halaman terdampak'), h('ul', { style: { margin: '6px 0 0', paddingLeft: '18px', overflowWrap: 'anywhere' } }, g.urls.map((u) => h('li', null, u)))) : null,
        h('div', { class: 'notice ok' }, h('h3', { style: { marginBottom: '6px' } }, 'Rekomendasi perbaikan'), h('div', { class: 'stack', style: { gap: '10px' } }, g.recommendations.map((x) => h('div', null, h('strong', null, x.title), h('div', { class: 'muted' }, x.detail))))),
        r.events.length ? h('div', null, h('h3', { style: { marginBottom: '6px' } }, 'Kejadian terbaru'), h('div', { class: 'panel' }, h('div', { class: 'pb flush tbl-wrap' }, h('table', null, h('thead', null, h('tr', null, ['Waktu', 'URL halaman', 'Browser', 'Perangkat'].map((x) => h('th', null, x)))), h('tbody', null, r.events.slice(0, 10).map((e) => h('tr', null, h('td', { class: 'num' }, fmtDate(e.ts)), h('td', { style: { overflowWrap: 'anywhere' } }, e.url || '–'), h('td', null, `${e.browser || ''} / ${e.os || ''}`), h('td', null, e.device || ''))))))) ) : null,
        h('div', { class: 'row wrap', style: { justifyContent: 'flex-end' } },
          store.aiOn ? h('button', { class: 'btn', onclick: () => { m.close(); navigate(`/ai?error=${fp}`); } }, icon('spark', 15), 'Analisis dengan AI') : null,
          site.role !== 'viewer' ? [g.status !== 'open' ? h('button', { class: 'btn', onclick: () => setStatus('open') }, 'Buka kembali') : null, g.status !== 'ignored' ? h('button', { class: 'btn', onclick: () => setStatus('ignored') }, 'Abaikan') : null, g.status !== 'resolved' ? h('button', { class: 'btn primary', onclick: () => setStatus('resolved') }, 'Tandai selesai') : null] : null));
    } catch (e) { mount(body, errorState(e)); }
  }
  await load();
}

function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
