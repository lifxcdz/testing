import { h, mount, icon, modal, toast, confirmDialog, emptyState, errorState, loading, field, codeBlock, ago, withBusy } from '../ui.js';
import { get, post, put, del, qs } from '../api.js';
import { needSite, store } from '../app.js';
import { diffView } from '../diff.js';

// Pecah balasan AI menjadi teks dan blok kode (``` bahasa file=jalur).
export function parseReply(text) {
  const out = [];
  const re = /```([\w+-]*)[ \t]*(?:file=(\S+))?[ \t]*\n([\s\S]*?)```/g;
  let last = 0, m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push({ t: 'text', s: text.slice(last, m.index) });
    out.push({ t: 'code', lang: m[1], file: m[2] || null, s: m[3].replace(/\n$/, '') });
    last = re.lastIndex;
  }
  if (last < text.length) out.push({ t: 'text', s: text.slice(last) });
  return out;
}

export default async function render(page, ctx) {
  const site = needSite(page);
  if (!site) return;
  const canAdmin = site.role !== 'viewer';
  const fileOn = site.settings && site.settings.fileAccess && site.settings.fileAccess.enabled;
  let threadId = null;
  let messages = [];
  let busy = false;
  const chatBox = h('div', { class: 'chat' });
  const threadsBox = h('div');
  const errSel = h('select', { 'aria-label': 'Error yang dianalisis' }, h('option', { value: '' }, 'Tanpa konteks error'));
  const filePath = h('input', { type: 'text', placeholder: 'contoh: public/app.js', disabled: !fileOn, 'aria-label': 'Jalur file untuk dianalisis' });
  const perf = h('input', { type: 'checkbox' });
  const code = h('textarea', { placeholder: 'Tempel kode yang ingin dianalisis (opsional)', style: { minHeight: '70px' } });
  const input = h('textarea', { placeholder: 'Tanyakan penyebab error, minta kode perbaikan lengkap, atau saran optimasi…', style: { minHeight: '64px' }, onkeydown: (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } } });
  const sendBtn = h('button', { class: 'btn primary', onclick: send }, icon('send', 15), 'Kirim');

  if (!store.aiOn) {
    return mount(page, h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'AI Assistant'))), h('div', { class: 'panel' }, emptyState({ ic: 'spark', title: 'AI belum dikonfigurasi', text: 'Atur AI_PROVIDER, AI_API_KEY, dan AI_MODEL di environment server (lihat .env.example), lalu deploy ulang.' })));
  }

  mount(page, h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'AI Assistant'), h('p', null, 'Analisis error, kode, dan performa. AI hanya memberi usulan; tidak ada file yang berubah tanpa persetujuan Anda.')), h('button', { class: 'btn', onclick: newChat }, icon('plus', 15), 'Percakapan baru')),
    h('div', { class: 'cols', style: { gridTemplateColumns: 'minmax(0,250px) minmax(0,1fr)' } },
      h('div', { class: 'panel' }, h('div', { class: 'ph' }, h('h3', null, 'Riwayat')), threadsBox),
      h('div', { class: 'stack' },
        h('div', { class: 'panel' }, h('div', { class: 'pb' }, chatBox)),
        h('div', { class: 'panel' }, h('div', { class: 'pb stack', style: { gap: '10px' } },
          h('div', { class: 'field-row' }, field('Konteks error', errSel), field('File dari server', filePath, fileOn ? 'Isi file dibaca lewat agent sebagai konteks.' : 'Aktifkan File Manager untuk membaca file.')),
          h('label', { class: 'check' }, perf, h('span', null, 'Sertakan data performa 7 hari terakhir')),
          h('details', null, h('summary', { style: { cursor: 'pointer', color: 'var(--muted)' } }, 'Tempel kode'), h('div', { style: { marginTop: '8px' } }, code)),
          input, h('div', { class: 'row between' }, h('span', { class: 'muted small' }, 'Ctrl/⌘ + Enter untuk mengirim'), sendBtn))))));
  mediaFix();

  function mediaFix() { if (window.matchMedia('(max-width: 960px)').matches) page.querySelector('.cols').style.gridTemplateColumns = '1fr'; }

  async function loadErrors() {
    try {
      const r = await get(`/sites/${site.id}/errors${qs({ status: 'open', sort: 'severity' })}`);
      r.groups.slice(0, 40).forEach((g) => errSel.append(h('option', { value: g.fp }, `[${g.label}] ${(g.message || '').slice(0, 70)}`)));
      if (ctx.query.error) errSel.value = ctx.query.error;
      if (ctx.query.error && !input.value) input.value = 'Jelaskan penyebab error ini dan berikan perbaikan lengkap.';
    } catch (e) { /* konteks opsional */ }
  }
  async function loadThreads() {
    try {
      const r = await get(`/ai/threads${qs({ siteId: site.id })}`);
      mount(threadsBox, r.threads.length ? h('div', { class: 'list' }, r.threads.map((t) => h('div', { class: 'row', style: { cursor: 'pointer', background: t.id === threadId ? 'var(--accent-soft)' : '' }, onclick: () => openThread(t.id) },
        h('div', { class: 'grow' }, h('div', { class: 'trunc' }, t.title), h('div', { class: 'faint small' }, ago(t.updatedAt))),
        h('button', { class: 'btn sm ghost', 'aria-label': 'Hapus percakapan', onclick: async (e) => { e.stopPropagation(); if (await confirmDialog({ title: 'Hapus percakapan?', message: t.title, confirmText: 'Hapus', danger: true })) { await del(`/ai/threads/${t.id}`); if (t.id === threadId) newChat(); loadThreads(); } } }, icon('trash', 13))))) : h('div', { class: 'pb muted small' }, 'Belum ada percakapan.'));
    } catch (e) { mount(threadsBox, h('div', { class: 'pb' }, errorState(e, loadThreads))); }
  }
  async function openThread(id) {
    try { const r = await get(`/ai/threads/${id}`); threadId = id; messages = r.thread.messages; drawChat(); loadThreads(); } catch (e) { toast(e.message, 'bad'); }
  }
  function newChat() { threadId = null; messages = []; drawChat(); loadThreads(); }

  function drawChat() {
    if (!messages.length) return mount(chatBox, emptyState({ ic: 'spark', title: 'Tanyakan apa saja soal website Anda', text: 'Pilih error di bawah untuk dianalisis, atau pilih file dari server agar AI membaca kodenya. Anda akan melihat perbandingan sebelum menerapkan perubahan apa pun.' }));
    mount(chatBox, messages.map((m) => m.role === 'user'
      ? h('div', { class: 'msg user' }, m.content)
      : h('div', { class: 'msg ai' }, parseReply(m.content).map((p) => (p.t === 'text' ? h('p', null, p.s.trim()) : block(p))))));
    if (busy) chatBox.append(h('div', { class: 'row muted' }, h('span', { class: 'spin' }), 'AI sedang menganalisis…'));
    chatBox.lastElementChild && chatBox.lastElementChild.scrollIntoView({ block: 'nearest' });
  }

  function block(p) {
    const el = h('div', null, p.file ? h('div', { class: 'row between small muted', style: { marginBottom: '4px' } }, h('span', null, p.file), canAdmin && fileOn ? h('button', { class: 'btn sm', onclick: () => review(p) }, 'Tinjau & terapkan') : null) : null, codeBlock(p.s, { lang: p.lang }));
    return el;
  }

  // Menerapkan usulan AI: wajib melihat diff dan menyetujui secara eksplisit.
  async function review(p) {
    let current = '';
    try { const f = await get(`/sites/${site.id}/files/content${qs({ path: p.file })}`); current = f.isText ? f.text : ''; } catch (e) { if (e.status !== 404 && !/tidak ditemukan/i.test(e.message)) return toast(e.message, 'bad'); }
    const ok = h('button', { class: 'btn primary' }, 'Terapkan ke server');
    const m = modal({ title: `Tinjau usulan untuk ${p.file}`, wide: true, body: [h('div', { class: 'notice warn' }, 'Usulan ini dibuat AI dan belum diuji. Periksa perubahan di bawah. Versi sekarang tersimpan di riwayat sehingga bisa dipulihkan.'), diffView(current, p.s)], footer: [h('button', { class: 'btn', onclick: () => m.close() }, 'Batal'), ok] });
    ok.addEventListener('click', () => withBusy(ok, async () => { try { await put(`/sites/${site.id}/files/content`, { path: p.file, text: p.s, confirm: true, source: 'ai' }); m.close(); toast(`${p.file} diperbarui`, 'ok'); } catch (e) { toast(e.message, 'bad'); } }));
  }

  async function send() {
    const text = input.value.trim();
    if (!text || busy) return;
    busy = true; sendBtn.disabled = true;
    messages = [...messages, { role: 'user', content: text }];
    input.value = ''; drawChat();
    try {
      const context = { errorFp: errSel.value || undefined, filePath: filePath.value.trim() || undefined, includePerformance: perf.checked, code: code.value.trim() || undefined };
      const r = await post('/ai/chat', { siteId: site.id, threadId, message: text, context });
      threadId = r.threadId; messages = [...messages, { role: 'assistant', content: r.reply }];
      code.value = '';
      loadThreads();
    } catch (e) {
      messages = messages.slice(0, -1); input.value = text;
      toast(e.message, 'bad');
    } finally { busy = false; sendBtn.disabled = false; drawChat(); }
  }

  drawChat();
  await Promise.all([loadErrors(), loadThreads()]);
}
