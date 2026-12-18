# Infaq untuk pengembang

Infaq adalah donasi sukarela; tidak ada barang, fitur, atau konten yang dijual. Alur dimulai di halaman aplikasi
sendiri (`/infaq`). Pembayaran diproses **CGS Pay** (`https://pay.cgs.my.id`); dana diterima oleh
Aep (WNR Code) selaku pengelola QuranKu — CGS Pay hanya memproses pembayaran dan bukan penerima dana.

**Mode QRIS (default).** Bila CGS melaporkan `qris` aktif, halaman menampilkan **popup dari bawah**
(gaya lembar Android) berisi kartu QRIS bergaya QuranKu (krem–zamrud–emas dengan ornamen bintang
delapan): header ikon + *QuranKu* + pil *AI-Quran Digital*, badge *BRIDGE CGS PAY*, judul, bingkai ganda
emas–zamrud, QR dengan **logo QRIS di tengah**, nominal, tombol **Unduh QRIS**, *Periksa status*, dan
*Tutup*, plus footer `pay.cgs.my.id`. Popup ditutup → kartu ringkas *Pembayaran belum selesai* dengan
tombol **Buka QRIS**. **Tidak ada pengalihan halaman** untuk jalur ini. Metode lain (bila akun CGS punya)
dipilih lewat baris ringkas **Metode pembayaran** → tombol **Ubah** membuka **popup dari bawah**
(*Pilih metode pembayaran*) berisi daftar resmi CGS Pay — daftar tidak lagi terbuka di halaman dan
tidak dikunci ke QRIS.

- **Satu templat, dua kegunaan.** `src/components/qris-card.js` membangun kartu sebagai SVG 1080×1620
  (`qrisCardSvg`). Popup menampilkan SVG itu apa adanya; **Unduh QRIS** merasterisasinya (`qrisCardPng`,
  skala 2× → 2160×3240) sehingga hasil unduhan **sama persis** dengan yang dilihat donatur — header, logo
  QRIS, nominal, ajakan *SCAN UNTUK INFAQ / BAYAR*, footer, dan ornamen ikut tercetak.
- **QR harus persis.** `qr_string` dari CGS dipakai apa adanya; tes `QR: isi kode sama persis dengan
  qr_string CGS` merasterisasi matriks QR dan mendekodenya kembali (jsQR) untuk memastikan isinya sama
  karakter per karakter, pada level koreksi galat M maupun H. Tes `kartu QRIS: …` memastikan jumlah modul
  gelap di kartu sama dengan matriks `qr_string` tersebut.
- Logo QRIS di tengah hanya lapisan tampilan (bukan bagian kode); karena itu QR dirender dengan
  koreksi galat **H** (~30%) sehingga tetap terbaca. Logo & ikon disisipkan sebagai data URI karena SVG
  yang dirasterisasi lewat `<img>` tidak memuat berkas eksternal.
- **Unduh QRIS.** Di Android file masuk Galeri (`Pictures/QuranKu`) lewat `downloadImage`, di peramban
  menjadi unduhan biasa; nama berkas `qris-quranku-<nominal>.png`.

**Instruksi pembayaran selalu berupa popup.** Semua langkah tampil sebagai lembar dari bawah yang sama
dengan kartu QRIS — *Menunggu pembayaran*, *Lanjutkan pembayaran* (metode virtual account/transfer yang
membutuhkan halaman CGS), *Menyiapkan pembayaran*, *Infaq diterima*, dan *Pembayaran tidak selesai*.
Tidak ada kartu status di halaman sama sekali: setelah popup ditutup, tombol bayar berubah menjadi
**Lanjutkan pembayaran** dan menekannya membuka lagi popup yang sama (QRIS, halaman CGS, atau menunggu).

**Pembayaran tetap di halaman QuranKu.** Respons create CGS membawa
`payment_instructions.qr_string`; Worker menyimpannya (`cgs_payment_attempts.qr_string`) dan halaman
menggambar QR itu sendiri dengan `qrcode-generator` (di perangkat, tanpa permintaan jaringan). Donatur
memindai QR, halaman memantau `GET /api/cgs/infaq/status` sampai `PAID`. **Halaman checkout CGS hanya
dibuka bila metode tidak menghasilkan QR** (mis. handoff `checkout.xendit.co`/`app.midtrans.com`); CGS
melarang checkout-nya ditanam di `iframe`, jadi tidak ada iframe sama sekali. Bila CGS tidak memberi QR
maupun halaman checkout yang sah, create ditolak `502 checkout_unavailable` — URL provider (Trakteer,
Xendit, Midtrans) tidak pernah dibuka langsung dari QuranKu.

**Metode pembayaran tidak dikunci ke QRIS.** Halaman mengisi daftar metode dari `GET /api/cgs/methods`
(Worker meneruskan `GET https://pay.cgs.my.id/api/v1/payment-methods`, di-cache 5 menit di tabel `meta`).
Bila daftar kosong/gagal dibaca, halaman menampilkan kartu *“metode pembayaran sedang tidak tersedia”*
berisi tombol **Coba lagi**; ID metode tidak pernah dikarang, dan tombol Infaq tetap memberi pesan jelas
(akad tetap boleh dibaca). Daftar dimuat ulang otomatis saat halaman kembali aktif. Sebagian metode belum
punya QR inline sehingga sesi dapat ditolak `trakteer_checkout_unavailable`; halaman lalu memuat ulang
daftar dan meminta donatur memilih metode lain — bukan mengalihkan ke halaman penyedia.

**Kolom nama (opsional).** CGS tidak punya medan nama donatur, jadi nama diketik di aplikasi (maks 60
karakter), disimpan di `cgs_payment_attempts.donor_name`, dan hanya dipakai sebagai catatan pengelola —
ia juga menjadi bagian `description` CGS (`Infaq QuranKu — <nama>`) agar mudah dicocokkan saat rekonsiliasi.
Papan Kebaikan tetap menampilkan doa tanpa nama; nama donatur tidak pernah dikembalikan ke peramban.

## Alur (CGS Pay)

1. Donatur menyetujui akad (cukup sekali per versi teks), memilih nominal (10.000 / 25.000 / 50.000 / 100.000 atau
   isian sendiri, 1.000–10.000.000) dan menulis doa/ucapan (opsional, maks 280 karakter).
2. Aplikasi memanggil `POST /api/cgs/infaq/create`. Worker memegang `CGS_APP_API_KEY`, membuat pembayaran di
   `https://pay.cgs.my.id/api/v1/payments/create` (`payment_method: <id dari daftar metode>`,
   `idempotency-key: quranku-<attempt_id>`, `external_reference: QK-<32 hex>`), menyimpan baris di
   `cgs_payment_attempts`, lalu mengembalikan `checkout_url`.
