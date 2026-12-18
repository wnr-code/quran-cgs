// Teks & kunci notifikasi konfirmasi infaq. Murni (tanpa DOM/Capacitor) supaya bisa diuji.
// Nominal diformat sama seperti kartu pembayaran supaya notifikasi dan layar tidak berbeda.

export const rupiahNotice = (n) => `Rp${Number(n || 0).toLocaleString('id-ID')}`

/** Kunci dedupe: satu upaya bayar hanya boleh menghasilkan satu notifikasi. */
export const paidNoticeKey = (attemptId) => String(attemptId || '').trim()

/**
 * Isi notifikasi saat status PAID sudah dipastikan server (callback bertanda tangan CGS).
 * @param {{amount?:number}} p
 */
export function paidNoticeText({ amount = 0 } = {}) {
  const nominal = Number(amount) > 0 ? `${rupiahNotice(amount)} ` : ''
  return {
    title: 'Infaq diterima ✓',
    // Mengetuk notifikasi membuka Papan Kebaikan (doa & ucapan donatur) — satu-satunya hal
    // yang dibagikan ke publik; nama & nominal tetap tidak ditampilkan.
    body: `${nominal}tercatat. Semoga Allah menerimanya. Ketuk untuk membaca doa & ucapan donatur.`
  }
}

/** ID notifikasi Android wajib bilangan bulat 32-bit positif — turunkan dari ID upaya. */
export function paidNoticeId(attemptId) {
  const text = paidNoticeKey(attemptId)
  let hash = 0
  for (let i = 0; i < text.length; i += 1) hash = (hash * 31 + text.charCodeAt(i)) | 0
  return (Math.abs(hash) % 2147483646) + 1
}
