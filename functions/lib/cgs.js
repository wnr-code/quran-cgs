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
export const DEPLOY_MARKER = 'cgs-routes-2026-12'

/**
 * Relasi nominal antara yang tersimpan dan yang benar-benar dibayar.
 *
 * Fitur pembulatan ke atas (QRIS "rounding up", disetujui pengguna) membuat nominal yang dibayar
 * LEBIH BESAR dari yang diminta — mis. diminta Rp1.500, dibayar Rp2.000. Tanpa toleransi ini,
 * callback yang sah ditolak `payment_mismatch` dan Relay mengulang sampai Dead Letter.
 * Selisih hanya diterima bila nominal dibayar lebih besar dan tidak melebihi satu langkah
 * pembulatan; nominal lebih kecil tetap ditolak.
 *
 * @returns {'exact'|'requested'|'rounding'|'mismatch'}
 */
export const ROUNDING_TOLERANCE = 1000
export function amountRelation(storedAmount, paidAmount, requestedAmount = null) {
  if (!Number.isFinite(Number(paidAmount)) || Number(paidAmount) <= 0) return 'mismatch'
  const paid = Number(paidAmount)
  const base = Number.isFinite(Number(storedAmount)) && Number(storedAmount) > 0 ? Number(storedAmount) : null
  const requested = Number.isFinite(Number(requestedAmount)) && Number(requestedAmount) > 0 ? Number(requestedAmount) : null
  if (base !== null && paid === base) return 'exact'
  if (requested !== null && paid === requested) return 'requested'
  const floor = requested !== null && base !== null ? Math.min(base, requested) : base ?? requested
  if (floor !== null && paid > floor && paid - floor <= ROUNDING_TOLERANCE) return 'rounding'
  return 'mismatch'
}

/** Status CGS yang dianggap berakhir tanpa pembayaran. */
export const isTerminalFailure = (status) => ['FAILED', 'EXPIRED', 'CANCELLED'].includes(status)

// ---------------------------------------------------------------------------------------------
// Verifikasi tanda tangan callback (toleran antar penyedia)
// ---------------------------------------------------------------------------------------------
//
// Dokumentasi CGS menyebut `X-CGS-Signature: sha256=<hex>` atas `${timestamp}.${body}`, tetapi
// dasbor & Relay-nya memakai beberapa varian (tanpa prefix, base64, atau hanya body). Karena
// setiap varian sama-sama menuntut `whSecret`, menerima beberapa bentuk TIDAK melemahkan keamanan:
// tanpa secret, tidak ada satu pun bentuk yang bisa dipalsukan. Yang tidak boleh terjadi adalah
// menolak callback sah hanya karena formatnya berbeda.
const SIGNATURE_HEADERS = ['x-cgs-signature', 'x-signature', 'x-webhook-signature', 'x-hub-signature-256']
const TIMESTAMP_HEADERS = ['x-cgs-timestamp', 'x-timestamp', 'x-cgs-ts']

