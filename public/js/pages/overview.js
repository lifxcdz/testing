import { h, mount, icon, badge, emptyState, errorState, loading, fmtNum, fmtCompact, fmtDate, fmtBytes, ago, fmtMs, sevBadge } from '../ui.js';
import { get } from '../api.js';
import { chart, legend } from '../charts.js';
import { figure, stateBadge } from './_common.js';

const ACTION_LABEL = {
  'auth.login': 'Login', 'auth.logout': 'Logout', 'site.create': 'Website ditambahkan', 'site.update': 'Pengaturan website diubah', 'site.delete': 'Website dihapus',
  'site.rotate_secret': 'Secret Key dibuat ulang', 'backup.start': 'Backup dimulai', 'backup.complete': 'Backup selesai', 'backup.failed': 'Backup gagal', 'backup.download': 'Backup diunduh',
  'backup.restore_start': 'Restore dimulai', 'backup.restore_complete': 'Restore selesai', 'backup.restore_failed': 'Restore gagal', 'backup.delete': 'Backup dihapus',
  'file.write': 'File disimpan', 'file.delete': 'File dihapus', 'file.read': 'File dibuka', 'file.mkdir': 'Folder dibuat', 'file.restore_version': 'Versi file dipulihkan',
  'monitor.down': 'Website down', 'monitor.up': 'Website kembali online', 'monitor.check_now': 'Pemeriksaan manual', 'monitor.crawl': 'Pemindaian tautan',
  'error.status': 'Status error diubah', 'error.bulk_status': 'Status error diubah (massal)', 'ai.chat': 'Percakapan AI', 'apikey.create': 'API key dibuat', 'apikey.revoke': 'API key dicabut',
  'auth.2fa_enabled': '2FA diaktifkan', 'auth.2fa_disabled': '2FA dimatikan', 'auth.2fa_verified': '2FA diverifikasi', 'session.revoke': 'Sesi dicabut', 'site.member_add': 'Anggota ditambahkan', 'site.member_remove': 'Anggota dihapus', 'site.test_connection': 'Uji koneksi',
};
export const actionLabel = (a) => ACTION_LABEL[a] || a;

