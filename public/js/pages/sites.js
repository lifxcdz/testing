import { h, mount, icon, badge, modal, toast, confirmDialog, emptyState, errorState, loading, field, check, copyText, fmtDate, ago, fmtMs, withBusy } from '../ui.js';
import { get, post, patch, del } from '../api.js';
import { store, loadSites, setSite, navigate } from '../app.js';
import { stateBadge, connBadge, installGuide, showSecretModal, askSecondFactor } from './_common.js';

export default async function render(page, ctx) {
  if (ctx.params[0]) return detail(page, ctx, ctx.params[0]);
  return list(page, ctx);
}

// ---------------------------------------------------------------- daftar
async function list(page, ctx) {
  const body = h('div');
  const addBtn = h('button', { class: 'btn primary', onclick: addModal }, icon('plus', 15), 'Tambah website');
  mount(page, h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'My Websites'), h('p', null, 'Hubungkan website dengan Site ID dan Secret Key, lalu pasang connector.')), addBtn), body);

  async function load() {
    mount(body, loading(2));
    try {
      await loadSites();
      addBtn.disabled = store.sites.length >= store.siteLimit;
      if (!store.sites.length) {
        return mount(body, h('div', { class: 'panel' }, emptyState({ ic: 'globe', title: 'Belum ada website', text: 'Tambahkan domain Anda untuk mendapatkan Site ID, Secret Key, dan panduan pemasangan connector.', action: h('button', { class: 'btn primary', onclick: addModal }, icon('plus', 15), 'Tambah website') })));
      }
      mount(body, h('div', { class: 'panel' }, h('div', { class: 'pb flush tbl-wrap' }, h('table', null,
        h('thead', null, h('tr', null, ['Website', 'Koneksi', 'Status', 'Terakhir terhubung', 'Peran', ''].map((x) => h('th', null, x)))),
        h('tbody', null, store.sites.map((s) => {
          const c = s.connection;
          const last = Math.max(c.sdkLastSeen || 0, c.agentLastOk || 0);
          return h('tr', { class: 'click', onclick: () => navigate(`/sites/${s.id}`) },
            h('td', null, h('div', null, s.name), h('div', { class: 'muted small' }, s.domain)),
            h('td', null, connBadge(c), h('div', { class: 'faint small' }, [c.sdkConnected ? 'SDK' : null, c.agentConnected ? 'Agent' : null].filter(Boolean).join(' + ') || 'Belum ada connector')),
            h('td', null, s.status === 'paused' ? badge('Dijeda', 'warn') : stateBadge(s)),
            h('td', null, last ? ago(last) : h('span', { class: 'faint' }, 'Belum pernah')),
            h('td', null, { owner: 'Pemilik', admin: 'Admin', viewer: 'Viewer' }[s.role]),
            h('td', { class: 'r' }, h('span', { class: 'btn sm ghost' }, 'Kelola')));
        }))))),
        h('p', { class: 'muted small', style: { marginTop: '10px' } }, `${store.sites.length} dari maksimum ${store.siteLimit} website.`));
    } catch (e) { mount(body, errorState(e, load)); }
  }

  function addModal() {
    const name = h('input', { type: 'text', maxlength: 80, required: true, placeholder: 'Toko Kopi Senja' });
    const domain = h('input', { type: 'text', required: true, placeholder: 'tokokopi.id', autocapitalize: 'off', spellcheck: 'false' });
    const desc = h('input', { type: 'text', maxlength: 300, placeholder: 'Opsional' });
    const err = h('div', { class: 'notice bad hidden', role: 'alert' });
    const save = h('button', { class: 'btn primary', type: 'submit' }, 'Tambah website');
    const form = h('form', { class: 'stack', onsubmit: async (e) => {
      e.preventDefault(); err.classList.add('hidden');
      await withBusy(save, async () => {
        try {
          const res = await post('/sites', { name: name.value.trim(), domain: domain.value.trim(), description: desc.value.trim() });
          m.close(); await loadSites(); setSite(res.site.id); showSecretModal(res); navigate(`/sites/${res.site.id}`);
        } catch (ex) { err.textContent = ex.message; err.classList.remove('hidden'); }
      });
    } }, field('Nama website', name), field('Domain', domain, 'Tanpa https://. Contoh: tokokopi.id. Subdomain diizinkan.'), field('Deskripsi', desc), err, h('div', { class: 'row', style: { justifyContent: 'flex-end' } }, save));
    const m = modal({ title: 'Tambah website', body: form });
  }
  await load();
}