3. **Bila CGS memberi QR** (`payment_instructions.qr_string`): QR ditampilkan sebagai popup kartu QRIS
   (lihat bagian kartu di atas). Pengguna tidak berpindah halaman; `pending` (termasuk QR) disimpan di
   `localStorage` agar bisa dibuka lagi setelah aplikasi ditutup.
   **Bila CGS masih menyiapkan sesi** (HTTP `202`, atau `provider_checkout_ready:false` tanpa instruksi):
   Worker menyimpan `payment_id` lalu menjawab `202`; halaman menampilkan popup *Menyiapkan pembayaran* dan
   meminta `GET /api/cgs/infaq/status` sampai QR/halaman checkout tersedia.
   **Bila tidak ada QR**: tombol *Buka halaman pembayaran* membuka `checkout_url` CGS — **Custom Tab** di APK,
   **tab baru** di peramban/PWA/TWA (jendela aplikasi tidak berpindah origin). Bila peramban memblokir tab
   baru, muncul lembar berisi tautan yang bisa diketuk. **Tidak pernah `iframe`** — CGS menolak dibingkai.
   `return_url` = `https://quran.cgs.my.id/infaq?cgs_attempt=<id>`.

   | Klien | Perilaku tombol *Buka halaman pembayaran* |
   |---|---|
   | APK Capacitor (Play Store) | `Browser.open` → **Chrome Custom Tab** di atas aplikasi; WebView aplikasi tidak berpindah. Gagal → lembar tautan manual. |
   | Chrome/PWA di Android | Tab baru (Chrome), aplikasi tetap terbuka. |
   | TWA (`bubblewrap`) | `window.open(_blank)` dari dalam TWA dibuka Chrome sebagai **Custom Tab**; jendela TWA tidak dinavigasi ke `pay.cgs.my.id` (kalau dinavigasi, TWA kehilangan status *trusted* dan menampilkan address bar). |
   | Peramban desktop | Tab baru. |
4. Kembali dari penyedia (App Link `/infaq` atau halaman dimuat ulang) → aplikasi memeriksa
   `GET /api/cgs/infaq/status?attempt_id=…` sampai `PAID` / `EXPIRED` / `FAILED`. Upaya yang belum selesai juga
   disimpan di `localStorage` (`quranku:cgs-pending`, 30 menit) supaya bisa dilanjutkan.
5. `PAID` hanya ditetapkan oleh callback `POST /api/cgs/webhook` yang tanda tangannya terverifikasi. Aplikasi tidak
   pernah menandai lunas dari halaman penyedia, parameter URL, atau pengakuan pengguna.

| Endpoint | Arah | Kegunaan |
|---|---|---|
| `GET /api/cgs/methods` | aplikasi → Worker | daftar metode aktif dari CGS (`id`, `label`, batas nominal); tanpa rahasia |
| `POST /api/cgs/infaq/create` | aplikasi → Worker | membuat upaya bayar; `payment_method` wajib; idempoten per `client_request_key` (16–128 karakter `[A-Za-z0-9_-]`) |
| `GET /api/cgs/infaq/status` | aplikasi → Worker | status publik + QR inline (`qr`) selama `PENDING`; tanpa nama, pesan, atau rahasia |
| `POST /api/cgs/webhook` | CGS → Worker | callback `payment.paid`, HMAC `X-CGS-Signature` |

`checkout_url` hanya diterima bila `origin === https://pay.cgs.my.id` dan `pathname` diawali `/checkout/`. Nominal
maksimum 10.000.000. Pembuatan pembayaran dibatasi **12 upaya per IP per 10 menit** (percobaan ulang dengan kunci idempotensi yang sama tidak dihitung) dan **120 per jam** (sidik jari IP
disimpan, alamat IP mentah tidak); lebih dari itu dijawab `429 rate_limited`. Pembulatan (`rounding: "up"`) hanya dikirim setelah pengguna menyetujui, dan nominal akhir
ditampilkan sebelum halaman pembayaran dibuka.

### Verifikasi callback

- Header wajib: `X-CGS-Event-Id`, `X-CGS-Timestamp` (10 digit),
  `X-CGS-Signature: sha256=<64 hex>`.
- Tanda tangan = `HMAC-SHA256(CGS_WH_SECRET, timestamp + "." + body mentah)`, dihitung dari **byte** body sebelum
  `JSON.parse`, dibandingkan waktu-konstan (`functions/lib/cgs.js`).
- **Spesifikasi resmi (dikonfirmasi pengembang CGS Pay, 2026-12).** Kunci = **seluruh nilai `whSecret` sebagai teks
  UTF-8** (termasuk prefix `cgs_whsec_`, jangan di-decode). Pesan = `timestamp + "." + body` dengan body persis
  seperti byte yang dikirim. Digest = **HMAC-SHA256, 64 hex lowercase**, header `X-CGS-Signature: sha256=<hex>`.
  Timestamp = Unix detik (10 digit) yang dibuat saat pengiriman. Header lain: `X-CGS-Event-Id`
  (`cgs_test_evt_<uuid>` / `cgs_pevt_<uuid>`) dan `X-CGS-Delivery-Id`.
- **Toleransi yang masih diterima** (semuanya tetap menuntut `whSecret`): digest hex tanpa prefix `sha256=`, base64,
  prefix `v1=`, stempel waktu 13 digit (milidetik), serta `CGS_WH_SECRET` dengan spasi/kutip di tepi. Tanda tangan
  atas **body saja ditolak** — timestamp wajib ikut ditandatangani agar tidak bisa dipasangkan dengan waktu baru.
- **Jendela umur pesan 12 jam — kebijakan penerima QuranKu**, bukan karena CGS mengirim ulang tanda tangan lama
  (CGS membuat ulang timestamp & tanda tangan pada setiap percobaan). 12 jam dipilih agar antrean yang tertunda
  tetap diproses, sekaligus membatasi replay. Ini **tidak** menjelaskan `invalid_signature`: timestamp kedaluwarsa
  ditolak sebagai `stale_timestamp`, sedangkan `invalid_signature` berarti hasil HMAC tidak cocok — biasanya karena
  nilai `whSecret` di Worker berbeda dari yang tersimpan di CGS.
- **Kode status menjawab sebabnya** (terlihat di kolom “HTTP terakhir” pada Relai): `401` = HMAC tidak cocok
  (nilai `CGS_WH_SECRET` berbeda), `408` = stempel waktu kedaluwarsa, `425` = jam terlalu maju, `400` = format
  stempel salah, `503` = `CGS_WH_SECRET` belum diisi. Semua non-2xx tetap memicu retry.
- Bila tetap `401`, `/api/cgs/diag` menampilkan `sig_header`, `sig_len`, `sig_form`, `scheme` (`strict` = jalur sesuai
  spesifikasi CGS), dan `webhook_secret` (`whsec_prefix`, `api_key_prefix`, `untrimmed`, `long_enough`, `fingerprint`).
  `fingerprint` = 8 karakter pertama `HMAC-SHA256(whSecret, "quranku-cgs-webhook")`; kirim nilai itu ke operator CGS
  untuk dihitung ulang dari secret tersimpan mereka. Cocok/tidaknya terbukti tanpa pernah mengirim rahasia.
- Event harus `payment.paid` dengan `data.status === "PAID"`; `payment_id`, `order_id`, `external_reference`,
  `amount`, dan `currency` harus cocok dengan baris D1.
- **ID pembayaran dibaca dari `data.payment_id`** (bentuk di dokumentasi CGS), dengan `paymentId`/`id` hanya sebagai
  bentuk lama. `order_id` opsional untuk pencocokan bila penyedia tidak mengirimnya.
