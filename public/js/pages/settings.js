import { h, mount, icon, badge, modal, toast, confirmDialog, emptyState, errorState, loading, field, copyText, codeBlock, fmtDate, ago, withBusy } from '../ui.js';
import { get, post, patch, del } from '../api.js';
import * as auth from '../auth.js';
import { store, navigate, showAuth } from '../app.js';
import { askSecondFactor } from './_common.js';

const TABS = [['profil', 'Profil'], ['keamanan', 'Keamanan'], ['sesi', 'Sesi login'], ['akun', 'Akun']];

export default async function render(page, ctx) {
  let tab = ctx.query.tab || 'profil';
  const content = h('div');
  const tabs = h('div', { class: 'tabs', role: 'tablist' });
  const draw = async () => {
    mount(tabs, TABS.map(([k, l]) => h('button', { role: 'tab', 'aria-selected': String(k === tab), onclick: () => { tab = k; draw(); } }, l)));
    mount(content, loading(1));
    try { mount(content, await ({ profil, keamanan, sesi, akun }[tab] || profil)()); } catch (e) { mount(content, errorState(e, draw)); }
  };
  mount(page, h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Settings'), h('p', null, 'Profil, keamanan akun, dan sesi login.'))), tabs, content);
  await draw();

  async function refreshMe() { store.me = (await get('/me')).user; }

  async function profil() {
    const me = store.me;
    const name = h('input', { type: 'text', value: me.name || '', maxlength: 80 });
    const save = h('button', { class: 'btn primary', onclick: () => withBusy(save, async () => { try { await patch('/me', { displayName: name.value }); await refreshMe(); toast('Profil disimpan', 'ok'); } catch (e) { toast(e.message, 'bad'); } }) }, 'Simpan');
    return h('div', { class: 'panel', style: { maxWidth: '560px' } }, h('div', { class: 'ph' }, h('h2', null, 'Profil')), h('div', { class: 'pb stack' },
      field('Email', h('input', { type: 'email', value: me.email || '', disabled: true }), me.emailVerified ? 'Terverifikasi' : 'Belum terverifikasi'), field('Nama tampilan', name), h('div', null, save)));
  }

  async function keamanan() {
    const me = store.me;
    const pw = h('input', { type: 'password', autocomplete: 'new-password', minlength: 8, placeholder: 'Minimal 8 karakter' });
    const pwBtn = h('button', { class: 'btn', onclick: () => withBusy(pwBtn, async () => { if (pw.value.length < 8) return toast('Kata sandi minimal 8 karakter', 'bad'); try { await auth.changePassword(pw.value); pw.value = ''; toast('Kata sandi diubah', 'ok'); } catch (e) { toast(e.message, 'bad'); } }) }, 'Ubah kata sandi');
    return h('div', { class: 'stack', style: { maxWidth: '640px', gap: '18px' } },
      h('div', { class: 'panel' }, h('div', { class: 'ph' }, h('h2', null, 'Autentikasi dua langkah (2FA)'), me.twoFactorEnabled ? badge('Aktif', 'ok') : badge('Mati', '')),
        h('div', { class: 'pb stack' }, h('p', { class: 'muted' }, 'Tambahkan kode 6 digit dari aplikasi autentikator (Google Authenticator, Authy, 1Password, dll.) saat login dan aksi sensitif seperti restore dan hapus website.'),
          me.twoFactorEnabled ? h('div', { class: 'row wrap' }, h('span', { class: 'muted' }, `${me.recoveryCodesLeft} kode pemulihan tersisa`), h('button', { class: 'btn', onclick: regen }, 'Buat ulang kode pemulihan'), h('button', { class: 'btn danger', onclick: disable2fa }, 'Matikan 2FA'))
            : h('div', null, h('button', { class: 'btn primary', onclick: setup2fa }, icon('lock', 15), 'Aktifkan 2FA')))),
      h('div', { class: 'panel' }, h('div', { class: 'ph' }, h('h2', null, 'Kata sandi')), h('div', { class: 'pb stack' }, field('Kata sandi baru', pw, 'Jika diminta, masuk ulang lalu coba lagi.'), h('div', null, pwBtn))));
  }

  async function setup2fa() {
    try {
      const r = await post('/2fa/setup');
      const grouped = r.secret.match(/.{1,4}/g).join(' ');
      const code = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6, placeholder: '123456' });
      const ok = h('button', { class: 'btn primary' }, 'Aktifkan');
      const m = modal({ title: 'Aktifkan autentikasi dua langkah', body: [
        h('p', { class: 'muted' }, 'Di aplikasi autentikator, pilih "Tambah akun" lalu "Masukkan kunci setup", dan ketik kunci berikut (jenis: berbasis waktu).'),
        h('div', { class: 'row wrap' }, h('code', { style: { fontSize: '15px', letterSpacing: '.06em' } }, grouped), h('button', { class: 'btn sm', onclick: () => copyText(r.secret, 'Kunci disalin') }, icon('copy', 14), 'Salin')),
        h('p', { class: 'small muted' }, 'Di ponsel, ', h('a', { href: r.otpauthUrl }, 'ketuk di sini untuk membukanya langsung di aplikasi autentikator'), '.'),
        field('Kode 6 digit dari aplikasi', code)], footer: [ok] });
      ok.addEventListener('click', () => withBusy(ok, async () => { try { const e = await post('/2fa/enable', { code: code.value.trim() }); m.close(); await refreshMe(); showCodes(e.recoveryCodes); draw(); } catch (ex) { toast(ex.message, 'bad'); } }));
    } catch (e) { toast(e.message, 'bad'); }
  }
  function showCodes(codes) {
    const text = codes.join('\n');
    modal({ title: 'Kode pemulihan', body: [h('div', { class: 'notice warn' }, 'Simpan kode ini di tempat aman. Setiap kode hanya berlaku sekali dan tidak akan ditampilkan lagi. Gunakan jika Anda kehilangan akses ke autentikator.'), codeBlock(text)], footer: [h('button', { class: 'btn', onclick: () => { const a = h('a', { href: URL.createObjectURL(new Blob([text + '\n'], { type: 'text/plain' })), download: 'webcontrol-kode-pemulihan.txt' }); a.click(); } }, icon('download', 14), 'Unduh'), h('button', { class: 'btn primary', onclick: (e) => e.target.closest('.modal-bg').remove() }, 'Sudah saya simpan')] });
  }
  async function disable2fa() {
    if (!(await confirmDialog({ title: 'Matikan 2FA?', message: 'Akun Anda hanya dilindungi kata sandi.', confirmText: 'Matikan', danger: true }))) return;
    const sf = await askSecondFactor(store.me, 'Masukkan kode untuk mematikan 2FA.'); if (!sf) return;
    try { await post('/2fa/disable', sf); await refreshMe(); toast('2FA dimatikan', 'ok'); draw(); } catch (e) { toast(e.message, 'bad'); }
  }
  async function regen() {
    const sf = await askSecondFactor(store.me, 'Masukkan kode untuk membuat kode pemulihan baru. Kode lama tidak berlaku lagi.'); if (!sf) return;
    try { const r = await post('/2fa/recovery-codes', sf); await refreshMe(); showCodes(r.recoveryCodes); draw(); } catch (e) { toast(e.message, 'bad'); }
  }

  async function sesi() {
    const r = await get('/sessions');
    const revoke = async (id) => { try { await del(`/sessions/${id}`); toast('Sesi dicabut', 'ok'); draw(); } catch (e) { toast(e.message, 'bad'); } };
    return h('div', { class: 'panel' }, h('div', { class: 'ph' }, h('h2', null, 'Sesi login aktif'), r.sessions.length > 1 ? h('button', { class: 'btn sm danger', onclick: async () => { try { const x = await post('/sessions/revoke-others'); toast(`${x.revoked} sesi dicabut`, 'ok'); draw(); } catch (e) { toast(e.message, 'bad'); } } }, 'Keluarkan sesi lain') : null),
      h('div', { class: 'pb flush tbl-wrap' }, h('table', null, h('thead', null, h('tr', null, ['Perangkat', 'Alamat IP', 'Dibuat', 'Terakhir aktif', ''].map((x) => h('th', null, x)))),
        h('tbody', null, r.sessions.map((s) => h('tr', null, h('td', { style: { maxWidth: '300px' } }, h('div', { class: 'trunc', title: s.ua }, s.ua || 'Tidak diketahui'), s.current ? badge('Sesi ini', 'info', true) : null), h('td', { class: 'num muted' }, s.ip || '–'), h('td', { class: 'muted' }, fmtDate(s.createdAt)), h('td', { class: 'muted' }, ago(s.lastSeenAt)),
          h('td', { class: 'r' }, s.current ? null : h('button', { class: 'btn sm danger', onclick: () => revoke(s.id) }, 'Cabut'))))))));
  }

  async function akun() {
    const confirmInput = h('input', { type: 'text', placeholder: 'HAPUS AKUN', autocomplete: 'off' });
    const btn = h('button', { class: 'btn danger', onclick: () => withBusy(btn, async () => {
      if (confirmInput.value !== 'HAPUS AKUN') return toast('Ketik HAPUS AKUN persis untuk konfirmasi', 'bad');
      const sf = await askSecondFactor(store.me, 'Verifikasi untuk menghapus akun.'); if (!sf) return;
      try { await post('/account/delete', { confirm: 'HAPUS AKUN', ...sf }); auth.clearAuth(); store.me = null; location.hash = ''; location.reload(); } catch (e) { toast(e.message, 'bad'); }
    }) }, icon('trash', 15), 'Hapus akun permanen');
    return h('div', { class: 'panel', style: { maxWidth: '560px', borderColor: '#4a2230' } }, h('div', { class: 'ph' }, h('h2', null, 'Hapus akun')), h('div', { class: 'pb stack' },
      h('p', { class: 'muted' }, 'Menghapus akun beserta semua website, statistik, backup, dan API key milik Anda. Tidak dapat dibatalkan. Website yang masih punya anggota lain harus dialihkan atau dihapus dulu.'), field('Ketik HAPUS AKUN untuk konfirmasi', confirmInput), h('div', null, btn)));
  }
}