// ---------------------------------------------------------------- detail
const TABS = [['ringkasan', 'Ringkasan'], ['pemasangan', 'Pemasangan'], ['pengaturan', 'Pengaturan'], ['anggota', 'Anggota'], ['keamanan', 'Keamanan']];

async function detail(page, ctx, id) {
  let tab = ctx.query.tab || 'ringkasan';
  const content = h('div');
  const tabs = h('div', { class: 'tabs', role: 'tablist' });
  let data;
  async function load() {
    mount(page, loading(2));
    try { data = await get(`/sites/${id}`); } catch (e) { return mount(page, h('p', null, h('a', { href: '#/sites' }, '← Semua website')), errorState(e, load)); }
    draw();
  }
  function draw() {
    const s = data.site;
    mount(page,
      h('p', { class: 'small', style: { marginBottom: '10px' } }, h('a', { href: '#/sites' }, '← Semua website')),
      h('div', { class: 'page-head' }, h('div', null, h('div', { class: 'row wrap' }, h('h1', null, s.name), s.status === 'paused' ? badge('Dijeda', 'warn') : stateBadge(s), connBadge(s.connection)), h('p', null, s.domain + (s.description ? ` — ${s.description}` : '')))),
      mount(tabs, TABS.filter(([k]) => s.role !== 'viewer' || !['pengaturan', 'keamanan'].includes(k)).map(([k, l]) => h('button', { role: 'tab', 'aria-selected': String(k === tab), onclick: () => { tab = k; draw(); } }, l))),
      mount(content, ({ ringkasan, pemasangan, pengaturan, anggota, keamanan }[tab] || ringkasan)(s)));
  }

  const canAdmin = () => data.site.role !== 'viewer';

  function ringkasan(s) {
    const c = s.connection;
    const result = h('div');
    const testBtn = h('button', { class: 'btn', onclick: (e) => withBusy(e.currentTarget, async () => {
      mount(result, h('div', { class: 'row muted' }, h('span', { class: 'spin' }), 'Menguji koneksi…'));
      try {
        const r = await post(`/sites/${id}/test-connection`);
        const line = (label, ok, detail) => h('div', { class: 'row' }, h('span', { class: `dot ${ok ? 'ok' : 'bad'}` }), h('strong', null, label), h('span', { class: 'muted' }, detail));
        mount(result, h('div', { class: 'stack', style: { gap: '8px' } },
          line('Website', r.http.ok, r.http.ok ? `HTTP ${r.http.status}, ${fmtMs(r.http.ms)}${r.http.snippetFound ? ', snippet SDK terdeteksi di beranda' : ', snippet SDK belum terdeteksi di beranda'}` : r.http.message || `HTTP ${r.http.status}`),
          line('SDK', r.sdk.ok, r.sdk.ok ? `Terakhir menerima data ${ago(r.sdk.lastSeen)} (v${r.sdk.version || '?'})` : r.sdk.message || 'Tidak ada data dalam 24 jam terakhir'),
          line('Agent', r.agent.ok, r.agent.ok ? `Aktif v${r.agent.version}, fitur: ${(r.agent.features || []).join(', ')}` : r.agent.message)));
        const fresh = await get(`/sites/${id}`); data = fresh;
      } catch (ex) { mount(result, h('div', { class: 'notice bad' }, ex.message)); }
    }) }, icon('plug', 15), 'Uji koneksi');
    const checkBtn = canAdmin() ? h('button', { class: 'btn', onclick: (e) => withBusy(e.currentTarget, async () => {
      try { const r = await post(`/sites/${id}/check-now`); toast(r.result.ok ? `Online (${fmtMs(r.result.ms)})` : `Bermasalah: ${r.result.error}`, r.result.ok ? 'ok' : 'bad'); data = await get(`/sites/${id}`); draw(); } catch (ex) { toast(ex.message, 'bad'); }
    }) }, icon('refresh', 15), 'Periksa sekarang') : null;
    const m = s.monitor;
    return h('div', { class: 'cols c2' },
      h('div', { class: 'panel' }, h('div', { class: 'ph' }, h('h2', null, 'Informasi')), h('div', { class: 'pb' }, h('dl', { class: 'kv' },
        h('dt', null, 'Domain'), h('dd', null, s.domain),
        h('dt', null, 'Site ID'), h('dd', { class: 'row' }, h('code', null, s.id), h('button', { class: 'btn sm ghost', onclick: () => copyText(s.id) }, icon('copy', 14))),
        h('dt', null, 'Secret Key'), h('dd', null, h('code', null, data.secretHint || '–'), h('span', { class: 'muted small' }, '  tersimpan terenkripsi, tidak dapat dilihat lagi')),
        h('dt', null, 'Dibuat'), h('dd', null, fmtDate(s.createdAt)),
        h('dt', null, 'Peran Anda'), h('dd', null, { owner: 'Pemilik', admin: 'Admin', viewer: 'Viewer' }[s.role]),
        h('dt', null, 'Anggota'), h('dd', null, String(s.memberCount))))),
      h('div', { class: 'panel' }, h('div', { class: 'ph' }, h('h2', null, 'Status koneksi'), h('div', { class: 'row' }, checkBtn, testBtn)), h('div', { class: 'pb stack' },
        h('dl', { class: 'kv' },
          h('dt', null, 'SDK'), h('dd', null, c.sdkLastSeen ? `Data terakhir ${ago(c.sdkLastSeen)} (${fmtDate(c.sdkLastSeen)})${c.sdkVersion ? `, v${c.sdkVersion}` : ''}` : h('span', { class: 'muted' }, 'Belum ada data masuk')),
          h('dt', null, 'Agent'), h('dd', null, c.agentLastOk ? `Terakhir aktif ${ago(c.agentLastOk)}${c.agentVersion ? `, v${c.agentVersion}` : ''}` : h('span', { class: 'muted' }, 'Belum terhubung')),
          h('dt', null, 'Pemeriksaan uptime'), h('dd', null, m && m.lastCheck ? `${m.state === 'up' ? 'Online' : 'Offline'} — ${ago(m.lastCheck)}${m.lastMs ? `, ${fmtMs(m.lastMs)}` : ''}${m.lastError ? `, ${m.lastError}` : ''}` : h('span', { class: 'muted' }, 'Belum pernah diperiksa'))),
        result, !c.sdkLastSeen && !c.agentLastOk ? h('div', { class: 'notice' }, 'Website ini belum mengirim data. Buka tab ', h('a', { href: '#', onclick: (e) => { e.preventDefault(); tab = 'pemasangan'; draw(); } }, 'Pemasangan'), ' untuk memasang connector.') : null)));
  }

  function pemasangan(s) { return h('div', { class: 'panel' }, h('div', { class: 'pb' }, installGuide(data.install, { site: s }))); }

  function pengaturan(s) {
    const st = s.settings;
    const lines = (a) => (a || []).join('\n');
    const parse = (t) => t.split('\n').map((x) => x.trim()).filter(Boolean);
    const f = {
      name: h('input', { type: 'text', value: s.name, maxlength: 80 }), desc: h('input', { type: 'text', value: s.description || '', maxlength: 300 }),
      paused: h('input', { type: 'checkbox', checked: s.status === 'paused' }),
      monEnabled: h('input', { type: 'checkbox', checked: st.monitoring.enabled }), monPath: h('input', { type: 'text', value: st.monitoring.path }),
      monStatus: h('input', { type: 'number', value: st.monitoring.expectStatus, min: 0, max: 599 }), monKeyword: h('input', { type: 'text', value: st.monitoring.keyword || '' }),
      slow: h('input', { type: 'number', value: st.alertThresholds.responseMs, min: 200, max: 60000 }),
      origins: h('textarea', null, lines(st.extraOrigins)), localhost: h('input', { type: 'checkbox', checked: st.allowLocalhost }),
      agentUrl: h('input', { type: 'text', value: st.agentUrl || '', placeholder: `https://${s.domain}/__webcontrol` }),
      fileEnabled: h('input', { type: 'checkbox', checked: st.fileAccess.enabled }), fileAllowed: h('textarea', { placeholder: 'public\nuploads' }, lines(st.fileAccess.allowedPaths)),
      bkEnabled: h('input', { type: 'checkbox', checked: st.backup.enabled }),
      bkFreq: h('select', null, h('option', { value: 'daily', selected: st.backup.frequency === 'daily' }, 'Harian'), h('option', { value: 'weekly', selected: st.backup.frequency === 'weekly' }, 'Mingguan')),
      bkKeep: h('input', { type: 'number', value: st.backup.retention, min: 1, max: 60 }),
      bkFiles: h('input', { type: 'checkbox', checked: st.backup.files !== false }), bkDb: h('input', { type: 'checkbox', checked: !!st.backup.database }),
      bkInc: h('textarea', { placeholder: 'Kosong = semua file yang diizinkan agent' }, lines(st.backup.includePaths)), bkExc: h('textarea', { placeholder: 'cache\nstorage/logs' }, lines(st.backup.excludePaths)),
    };
    const chk = (input, label, hint) => h('label', { class: 'check' }, input, h('span', null, label, hint ? h('span', { class: 'muted small', style: { display: 'block' } }, hint) : null));
    const msg = h('div', { class: 'notice bad hidden', role: 'alert' });
    const save = h('button', { class: 'btn primary', onclick: () => withBusy(save, async () => {
      msg.classList.add('hidden');
      try {
        await patch(`/sites/${id}`, {
          name: f.name.value, description: f.desc.value, status: f.paused.checked ? 'paused' : 'active',
          settings: {
            monitoring: { enabled: f.monEnabled.checked, path: f.monPath.value, expectStatus: f.monStatus.value, keyword: f.monKeyword.value },
            alertThresholds: { responseMs: f.slow.value }, extraOrigins: parse(f.origins.value), allowLocalhost: f.localhost.checked, agentUrl: f.agentUrl.value.trim(),
            fileAccess: { enabled: f.fileEnabled.checked, allowedPaths: parse(f.fileAllowed.value) },
            backup: { enabled: f.bkEnabled.checked, frequency: f.bkFreq.value, retention: f.bkKeep.value, files: f.bkFiles.checked, database: f.bkDb.checked, includePaths: parse(f.bkInc.value), excludePaths: parse(f.bkExc.value) },
          },
        });
        toast('Pengaturan disimpan', 'ok'); await loadSites(); data = await get(`/sites/${id}`); draw();
      } catch (ex) { msg.textContent = ex.message; msg.classList.remove('hidden'); window.scrollTo({ top: 0, behavior: 'smooth' }); }
    }) }, 'Simpan pengaturan');
    const sec = (title, ...kids) => h('div', { class: 'panel' }, h('div', { class: 'ph' }, h('h2', null, title)), h('div', { class: 'pb stack' }, ...kids));
    return h('div', { class: 'stack', style: { gap: '18px' } }, msg,
      sec('Umum', h('div', { class: 'field-row' }, field('Nama', f.name), field('Deskripsi', f.desc)), chk(f.paused, 'Jeda website', 'Berhenti menerima data dari SDK. Pemantauan tetap bisa dijalankan.')),
      sec('Pemantauan uptime', chk(f.monEnabled, 'Aktifkan pemeriksaan uptime terjadwal'), h('div', { class: 'field-row' }, field('Path yang diperiksa', f.monPath, 'Contoh: / atau /health'), field('Status HTTP yang diharapkan', f.monStatus, '0 = status 2xx/3xx dianggap sehat')), h('div', { class: 'field-row' }, field('Kata kunci wajib ada (opsional)', f.monKeyword), field('Ambang respons lambat (ms)', f.slow))),
      sec('Asal data SDK', field('Origin tambahan yang diizinkan', f.origins, 'Satu host per baris, contoh: staging.tokokopi.id. Domain utama dan subdomain sudah otomatis diizinkan.'), chk(f.localhost, 'Izinkan localhost', 'Untuk uji coba di komputer Anda. Matikan di produksi.')),
      sec('Agent dan akses file', field('URL Agent', f.agentUrl, `Kosongkan untuk memakai https://${s.domain}/__webcontrol. Harus berada di domain website.`), chk(f.fileEnabled, 'Aktifkan File Manager', 'Hanya jalur di bawah ini yang dapat dilihat atau diubah. File sensitif (.env, kunci, .git) selalu diblokir.'), field('Jalur yang diizinkan', f.fileAllowed, 'Satu jalur per baris, relatif terhadap root agent (contoh: public, uploads). Tulis "." untuk mengizinkan seluruh root.')),
      sec('Backup terjadwal', chk(f.bkEnabled, 'Aktifkan backup otomatis'), h('div', { class: 'field-row' }, field('Frekuensi', f.bkFreq), field('Simpan backup terjadwal terbaru', f.bkKeep, 'Backup manual tidak dihapus otomatis.')), h('div', { class: 'row wrap' }, chk(f.bkFiles, 'File website'), chk(f.bkDb, 'Database', 'Perlu konfigurasi WEBCONTROL_DB_* pada agent')), h('div', { class: 'field-row' }, field('Hanya sertakan jalur', f.bkInc), field('Kecualikan jalur', f.bkExc))),
      h('div', { class: 'row', style: { justifyContent: 'flex-end' } }, save));
  }

  function anggota(s) {
    const box = h('div');
    async function drawMembers() {
      mount(box, loading(1));
      try {
        const r = await get(`/sites/${id}/members`);
        const email = h('input', { type: 'email', placeholder: 'email@pengguna.com' });
        const role = h('select', null, h('option', { value: 'viewer' }, 'Viewer — hanya melihat'), h('option', { value: 'admin' }, 'Admin — mengelola website'));
        mount(box, h('div', { class: 'panel' }, h('div', { class: 'pb flush tbl-wrap' }, h('table', null, h('thead', null, h('tr', null, ['Email', 'Peran', ''].map((x) => h('th', null, x)))), h('tbody', null, r.members.map((m) => h('tr', null, h('td', null, m.email || m.uid), h('td', null, { owner: 'Pemilik', admin: 'Admin', viewer: 'Viewer' }[m.role]),
          h('td', { class: 'r' }, s.role === 'owner' && m.role !== 'owner' ? h('button', { class: 'btn sm danger', onclick: async () => { if (await confirmDialog({ title: 'Hapus anggota', message: `${m.email || m.uid} tidak akan bisa mengakses website ini lagi.`, confirmText: 'Hapus', danger: true })) { try { await del(`/sites/${id}/members/${m.uid}`); toast('Anggota dihapus', 'ok'); drawMembers(); } catch (ex) { toast(ex.message, 'bad'); } } } }, 'Hapus') : null))))),
          s.role === 'owner' ? h('div', { class: 'pb row wrap', style: { borderTop: '1px solid var(--line)' } }, h('div', { class: 'grow' }, email), h('div', null, role), h('button', { class: 'btn primary', onclick: (e) => withBusy(e.currentTarget, async () => { try { await post(`/sites/${id}/members`, { email: email.value.trim(), role: role.value }); toast('Anggota ditambahkan', 'ok'); drawMembers(); } catch (ex) { toast(ex.message, 'bad'); } }) }, 'Tambah anggota')) : null)),
          h('p', { class: 'muted small', style: { marginTop: '8px' } }, 'Anggota harus sudah punya akun WebControl dengan email tersebut.'));
      } catch (e) { mount(box, errorState(e, drawMembers)); }
    }
    drawMembers();
    return box;
  }

  function keamanan(s) {
    const rotate = h('button', { class: 'btn', disabled: s.role !== 'owner', onclick: async () => {
      if (!(await confirmDialog({ title: 'Buat ulang Secret Key?', message: 'Key lama langsung tidak berlaku. Agent di server Anda berhenti bekerja sampai Anda memasang key baru.', confirmText: 'Buat key baru', danger: true }))) return;
      const sf = await askSecondFactor(store.me, 'Verifikasi untuk membuat ulang Secret Key.'); if (!sf) return;
      try { const r = await post(`/sites/${id}/rotate-secret`, sf); modal({ title: 'Secret Key baru', body: [h('div', { class: 'notice warn' }, 'Simpan sekarang; key ini hanya tampil sekali. Perbarui WEBCONTROL_SECRET di server lalu restart agent.'), h('div', { class: 'row wrap' }, h('code', { style: { wordBreak: 'break-all' } }, r.secretKey), h('button', { class: 'btn sm', onclick: () => copyText(r.secretKey, 'Secret Key disalin') }, icon('copy', 14), 'Salin'))], footer: [h('button', { class: 'btn primary', onclick: (e) => e.target.closest('.modal-bg').remove() }, 'Sudah saya simpan')] }); data = await get(`/sites/${id}`); } catch (ex) { toast(ex.message, 'bad'); }
    } }, icon('refresh', 15), 'Buat ulang Secret Key');
    const delBtn = h('button', { class: 'btn danger', disabled: s.role !== 'owner', onclick: () => {
      const input = h('input', { type: 'text', placeholder: s.domain, autocomplete: 'off' });
      const go = h('button', { class: 'btn danger' }, 'Hapus permanen');
      const m = modal({ title: `Hapus ${s.name}`, body: [h('div', { class: 'notice bad' }, 'Semua statistik, error, riwayat backup, dan versi file website ini akan dihapus permanen. Tindakan ini tidak bisa dibatalkan.'), field(`Ketik "${s.domain}" untuk konfirmasi`, input)], footer: [go] });
      go.addEventListener('click', () => withBusy(go, async () => {
        if (input.value.trim() !== s.domain) return toast('Domain tidak cocok', 'bad');
        const sf = await askSecondFactor(store.me, 'Verifikasi untuk menghapus website.'); if (!sf) return;
        try { await post(`/sites/${id}/delete`, { confirmDomain: s.domain, ...sf }); m.close(); toast('Website dihapus', 'ok'); await loadSites(); navigate('/sites'); } catch (ex) { toast(ex.message, 'bad'); }
      }));
    } }, icon('trash', 15), 'Hapus website');
    return h('div', { class: 'stack', style: { gap: '18px' } },
      s.role !== 'owner' ? h('div', { class: 'notice' }, 'Hanya pemilik yang dapat mengelola Secret Key dan menghapus website.') : null,
      h('div', { class: 'panel' }, h('div', { class: 'ph' }, h('h2', null, 'Secret Key')), h('div', { class: 'pb stack' }, h('p', { class: 'muted' }, 'Secret Key dipakai agent untuk menandatangani permintaan. Disimpan terenkripsi (AES-256-GCM) di server, tidak pernah dikirim ke browser atau SDK.'), h('div', null, rotate))),
      h('div', { class: 'panel', style: { borderColor: '#4a2230' } }, h('div', { class: 'ph' }, h('h2', null, 'Hapus website')), h('div', { class: 'pb stack' }, h('p', { class: 'muted' }, 'Menghapus website dari WebControl. Website Anda sendiri tidak terpengaruh.'), h('div', null, delBtn))));
  }

  await load();
}
