'use strict';
// Rekomendasi berbasis aturan: murni dari data yang diukur (pesan error, metrik performa nyata).
// Untuk analisis mendalam & kode perbaikan lengkap, gunakan AI Assistant.

const SEV_ORDER = ['low', 'medium', 'high', 'critical'];

const BASE_SEVERITY = {
  downtime: 'critical',
  http_500: 'high',
  api_failure: 'high',
  js_error: 'high',
  network_failure: 'medium',
  broken_link: 'medium',
  http_404: 'low',
  http_4xx: 'low',
  resource_error: 'low',
};

function severityFor(kind, count = 1) {
  let i = SEV_ORDER.indexOf(BASE_SEVERITY[kind] || 'medium');
  if (count >= 100 && i < 3) i++;
  if (count >= 1000 && i < 3) i++;
  return SEV_ORDER[i];
}

const KIND_LABEL = {
  js_error: 'JavaScript error', http_404: 'HTTP 404', http_500: 'HTTP 5xx', http_4xx: 'HTTP 4xx',
  broken_link: 'Tautan rusak', api_failure: 'API gagal', network_failure: 'Permintaan jaringan gagal',
  downtime: 'Website down', resource_error: 'Sumber daya gagal dimuat',
};

const MSG_RULES = [
  [/cannot read propert(y|ies) of (undefined|null)|undefined is not an object|null is not an object/i, 'Akses properti pada nilai undefined/null',
    'Objek yang diakses belum ada saat kode berjalan. Periksa urutan inisialisasi (data dari API belum tiba, elemen DOM belum dirender). Gunakan optional chaining (obj?.prop) atau cek keberadaan sebelum dipakai, dan beri nilai default.'],
  [/is not a function/i, 'Memanggil sesuatu yang bukan fungsi',
    'Variabel yang dipanggil bukan fungsi (typo nama, impor salah, atau library belum selesai dimuat). Cek impor/ekspor dan urutan tag <script>; pastikan versi library cocok.'],
  [/is not defined/i, 'Variabel/library tidak terdefinisi',
    'Skrip yang mendefinisikan variabel ini belum dimuat atau gagal dimuat (cek juga error 404 pada file .js). Pastikan urutan <script> benar atau gunakan modul ES.'],
  [/ChunkLoadError|Loading chunk .* failed|Failed to fetch dynamically imported module|Importing a module script failed/i, 'Gagal memuat chunk JavaScript',
    'Biasanya terjadi setelah deploy baru ketika pengunjung masih memakai HTML lama. Pertahankan aset versi lama beberapa waktu, atur cache HTML pendek, dan tampilkan ajakan muat ulang saat chunk gagal.'],
  [/Script error\.?$/i, 'Script error (lintas origin)',
    'Error dari skrip beda origin disembunyikan browser. Tambahkan atribut crossorigin="anonymous" pada tag <script> dan header Access-Control-Allow-Origin di server skrip agar detail error terlihat.'],
  [/ResizeObserver loop/i, 'ResizeObserver loop',
    'Umumnya tidak berbahaya. Bila mengganggu, hindari perubahan ukuran sinkron di dalam callback ResizeObserver (bungkus dengan requestAnimationFrame).'],
  [/CORS|cross-origin|Access-Control-Allow-Origin/i, 'Masalah CORS',
    'Server API belum mengizinkan origin halaman ini. Tambahkan header Access-Control-Allow-Origin (dan balas preflight OPTIONS) khusus untuk origin yang dipercaya; jangan memakai "*" bila memakai kredensial.'],
  [/Mixed Content/i, 'Mixed content',
    'Halaman HTTPS memuat sumber daya lewat HTTP. Ubah semua URL aset/API menjadi https:// atau relatif protokol.'],
  [/Unexpected token|JSON\.parse|is not valid JSON|Unexpected end of JSON/i, 'Parsing JSON/JS gagal',
    'Respons yang diterima bukan JSON/JS valid—sering berupa halaman error HTML dari server atau 404. Periksa status & Content-Type respons sebelum memanggil .json().'],
  [/NetworkError|Failed to fetch|Load failed|net::ERR/i, 'Permintaan jaringan gagal',
    'Server tak terjangkau, diblokir (CORS/ad-blocker/CSP), atau koneksi pengguna terputus. Tambahkan retry dengan backoff dan tampilkan state error yang jelas di UI.'],
  [/QuotaExceededError/i, 'Penyimpanan browser penuh',
    'localStorage/IndexedDB penuh atau dinonaktifkan (mode privat). Bungkus akses storage dengan try/catch dan sediakan fallback di memori.'],
  [/out of memory|Maximum call stack/i, 'Memori/rekursi berlebih',
    'Terdapat rekursi tanpa batas atau struktur data terlalu besar. Tambahkan kondisi berhenti dan proses data secara bertahap.'],
];