- Upaya yang terlanjur ditutup lokal (`EXPIRED`/`FAILED`, mis. karena callback sebelumnya ditolak) **tetap dilunasi**
  bila callback bertanda tangan dengan identitas yang cocok datang — uang sudah masuk, jadi status tidak boleh
  menggantung. Kejadian ini dicatat sebagai `cgs:last_reconcile` dan tampil di `/api/cgs/diag`.
- **Umur pesan sampai 30 hari.** Relay mengirim ulang dengan header asli, jadi tanda tangan bisa berumur jam-an;
  pesan seperti itu tetap diproses (HMAC tidak bisa dipalsukan dan setiap event dideduplikasi lewat
  `cgs_webhook_events`). Yang ditolak hanya jam yang terlalu maju (>5 menit) atau pesan lebih tua dari 30 hari —
  kebijakan 5 menit sebelumnya membuat setiap retry berakhir `401 stale_timestamp` lalu Dead Letter.
- `event.id` di body yang berbeda dari `X-CGS-Event-Id` hanya **dicatat** (`id_mismatch` di `/api/cgs/diag`), tidak
  lagi menolak kiriman — keamanan bertumpu pada tanda tangan.
- Nilai dibaca toleran: `status`/`currency` dibandingkan tanpa peduli huruf besar-kecil, `amount` boleh berbentuk
  teks, dan upaya dicari lewat `external_reference` → `cgs_payment_id` → `order_id` (termasuk dari `metadata`).
- `event: "webhook.test"` (tombol **Tes webhook** di dasbor CGS) dijawab **200** dengan
  `{ ok: true, event: "webhook.test", challenge: <dari body> }` dan **tidak** menyentuh donasi/upaya apa pun.
  Event lain dijawab `400` agar CGS berhenti mencoba.
- Satu `DB.batch()` atomik: tandai lunas + catat `cgs_webhook_events` (+ donasi bila ingest diaktifkan).
- Jawaban **200** `{ ok: true, status: "PAID" }` (kiriman ulang ditandai `duplicate: true`) supaya Relay berhenti
  mengulang; jawaban non-2xx hanya untuk kegagalan yang memang perlu diulang.
- Setiap penolakan mencatat `reason` (dan nama field `data` bila bentuknya tak dikenal) di `cgs:last_webhook`,
  sehingga `/api/cgs/diag` bisa menjawab "kenapa Relay mengulang" tanpa membuka log.

### Notifikasi "infaq diterima" (APK Android & Web)

Konfirmasi hanya dikirim setelah server memastikan status `PAID` dari callback bertanda tangan CGS —
bukan dari halaman penyedia yang ditutup pengguna.

- **APK Android (Capacitor):** notifikasi sistem lokal (`@capacitor/local-notifications`) pada kanal
  `infaq`. Izin `POST_NOTIFICATIONS` diminta saat tombol bayar ditekan, bukan tiba-tiba.
- **Web/PWA:** notifikasi sistem lewat Service Worker (`sw.js`, `notificationclick` membuka `/infaq`).
  Bila izin belum/tidak diberikan, pesan singkat di dalam aplikasi tetap muncul.
