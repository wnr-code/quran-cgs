# Status fitur — teruji, belum teruji, dan batasan

Terakhir diperbarui: 16 Desember 2026 (versi 1.4.65 + infaq CGS Pay: semua instruksi pembayaran berupa popup, ganti metode & batalkan, webhook membaca `data.payment_id`).

## Pengujian implementasi Capacitor

- **Validasi lokal:** `npm test` — **130 lulus, 0 gagal**, termasuk assertion penyimpanan gambar ke Galeri (MediaStore) dan jalur unduh peramban; `npm run build` berhasil. Pemeriksaan `AndroidManifest.xml`, sintaks Java plugin native, dan `git diff --check` juga lulus. Plugin resmi yang terdeteksi: App, Browser, Filesystem, Geolocation, Local Notifications, Share, Splash Screen, dan Status Bar. `PrayerNotifications` dan `ImageGallery` adalah plugin native lokal yang didaftarkan langsung oleh `MainActivity`.
- **Batas validasi lokal:** tidak ada JDK/Android SDK di sandbox, jadi Gradle, tes Java, emulator, dan build APK/AAB tidak dijalankan secara lokal. Tes Gradle dan smoke test emulator baru terverifikasi di workflow GitHub Actions.
- **Validasi jarak jauh:** pada commit kode `38fe77a` (wordmark splash) Android CI [run 44246267128](https://github.com/wnr-code/quran-cgs/actions/runs/44246267128) lulus build debug, unit test Gradle, tes instrumentasi, dan smoke test emulator Android 12/API 31 serta Android 16/API 36, termasuk kompilasi resource `@drawable/splash_brand`. Pada commit kode `7c4faabbd1cb288d9f4ea67288f08f3a624a3b1e` (penyimpanan galeri): Web CI [run 44242630215](https://github.com/wnr-code/quran-cgs/actions/runs/44242630215) lulus `npm test` dan `npm run build`; Android CI [run 44242630217](https://github.com/wnr-code/quran-cgs/actions/runs/44242630217) lulus unit test Gradle, tes instrumentasi penyimpanan galeri, smoke test emulator Android 12/API 31 dan Android 16/API 36, build release, serta verifikasi tanda tangan APK/AAB. CI mengunggah `QuranKu-APK-untuk-dipasang` (APK debug dan APK release bertanda tangan) serta `quranku-play-store-aab-signed` (AAB bertanda tangan). Artefak tersimpan di GitHub Actions, tidak di repository.
- `npm audit` kini melaporkan **0 kerentanan** (sebelumnya 4 high dari rantai build `vite` → `tinyglobby`/`fdir` → `picomatch`; sudah teratasi oleh versi paket sekarang). `quran-json@3.1.2` deprecated/tidak terawat; paket hanya digunakan saat build untuk teks Arab cadangan, terjemahan/transliterasi tidak disalin. Ada perbedaan metadata lisensi (lihat README dan Sumber Data).
- Uji migrasi yang lulus memeriksa pemetaan/validasi cache surah, bukan perpindahan end-to-end dari APK lama pada perangkat.
- Web CI (`ci.yml`) menjalankan `npm test` dan `npm run build`; Android workflow menjalankan tes Gradle dan startup smoke test emulator.

## Infaq: CGS Pay (menggantikan popup Trakteer)

### Tes webhook CGS `401 invalid_signature`

- **Gejala:** tombol **Tes webhook** di dasbor menampilkan `HTTP 401 · invalid_signature` walaupun URL webhook benar
  dan Worker aktif.
- **Sebab:** verifikasi lama **mewajibkan** header berbentuk `sha256=<hex>` dan tanda tangan atas `ts.body`. Relay
  CGS mengirim varian lain (hex tanpa prefix, base64, atau hanya body), sehingga callback sah ditolak.
- **Perbaikan:** `verifyCallbackSignature` menerima empat nama header, hex/base64, prefix `sha256=`/`v1=` atau tanpa
  prefix, stempel detik/milidetik, serta secret dengan/tanpa spasi-kutip. Diagnosa `/api/cgs/diag` menyebut
  `sig_header`, `sig_len`, `sig_form`, `scheme`, dan bentuk `webhook_secret` + `fingerprint` (tanpa nilainya).
- **Dikonfirmasi pengembang CGS Pay (2026-12):** kunci = `whSecret` utuh sebagai UTF-8; pesan `timestamp.body`;
  digest 64 hex dengan prefix `sha256=`; timestamp 10 digit detik. Event id `cgs_test_evt_<uuid>` / `cgs_pevt_<uuid>`,
  `X-CGS-Delivery-Id` tetap per delivery. Retry maks 10 percobaan (jeda 1–256 menit) lalu `DEAD`; **timestamp dan
  tanda tangan dibuat ulang tiap percobaan**; replay lewat dasbor atau `POST /api/v1/webhooks/replay` (admin).
- **Penyesuaian lanjutan:** pesan atas **body saja** kini DITOLAK (timestamp wajib terautentikasi), jendela umur
  pesan 12 jam (cukup untuk seluruh siklus retry, tetap membatasi replay), dan `scheme: "strict"` menandai callback
  yang persis mengikuti spesifikasi. Sisa dugaan utama untuk `401` adalah **nilai `whSecret` tidak sama** dengan
  yang tersimpan di Worker — dicek lewat `fingerprint` di `/api/cgs/diag`.
- **Tes:** 185 lulus, termasuk empat varian tanda tangan, stempel milidetik, secret berspasi/kutip, dan diagnosa
  `invalid_signature` yang tidak membocorkan rahasia.

### Basmalah pembuka surah: kaligrafi satu baris

Sebelumnya basmalah memakai `text-wrap: balance` sehingga bisa pecah menjadi dua baris di layar
sempit. Sekarang (`src/components/basmalah.js` + `.basmalah-line` di `src/styles/reader.css`):

- **Satu baris dijamin**: `white-space: nowrap` dan ukuran huruf dihitung dari lebar bingkai lewat
  container query — `font-size: min(2.05rem, 8.2cqw)` dengan `container-type: inline-size` pada
  `.basmalah-cartouche`. Rasio ini dipilih dari metrik font Amiri Quran (asenden 1,81 em, lebar
  bentuk sambung ±9 em) sehingga baris tidak pecah dan tidak meluber hingga layar 320 px.
- **Kaligrafi berwarna**: font Amiri Quran (sudah dibundel) + gradasi emas `background-clip: text`
  dengan tiga token `--bsm-gold-edge/--bsm-gold-mid/--bsm-gold-core` yang mengikuti palet bacaan
  (tema, ivory, classic, dark, night). Bila peramban tidak mendukung teks bergradasi, warnanya jatuh
  ke `--bsm-gold-core` — tetap terbaca.
- **Hanya basmalah awal surah**: `showBasmalah = n !== 1 && n !== 9` (QS 1:1 adalah ayat pertama,
  QS 9 tanpa basmalah). Basmalah di dalam ayat tidak pernah memakai gaya ini.
- Dipakai di mode gulir (kartu di atas awal surah) dan mode halaman mushaf (`pagesHtml`).

### CTA Play Store gaya iklan (khusus web)

`src/components/play-cta.js` + `.play-cta` di `src/styles/main.css`. Tujuannya bukan sekadar kartu
tautan, tetapi **banner iklan Play Store** yang tombolnya langsung menuju pemasangan.

- **Tampil seperti iklan**: kartu kaca bergradasi emerald→emas, ikon aplikasi 56 px, label
  `Gratis di Google Play`, nama aplikasi, satu baris manfaat, dan tombol pil **Pasang** berikon unduh.
  Ada kilau (`play-cta-sheen`) yang melintas pelan seperti banner, kartu naik dari bawah layar
  (`translateY(calc(100% + 24px))` → `0`) dan turun sendiri.
- **Langsung menuju pemasangan**: di Android tombol memakai
  `intent://details?id=id.cgs.quranku#Intent;scheme=market;package=com.android.vending;S.browser_fallback_url=<URL Play>;end`
  sehingga aplikasi Play Store terbuka **tepat di halaman QuranKu** (pengguna tinggal menekan
  "Instal"); di desktop/iOS tautan langsung ke halaman Play. Tautan `intent://` dibuka di tab yang
  sama (tab baru memblokir peluncuran aplikasi), tautan web di tab baru.
  Pemasangan **tanpa konfirmasi pengguna tidak mungkin** dari peramban — tidak ada API-nya — jadi
  `intent://` adalah jalur terdekat yang tersedia.
- **Hanya peramban web**: tidak muncul di APK Capacitor (`isNativePlatform()`), di aplikasi hasil
  pasang Play/TWA, atau di PWA terpasang (`display-mode: standalone`).
- **TWA dikenali dari paketnya sendiri**: `isPlayWrapper()` hanya menerima referrer
  `android-app://id.cgs.quranku`. Dulu semua referrer `android-app://…` dianggap TWA, padahal
  peramban dalam aplikasi lain (WhatsApp, Facebook, Instagram, Google) juga memakainya — akibatnya
  kartu hilang di peramban biasa yang dibuka dari tautan WhatsApp, dan itu terlihat seperti
  "di web tidak muncul".
- **Irama**: kemunculan pertama `PLAY_CTA_FIRST_MS` (5 s), lalu **sekali tiap 30 detik**
  (`PLAY_CTA_EVERY_MS`), bertahan `PLAY_CTA_VISIBLE_MS` (15 s), lalu turun — jadi separuh waktu
  kartu terlihat.
- **Bila momen 5/30 detik terlewat** (tab di latar, popup terbuka, timer latar ditunda peramban),
  kartu dicoba lagi 350 ms setelah tab kembali terlihat atau pengguna menyentuh layar — dibatasi 10
  detik sejak tampil terakhir agar tidak mengganggu.
- **Diagnosa di konsol peramban**: satu baris `[play-cta]` selalu dicetak saat mulai
  (`aktif — tiap 30 dtk` atau `tidak ditampilkan — <alasan>`), lalu `window.playCta.status()` menjelaskan kenapa kartu muncul atau
  tidak (`eligible`, `reason` — "peramban web" / "APK Capacitor" / "TWA" / "PWA terpasang", sisa
  jeda, irama), `window.playCta.show()` memaksa tampil sekarang, `window.playCta.retry()` memasang
  ulang bila pemasangan awal gagal, `window.playCta.hide()` menutupnya.
- Bukan embed/iframe Play. Tidak pernah muncul saat lembar/popup terbuka (`body.sheet-open`) atau
  saat tab tidak aktif (`visibilityState`), dan diletakkan di atas navigasi bawah plus mini player
  (`bottom: calc(var(--nav-h) + var(--player-h) + var(--safe-b) + 12px)`).
- Jeda disimpan di kunci **`quranku:play-cta-snooze:v2`** dan sisanya dibatasi maksimal 12 menit,
  jadi jeda panjang dari skrip versi lama (10/60 menit) tidak bisa lagi memblokir kartu.
- Tombol tutup memberi jeda `PLAY_CTA_SNOOZE_MS` (**2 menit**) per sesi — sengaja pendek agar iklan
  cepat kembali; menekan **Pasang** menjeda 6× lebih lama karena pengguna sudah diarahkan ke Play.
- `prefers-reduced-motion`: transisi dan kilau dimatikan (kartu muncul langsung).

### Atribusi sumber: hanya Kemenag RI di halaman pengguna

Nama penyedia API (EQuran.id) **tidak ditampilkan di halaman mana pun** selain halaman **Sumber Data**
(`src/pages/sources.js` + `src/data/sources.js`), karena halaman itulah tempat atribusi lengkap.
Halaman lain hanya menyebut **Kementerian Agama RI (Kemenag)** sebagai pemilik teks, terjemahan, dan
tafsir:

| Tempat | Sebelum | Sesudah |
|---|---|---|
| Lembar Info surah (`src/pages/reader.js`) | `edition.label` = "EQuran.id API v2" | "Kementerian Agama RI" |
| Catatan sumber cadangan (`reader.js`) | menyebut label edisi cadangan | "Sumber cadangan dipakai — … dapat berbeda dari terjemahan Kementerian Agama RI." |
| Daftar surah tersimpan (`src/pages/offline.js`) | "EQuran.id" / "Al Quran Cloud" | "Kemenag RI" / "teks cadangan" |
| Kartu sumber tafsir (`src/pages/tafsir.js`) | "Tafsir … (via EQuran.id)" | "Tafsir Kementerian Agama RI" |
| Kebijakan privasi & teks listing Play | menyebut EQuran.id | menyebut Kementerian Agama RI; rincian di halaman Sumber Data |

`EQURAN_EDITION.url` dan id internal `'equran'` tetap ada karena dipakai logika aplikasi (proxy,
cache, pemilihan edisi) — yang dihapus hanya teks yang dilihat pengguna. Dijaga oleh tes
"halaman pengguna hanya menyebut Kemenag RI, bukan penyedia API" yang memindai seluruh `src/pages/*`
(kecuali `sources.js`) serta label edisi.

### Tema Soft Tactile: hero pemutar audio

`:root[data-theme^='tactile'] .card { background: var(--surface) }` menimpa latar kartu hero
(`.ornament`) sehingga teks `--hero-ink` (terang) jatuh di atas permukaan terang — judul surah, waktu
audio, dan ikon `.on-dark` nyaris tak terlihat. Perbaikan ada di `src/styles/tactile.css` (§8–§9):

- `.ornament` dipulihkan sebagai gradasi emerald–emas memakai token `--hero-1`/`--hero-2` dengan
  bayangan lembut, ditulis **setelah** aturan `.card` agar menang (spesifisitas sama).
- Teks sekunder hero memakai campuran `--hero-ink` (bukan `rgba(255,255,255,.76)` keras), dan label
  eyebrow memakai campuran `--accent`.
- Hero pemutar audio mendapat dua lapisan dekoratif: `::before` aurora yang mengalir pelan dan
  `::after` halo emas berdenyut. Hanya `transform`/`opacity` yang dianimasikan (ringan, tanpa
  layout shift) dan keduanya berhenti pada `prefers-reduced-motion: reduce`.
- Dijaga oleh tes: kesepakatan "setiap blok deklarasi di `tactile.css` ter-scope tema" tetap
  berlaku, jadi `@keyframes` ditulis satu baris per langkah.

### Lonceng notifikasi & pengumuman konten

Panel notifikasi **tidak** membaca data konten secara otomatis: lonceng hanya menampilkan entri yang
terdaftar di `ANNOUNCEMENTS` (`src/services/inbox.js`), pengingat lokal, dan kabar pembaruan aplikasi.
Karena itu menambah doa/tema saja tidak memunculkan apa pun.

**Konvensi:** setiap rilis konten baru (kategori doa, dzikir, tema, halaman baru) wajib disertai satu
entri `ANNOUNCEMENTS` dengan `id` baru — mis. `content:tema-tactile-v1` untuk tema Soft Tactile siang &
malam dan `content:doa-nu-8-kategori-v1` untuk delapan kategori doa NU Online. Naikkan akhiran versi
(`-v2`) bila isi pengumuman lama diperbarui, agar pengguna lama menerimanya lagi. Rute harus internal
(`/...`), dan `at` menentukan urutan (terbaru di atas). Tanpa entri baru, lonceng tetap diam meski
kontennya sudah tampil di halaman.

### Rotasi kredensial CGS (whSecret & API key)

- CGS merilis rotasi bertahap: kandidat whSecret dipasang sebagai `CGS_WH_SECRET_NEXT`, diverifikasi lewat
  "Tes kandidat whSecret", lalu dikonfirmasi; nilai lama dipindah ke `CGS_WH_SECRET_PREVIOUS`.
- Worker menerima **tiga slot sekaligus** (`callbackSecrets`), jadi `webhook.test` bertanda tangan kandidat
  dijawab `200` dan tidak ada delivery yang gagal selama rotasi. `last_webhook.secret_slot` mencatat slot
  yang dipakai, `/api/cgs/diag` menampilkan `webhook_secrets[]` beserta fingerprint tiap slot.
- Fingerprint memakai normalisasi yang sama dengan dashboard: `HMAC-SHA256(trim(whSecret),
  "quranku-cgs-webhook")` diambil 8 karakter. Dashboard menampilkan `c28a5b44` (aktif) / `324d34f4`
  (kandidat) — bila berbeda dengan slot `active` kita, berarti nilai di Worker bukan secret aplikasi itu.

### Relay CGS `PENDING`/Dead Letter padahal mutasi berhasil

- **Gejala:** transaksi sukses di mutasi CGS Pay, tetapi delivery Relay belum `DELIVERED` dan halaman Infaq tetap
  "Menunggu pembayaran"; pengiriman sebelumnya berakhir di Dead Letter.
- **Sebab utama:** kebijakan tanda tangan sebelumnya menolak pesan berumur lebih dari 300 detik. Relay mengirim ulang
  dengan header asli, jadi setiap retry dijawab `401 stale_timestamp` sampai habis lalu masuk Dead Letter. Bentuk
  payload yang bergeser (status/nominal sebagai teks, ID event berawalan lain, rujukan tidak di `metadata`) juga bisa
  menolak callback yang sebenarnya sah.
- **Diperbaiki:** umur pesan diterima sampai 30 hari (jam maju tetap ≤5 menit), `event.id` vs header hanya dicatat,
  status/currency dibandingkan tanpa peduli huruf besar-kecil, nominal boleh teks, dan upaya dicocokkan lewat
  `external_reference` → `cgs_payment_id` → `order_id`. Jawaban sukses kini `200` (duplikat `200` + `duplicate`).
- **Rekonsiliasi (baru):** cron 5 menit menyapu upaya belum lunas (≤48 jam) lewat `GET /api/v1/payments/{id}`;
  "Periksa status" di halaman Infaq ikut menyinkronkan upaya itu; `GET /api/cgs/reconcile?token=…` menyapu manual.
  Penyedia hanya dipercaya setelah `payment_id`/`order_id`/nominal cocok dengan D1 (selisih pembulatan ≤Rp100).
- **Tes:** 182 lulus (5 baru), termasuk retry bertanda tangan 3 jam, nilai berbentuk teks/huruf kecil, pelunasan
  tanpa `external_reference`, rekonsiliasi lewat status & endpoint sapuan, dan penolakan nominal berbeda.

### Callback CGS ditolak 422 (transaksi PAID tapi status menggantung)

- **Akar masalah:** dokumentasi CGS mengirim ID pembayaran sebagai `data.payment_id`, sedangkan receiver membaca
  `data.id` → setiap `payment.paid` dijawab `422 invalid_payment_data`, Relay mengulang terus, dan aplikasi tetap
  "menunggu". Diperbaiki: `paymentIdOf()` menerima `payment_id` (utama), `paymentId`, lalu `id`; `order_id`
  opsional (`orderId` juga diterima).
- **Upaya yang sudah ditutup lokal** (`EXPIRED`/`FAILED`) kini tetap dilunasi bila callback bertanda tangan dengan
  identitas cocok datang (uang sudah masuk), dicatat sebagai `cgs:last_reconcile` dan tampil di `/api/cgs/diag`.
- **Diagnosa tanpa log:** setiap penolakan mencatat `reason` + nama field `data` di `cgs:last_webhook`.
- Tes: 175 lulus, termasuk bentuk resmi `data.payment_id`, bentuk lama `data.id`, payload asing 422 + `fields`,
  dan replay untuk upaya `EXPIRED` (204, tanpa baris ganda).

### Perbaikan dari laporan pemakaian APK (2026-11)

- **Ganti metode tidak berpengaruh.** Dulu memilih BNI/BRIVA setelah QRIS tetap menampilkan QR lama karena
  `mulaiInfaq()` selalu membuka lagi upaya tersimpan. Sekarang upaya hanya dilanjutkan bila nominal awal + metode
  masih sama (`matchesPending`); memilih metode lain di popup langsung memanggil `abandonPending()`, dan label
  "Lanjutkan pembayaran" tidak lagi menempel pada formulir yang sudah berubah (`sameIntentAsForm`).
- **Tidak ada tombol batal.** Popup QRIS dan popup *Menunggu pembayaran* kini punya **Batalkan pembayaran & pilih
  metode lain** (`.pay-cancel`), sehingga pengguna tidak perlu menghapus data aplikasi untuk berganti metode.
- **Halaman terasa tidak bisa di-refresh.** Ditambah tombol muat ulang papan kebaikan di kepala kartu; papan tidak
  dirender ulang bila isinya sama, jadi posisi gulir tidak direset.
- **Papan doa bergulir.** Dinding doa kini marquee vertikal pelan (bawah → atas, tanpa henti) yang berhenti saat
  diketuk; dua salinan konten untuk sambungan mulus, `prefers-reduced-motion` mematikan gulir. Tes lama yang
  melarang marquee diganti asersi baru (gulir, jeda, salinan duplikat, reduced motion).

### Audit Infaq (perbaikan terakhir)

- **Sesi yang masih disiapkan.** Respons CGS `202` / `provider_checkout_ready:false` tanpa instruksi dulu
  dijawab `502 checkout_unavailable` dan `payment_id` tidak disimpan, sehingga QR tidak pernah bisa menyusul.
  Sekarang id/order/nominal disimpan (`status='PENDING'`), Worker menjawab `202`, dan
  `/api/cgs/infaq/status` menanyakan instruksi ke CGS sampai QR/halaman checkout tersedia.
- **Mismatch palsu.** Pemeriksaan identitas di `/status` tidak lagi menolak respons yang tidak mengirim
  `order_id`, `amount`, atau `currency` (dulu `payment_mismatch` 502 terus-menerus).
- **Kunci idempotensi.** Kunci dikunci ulang selama isi permintaan sama (10 menit), jadi menekan Infaq lagi
  setelah timeout tidak membuat pembayaran/QR kedua; kunci direset setelah upaya tercatat atau ditolak.
- **Nominal pembayaran langsung lunas.** `cardPaid(pending.amount)` dulu membaca state yang sudah dikosongkan
  (TypeError bila CGS menjawab `PAID` saat create); nominal kini disimpan lebih dulu.
- **Unduh QRIS** memakai snapshot `qr` sehingga perubahan status di tengah proses tidak membuat unduhan gagal.
- **Keputusan 2026-11:** `CGS_DONATION_INGEST=on` di `wrangler.toml` sehingga Papan Kebaikan bertambah dari
  callback CGS dan doa donatur ikut tampil; batas upaya naik dari 6 ke **12 per IP per 10 menit** (CGNAT).
- **Alur baru:** nominal + pesan diisi di halaman `/infaq` → `POST /api/cgs/infaq/create` (Worker memegang
  `CGS_APP_API_KEY`) → `checkout_url` CGS dibuka sebagai **halaman penuh** (Custom Tab di APK, tab baru di
  peramban/PWA/TWA), bukan iframe → kembali lewat `https://quran.cgs.my.id/infaq?cgs_attempt=…` →
  `GET /api/cgs/infaq/status` sampai `PAID`.
- **Sumber kebenaran lunas:** hanya `POST /api/cgs/webhook` (`payment.paid`) yang tanda tangannya
  (`X-CGS-Signature = HMAC-SHA256(whSecret, timestamp + "." + body mentah)`) terverifikasi, dengan pencocokan
  `payment_id`/`order_id`/`external_reference`/`amount`/`currency` ke D1.
- **Teruji lokal (`npm test`, 170 lulus):** validasi nominal dan kunci idempotensi, permintaan ulang tidak membuat
  pembayaran baru, `idempotency_conflict` 409, penolakan `checkout_url` di luar `https://pay.cgs.my.id/checkout/`,
  `202` saat QRIS belum siap, pembatas 12 upaya/IP/10 menit, tanda tangan salah/kedaluwarsa 401, event bukan `payment.paid` 422, nominal tidak cocok
  409, kiriman ulang 204 tanpa baris ganda, dan status publik tanpa pesan/nama/rahasia. Data uji memakai SQLite
  (mesin yang sama dengan D1).
- **Kartu QRIS QuranKu dalam popup dari bawah:** templat penuh 1080×1620 (`src/components/qris-card.js`)
  — header ikon + *QuranKu* + pil *AI-Quran Digital*, badge *BRIDGE CGS PAY*, bingkai ganda emas–zamrud,
  logo QRIS di tengah, nominal, ajakan *SCAN UNTUK INFAQ / BAYAR*, footer `pay.cgs.my.id`, latar ornamen
  bintang delapan. Tombol **Unduh QRIS** merasterisasi templat yang sama (PNG 2160×3240) sehingga hasil
  unduhan identik dengan tampilan. Tanpa pengalihan halaman. Daftar metode **tidak** terbuka di halaman:
  formulir menampilkan satu baris ringkas (metode terpilih + **Ubah**) dan popup dari bawah berisi daftar
  resmi CGS Pay. **Semua instruksi pembayaran** (menunggu, halaman CGS untuk virtual account, menyiapkan,
  lunas, berakhir) juga tampil sebagai lembar bawah lewat `payStatusSheet`. Tidak ada kartu status di
  halaman sama sekali: bila popup ditutup saat pembayaran belum selesai, tombol bayar menjadi
  **Lanjutkan pembayaran** dan membuka lagi popup tersebut. Akad dan konfirmasi memakai lembar yang sama. Isi QR diverifikasi ulang dengan jsQR
  (level M & H) dan jumlah modulnya dicocokkan dengan `qr_string`.
- **QR dibayar di halaman QuranKu:** `payment_instructions.qr_string` disimpan di D1 (`qr_string`) dan digambar
  di halaman dengan `qrcode-generator`; status tetap dari `/api/cgs/infaq/status`. Halaman CGS hanya dibuka
  lewat tombol bila metode tidak menghasilkan QR (CGS melarang iframe). Create tanpa QR **dan** tanpa
  `checkout_url` CGS ditolak `502 checkout_unavailable`.
- **Metode tidak dikunci ke QRIS:** `GET /api/cgs/methods` meneruskan `GET https://pay.cgs.my.id/api/v1/payment-methods`
  (cache 5 menit di tabel `meta`); halaman memilih metode dari daftar itu dan mengirim `payment_method`. Bila daftar
  tidak terbaca, tombol infaq dinonaktifkan dengan pesan “metode belum tersedia” — tidak ada ID tebakan.
- **Kartu QRIS QuranKu dalam popup dari bawah:** templat penuh 1080×1620 (`src/components/qris-card.js`)
  — header ikon + *QuranKu* + pil *AI-Quran Digital*, badge *BRIDGE CGS PAY*, bingkai ganda emas–zamrud,
  logo QRIS di tengah, nominal, ajakan *SCAN UNTUK INFAQ / BAYAR*, footer `pay.cgs.my.id`, latar ornamen
  bintang delapan. Tombol **Unduh QRIS** merasterisasi templat yang sama (PNG 2160×3240) sehingga hasil
  unduhan identik dengan tampilan. Tanpa pengalihan halaman. Daftar metode **tidak** terbuka di halaman:
  formulir menampilkan satu baris ringkas (metode terpilih + **Ubah**) dan popup dari bawah berisi daftar
  resmi CGS Pay. **Semua instruksi pembayaran** (menunggu, halaman CGS untuk virtual account, menyiapkan,
  lunas, berakhir) juga tampil sebagai lembar bawah lewat `payStatusSheet`. Tidak ada kartu status di
  halaman sama sekali: bila popup ditutup saat pembayaran belum selesai, tombol bayar menjadi
  **Lanjutkan pembayaran** dan membuka lagi popup tersebut. Akad dan konfirmasi memakai lembar yang sama. Isi QR diverifikasi ulang dengan jsQR
  (level M & H) dan jumlah modulnya dicocokkan dengan `qr_string`.
- **QR dibayar di halaman QuranKu:** `payment_instructions.qr_string` disimpan di D1 (`qr_string`) dan digambar
  di halaman dengan `qrcode-generator`; status tetap dari `/api/cgs/infaq/status`. Halaman CGS hanya dibuka
  lewat tombol bila metode tidak menghasilkan QR (CGS melarang iframe). Create tanpa QR **dan** tanpa
  `checkout_url` CGS ditolak `502 checkout_unavailable`.
- **Kolom nama:** opsional (maks 60), disimpan di `cgs_payment_attempts.donor_name` sebagai catatan pengelola dan
  menjadi bagian `description` CGS; Papan Kebaikan tetap anonim dan nama tidak dikembalikan ke peramban.
- **Diagnosa rute webhook:** `GET /api/cgs/webhook` menjawab 405 berisi `endpoint`/`allow`/`build` (bukan 404),
  `HEAD` menjawab 204 dengan header `x-cgs-endpoint`, alias `/api/webhooks/cgs` diterima, dan setiap panggilan
  webhook tercatat di `meta` sebagai `cgs:last_webhook` (status, path, signed, event) yang tampil di
  `/api/cgs/diag`. `build` juga muncul di `/api/cgs/methods` untuk membandingkan versi deploy.
- **Tes webhook dari dasbor CGS:** `event: "webhook.test"` dijawab 200 `{event, challenge, message}` tanpa menyentuh
  donasi; `event.id` body wajib sama dengan `X-CGS-Event-Id`; event lain dijawab 400.
- **Pengamanan double-count selama transisi:** selama `CGS_APP_API_KEY` terpasang, `POST /api/trakteer-webhook`
  menjawab `{ ok: true, skipped: "cgs_mode" }` dan cron `syncSupports` berhenti. Donasi CGS **tidak** disalin ke
  `donations` kecuali `CGS_DONATION_INGEST=on` (kini **on** di `wrangler.toml`), sehingga Papan Kebaikan tidak
  menghitung uang yang sama dua kali; hapus nilai itu bila rollback ke Trakteer.
- **Belum teruji:** CGS Pay sungguhan (pembuatan pembayaran, callback, pembulatan nominal) dan D1 produksi. Halaman
  checkout baru diuji di peramban dengan respons CGS tiruan.

## Teruji terhadap API sungguhan
- EQuran.id: daftar 114 surah; **seluruh 114 surah diunduh dan lolos validasi, total 6236 ayat**; basmalah tidak menempel pada ayat 1; tafsir; header CORS `*`.
- Audio EQuran: tersedia untuk 6 qari, per ayat dan per surah, mendukung Range.
- Qari tambahan (surah penuh, mp3quran.net): 25 qari dari `wnr-code/qori-alquran-json`. Tiap rekaman dicocokkan dengan API resmi mp3quran (riwayat Hafs, 114 surah; berkas 001 dan 114 berukuran sama persis dengan alamat resmi), berkas 001/002/114 terjangkau dengan ukuran wajar, mendukung Range dan CORS. Pemutaran di Chrome sungguhan diuji untuk satu qari (Mahir al-Mu'aiqly, surah 114). 27 qari lain di sumber tidak dipakai: surah tidak lengkap, alamat archive.org yang tidak tetap, riwayat tidak dapat dipastikan, atau sudah tersedia dari EQuran. Rincian: `scripts/gen-qari.mjs`, `tests/live/qari.mjs`.
- Versi yang ditampilkan (Lainnya & Tentang) berisi nomor build = waktu build (WIB) dan potongan commit; berubah otomatis setiap build.
- Doa harian EQuran: 227 doa, 226 dipakai. Satu entri (id 42) dilewati karena kolom teks Arabnya tidak berisi huruf Arab pada sumber; aplikasi tidak memperbaikinya.
- Al Quran Cloud (cadangan): daftar, surah, tafsir, audio, CORS.
- Di Chrome tanpa mock: daftar surah, Al-Baqarah 286 ayat dari sumber utama, tafsir, doa sehari-hari, **audio surah berputar, audio per ayat berputar, unduh audio manual, dan audio unduhan berputar saat offline**.

## Teruji dengan API tiruan
- Beranda, navigasi bawah, tema.
- Angka Arab-Indic bawaan, penanda ayat ﴿١﴾, opsi Latin; referensi internal tetap Latin.
- Mushaf Continuous dan Ayah Focus; preset; ukuran font; RTL; font Amiri Quran termuat.
- Basmalah: sekali di awal surah, tidak ada pada At-Taubah, tidak digandakan pada Al-Fatihah.
- Mode membaca imersif menyembunyikan navigasi.
- Posisi bacaan tersimpan dan dipulihkan setelah muat ulang; bookmark.
- Pencarian `2:255`, `juz 30`, kata terjemahan.
- Halaman Asmaul Husna (99), jadwal salat, kiblat, tasbih, kalender, target, offline, infaq, pengaturan, tentang terbuka tanpa error JavaScript.
- Service worker: shell, daftar surah, surah tersimpan, dan bookmark tersedia offline; surah yang belum tersimpan menampilkan pesan error yang jelas.
- Papan kebaikan (anonim): token salah → 401, payload rusak → 400, tanpa D1 → 503; kiriman ganda tidak menggandakan baris; transaksi tes disembunyikan; respons publik tidak memuat nama maupun nominal; hitungan doa hanya untuk baris berpesan; pesan dari `supporter_message` (webhook) dan `support_message` (Public API) tersimpan.

## Belum teruji — mohon diuji setelah deploy
| Hal | Catatan |
|---|---|
| Cloudflare Workers, domain, proxy `/api/quran` | Build/deploy Worker produksi pada `main` setelah PR #32 berhasil ([build `10dfd674-f8f8-4da0-b995-66195485be0c`](https://dash.cloudflare.com/880c5e424f64b605d1f118776956fd0b/workers/services/view/quran-cgs/production/builds/10dfd674-f8f8-4da0-b995-66195485be0c), version `138dfdb7-303a-4c13-817e-a8976c426c9b`). Check Cloudflare pada branch PR sebelumnya gagal tanpa log terperinci, tetapi check produksi terbaru sukses. `wrangler deploy --dry-run` lokal juga berhasil. Permintaan langsung ke domain publik dan proxy `/api/quran` belum diuji dari sandbox ini. |
| Infaq CGS Pay & D1 sungguhan | Create + status + callback diuji lokal dengan CGS tiruan (SQLite). Belum pernah dijalankan terhadap CGS Pay atau D1 produksi: perlu satu pembayaran QRIS nominal kecil, cek `PAID` muncul tanpa menekan apa pun, dan pastikan secrets `CGS_APP_API_KEY`/`CGS_WH_SECRET` serta URL webhook `https://quran.cgs.my.id/api/cgs/webhook` sudah diatur. Lihat [INFAQ.md](INFAQ.md). |
| Nominal pada papan kebaikan | Nominal tidak lagi ditampilkan di publik; lihat catatan `price` di [INFAQ.md](INFAQ.md). |
| Notifikasi/adzan dan kompas berbasis sensor | PWA/Web Push perlu validasi pada peramban/perangkat sasaran. Android memiliki scheduler AlarmManager native bergulir 14 hari untuk azan/imsak/pengingat pra-salat; unit test Gradle memeriksa konversi jam/tanggal lokal, tetapi pengiriman alarm nyata, izin exact-alarm, pemulihan saat reboot, Doze, dan kebijakan OEM belum diuji pada perangkat. Uji emulator CI hanya smoke test UI. Kiblat memakai bearing koordinat, tanpa sensor kompas. |
| Rilis Play 1.4.38 | AAB 1.4.38 (dari commit `4863179`, run Android #202) **sudah diunggah ke Internal testing Play Console dan diterima** pada 22 November 2026. Tidak ada penolakan tanda tangan, jadi keempat secret upload key cocok dengan upload key yang terdaftar di Play. Play **memakai app signing key milik Google** (`56:45:F6:…:03:66`) untuk menandatangani APK yang sampai ke pengguna, sedangkan workflow hanya memegang upload key (`18:A6:5D:…:4A:6E`); karena itu APK manual tidak bisa dipasang menimpa aplikasi dari Play — gunakan Internal testing. Rollout ke Production belum dilakukan. |
| Android APK/AAB | Android CI [run terbaru](https://github.com/wnr-code/quran-cgs/actions/runs?query=branch%3Aarena%2Fe3463461-quran-cgs) (#213, commit `e747b38`) lulus unit test Gradle, tes instrumentasi persetujuan akad di emulator Android 12/16, serta build/verifikasi tanda tangan APK dan AAB release. Ringkasan run mencetak tabel sidik jari SHA-256 **upload key** (penanda tangan APK/AAB) dan nilai di `public/.well-known/assetlinks.json`. Keduanya memang berbeda — upload key `18:A6:5D:…:4A:6E` vs assetlinks `56:45:F6:…:03:66` — dan itu **kondisi yang benar** saat Play App Signing aktif: Google menandatangani ulang APK dengan app signing key miliknya. Run #206 tidak lagi memberi warning untuk perbedaan ini, hanya notice. Konsekuensinya APK release tidak bisa dipasang menimpa aplikasi dari Play; gunakan Internal testing. Artefaknya (`QuranKu-APK-untuk-dipasang` dan `quranku-play-store-aab-signed`) tersedia pada halaman run GitHub Actions, tidak diunduh ke checkout atau diterbitkan otomatis ke Play. Workflow menghasilkan release bertanda tangan hanya bila seluruh empat upload-key secrets valid; tanpa secret hanya APK debug dan tidak ada AAB unsigned, sedangkan konfigurasi parsial/tidak valid membuat workflow gagal. Perangkat fisik dan migrasi end-to-end dari instalasi Compose lama belum diuji. Build Gradle lokal tidak tersedia karena sandbox tidak memiliki Java/Android SDK. Lihat [ANDROID.md](ANDROID.md). |
| Instalasi PWA di ponsel, Lighthouse, iOS Safari | Belum diuji. |

## Belum dikerjakan / berbeda dari spesifikasi
- **Data lokal cadangan terakhir** (`/data/`, dari paket `quran-json`) hanya berisi **teks Arab**, tanpa terjemahan, transliterasi, audio, dan tafsir. Paket npm deprecated/tidak terawat; terjemahan dan transliterasi sengaja tidak disalin. `LICENSE.txt` repositori menyebut CC BY-SA 4.0, tetapi metadata npm menyebut CC BY 4.0; QuranKu memilih label CC BY-SA 4.0 yang lebih ketat. Berkas fallback dibuat saat build dan dimasukkan ke aset aplikasi; PWA mengandalkan cache Service Worker untuk akses offline.
- **Notifikasi:** PWA dapat memakai Web Push setelah izin diberikan; saat tertutup bunyi mengikuti pengaturan peramban dan azan diputar setelah pemberitahuan diketuk. Android memakai AlarmManager/receiver native untuk azan, imsak Ramadan, pengingat pra-salat, tilawah, target halaman, dan catatan kalender; jadwal bergulir 14 hari dipulihkan setelah reboot/perubahan waktu sistem dan diperbarui saat pengaturan, progres, atau catatan berubah. Alarm tepat memerlukan akses khusus; Doze, force-stop, pencabutan izin, dan kebijakan OEM dapat menunda atau menghambat pemberitahuan. Pengingat kalender/tilawah PWA tetap hanya berjalan saat aplikasi/browser aktif. Unit test Gradle memeriksa konversi jam dan tanggal lokal; pengiriman alarm/izin/pemulihan nyata belum diuji pada emulator atau perangkat fisik. Emulasi CI saat ini hanya memverifikasi startup dan tampilan UI.
- **Hari besar Islam pada kalender** dihitung dari kalender Umm al-Qura dan dapat berbeda 1–2 hari dari ketetapan pemerintah RI; tersedia koreksi ±2 hari di pengaturan.
- **Jadwal salat:** PWA menghitung waktu secara lokal dengan JavaScript; Android memakai port kalkulator Java offline agar alarm tidak bergantung pada WebView. Keduanya menggunakan zona waktu perangkat dan koordinat pilihan, dan dapat berbeda beberapa menit dari jadwal resmi Kemenag; cocokkan dengan otoritas setempat. Validasi native di perangkat masih diperlukan.
- **Nomor halaman** mengikuti mushaf Madinah 604 halaman dari metadata `quran-meta`, bukan dari API. Navigasi per halaman melompat ke ayat pertama halaman; tata letak baris demi baris seperti mushaf cetak tidak tersedia.
- **Pencarian kata** hanya mencakup surah yang sudah tersimpan di perangkat.
- **Mode imersif:** PWA tab mencoba Fullscreen API bila didukung; PWA terpasang dan APK Capacitor menyembunyikan UI browser melalui mode standalone tetapi tidak meminta immersive Android khusus.
- **Audio unduhan** disimpan sebagai respons *opaque* karena server audio EQuran tidak mengirim header CORS. Pemutaran offline berfungsi, tetapi ukuran berkas tidak dapat dibaca aplikasi dan peramban menghitung kuota penyimpanan lebih besar daripada ukuran asli.
- Beranda memiliki dua pintasan tambahan di luar enam yang diminta: Arah Kiblat dan Infaq.
- **Screenshot di `store/screenshots/`** dibuat dari API tiruan (edisi teks `quran-json`). Ambil ulang dari situs produksi sebelum diunggah ke Play Store. Screenshot halaman Infaq dapat dibuat ulang tanpa wrangler/D1: `npm run build && npm run gen:shots` (`scripts/gen-play-screenshots.mjs`).

## Yang harus Anda isi
1. **App Links (opsional, tidak memblokir rilis).** `public/.well-known/assetlinks.json` berisi `56:45:F6:…:03:66`. Di Play Console, halaman **Penandatanganan aplikasi** (Test and release → Setup → App signing) hanya menampilkan **kunci app signing milik Google** dengan status "Sedang digunakan" — kunci itu yang menandatangani APK sampai ke pengguna, jadi nilainya yang harus ada di assetlinks. Halaman yang sama juga menampilkan **sertifikat kunci post-quantum (beta)**; jangan pernah memakai sidik jari itu untuk assetlinks. Sebelum mengubah apa pun: tekan **Download sertifikat** pada **Kunci klasik**, hitung sidik jari SHA-256-nya, dan hanya ganti nilai di assetlinks bila berbeda. Mengganti nilai berdasarkan tebakan akan mematikan App Links. Bila tautan `quran.cgs.my.id` memang belum perlu membuka aplikasi, biarkan berkas ini apa adanya — tidak ada dampak pada pemasangan atau pembaruan dari Play. Rincian: [ANDROID.md](ANDROID.md) dan [play-update-1.4.38.md](../store/play-update-1.4.38.md) §7.4.
2. Secret infaq (`TRAKTEER_WEBHOOK_TOKEN`, `TRAKTEER_API_KEY`) dan pendaftaran webhook; lihat [INFAQ.md](INFAQ.md).

## URL bersih tanpa tanda #

Sejak 1.4.38, rute aplikasi memakai History API: `https://quran.cgs.my.id/surah/2/255`, `/doa/harian`, `/infaq`. Bentuk lama `/#/surah/2/255` tetap diterima dan dirapikan otomatis ke bentuk bersih.

**Kedua bentuk hidup berdampingan.** Yang didukung:

| URL | Hasil |
|---|---|
| `/surah/2/255` | jalur bersih dipakai langsung |
| `/#/surah/2/255` | dikenali, lalu dirapikan ke `/surah/2/255` |
| `/#/surah/2/255?resume=1` | query di dalam hash dipertahankan |
| `/?adzan=subuh#/salat` | query di depan hash dipertahankan (notifikasi adzan) |
| `/surah/2/255#/doa/harian` | hash menang atas jalur |
| `/surah/2/255?resume=1` | query biasa |

Bentuk hash tidak lagi **ditulis** oleh aplikasi — semua tautan bagikan, menu, dan teks "Sumber:" pada gambar memakai bentuk bersih. Hash hanya dibaca agar tautan yang sudah tersebar tetap berfungsi.

- **Router** (`src/router.js`): `pushState`/`replaceState` + `popstate`, bukan `hashchange`. Klik tautan internal dicegat agar tidak memuat ulang halaman; tautan luar, `target="_blank"`, `Ctrl`/`Cmd`-klik, dan berkas statis dibiarkan.
- **Worker** (`worker/index.js`): semua jalur tanpa ekstensi berkas dilayani `index.html` dengan `Cache-Control: must-revalidate`; `/surat`, `/surah`, `/doa`, `/jadwal` dialihkan 301 ke jalur baru. Halaman statis (`/privacy.html`) dan aset tidak disentuh.
- **Service worker** (`sw.js`): setiap navigasi memakai shell, sehingga URL bersih bisa dibuka saat offline.
- **Android**: `AndroidManifest.xml` memakai tiga `<intent-filter>` terpisah — `android:path="/"` untuk beranda, `android:path` untuk tiap rute satu segmen, dan `android:pathPrefix` (`/surah/`, `/tafsir/`, `/doa/`) untuk jalur bertingkat. `pathPattern="/.*/.*"` **tidak dipakai**: di `PatternMatcher` Android, `.*` hanya cocok satu karakter sehingga `/surah/2/255` tidak pernah cocok dan tautan terlempar ke peramban. `/privacy.html` tetap terbuka di peramban. Tautan dari peramban dalam aplikasi (WhatsApp) ditangani `/buka.html` + `/buka.js` (intent dengan cadangan Play Store).
- **Tautan bagikan & teks "Sumber:" pada gambar** ikut memakai bentuk bersih, mis. `Sumber: quran.cgs.my.id/surah/2/255`.
- **Konsekuensi**: URL tanpa `#` memerlukan server yang mengembalikan `index.html` untuk jalur apa pun. Hosting statis murni (tanpa Worker/rewrite) akan memberi 404 pada muat langsung `/surah/2/255`. Konfigurasi Cloudflare proyek ini sudah memakai Worker dengan aset, jadi aman; `vite preview` dan `wrangler dev` juga melakukannya.
- **Menguji apakah sudah tayang**: `npm run check:deploy` memeriksa situs produksi dan menyebut URL bersih sudah/belum aktif. Jalankan setelah merge. URL bersih pada situs produksi **tidak akan berfungsi sebelum PR di-merge dan Cloudflare selesai deploy**, meskipun build lokal sudah lulus — menghasilkan 404.
- **Belum diuji**: bar "Buka di aplikasi" dan `/buka.html` tidak muncul di APK 1.4.49 pada perangkat fisik (deteksi sudah diuji unit; WebView sungguhan baru terlihat setelah build Play dipasang).
- **Belum diuji**: pembukaan tautan bersih dari WhatsApp ke APK di perangkat fisik. Uji manual: kirim `https://quran.cgs.my.id/surah/2/255` ke diri sendiri, ketuk, pastikan terbuka di aplikasi. Bila WhatsApp tetap membuka peramban dalam aplikasinya, ketuk banner **Buka di aplikasi** di beranda — jalur itu memakai `intent://` sehingga tidak bergantung pada App Links.
- **Catatan 22 November 2026**: AAB 1.4.38 di Play dibuat dari commit `4863179` (run Android #202) yang manifest-nya **hanya** mengklaim beranda (`path="/"`), jadi `/surah/2/255` memang tidak mungkin terbuka di aplikasi — bukan kesalahan pengaturan HP. Diperbaiki pada 1.4.39: filter lengkap + `pathPrefix`, dan banner "Buka di aplikasi" untuk peramban dalam aplikasi.

### Audit 22 November 2026 (1.4.40) — perbaikan setelah audit menyeluruh

Delapan cacat ditemukan dan diperbaiki; semuanya punya tes regresi di `tests/unit.test.mjs` (132 tes lulus).

| Cacat | Akibat sebelum diperbaiki | Perbaikan |
|---|---|---|
| `appLinkRoute` membuang query | `/salat?adzan=subuh` dan `/surah/2?resume=1` dari WhatsApp terbuka di halaman yang benar tetapi tanpa maksudnya — adzan tidak berbunyi, posisi bacaan tidak dilanjutkan. | Query dipertahankan; `?adzan=` tetap dibuang khusus setelah dipakai. |
| `?adzan=` hanya dibaca sekali saat aplikasi start | Di APK, tautan App Link tiba lewat `appUrlOpen` **setelah** modul dievaluasi — adzan tidak pernah diputar dari tautan. | Diperiksa juga pada setiap `qk:route`; hanya parameter `adzan` yang dihapus, query lain (`inboxOpen`) utuh. |
| `manifest.webmanifest` pintasan masih `/#/lanjut` | Pintasan PWA memakai bentuk hash lama padahal router sudah History API; rawan berhenti bekerja. | Semua pintasan memakai URL bersih (`/lanjut`, `/quran`, `/murottal`, `/salat`); tes memastikan tiap pintasan adalah rute nyata. |
| `sw.js` membuka notifikasi di `/#/…` | Ketukan notifikasi (adzan, kotak masuk) memakai URL hash lama; adzan dikirim lewat `#`, bukan `?adzan=`. | Notifikasi membuka URL bersih; adzan diteruskan sebagai `?adzan=<waktu>`. |
| Tombol tutup bar "Buka di aplikasi" mati setelah navigasi | `render()` mengganti `innerHTML`, sehingga penangan `onclick` pada tombol lama hilang — bar tidak bisa ditutup. | Satu pendengar klik di wadah bar; `attached` baru diset setelah semua syarat lolos. |
| `decodeURIComponent` melempar pada persen rusak | Tautan terpotong (`/surah/%E0%A4`) menghasilkan halaman **kosong tanpa pesan** karena render berhenti sebelum menggambar apa pun. | `decodeParam()` baru di router; URL rusak tetap merender halaman dengan pesan wajar. |
| `.btn-ghost` dipakai tetapi tidak ada di CSS | Tombol "Buka di Chrome" pada panduan pemasangan tampil seperti tombol biasa, tak terbedakan dari aksi utama. | Aturan `.btn-ghost` ditambahkan di `main.css`. |
| Tes E2E memakai `location.hash` | Router tidak lagi mendengarkan `hashchange`; `go()` di smoke test tidak berpindah halaman sehingga tes memberi hasil palsu. | Semua E2E memakai `history.pushState` + `popstate` dan URL bersih. `live.mjs` (dijalankan CI) juga ikut diperbarui. |
| `/offline` tertutupi `offline.html` | **Ditemukan di produksi** saat verifikasi pasca-merge 1.4.41: Cloudflare memetakan `offline.html` → `/offline` **dan aset statis dilayani sebelum Worker**, jadi permintaan `/offline` tidak pernah sampai ke Worker — halaman Kelola Offline menampilkan halaman darurat "Anda sedang offline" dan pengguna tidak bisa mengunduh surah untuk offline. | Halaman darurat diganti nama menjadi `public/offline-fallback.html` (dirujuk `sw.js` dan `vite.config.js`), sehingga tidak ada lagi nama berkas statis yang sama dengan rute aplikasi. Worker tidak bisa memperbaiki ini dari sisi kode karena tidak dipanggil. Tes baru `tidak ada berkas statis yang menutupi rute aplikasi` gagal bila nama bentrok muncul lagi. |

### Audit 27 November 2026 (1.4.49) — pemberitahuan "Buka di aplikasi" bocor ke dalam APK

Laporan pengguna dari build Play Store `id.cgs.quranku`: di halaman **Lainnya** muncul bar
"Buka di aplikasi QuranKu", dan menekannya membuka halaman perantara `/buka.html`
("Sebaiknya dibuka di aplikasi QuranKu") dengan alamat `https://localhost/` — di dalam aplikasi itu sendiri.

| Cacat | Akibat sebelum diperbaiki | Perbaikan |
|---|---|---|
| `isInAppBrowser()` mengenali WebView lewat `; wv)` | WebView Capacitor memakai penanda yang sama dengan WebView WhatsApp, jadi aplikasi mengira dirinya peramban dalam aplikasi. | `isNativeShell()` baru di `src/services/platform.js` (bridge Capacitor atau origin `https://localhost` / `capacitor://localhost`); `isInAppBrowser()` menerima opsi `nativeShell`/`origin` dan selalu `false` untuk shell native. `attachAppOpener()` juga berhenti lebih awal bila `isNativeShell()`. |
| `public/buka.js` memakai deteksi yang sama | Halaman perantara dirender di dalam APK (URL `https://localhost`, tanpa makna bagi pengguna). | Bila berjalan di shell native, `buka.js` langsung `location.replace('/#<rute>')` sehingga rute tujuan dibuka tanpa perantara dan tanpa `intent://`. |
| Catatan rilis Play tertinggal satu versi | `npm test` gagal di `main`: judul catatan teratas 1.4.47 padahal `package.json` 1.4.48. | `.github/workflows/version.yml` kini ikut menyunting judul catatan teratas ke versi baru (dan meng-`git add` berkasnya); tes memastikan langkah itu ada. |

| Ajakan "Pasang" memakai dialog PWA di Android | Chrome Android menawarkan `beforeinstallprompt`, dan `installApp()` memakainya lebih dulu — pengguna memasang **aplikasi web kedua** di samping APK dari Play Store (dua ikon, data terpisah). | `installTarget()` baru: Android → Play Store (dialog PWA tidak pernah dipakai), iOS → panduan Tambah ke Layar Utama (belum ada aplikasi App Store), desktop → dialog PWA. Teks banner/kartu dipilih `installCopy()`. |
| Versi pembaruan tidak sinkron dengan Play Store | Nomor versi di aplikasi adalah versi build (`package.json`), yang biasanya lebih baru daripada rilis Play; pengguna APK bisa melihat angka yang tidak ada di Play. | Endpoint `/api/play/version` (Worker, cache 6 jam) membaca versi tayang di halaman Play. Halaman Pengaturan APK menampilkan versi Play + tombol **Buka Play Store** (`market://`), kotak masuk APK memberi notifikasi `Pembaruan di Play Store` yang membuka Play, dan web menampilkan perbandingan versi Play di kartu yang sama. Endpoint gagal/markup berubah → baris disembunyikan, tidak ada gangguan. |

| Bar "Buka di aplikasi" butuh dua ketukan | Tombol bar menuju `/buka.html`, lalu pengguna harus menekan tombol kedua di halaman itu. Di WebView WhatsApp, navigasi intent baru dijalankan pada ketukan pengguna, jadi pengalaman nyata terasa seperti "tautannya tidak membuka aplikasi". | Tombol bar kini **langsung** `intent://…;package=id.cgs.quranku;S.browser_fallback_url=<Play>` — satu ketukan. `/buka.html` tetap ada untuk tautan lama, dengan catatan tentang PWA yang terpasang. |
| PWA terpasang merebut tautan | WebAPK mendaftarkan scope `/` untuk `quran.cgs.my.id`, sehingga sistem mengarahkan tautan ke versi web, bukan APK. | Situs tidak lagi menawarkan PWA di Android, `manifest.webmanifest` memakai `prefer_related_applications: true` + `related_applications` (Play), dan pengguna diarahkan menghapus PWA yang sudah terpasang ([ANDROID.md](ANDROID.md#tautan-dari-whatsapp-dan-pwa-merebut-tautan)). |

| Tautan domain cadangan tidak membuka aplikasi | Hanya `quran.cgs.my.id` yang diklaim di manifest, sehingga tautan `quran-cgs.appwnr.workers.dev` jatuh ke peramban; `appLinkRoute()` juga menolak origin lain. | Manifest mengklaim dua host (5 filter, semuanya `autoVerify`), `appLinkRoute()` menerima `APP.origin` + `APP.mirrors`, dan `npm run check:deploy` memeriksa assetlinks kedua domain (Android 7–11: satu host gagal = semua gagal). |

| `assetlinks.json` produksi ≠ repo | Berkas di `https://quran.cgs.my.id/.well-known/assetlinks.json` memuat **tiga** sertifikat dan relation `get_login_creds`, sedangkan repo hanya satu dan tanpa relation itu. Deploy berikutnya akan **menghapus** dua kunci lama, dan App Links mati pada perangkat yang APK-nya ditandatangani kunci tersebut. | Repo disamakan dengan produksi: tiga sidik jari (`56:45:F6:…`, `FC:42:AC:…`, `09:07:89:…`), relation tetap hanya `handle_all_urls`. Tes baru mewajibkan kunci app signing Play ada dan upload key CI tidak terdaftar. |

Jalur yang **tetap** berlaku di situs: peramban dalam aplikasi WhatsApp/Instagram/LINE/TikTok/Telegram
masih melihat bar "Buka di aplikasi" dan halaman perantara, karena keduanya memang ditujukan untuk
peramban eksternal. Ajakan memasang PWA di APK sudah dimatikan sejak awal (`shouldOfferInstall()`
memeriksa `isNativePlatform()`), jadi yang bocor hanya dua komponen ini.

## Pembaruan 1.1.0

- **Ikon PWA/APK tidak berganti — diperbaiki.** Penyebab: Service Worker menyimpan `manifest.webmanifest` dan berkas ikon di cache runtime tanpa batas waktu, dan nama berkas ikon tidak berubah, sehingga peramban menganggap ikon sama. Sekarang: nama ikon berversi (`*-v2.png`), manifest selalu diambil dari jaringan, cache runtime lama dibuang (`quranku-runtime-v2`). APK: `versionCode` kini naik otomatis di CI (sebelumnya selalu 1).
- **Mode baca baru "Halaman"**: satu halaman Mushaf Madinah per lembar, digeser ke samping (kanan → kiri). Tab mode: Terjemahan · Mushaf · Halaman. Ikon aksi per ayat (putar, bookmark, tafsir, salin, bagikan, lainnya) dan garis kemajuan surah.
- **Ayat pilihan**: 100 ayat (sebelumnya 33), berganti tepat tengah malam waktu perangkat, diperbarui saat aplikasi kembali ke layar, tombol "ayat lain", putar, bagikan.
- **Doa Wudhu & Wirid Setelah Salat**: `src/data/dzikir.json`, disalin apa adanya dari `fitrahive/dua-dhikr` (MIT) lewat `scripts/gen-dzikir.mjs`; tiap bacaan mencantumkan rujukan hadis.
- Uji: qari tidak ganda, ayat pilihan, ikon berversi, dzikir (unit); mode Halaman, wirid, ayat pilihan (E2E).

## Pembaruan 1.2.0 — Adzan otomatis

- **Adzan otomatis** (Jadwal Salat → kartu "Adzan otomatis", bisa On/Off, per waktu salat, pilihan muazin, tombol Coba).
  - Aplikasi terbuka/aktif di latar belakang: suara adzan diputar otomatis tepat waktunya (`src/services/adzan.js`).
  - Aplikasi ditutup: Worker (cron tiap menit) menghitung jadwal tiap pelanggan dan mengirim **Web Push** (`functions/lib/adzan.js`, `functions/lib/webpush.js`, `functions/api/push.js`, tabel D1 `push_subs`). Kunci VAPID dibuat otomatis dan disimpan di D1 (atau isi secret `VAPID_PUBLIC_KEY` + `VAPID_PRIVATE_JWK`).
  - **Batasan platform web:** saat PWA tertutup, yang berbunyi adalah nada notifikasi perangkat, bukan rekaman adzan; adzan diputar setelah pemberitahuan diketuk. Fitur adzan belum tersedia pada antarmuka Android native 1.4.0.
  - **Imsak** (Subuh − 10 mnt) dan **Tarhim** (Subuh − 15 mnt): pemberitahuan, hanya bulan Ramadan (kalender Umm al-Qura + koreksi hari pengguna). Belum ada rekaman tarhim dari sumber tepercaya, jadi tanpa audio.
  - Suara adzan: `cdn.aladhan.com` (6 rekaman yang tercantum di aladhan.com/play), diperiksa oleh `tests/live/adzan.mjs`.
- **Kompas kiblat** baru: piringan SVG berderajat, penanda Ka'bah, pusat derajat, cahaya & getar saat tepat kiblat, kartu statistik.
- **Versi naik otomatis** tiap merge ke `main` (`.github/workflows/version.yml`, patch +1); workflow yang sama menyunting judul catatan rilis Play teratas agar tidak tertinggal satu versi.
- **Versi Play Store** dibaca server dari halaman publik Play (`/api/play/version`, cache 6 jam) dan dipakai halaman Pengaturan + kotak masuk, karena APK hanya bisa diperbarui lewat Play — bukan lewat bundel web yang lebih baru.

## Pembaruan 1.3.0 — Navigasi mengambang, baca tanpa gangguan, Murottal & Asmaul Husna baru

- **Versi & pembaruan PWA terpasang.** Build menulis `version.json` (tidak pernah di-cache). Aplikasi membandingkannya saat dibuka / kembali ke layar dan memasang versi baru sendiri (`checkForUpdate` di `src/services/offline.js`). Di **Lainnya** ada kartu versi + tombol **Periksa**.
  - Catatan: angka "versi" di *Info aplikasi* Android untuk PWA yang dipasang lewat Chrome (WebAPK) dibuat oleh Chrome, **bukan** versi QuranKu, dan tidak bisa diatur dari situs. Versi web ada di Lainnya/Tentang; APK native memakai versi `package.json`.
  - `version.yml`: bila PR sudah menaikkan versi sendiri, angka itu dipakai apa adanya; selain itu patch +1.
- **Navigasi bawah mengambang** dengan tombol tengah bulat terangkat (Quran). Di ponsel, halaman baca tampil tanpa navigasi bawah.
- **Baca tanpa gangguan**: pada mode Mushaf & Halaman, menyentuh teks ayat tidak membuka apa pun; terjemahan & aksi dibuka dengan menyentuh **nomor ayat**.
- **Murottal**: pemutar baru (piringan berputar, riak, ekualiser saat memutar), baris surah aktif ditandai, pengaturan pemutar dilipat.
- **Asmaul Husna**: kartu baru, ayat QS. Al-A'raf 7:180 (diambil dari sumber teks aplikasi), tampilan detail dengan Sebelumnya/Berikutnya/Salin.

## Pembaruan 1.3.1 — Asmaul Husna v2, popup infaq, minimal Rp1.000

- **Asmaul Husna** memakai data v2 (`wnr-code/asmaul_husna` commit `6dad7b4`): makna, faedah/amalan, rujukan ayat (dapat disentuh → membuka ayatnya). Hasil pemeriksaan: 99 nama lengkap; 101 rujukan ayat semuanya menunjuk ayat yang ada; 4 nama (Al-Waajid, Al-Maani', Adh-Dhaarr, An-Naafi') berujukan hadits bilangan Asmaul Husna, bukan ayat. Metadata sumber menyebut penyusunan dibantu AI (Gemini) — makna/faedah belum ditinjau ustaz.
- **Popup infaq** mengikuti protokol skrip resmi penyedia (`?embedId=0&ref=…` + pesan `embed.openModal`). Tidak bisa diuji otomatis (penyedia memblokir bot) → perlu dicoba di HP. Tombol "Buka halaman pembayaran" selalu ada di bawah popup.
- **Nominal minimal Rp1.000** (`INFAQ_UNIT_PRICE = "1000"`); harga unit di akun penyedia harus disamakan.

## 1.3.2

- **Teks bacaan lebih rapat & rapi**: teks Arab pada mode Mushaf/Halaman tidak lagi rata kiri-kanan (yang merenggangkan spasi antarkata di layar sempit) melainkan rata tengah dengan spasi alami; bawaan ukuran font 28px dan tinggi baris 2,1 (pengguna yang masih memakai bawaan lama ikut dipindahkan; tetap bisa diatur lewat tombol Aa).
- **Tandai teks**: tekan lama/pilih kata pada ayat → muncul menu kecil (Salin, Tandai/Hapus tanda, Bookmark, Bagikan, Lainnya). Tanda disimpan di perangkat (`quranku:tanda`), dibulatkan ke kata utuh agar sambungan huruf Arab tidak rusak. Ketuk tanda untuk menghapusnya.
- Audit fitur: semua rute diperiksa pada lebar 360px & 412px (terang/gelap) — tanpa error JavaScript; smoke 25/25, infaq 4/4, fallback 4/4.
- Belum: tanda belum ikut dalam cadangan/pulihkan data; tekan lama di ponsel sungguhan belum diuji (hanya simulasi seleksi di Chromium).

## 1.3.3

- **Pasang aplikasi (PWA) di semua peramban**: sebelumnya kartu "Pasang QuranKu" hanya muncul bila peramban mengirim `beforeinstallprompt` (Chrome/Edge), sehingga di Firefox, Opera, Samsung Internet, Mi Browser, dan peramban dalam aplikasi tidak ada jalan memasang. Sekarang ajakan tampil di Beranda (bisa ditutup, ditawarkan lagi setelah 14 hari) dan kartu di Lainnya selalu ada selama belum terpasang. Bila dialog bawaan tidak tersedia, muncul panduan langkah sesuai peramban + tombol "Buka di Chrome" (`src/services/install.js`).
- Belum diuji di ponsel sungguhan: nama menu tiap peramban dapat berbeda antarversi; tautan `intent://` ke Chrome hanya berlaku di Android.

## 1.3.4

- **Alamat cadangan otomatis**: utama `https://quran.cgs.my.id`, cadangan `https://quran-cgs.appwnr.workers.dev` (Worker yang sama). Bila alamat yang sedang dipakai mati (gagal jaringan/DNS/SSL atau galat Cloudflare 52x/530), permintaan `/api`, `/data`, `/version.json` diulang ke alamat lain (`src/services/failover.js`), dan Service Worker mengambil berkas yang belum tersimpan dari alamat lain (`sw.js`). Setelah beralih, cadangan dipakai 3 menit lalu utama dicoba lagi. Worker memberi CORS hanya untuk dua alamat resmi; berkas statis publik `Access-Control-Allow-Origin: *`.
- Android TWA lama (hingga 1.3.x): alamat cadangan dijadikan origin tepercaya + tautan aplikasi. Mulai 1.4.0 APK tidak lagi memakai TWA; lihat bagian Android native.
- **Batas**: perangkat yang BELUM PERNAH membuka aplikasi tidak bisa dialihkan otomatis saat domain utama mati (tidak ada kode yang sempat berjalan) — harus membuka alamat cadangan langsung; data lokal (bookmark, pengaturan) terpisah per alamat. APK tetap membuka alamat utama; saat mati ia memakai tampilan tersimpan + data dari cadangan.
- Belum diuji terhadap domain yang benar-benar mati (hanya uji unit); `workers_dev = true` ditetapkan di `wrangler.toml`.

## 1.3.5

- **Lisensi MIT**: berkas `LICENSE`, `package.json` (`license`, `author`, `repository`), bagian Lisensi di README dan di aplikasi (Tentang → Lisensi, dengan tautan kode sumber). MIT hanya untuk kode; konten pihak ketiga mengikuti pemiliknya.
- **Tentang & Sumber Data diperbarui**: ringkasan fitur, pustaka perangkat lunak (Vite, qrcode-generator, Fontsource, Android Browser Helper), layanan (Cloudflare Workers & D1 + alamat cadangan, Web Push, Trakteer), daftar ayat pilihan; keterangan privasi menyebut data adzan otomatis.
- README ditulis ulang mengikuti fitur 1.3.x.

## 1.3.6

- **Infaq: alur diganti** karena popup sematan tetap 404. *Lanjut bayar* kini langsung membuka halaman pembayaran di tab baru dengan jumlah unit yang sama (`/tip?quantity=N`); aplikasi menunggu dan mengonfirmasi otomatis (webhook), lalu menutup tab tersebut. Kode popup/iframe, `embedUrl`, dan izin `frame-src` dihapus.
- Belum diuji terhadap Trakteer sungguhan: apakah jumlah unit benar-benar terisi dan webhook sampai — perlu dicoba di HP.

## 1.3.7

- **Cuplikan tautan media sosial**: tag Open Graph + Twitter Card + JSON-LD di `index.html`, gambar `public/og-image.jpg` (1200×630, dibuat `npm run gen:og`). Berlaku untuk WhatsApp, Facebook, Telegram, X, LinkedIn, dll.
- Batas: aplikasi memakai alamat `#/…`, yang tidak dibaca perayap media sosial — semua tautan (termasuk tautan ayat) menampilkan cuplikan yang sama. Cuplikan per surah/ayat memerlukan alamat tanpa `#` yang dirender Worker (belum dibuat).
- Belum diuji dengan perayap sungguhan (Facebook Sharing Debugger / WhatsApp) — hanya uji unit atas tag dan ukuran gambar.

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

## 1.3.14 — Kalender: rincian tanggal, catatan & pengingat

- Ketuk tanggal → lembar rincian: tanggal Masehi/Hijriah, keterangan hari besar (`ISLAMIC_DAYS[].desc`), amalan terkait (puasa Senin/Kamis, Ayyamul Bidh, tasyrik, Ramadan, Jumat).
- Catatan pribadi per tanggal (tambah/ubah/hapus, maks. 20 × 300 karakter) di `localStorage` `quranku:kalender` — tidak dikirim ke server dan tidak ikut cadangan.
- Pengingat opsional (jam): PWA memeriksa catatan melalui `startReminderLoop` selama browser aktif; tidak ada push server. Di APK Android, pengingat kalender dijadwalkan native lewat `AlarmManager` untuk notifikasi sistem saat aplikasi tertutup (dalam horizon 14 hari; mengikuti izin dan kebijakan baterai perangkat).
- Tanda titik di sel (hari besar/catatan/pengingat), daftar "Catatan bulan ini" dan "Hari besar terdekat".
- Keterangan hari besar disusun dari pengetahuan umum; **belum ditinjau ustaz**.
- Uji: `tests/calendar.test.mjs`, `tests/e2e/calendar.mjs`.

## 1.3.15 — Kalender: tanggal merah & pasaran Jawa

- Pasaran (Legi, Pahing, Pon, Wage, Kliwon) dihitung dari siklus 5 hari; acuan uji: 17-8-1945 Jumat Legi, 6-6-1901 Kamis Pon, 1-1-1970 Kamis Wage, 14-2-2024 Rabu Legi (`src/utils/javanese.js`).
- Libur nasional 2026 & 2027 dari SKB 3 Menteri, cuti bersama 2027 (`src/data/libur-nasional.js`). Cuti bersama 2026 tidak dimuat. Tahun lain: perkiraan (tanggal tetap, Paskah hitungan, hari besar Islam menurut kalender aplikasi), tanpa Imlek/Nyepi/Waisak — **perlu diperbarui tiap SKB baru terbit**.
- Minggu & libur nasional berwarna merah; cuti bersama jingga.

## 1.3.16 — Doa sebelum berwudhu dari NU Online

- Enam bacaan sebelum berwudhu (ta‘awudz, basmalah, dua tahmid, ta‘awudz dari was-was setan, dua kalimat syahadat) disalin apa adanya dari <https://islam.nu.or.id/doa/doa-sebelum-berwudhu-M7e7B> (Alhafiz Kurniawan, 14-12-2020; mengutip Hasyiyatus Syarqawi hlm. 52). Menggantikan entri "Bismillāh" dari fitrahive/dua-dhikr.
- Doa sesudah berwudhu dan wirid setelah salat tetap dari fitrahive/dua-dhikr.
- Data di `src/data/dzikir.json` (`from: "nu"`, `sourceNU`); atribusi di halaman Doa Wudhu dan Tentang → Sumber data.

## 1.3.17 — Doa Harian: tata letak & wirid dari NU Online

- Tata letak kartu doa/zikir dirapikan: judul tidak lagi terjepit label "Dibaca Nx" (dulu melebar keluar layar di tab Wirid Salat), teks Arab dalam panel sendiri, catatan dan sumber terpisah di kaki kartu, empat tab muat tanpa terpotong pada lebar ≥ 360 px.
- Wirid setelah salat diganti dengan susunan 13 langkah dari <https://islam.nu.or.id/shalat/susunan-bacaan-wirid-sesudah-shalat-lima-waktu-aLgk4> (Mahbib Khoiron, 2-7-2017; susunan KH Muhammad bin Abdullah Faqih, Langitan). Teks Arab disalin apa adanya.
- Artikel NU hanya memuat teks Arab. **Latin dan arti zikir disusun QuranKu, belum ditinjau ustaz**; ayat Al-Qur'an (Ayat Kursi, Al-Baqarah 285–286, Ali Imran) diberi tautan ke mushaf, tanpa Latin/arti di kartu.
- Doa sesudah wudhu masih dari fitrahive/dua-dhikr; doa sehari-hari masih dari EQuran.id.

## 1.3.18 — Doa: lafaz saja, ukuran Arab, bagikan, ikon font

- Bilah tampilan di halaman Doa (semua tab): tombol **Arti** dan **Latin** (tampil/sembunyi) serta **Arab: Normal/Besar/Lebih besar**. Pilihan disimpan di `localStorage` `quranku:doa-tampilan`.
- Tombol **Bagikan** di tiap doa → lembar pilihan WhatsApp, Telegram, Facebook, X, "Lainnya" (menu bagikan bawaan perangkat bila tersedia), dan Salin teks. Teks berisi judul, Arab, Latin, arti, sumber, dan tautan `…/doa/<tab>` (`src/utils/doa-share.js`). Facebook hanya menerima tautan, sehingga teks ikut disalin.
- Tab Al-Qur'an kini juga punya tombol Salin.
- Ikon font: subset Font Awesome Free 6.7.2 (13 glif, ±2,5 KB) di `public/fonts/qk-icons-*.woff2`, lisensi di `public/fonts/LICENSE-fontawesome-free.txt`. Dipakai di halaman Doa; bagian lain aplikasi masih memakai ikon SVG.
- Tautan media sosial tidak dapat diuji sampai terkirim dari sandbox; hanya bentuk URL yang diuji.

## 1.3.19 — Doa penutup wirid salat dari Quran NU Online

- Langkah 13 wirid setelah salat kini berisi doa usai salat fardu (dua kartu: pujian & shalawat; permohonan) dari <https://quran.nu.or.id/doa/doa-shalat> bagian "Doa Usai Shalat Fardhu" — Arab, Latin, dan arti dari NU.
- Teks Arab disalin apa adanya dari halaman NU (bukan dari transkripsi tangkapan layar). Perbaikan salah ketik yang dilakukan: Latin "wa âlihi sayyidinâ" → "wa âli sayyidinâ", "Allâḫumma" → "Allâhumma", "sayyidinâ Muḫammadun" → "sayyidunâ Muḫammadun", "raḫmatikâ" → "raḫmatika", "ḫasanatanwa" → "ḫasanatan wa", "‘adzaban-nâri" → "‘adzâban-nâri"; kalimat Latin "Wa na‘ûdzu bika min syarri …" yang tidak ada di halaman NU ditambahkan mengikuti teks Arabnya; arti "jimat ampunanmu" → "ketetapan ampunan-Mu".
- Halaman yang sama memuat wirid lengkap versi NU dengan Latin dan arti (susunannya berbeda dari artikel Langitan yang dipakai di langkah 1–12) — kandidat pengganti Latin/arti buatan QuranKu.

## 1.3.20 — Doa wudhu & wirid/doa usai salat seluruhnya dari Quran NU Online

- **Tahap 1 dari migrasi ke <https://quran.nu.or.id/doa>** (16 kategori, 180 bacaan). Yang sudah dimuat: "Doa Wudhu" (11 bacaan → 17 kartu) dan "Doa Shalat" bacaan 1/20 "Doa Usai Shalat Fardhu" (wirid 13 langkah + doa). Arab, Latin, dan arti dari NU; Latin/arti buatan QuranKu dan data fitrahive/dua-dhikr serta artikel islam.nu.or.id (Langitan, Hasyiyatus Syarqawi) tidak dipakai lagi.
- **Belum dimigrasikan:** 19 bacaan lain di "Doa Shalat" dan 14 kategori lain (Keseharian, Rezeki, Tolak Bala, Kesehatan, Perjalanan, Ilmu, Waktu Tertentu, Kualitas Diri, Pernikahan, Hamil & Persalinan, Doa para Nabi, Baca Al-Qur'an, Haji & Umrah, Kematian). Tab "Sehari-hari" masih dari EQuran.id; tab "Al-Qur'an" masih dari data mushaf aplikasi.
- Halaman NU tidak memberi judul untuk tiap potongan bacaan; judul kartu (mis. "Saat berkumur", "Tahlil") dan pembagian bagian (Sebelum/Saat/Setelah wudhu; Wirid/Doa) disusun QuranKu berdasarkan isi dan urutan halaman.
- Perbaikan salah ketik terhadap halaman NU: Latin istighfar ("ash ḫâbil-huquq" → "ashḫâbil-ḫuqûqi", "walijami`il" → "wa lijamî‘il", ditambah "minhum"), arti istighfar ("sahabat-sahabat yang aku masih memiliki hak atasku" → "orang-orang yang memiliki hak atasku"), Latin Al-Fatihah ("mustqîm" → "mustaqîm"), Latin Ayat Kursi (ditambah "Allâhu" di awal), Latin "lâ ilâha illâhu wahdahu" → "illallâhu", arti "milikinya" → "milik-Nya"; penanda "×٣ / 3x / 33x" dipindah ke label "Dibaca N×"; tasbih/tahmid/takbir dipecah jadi tiga kartu agar penghitung berfungsi. Teks Arab tidak diubah.
- UI: judul bagian **Wirid** / **Doa** (warna berbeda, garis tepi kartu, label jenis di tiap kartu), tombol centang "sudah dibaca", bilah progres + "Ulangi"; penghitung yang penuh otomatis menandai kartu. Tanda hanya bertahan selama aplikasi terbuka. Tab "Wirid Salat" → "Usai Salat".
- Jadwal salat dari Lembaga Falakiyah NU: **belum dikerjakan** (belum ditemukan sumber data/API resminya).

## 1.3.21 — Doa harian per kategori (Quran NU Online), bagikan Asmaul Husna, beranda

- **Doa harian** kini dari Quran NU Online, tersimpan di aplikasi (offline) dan disusun per kategori seperti sumbernya: Keseharian 19, Rezeki 9, Tolak Bala 13, Kesehatan 5, Perjalanan 7, Ilmu 9 (62 doa). Salinan mentah di `scripts/nu-doa/*.txt`, diubah ke `src/data/doa-nu.json` dengan `node scripts/build-nu-doa.mjs` (menolak slug ganda). Judul doa dari sitemap quran.nu.or.id; batas antar-doa untuk kategori yang jumlah bloknya ≠ jumlah doa (Rezeki, Perjalanan, Ilmu) dicek ke halaman tiap doa.
- Doa harian dari EQuran.id **dibuang** (`src/api/doa-api.js`, `API.equranDoa`) supaya tidak ada doa ganda dari dua sumber.
- **Belum dimigrasikan (8 kategori):** Waktu Tertentu 12, Kualitas Diri 10, Pernikahan & Rumah Tangga 10, Hamil & Persalinan 7, Doa para Nabi di Al-Qur'an 14, Baca Al-Qur'an 7, Doa Shalat (19 sisanya), Haji & Umrah 21, Kematian 6. "Sumber & keterangan" tiap doa (rujukan kitab) juga belum disalin.
- **Teks doa harian tidak dikoreksi** (permintaan pemilik, 1.3.22): Arab, Latin, dan arti persis seperti halaman NU, termasuk yang tampak salah ketik (mis. "kependudukan", "anugerahmu-Mu"). Yang berbeda hanya teknis: tanda kutip pembungkus arti dan karakter tak terlihat dibuang, bacaan dua baris dijadikan satu baris.
- Sumber hanya di kaki halaman (`.src-foot`) dengan keterangan singkat; tidak lagi di tiap kartu.
- Asmaul Husna: tombol **Bagikan** (WhatsApp, Telegram, Facebook, X, Lainnya, Salin) lewat `src/components/share-sheet.js` yang dipakai bersama halaman Doa.
- Beranda: salam bertulisan Arab, ikon font sesuai waktu (pagi/siang/sore/malam), penyemangat acak dari `src/data/mutiara.js` — potongan terjemahan ayat dengan rujukan, **belum dicocokkan kata per kata dengan terjemahan Kemenag**.
- Halaman Tentang: entri EQuran doa dihapus, Font Awesome Free ditambahkan (sebelumnya tidak tercantum), entri NU diperbarui.
- Jadwal salat Lembaga Falakiyah NU: belum dikerjakan.

## 1.3.23 — Semua teks doa persis seperti Quran NU Online; sumber di README & Tentang diperbarui

- Koreksi QuranKu pada wirid/doa usai salat (1.3.19–1.3.20) **dibatalkan** setelah dicocokkan ulang dengan halaman `doa-shalat/doa-usai-shalat-fardhu`: Latin dan arti kembali seperti NU (termasuk "mustqîm", "illâhu wahdahu", "milikinya", "jimat ampunanmu", "âlihi sayyidinâ", dan kalimat "wa na‘ûdzu bika…" yang tidak ada di Latin NU). Catatan koreksi di bagian 1.3.19/1.3.20 di atas tidak berlaku lagi.
- Yang tetap berbeda dari halaman NU (teknis, bukan kata): tanda ‘ain yang di NU ditulis dengan backtick ditulis ‘; penanda "×٣ / 3x / 33x" dipindah ke label "Dibaca N×"; tasbih/tahmid/takbir tiga kartu; tanda kutip pembungkus arti dibuang.
- Doa wudhu tidak dicocokkan ulang pada putaran ini (sejak awal disalin tanpa koreksi).
- README (tabel Sumber data, daftar fitur), halaman Tentang, kebijakan privasi, dan teks listing: doa EQuran.id & fitrahive/dua-dhikr dihapus, Quran NU Online dan Font Awesome ditambahkan.
- Versi di "Info aplikasi" Android untuk PWA (WebAPK) ditentukan Chrome, bukan aplikasi; versi sebenarnya ada di Lainnya → kartu versi. Produksi saat pemeriksaan: 1.3.20 (PR #26 belum di-merge).

## 1.3.24 — Layar pembuka (splash) dan tema kustom

- **Layar pembuka** ditulis langsung di `index.html` (HTML + CSS sebaris, `public/splash.js` untuk ucapan sesuai waktu): logo dengan cincin berdenyut, salam bertulisan Arab + Latin, titik pemuat, lalu memudar ketika halaman pertama siap (`hideSplash` di `src/app.js`). Di aplikasi terpasang ditahan ±1,4 detik agar salam terbaca; di peramban ±0,5 detik. Bila aplikasi gagal dimuat, CSS menutupnya sendiri setelah 8 detik. Menghormati "kurangi gerakan".
- Layar pembuka **bawaan sistem** (ikon + warna latar sebelum halaman dimuat, dari `manifest.webmanifest`) tidak dapat dianimasikan atau diberi tulisan; layar kustom tampil tepat setelahnya dengan warna latar yang sama.
- **Tema kustom** (Pengaturan → Tema → Kustom): 8 palet siap pakai + tiga warna pilihan (utama, aksen, latar). Variabel lain diturunkan di `src/utils/theme.js`; terang/gelap dikenali dari warna latar, warna utama digeser bila kontrasnya < 3. Disimpan di `settings.customTheme`, ikut ekspor/impor cadangan; variabel jadi disimpan di `quranku:theme-vars` supaya `public/theme-init.js` memasangnya sebelum render pertama.
- Batasan tema kustom: halaman baca Al-Qur'an memakai preset sendiri ("Aa"); beberapa hiasan berwarna tetap (garis emas ornamen, halaman kiblat/infaq) tidak ikut berubah. Diuji di Chromium desktop (390 px), belum di HP.

## 1.3.25 — Halaman Sumber Data terpisah

- Rute baru `#/sumber` (`src/pages/sources.js`): ucapan terima kasih kepada seluruh sumber, lalu daftar sumber. Alamat sumber ditulis sebagai teks dengan tombol **Salin** (bukan tautan aktif); hanya alamat `github.com` yang tetap tautan aktif.
- Halaman Tentang tidak lagi memuat daftar sumber, hanya ringkasan + tombol ke Sumber Data. Menu Lainnya dan Pengaturan punya entri "Sumber Data" sendiri.
- Nama sumber di footer halaman doa dan Asmaul Husna kini menuju `#/sumber`, tidak lagi membuka situs sumber.

## 1.4.0 — Antarmuka Android native

- APK Android dialihkan dari TWA ke aplikasi **Jetpack Compose**: tidak memuat situs dalam WebView dan tidak bergantung pada Chrome Custom Tabs. Beranda, tab bawah, Qur'an, doa, jadwal, kiblat, tasbih, Asmaul Husna, Tentang, dan Sumber Data memiliki tampilan Android tersendiri.
- Daftar surah (114/6236) dibundel dari metadata `quran-meta` (MIT). Teks Arab, Latin, dan terjemahan Kemenag dimuat dari EQuran.id dan dicache lokal per surah; bacaan yang belum pernah dibuka memerlukan internet.
- Data doa Quran NU Online, dzikir Wudhu/Usai Salat, dan Asmaul Husna disalin dari `src/data/` saat Gradle membangun APK; bisa dibaca offline.
- Jadwal salat dihitung lokal dengan model astronomis Kemenag 20°/18°, ihtiyat 2 menit, Asar Syafi'i; koordinat pusat kota bersifat perkiraan. Tampilkan catatan agar pengguna mencocokkan jadwal resmi.
- Kiblat menunjukkan bearing dari kota, **tanpa sensor kompas**. Tidak meminta GPS. Tasbih disimpan di preferensi lokal.
- **Belum dipindahkan ke APK native:** murottal/audio, tafsir, bookmark, kalender/catatan, target, adzan/pengingat, infaq, dan fitur offline PWA. Tetap ada di versi web/PWA.
- Build awal berhasil sebagai APK uji `QuranKu-1.4.0-uji.apk` (debug, satu tanda tangan sementara); APK release belum ditandatangani dengan kunci pemilik aplikasi.

## 1.4.1 — Stabilitas startup, Android 16, dan UI header

- Penanganan startup mengisolasi kegagalan pembacaan data offline agar aplikasi tetap menampilkan antarmuka dan memberi opsi coba lagi; preferensi lokal bertipe lama/rusak memakai nilai aman.
- Splash screen APK memakai Jetpack SplashScreen API dengan ikon vektor buku QuranKu dan warna latar yang mengikuti mode terang/gelap.
- Target SDK dan pengujian diarahkan ke Android 16 / API 36, sesuai batas pengiriman update Google Play yang berlaku sejak 31 Agustus 2026. CI menambahkan tes instrumentasi launch/asset pada emulator Android 16; ini belum menggantikan uji HP fisik atau Play Console Pre-launch report.
- Header beranda web dan native memisahkan salam Arab, salam waktu, dan tanggal dengan hierarki serta jarak yang lebih rapi; header tab dan halaman native memakai pola gradien/ornamen yang konsisten.
- Akar crash startup terkonfirmasi di emulator: Compose `painterResource()` diberi ikon peluncur adaptive XML (`R.mipmap.ic_launcher`), yang tidak didukung dan melempar `IllegalArgumentException`. Beranda dan Tentang kini memakai ikon buku `VectorDrawable` yang didukung.
- Uji instrumentasi `freshLaunchRendersHomeGreeting` serta `bundledContentLoadsAndPrayerDoaTabOpens` lulus pada emulator Pixel Android 16 / API 36; workflow [43796748819](https://github.com/wnr-code/quran-cgs/actions/runs/43796748819) juga membangun APK debug dan AAB validasi tanpa tanda tangan (tidak untuk unggah Play).
- Ini belum menggantikan uji HP fisik, Play Console Pre-launch report, penandatanganan dengan kunci upload pemilik, atau keputusan Google Play; belum ada klaim lulus Play Store.

## 1.4.16 — Tahlil Lengkap dan kotak masuk notifikasi

- **Tahlil & Doa Arwah Lengkap** ditambahkan sebagai tab/halaman tersendiri di Doa (28 langkah), berdasarkan pilihan “Lengkap” Quran NU Online: <https://quran.nu.or.id/tahlil>. Termasuk tawassul ahli kubur bernama yang sebelumnya terlewat; pemenggalan/judul dan sebagian arti dibuat lebih ringkas oleh QuranKu dan diberi catatan sumber. Tahlil ringkas dalam wirid Usai Salat tetap terpisah.
- **Lonceng notifikasi hanya di Lainnya** dengan badge belum dibaca dan satu animasi ringan saat jumlah belum dibaca bertambah; reduced-motion dihormati. Beranda tidak menampilkan lonceng.
- **Kotak masuk lokal `/notifikasi`** menyimpan pengumuman konten, pembaruan versi/build, serta pengingat yang sudah dikirim. Item dapat dibuka, ditandai sudah dibaca, atau dibaca semua; status tersimpan di perangkat.
- Push PWA menyimpan/menautkan item meski aplikasi belum terbuka; notifikasi native Android mencatat hingga 100 item dan menyimpan riwayat baca. Buka notifikasi menandai item sebagai dibaca sebelum aplikasi dibawa ke depan.
- **Validasi lokal:** `npm test` lulus 72/72 dan `npm run cap:sync` berhasil; tidak ada JDK/Android SDK untuk menjalankan Gradle secara lokal. Secara terpisah, Android CI run 44012564187 pada commit kode `092afa714a1ea65b9b4255611c61060bb35d7b6e` lulus dan mengunggah APK/AAB bertanda tangan; hasil remote bukan build lokal. Rincian dan tautan unduhan ada di [panduan Android](ANDROID.md).

## Audit lokasi GPS Android ("Gunakan lokasi saya" gagal)

- **Gejala yang dilaporkan:** di APK, tombol **Gunakan lokasi saya** selalu berakhir dengan notifikasi "lokasi tidak ditemukan"; baru berhasil setelah memilih lokasi manual, menutup aplikasi, lalu mencoba beberapa kali.
- **Temuan audit:** (1) batas waktu `getCurrentPosition` hanya 15 detik tanpa percobaan ulang, sehingga GPS dingin/ruang tertutup hampir selalu timeout; (2) semua kode error selain izin-ditolak dan lokasi-mati dipetakan ke satu pesan generik "Lokasi tidak dapat ditentukan" tanpa langkah lanjutan; (3) promise plugin yang tidak pernah selesai (aplikasi sempat ke latar saat dialog izin) membuat tombol tetap nonaktif sampai aplikasi ditutup; (4) pencarian nama wilayah hanya memakai Nominatim, yang bisa menolak permintaan dari WebView; (5) manifest tidak menandai perangkat keras lokasi sebagai opsional.
- **Perbaikan:** batas waktu 20 detik + fallback `watchPosition` 20 detik (selalu `clearWatch`), pemeriksaan ulang izin lalu satu percobaan kedua bila kegagalan masih bisa dipulihkan, batas waktu keseluruhan 45 detik agar tombol tidak menggantung, pesan spesifik per kode `OS-PLUG-GLOC-*` (izin, layanan lokasi, Play Services, sinyal) yang tampil di kartu lokasi, cache lokasi dibatasi 1 menit, `enableLocationFallback: true` eksplisit, `uses-feature` lokasi `required="false"`, dan pencarian nama wilayah kini punya cadangan Photon (komoot.io) bila Nominatim gagal.
- Pilihan privasi tidak berubah: tetap hanya `ACCESS_COARSE_LOCATION` (lokasi perkiraan) dan diminta hanya saat tombol ditekan; kebijakan privasi, panduan Data Safety, dan catatan di kartu lokasi diperbarui untuk menyebut layanan cadangan Photon.
- **Belum teruji:** perilaku GPS pada HP fisik (termasuk perangkat tanpa Google Play Services) dan efektivitas fallback Photon terhadap jaringan nyata. Emulator CI tidak menyediakan sinyal GPS, sehingga pengujian di perangkat tetap diperlukan.

## Logo layar pembuka (wordmark)

- Splash web (`#splash`) dan splash Android kini memakai wordmark resmi `public/brand/quranku-logo.png` (768×512, latar transparan) sesuai permintaan; splash web menampilkan logo selebar `min(300px, 76vw)` tanpa bingkai kotak agar proporsi 3:2 utuh, dan splash Android memakai `@drawable/splash_brand` (kanvas transparan 512×512, konten di dalam lingkaran aman 2/3) sebagai `windowSplashScreenAnimatedIcon`.
- **Hanya splash yang berubah:** ikon launcher, adaptive icon, ikon notifikasi, ikon PWA (`public/icons/*-v2.png`), `apple-touch-icon`, dan materi Play Store tetap diturunkan dari `assets/logo-source.png`. `scripts/gen-icons.mjs` memisahkan `LOGO` (ikon aplikasi) dan `SPLASH_LOGO = public/brand/quranku-logo.png` (splash) sehingga regenerasi tidak menimpa ikon aplikasi.
- `drawable-*/splash.png`, `drawable-land-*`, `drawable-port-*`, dan `drawable/splash.png` yang dipakai jalur splash Capacitor juga memakai wordmark; berkasnya diregenerasi dengan `npm run gen:icons` (hanya berkas splash yang berubah saat regenerasi).
- Salam "Assalamu'alaikum" sebelumnya hanya terlihat sekitar 0,5 detik di peramban dan nyaris tidak terlihat di APK, karena hitungan waktu tahan dimulai saat halaman dimuat — sementara splash native Android masih menutupi WebView. Kini waktu tahan dihitung sejak splash native ditutup: **2,6 detik** di APK/PWA terpasang dan **1,6 detik** di tab peramban (`SPLASH_MIN_VISIBLE_MS` di `src/app.js`), ditambah transisi pudar 0,5 detik. Splash tetap menutup sendiri setelah 8 detik bila aplikasi gagal dimuat.
- Catatan regresi: versi pertama perubahan ini menaruh konstanta durasi setelah `startRouter()`. Router merender rute pertama **secara sinkron** saat modul dievaluasi, sehingga `hideSplash()` sempat membaca konstanta yang belum diinisialisasi (TDZ) dan beranda tidak pernah tampil — tertangkap tes instrumentasi emulator (`CapacitorStartupTest`). Konstanta kini dideklarasikan sebelum `startRouter()`, dan `npm test` menjaga urutan deklarasi itu.
- Uji: `npm test` **101 lulus** termasuk assertion bahwa splash memakai `/brand/quranku-logo.png`, manifest splash Android memakai `@drawable/splash_brand`, dan ikon aplikasi tetap berasal dari `assets/logo-source.png`; `npm run build` lulus dan `/brand/quranku-logo.png` ikut precache Service Worker.

## 1.4.32 — Simpan gambar ke Galeri Android

- Tombol **Unduh** pada berkas gambar (ayat, doa, Asmaul Husna) di APK sebelumnya hanya memicu tautan `download` di WebView lalu langsung mengumumkan keberhasilan, tanpa bukti gambar tersimpan. Kini APK memakai plugin native `ImageGallery` (`android/.../ImageGalleryPlugin.java`, didaftarkan `MainActivity`) yang menulis berkas ke `Pictures/QuranKu` melalui MediaStore dengan `IS_PENDING` pada Android 10 ke atas, dan lewat folder publik + `MediaScannerConnection` pada Android 9 ke bawah (izin `WRITE_EXTERNAL_STORAGE` dibatasi `maxSdkVersion="28"`).
- Pesan berhasil baru muncul setelah plugin selesai menyimpan; kegagalan (izin ditolak, MediaStore menolak, data tidak valid) memunculkan pesan gagal dan tombol kembali aktif. Tombol menampilkan status "Menyimpan gambar…" selama proses. PWA tetap memakai unduhan peramban.
- Jalur berbagi gambar (bagikan lewat lembar sistem) tidak berubah; hanya bila berbagi berkas tidak tersedia, fallback unduhan pada Android ikut menyimpan ke Galeri, bukan menekan tautan WebView.
- Uji: tiga tes unit baru untuk `downloadImage` (browser, Android berhasil, Android gagal), satu tes pemetaan jembatan native, dan tes instrumentasi `ImageGallerySaveTest` yang memanggil plugin dari WebView lalu memeriksa baris MediaStore di `Pictures/QuranKu` serta penolakan payload tidak valid. Emulator API 31 dan 36 lulus.
- Batas: belum diuji pada HP fisik maupun Android 9 ke bawah (jalur legacy hanya terjaga secara kode); folder `Pictures/QuranKu` baru terlihat di Galeri setelah pemindaian MediaStore selesai. Dokumen izin (`docs/ANDROID.md`, `store/data-safety.md`) dan kebijakan privasi diperbarui.

## 1.4.34 — Papan Kebaikan anonim (tanpa nama & nominal)

- Halaman Infaq tidak lagi menampilkan total nominal, podium, maupun daftar donatur bernominal. Yang tampil: jumlah kebaikan tercatat, jumlah doa, dan dinding doa/ucapan terbaru dengan label “Hamba Allah” + tanggal.
- `GET /api/donors` tidak mengirim `name`/`amount`; `mapSupport` kini ikut menyimpan pesan dari Public API. Uji unit memastikan nama dan nominal tidak bocor pada respons publik.
- `npm test` **108 lulus, 0 gagal** (termasuk penjaga regresi markup anonim Papan Kebaikan); `npm run build` berhasil (61 berkas precache).
- E2E `tests/e2e/infaq.mjs` diperbarui untuk memeriksa dinding doa, label “Hamba Allah”, serta tidak adanya nama/nominal/podium; belum dijalankan di sandbox ini (perlu `wrangler dev` + peramban).
- Batas: donasi lama tanpa pesan tidak muncul di dinding; pesan hanya dari formulir Trakteer (dibatasi 280 karakter).

## 1.4.35 — Animasi dinding doa (muncul bertahap + sorotan doa baru)

- Animasi `doa-in` (0,5 dtk, stagger 55 ms) dan `doa-glow` (2,4 dtk) pada `.infaq-page .doa-item`; kelas `.is-new` hanya untuk doa yang lebih baru dari render sebelumnya.
- Keduanya dimatikan pada `prefers-reduced-motion: reduce`. Tidak ada marquee/auto-scroll.
- Verifikasi: `npm test` **109 lulus, 0 gagal** (termasuk tes logika sorotan sekali-jalan dan larangan animasi berulang); `npm run build` berhasil (61 berkas precache); render nyata di jsdom memastikan `--i` bertahap, `.is-new` hanya sekali, dan tidak ada sorotan pada muat pertama.

## 1.4.36 — Telaah akad infaq

- Akad memuat: jenis pemberian (hibah), penerima jelas (Aep / WNR Code), kanal pembayaran terpisah (Lanteraku), qabul, larangan riba, bukan zakat/fidyah/kafarah/nazar, nafkah wajib lebih utama, dan klausul pengembalian 7 hari.
- `npm test` **110 lulus, 0 gagal**; `npm run build` berhasil.
- Batas: **belum ditinjau ustaz/ahli fikih**; teks disusun dari kaidah umum hibah/sedekah.

## 1.4.37 — Akad infaq cukup sekali per versi teks

- Akad diingat di `localStorage` sebagai `{versi, tanggal}`; versi = hash teks akad sehingga perubahan teks membatalkan persetujuan lama.
- Tombol "Batalkan persetujuan" tersedia; setelah dibatalkan akad tampil lagi.
- `npm test` **111 lulus, 0 gagal**; `npm run build` berhasil; alur diuji nyata dengan jsdom (6 skenario).
- Batas: e2e `tests/e2e/infaq.mjs` sudah diperbarui namun belum dijalankan di sandbox (tanpa peramban).

## 1.4.38 — Tes instrumentasi akad + siap rilis Play

- **Tes instrumentasi baru** `android/app/src/androidTest/java/id/cgs/quranku/InfaqAkadConsentTest.java`:
  - `localStorage` benar-benar bisa ditulis di WebView Android (origin `https://localhost`).
  - Persetujuan akad bertahan setelah WebView dimuat ulang.
  - Pembatalan lewat jalur aplikasi menghapus kunci `quranku:akad-infaq`.
  - Layar Infaq merender tombol INFAQ, akad menyebut penerima **Aep (WNR Code)**, dan memuat klausul qabul.
  - Berjalan di emulator CI Android 12 (API 31) dan Android 16 (API 36) lewat `connectedDebugAndroidTest`.
- Kunci dibersihkan sebelum & sesudah tes sehingga tidak mengubah keadaan aplikasi.
- Batas: hasil sesungguhnya baru diketahui setelah workflow Android di GitHub Actions selesai (sandbox tidak punya JDK/Android SDK).
