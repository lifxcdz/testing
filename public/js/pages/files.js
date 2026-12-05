import { h, mount, icon, badge, modal, toast, confirmDialog, emptyState, errorState, loading, fmtBytes, fmtDate, ago, withBusy } from '../ui.js';
import { get, post, put, qs } from '../api.js';
import { needSite, navigate } from '../app.js';
import { diffView } from '../diff.js';

const MAX = 3 * 1024 * 1024;

export function b64FromBuffer(buf) {
  const a = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode.apply(null, a.subarray(i, i + 0x8000));
  return btoa(s);
}
function downloadBase64(name, b64, type = 'application/octet-stream') {
  const bin = atob(b64); const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const a = h('a', { href: url, download: name }); document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export default async function render(page, ctx) {
  const site = needSite(page);
  if (!site) return;
  const path = (ctx.query.path || '').replace(/^\/+|\/+$/g, '');
  const canAdmin = site.role !== 'viewer';
  const body = h('div');
  const go = (p) => navigate(`/files${p ? qs({ path: p }) : ''}`);

  mount(page, h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'File Manager'), h('p', null, `Lihat dan kelola file ${site.domain} yang Anda izinkan. Setiap perubahan menyimpan versi sebelumnya.`))), body);

  async function load() {
    mount(body, loading(2));
    try {
      const r = await get(`/sites/${site.id}/files${qs({ path })}`);
      if (!page.isConnected) return;
      if (!r.enabled) {
        return mount(body, h('div', { class: 'panel' }, emptyState({ ic: 'lock', title: 'Akses file belum diaktifkan', text: 'Aktifkan File Manager dan pilih jalur yang boleh diakses di pengaturan website. File sensitif seperti .env selalu diblokir.', action: h('a', { class: 'btn primary', href: `#/sites/${site.id}?tab=pengaturan` }, 'Buka pengaturan') })));
      }
      mount(body, view(r));
    } catch (e) { mount(body, h('div', { class: 'panel' }, errorState(e, load)), e.code === 'agent_not_installed' || e.code === 'agent_unreachable' || e.code === 'agent_auth_failed' ? h('p', { class: 'muted small', style: { marginTop: '10px' } }, 'Pastikan agent terpasang dan aktif. ', h('a', { href: `#/sites/${site.id}?tab=pemasangan` }, 'Lihat panduan pemasangan.')) : null); }
  }

  function view(r) {
    const parts = path ? path.split('/') : [];
    const crumbs = h('div', { class: 'crumbs' }, h('button', { onclick: () => go('') }, site.domain), ...parts.flatMap((p, i) => [h('span', { class: 'faint' }, '/'), h('button', { onclick: () => go(parts.slice(0, i + 1).join('/')) }, p)]));
    const up = parts.length ? h('button', { class: 'btn sm', onclick: () => go(parts.slice(0, -1).join('/')) }, '← Naik') : null;
    const fileInput = h('input', { type: 'file', class: 'hidden', onchange: (e) => upload(e.target.files[0], r) });
    return h('div', { class: 'panel' },
      h('div', { class: 'ph' }, h('div', { class: 'row wrap' }, up, crumbs), r.canWrite && canAdmin ? h('div', { class: 'row' }, fileInput, h('button', { class: 'btn sm', onclick: () => fileInput.click() }, icon('upload', 14), 'Unggah'), h('button', { class: 'btn sm', onclick: newFolder }, icon('plus', 14), 'Folder baru')) : null),
      r.entries.length ? h('div', { class: 'pb flush tbl-wrap' }, h('table', null, h('thead', null, h('tr', null, ['Nama', 'Ukuran', 'Diubah', ''].map((x, i) => h('th', { class: i === 1 ? 'r' : '' }, x)))),
        h('tbody', null, r.entries.map((e) => h('tr', { class: 'click', onclick: () => (e.type === 'dir' ? go(e.path) : openFile(e)) },
          h('td', null, h('span', { class: 'row' }, icon(e.type === 'dir' ? 'folder' : 'file', 16), e.name)),
          h('td', { class: 'r num muted' }, e.type === 'dir' ? '' : fmtBytes(e.size)), h('td', { class: 'muted' }, e.mtime ? ago(e.mtime) : ''),
          h('td', { class: 'r' }, canAdmin && r.canWrite ? h('button', { class: 'btn sm ghost', 'aria-label': `Hapus ${e.name}`, onclick: (ev) => { ev.stopPropagation(); remove(e); } }, icon('trash', 14)) : null)))))) : emptyState({ ic: 'folder', title: 'Folder kosong', text: path ? 'Tidak ada file yang diizinkan di folder ini.' : 'Tidak ada file pada jalur yang diizinkan.' }));
  }

  async function upload(file, r) {
    if (!file) return;
    if (file.size > MAX) return toast(`Ukuran maksimum ${MAX / 1048576} MB per file`, 'bad');
    const target = path ? `${path}/${file.name}` : file.name;
    const exists = r.entries.some((e) => e.name === file.name);
    if (exists && !(await confirmDialog({ title: 'Timpa file?', message: `${file.name} sudah ada. File lama disimpan sebagai versi sebelumnya.`, confirmText: 'Timpa' }))) return;
    try { await put(`/sites/${site.id}/files/content`, { path: target, contentBase64: b64FromBuffer(await file.arrayBuffer()), confirm: true, source: 'upload' }); toast(`${file.name} diunggah`, 'ok'); load(); } catch (ex) { toast(ex.message, 'bad'); }
  }
  function newFolder() {
    const name = h('input', { type: 'text', placeholder: 'nama-folder', maxlength: 100 });
    const ok = h('button', { class: 'btn primary' }, 'Buat folder');
    const m = modal({ title: 'Folder baru', body: h('label', { class: 'field' }, h('span', null, 'Nama folder'), name), footer: [ok] });
    const run = () => withBusy(ok, async () => { const n = name.value.trim(); if (!n || /[\\/]/.test(n)) return toast('Nama folder tidak valid', 'bad'); try { await post(`/sites/${site.id}/files/mkdir`, { path: path ? `${path}/${n}` : n }); m.close(); toast('Folder dibuat', 'ok'); load(); } catch (ex) { toast(ex.message, 'bad'); } });
    ok.addEventListener('click', run); name.addEventListener('keydown', (e) => e.key === 'Enter' && run());
  }
  async function remove(e) {
    if (!(await confirmDialog({ title: `Hapus ${e.name}?`, message: e.type === 'dir' ? 'Folder harus kosong.' : 'Versi terakhir disimpan di riwayat sehingga masih dapat dipulihkan.', confirmText: 'Hapus', danger: true }))) return;
    try { await post(`/sites/${site.id}/files/delete`, { path: e.path, isDir: e.type === 'dir', confirm: true }); toast('Dihapus', 'ok'); load(); } catch (ex) { toast(ex.message, 'bad'); }
  }

  async function openFile(entry) {
    const box = h('div', null, loading(1));
    const m = modal({ title: entry.path, body: box, wide: true });
    try {
      const f = await get(`/sites/${site.id}/files/content${qs({ path: entry.path, download: '1' })}`);
      const dl = h('button', { class: 'btn', onclick: () => downloadBase64(entry.name, f.contentBase64) }, icon('download', 15), 'Unduh');
      const hist = h('button', { class: 'btn', onclick: () => versions(entry.path, f) }, icon('history', 15), 'Riwayat');
      if (!f.isText) return mount(box, h('p', { class: 'muted' }, `File biner, ${fmtBytes(f.size)}. Pratinjau tidak tersedia.`), h('div', { class: 'row' }, dl, hist));
      const ta = h('textarea', { spellcheck: 'false', style: { minHeight: '45vh', fontFamily: 'ui-monospace, Menlo, monospace', fontSize: '12.5px', whiteSpace: 'pre', overflow: 'auto' }, readonly: !canAdmin }, f.text);
      const save = h('button', { class: 'btn primary', disabled: !canAdmin, onclick: () => {
        if (ta.value === f.text) return toast('Tidak ada perubahan');
        const confirmBtn = h('button', { class: 'btn primary' }, 'Simpan ke server');
        const m2 = modal({ title: 'Tinjau perubahan', wide: true, body: [h('p', { class: 'muted' }, `Perubahan akan ditulis langsung ke ${entry.path} di server Anda. Versi sebelumnya disimpan.`), diffView(f.text, ta.value)], footer: [h('button', { class: 'btn', onclick: () => m2.close() }, 'Batal'), confirmBtn] });
        confirmBtn.addEventListener('click', () => withBusy(confirmBtn, async () => { try { await put(`/sites/${site.id}/files/content`, { path: entry.path, text: ta.value, confirm: true, source: 'manual' }); m2.close(); m.close(); toast('File disimpan', 'ok'); load(); } catch (ex) { toast(ex.message, 'bad'); } }));
      } }, 'Simpan');
      mount(box, h('div', { class: 'muted small' }, `${fmtBytes(f.size)} · diubah ${f.mtime ? fmtDate(f.mtime) : '–'}`), ta, h('div', { class: 'row wrap', style: { justifyContent: 'flex-end' } }, hist, dl, save));
    } catch (e) { mount(box, errorState(e)); }
  }

  async function versions(filePath, current) {
    const box = h('div', null, loading(1));
    const m = modal({ title: `Riwayat — ${filePath}`, wide: true, body: box });
    try {
      const r = await get(`/sites/${site.id}/files/versions${qs({ path: filePath })}`);
      if (!r.versions.length) return mount(box, emptyState({ ic: 'history', title: 'Belum ada riwayat', text: 'Versi disimpan otomatis setiap kali file diubah atau dihapus lewat WebControl.' }));
      const detail = h('div');
      mount(box, h('div', { class: 'panel' }, h('div', { class: 'pb flush tbl-wrap' }, h('table', null, h('thead', null, h('tr', null, ['Waktu', 'Aksi', 'Oleh', 'Ukuran', ''].map((x) => h('th', null, x)))),
        h('tbody', null, r.versions.map((v) => h('tr', null, h('td', { class: 'num' }, fmtDate(v.ts)), h('td', null, { write: 'Ditulis', delete: 'Dihapus', 'restore-version': 'Pemulihan versi' }[v.action] || v.action), h('td', { class: 'muted' }, v.by), h('td', { class: 'num' }, fmtBytes(v.size)),
          h('td', { class: 'r' }, h('div', { class: 'row', style: { justifyContent: 'flex-end' } },
            h('button', { class: 'btn sm', onclick: async () => { mount(detail, loading(1)); try { const x = await get(`/sites/${site.id}/files/versions/${v.id}`); mount(detail, x.isText ? [h('h3', { style: { margin: '14px 0 6px' } }, `Perbandingan: versi ${fmtDate(v.ts)} → file saat ini`), diffView(x.text, current && current.isText ? current.text : '')] : h('p', { class: 'muted' }, 'File biner, tidak dapat dibandingkan.')); } catch (ex) { mount(detail, errorState(ex)); } } }, 'Bandingkan'),
            canAdmin ? h('button', { class: 'btn sm', onclick: async () => { if (!(await confirmDialog({ title: 'Pulihkan versi ini?', message: `File saat ini akan diganti dengan versi ${fmtDate(v.ts)}. Isi saat ini disimpan sebagai versi baru.`, confirmText: 'Pulihkan' }))) return; try { await post(`/sites/${site.id}/files/versions/${v.id}/restore`, { confirm: true }); toast('Versi dipulihkan', 'ok'); m.close(); load(); } catch (ex) { toast(ex.message, 'bad'); } } }, 'Pulihkan') : null)))))))), detail);
    } catch (e) { mount(box, errorState(e)); }
  }

  await load();
}
