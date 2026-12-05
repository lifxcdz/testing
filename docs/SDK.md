# Pemasangan SDK

Tempel sebelum `</head>` (Site ID ada di *My Websites → pilih website → Pemasangan*):

```html
<script async src="https://APP_URL/sdk/webcontrol.js" data-site="wc_xxxxxxxx"></script>
```

Domain halaman harus sama dengan domain yang didaftarkan (atau subdomainnya); permintaan dari origin lain ditolak. SDK **tidak memakai Secret Key** dan tidak memakai cookie.

## Yang dikumpulkan
- Page view (termasuk navigasi SPA via History API), heartbeat untuk pengunjung aktif, ID acak harian di browser untuk unique visitor.
- Error: `window.onerror`, promise tak tertangani, resource gagal, `fetch`/XHR dengan status 404/5xx/4xx, kegagalan jaringan.
- Web Vitals: LCP, FCP, CLS, INP (pendekatan), TTFB, load, plus waktu respons API.

## Opsi
- Matikan untuk pengunjung: `WebControl.optOut()` (aktifkan lagi dengan `WebControl.optIn()`).
- Sinyal *Do Not Track* dihormati; nonaktifkan dengan `data-respect-dnt="false"` pada tag skrip.
- Pelaporan manual: `WebControl.captureError(err, { context: 'checkout' })`.

## Pemecahan masalah
- Status "Belum terhubung": pastikan skrip termuat (tab Network), `data-site` benar, dan domain cocok.
- Tidak ada data: ad-blocker bisa memblokir `/api/collect`; coba tanpa ekstensi.
- CSP situs Anda perlu mengizinkan `script-src` dan `connect-src` ke `APP_URL`.
