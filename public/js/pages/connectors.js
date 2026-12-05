import { h, mount, icon, badge, modal, toast, confirmDialog, emptyState, errorState, loading, field, copyText, codeBlock, fmtDate, ago, withBusy } from '../ui.js';
import { get, post, del } from '../api.js';
import { store } from '../app.js';
import { connBadge, installGuide, askSecondFactor } from './_common.js';

export default async function render(page) {
  const body = h('div', { class: 'stack', style: { gap: '22px' } });
  mount(page, h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'API & Connectors'), h('p', null, 'Connector memasang WebControl di website Anda. API key memberi akses baca-saja ke data pemantauan untuk skrip atau dashboard lain.'))), body);

  async function load() {
    mount(body, loading(2));
    try {
      const keys = await get('/keys');
      if (!page.isConnected) return;
      mount(body, connectors(), apiKeys(keys.keys), docs());
    } catch (e) { mount(body, errorState(e, load)); }
  }

  function connectors() {
    return h('div', { class: 'panel' }, h('div', { class: 'ph' }, h('h2', null, 'Connector website'), h('a', { class: 'btn sm', href: '#/sites' }, icon('plus', 14), 'Tambah website')),
      store.sites.length ? h('div', { class: 'pb flush tbl-wrap' }, h('table', null, h('thead', null, h('tr', null, ['Website', 'Site ID', 'SDK', 'Agent', ''].map((x) => h('th', null, x)))),
        h('tbody', null, store.sites.map((s) => {
          const c = s.connection;
          return h('tr', null, h('td', null, h('div', null, s.name), h('div', { class: 'muted small' }, s.domain)),
            h('td', null, h('span', { class: 'row' }, h('code', null, s.id), h('button', { class: 'btn sm ghost', 'aria-label': 'Salin Site ID', onclick: () => copyText(s.id, 'Site ID disalin') }, icon('copy', 13)))),
            h('td', null, c.sdkConnected ? badge('Aktif', 'ok') : badge('Belum', ''), c.sdkLastSeen ? h('div', { class: 'faint small' }, ago(c.sdkLastSeen)) : null),
            h('td', null, c.agentConnected ? badge('Aktif', 'ok') : badge('Belum', ''), c.agentLastOk ? h('div', { class: 'faint small' }, ago(c.agentLastOk)) : null),
            h('td', { class: 'r' }, h('button', { class: 'btn sm', onclick: async (e) => withBusy(e.currentTarget, async () => { try { const r = await get(`/sites/${s.id}`); modal({ title: `Pasang connector — ${s.name}`, wide: true, body: installGuide(r.install, { site: s }) }); } catch (ex) { toast(ex.message, 'bad'); } }) }, 'Panduan pemasangan')));
        })))) : emptyState({ ic: 'plug', title: 'Belum ada website', text: 'Tambahkan website untuk mendapatkan Site ID dan panduan pemasangan.', action: h('a', { class: 'btn primary', href: '#/sites' }, 'Tambah website') }));
  }

  function apiKeys(keys) {
    return h('div', { class: 'panel' }, h('div', { class: 'ph' }, h('h2', null, 'API key'), h('button', { class: 'btn sm primary', onclick: createKey, disabled: !store.sites.length }, icon('plus', 14), 'Buat API key')),
      keys.length ? h('div', { class: 'pb flush tbl-wrap' }, h('table', null, h('thead', null, h('tr', null, ['Nama', 'Key', 'Website', 'Terakhir dipakai', 'Status', ''].map((x) => h('th', null, x)))),
        h('tbody', null, keys.map((k) => h('tr', null, h('td', null, k.name), h('td', null, h('code', null, k.prefix)),
          h('td', { class: 'muted' }, k.siteIds.map((id) => (store.sites.find((s) => s.id === id) || { domain: id }).domain).join(', ')),
          h('td', { class: 'muted' }, k.lastUsedAt ? ago(k.lastUsedAt) : 'Belum pernah'), h('td', null, k.revoked ? badge('Dicabut', 'bad') : badge('Aktif', 'ok')),
          h('td', { class: 'r' }, k.revoked ? null : h('button', { class: 'btn sm danger', onclick: async () => { if (await confirmDialog({ title: 'Cabut API key?', message: `"${k.name}" langsung berhenti berfungsi.`, confirmText: 'Cabut', danger: true })) { try { await del(`/keys/${k.id}`); toast('API key dicabut', 'ok'); load(); } catch (ex) { toast(ex.message, 'bad'); } } } }, 'Cabut')))))))
        : emptyState({ ic: 'lock', title: 'Belum ada API key', text: 'API key bersifat baca-saja dan dibatasi pada website yang Anda pilih.' }));
  }

  function createKey() {
    const name = h('input', { type: 'text', maxlength: 60, placeholder: 'Contoh: Dashboard kantor' });
    const picks = store.sites.map((s) => ({ s, el: h('input', { type: 'checkbox' }) }));
    const go = h('button', { class: 'btn primary' }, 'Buat key');
    const m = modal({ title: 'Buat API key', body: [field('Nama', name), h('div', null, h('div', { style: { fontWeight: 500, marginBottom: '6px' } }, 'Website yang boleh dibaca'), h('div', { class: 'stack', style: { gap: '8px' } }, picks.map(({ s, el }) => h('label', { class: 'check' }, el, h('span', null, `${s.name} `, h('span', { class: 'muted' }, s.domain)))))), h('div', { class: 'notice' }, 'Scope: baca saja (statistik, error, performa, daftar backup). Key tidak dapat mengubah data, membuka file, atau menjalankan backup.')], footer: [go] });
    go.addEventListener('click', () => withBusy(go, async () => {
      const siteIds = picks.filter((p) => p.el.checked).map((p) => p.s.id);
      if (!name.value.trim()) return toast('Isi nama key', 'bad');
      if (!siteIds.length) return toast('Pilih minimal satu website', 'bad');
      const sf = await askSecondFactor(store.me, 'Verifikasi untuk membuat API key.'); if (!sf) return;
      try {
        const r = await post('/keys', { name: name.value.trim(), siteIds, ...sf }); m.close();
        modal({ title: 'API key dibuat', body: [h('div', { class: 'notice warn' }, 'Salin token sekarang. Token tidak akan ditampilkan lagi.'), h('div', { class: 'row wrap' }, h('code', { style: { wordBreak: 'break-all' } }, r.token), h('button', { class: 'btn sm', onclick: () => copyText(r.token, 'Token disalin') }, icon('copy', 14), 'Salin'))], footer: [h('button', { class: 'btn primary', onclick: (e) => { e.target.closest('.modal-bg').remove(); load(); } }, 'Sudah saya salin')] });
      } catch (ex) { toast(ex.message, 'bad'); }
    }));
  }

  function docs() {
    const base = location.origin;
    const sid = (store.sites[0] || { id: 'wc_xxxxxxxx' }).id;
    return h('div', { class: 'panel' }, h('div', { class: 'ph' }, h('h2', null, 'Pemakaian API')), h('div', { class: 'pb stack' },
      h('p', { class: 'muted' }, 'Kirim API key lewat header Authorization. Semua endpoint di bawah hanya membaca data.'),
      codeBlock(`curl -H "Authorization: Bearer wck_..." \\\n  "${base}/api/overview"\n\ncurl -H "Authorization: Bearer wck_..." \\\n  "${base}/api/sites/${sid}/analytics?range=30d"\n\ncurl -H "Authorization: Bearer wck_..." \\\n  "${base}/api/sites/${sid}/errors?status=open&severity=high"\n\ncurl -H "Authorization: Bearer wck_..." \\\n  "${base}/api/sites/${sid}/performance?range=7d"`, { lang: 'sh' }),
      h('p', { class: 'muted small' }, 'Endpoint baca: /api/overview, /api/sites, /api/sites/:id, /analytics, /realtime, /errors, /performance, /backups. Batas laju berlaku per key.')));
  }

  await load();
}
