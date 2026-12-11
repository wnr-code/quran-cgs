// Kode QR dibuat di perangkat (tanpa pustaka jaringan / tanpa gambar pihak ketiga).
//
// Dipakai untuk menampilkan instruksi bayar `qr_string` dari CGS langsung di halaman Infaq
// QuranKu, sehingga donatur tidak perlu berpindah ke halaman pembayaran CGS selama metode
// tersebut menyediakan QR inline.
import qrcode from 'qrcode-generator'

/**
 * @param {string} text isi QR (mis. payload QRIS dari `payment_instructions.qr_string`)
 * @param {{size?:number, margin?:number, level?:'L'|'M'|'Q'|'H'}} [opts]
 * @returns {string} SVG inline; '' bila isi tidak bisa dikodekan
 */
export function qrSvg(text, { size = 220, margin = 4, level = 'M' } = {}) {
  const value = typeof text === 'string' ? text.trim() : ''
  if (!value || value.length > 2048) return ''
  let qr
  try {
    // typeNumber 0 = pilih versi otomatis sesuai panjang data.
    qr = qrcode(0, level)
    qr.addData(value)
    qr.make()
  } catch {
    return ''
  }
  const count = qr.getModuleCount()
  const total = count + margin * 2
  let path = ''
  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      if (qr.isDark(row, col)) path += `M${col + margin} ${row + margin}h1v1h-1z`
    }
  }
  const dimension = Math.max(120, Math.min(400, Math.round(Number(size) || 220)))
  return (
    `<svg class="qr-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" ` +
    `width="${dimension}" height="${dimension}" role="img" aria-label="Kode QR pembayaran" ` +
    `shape-rendering="crispEdges" focusable="false">` +
    `<rect width="${total}" height="${total}" fill="#ffffff"/>` +
    `<path d="${path}" fill="#000000"/></svg>`
  )
}
