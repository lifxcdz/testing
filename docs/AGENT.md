# Agent WebControl (Backup, Restore, File Manager)

Agent adalah satu berkas Node.js ≥ 18 tanpa dependensi. Ia berjalan di server website Anda dan hanya menerima permintaan yang ditandatangani HMAC dengan Secret Key.

## Pasang
```bash
curl -O https://APP_URL/agent/webcontrol-agent.js
export WEBCONTROL_SITE_ID=wc_xxxxxxxx
export WEBCONTROL_SECRET=wcs_xxxxxxxx          # Secret Key dari WebControl (hanya server Anda yang tahu)
export WEBCONTROL_ROOT=/var/www/mysite         # folder yang boleh dijangkau
export WEBCONTROL_APP_URL=https://APP_URL
node webcontrol-agent.js                       # mendengar di 127.0.0.1:4777
```
Jalankan sebagai service (systemd/pm2) dengan user non-root yang hanya punya akses ke folder website.

Agent hanya mendengar di localhost. Ekspos lewat reverse proxy HTTPS di `https://domain-anda/__webcontrol`:
```nginx
location /__webcontrol { proxy_pass http://127.0.0.1:4777; client_max_body_size 8m; }
```
Lalu di WebControl: *Pengaturan website → Agent URL*, aktifkan Akses file/Backup, tekan **Uji koneksi**.

## Variabel opsional
| Env | Fungsi |
|---|---|
| `WEBCONTROL_ALLOWED` | Daftar subfolder yang boleh (pisah koma). Kosong = seluruh root |
| `WEBCONTROL_DB_TYPE` | `mysql`, `postgres`, `sqlite`, `mongodb` untuk backup database |
| `WEBCONTROL_DB_HOST/PORT/USER/PASSWORD/NAME/PATH/URI` | Kredensial DB; **hanya berada di server Anda** |
| `PORT`, `HOST` | Port/alamat dengar (bawaan 4777 / 127.0.0.1) |
| `WEBCONTROL_DATA_DIR` | Tempat snapshot lokal & status (bawaan `~/.webcontrol/<siteId>`) |
| `WEBCONTROL_MAX_FILE_BYTES` | Batas ukuran file File Manager (bawaan 3 MB) |

Backup DB memakai `mysqldump`/`mysql`, `pg_dump`/`psql`, `sqlite3`, `mongodump`/`mongorestore` — harus terpasang di server.

## Jaminan keamanan
- Tanda tangan `HMAC-SHA256(ts.nonce.method./agent.sha256(body))`, toleransi ±120 dtk, nonce tidak bisa dipakai ulang.
- Jalur dinormalisasi, symlink yang keluar dari root ditolak, `.env`, kunci privat, `.git`, `node_modules` tidak pernah dapat dibaca/ditulis.
- Backup diunggah agent langsung ke URL bertanda tangan Firebase Storage (host dibatasi `*.googleapis.com`), lalu melapor dengan callback bertanda tangan.
- Restore: unduh → verifikasi sha256/ukuran → validasi semua entri → snapshot lokal → ekstrak atomik. File di luar arsip tidak dihapus; file sensitif tidak ditimpa.

## Batasan
- Hanya Node.js. Untuk lingkungan lain, implementasikan protokol yang sama (perintah `ping, listDir, readFile, writeFile, mkdir, remove, backup, restore`; lihat `public/agent/webcontrol-agent.js`).
- Hosting serverless (Vercel/Netlify) tidak punya filesystem persisten, jadi agent tidak relevan; gunakan SDK saja.
