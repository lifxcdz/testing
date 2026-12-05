import { h, icon, badge, codeBlock, modal, copyText, fmtDate, ago } from '../ui.js';

export function stateBadge(s) {
  const st = s.state || (s.monitor && s.monitor.state);
  if (st === 'up') return badge('Online', 'ok');
  if (st === 'down') return badge('Offline', 'bad');
  return badge('Belum diperiksa', '', false);
}
export function connBadge(c) {
  if (c.state === 'connected') return badge('Terhubung', 'ok');
  return badge('Menunggu koneksi', 'warn');
}
export const figure = (value, label, delta) => h('div', { class: 'fig' }, h('div', { class: 'v' }, value), h('div', { class: 'l' }, label), delta || null);
export function deltaEl(d) {
  if (d == null) return h('div', { class: 'd faint' }, 'Belum ada pembanding');
  return h('div', { class: `d ${d >= 0 ? 'up' : 'down'}` }, `${d >= 0 ? '▲' : '▼'} ${Math.abs(d)}% dari periode sebelumnya`);
}

// Panduan pemasangan: SDK (statistik & error) + Agent (backup, file).
export function installGuide(install, { secretKey, site } = {}) {
  const appUrl = install.agentDownload.replace('/agent/webcontrol-agent.js', '');
  const envBlock = `WEBCONTROL_SITE_ID=${install.siteId}\nWEBCONTROL_SECRET=${secretKey || '(Secret Key Anda)'}\nWEBCONTROL_ROOT=/var/www/situs-anda\nWEBCONTROL_APP_URL=${appUrl}\n# Opsional:\n# WEBCONTROL_ALLOWED=public,uploads\n# WEBCONTROL_DB_TYPE=mysql  (mysql|mariadb|postgres|sqlite|mongodb)\n# WEBCONTROL_DB_HOST=127.0.0.1\n# WEBCONTROL_DB_USER=...\n# WEBCONTROL_DB_PASSWORD=...\n# WEBCONTROL_DB_NAME=...`;
  return h('div', { class: 'stack', style: { gap: '18px' } },
    h('div', { class: 'stack', style: { gap: '8px' } },
      h('h3', null, '1. Pasang SDK (statistik, error, performa)'),
      h('p', { class: 'muted' }, 'Tempel snippet ini sebelum penutup </head> di semua halaman website Anda. Site ID bersifat publik; server memvalidasi asal domain.'),
      codeBlock(install.sdkSnippet, { lang: 'html' }),
      h('p', { class: 'muted small' }, `Data mulai masuk setelah halaman dibuka sekali. Website harus berjalan di domain ${site ? site.domain : 'yang terdaftar'} (atau aktifkan "izinkan localhost" di pengaturan untuk uji coba).`)),
    h('div', { class: 'stack', style: { gap: '8px' } },
      h('h3', null, '2. Pasang Agent (backup, restore, file manager)'),
      h('p', { class: 'muted' }, 'Opsional tetapi diperlukan untuk backup & File Manager. Agent adalah satu file Node.js (≥ 18) tanpa dependensi yang berjalan di server Anda.'),
      codeBlock(`curl -fsSL ${install.agentDownload} -o webcontrol-agent.js`, { lang: 'sh' }),
      h('p', { class: 'muted small' }, 'Atur environment (Secret Key hanya ada di server Anda, jangan taruh di kode frontend atau repo):'),
      codeBlock(envBlock, { lang: 'env' }),
      codeBlock('node webcontrol-agent.js   # mendengarkan 127.0.0.1:4777', { lang: 'sh' }),
      h('p', { class: 'muted small' }, `Arahkan reverse proxy ${install.agentUrlDefault} ke agent (contoh Nginx: location /__webcontrol { proxy_pass http://127.0.0.1:4777; }). Lalu tekan "Uji koneksi". Panduan lengkap ada di docs/AGENT.md.`)));
}

// Meminta kode 2FA untuk aksi sensitif. Mengembalikan {} bila 2FA tidak aktif, {code}|{recoveryCode}, atau null bila dibatalkan.
export function askSecondFactor(me, reason = 'Aksi ini memerlukan verifikasi.') {
  if (!me || !me.twoFactorEnabled) return Promise.resolve({});
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    const input = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 24, placeholder: '123456' });
    const go = () => { const v = input.value.trim(); if (!v) return input.focus(); finish(/^\d{6}$/.test(v) ? { code: v } : { recoveryCode: v }); m.close(); };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    const m = modal({
      title: 'Verifikasi dua langkah', onClose: () => finish(null),
      body: [h('p', { class: 'muted' }, reason), h('label', { class: 'field' }, h('span', null, 'Kode autentikator (6 digit) atau kode pemulihan'), input)],
      footer: [h('button', { class: 'btn', onclick: () => { finish(null); m.close(); } }, 'Batal'), h('button', { class: 'btn primary', onclick: go }, 'Lanjutkan')],
    });
  });
}

export function showSecretModal(res) {
  return modal({
    title: 'Website ditambahkan', wide: true,
    body: [
      h('div', { class: 'notice warn' }, h('strong', null, 'Simpan Secret Key sekarang. '), 'Key ini hanya ditampilkan sekali dan tidak dapat dilihat lagi. Jika hilang, buat ulang lewat Pengaturan website → Keamanan.'),
      h('dl', { class: 'kv' },
        h('dt', null, 'Site ID'), h('dd', { class: 'row' }, h('code', null, res.site.id), h('button', { class: 'btn sm', onclick: () => copyText(res.site.id) }, icon('copy', 14), 'Salin')),
        h('dt', null, 'Secret Key'), h('dd', { class: 'row wrap' }, h('code', { style: { wordBreak: 'break-all' } }, res.secretKey), h('button', { class: 'btn sm', onclick: () => copyText(res.secretKey, 'Secret Key disalin') }, icon('copy', 14), 'Salin'))),
      installGuide(res.install, { secretKey: res.secretKey, site: res.site }),
    ],
    footer: [h('button', { class: 'btn primary', onclick: (e) => e.target.closest('.modal-bg').remove() }, 'Sudah saya simpan')],
  });
}