- **Ketuk notifikasi** → langsung ke **Papan Kebaikan** (`/infaq?papan=1`, bagian "Mutiara Doa &
  Ucapan"): doa/ucapan para donatur. Di APK, ketukan dibuka di dalam aplikasi (`localNotificationActionPerformed`),
  bukan tab baru; di web dibuka Service Worker lewat `notificationclick`.
- **Selalu:** catatan permanen di Kotak Masuk aplikasi (`/infaq`), satu entri per upaya bayar.
- **Hanya untuk donatur yang bersangkutan, tanpa login.** Penentunya bukan akun, melainkan *upaya
  pembayaran* yang dibuat perangkat itu sendiri: server mengembalikan `attempt_id` acak, perangkat
  menyimpannya di `localStorage`, dan status hanya bisa ditanyakan dengan ID itu. Notifikasi dibuat
  oleh perangkat tersebut setelah statusnya `PAID` — tidak ada siaran ke pengguna lain dan tidak ada
  daftar penerima di server, jadi tidak perlu login sama sekali.
- Kunci dedupe `quranku:paid-notified:v1` memastikan satu upaya bayar tidak pernah menghasilkan dua
  notifikasi, walaupun pemeriksaan status berjalan berkali-kali (polling, kembali dari aplikasi bank,
  atau rekonsiliasi).
- Kedatangan notifikasi saat aplikasi **tertutup total** memerlukan push server (FCM untuk APK,
  Web Push/VAPID untuk web). Itu langkah terpisah dan tidak dipakai sekarang: notifikasi dikirim
  saat pemeriksaan status berjalan, yaitu ketika aplikasi terbuka atau kembali ke depan.

### Rotasi whSecret aman (fitur CGS, 2026-12)

Dashboard CGS menyediakan rotasi bertahap supaya callback tidak terputus:

1. **Aplikasi → Safe whSecret rotation → Terbitkan kandidat baru.** Nilai `cgs_whsec_…` hanya tampil
   sekali dan tidak bisa dilihat lagi.
2. Di Cloudflare, tambahkan **Secret** `CGS_WH_SECRET_NEXT` = nilai kandidat itu. Worker memverifikasi
   dengan `CGS_WH_SECRET` **dan** `CGS_WH_SECRET_NEXT`, sehingga "Tes kandidat whSecret" harus lolos
   (webhook.test bertanda tangan kandidat dijawab `200`).
3. Konfirmasi rotasi di dashboard, lalu tukar nilainya: kandidat → `CGS_WH_SECRET`, nilai lama →
   `CGS_WH_SECRET_PREVIOUS` (tetap diterima selama masa transisi).
4. Setelah semua delivery stabil, hapus `CGS_WH_SECRET_PREVIOUS` dan `CGS_WH_SECRET_NEXT`.

`GET /api/cgs/diag?token=…` menampilkan `webhook_secrets[]` — satu entri per slot (`active`, `next`,
`previous`) dengan bentuk nilai dan `fingerprint` (8 karakter pertama `HMAC-SHA256(trim(whSecret),
"quranku-cgs-webhook")`). Cocokkan dengan **FINGERPRINT whSecret** di dashboard: bila fingerprint slot
`active` berbeda dari yang ditampilkan dashboard, berarti nilai yang terpasang di Worker memang bukan
secret aplikasi itu — inilah penyebab `401 invalid_signature`. `last_webhook.secret_slot` menyebut slot
mana yang dipakai callback terakhir.

> API key backend punya alur serupa (key pengganti + `POST /api/v1/credentials/confirm-rotation`).
> Key lama tetap valid sampai konfirmasi itu sukses; simpan key baru sebagai secret Cloudflare
> (mis. `CGS_APP_API_KEY`) lalu jalankan konfirmasi dari mesin tepercaya, bukan dari peramban.

### Transaksi sudah PAID di CGS tetapi aplikasi masih menunggu

Gejalanya: pembayaran sukses di CGS/Trakteer, Relay menandai delivery belum `DELIVERED`, dan halaman Infaq tetap
"Menunggu pembayaran". Penyebab yang pernah terjadi: receiver membaca `data.id` padahal CGS mengirim
`data.payment_id`, sehingga setiap callback dijawab `422 invalid_payment_data` dan Relay terus mengulang.

Status `PENDING`/Dead Letter di Relay **tidak lagi** membuat pembayaran menggantung. Ada dua lapis pemulihan yang
tidak memerlukan pembayaran ulang:

| Lapis | Kapan | Cara kerja |
| --- | --- | --- |
| Otomatis (cron) | tiap 5 menit | Worker menanyakan `GET /api/v1/payments/{payment_id}` untuk upaya terbaru yang belum lunas (≤48 jam) lalu melunasi yang identitas **dan** nominalnya cocok |
| Saat pengguna menekan **Periksa status** | kapan saja | aplikasi memanggil `GET /api/cgs/infaq/status?…&sync=1` sehingga server menanyakan upaya itu ke penyedia; polling latar belakang tidak memanggil CGS |
| Manual | saat menangani keluhan | `GET /api/cgs/reconcile?token=…&limit=10` menyapu sekaligus dan mengembalikan `{checked, paid, failed, results}` |

Pemulihan langkah demi langkah:

1. Pastikan Worker terbaru sudah ter-deploy: `GET https://quran.cgs.my.id/api/cgs/webhook` → `405` dengan
   `build` yang sama seperti `/api/cgs/methods`.
2. `GET /api/cgs/reconcile?token=…` — bila `paid ≥ 1`, status di aplikasi langsung berubah menjadi lunas tanpa
   menyentuh Relay. `results` menyebut `reason` tiap upaya (mis. `payment_mismatch`, `unreachable`).
3. Bila ingin Relay bersih juga: di dasbor CGS → **Relay**, tekan **Replay** — atau minta admin CGS memanggil
   `POST /api/v1/webhooks/replay` dengan `delivery_id`. Balasan harus `200` (duplikat juga `200` dengan
   `duplicate: true`) dan status delivery menjadi `DELIVERED`. Status percobaan per delivery bisa dibaca lewat
   `GET /api/v1/admin/webhook-deliveries` (butuh autentikasi admin CGS); body respons QuranKu tidak disimpan relay.
   Kebijakan retry CGS: maksimal **10 percobaan** (jeda ±1, 2, 4, 8, 16, 32, 64, 128, 256 menit) lalu status `DEAD`.
4. `GET /api/cgs/diag?token=…` → `last_webhook` menunjukkan `status`/`reason`/`age` panggilan terakhir, dan
   `last_reconcile` menampilkan pelunasan lewat jalur mana (`source: "provider-api"`).
5. Selisih nominal (mis. diminta Rp1.500, dibayar Rp2.000) adalah pembulatan QRIS yang disetujui pengguna.
   Aturannya (`amountRelation` di `functions/lib/cgs.js`): dibayar = nominal tersimpan/permintaan → lunas; dibayar
   **lebih besar sampai Rp1.000** → pembulatan, tetap dilunasi dan dicatat di `cgs:last_rounding`; dibayar lebih
   kecil atau selisih lebih dari Rp1.000 → `amount_mismatch`/`payment_mismatch` (409).

## Yang perlu Anda atur

Cloudflare → Worker `quran-cgs` → Settings → Variables and Secrets (jenis **Secret**):

| Secret | Wajib | Isi |
|---|---|---|
| `CGS_APP_API_KEY` | ya | API key aplikasi CGS (`cgs_live_…`) |
| `CGS_WH_SECRET` | ya | Webhook secret CGS (`cgs_whsec_…`) |
| `CGS_DONATION_INGEST` | var (`wrangler.toml`) | `on` = donasi CGS ikut dicatat ke Papan Kebaikan (aktif sejak keputusan 2026-11; lihat "Transisi") |
| `CGS_DIAG_TOKEN` | opsional | token `GET /api/cgs/diag` dan `GET /api/cgs/reconcile`; bila kosong dipakai `TRAKTEER_WEBHOOK_TOKEN` |

```bash
npx wrangler secret put CGS_APP_API_KEY
npx wrangler secret put CGS_WH_SECRET
```

`CGS_DONATION_INGEST` **bukan** rahasia, jadi nilainya ada di `wrangler.toml` (`[vars]`) dan ikut ter-deploy.
Bila di dasbor Cloudflare pernah dibuat **secret** dengan nama yang sama, hapus secret itu lebih dulu — Cloudflare
menolak dua binding bernama sama. Setelah deploy, `/api/cgs/diag` harus menampilkan `donation_ingest: true`.

Lalu:

- Di dasbor CGS, set URL webhook aplikasi QuranKu ke `https://quran.cgs.my.id/api/cgs/webhook`.
- Tabel `cgs_payment_attempts` dan `cgs_webhook_events` dibuat otomatis oleh `ensureSchema`
  (padanannya: `migrations/0003_cgs_payments.sql`). Tabel `donations` tidak berubah.
- Untuk pengembangan lokal, isi `.dev.vars` (jangan di-commit) dengan kunci yang sama.
- Rahasia tidak boleh masuk ke bundel Vite, `localStorage`, APK, `wrangler.toml`, atau log.

### Transisi: jangan menghitung uang dua kali

Penyedia di balik CGS saat ini masih Trakteer, sehingga satu pembayaran dapat muncul di callback CGS **dan** di
webhook/Public API Trakteer dengan ID berbeda. Selama `CGS_APP_API_KEY` terpasang:

- `POST /api/trakteer-webhook` dijawab `{ ok: true, skipped: "cgs_mode" }` tanpa menulis donasi;
- cron `syncSupports` (Public API Trakteer) tidak dijalankan;
- callback CGS menyalin donasi ke tabel `donations` selama `CGS_DONATION_INGEST=on` — **aktif** di
  `wrangler.toml` sejak keputusan 2026-11, jadi Papan Kebaikan hidup dari CGS.

Dengan begitu papan tetap bertambah dan doa yang ditulis donatur di formulir ikut tampil (nama disimpan sebagai
catatan pengelola, papan tetap menampilkan "Hamba Allah"). Tidak ada baris ganda karena dua pengaman Trakteer di
atas mati selama `CGS_APP_API_KEY` terpasang. **Saat rollback**, hapus juga `CGS_DONATION_INGEST` (lihat
"Rollback ke Trakteer") — kalau tidak, jalur lama dan CGS bisa mencatat donasi yang sama.

### Uji perangkat (wajib sebelum rilis)

Emulator tidak mewakili Chrome sungguhan. Checklist 22 langkah (PWA, tab baru, Custom Tab APK, kembali lewat
App Link, lunas, Papan Kebaikan, kasus tepi) ada di [`docs/UJI-INFAQ-ANDROID.md`](UJI-INFAQ-ANDROID.md).

### Diagnosa cepat

Halaman hanya menampilkan toast singkat; kode & detailnya ikut ditulis di pesan, mis.
`Pembayaran belum dapat dibuat (invalid_cgs_checkout_url: checkout.example.com)`.
Untuk gambaran lengkap tanpa membuka log:

```
GET https://quran.cgs.my.id/api/cgs/diag?token=<CGS_DIAG_TOKEN atau TRAKTEER_WEBHOOK_TOKEN>
```

Isinya: status secret (tanpa nilainya), galat CGS terakhir (kode, HTTP, medan yang bermasalah),
**daftar metode pembayaran yang aktif** menurut `GET /api/v1/payment-methods`, serta 5 upaya
terakhir (status, nominal, kesiapan checkout — tanpa pesan/IP/nama). Tanpa token yang cocok,
endpoint menjawab 404 sehingga tidak menambah permukaan serangan.

Galat yang paling sering muncul:

| Kode | Arti | Tindakan |
|---|---|---|
| `checkout_unavailable` | CGS tidak memberi QR inline **dan** `checkout_url` bukan halaman CGS (mis. halaman Trakteer) | Lihat `detail` (host yang dikirim CGS); pastikan metode tersebut memang menampilkan QR atau handoff gateway resmi. |
| `invalid_cgs_response` | Bentuk respons create tidak terbaca; `detail` menyebut medannya (`payment_id`, `status`, `currency`, `amount`) | Bandingkan dengan dokumentasi/metode CGS terbaru; normalisasi ada di `normalizeCreateResponse`. |
| `unsupported_payment_method` | Metode yang dipilih tidak ada di `GET /api/v1/payment-methods` | Halaman memuat ulang daftar metode; cek `methods` di endpoint diagnosa lalu aktifkan metodenya di CGS. |
| `payment_method_required` | Permintaan create tanpa `payment_method` | Halaman memilih dari daftar; jangan pernah mengirim tebakan. |
| `trakteer_checkout_unavailable` | Sesi tidak menghasilkan QR inline atau URL gateway yang diizinkan | Halaman memuat ulang daftar metode dan meminta donatur memilih metode lain; jangan mengalihkan ke URL penyedia. |
| `amount_below_minimum` / `amount_above_maximum` | Nominal di luar `min_price`/`max_price` metode | Halaman menampilkan batas metode yang dipilih. |
| `external_reference_conflict` | `external_reference` sudah dipakai aplikasi lain | Upaya baru memakai rujukan baru; tekan tombol infaq sekali lagi. |
| `amount_requires_rounding` | Nominal tidak sesuai satuan provider | Dialog pembulatan muncul; setujui untuk memakai nominal akhir. |

### Webhook menjawab 404 (atau "Tes webhook" gagal)

`not_found` berasal dari router Worker: artinya permintaan **tidak cocok dengan rute mana pun**. Urutan
pemeriksaan (10 detik, tanpa membuka log):

1. Buka `https://quran.cgs.my.id/api/cgs/webhook` di peramban. Harus muncul **JSON 405** berisi
   `endpoint: "cgs_webhook"`, `allow: "POST"`, dan `build`. Kalau yang muncul `not_found`, berarti domain itu
   **tidak dilayani build terbaru** (atau Worker lain memegang domain tersebut) — periksa Custom Domain/Route
   `quran.cgs.my.id` di dashboard Cloudflare dan deploy ulang Worker `quran-cgs`.
2. Bandingkan `build` dengan `build` pada `https://quran.cgs.my.id/api/cgs/methods` (endpoint publik).
   Keduanya harus sama dan sesuai commit terakhir.
3. Jalankan ulang **Tes webhook**, lalu buka `/api/cgs/diag?token=…` → `last_webhook`. Bila `null`, tidak ada
   permintaan yang mencapai handler (masalah rute/domain/deploy). Bila `{"status":401,"signed":true}`, rute OK
   tetapi secret salah → periksa `CGS_WH_SECRET` (pakai nilai `whSecret` apa adanya, termasuk prefix).
4. `405`/`204` pada langkah 1 bukan error: rute ada dan menunggu `POST`. `HEAD` dijawab `204` dengan header
   `x-cgs-endpoint` dan `x-cgs-build`.

Rute yang diterima: `POST /api/cgs/webhook` (utama), alias `POST /api/webhooks/cgs` dan `POST /api/cgs/webhooks`.
`PUT`/`PATCH` bertanda tangan juga diproses, sehingga salah metode tidak menjadi 404 yang membingungkan.

### Rollback ke Trakteer

Hapus secret `CGS_APP_API_KEY` **dan** baris `CGS_DONATION_INGEST` di `wrangler.toml` (selama kunci CGS tidak ada,
webhook Trakteer dan cron `syncSupports` hidup lagi — dengan ingest masih `on` satu donasi bisa tercatat dua kali).
Konfigurasi yang belum lengkap akan terlihat sebagai
`503 not_configured` pada `/api/cgs/infaq/create`. Rute `/api/infaq/*` dan `POST /api/trakteer-webhook` tetap ada
dan aktif kembali otomatis, sehingga rollback tidak perlu deploy ulang.

## Cara lama (Trakteer) — hanya untuk rollback

Kode jalur lama (`/api/infaq/*`, `POST /api/trakteer-webhook`, cron `syncSupports`) tetap ada tetapi tidak dipakai
halaman `/infaq` lagi. Kode-kode ini hanya berguna bila CGS dikembalikan sementara.

| | Webhook | Public API |
|---|---|---|
| Arah | Trakteer → Worker (`POST /api/trakteer-webhook`) | Worker → Trakteer (`GET /supports`) |
| Kapan | Seketika saat ada dukungan baru | Saat donatur menunggu (dibatasi) dan tiap 15 menit lewat cron |
| Secret | `TRAKTEER_WEBHOOK_TOKEN` | `TRAKTEER_API_KEY` |

Secret Trakteer (hanya bila memakai jalur lama): `TRAKTEER_WEBHOOK_TOKEN`, `TRAKTEER_API_KEY`, dan — khusus mode QRIS
langsung — `TRAKTEER_SESSION`, `TRAKTEER_CSRF_TOKEN`, `TRAKTEER_CREATOR_ID`, `TRAKTEER_UNIT_ID`,
`TRAKTEER_SUPPORTER_ID`, `TRAKTEER_PAY_PATH`. `INFAQ_UNIT_PRICE` di `wrangler.toml` harus sama dengan harga 1 unit
di akun Trakteer. Jangan mengaktifkan jalur lama bersamaan dengan CGS (lihat bagian transisi).

## Mode QRIS langsung: tidak resmi dan belum terverifikasi

Trakteer tidak menyediakan API resmi untuk membuat pembayaran. Mode ini meniru permintaan yang dikirim situs Trakteer
(`POST https://trakteer.id/pay/midtrans/qris`, lalu `/pay/xendit/qris` bila alamat pertama tidak ada) memakai sesi
sebuah akun pendukung. Bila jawabannya hanya berisi alamat halaman checkout, Worker mengambil halaman itu dan
mencari kode QRIS di dalamnya. Bentuk permintaan itu disusun dari
pengamatan, **belum pernah diuji terhadap Trakteer sungguhan**, dan bisa salah atau berubah kapan saja.

- Gunakan akun Trakteer **kedua** (akun pendukung), bukan akun kreator, untuk mengambil cookie dan CSRF token.
- Sesi kedaluwarsa; saat itu aplikasi otomatis kembali ke mode popup sampai secret diperbarui.
- Cara ini kemungkinan tidak sesuai ketentuan layanan Trakteer; akun bisa dibatasi.
- Hasil percobaan terakhir (status HTTP, nama kolom jawaban, tanpa rahasia) dapat dilihat:
  `curl -H "X-Webhook-Token: <token>" https://quran.cgs.my.id/api/infaq/diag`

Uji dengan satu transaksi nominal kecil sebelum mengandalkannya.

### Berganti metode & membatalkan

- Memilih metode lain di popup **Pilih metode** langsung meninggalkan upaya yang sedang berjalan (peringatan tampil
  di popup itu). Tombol infaq kembali normal dan menekannya membuat pembayaran **baru** dengan metode itu — QR/halaman
  metode lama tidak muncul lagi. Hal yang sama berlaku bila nominal diubah.
- Popup QRIS dan popup *Menunggu pembayaran* punya **Batalkan pembayaran & pilih metode lain** (teks bergaris bawah,
  bukan tombol utama). Membatalkan menghapus upaya lokal; pembayaran yang sudah terlanjur dilakukan tetap tercatat
  karena lunas hanya ditentukan callback CGS.
- Upaya hanya dilanjutkan ("Lanjutkan pembayaran") bila niat formulir masih sama: nominal awal dan metode yang sama.

## Papan Kebaikan (anonim)

`GET /api/donors`: hitungan kebaikan tercatat + jumlah doa, dan 30 doa/ucapan terbaru (hanya yang punya pesan).
Nama donatur dan nominal **tidak dikirim ke publik** demi menjaga keikhlasan & privasi; kolom `name`/`amount`
tetap disimpan di D1 untuk pencocokan niat infaq di sisi server. Transaksi uji (ID berawalan `test`) disembunyikan.
Pesan diambil dari `supporter_message` (webhook) dan `support_message` (Public API `/supports`); keduanya dibersihkan
(tanpa `<>`/karakter kontrol, maks. 280) dan di-escape saat ditampilkan. Field webhook lain (`supporter_avatar`,
`media`, `unit_icon`, `net_amount`) sengaja diabaikan: avatar = privasi, media = relevansi/keamanan, `net_amount` = keuangan internal.

### Tampilan bergulir

Dinding doa bergulir **pelan dari bawah ke atas, terus-menerus**, dan berhenti hanya bila diketuk (ketuk lagi untuk
melanjutkan; bisa juga dengan Enter/Spasi saat fokus). Teknis: dua salinan kartu dalam satu lintasan
(`.doa-track`) dengan animasi CSS `doa-scroll` linear `infinite` sebesar `-50%`, jadi sambungannya tanpa jeda;
`--doa-dur` dihitung dari jumlah doa (26–180 detik per putaran). Tidak ada timer JavaScript. Gulir hanya dipakai
bila ada **3 doa atau lebih** (kurang dari itu daftar statis agar tidak terlihat aneh), dan
`prefers-reduced-motion: reduce` mematikan gulir serta menyembunyikan salinan duplikat.

Tombol **muat ulang** (ikon panah di kepala kartu) memuat ulang papan tanpa menghapus data aplikasi — halaman Infaq
di APK tidak punya pull-to-refresh. Papan juga tidak dirender ulang bila isinya sama, sehingga posisi gulir dan
status jeda tidak hilang saat aplikasi dibuka kembali.

## Pembatasan

Pembuatan niat infaq dibatasi per alamat IP (disimpan sebagai hash) dan secara keseluruhan, untuk mencegah
penyalahgunaan. Pengguna yang terkena batas diminta menunggu beberapa menit.

## Pengujian

- `npm test` — logika webhook, sinkronisasi Public API, pencocokan, klaim ID transaksi (SQLite lokal).
- `tests/e2e/infaq.mjs` — alur di peramban terhadap `wrangler dev`; jawaban QRIS ditiru.
- Belum diuji: Trakteer sungguhan (webhook, Public API, QRIS langsung) dan D1 produksi.

## Halaman pembayaran langsung (pembaruan 1.3.6)

Popup sematan (`…/tip/embed/modal`) dihapus karena tetap menampilkan 404 di akun ini. Gantinya, halaman pembayaran
dibuka langsung dengan parameter `?quantity=N` sehingga jumlah unit di Trakteer sama dengan pilihan di aplikasi.
Konfirmasi tetap otomatis lewat webhook / Public API; pencocokan memakai nominal (dan nama bila ada beberapa infaq
bernominal sama yang sedang menunggu). Karena itu donatur tidak boleh mengubah jumlah unit di halaman pembayaran.

Halaman penyedia dilindungi pemeriksaan bot, sehingga **tidak dapat diuji otomatis** dari CI — mohon dicoba di HP.

Nominal minimal: **Rp1.000** (`INFAQ_UNIT_PRICE = "1000"`). Harga 1 unit di akun penyedia **harus** juga Rp1.000,
kalau tidak jumlah yang dibayar tidak akan cocok dengan yang dipilih di aplikasi.

## 1.3.8 — Infaq dalam popup (tanpa tab baru)

- Halaman Infaq kini menampilkan tombol **INFAQ** (teks, warna `#1A6275`, gambar unit, dan alamat `https://trakteer.id/lanteraku/tip` sama dengan kode sematan Trakteer). Ketuk → popup **INFAQ QURANKU** di atas halaman: pilih nominal → formulir Trakteer dimuat dalam bingkai (`iframe`) dengan `?quantity=N`.
- Tidak ada `window.open()`; halaman & posisi baca tidak berubah. Tombol kembali Android / Esc / X / ketuk latar menutup popup lebih dulu.
- Menutup popup **bukan** bukti bayar: status hanya berubah lewat webhook/sinkronisasi di server. Niat infaq tetap menunggu (30 menit) dan bisa dilanjutkan.
- Skrip `trbtn.min.js` tidak dimuat: ia memakai `document.writeln` (tidak aman dipanggil setelah halaman selesai dimuat pada SPA) dan hanya menghasilkan tautan biasa, tanpa mode popup. Tombol digambar sendiri dengan identitas yang sama.
- CSP: `frame-src` mengizinkan `trakteer.id` (+ subdomain, Midtrans, Xendit); `img-src` mengizinkan `mirror-uploads.trakteer.id`.
- **Belum teruji terhadap Trakteer asli** (sandbox tidak dapat menjangkau trakteer.id). Bila Trakteer mengirim `X-Frame-Options: SAMEORIGIN` / `frame-ancestors`, bingkai akan kosong; pengguna memakai bagian "Formulir tidak tampil atau kosong?" (tautan cadangan), atau aktifkan mode QRIS langsung (lihat di bawah) yang sepenuhnya di dalam aplikasi.

## 1.3.9 — Popup resmi Trakteer + papan donatur dengan ucapan

- Tombol **INFAQ** kini langsung membuka **popup sematan resmi Trakteer** di atas halaman (lapisan penuh berisi `iframe` ke `https://trakteer.id/v1/lanteraku/tip/embed/modal?embedId=0&ref=…`, protokol `embed.openModal` / `embed.modalClosed` seperti `trbtn-overlay.min.js`). Tanpa tab baru, tanpa `window.open`.
- Penyebab kegagalan sebelumnya: halaman tip biasa (`/lanteraku/tip`) menolak dibingkai ("menolak untuk terhubung"), dan jalur sematan lama tanpa `/v1` menampilkan 404. Jalur `/v1/…/tip/embed/modal` memuat formulir (diperiksa dari sisi server 2026-11-15); **tampilan di dalam aplikasi belum diuji pada perangkat nyata**.
- Isian nominal/nama di aplikasi dihapus; semuanya diisi di formulir Trakteer. API `/api/infaq/*` (niat/QRIS) tetap ada di server tetapi tidak lagi dipakai halaman.
- Papan donatur baru: ringkasan total, podium tiga besar, dan "Ucapan & doa donatur" berisi pesan (`supporter_message`) dari webhook. Kolom `donations.message` ditambahkan otomatis (`migrations/0002`). Pesan dibersihkan (tanpa `<>`/karakter kontrol, maks. 280) dan di-escape saat ditampilkan. Donasi lama tidak punya pesan.
- Menutup popup bukan bukti bayar: papan hanya dimuat ulang; data hanya dari webhook.
- CSP `frame-src https:` (penyedia pembayaran dapat berpindah ke gerbang pembayaran lain di dalam bingkai).
- Halaman **Lainnya** disegarkan: kartu identitas, kartu infaq, menu berbentuk ubin berwarna per kelompok.

## 1.3.10 — Akad infaq diperjelas

Halaman Infaq kini memuat kartu "Akad & tujuan infaq" sebelum tombol: pemberian sukarela (tabarru': hibah/sedekah), bukan jual beli/pinjaman/investasi, bukan zakat/wakaf, dana menjadi milik pengelola dan dipakai juga untuk kebutuhan pengelola, ada potongan penyedia pembayaran, papan donatur bukan imbalan, serta pernyataan akad. Teks disusun dari kaidah umum fikih hibah/sedekah; **belum ditinjau ustaz/ahli fikih** — sebaiknya ditinjau.

## 1.3.11 — Akad dalam popup, bantuan saat pembayaran diblokir

- Akad tidak lagi memenuhi halaman: INFAQ → popup "Akad & Tujuan Infaq" → "Bismillah, saya setuju & lanjut" → formulir pembayaran.
- Laporan pengguna: setelah memilih metode, langkah pembayaran "diblokir/blank" di dalam bingkai. Langkah itu sepenuhnya dikendalikan penyedia (halaman pembayarannya menolak dibingkai atau membuka jendela baru yang diblokir peramban) — tidak dapat diperbaiki dari aplikasi. Yang dilakukan: `Permissions-Policy: payment` kini mengizinkan penyedia, dan di lapisan formulir ada tautan "Buka halaman pembayaran" (halaman tip biasa, tab baru) sebagai jalan yang pasti berfungsi. **Belum diuji terhadap penyedia asli.**

## 1.3.12 — Popup formulir tanpa elemen penghalang

Tombol X milik aplikasi hanya tampil selama formulir memuat (formulir penyedia punya tombol tutup sendiri) dan pita "Pembayaran tidak muncul…" dihapus karena menutupi tombol penyedia. Laporan pengguna: yang terblokir di dalam bingkai hanya dompet digital (GoPay, ShopeePay); QRIS/VA berjalan. Catatan + tautan halaman pembayaran dipindah ke halaman Infaq.

## 1.3.13 — Teks berjalan di atas formulir

Pita tipis berisi teks berjalan (petunjuk bila pembayaran blank; ketuk untuk membuka halaman pembayaran) berada di atas bingkai formulir — bingkai dimulai di bawah pita sehingga tidak ada yang tertutup.

### Webhook 401 (1.3.13)

`401 unauthorized` saat "Send Webhook Test" berarti nilai secret `TRAKTEER_WEBHOOK_TOKEN` di Worker tidak sama dengan Webhook Token di dasbor Trakteer (bila secret belum ada, jawabannya 503 `not_configured`). Perbandingan kini mengabaikan spasi/baris baru/tanda kutip di tepi, dan jawaban 401 memuat `hint`. Perbaikan: Cloudflare → Workers → quran-cgs → Settings → Variables and Secrets → `TRAKTEER_WEBHOOK_TOKEN` = token dari Trakteer → Deploy. Setelah 3 kegagalan Trakteer mematikan webhook otomatis: aktifkan lagi.

## 1.4.34 — Papan Kebaikan anonim (tanpa nama & nominal)

- Papan donatur lama (podium tiga besar + daftar nominal per periode) diganti **Papan Kebaikan**: statistik **Kebaikan tercatat** (jumlah transaksi) dan **Doa & ucapan** (jumlah entri berpesan), lalu dinding “Mutiara Doa & Ucapan” berisi doa/ucapan terbaru dengan atribusi **Hamba Allah** + tanggal. Nominal dan nama tidak lagi diminta, disusun peringkat, atau ditampilkan.
- `mapSupport` kini memetakan `supporter_message` (webhook), `support_message` (Public API), atau `message`, sehingga doa dari jalur sinkronisasi tidak lagi hilang.
- Endpoint `/api/donors` hanya mengirim `totals.count`, `totals.doaCount`, dan 30 `doa { message, at }`. `periodStarts` dipertahankan agar uji periode WIB tetap berjalan, tetapi papan publik tidak lagi memakainya.
- Alasan: menjaga keikhlasan (tidak ada perlombaan nominal) dan privasi (nama donatur tidak tersimpan di cache/CDN publik), sesuai pilihan pemilik aplikasi.
- Teks akad, kebijakan privasi, README, STATUS, materi Play Store (Data Safety & deskripsi), dan halaman Tentang/Lainnya/Sumber Data diselaraskan dengan anonimitas ini.
- Kelas CSS dinding doa di-*scope* ke `.infaq-page` (`.doa-item`, `.doa-msg`, `.doa-meta`, `.doa-ayat`) agar tidak bentrok dengan komponen akordeon `.doa` di halaman Doa Harian.
- Uji regresi baru di `tests/unit.test.mjs` memastikan halaman/klien API tidak pernah merender `name`/`amount`/podium dan kelas `.doa-item` tetap di-scope ke `.infaq-page`.
- **Tangkapan layar Play Store `store/screenshots/14-infaq-papan.png` (dan `10-infaq.png`) masih versi lama** (papan donatur bernama & bernominal / isian nominal di aplikasi). Perlu dibuat ulang dengan `SHOTS_DIR=store/screenshots node tests/e2e/infaq.mjs` pada mesin yang punya peramban + `wrangler dev`.

## 1.4.35 — Animasi dinding doa (halus, bukan teks berjalan)

- Doa muncul bertahap saat papan dirender (`doa-in`: opacity + naik 8px, 0,5 dtk, jeda 55 ms per kartu, maksimal 6 kartu). Sekali jalan per render; tidak ada animasi berulang.
- Doa yang benar-benar baru sejak muat sebelumnya mendapat sorotan emas singkat (`doa-glow`, 2,4 dtk) lewat kelas `.is-new`. Sorotan hanya sekali: state `seenLatest` di halaman menyimpan waktu doa terbaru yang sudah pernah tampil. Muat pertama tidak menyorot apa pun.
- **Sengaja tidak memakai** marquee/teks berjalan atau auto-scroll: doa jadi sulit dibaca, terkesan seperti iklan, merebut kendali gulir dari pengguna, dan boros GPU/baterai di HP kelas bawah.
- `@media (prefers-reduced-motion: reduce)` mematikan kedua animasi. Test `tests/unit.test.mjs` menjaga agar blok dinding doa tidak pernah memakai `infinite`/`animation-play-state` dan aturan reduced-motion tetap ada.

## 1.4.36 — Telaah akad infaq (fikih & nada)

- **Penerima diperjelas.** Sebelumnya akad menyebut "pengelola QuranKu" saja — nama aplikasi, bukan pihak yang cakap menerima hibah. Kini: **Aep (WNR Code)** sebagai pengembang & pengelola resmi (hanya nama depan yang dimuat; nama lengkap sengaja tidak ditulis), dengan **Lanteraku** disebut terpisah sebagai *kanal pembayaran* (akun Trakteer) yang **tidak** menjadi penerima dana.
- **Qabul dinyatakan.** Ditambahkan: penerimaan terjadi karena tersedianya kanal pembayaran (*qabul fi'li*), bukan klaim sepihak.
- **Nafkah wajib diutamakan.** Tambahan sesuai hadis Ka'b bin Malik: sedekah sunnah tidak boleh dengan berutang atau mengurangi nafkah keluarga yang wajib.
- **Bukan zakat, fidyah, kafarah, atau nazar** — sebelumnya hanya zakat.
- **Tanpa imbalan & tanpa hak istimewa** dinyatakan eksplisit (menutup syubhat membeli pengaruh).
- **Pengembalian** untuk pembayaran ganda/salah nominal/kesalahan teknis: 7 hari.
- **Urutan ijab diperbaiki**: "menekan tombol INFAQ" → **"menekan 'Bismillah, saya setuju & lanjut'"**, sesuai tombol yang benar-benar ditekan.
- **Nada:** "Kami membuka kesempatan…" diganti "QuranKu tidak mewajibkan apa pun"; "kebutuhan hidup pengelolanya" → "penghidupan pengelola".
- Uji: `tests/unit.test.mjs` menjaga istilah kunci akad dan melarang frasa yang terkesan meminta; `tests/e2e/infaq.mjs` memeriksa hasil render sesungguhnya.
- Batas: disusun dari kaidah umum fikih muamalah, **belum ditinjau ustaz/ahli fikih**. Sebaiknya direview sebelum rilis besar.
- **Nama depan saja.** Penerima ditulis **Aep (WNR Code)** — nama orang lebih dulu, merek sebagai keterangan. Nama lengkap tidak dimuat. Identitas penerima dapat diverifikasi lewat kontak di halaman Tentang dan data pengembang pada listing Play (`id.cgs.quranku`). Bila kelak ada badan usaha/lembaga resmi, ganti nama penerima di `akadHtml` dan perbarui test.

## 1.4.37 — Akad sekali, bukan setiap donasi

- **Dasar syariat:** ijab-qabul adalah penanda keridhaan, bukan syarat sah sedekah dan bukan ritual berulang. Keridhaan donatur pada akad yang sama tetap berlaku untuk infaq berikutnya. Mengulang akad setiap transaksi mendekati *takalluf* yang tidak dianjurkan.
- **Perilaku baru:**
  - Tombol **INFAQ** menampilkan akad hanya bila belum ada persetujuan untuk **versi teks akad yang sekarang**.
  - Setelah menyetujui, tombol **INFAQ** langsung membuka formulir pembayaran; akad tetap bisa dibaca lewat tautan "Baca akad & tujuan infaq".
  - Di bawah tautan akad muncul status: *"Anda sudah menyetujui akad ini pada <tanggal>. **Batalkan persetujuan**"*.
  - Menekan **Batalkan persetujuan** menghapus data dan akad tampil lagi pada donasi berikutnya.
- **Terikat pada isi, bukan orang.** `akadVersion()` menghitung hash teks akad (tanpa blok tombol). Bila teks akad diubah — misalnya penerima atau penggunaan dana — persetujuan lama **otomatis batal** dan akad tampil lagi. Ini menjaga agar keridhaan selalu terikat pada apa yang benar-benar disetujui.
- **Bukan penanda "sudah bayar".** Persetujuan akad hanya menyimpan `{versi, tanggal}` di `localStorage['quranku:akad-infaq']`; status pembayaran tetap hanya dari webhook/Public API.
- **Aman saat localStorage tidak tersedia** (mode privat ketat): persetujuan tidak tersimpan dan akad tampil setiap kali — tidak ada galat.
- Uji: unit test untuk versi/hash, penolakan versi lama, data rusak, dan pembatalan; e2e untuk alur lengkap (akad → setuju → langsung formulir → batalkan → akad lagi).

## Android & PWA: satu implementasi

- Android **tidak** punya salinan kode infaq. `npm run cap:sync` membangun `dist/` yang sama lalu membungkusnya dengan Capacitor; tidak ada baris `infaq` di folder `android/`.
- WebView berjalan di `https://localhost` sehingga `localStorage` aktif normal. Konsekuensinya: persetujuan akad **terpisah per perangkat/aplikasi** (PWA dan APK tidak berbagi), dan itu memang disengaja — keridhaan dinyatakan di perangkat yang dipakai.
- Tombol **Hapus semua data saya** memanggil `localStorage.clear()`, jadi persetujuan akad ikut terhapus dan akad tampil lagi. Ini disengaja.
- Diawasi tes instrumentasi `InfaqAkadConsentTest` pada emulator API 31 & 36.

## 1.4.49 — Infaq lewat CGS Pay (Trakteer diganti)

- **Popup sematan Trakteer dihapus.** Tidak ada lagi `iframe`, teks berjalan, atau gambar tombol dari
  `mirror-uploads.trakteer.id`. Halaman Infaq memuat formulirnya sendiri: pilihan nominal (10.000/25.000/50.000/
  100.000 atau isian 1.000–10.000.000) dan kolom doa/ucapan (maks 280 karakter, opsional).
- **Pembayaran QRIS dibuat di server.** `POST /api/cgs/infaq/create` memanggil `pay.cgs.my.id/api/v1/payments/create`
  dengan `Authorization: Bearer` dari secret Worker. Kunci API tidak pernah sampai ke peramban/APK.
- **Halaman penuh, bukan bingkai.** `checkout_url` dibuka sebagai Custom Tab (`Browser.open`) di APK dan
  **tab baru** di peramban/PWA/TWA; CGS menolak dibingkai. Kembali lewat `return_url`
  `https://quran.cgs.my.id/infaq?cgs_attempt=<id>` (App Link `/infaq` sudah aktif).
- **Lunas hanya dari callback.** `POST /api/cgs/webhook` memverifikasi `X-CGS-Signature`
  (`HMAC-SHA256(whSecret, timestamp + "." + body mentah)`), ±300 detik, mencocokkan payment/order/rujukan/nominal/
  mata uang, lalu satu `DB.batch()` atomik menandai lunas dan mencatat event. Callback ganda dijawab 204.
- **Akad diperbarui** (kanal pembayaran CGS Pay, transparansi pembulatan) sehingga versi akad berubah dan donatur
  menyetujui ulang sekali.
- **Tanpa penghitungan ganda.** Karena penyedia di balik CGS masih Trakteer, webhook Trakteer dan cron
  `syncSupports` otomatis berhenti bila `CGS_APP_API_KEY` terpasang; Papan Kebaikan bertambah dari callback CGS
  (`CGS_DONATION_INGEST=on` di `wrangler.toml`).
- Uji: `tests/cgs.test.mjs` (create/status/webhook/transisi) dan `tests/e2e/infaq.mjs` (formulir → checkout halaman
  penuh → kembali → status PAID dengan respons CGS tiruan).
