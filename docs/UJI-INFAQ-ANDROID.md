# Uji perangkat: Infaq CGS di Android

Emulator tidak mewakili Chrome sungguhan, jadi Custom Tab, tab baru, dan kembalinya App Link **harus** dicoba di
ponsel. Checklist ini ±15 menit dan cukup satu kali per rilis yang menyentuh `src/pages/infaq.js`,
`functions/api/cgs-*`, atau `capacitor.config.json`.

Siapkan:

- APK terbaru terpasang (Play Store atau `QuranKu-…-uji.apk`), **dan** Chrome di ponsel yang sama.
- Aplikasi e-wallet/bank untuk memindai QRIS, atau nominal kecil (Rp10.000) bila ingin benar-benar membayar.
- Catat `build` dari `https://quran.cgs.my.id/api/cgs/methods` — dipakai saat melaporkan kegagalan.

Hasil yang diharapkan ditulis sebagai ✅/❌ di kolom terakhir.

## 1. PWA / Chrome (situs biasa)

| # | Langkah | Hasil yang diharapkan | Hasil |
|---|---|---|---|
| 1 | Buka `https://quran.cgs.my.id/infaq` di Chrome | Formulir dengan satu baris metode + tombol **Ubah**; tidak ada daftar metode terbuka | |
| 2 | Isi Rp10.000 → tekan **Infaq** | Akad muncul sebagai **lembar bawah**; setuju → popup metode dari bawah | |
| 3 | Pilih **QRIS** → tekan tombol bayar | Popup kartu QRIS dari bawah, nominal & batas waktu terlihat | |
| 4 | Pindai QR dengan aplikasi e-wallet | Nominal dan nama penerima benar (CGS Pay) | |
| 5 | Tekan **Unduh QRIS** lalu buka filenya | PNG berisi kartu yang **sama** dengan tampilan; QR tetap bisa dipindai | |
| 6 | Tutup popup tanpa membayar | Tidak ada kartu di halaman; tombol berubah jadi **Lanjutkan pembayaran** | |
| 7 | Tekan **Lanjutkan pembayaran** | Popup yang sama terbuka lagi, QR identik dengan langkah 4 (bukan QR baru) | |

## 2. Pembayaran non-QR (virtual account / transfer)

| # | Langkah | Hasil yang diharapkan | Hasil |
|---|---|---|---|
| 8 | Pilih metode VA (mis. **BCA VA**), tekan bayar | Popup menampilkan nominal + tombol **Buka halaman pembayaran** | |
| 9 | Tekan tombol tersebut | **Tab baru** Chrome terbuka di `pay.cgs.my.id`, tab QuranKu tetap ada; tidak ada `iframe` | |
| 10 | Tutup tab CGS, kembali ke QuranKu | Tab aplikasi masih di halaman `/infaq`, tidak perlu memuat ulang | |
| 11 | Tunggu ±10 detik / tekan **Periksa status** | Status tetap mengikuti server (bukan "lunas" hanya karena halaman dibuka) | |

## 3. APK Capacitor (Play Store)

| # | Langkah | Hasil yang diharapkan | Hasil |
|---|---|---|---|
| 12 | Ulangi langkah 3–5 di dalam APK | Popup & unduhan sama persis dengan versi web | |
| 13 | Ulangi langkah 8–9 di dalam APK | Checkout terbuka sebagai **Chrome Custom Tab** (toolbar hijau gelap, tombol ✕) — **bukan** di dalam aplikasi, dan WebView aplikasi tidak berpindah | |
| 14 | Tekan ✕ pada Custom Tab | Kembali ke aplikasi di halaman `/infaq`; popup status menyebut menunggu pembayaran | |
| 15 | Tutup aplikasi (bukan force-stop) saat QR terbuka, lalu buka lagi | Tombol **Lanjutkan pembayaran** tersedia dan membuka kembali QR yang sama (±30 menit) | |

## 4. Kembali dari penyedia & lunas

| # | Langkah | Hasil yang diharapkan | Hasil |
|---|---|---|---|
| 16 | Bayar sungguhan (Rp10.000) sampai lunas di aplikasi pembayaran | Dalam ≤15 detik halaman/QuranKu menampilkan popup **Infaq diterima** tanpa perlu memindai ulang | |
| 17 | Setelah lunas, buka `https://quran.cgs.my.id/donatur` | Total bertambah 1 dan doa yang Anda tulis muncul **anonim** ("Hamba Allah"), tanpa nama | |
| 18 | Di dasbor CGS, tekan **Tes webhook** | Dijawab 200; `/api/cgs/diag?token=…` menampilkan `last_webhook` dengan `status: 200` | |
| 19 | Buka `/api/cgs/diag?token=…` | `configured.api_key` dan `configured.wh_secret` bernilai `true`, `donation_ingest: true`, `build` sama dengan langkah 0 | |

## 5. Kasus tepi

| # | Langkah | Hasil yang diharapkan | Hasil |
|---|---|---|---|
| 20 | Biarkan QR kedaluwarsa (jangan dibayar) | Popup berubah jadi **Pembayaran tidak selesai** dengan tombol coba lagi; tidak ada halaman kosong | |
| 21 | Di Custom Tab, tekan **kembali** sistem (bukan ✕) sampai keluar | Aplikasi tetap terbuka di halaman `/infaq` | |
| 22 | Matikan internet setelah popup QR terbuka, lalu tekan **Periksa status** | Pesan "tidak ada koneksi", bukan status lunas palsu | |

## 6. Regresi laporan pemakaian APK

| # | Langkah | Hasil yang diharapkan | Hasil |
|---|---|---|---|
| 23 | Buat QRIS, tutup popup, lalu **Batalkan pembayaran & pilih metode lain** | Popup tertutup, tombol kembali "Infaq Rp… · <metode>"; tidak perlu hapus data aplikasi | |
| 24 | Buat QRIS, lalu tekan **Ubah** → pilih **BNI/BRIVA** | Popup peringatan "masih ada pembayaran berjalan" tampil; setelah memilih, label metode berubah dan tombol bukan lagi "Lanjutkan pembayaran" | |
| 25 | Tekan tombol infaq setelah langkah 24 | Pembayaran **baru** memakai BNI/BRIVA (bukan QR QRIS lama) | |
| 26 | Ulangi terbalik: mulai dari BRIVA, lalu ganti ke QRIS | QRIS baru muncul; tidak ada halaman BRIVA lama | |
| 27 | Ketuk papan doa yang bergulir | Gulir berhenti; ketuk lagi → lanjut dari posisi yang sama. Coba juga Tab lalu Enter/Spasi | |
| 28 | Tekan ikon panah di kepala kartu "Mutiara Doa & Ucapan" | Papan dimuat ulang tanpa menghapus data aplikasi | |

## Bila ada yang gagal

Laporkan: nomor langkah, ponsel + versic Android + versi Chrome, `build` dari langkah 0, dan tangkapan layar.
Untuk masalah status, sertakan juga keluaran `/api/cgs/diag?token=…` (aman dibagikan: tanpa kunci, nominal,
nama, atau pesan donatur) dan `last_error` bila ada.