const KIND_RULES = {
  http_404: ['Halaman/berkas tidak ditemukan',
    'Perbaiki tautan yang menuju URL ini, atau buat redirect 301 ke halaman pengganti. Jika berkas aset (js/css/gambar) hilang, pastikan hasil build ter-deploy lengkap.'],
  http_500: ['Galat server (5xx)',
    'Lihat log aplikasi di server pada waktu kejadian untuk stack trace. Penyebab umum: exception tak tertangani, koneksi database habis, konfigurasi/env hilang setelah deploy. Tambahkan penanganan error dan monitoring di sisi server.'],
  http_4xx: ['Permintaan ditolak (4xx)',
    'Periksa autentikasi/izin dan validitas parameter yang dikirim ke endpoint ini.'],
  api_failure: ['Panggilan API gagal',
    'Endpoint mengembalikan status galat. Periksa log server endpoint, validasi payload, batas laju (rate limit), dan pastikan klien menangani error dengan retry/pesan yang jelas.'],
  network_failure: ['Permintaan jaringan gagal',
    'Permintaan tidak mendapat respons. Periksa ketersediaan server tujuan, CORS, sertifikat TLS, dan kebijakan CSP (connect-src).'],
  broken_link: ['Tautan rusak',
    'Perbarui atau hapus tautan ini; untuk tautan internal buat redirect 301. Jalankan pemeriksaan tautan secara berkala.'],
  downtime: ['Website tidak dapat diakses',
    'Cek status hosting/server, kedaluwarsa domain & sertifikat TLS, DNS, dan penggunaan sumber daya (CPU/RAM/disk). Pasang alert agar tim cepat tahu.'],
  resource_error: ['Sumber daya gagal dimuat',
    'Gambar/skrip/stylesheet gagal dimuat. Pastikan URL benar, berkas ada, dan tidak diblokir CORS/CSP. Pertimbangkan fallback untuk aset penting.'],
};

function recommendError(kind, message = '', extra = {}) {
  const recs = [];
  for (const [re, title, detail] of MSG_RULES) {
    if (re.test(message)) { recs.push({ title, detail }); if (recs.length >= 2) break; }
  }
  const k = KIND_RULES[kind];
  if (k && (kind !== 'js_error')) recs.push({ title: k[0], detail: k[1] });
  if (kind === 'http_404' && extra.referrer) {
    recs.push({ title: 'Sumber tautan', detail: `Pengunjung datang dari ${extra.referrer}. Perbarui tautan di sana bila Anda mengelolanya.` });
  }
  if (!recs.length) {
    recs.push({ title: 'Selidiki lebih lanjut', detail: 'Buka stack trace, reproduksi di halaman terkait, lalu tanyakan AI Assistant untuk analisis penyebab dan kode perbaikan.' });
  }
  return recs;
}

