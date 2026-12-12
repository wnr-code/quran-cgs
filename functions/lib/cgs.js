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
export const CHECKOUT_HOSTS = ['pay.cgs.my.id', 'checkout.cgs.my.id']

export function isCgsCheckoutUrl(value) {
  try {
    const url = new URL(value)
    // Host tetap dikunci ke domain CGS (ini batas keamanan sebenarnya); jalur boleh berubah
    // sewaktu-waktu (/checkout/…, /pay/…, dst.) agar perubahan rute penyedia tidak mematahkan alur.
    return url.protocol === 'https:' && CHECKOUT_HOSTS.includes(url.hostname)
  } catch {
    return false
  }
}

/**
 * Normalisasi respons `POST /api/v1/payments/create`.
 * Toleran terhadap pembungkus `{ data: {...} }` dan angka berbentuk teks, tetapi tetap menolak
 * respons yang tidak bisa dipakai. `detail` menyebut medan yang bermasalah (tanpa nilainya)
 * supaya galat bisa didiagnosis dari peramban tanpa membuka log.
 */
/**
 * `qr_string` adalah instruksi bayar inline dari CGS (mis. payload QRIS). Hanya bentuk yang
 * aman yang diteruskan: ASCII tercetak, panjang wajar, tanpa spasi/kontrol. Selain itu kosong.
 */
export function cleanQrString(value) {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  if (text.length < 8 || text.length > 2048) return ''
  return /^[\x21-\x7E]+$/.test(text) ? text : ''
}

/** Instruksi bayar dari `payment_instructions` (inline QR atau handoff gateway). */
export function paymentInstructions(value) {
  const raw = value && typeof value === 'object' ? value : {}
  const source = raw.payment_instructions && typeof raw.payment_instructions === 'object' ? raw.payment_instructions : raw
  const qr = cleanQrString(source.qr_string ?? source.qr ?? raw.qr_string)
  const gateway = cleanLabel(source.gateway || source.payment_method || '')
  const total = Number(source.total_price)
  return { qr, gateway, total: Number.isSafeInteger(total) && total > 0 ? total : null }
}

export function normalizeCreateResponse(body) {
  const raw = body && typeof body === 'object' ? body : null
  const value = raw && raw.data && typeof raw.data === 'object' ? raw.data : raw
  if (!value) return { ok: false, detail: 'body' }
  const paymentId = typeof value.payment_id === 'string' ? value.payment_id : typeof value.id === 'string' ? value.id : ''
  if (!paymentId) return { ok: false, detail: 'payment_id' }
  const orderId = typeof value.order_id === 'string' && value.order_id ? value.order_id : null
  const status = String(value.status || '').toUpperCase()
  if (!['PENDING', 'PAID', 'FAILED', 'EXPIRED', 'CANCELLED'].includes(status)) return { ok: false, detail: 'status' }
  const currency = String(value.currency || CURRENCY).toUpperCase()
  if (currency !== CURRENCY) return { ok: false, detail: 'currency' }
  const amount = Math.round(Number(value.amount))
  if (!Number.isSafeInteger(amount) || amount <= 0) return { ok: false, detail: 'amount' }
  const requested = Math.round(Number(value.requested_amount ?? amount))
  const checkoutUrl = typeof value.checkout_url === 'string' ? value.checkout_url : ''
  // QR inline adalah instruksi utama (pembayaran tetap di halaman QuranKu). Halaman checkout CGS
  // hanya cadangan bila metode tidak menghasilkan QR.
  const { qr, gateway, total } = paymentInstructions(value)
  // Sebagian respons tidak mengirim `provider_checkout_ready`; QR/URL yang ada dianggap siap.
  const ready = Boolean(qr) || value.provider_checkout_ready === true || (value.provider_checkout_ready === undefined && Boolean(checkoutUrl))
  return {
    ok: true,
    value: {
      paymentId,
      orderId,
      status,
      currency,
      amount,
      requestedAmount: Number.isSafeInteger(requested) && requested > 0 ? requested : amount,
      checkoutUrl,
      qr,
      gateway,
      total,
      ready,
      expiresAt: typeof value.expires_at === 'string' ? value.expires_at : null
    }
  }
}

/** Simpan galat CGS terakhir (tanpa rahasia) untuk endpoint diagnosa. */
export async function recordCgsError(env, info) {
  try {
    const { metaSet } = await import('./db.js')
    await metaSet(env.DB, 'cgs:last_error', JSON.stringify({ at: Date.now(), ...info }))
  } catch {}
}


/**
 * Daftar metode pembayaran yang aktif (`GET /api/v1/payment-methods`, tanpa API key).
 * Hasil disimpan singkat di D1 supaya halaman tidak memanggil CGS pada setiap muat, tetapi
 * tetap segar: metode dapat berubah mengikuti status provider.
 */
export const METHODS_TTL = 5 * 60 * 1000

export function normalizeMethods(body) {
  const list = body && typeof body === 'object' && Array.isArray(body.data) ? body.data : Array.isArray(body) ? body : []
  return list
    .map((m) => {
      if (!m || typeof m !== 'object') return null
      const id = typeof m.id === 'string' ? m.id.trim().toLowerCase() : ''
      if (!/^[a-z0-9_-]{1,32}$/.test(id)) return null
      const num = (v) => (Number.isSafeInteger(Number(v)) && Number(v) > 0 ? Number(v) : null)
      return {
        id,
        label: cleanLabel(m.label || m.name || id),
        description: cleanLabel(m.description || ''),
        group: cleanLabel(m.group_label || m.group || ''),
        min: num(m.min_price),
        max: num(m.max_price)
      }
    })
    .filter(Boolean)
}

const cleanLabel = (v) => String(v ?? '').replace(/[\u0000-\u001F\u007F<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60)

/** @returns {Promise<{ok:boolean, methods:Array, cached:boolean, stale:boolean}>} */
export async function fetchMethods(env, { maxAge = METHODS_TTL, force = false } = {}) {
  const { metaGet, metaSet } = await import('./db.js')
  let cached = null
  try {
    const row = await metaGet(env.DB, 'cgs:methods')
    if (row) cached = JSON.parse(row.v)
  } catch {}
  if (!force && cached && Array.isArray(cached.methods) && Date.now() - cached.at < maxAge) {
    return { ok: true, methods: cached.methods, cached: true, stale: false }
  }
  try {
    const res = await fetch(`${CGS_BASE}/api/v1/payment-methods`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(10_000)
    })
    if (!res.ok) throw new Error(`http_${res.status}`)
    const methods = normalizeMethods(await res.json())
    try {
      await metaSet(env.DB, 'cgs:methods', JSON.stringify({ at: Date.now(), methods }))
    } catch {}
    return { ok: true, methods, cached: false, stale: false }
  } catch {
    // CGS tidak terjangkau: pakai cache lama bila ada, tetapi jangan mengarang metode.
    if (cached && Array.isArray(cached.methods)) return { ok: true, methods: cached.methods, cached: true, stale: true }
    return { ok: false, methods: [], cached: false, stale: false }
  }
}

/** Penanda build rute CGS. Dipakai untuk memastikan domain dilayani kode yang benar. */
export const DEPLOY_MARKER = 'cgs-routes-2026-11'

/** Status CGS yang dianggap berakhir tanpa pembayaran. */
export const isTerminalFailure = (status) => ['FAILED', 'EXPIRED', 'CANCELLED'].includes(status)
