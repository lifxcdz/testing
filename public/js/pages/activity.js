import { h, mount, emptyState, errorState, loading, fmtDate, ago, badge } from '../ui.js';
import { get, qs } from '../api.js';
import { store } from '../app.js';
import { actionLabel } from './overview.js';

const GROUPS = [['', 'Semua aktivitas'], ['auth.', 'Login & keamanan'], ['site.', 'Website'], ['backup.', 'Backup & restore'], ['file.', 'File'], ['error.', 'Error'], ['monitor.', 'Pemantauan'], ['ai.', 'AI'], ['apikey.', 'API key']];
const VIA = { session: 'Dashboard', apikey: 'API key', system: 'Sistem' };

export default async function render(page) {
  const f = { siteId: '', action: '' };
  let items = [], next = null;
  const body = h('div');
  const siteSel = h('select', { 'aria-label': 'Website', onchange: (e) => { f.siteId = e.target.value; load(true); } }, h('option', { value: '' }, 'Semua aktivitas akun'), store.sites.map((s) => h('option', { value: s.id }, s.domain)));
  const actSel = h('select', { 'aria-label': 'Jenis aktivitas', onchange: (e) => { f.action = e.target.value; load(true); } }, GROUPS.map(([v, l]) => h('option', { value: v }, l)));
  mount(page, h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Activity Logs'), h('p', null, 'Catatan aksi pada akun dan website Anda: login, perubahan pengaturan, backup, restore, dan akses file.')), h('div', { class: 'row wrap' }, siteSel, actSel)), body);

  async function load(reset) {
    if (reset) { items = []; next = null; mount(body, loading(2)); }
    try {
      const r = await get(`/activity${qs({ siteId: f.siteId, action: f.action, limit: 50, before: next })}`);
      if (!page.isConnected) return;
      items = items.concat(r.items); next = r.next;
      draw();
    } catch (e) { mount(body, errorState(e, () => load(reset))); }
  }
  function draw() {
    if (!items.length) return mount(body, h('div', { class: 'panel' }, emptyState({ ic: 'log', title: 'Belum ada aktivitas', text: 'Aksi penting akan tercatat di sini.' })));
    mount(body, h('div', { class: 'panel' }, h('div', { class: 'pb flush tbl-wrap' }, h('table', null, h('thead', null, h('tr', null, ['Waktu', 'Aktivitas', 'Detail', 'Pelaku', 'Alamat IP'].map((x) => h('th', null, x)))),
      h('tbody', null, items.map((a) => h('tr', null, h('td', { class: 'num', title: fmtDate(a.ts) }, h('div', null, ago(a.ts)), h('div', { class: 'faint small' }, fmtDate(a.ts))), h('td', null, actionLabel(a.action), a.siteId && !f.siteId ? h('div', { class: 'faint small' }, (store.sites.find((s) => s.id === a.siteId) || { domain: a.siteId }).domain) : null),
        h('td', { class: 'muted small', style: { maxWidth: '280px', overflowWrap: 'anywhere' } }, detail(a.meta)), h('td', null, a.email || '–', h('div', { class: 'faint small' }, VIA[a.via] || a.via || '')), h('td', { class: 'muted num' }, a.ip || '–'))))))),
      next ? h('div', { class: 'row', style: { justifyContent: 'center', marginTop: '12px' } }, h('button', { class: 'btn', onclick: () => load(false) }, 'Muat lebih banyak')) : null);
  }
  const detail = (m) => Object.entries(m || {}).filter(([, v]) => v != null && v !== '').map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · ');
  await load(true);
}
