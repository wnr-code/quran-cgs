// Kartu QRIS QuranKu — satu templat untuk tampilan di aplikasi DAN hasil unduhan.
//
// Alasannya: hasil "Unduh QRIS" harus sama persis dengan yang dilihat donatur (header, badge,
// QR dengan logo QRIS di tengah, ajakan scan, footer, ornamen latar). Karena itu keduanya
// dibangun dari SVG yang sama; unduhan hanya merasterisasinya menjadi PNG.
//
// Catatan teknis: saat SVG dirasterisasi lewat <img>, berkas/gambar eksternal TIDAK dimuat.
// Semua gambar di sini karena itu disisipkan sebagai data URI (logo QRIS + ikon aplikasi).
import { qrModel } from './qr-code.js'

const LOGO_URL = '/brand/qris-logo.png'
const ICON_URL = '/icons/icon-192-v2.png'

/** Palet dari tokens.css — dijaga tetap sama agar unduhan identik dengan tema aplikasi. */
export const CARD_COLORS = {
  forest: '#0b3d2e',
  emerald: '#0f6b4f',
  gold: '#b8923a',
  ivory: '#f7f3e8',
  ivoryDeep: '#f0e6cf',
  ink: '#1b2a23',
  muted: '#5b695f',
  qr: '#0b3d2e'
}

const FONT = "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif"
const assetCache = new Map()

/** Ambil berkas gambar sebagai data URI (di-cache; dipakai di dalam SVG). */
export async function assetDataUrl(url) {
  if (assetCache.has(url)) return assetCache.get(url)
  const task = (async () => {
    try {
      const res = await fetch(url, { cache: 'force-cache' })
      if (!res.ok) return ''
      const blob = await res.blob()
      return await new Promise((resolve) => {
        const reader = new FileReader()
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '')
        reader.onerror = () => resolve('')
        reader.readAsDataURL(blob)
      })
    } catch {
      return ''
    }
  })()
  assetCache.set(url, task)
  return task
}

/** Logo QRIS + ikon aplikasi sebagai data URI (paralel, sekali saja). */
export async function qrisCardAssets() {
  const [qris, icon] = await Promise.all([assetDataUrl(LOGO_URL), assetDataUrl(ICON_URL)])
  return { qris, icon }
}

const esc = (v) =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')

export const rupiahCard = (n) => `Rp${Number(n || 0).toLocaleString('id-ID')}`

/** Ornamen geometris islami (bintang delapan) sebagai pola latar luar kartu QR. */
function ornamentDefs() {
  return `
    <pattern id="qkOrnament" width="216" height="216" patternUnits="userSpaceOnUse">
      <g fill="none" stroke="${CARD_COLORS.gold}" stroke-width="1.6" opacity="0.45">
        <path d="M108 16 126 62 172 80 126 98 108 144 90 98 44 80 90 62Z"/>
        <path d="M108 46 118 70 142 80 118 90 108 114 98 90 74 80 98 70Z" opacity="0.6"/>
      </g>
      <g fill="none" stroke="${CARD_COLORS.emerald}" stroke-width="1.1" opacity="0.16">
        <path d="M0 108a108 108 0 0 1 108 108"/>
        <path d="M216 108a108 108 0 0 0-108 108"/>
        <path d="M0 0a108 108 0 0 1 108 108"/>
        <path d="M216 0a108 108 0 0 0-108 108"/>
      </g>
    </pattern>`
}

/** Ikon "scan" garis untuk pita ajakan bayar. */
function scanIcon(x, y, size, color) {
  const s = size
  return `<g transform="translate(${x} ${y})" fill="none" stroke="${color}" stroke-width="${s * 0.075}" stroke-linecap="round" stroke-linejoin="round">
    <path d="M${s * 0.12} ${s * 0.34}V${s * 0.2}a${s * 0.08} ${s * 0.08} 0 0 1 ${s * 0.08}-${s * 0.08}h${s * 0.14}"/>
    <path d="M${s * 0.66} ${s * 0.12}h${s * 0.14}a${s * 0.08} ${s * 0.08} 0 0 1 ${s * 0.08} ${s * 0.08}v${s * 0.14}"/>
    <path d="M${s * 0.88} ${s * 0.66}v${s * 0.14}a${s * 0.08} ${s * 0.08} 0 0 1-${s * 0.08} ${s * 0.08}h-${s * 0.14}"/>
    <path d="M${s * 0.34} ${s * 0.88}h-${s * 0.14}a${s * 0.08} ${s * 0.08} 0 0 1-${s * 0.08}-${s * 0.08}v-${s * 0.14}"/>
    <rect x="${s * 0.3}" y="${s * 0.3}" width="${s * 0.4}" height="${s * 0.4}" rx="${s * 0.06}"/>
  </g>`
}

