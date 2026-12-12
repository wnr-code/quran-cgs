// Kode QR dibuat di perangkat (tanpa pustaka jaringan / tanpa gambar pihak ketiga).
//
// Dipakai untuk menampilkan instruksi bayar `qr_string` dari CGS langsung di halaman Infaq
// QuranKu, sehingga donatur tidak perlu berpindah ke halaman pembayaran CGS selama metode
// tersebut menyediakan QR inline.
import qrcode from 'qrcode-generator'

/** Bangun matriks QR untuk teks tertentu. @returns {{count:number, isDark:(r:number,c:number)=>boolean}|null} */
export function qrModel(text, level = 'M') {
  const value = typeof text === 'string' ? text.trim() : ''
  if (!value || value.length > 2048) return null
  try {
    // typeNumber 0 = pilih versi otomatis sesuai panjang data.
    const qr = qrcode(0, level)
    qr.addData(value)
    qr.make()
    return { count: qr.getModuleCount(), isDark: (row, col) => qr.isDark(row, col) }
  } catch {
    return null
  }
}

/**
 * @param {string} text isi QR (mis. payload QRIS dari `payment_instructions.qr_string`)
 * @param {{size?:number, margin?:number, level?:'L'|'M'|'Q'|'H', dark?:string}} [opts]
 * @returns {string} SVG inline; '' bila isi tidak bisa dikodekan
 */
export function qrSvg(text, { size = 220, margin = 4, level = 'M', dark = '#000000' } = {}) {
  const model = qrModel(text, level)
  if (!model) return ''
  const { count, isDark } = model
  const total = count + margin * 2
  let path = ''
  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      if (isDark(row, col)) path += `M${col + margin} ${row + margin}h1v1h-1z`
    }
  }
  const dimension = Math.max(120, Math.min(400, Math.round(Number(size) || 220)))
  return (
    `<svg class="qr-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" ` +
    `width="${dimension}" height="${dimension}" role="img" aria-label="Kode QR pembayaran" ` +
    `shape-rendering="crispEdges" focusable="false">` +
    `<rect width="${total}" height="${total}" fill="#ffffff"/>` +
    `<path d="${path}" fill="${dark}"/></svg>`
  )
}

/**
 * Gambar QR sebagai PNG (untuk fitur "Unduh QRIS"). Tanpa logo/tulisan di dalam gambar
 * supaya kode tetap bisa dipindai aplikasi bank mana pun.
 * @returns {Promise<Blob|null>} null bila kanvas tidak tersedia (mis. saat tes Node)
 */
export async function qrPng(text, { size = 1024, margin = 4, level = 'M', dark = '#0b3d2e' } = {}) {
  if (typeof document === 'undefined') return null
  const model = qrModel(text, level)
  if (!model) return null
  const { count, isDark } = model
  const total = count + margin * 2
  const scale = Math.max(1, Math.floor(size / total))
  const px = total * scale
  const canvas = document.createElement('canvas')
  canvas.width = px
  canvas.height = px
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, px, px)
  ctx.fillStyle = dark
  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      if (isDark(row, col)) ctx.fillRect((col + margin) * scale, (row + margin) * scale, scale, scale)
    }
  }
  return await new Promise((resolve) => {
    if (typeof canvas.toBlob !== 'function') return resolve(null)
    canvas.toBlob((blob) => resolve(blob || null), 'image/png')
  })
}