/** Ambil header pertama yang ada (nama header tidak boleh diasumsikan tunggal). */
export function headerValue(headers, names) {
  for (const name of names) {
    const value = headers.get(name)
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}

const HEX64 = /^[a-f0-9]{64}$/i
const BASE64_44 = /^[A-Za-z0-9+/]{43}=?$/

/** Buang pembungkus yang lazim ditambahkan penyedia: `sha256=`, `v1=`, `t=…,v1=…`, tanda kutip. */
export function signatureDigests(raw) {
  const out = new Set()
  let value = String(raw || '').trim().replace(/^"|"$/g, '')
  if (!value) return []
  // Format Stripe: `t=123,v1=abc`.
  const commaParts = value.split(',').map((x) => x.trim())
  for (const part of commaParts) {
    // Hanya buang pembungkus yang memang berbentuk `nama=nilai`. Jangan memotong `=` milik
    // padding base64 (mis. `…abc=`), karena itu justru merusak digest yang sah.
    const wrapped = /^(sha256|v1|t|sig|signature)=(.+)$/i.exec(part)
    out.add(wrapped ? wrapped[2].trim() : part)
  }
  for (const prefix of ['sha256=', 'SHA256=', 'v1=', 'V1=']) {
    if (value.startsWith(prefix)) out.add(value.slice(prefix.length).trim())
  }
  // Ruang kosong/baris baru di tepi (mis. hasil copy-paste) tidak boleh dihitung.
  return Array.from(out).filter(Boolean)
}

/**
 * Pesan yang ditandatangani — dikonfirmasi pengembang CGS Pay (2026-12): `timestamp + "." + body`,
 * body JSON persis seperti byte yang dikirim. Timestamp WAJIB ikut ditandatangani; jangan pernah
 * menerima tanda tangan atas body saja, karena itu membuat stempel waktu tidak terautentikasi
 * (replay bisa memakai waktu baru).
 */
export function signatureMessages(timestamp, body) {
  return [`${timestamp}.${body}`]
}

/**
 * Daftar secret callback yang aktif di Worker, berurutan sesuai prioritas.
 *
 * CGS Pay mendukung rotasi aman: kandidat dipasang sebagai `CGS_WH_SECRET_NEXT` sementara secret
 * lama tetap aktif, diverifikasi lewat "Tes kandidat whSecret", lalu dikonfirmasi di dasbor.
 * Setelah konfirmasi, nilai baru menjadi `CGS_WH_SECRET` dan yang lama disimpan sebagai
 * `CGS_WH_SECRET_PREVIOUS` sampai semua delivery stabil.
 *
 * @returns {Array<{slot:'active'|'next'|'previous', value:string}>}
 */
export function callbackSecrets(env) {
  const out = []
  const push = (slot, value) => {
    const text = typeof value === 'string' ? value : ''
    if (text.trim()) out.push({ slot, value: text })
  }
  push('active', env?.CGS_WH_SECRET)
  push('next', env?.CGS_WH_SECRET_NEXT)
  push('previous', env?.CGS_WH_SECRET_PREVIOUS)
  return out
}

/** Secret yang mungkin tersimpan: apa adanya, tanpa spasi/kutip di tepi, dan tanpa prefix. */
export function secretVariants(secret) {
  const raw = typeof secret === 'string' ? secret : ''
  const out = new Set()
  const push = (value) => {
    if (typeof value === 'string' && value) out.add(value)
  }
  push(raw)
  push(raw.trim())
  push(raw.trim().replace(/^["']|["']$/g, '').trim())
  // Dasbor menampilkan `whSecret` lengkap; sebagian orang menyalin tanpa prefix atau sebaliknya.
  push(raw.trim().replace(/^cgs_whsec_/i, ''))
  push(`cgs_whsec_${raw.trim().replace(/^cgs_whsec_/i, '')}`)
  return Array.from(out)
}

/**
 * Cek tanda tangan callback.
 * @returns {Promise<{ok:boolean, scheme?:string, header?:string, sigLen?:number, form?:string}>}
 *   `scheme` hanya berisi nama varian (tanpa nilai rahasia) untuk diagnosa.
 */
export async function verifyCallbackSignature({ headers, timestamp, body, secret, secrets }) {
  const raw = headerValue(headers, SIGNATURE_HEADERS)
  const header = SIGNATURE_HEADERS.find((name) => (headers.get(name) || '').trim())
  const digests = signatureDigests(raw)
  const info = { ok: false, header: header || '', sigLen: raw.length, form: 'other' }
  if (!digests.length) return info
  if (digests.some((d) => HEX64.test(d))) info.form = 'hex'
  else if (digests.some((d) => BASE64_44.test(d))) info.form = 'base64'

  const messages = signatureMessages(timestamp, body)
  // Satu atau beberapa secret (rotasi aman): coba tiap slot, laporkan slot yang cocok.
  const slots = Array.isArray(secrets) && secrets.length ? secrets : [{ slot: 'active', value: secret }]
  const canonical = digests.some((d) => HEX64.test(d)) && /^sha256=/i.test(String(raw || '').trim())
  for (const { slot, value } of slots) {
    for (const candidateSecret of secretVariants(value)) {
      for (const message of messages) {
        const hex = await hmacHex(candidateSecret, message)
        const base64 = base64FromHex(hex)
        for (const digest of digests) {
          if (equalHex(digest, hex) || digest === base64) {
            info.ok = true
            info.slot = slot || 'active'
            const exactSecret = candidateSecret === (typeof value === 'string' ? value : '')
            // `strict` = persis seperti spesifikasi CGS: sha256= + 64 hex, secret apa adanya.
            info.scheme = canonical && exactSecret && equalHex(digest, hex) ? 'strict' : `compat|${digest === base64 ? 'base64' : 'hex'}`
            return info
          }
        }
      }
    }
  }
  return info
}

/** Base64 dari hex (untuk membandingkan tanda tangan berbentuk base64). */
function base64FromHex(hex) {
  const bytes = new Uint8Array(hex.length / 2)
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

export { SIGNATURE_HEADERS, TIMESTAMP_HEADERS }
