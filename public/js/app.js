import { h, mount, icon, toast, emptyState, errorState, loading, field, withBusy } from './ui.js';
import * as auth from './auth.js';
import { get, post, setAuthLostHandler } from './api.js';

const root = document.getElementById('root');

export const store = { me: null, sites: [], siteLimit: 10, siteId: null, aiOn: false };
const SITE_KEY = 'wc_site';
const lsGet = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* abaikan */ } };

export const NAV = [
  ['overview', 'Overview', 'overview', false],
  ['sites', 'My Websites', 'globe', false],
  ['analytics', 'Analytics', 'chart', true],
  ['errors', 'Error Monitoring', 'bug', true],
  ['backups', 'Backup & Restore', 'backup', true],
  ['performance', 'Performance', 'speed', true],
  ['ai', 'AI Assistant', 'spark', true],
  ['files', 'File Manager', 'folder', true],
  ['connectors', 'API & Connectors', 'plug', false],
  ['activity', 'Activity Logs', 'log', false],
  ['settings', 'Settings', 'settings', false],
];

export const currentSite = () => store.sites.find((s) => s.id === store.siteId) || null;
export function setSite(id) { store.siteId = id; lsSet(SITE_KEY, id); }

export async function loadSites() {
  const r = await get('/sites');
  store.sites = r.sites; store.siteLimit = r.limit;
  if (!store.sites.find((s) => s.id === store.siteId)) setSite((store.sites.find((s) => s.id === lsGet(SITE_KEY)) || store.sites[0] || {}).id || null);
  return store.sites;
}

// ---------- router ----------
let cleanup = null;
let renderToken = 0;
export function navigate(path) { if (location.hash === `#${path}`) route(); else location.hash = path; }