export default async function render(page) {
  let timer;
  const body = h('div');
  mount(page, h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Overview'), h('p', null, 'Kondisi semua website Anda dalam 14 hari terakhir.'))), body);

  async function load(silent) {
    if (!silent) mount(body, loading());
    try {
      const d = await get('/overview');
      if (!page.isConnected) return;
      mount(body, view(d));
    } catch (e) { if (!silent) mount(body, errorState(e, () => load())); }
  }
  await load();
  timer = setInterval(() => { if (!document.hidden) load(true); }, 30000);
  return () => clearInterval(timer);
}

function view(d) {
  const t = d.totals;
  if (!t.sites) {
    return h('div', { class: 'panel' }, emptyState({ ic: 'globe', title: 'Mulai dengan menambahkan website', text: 'Setelah website terhubung lewat connector, statistik pengunjung, error, performa, dan backup akan muncul di sini.', action: h('a', { class: 'btn primary', href: '#/sites' }, icon('plus', 15), 'Tambah website') }));
  }
  const hasTraffic = d.series.some((x) => x.pv || x.errs);
  const hasPerf = d.performance.some((x) => x.responseMs != null);
  const lb = d.lastBackup;
  return h('div', { class: 'stack', style: { gap: '22px' } },
    h('div', { class: 'figures' },
      figure(fmtNum(t.sites), 'Website terhubung'),
      figure(h('span', null, h('span', { class: 'up' }, fmtNum(t.online)), h('span', { class: 'faint' }, ' / '), h('span', { class: t.offline ? 'down' : '' }, fmtNum(t.offline))), `Online / offline${t.unknown ? ` (${t.unknown} belum diperiksa)` : ''}`),
      figure(fmtCompact(t.visitors), 'Pengunjung unik'),
      figure(fmtNum(t.active), 'Pengunjung aktif sekarang'),
      figure(fmtCompact(t.errors), 'Error terdeteksi'),
      figure(lb ? (lb.status === 'completed' ? 'Berhasil' : lb.status === 'failed' ? 'Gagal' : 'Berjalan') : 'Belum ada', lb ? `Backup terakhir · ${ago(lb.createdAt)}` : 'Backup terakhir')),
    h('div', { class: 'panel' },
      h('div', { class: 'ph' }, h('div', null, h('h2', null, 'Trafik pengunjung'), h('div', { class: 'muted small' }, `${fmtNum(t.pageViews)} page view dari ${fmtNum(t.visitors)} pengunjung unik`)), legend([{ name: 'Page views' }, { name: 'Pengunjung unik', color: '#34c58e' }])),
      h('div', { class: 'pb' }, hasTraffic ? chart({ labels: d.series.map((s) => s.t), series: [{ name: 'Page views', values: d.series.map((s) => s.pv) }, { name: 'Pengunjung unik', values: d.series.map((s) => s.vis), color: '#34c58e', area: false }], height: 240, fmt: (v) => fmtCompact(v), labelFmt: (l) => l.slice(5).replace('-', '/'), tipLabel: (l) => fmtDate(Date.parse(l), false) })
        : emptyState({ title: 'Belum ada data trafik', text: 'Pasang SDK di website Anda. Data muncul begitu ada pengunjung pertama.', action: h('a', { class: 'btn', href: '#/connectors' }, 'Lihat panduan pemasangan') }))),
    h('div', { class: 'cols main-side' },
      h('div', { class: 'stack', style: { gap: '18px' } },
        h('div', { class: 'panel' }, h('div', { class: 'ph' }, h('h2', null, 'Performa website'), legend([{ name: 'Waktu respons rata-rata' }])),
          h('div', { class: 'pb' }, hasPerf ? chart({ labels: d.performance.map((s) => s.t), series: [{ name: 'Respons', values: d.performance.map((s) => s.responseMs) }], height: 190, fmt: (v) => fmtMs(v), labelFmt: (l) => l.slice(5).replace('-', '/'), tipLabel: (l) => fmtDate(Date.parse(l), false), tipFmt: (v) => fmtMs(v) })
            : emptyState({ title: 'Belum ada pengukuran', text: 'Pemeriksaan uptime berjalan terjadwal. Anda juga bisa menjalankannya manual dari halaman Performance.', action: h('a', { class: 'btn', href: '#/performance' }, 'Buka Performance') }))),
        h('div', { class: 'panel' }, h('div', { class: 'ph' }, h('h2', null, 'Website')),
          h('div', { class: 'pb flush tbl-wrap' }, h('table', null,
            h('thead', null, h('tr', null, ['Website', 'Status', 'Aktif', 'Page views', 'Error terbuka', 'Backup'].map((x, i) => h('th', { class: i > 1 && i < 5 ? 'r' : '' }, x)))),
            h('tbody', null, d.sites.map((s) => h('tr', { class: 'click', onclick: () => { localStorage.setItem('wc_site', s.id); location.hash = '/analytics'; } },
              h('td', null, h('div', null, s.name), h('div', { class: 'muted small' }, s.domain)),
              h('td', null, stateBadge(s), s.lastCheck ? h('div', { class: 'faint small' }, `${ago(s.lastCheck)}${s.lastMs ? ` · ${fmtMs(s.lastMs)}` : ''}`) : null),
              h('td', { class: 'r num' }, fmtNum(s.active)), h('td', { class: 'r num' }, fmtNum(s.pv)), h('td', { class: 'r num' }, s.openErrors ? badge(fmtNum(s.openErrors), 'warn', true) : '0'),
              h('td', null, s.lastBackup ? h('span', null, badge(s.lastBackup.status === 'completed' ? 'OK' : s.lastBackup.status === 'failed' ? 'Gagal' : 'Berjalan', s.lastBackup.status === 'completed' ? 'ok' : s.lastBackup.status === 'failed' ? 'bad' : 'info', true), h('span', { class: 'faint small' }, ` ${ago(s.lastBackup.createdAt)}`)) : h('span', { class: 'faint' }, 'Belum ada'))))))))),
      h('div', { class: 'stack', style: { gap: '18px' } },
        h('div', { class: 'panel' }, h('div', { class: 'ph' }, h('h2', null, 'Peringatan'), d.alerts.length ? badge(String(d.alerts.length), 'warn', true) : null),
          d.alerts.length ? h('div', { class: 'list' }, d.alerts.slice(0, 8).map((a) => h('a', { href: a.fp ? '#/errors' : '#/performance', style: { display: 'block', color: 'inherit', textDecoration: 'none' }, onclick: () => localStorage.setItem('wc_site', a.siteId) },
            h('div', { class: 'row between' }, sevBadge(a.severity), h('span', { class: 'faint small' }, ago(a.ts))),
            h('div', { class: 'trunc', style: { marginTop: '4px' }, title: a.title }, a.title), h('div', { class: 'muted small trunc' }, `${a.site} · ${a.detail}`))))
            : emptyState({ ic: 'check', title: 'Tidak ada masalah', text: 'Semua website berjalan normal.' })),
        h('div', { class: 'panel' }, h('div', { class: 'ph' }, h('h2', null, 'Aktivitas terbaru'), h('a', { href: '#/activity', class: 'small' }, 'Lihat semua')),
          d.activity.length ? h('div', { class: 'list' }, d.activity.slice(0, 8).map((a) => h('div', null, h('div', null, actionLabel(a.action)), h('div', { class: 'muted small' }, `${ago(a.ts)}${a.email ? ` · ${a.email}` : ''}`)))) : emptyState({ title: 'Belum ada aktivitas' })))));
}
