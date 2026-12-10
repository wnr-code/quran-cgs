// Integrasi CGS Pay (gateway pembayaran) untuk Infaq QuranKu.
//
// Aturan keras:
// - `CGS_APP_API_KEY` dan `CGS_WH_SECRET` adalah rahasia server. Hanya dibaca dari `env`
//   (Cloudflare secret), tidak pernah dikirim ke peramban, tidak ditulis di repo/log.
// - Tanda tangan callback dihitung dari BYTE body yang diterima, bukan dari JSON yang sudah
//   di-parse lalu di-serialize ulang.
// - Harga/nominal tidak pernah dipercaya dari klien sebagai bukti lunas; status PAID hanya
//   dari callback bertanda tangan (atau rekonsiliasi server-to-server yang dicocokkan ke D1).
export const CGS_BASE = 'https://pay.cgs.my.id'
export const RETURN_URL = 'https://quran.cgs.my.id/infaq'
/** Batas API create saat panduan ini ditulis. */
export const MAX_IDR = 10_000_000
export const CURRENCY = 'IDR'
export const CHECKOUT_PATH = '/checkout/'

const encoder = new TextEncoder()

/** Worker dikonfigurasi untuk CGS bila secret API key tersedia. */
export const cgsConfigured = (env) => Boolean(env && env.CGS_APP_API_KEY && env.DB)

export const centsToIdr = (value) => Math.round(Number(value) || 0)

export async function sha256Hex(value) {
  const bytes = typeof value === 'string' ? encoder.encode(value) : value
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('')
}

export async function hmacHex(secret, value) {
  const bytes = typeof value === 'string' ? encoder.encode(value) : value
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const signed = new Uint8Array(await crypto.subtle.sign('HMAC', key, bytes))
  return Array.from(signed, (b) => b.toString(16).padStart(2, '0')).join('')
}

/** Perbandingan waktu-konstan untuk string hex 64 karakter. */
export function equalHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  if (!/^[a-f0-9]{64}$/i.test(a) || !/^[a-f0-9]{64}$/i.test(b)) return false
  let diff = 0
  for (let i = 0; i < 64; i++) diff |= a.toLowerCase().charCodeAt(i) ^ b.toLowerCase().charCodeAt(i)
  return diff === 0
}

/**
 * Baca body mentah dengan batas ukuran. Dipakai callback (butuh byte asli untuk HMAC) dan
 * endpoint create (butuh JSON kecil).
 * @returns {Promise<Uint8Array>} throws 'too_large' | 'bad_body'
 */
export async function readRawBody(request, maxBytes = 64 * 1024) {
  const declared = Number(request.headers.get('content-length') || 0)
  if (declared > maxBytes || !request.body) throw new Error(declared > maxBytes ? 'too_large' : 'bad_body')
  const reader = request.body.getReader()
  const chunks = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        try {
          await reader.cancel()
        } catch {}
        throw new Error('too_large')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

export function decodeJson(bytes) {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new Error('bad_json')
  }
}

export async function readJsonBody(request, maxBytes = 8192) {
  return decodeJson(await readRawBody(request, maxBytes))
}

/** URL checkout hanya boleh milik CGS dan di jalur /checkout/. */
export function isCgsCheckoutUrl(value) {
  try {
    const url = new URL(value)
    return url.origin === CGS_BASE && url.pathname.startsWith(CHECKOUT_PATH)
  } catch {
    return false
  }
}

/** Status CGS yang dianggap berakhir tanpa pembayaran. */
export const isTerminalFailure = (status) => ['FAILED', 'EXPIRED', 'CANCELLED'].includes(status)