/**
 * Bangun kartu QRIS (SVG). Ukuran viewBox 1080×1620, sama untuk layar dan unduhan.
 * @param {{qr:string, amount?:number, method?:string, expiresAt?:string|null, logo?:string, icon?:string,
 *          includeCta?:boolean, width?:number, height?:number}} opts
 * @returns {string} SVG; '' bila QR tidak bisa dibuat
 */
export function qrisCardSvg({
  qr,
  amount = 0,
  method = 'QRIS',
  expiresAt = null,
  logo = '',
  icon = '',
  includeCta = true,
  width = 1080,
  height = 1620
} = {}) {
  const model = qrModel(qr, 'H')
  if (!model) return ''
  const C = CARD_COLORS

  // --- QR: modul digambar sebagai satu path (ringan & tajam) ---
  const qrBox = 620
  const qrX = (width - qrBox) / 2
  const qrY = 490 + (756 - qrBox) / 2
  const module = qrBox / model.count
  let path = ''
  for (let row = 0; row < model.count; row++) {
    for (let col = 0; col < model.count; col++) {
      if (model.isDark(row, col)) {
        path += `M${(qrX + col * module).toFixed(2)} ${(qrY + row * module).toFixed(2)}h${module.toFixed(2)}v${module.toFixed(2)}h-${module.toFixed(2)}z`
      }
    }
  }

  // Logo QRIS di tengah QR (lapisan tampilan; level H menjaga QR tetap terbaca).
  const plateW = 208
  const plateH = 92
  const plateX = (width - plateW) / 2
  const plateY = qrY + qrBox / 2 - plateH / 2
  const logoW = 164
  const logoH = logoW * (724 / 2172)
  const logoMark = logo
    ? `<image href="${logo}" x="${(width - logoW) / 2}" y="${plateY + (plateH - logoH) / 2}" width="${logoW}" height="${logoH}" preserveAspectRatio="xMidYMid meet"/>`
    : `<text x="${width / 2}" y="${plateY + plateH / 2 + 10}" font-family="${FONT}" font-size="34" font-weight="800" fill="#1657c9" text-anchor="middle">QRIS</text>`

  // Header: ikon aplikasi + wordmark + pil "AI-Quran Digital".
  const markW = 92
  const wordW = 210
  const headerX = (width - (markW + 18 + wordW)) / 2
  const iconMark = icon
    ? `<image href="${icon}" x="${headerX}" y="62" width="${markW}" height="${markW}" rx="22" preserveAspectRatio="xMidYMid meet"/>`
    : ''

  const expiry = (() => {
    const at = Date.parse(String(expiresAt || ''))
    if (!Number.isFinite(at)) return ''
    const d = new Date(at)
    return `s/d ${String(d.getHours()).padStart(2, '0')}.${String(d.getMinutes()).padStart(2, '0')}`
  })()
  const metaLine = [esc(method), 'CGS Pay', expiry].filter(Boolean).join(' · ')

  const ctaY = 1350
  const ctaW = 520
  const ctaH = 94
  const ctaX = (width - ctaW) / 2

  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Kartu QRIS infaq QuranKu">
  <defs>
    ${ornamentDefs()}
    <linearGradient id="qkBg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#fdfaf0"/>
      <stop offset="0.55" stop-color="${C.ivory}"/>
      <stop offset="1" stop-color="${C.ivoryDeep}"/>
    </linearGradient>
    <linearGradient id="qkCta" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${C.emerald}"/>
      <stop offset="1" stop-color="${C.forest}"/>
    </linearGradient>
    <clipPath id="qkIconClip"><rect x="${headerX}" y="62" width="${markW}" height="${markW}" rx="22"/></clipPath>
  </defs>

  <rect width="${width}" height="${height}" fill="url(#qkBg)"/>
  <rect width="${width}" height="${height}" fill="url(#qkOrnament)" opacity="0.34"/>

  <!-- Header -->
  <g clip-path="url(#qkIconClip)">${iconMark}</g>
  <text x="${headerX + markW + 18}" y="112" font-family="${FONT}" font-size="40" font-weight="800" fill="${C.forest}">QuranKu</text>
  <rect x="${headerX + markW + 18}" y="128" width="236" height="42" rx="21" fill="${C.ivory}" stroke="${C.gold}" stroke-width="1.6"/>
  <text x="${headerX + markW + 18 + 118}" y="156" font-family="${FONT}" font-size="20" font-weight="600" fill="${C.muted}" text-anchor="middle">AI-Quran Digital</text>
  <line x1="176" y1="214" x2="${width - 176}" y2="214" stroke="${C.gold}" stroke-width="1.4" opacity="0.55"/>

  <!-- Judul -->
  <text x="${width / 2}" y="300" font-family="${FONT}" font-size="50" font-weight="800" fill="${C.forest}" text-anchor="middle" letter-spacing="-1">Infaq &amp; Dukungan Operasional</text>
  <text x="${width / 2}" y="352" font-family="${FONT}" font-size="25" font-weight="500" fill="#2f5c4a" text-anchor="middle">Dukung pengembangan aplikasi QuranKu bebas iklan &amp; fitur dakwah</text>

  <!-- Badge kanal -->
  <rect x="${(width - 320) / 2}" y="396" width="320" height="54" rx="27" fill="${C.forest}" stroke="${C.gold}" stroke-width="2"/>
  <text x="${width / 2}" y="432" font-family="${FONT}" font-size="24" font-weight="800" fill="${C.ivory}" text-anchor="middle" letter-spacing="3.4">BRIDGE CGS PAY</text>

  <!-- Bingkai QR ganda -->
  <rect x="162" y="482" width="756" height="756" rx="46" fill="#fdfbf3" stroke="${C.gold}" stroke-width="5"/>
  <rect x="178" y="498" width="724" height="724" rx="34" fill="none" stroke="${C.emerald}" stroke-width="2" opacity="0.55"/>
  <rect x="${qrX - 26}" y="${qrY - 26}" width="${qrBox + 52}" height="${qrBox + 52}" rx="26" fill="#ffffff"/>
  <path d="${path}" fill="${C.qr}"/>
  <rect x="${plateX}" y="${plateY}" width="${plateW}" height="${plateH}" rx="18" fill="#ffffff" stroke="${C.emerald}" stroke-width="1.4" opacity="0.98"/>
  <rect x="${plateX}" y="${plateY}" width="${plateW}" height="${plateH}" rx="18" fill="none" stroke="${C.gold}" stroke-width="1" opacity="0.35"/>
  ${logoMark}

  <!-- Nominal -->
  <text x="${width / 2}" y="1290" font-family="${FONT}" font-size="56" font-weight="800" fill="${C.ink}" text-anchor="middle" letter-spacing="-1">${esc(rupiahCard(amount))}</text>
  <text x="${width / 2}" y="1328" font-family="${FONT}" font-size="23" font-weight="600" fill="${C.muted}" text-anchor="middle" letter-spacing="1.4">${metaLine}</text>

  ${
    includeCta
      ? `<rect x="${ctaX}" y="${ctaY}" width="${ctaW}" height="${ctaH}" rx="${ctaH / 2}" fill="url(#qkCta)" stroke="${C.gold}" stroke-width="3"/>
  ${scanIcon(ctaX + 34, ctaY + (ctaH - 34) / 2, 34, C.ivory)}
  <text x="${ctaX + 82}" y="${ctaY + ctaH / 2 + 9}" font-family="${FONT}" font-size="26" font-weight="800" fill="#fdfaf1" letter-spacing="1">SCAN UNTUK INFAQ / BAYAR</text>`
      : ''
  }

  <!-- Footer -->
  <line x1="300" y1="1496" x2="${width - 300}" y2="1530" stroke="${C.gold}" stroke-width="1.2" opacity="0.5"/>
  <text x="${width / 2}" y="1538" font-family="${FONT}" font-size="27" font-weight="700" fill="${C.ink}" text-anchor="middle">pay.cgs.my.id</text>
  <text x="${width / 2}" y="1572" font-family="${FONT}" font-size="17" font-weight="700" fill="${C.muted}" text-anchor="middle" letter-spacing="2.6">POWERED BY CGS PAY BRIDGE • QURANKU DIGITAL</text>
</svg>`
}

/**
 * Rasterisasi kartu menjadi PNG (untuk "Unduh QRIS").
 * @returns {Promise<Blob|null>} null bila kanvas/SVG tidak tersedia (mis. di Node)
 */
export async function qrisCardPng(opts = {}) {
  if (typeof document === 'undefined' || typeof Image === 'undefined') return null
  const svg = qrisCardSvg(opts)
  if (!svg) return null
  const scale = 2
  const width = opts.width || 1080
  const height = opts.height || 1620
  const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
  const image = await new Promise((resolve) => {
    const img = new Image()
    img.decoding = 'sync'
    img.onload = () => resolve(img)
    img.onerror = () => resolve(null)
    img.src = url
    // Jaga-jaga bila onload tidak pernah terpanggil.
    setTimeout(() => resolve(img.complete ? img : null), 8000)
  })
  if (!image) return null
  const canvas = document.createElement('canvas')
  canvas.width = width * scale
  canvas.height = height * scale
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
  return await new Promise((resolve) => {
    if (typeof canvas.toBlob !== 'function') return resolve(null)
    canvas.toBlob((blob) => resolve(blob || null), 'image/png')
  })
}
