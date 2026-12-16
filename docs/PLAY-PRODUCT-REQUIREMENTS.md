# Persyaratan Produk Google Play (mulai 15 Februari 2027)

Sumber: pengumuman Developer Program 9 Desember 2026
([answer/19029379](https://support.google.com/googleplay/android-developer/answer/19029379)) dan
[dokumen Persyaratan Produk](https://support.google.com/googleplay/android-developer/topic/18850941).

Apa yang berubah:

1. **Klarifikasi kebijakan Perilaku Menyesatkan** — lambang/seal pemerintah kini disebut eksplisit sebagai
   contoh item menyesatkan yang dilarang. **Tidak berdampak** pada QuranKu.
2. **Persyaratan Produk baru** (batas waktu **15 Februari 2027**):
   - **Memori** — pemakaian memori (anonymous RSS + swap) dan memori bitmap harus di bawah ambang P90 Android
     Vitals, di ponsel maupun tablet.
   - **DEX** — aplikasi dengan **DEX > 10 MB** wajib mencapai **≥ 25% cakupan** optimization/shrinking/obfuscation
     di semua faktor bentuk. Di bawah 10 MB, persyaratan ini tidak berlaku.
3. **Penegakan** — mulai 15 Feb 2027: visibilitas dikurangi, batas frekuensi pembaruan, atau penangguhan
   instalasi baru. Pemberitahuan dikirim lewat email dengan langkah perbaikan/banding.

## Status QuranKu

| Persyaratan | Kondisi QuranKu | Bukti / cara memeriksa |
|---|---|---|
| DEX ≤ 10 MB (bila di atas, R8 ≥ 25%) | **8,25 MB** pada ukuran terakhir (AAB *dan* APK, 16 Des 2026) → **di bawah ambang, syarat cakupan 25% tidak berlaku**. Diukur otomatis setiap build release dari AAB (`base/dex/*.dex`) dan APK (`classes*.dex`), muncul sebagai *annotation* + tabel di job summary | Workflow `android.yml` langkah *Verify APK and prepare install artifacts*; Play Console → **App bundle explorer** |
| Memori P90 | Belum ada data perangkat publik; aplikasi berupa satu WebView (Capacitor) tanpa `largeHeap`, tanpa layanan latar, tanpa sensor terus-menerus | Play Console → **Android vitals → Overview → Memory** (harian) |
| Lambang pemerintah | Tidak dipakai di ikon, screenshot, maupun teks listing | `assets/`, `store/screenshots/` |

Catatan teknis:

- `android/app/build.gradle` masih memakai **`minifyEnabled false`**. Ini sengaja: R8 pada aplikasi Capacitor butuh
  `proguard-rules.pro` yang menjaga kelas plugin (`@JavascriptInterface`, `capacitor.plugins.json`) — tanpa uji
  perangkat, risiko "plugin hilang" lebih besar daripada manfaatnya **selama DEX masih di bawah 10 MB**.
- DEX sekarang **8,25 MB = 82% dari ambang 10 MB**. Menambah satu SDK besar (peta, iklan, analytics, ML) bisa
  melewatinya; karena itu pengukuran dijalankan setiap build dan akan memunculkan *warning* otomatis.
- Bila suatu saat DEX melewati 10 MB (mis. menambah SDK besar), langkahnya: aktifkan
  `minifyEnabled true` + `shrinkResources true`, pakai `proguard-android-optimize.txt`, tambahkan aturan Capacitor
  (`-keep class com.getcapacitor.** { *; }`, `-keep @com.getcapacitor.annotation.CapacitorPlugin class * { *; }`,
  `-keepclassmembers class * { @com.getcapacitor.PluginMethod public *; }`), lalu uji APK di perangkat:
  kamera, lokasi, notifikasi, penyimpanan galeri, dan plugin native lokal (`PrayerNotifications`, `ImageGallery`).

## Cara memeriksa memori (ponsel & tablet)

1. Play Console → **Android vitals → Overview → Memory** → lihat P90 *anonymous RSS* dan *bitmap* per faktor bentuk.
2. Bandingkan dengan ambang yang sama di dokumen Persyaratan Produk; vitals menandai pelanggaran secara eksplisit.
3. Bila melewati ambang: profil di perangkat (`adb shell dumpsys meminfo id.cgs.quranku`), cari bitmap besar
   (poster ayat, kartu QRIS) yang tertahan, dan pastikan halaman dilepas saat tidak aktif (`unmount()` sudah
   menutup sheet, menghentikan polling, dan melepas listener `visibilitychange`).
4. Tabel/tablet: ulangi dengan perangkat tablet atau emulator tablet, karena ambangnya terpisah.

## Jangan lupa

- Batas waktu **15 Februari 2027**; email pemberitahuan dikirim lebih dulu.
- Semua build rilis setelah tanggal itu otomatis diukur CI — cukup baca tabel DEX di job summary, tidak perlu
  menghitung manual dari AAB.
