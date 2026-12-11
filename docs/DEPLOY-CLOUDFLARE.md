# Deploy ke Cloudflare (gratis)

Proyek ini di-deploy sebagai **Cloudflare Worker dengan aset statis**. Semua pengaturan ada di `wrangler.toml`:
perintah `npx wrangler deploy` otomatis menjalankan `npm run build`, mengunggah folder `dist/`, dan memasang
`worker/index.js` yang melayani `/api/*` (proxy cadangan EQuran, pembayaran infaq CGS Pay + callback-nya, papan kebaikan).

## 1. Hubungkan repository
1. Dashboard Cloudflare → **Workers & Pages** → Worker **`quran-cgs`** → **Settings → Builds** → hubungkan ke GitHub `wnr-code/quran-cgs`, branch `main`.
2. Pengaturan build:
   - Build command: **kosongkan** (build dijalankan oleh `wrangler.toml`)
   - Deploy command: `npx wrangler deploy`
   - Root directory: `/`
3. Setiap push ke `main` akan men-deploy otomatis. Untuk memicu ulang secara manual: tab **Deployments → Retry / Deploy**.

Nama Worker di dashboard harus sama dengan `name` di `wrangler.toml` (`quran-cgs`).

## 2. Domain khusus
Worker → **Settings → Domains & Routes → Add → Custom domain** → `quran.cgs.my.id`. HTTPS aktif otomatis.

## 3. Laporan otomatis

Worker `quran-cgs` meneruskan laporan ke relay pusat. Tambahkan secret berikut di
**Settings → Variables and Secrets**:

| Secret | Isi |
|---|---|
| `LAPORAN_RELAY_APP_KEY` | `app_key` yang dibuat relay untuk App ID `quran-cgs` |

Secret hanya dibaca oleh Worker; jangan menaruhnya di Vite, `localStorage`, JavaScript
browser, atau APK. Aplikasi mengirim laporan ke `POST /api/report` pada domain QuranKu;
Worker meneruskan ke `laporan.appwnr.workers.dev` dengan identitas tetap `quran-cgs`.
Laporan dibatasi 5 per IP per jam dan 60 per jam secara global. Data IP mentah tidak
disimpan.

Body JSON wajib menyertakan `type`, `title`, `description`, dan
`client_request_key` unik (16–128 karakter); `app_version`, `platform`, dan `metadata`
opsional. Jenis yang didukung: `bug`, `error`, `crash`, `feature_request`, `security`,
`performance`, dan `other`. Jangan sertakan token, data pribadi, atau isi database
pengguna dalam laporan.

Halaman **Pengaturan → Laporkan masalah** dan **Lainnya → Laporkan masalah** sudah
tersedia untuk pengguna. Kode aplikasi juga dapat memakai `submitReport` dari
`src/api/report-api.js`. Contoh:

```js
await submitReport({
  type: 'bug',
  title: 'Gagal membuka halaman',
  description: 'Jelaskan langkah yang menyebabkan masalah.',
  metadata: { route: location.pathname }
})
```

Fungsi membuat kunci permintaan unik, mengisi versi/platform, lalu memanggil backend
QuranKu. Formulir meminta persetujuan sebelum meneruskan laporan. Laporan crash otomatis
tidak diaktifkan; pengguna mengirim laporan secara sadar melalui formulir.

## 4. Papan kebaikan
Ikuti [INFAQ.md](INFAQ.md): isi secret infaq dan daftarkan webhook. Tabel D1 dibuat otomatis. Binding D1 `DB` sudah ada di `wrangler.toml`.

## 5. Uji setelah deploy
| Uji | Cara |
|---|---|
| Aplikasi tampil | Buka https://quran.cgs.my.id — harus tampil beranda QuranKu, bukan "Hello world" |
| PWA dapat dipasang | Chrome Android → menu → "Instal aplikasi" |
| Service worker | DevTools → Application → Service Workers: `sw.js` *activated* |
| Offline | Buka beberapa surah, aktifkan mode pesawat, muat ulang |
| Header keamanan | `curl -I https://quran.cgs.my.id/` menampilkan `content-security-policy` |
| Asset links | `curl https://quran.cgs.my.id/.well-known/assetlinks.json` |
| Proxy API | `curl https://quran.cgs.my.id/api/quran/surat` mengembalikan 114 surah |
| Endpoint laporan | `POST /api/report` menolak laporan yang tidak valid; secret upstream tidak pernah dikirim ke klien |
| Papan kebaikan | `curl https://quran.cgs.my.id/api/donors` mengembalikan JSON |
| Kebijakan privasi | https://quran.cgs.my.id/privacy.html |

## 6. Hubungkan dengan Android
Setelah memiliki sidik jari SHA-256 kunci signing (lihat [ANDROID.md](ANDROID.md)), isi `public/.well-known/assetlinks.json`, push ke `main`, dan tunggu deploy selesai sebelum menguji APK.

## Batas free tier
- Permintaan aset statis: gratis dan tidak dibatasi.
- Worker (`/api/*` saja): 100.000 permintaan/hari.
- D1: 5 GB, 5 juta baris dibaca/hari.

Tidak ada layanan berbayar yang diaktifkan oleh proyek ini.