// ---------- performa ----------
function recommendPerformance({ vitals = {}, monitor = {}, pages = [], apis = [] }) {
  const out = [];
  const v = vitals;
  const bad = (m) => v[m] && v[m].n >= 5 && v[m].rating && v[m].rating !== 'good';
  const fmt = (m) => `${v[m].p75}${m === 'cls' ? '' : ' ms'}`;
  const sev = (m) => (v[m].rating === 'poor' ? 'high' : 'medium');

  if (bad('lcp')) out.push({ severity: sev('lcp'), metric: 'LCP', title: `LCP p75 ${fmt('lcp')} (target ≤ 2500 ms)`,
    detail: 'Elemen terbesar tampil lambat. Kompres & ubah gambar hero ke WebP/AVIF, beri width/height, gunakan <link rel="preload"> untuk gambar/font utama, hilangkan CSS/JS yang memblokir render, dan gunakan CDN.' });
  if (bad('ttfb')) out.push({ severity: sev('ttfb'), metric: 'TTFB', title: `TTFB p75 ${fmt('ttfb')} (target ≤ 800 ms)`,
    detail: 'Server lambat merespons. Aktifkan caching (halaman/CDN), optimalkan query database, gunakan kompresi (gzip/brotli) dan HTTP/2, serta pertimbangkan hosting dekat pengunjung.' });
  if (bad('fcp')) out.push({ severity: sev('fcp'), metric: 'FCP', title: `FCP p75 ${fmt('fcp')} (target ≤ 1800 ms)`,
    detail: 'Konten pertama muncul lambat. Inline CSS kritis, tunda JS yang tidak penting (defer/async), dan kurangi font web yang memblokir (font-display: swap).' });
  if (bad('cls')) out.push({ severity: sev('cls'), metric: 'CLS', title: `CLS p75 ${fmt('cls')} (target ≤ 0.1)`,
    detail: 'Tata letak bergeser saat memuat. Tetapkan width/height pada gambar/iframe/iklan, sediakan ruang untuk konten dinamis, dan hindari menyisipkan elemen di atas konten yang sudah tampil.' });
  if (bad('inp')) out.push({ severity: sev('inp'), metric: 'INP', title: `INP p75 ${fmt('inp')} (target ≤ 200 ms)`,
    detail: 'Respons interaksi lambat. Pecah tugas JavaScript panjang, tunda pekerjaan berat (requestIdleCallback/Web Worker), dan kurangi re-render yang tidak perlu.' });
  if (v.load && v.load.n >= 5 && v.load.p75 > 3000) out.push({ severity: v.load.p75 > 6000 ? 'high' : 'medium', metric: 'Load', title: `Waktu muat halaman p75 ${v.load.p75} ms`,
    detail: 'Total waktu muat tinggi. Kurangi ukuran bundle (code splitting, tree shaking), lazy-load gambar di bawah layar, dan gunakan cache browser dengan header Cache-Control yang tepat.' });

  if (monitor.n >= 3) {
    const up = (monitor.ok / monitor.n) * 100;
    if (up < 99.5) out.push({ severity: up < 98 ? 'high' : 'medium', metric: 'Uptime', title: `Uptime ${up.toFixed(2)}% pada periode ini`,
      detail: 'Ada pemeriksaan yang gagal. Periksa log hosting, batas sumber daya, dan pertimbangkan redundansi atau auto-restart.' });
    const avg = monitor.ms / monitor.n;
    if (avg > 1500) out.push({ severity: avg > 3000 ? 'high' : 'medium', metric: 'Response', title: `Rata-rata waktu respons ${Math.round(avg)} ms`,
      detail: 'Server memerlukan waktu lama untuk menjawab. Aktifkan cache, optimalkan backend, dan cek beban sumber daya.' });
  }

  const slowPage = pages.find((p) => p.lcp && p.lcp > 4000 && p.n >= 5);
  if (slowPage) out.push({ severity: 'medium', metric: 'Halaman', title: `Halaman paling lambat: ${slowPage.path} (LCP rata-rata ${slowPage.lcp} ms)`,
    detail: 'Prioritaskan optimasi halaman ini: periksa ukuran gambar/video, skrip pihak ketiga, dan data yang dimuat sebelum render.' });

  const failing = apis.find((a) => a.n >= 5 && a.failRate > 5);
  if (failing) out.push({ severity: failing.failRate > 20 ? 'high' : 'medium', metric: 'API', title: `${failing.key}: ${failing.failRate}% gagal`,
    detail: 'Endpoint ini sering gagal. Periksa log server, batas laju, dan penanganan error klien.' });
  const slowApi = apis.find((a) => a.n >= 5 && a.avgMs > 1500);
  if (slowApi) out.push({ severity: 'medium', metric: 'API', title: `${slowApi.key}: rata-rata ${slowApi.avgMs} ms`,
    detail: 'Endpoint lambat. Tambahkan cache, indeks database, paginasi, atau pindahkan pekerjaan berat ke antrean.' });

  return out;
}

module.exports = { severityFor, recommendError, recommendPerformance, KIND_LABEL, SEV_ORDER, BASE_SEVERITY };