function parseHash() {
  const raw = location.hash.replace(/^#/, '') || '/overview';
  const [p, q] = raw.split('?');
  const parts = p.split('/').filter(Boolean);
  return { page: parts[0] || 'overview', params: parts.slice(1), query: Object.fromEntries(new URLSearchParams(q || '')) };
}

let shell = null;
async function route() {
  if (!store.me) return;
  const { page, params, query } = parseHash();
  if (!shell) shell = buildShell();
  const entry = NAV.find((n) => n[0] === page);
  if (!entry) { navigate('/overview'); return; }
  document.body.classList.remove('nav-open');
  document.title = `${entry[1]} · WebControl`;
  shell.nav.querySelectorAll('a').forEach((a) => (a.getAttribute('href') === `#/${page}` ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
  shell.renderTop(entry);
  if (cleanup) { try { cleanup(); } catch (e) { /* abaikan */ } cleanup = null; }
  const token = ++renderToken;
  const page$ = h('div', { class: 'page' });
  mount(shell.content, page$);
  mount(page$, loading());
  try {
    const mod = await import(`./pages/${page}.js`);
    if (token !== renderToken) return;
    mount(page$);
    const out = await mod.default(page$, { store, params, query, navigate, reload: route, token: () => token === renderToken });
    if (token !== renderToken) { if (typeof out === 'function') out(); return; }
    if (typeof out === 'function') cleanup = out;
  } catch (e) {
    if (token !== renderToken) return;
    console.error(e);
    mount(page$, errorState(e, route));
  }
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);

// Halaman per-website memanggil ini; mengembalikan website atau menampilkan state kosong.
export function needSite(page$) {
  const s = currentSite();
  if (s) return s;
  mount(page$, h('div', { class: 'panel' }, emptyState({
    ic: 'globe', title: 'Belum ada website', text: 'Tambahkan website pertama Anda, lalu pasang connector untuk mulai menerima data.',
    action: h('a', { class: 'btn primary', href: '#/sites' }, 'Tambah website'),
  })));
  return null;
}

// ---------- shell ----------
function buildShell() {
  const nav = h('nav', { class: 'nav', 'aria-label': 'Navigasi utama' }, NAV.map(([id, label, ic]) => h('a', { href: `#/${id}` }, icon(ic), label)));
  const content = h('main', { class: 'main-body', id: 'main' });
  const picker = h('select', { class: 'sel-site', 'aria-label': 'Pilih website', onchange: (e) => { setSite(e.target.value); route(); } });
  const title = h('strong', { style: { fontFamily: 'var(--display)', fontSize: '16px' } });
  const top = h('header', { class: 'top' },
    h('button', { class: 'btn ghost sm menu-btn', 'aria-label': 'Buka menu', onclick: () => document.body.classList.toggle('nav-open') }, icon('menu')),
    title, h('div', { class: 'right row' }, picker));
  const side = h('aside', { class: 'side' },
    h('div', { class: 'brand' }, icon('logo', 22), 'WebControl'),
    nav,
    h('div', { class: 'side-foot' },
      h('div', { class: 'small muted trunc', title: store.me.email }, store.me.name || store.me.email || ''),
      h('button', { class: 'btn sm', onclick: logout }, icon('logout', 15), 'Keluar')));
  mount(root, h('div', { id: 'app' }, side, h('div', { class: 'scrim', onclick: () => document.body.classList.remove('nav-open') }), h('div', { class: 'main' }, top, content)));
  return {
    nav, content,
    renderTop(entry) {
      title.textContent = entry[1];
      picker.classList.toggle('hidden', !entry[3] || !store.sites.length);
      mount(picker, store.sites.map((s) => h('option', { value: s.id, selected: s.id === store.siteId }, `${s.name} (${s.domain})`)));
    },
  };
}

async function logout() {
  try { await post('/session/logout'); } catch (e) { /* abaikan */ }
  auth.clearAuth(); store.me = null; shell = null; showAuth('login');
}

// ---------- autentikasi ----------
const pulse = () => h('div', { class: 'pulse-strip', 'aria-hidden': 'true' }, [18, 30, 22, 36, 26, 14, 32, 24, 38, 20, 34, 28, 16, 36, 30, 22, 26, 34, 18, 32].map((v, i) => h('i', { class: i === 13 ? 'x' : '', style: { height: `${v}px` } })));

function authFrame(...kids) {
  mount(root, h('div', { class: 'auth' },
    h('div', { class: 'auth-art' },
      h('div', { class: 'brand', style: { padding: 0, fontSize: '20px' } }, icon('logo', 26), 'WebControl'),
      h('div', { class: 'stack', style: { gap: '18px' } }, h('h1', null, 'Semua website Anda, satu layar.'), h('p', { class: 'muted', style: { maxWidth: '44ch' } }, 'Lihat siapa yang berkunjung, apa yang rusak, seberapa cepat halaman terbuka, dan simpan backup yang bisa dipulihkan.')),
      pulse()),
    h('div', { class: 'auth-form' }, h('div', { class: 'auth-card' }, ...kids))));
}

function showSetupNotice() {
  authFrame(h('h2', null, 'Firebase belum dikonfigurasi'), h('p', { class: 'muted' }, 'Isi variabel environment berikut di server (lihat .env.example), lalu muat ulang halaman:'),
    h('div', { class: 'codeblock' }, h('pre', null, 'FIREBASE_WEB_API_KEY\nFIREBASE_WEB_AUTH_DOMAIN\nFIREBASE_WEB_PROJECT_ID\nFIREBASE_WEB_APP_ID\nFIREBASE_SERVICE_ACCOUNT_BASE64\nENCRYPTION_KEY')),
    h('p', { class: 'muted small' }, 'Untuk mencoba tanpa Firebase di komputer Anda: jalankan dengan WEBCONTROL_FAKE=1 (hanya pengembangan).'));
}

export function showAuth(mode = 'login', note) {
  const dev = auth.state.config && auth.state.config.devAuth;
  const email = h('input', { type: 'email', autocomplete: 'email', required: true, placeholder: 'nama@domain.com' });
  const pw = h('input', { type: 'password', autocomplete: mode === 'register' ? 'new-password' : 'current-password', required: !dev, minlength: 6 });
  const msg = h('div', { class: 'notice bad hidden', role: 'alert' });
  const err = (m) => { msg.textContent = m; msg.classList.remove('hidden'); };
  const titles = { login: 'Masuk ke WebControl', register: 'Buat akun', reset: 'Atur ulang kata sandi' };
  const submit = h('button', { class: 'btn primary', type: 'submit' }, { login: 'Masuk', register: 'Buat akun', reset: 'Kirim tautan' }[mode]);
  const form = h('form', { class: 'stack', novalidate: false, onsubmit: async (e) => {
    e.preventDefault(); msg.classList.add('hidden');
    await withBusy(submit, async () => {
      try {
        if (mode === 'reset') { await auth.resetPassword(email.value.trim()); toast('Jika email terdaftar, tautan pengaturan ulang sudah dikirim.', 'ok'); return showAuth('login'); }
        if (mode === 'register') await auth.signUp(email.value.trim(), pw.value); else await auth.signIn(email.value.trim(), pw.value);
        await enter();
      } catch (ex) { err(ex.message); }
    });
  } },
    note ? h('div', { class: 'notice' }, note) : null,
    field('Email', email),
    mode === 'reset' ? null : field('Kata sandi', pw, mode === 'register' ? 'Minimal 10 karakter disarankan. Kami akan mengirim email verifikasi.' : null),
    msg, submit);
  authFrame(h('h2', null, titles[mode]),
    dev ? h('div', { class: 'notice warn small' }, 'Mode pengembangan: login tanpa kata sandi, data hanya di memori.') : null,
    form,
    h('div', { class: 'row wrap small' },
      mode !== 'login' ? h('a', { href: '#', onclick: (e) => { e.preventDefault(); showAuth('login'); } }, 'Sudah punya akun? Masuk') : h('a', { href: '#', onclick: (e) => { e.preventDefault(); showAuth('register'); } }, 'Belum punya akun? Daftar'),
      mode === 'login' ? h('a', { class: 'right', href: '#', onclick: (e) => { e.preventDefault(); showAuth('reset'); } }, 'Lupa kata sandi?') : null));
  email.focus();
}

function showVerifyEmail() {
  const msg = h('div', { class: 'notice hidden', role: 'status' });
  authFrame(h('h2', null, 'Verifikasi email Anda'),
    h('p', { class: 'muted' }, `Kami mengirim tautan verifikasi ke ${auth.state.email || 'email Anda'}. Buka tautan itu, lalu kembali ke sini.`),
    msg,
    h('button', { class: 'btn primary', onclick: async (e) => withBusy(e.currentTarget, async () => { try { await auth.refresh(true); await enter(); } catch (ex) { msg.textContent = ex.message; msg.classList.remove('hidden'); } }) }, 'Saya sudah verifikasi'),
    h('button', { class: 'btn', onclick: async (e) => withBusy(e.currentTarget, async () => { try { await auth.sendVerification(); toast('Email verifikasi dikirim ulang.', 'ok'); } catch (ex) { toast(ex.message, 'bad'); } }) }, 'Kirim ulang email'),
    h('button', { class: 'btn ghost', onclick: logout }, 'Keluar'));
}

function show2fa() {
  let recovery = false;
  const code = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 24, required: true, placeholder: '123456' });
  const msg = h('div', { class: 'notice bad hidden', role: 'alert' });
  const lbl = h('span', null, 'Kode 6 digit dari aplikasi autentikator');
  const toggle = h('a', { href: '#', onclick: (e) => { e.preventDefault(); recovery = !recovery; lbl.textContent = recovery ? 'Kode pemulihan (format xxxxx-xxxxx)' : 'Kode 6 digit dari aplikasi autentikator'; toggle.textContent = recovery ? 'Pakai kode autentikator' : 'Pakai kode pemulihan'; code.value = ''; code.focus(); } }, 'Pakai kode pemulihan');
  const submit = h('button', { class: 'btn primary', type: 'submit' }, 'Verifikasi');
  authFrame(h('h2', null, 'Verifikasi dua langkah'), h('p', { class: 'muted' }, 'Akun ini dilindungi autentikasi dua langkah.'),
    h('form', { class: 'stack', onsubmit: async (e) => {
      e.preventDefault(); msg.classList.add('hidden');
      await withBusy(submit, async () => {
        try { await post('/session/verify-2fa', recovery ? { recoveryCode: code.value.trim() } : { code: code.value.trim() }); await enter(); }
        catch (ex) { msg.textContent = ex.message; msg.classList.remove('hidden'); }
      });
    } }, h('label', { class: 'field' }, lbl, code), msg, submit),
    h('div', { class: 'row small' }, toggle, h('a', { class: 'right', href: '#', onclick: (e) => { e.preventDefault(); logout(); } }, 'Keluar')));
  code.focus();
}

// Masuk ke aplikasi setelah kredensial ada: pastikan sesi server, lalu lewati gerbang email/2FA.
async function enter() {
  mount(root, h('div', { style: { display: 'grid', placeItems: 'center', height: '100vh' } }, h('span', { class: 'spin' })));
  let me = null;
  if (auth.state.sessionId) { try { me = (await get('/me')).user; } catch (e) { auth.setSession(null); } }
  if (!me) {
    const r = await post('/session');
    auth.setSession(r.sessionId);
    me = r.user;
    if (r.twoFactorRequired) { store.me = null; return show2fa(); }
  }
  try {
    me = (await get('/me')).user;
    store.me = me;
    await loadSites();
  } catch (e) {
    store.me = null;
    if (e.code === 'two_factor_required') return show2fa();
    if (e.code === 'email_not_verified') return showVerifyEmail();
    if (e.code === 'session_expired' || e.code === 'no_session') { auth.setSession(null); return enter(); }
    return authFrame(errorState(e, enter), h('button', { class: 'btn', onclick: logout }, 'Keluar'));
  }
  try { store.aiOn = (await get('/ai/status')).configured; } catch (e) { store.aiOn = false; }
  shell = null;
  if (!location.hash) location.hash = '/overview';
  route();
}

setAuthLostHandler((code) => {
  if (!store.me && code !== 'two_factor_required') return;
  store.me = null; shell = null;
  if (code === 'two_factor_required') return show2fa();
  showAuth('login', 'Sesi Anda berakhir. Silakan masuk kembali.');
});

(async function boot() {
  try {
    const cfg = await auth.loadConfig();
    if (!cfg.configured && !cfg.devAuth) return showSetupNotice();
    if (await auth.restore()) { try { return await enter(); } catch (e) { console.error(e); } }
    showAuth('login');
  } catch (e) {
    console.error(e);
    mount(root, h('div', { class: 'page' }, errorState(e, () => location.reload())));
  }
})();
