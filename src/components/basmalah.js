// Bismillah pembuka surah: satu baris, kaligrafi berwarna.
//
// Pendekatan: teks Arab dirender oleh mesin teks peramban (bentuk sambung & harakat benar, memakai
// font kaligrafi Amiri Quran yang sudah dibundel), lalu diwarnai dengan gradasi emas lewat
// `background-clip: text`. Panjang baris dijamin pas karena ukuran huruf dihitung relatif terhadap
// lebar bingkainya (unit `cqw` pada container query), jadi kalimat ini tidak pernah pecah menjadi
// dua baris dan tidak pernah meluber — termasuk di layar 320 px.
//
// Hanya dipakai untuk basmalah pembuka surah: bukan QS 1:1 (basmalah adalah ayat pertama di sana),
// bukan QS 9 (tanpa basmalah), dan bukan basmalah di dalam ayat mana pun.
import { BASMALAH } from '../config.js'

/** Kaligrafi basmalah tanpa bingkai — dipakai mode halaman mushaf. */
export function basmalahLine() {
  return `<span class="basmalah-line" lang="ar" dir="rtl">${BASMALAH}</span>`
}

/** Basmalah di dalam bingkai emas (kartu) — dipakai di atas awal surah. */
export function basmalahCartouche() {
  return `<p class="basmalah basmalah-cartouche" dir="rtl">${basmalahLine()}</p>`
}
