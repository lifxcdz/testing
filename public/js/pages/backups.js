import { h, mount, icon, badge, modal, toast, confirmDialog, emptyState, errorState, loading, field, check, fmtBytes, fmtDate, ago, withBusy } from '../ui.js';
import { get, post, del } from '../api.js';
import { needSite, store } from '../app.js';
import { figure, askSecondFactor } from './_common.js';

const ST = { completed: ['Selesai', 'ok'], running: ['Berjalan', 'info'], pending: ['Menunggu', 'info'], failed: ['Gagal', 'bad'] };
const TYPE = { manual: 'Manual', scheduled: 'Terjadwal' };

export default async function render(page) {
  const site = needSite(page);
  if (!site) return;
  const canAdmin = site.role !== 'viewer';
  const body = h('div');
  let timer = null;
  mount(page, h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Backup & Restore'), h('p', null, `Backup file dan database ${site.domain}. Data diunggah langsung dari server Anda ke penyimpanan privat.`))), body);

  async function load(silent) {
    if (!silent) mount(body, loading(3));
    try {
      const d = await get(`/sites/${site.id}/backups`);
      if (!page.isConnected) return;
      mount(body, view(d));
      const busy = d.backups.some((b) => ['running', 'pending'].includes(b.status) || (b.restore && b.restore.status === 'running'));
      clearTimeout(timer);
      if (busy) timer = setTimeout(() => load(true), 3000);
    } catch (e) { if (!silent) mount(body, errorState(e, () => load())); }
  }

  function view(d) {
    const last = d.backups.find((b) => b.status === 'completed');
    const running = d.backups.find((b) => ['running', 'pending'].includes(b.status));
    const cfg = d.settings || {};
    const hasDbCfg = true;
    const files = h('input', { type: 'checkbox', checked: true, id: 'bk-files' });
    const db = h('input', { type: 'checkbox', id: 'bk-db' });
    const startBtn = h('button', { class: 'btn primary', disabled: !canAdmin || !!running || !d.agentConnected, onclick: () => withBusy(startBtn, async () => {
      try { await post(`/sites/${site.id}/backups`, { files: files.checked, database: db.checked }); toast('Backup dimulai', 'ok'); load(); } catch (ex) { toast(ex.message, 'bad'); }
    }) }, icon('backup', 15), running ? 'Backup berjalan…' : 'Backup sekarang');
    return h('div', { class: 'stack', style: { gap: '22px' } },
      h('div', { class: 'figures' },
        figure(last ? fmtDate(last.completedAt || last.createdAt) : 'Belum ada', 'Backup berhasil terakhir'),
        figure(fmtBytes(d.totalSize), 'Total ukuran tersimpan'),
        figure(String(d.backups.filter((b) => b.status === 'completed').length), 'Backup tersedia'),
        figure(cfg.enabled ? (cfg.frequency === 'weekly' ? 'Mingguan' : 'Harian') : 'Mati', 'Backup otomatis', cfg.enabled ? h('div', { class: 'd faint' }, `simpan ${cfg.retention} terbaru`) : h('div', { class: 'd' }, h('a', { href: `#/sites/${site.id}?tab=pengaturan` }, 'Atur jadwal')))),
      !d.agentConnected ? h('div', { class: 'notice warn' }, h('strong', null, 'Agent belum terhubung. '), 'Backup dan restore dijalankan oleh agent di server Anda. ', h('a', { href: `#/sites/${site.id}?tab=pemasangan` }, 'Pasang agent'), ' lalu tekan Uji koneksi.') : null,
      canAdmin ? h('div', { class: 'panel' }, h('div', { class: 'ph' }, h('h2', null, 'Buat backup manual')), h('div', { class: 'pb row wrap' },
        h('label', { class: 'check' }, files, h('span', null, 'File website')), h('label', { class: 'check' }, db, h('span', null, 'Database', h('span', { class: 'muted small', style: { display: 'block' } }, 'Perlu WEBCONTROL_DB_* di agent'))), h('div', { class: 'right' }, startBtn))) : null,
      h('div', { class: 'panel' }, h('div', { class: 'ph' }, h('h2', null, 'Riwayat backup'), h('button', { class: 'btn sm ghost', onclick: () => load() }, icon('refresh', 14), 'Muat ulang')),
        d.backups.length ? h('div', { class: 'pb flush tbl-wrap' }, h('table', null,
          h('thead', null, h('tr', null, ['Tanggal & waktu', 'Jenis', 'Isi', 'Ukuran', 'Status', ''].map((x, i) => h('th', { class: i === 3 ? 'r' : '' }, x)))),
          h('tbody', null, d.backups.map((b) => {
            const parts = Object.keys(b.parts || {});
            const rs = b.restore;
            return h('tr', null,
              h('td', null, h('div', { class: 'num' }, fmtDate(b.createdAt)), h('div', { class: 'muted small' }, b.createdBy || '')),
              h('td', null, TYPE[b.type] || b.type),
              h('td', null, [b.includeFiles ? 'File' : null, b.includeDatabase ? 'Database' : null].filter(Boolean).join(' + ')),
              h('td', { class: 'r num' }, b.status === 'completed' ? fmtBytes(b.size) : '–'),
              h('td', null, badge(ST[b.status][0], ST[b.status][1]), b.status === 'failed' && b.error ? h('div', { class: 'small', style: { color: 'var(--bad)', maxWidth: '260px' }, title: b.error }, b.error) : null,
                rs ? h('div', { class: 'small', style: { marginTop: '4px' } }, rs.status === 'running' ? h('span', { class: 'row' }, h('span', { class: 'spin' }), 'Memulihkan…') : rs.status === 'completed' ? h('span', { class: 'up' }, `Dipulihkan ${ago(rs.completedAt)}`) : h('span', { class: 'down', title: rs.error }, `Restore gagal: ${rs.error || ''}`)) : null),
              h('td', { class: 'r' }, b.status === 'completed' && canAdmin ? h('div', { class: 'row', style: { justifyContent: 'flex-end' } },
                ...parts.map((p) => h('button', { class: 'btn sm', title: `Unduh ${p === 'files' ? 'file' : 'database'}`, onclick: () => download(b, p) }, icon('download', 14), p === 'files' ? 'File' : 'DB')),
                h('button', { class: 'btn sm', disabled: rs && rs.status === 'running', onclick: () => restoreModal(b) }, 'Restore'),
                h('button', { class: 'btn sm danger', 'aria-label': 'Hapus backup', onclick: () => remove(b) }, icon('trash', 14))) : (b.status === 'failed' && canAdmin ? h('button', { class: 'btn sm danger', 'aria-label': 'Hapus', onclick: () => remove(b) }, icon('trash', 14)) : null)));
          })))) : emptyState({ ic: 'backup', title: 'Belum ada backup', text: 'Buat backup manual pertama, atau aktifkan backup otomatis di pengaturan website.' })));
  }

  async function download(b, part) {
    try { const r = await post(`/sites/${site.id}/backups/${b.id}/download`, { part }); toast('Unduhan dimulai (tautan berlaku 10 menit)', 'ok'); const a = h('a', { href: r.url, rel: 'noopener', download: '' }); document.body.append(a); a.click(); a.remove(); } catch (ex) { toast(ex.message, 'bad'); }
  }
  async function remove(b) {
    if (!(await confirmDialog({ title: 'Hapus backup', message: `Backup ${fmtDate(b.createdAt)} akan dihapus permanen dari penyimpanan.`, confirmText: 'Hapus', danger: true }))) return;
    try { await del(`/sites/${site.id}/backups/${b.id}`); toast('Backup dihapus', 'ok'); load(); } catch (ex) { toast(ex.message, 'bad'); }
  }

  function restoreModal(b) {
    const parts = Object.keys(b.parts || {});
    const sel = Object.fromEntries(parts.map((p) => [p, true]));
    const typed = h('input', { type: 'text', placeholder: site.domain, autocomplete: 'off' });
    const ack = h('input', { type: 'checkbox' });
    const go = h('button', { class: 'btn danger' }, 'Restore sekarang');
    const m = modal({
      title: 'Restore backup',
      body: [
        h('div', { class: 'notice bad' }, h('strong', null, 'Data saat ini akan ditimpa. '), `Website ${site.domain} dikembalikan ke kondisi backup ${fmtDate(b.createdAt)}. File yang tidak ada di backup tidak dihapus. File sensitif seperti .env tidak pernah ditimpa. Agent menyimpan snapshot lokal dari data yang akan diganti sebelum restore.`),
        h('div', null, h('div', { style: { fontWeight: 500, marginBottom: '6px' } }, 'Yang dipulihkan'), h('div', { class: 'row wrap' }, ...parts.map((p) => check(p === 'files' ? `File website (${fmtBytes(b.parts[p].size)})` : `Database (${fmtBytes(b.parts[p].size)})`, true, (v) => { sel[p] = v; })))),
        field(`Ketik "${site.domain}" untuk konfirmasi`, typed),
        h('label', { class: 'check' }, ack, h('span', null, 'Saya mengerti bahwa data yang ada akan diganti dan tindakan ini tidak dapat dibatalkan otomatis.')),
      ],
      footer: [h('button', { class: 'btn', onclick: () => m.close() }, 'Batal'), go],
    });
    go.addEventListener('click', () => withBusy(go, async () => {
      const chosen = parts.filter((p) => sel[p]);
      if (!chosen.length) return toast('Pilih minimal satu bagian', 'bad');
      if (typed.value.trim() !== site.domain) return toast('Domain konfirmasi tidak cocok', 'bad');
      if (!ack.checked) return toast('Centang pernyataan persetujuan', 'bad');
      const sf = await askSecondFactor(store.me, 'Verifikasi untuk menjalankan restore.'); if (!sf) return;
      try { await post(`/sites/${site.id}/backups/${b.id}/restore`, { confirmDomain: typed.value.trim(), acknowledge: true, parts: chosen, ...sf }); m.close(); toast('Restore dimulai', 'ok'); load(); } catch (ex) { toast(ex.message, 'bad'); }
    }));
  }

  await load();
  return () => clearTimeout(timer);
}
