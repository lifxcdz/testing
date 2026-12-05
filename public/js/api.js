// Klien API: menambahkan token Firebase + ID sesi server, menormalkan galat.
import { state, getIdToken, setSession } from './auth.js';

export class ApiError extends Error {
  constructor(status, code, message, extra) { super(message); this.status = status; this.code = code; this.extra = extra; }
}

let onAuthLost = () => {};
export const setAuthLostHandler = (fn) => { onAuthLost = fn; };

export async function api(method, path, body, { auth = true, signal } = {}) {
  const headers = {};
  if (auth) {
    headers.Authorization = `Bearer ${await getIdToken()}`;
    if (state.sessionId) headers['X-WC-Session'] = state.sessionId;
  }
  let payload;
  if (body !== undefined) { payload = JSON.stringify(body); headers['Content-Type'] = 'application/json'; }
  let r;
  try { r = await fetch(`/api${path}`, { method, headers, body: payload, signal }); }
  catch (e) { if (e.name === 'AbortError') throw e; throw new ApiError(0, 'network', 'Tidak dapat terhubung ke server. Periksa koneksi internet Anda.'); }
  if (r.status === 204) return null;
  const j = await r.json().catch(() => null);
  if (!r.ok) {
    const e = (j && j.error) || {};
    if (r.status === 401 && ['session_expired', 'no_session', 'invalid_token'].includes(e.code)) { setSession(null); onAuthLost(e.code); }
    if (r.status === 403 && e.code === 'two_factor_required') onAuthLost('two_factor_required');
    throw new ApiError(r.status, e.code || 'error', e.message || `Permintaan gagal (${r.status})`, e);
  }
  return j;
}
export const get = (p, o) => api('GET', p, undefined, o);
export const post = (p, b, o) => api('POST', p, b === undefined ? {} : b, o);
export const patch = (p, b, o) => api('PATCH', p, b, o);
export const put = (p, b, o) => api('PUT', p, b, o);
export const del = (p, o) => api('DELETE', p, undefined, o);
export const qs = (o) => { const s = new URLSearchParams(Object.entries(o).filter(([, v]) => v !== '' && v != null)).toString(); return s ? `?${s}` : ''; };
