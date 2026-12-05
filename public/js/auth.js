// Autentikasi Firebase lewat REST API (tanpa SDK/CDN). Rahasia server tidak pernah ada di sini.
// Mode dev (WEBCONTROL_FAKE=1 di server) memakai token uji tanpa Firebase.
const LS = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* abaikan */ } },
  del(k) { try { localStorage.removeItem(k); } catch (e) { /* abaikan */ } },
};

export class AuthError extends Error { constructor(code, message) { super(message); this.code = code; } }

const FB_MSG = {
  EMAIL_EXISTS: 'Email ini sudah terdaftar. Silakan masuk.',
  EMAIL_NOT_FOUND: 'Email atau kata sandi salah.',
  INVALID_PASSWORD: 'Email atau kata sandi salah.',
  INVALID_LOGIN_CREDENTIALS: 'Email atau kata sandi salah.',
  USER_DISABLED: 'Akun ini dinonaktifkan.',
  WEAK_PASSWORD: 'Kata sandi terlalu lemah (minimal 6 karakter; disarankan 10+).',
  TOO_MANY_ATTEMPTS_TRY_LATER: 'Terlalu banyak percobaan. Coba lagi beberapa menit lagi.',
  INVALID_EMAIL: 'Format email tidak valid.',
  CREDENTIAL_TOO_OLD_LOGIN_AGAIN: 'Masuk ulang terlebih dahulu untuk mengubah kata sandi.',
  TOKEN_EXPIRED: 'Sesi berakhir. Silakan masuk lagi.',
  OPERATION_NOT_ALLOWED: 'Login email/kata sandi belum diaktifkan di Firebase Console (Authentication → Sign-in method).',
};

export const state = { config: null, idToken: null, refreshToken: null, expiresAt: 0, uid: null, email: null, emailVerified: false, sessionId: null };

export async function loadConfig() {
  const r = await fetch('/api/config');
  if (!r.ok) throw new Error('Tidak dapat memuat konfigurasi server');
  state.config = await r.json();
  return state.config;
}

async function fbPost(url, body) {
  let r;
  try { r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); }
  catch (e) { throw new AuthError('network', 'Tidak dapat menghubungi layanan login. Periksa koneksi internet Anda.'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const raw = (j.error && j.error.message) || 'UNKNOWN';
    const key = Object.keys(FB_MSG).find((k) => raw.startsWith(k));
    throw new AuthError(key || raw, key ? FB_MSG[key] : `Gagal: ${raw}`);
  }
  return j;
}
const idt = (path) => `https://identitytoolkit.googleapis.com/v1/accounts:${path}?key=${encodeURIComponent(state.config.firebase.apiKey)}`;

function parseJwt(t) { try { return JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))); } catch (e) { return {}; } }

function setTokens(j) {
  state.idToken = j.idToken || j.id_token;
  state.refreshToken = j.refreshToken || j.refresh_token;
  const c = parseJwt(state.idToken);
  state.uid = c.user_id || c.sub || j.localId || j.user_id;
  state.email = c.email || state.email;
  state.emailVerified = !!c.email_verified;
  state.expiresAt = (c.exp ? c.exp * 1000 : Date.now() + Number(j.expiresIn || j.expires_in || 3600) * 1000) - 60000;
  LS.set('wc_refresh', state.refreshToken);
}

const devToken = (email) => { const uid = email.split('@')[0].toLowerCase().replace(/[^a-z0-9]/g, '') || 'dev'; return `test|${uid}|${email}|1`; };

export async function signIn(email, password) {
  if (state.config.devAuth) { state.idToken = devToken(email); state.email = email; state.uid = email; state.emailVerified = true; state.expiresAt = Infinity; LS.set('wc_dev_email', email); return; }
  setTokens(await fbPost(idt('signInWithPassword'), { email, password, returnSecureToken: true }));
}
export async function signUp(email, password) {
  if (state.config.devAuth) return signIn(email, password);
  setTokens(await fbPost(idt('signUp'), { email, password, returnSecureToken: true }));
  await sendVerification();
}
export async function sendVerification() {
  if (state.config.devAuth) return;
  await fbPost(idt('sendOobCode'), { requestType: 'VERIFY_EMAIL', idToken: state.idToken });
}
export async function resetPassword(email) {
  if (state.config.devAuth) return;
  await fbPost(idt('sendOobCode'), { requestType: 'PASSWORD_RESET', email });
}
export async function changePassword(newPassword) {
  if (state.config.devAuth) throw new AuthError('dev', 'Tidak tersedia pada mode dev.');
  setTokens(await fbPost(idt('update'), { idToken: await getIdToken(), password: newPassword, returnSecureToken: true }));
}

export async function refresh(force = false) {
  if (state.config.devAuth) return;
  const rt = state.refreshToken || LS.get('wc_refresh');
  if (!rt) throw new AuthError('no_token', 'Belum masuk');
  if (!force && state.idToken && Date.now() < state.expiresAt) return;
  const j = await fbPost(`https://securetoken.googleapis.com/v1/token?key=${encodeURIComponent(state.config.firebase.apiKey)}`, { grant_type: 'refresh_token', refresh_token: rt });
  setTokens(j);
}

export async function getIdToken() {
  if (state.config.devAuth) return state.idToken;
  if (!state.idToken || Date.now() >= state.expiresAt) await refresh(true);
  return state.idToken;
}

// Coba memulihkan login dari penyimpanan. Mengembalikan true bila ada kredensial.
export async function restore() {
  if (state.config.devAuth) {
    const e = LS.get('wc_dev_email');
    if (!e) return false;
    await signIn(e, '');
    state.sessionId = LS.get('wc_sid');
    return true;
  }
  if (!LS.get('wc_refresh')) return false;
  try { await refresh(true); } catch (e) { LS.del('wc_refresh'); return false; }
  state.sessionId = LS.get('wc_sid');
  return true;
}

export function setSession(id) { state.sessionId = id; if (id) LS.set('wc_sid', id); else LS.del('wc_sid'); }

export function clearAuth() {
  state.idToken = null; state.refreshToken = null; state.uid = null; state.sessionId = null; state.expiresAt = 0;
  LS.del('wc_refresh'); LS.del('wc_sid'); LS.del('wc_dev_email');
}
