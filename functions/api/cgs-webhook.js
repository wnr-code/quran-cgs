// POST /api/cgs/webhook — callback pembayaran CGS Pay (sumber kebenaran status PAID).
//
// Verifikasi: tanda tangan HMAC-SHA256 atas `${timestamp}.${body mentah}` dengan CGS_WH_SECRET,
// dibandingkan waktu-konstan sebelum JSON di-parse. Callback ganda dijawab 200; kegagalan
// sementara dijawab non-2xx agar CGS mengirim ulang.
//
// Catatan penting soal Relay: pengiriman ulang (retry/replay) memakai tanda tangan ASLI, jadi
// `X-CGS-Timestamp` bisa berumur jam-an. Tanda tangan tetap sah karena HMAC tidak bisa dipalsukan,
// dan setiap event dideduplikasi lewat `cgs_webhook_events`. Karena itu umur pesan dibatasi lebar
// (30 hari) — bukan 5 menit — supaya retry tidak berujung Dead Letter.
import { cleanText, ensureSchema, metaSet } from '../lib/db.js'
import { CURRENCY, SIGNATURE_HEADERS, TIMESTAMP_HEADERS, amountRelation, callbackSecrets, decodeJson, headerValue, readRawBody, sha256Hex, verifyCallbackSignature } from '../lib/cgs.js'

/** Toleransi jam yang terlalu maju (detik). */
const MAX_FUTURE_SECONDS = 300
/**
 * Umur maksimum pesan. Pengembang CGS Pay memastikan tanda tangan & timestamp DIBUAT ULANG pada
 * setiap percobaan (maks 10 percobaan, jeda 1–256 menit), jadi pesan tua memang tidak seharusnya
 * datang. Batas 12 jam tetap longgar untuk seluruh siklus retry bila ada jalur yang memakai ulang
 * header asli, dan tetap membatasi replay lama. Tanda tangan mencakup timestamp, sehingga pesan
 * hanya sah untuk stempel waktunya sendiri.
 */
const MAX_AGE_SECONDS = 12 * 60 * 60
/** Di atas ini pesan dianggap kiriman ulang; hanya dicatat di diagnosa. */
const FRESH_SECONDS = 300

const replay = (body, status = 400) => new Response(JSON.stringify({ ok: false, error: body }), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })
const accepted = (extra = {}) => new Response(JSON.stringify({ ok: true, ...extra }), { status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })

const pickString = (...values) => {
  for (const value of values) if (typeof value === 'string' && value.trim()) return value.trim()
  return ''
}

/** Nominal: angka, angka berbentuk teks, atau desimal bulat. */
const amountOf = (value) => {
  if (value === null || value === undefined || value === '') return null
  const n = Math.round(Number(value))
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

/**
 * CGS mengirim ID pembayaran sebagai `data.payment_id` (lihat docs/third-party-integration.md
 * contoh event `payment.paid`) — BUKAN `data.id`. `paymentId`/`id` hanya diterima sebagai bentuk
 * lama agar callback yang sudah terlanjur dikirim ulang tetap bisa diproses.
 */
const pickId = (payment, keys) => {
  for (const key of keys) {
    const value = payment?.[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}
const paymentIdOf = (payment) => pickId(payment, ['payment_id', 'paymentId', 'id'])
const orderIdOf = (payment) => pickId(payment, ['order_id', 'orderId'])

/** Rujukan internal kita (`QK-…`) bisa dikirim di metadata atau langsung di objek pembayaran. */
const REFERENCE_KEYS = ['external_reference', 'externalReference', 'reference', 'reference_id', 'merchant_ref', 'merchant_reference', 'attempt_id', 'attemptId']
export const referenceCandidates = (payment) => {
  const meta = payment?.metadata && typeof payment.metadata === 'object' ? payment.metadata : {}
  const out = []
  for (const key of REFERENCE_KEYS) {
    const value = pickString(meta[key], payment?.[key])
    if (value && !out.includes(value)) out.push(value)
  }
  return out
}

/**
 * Catat panggilan terakhir (tanpa isi pesan) supaya `/api/cgs/diag` bisa membedakan
 * "CGS tidak pernah sampai ke Worker" dari "sampai tapi ditolak".
 */
async function recordHit(env, info) {
  try {
    if (!env?.DB) return
    await ensureSchema(env.DB)
    await metaSet(env.DB, 'cgs:last_webhook', JSON.stringify({ at: Date.now(), ...info }))
  } catch {
    /* pencatatan tidak boleh menggagalkan callback */
  }
}

export async function onRequestPost(ctx) {
  const { request, env, waitUntil } = ctx
  const hit = {}
  let res
  try {
    res = await handle(ctx, hit)
  } catch {
    res = replay('server_error', 500)
  }
  // Alasan penolakan ikut dicatat supaya /api/cgs/diag bisa menjelaskan kenapa Relay mengulang.
  let reason = ''
  if (res.status >= 400) {
    try {
      reason = String(JSON.parse(await res.clone().text())?.error || '').slice(0, 80)
    } catch {}
  }
  const info = {
    status: res.status,
    method: request.method,
    path: new URL(request.url).pathname,
    signed: Boolean(headerValue(request.headers, SIGNATURE_HEADERS)),
    event_id: (request.headers.get('x-cgs-event-id') || '').slice(0, 80),
    event: hit.event || '',
    reason: reason || hit.reason || '',
    fields: hit.fields || '',
    age: hit.age || 0,
    duplicate: Boolean(hit.duplicate),
    // Diagnosa tanda tangan (tanpa nilai rahasia): header mana, panjang, dan bentuknya.
    sig_header: hit.sig_header || '',
    sig_len: hit.sig_len || 0,
    sig_form: hit.sig_form || '',
    scheme: hit.scheme || '',
    secret_slot: hit.secret_slot || ''
  }
  if (typeof waitUntil === 'function') waitUntil(recordHit(env, info))
  else await recordHit(env, info)
  return res
}

async function handle({ request, env }, hit = {}) {
  // Rotasi aman: aktif + kandidat (NEXT) + lama (PREVIOUS) boleh hidup bersamaan.
  const secrets = callbackSecrets(env)
  if (!secrets.length) return replay('not_configured', 503)

  let raw
  try {
    raw = await readRawBody(request, 128 * 1024)
  } catch (error) {
    return replay(error?.message === 'too_large' ? 'too_large' : 'bad_body', error?.message === 'too_large' ? 413 : 400)
  }

  const timestampHeader = headerValue(request.headers, TIMESTAMP_HEADERS)
  const headerEventId = (request.headers.get('x-cgs-event-id') || '').trim()
  const deliveryId = (request.headers.get('x-cgs-delivery-id') || '').trim()

  // Stempel waktu: detik (10 digit) atau milidetik (13 digit). Nilai mentah tetap dipakai untuk
  // verifikasi karena penyedia menandatangani persis apa yang dikirimnya.
  const tsNumber = /^\d{13}$/.test(timestampHeader) ? Math.floor(Number(timestampHeader) / 1000) : Number(timestampHeader)
  // Kode status dibedakan per sebab supaya dasbor CGS ("HTTP terakhir") sudah menjelaskan
  // masalahnya tanpa perlu membuka /api/cgs/diag: 401 = HMAC tidak cocok (secret beda),
  // 408 = stempel waktu kedaluwarsa, 425 = jam terlalu maju, 400 = format stempel salah.
  if (!/^\d{10}|^\d{13}$/.test(timestampHeader) || !Number.isFinite(tsNumber) || tsNumber <= 0) return replay('invalid_timestamp', 400)
  const age = Math.floor(Date.now() / 1000) - tsNumber
  if (age < -MAX_FUTURE_SECONDS) return replay('future_timestamp', 425)
  if (age > MAX_AGE_SECONDS) return replay('stale_timestamp', 408)
  if (age > FRESH_SECONDS) hit.age = age

  // Tanda tangan: terima varian yang lazim (prefix `sha256=`/`v1=`, hex atau base64, dan pesan
  // `ts.body` sesuai dokumentasi atau `body` saja). Semua varian tetap menuntut `whSecret`, jadi
  // kelonggaran ini tidak membuka pemalsuan.
  const check = await verifyCallbackSignature({ headers: request.headers, timestamp: timestampHeader, body: new TextDecoder().decode(raw), secrets })
  if (!check.ok) {
    hit.reason = 'invalid_signature'
    hit.sig_header = check.header
    hit.sig_len = check.sigLen
    hit.sig_form = check.form
    return replay('invalid_signature', 401)
  }
  hit.scheme = check.scheme || ''
  hit.secret_slot = check.slot || ''

  let payload
  try {
    payload = decodeJson(raw)
  } catch {
    return replay('bad_json', 400)
  }

  // ID pengiriman: header resmi, dengan `payload.id` hanya sebagai cadangan. Formatnya tidak
  // dikunci ke satu pola — Relay memakai awalan sendiri dan itu bukan dasar keamanan (HMAC-lah
  // dasarnya). Yang penting ada dan cukup pendek untuk disimpan.
  const eventId = headerEventId || pickString(payload?.id)
  if (!eventId || eventId.length > 200) return replay('invalid_event_id', 400)
  if (headerEventId && typeof payload?.id === 'string' && payload.id.trim() && payload.id.trim() !== headerEventId) hit.id_mismatch = true

  // Verifikasi dari dasbor CGS ("Tes webhook"): wajib dijawab 200 + challenge apa adanya,
  // dan TIDAK boleh menandai donasi apa pun sebagai lunas.
  hit.event = typeof payload?.event === 'string' ? payload.event.slice(0, 40) : ''
  if (payload?.event === 'webhook.test') {
    const challenge = typeof payload?.data?.challenge === 'string' ? payload.data.challenge : typeof payload?.challenge === 'string' ? payload.challenge : ''
    return new Response(JSON.stringify({ ok: true, event: 'webhook.test', challenge, message: 'QuranKu menerima tes webhook CGS.' }), {
      status: 200,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }
    })
  }

  if (payload?.event !== 'payment.paid') return replay('ignored_event', 400)
  const rawData = payload?.data
  // Sebagian bentuk membungkus objek pembayaran: `data.payment`.
  const payment = rawData && typeof rawData === 'object' ? (rawData.payment && typeof rawData.payment === 'object' ? rawData.payment : rawData) : null
  if (!payment || Array.isArray(payment)) return replay('invalid_payment_data', 422)
  if (String(payment.status ?? '').trim().toUpperCase() !== 'PAID') return replay('invalid_payment_status', 422)

  const paymentId = paymentIdOf(payment)
  const orderId = orderIdOf(payment)
  const references = referenceCandidates(payment)
  if (!paymentId && !references.length && !orderId) {
    // Bentuk payload tak dikenal: catat NAMA field saja (tanpa nilai) agar bisa didiagnosis.
    hit.fields = Object.keys(payment).slice(0, 24).join(',')
    return replay('invalid_payment_data', 422)
  }
  const currency = pickString(payment.currency).toUpperCase()
  if (currency && currency !== CURRENCY) return replay('invalid_currency', 422)
  const paidAmount = amountOf(payment.amount)

  await ensureSchema(env.DB)
  // Cari upaya kita: rujukan internal lebih dulu, lalu ID pembayaran CGS (paling andal karena
  // sudah tersimpan sejak pembayaran dibuat), lalu order_id.
  let attempt = null
  for (const reference of references) {
    attempt = await env.DB.prepare('SELECT * FROM cgs_payment_attempts WHERE external_reference = ? LIMIT 1').bind(reference).first()
    if (attempt) break
  }
  if (!attempt && paymentId) attempt = await env.DB.prepare('SELECT * FROM cgs_payment_attempts WHERE cgs_payment_id = ? LIMIT 1').bind(paymentId).first()
  if (!attempt && orderId) attempt = await env.DB.prepare('SELECT * FROM cgs_payment_attempts WHERE cgs_order_id = ? LIMIT 1').bind(orderId).first()
  if (!attempt) {
    hit.fields = Object.keys(payment).slice(0, 24).join(',')
    return replay('attempt_not_found', 404)
  }

  // Cocokkan seluruh identitas yang kita simpan sebelum mengubah apa pun. payment_id dari
  // penyedia menang; bila callback tidak membawanya, ID tersimpan yang dipakai.
  const appliedPaymentId = paymentId || String(attempt.cgs_payment_id || '')
  if (attempt.cgs_payment_id && paymentId && attempt.cgs_payment_id !== paymentId) return replay('payment_mismatch', 409)
  if (attempt.cgs_order_id && orderId && attempt.cgs_order_id !== orderId) return replay('payment_mismatch', 409)
  const storedAmount = attempt.amount === null || attempt.amount === undefined ? null : Number(attempt.amount)
  const requestedAmount = attempt.requested_amount === null || attempt.requested_amount === undefined ? null : Number(attempt.requested_amount)
  // Nominal boleh lebih besar karena pembulatan QRIS yang disetujui pengguna (lihat amountRelation).
  const relation = paidAmount === null ? 'exact' : amountRelation(storedAmount, paidAmount, requestedAmount)
  if (relation === 'mismatch') return replay('payment_mismatch', 409)
  if (relation === 'rounding') hit.rounding = true
  if (!appliedPaymentId) return replay('invalid_payment_data', 422)

  // Uang benar-benar sudah masuk. Callback bertanda tangan dengan identitas yang cocok adalah sumber
  // kebenaran, jadi upaya yang terlanjur ditutup lokal (EXPIRED/FAILED, mis. karena callback sebelumnya
  // ditolak) tetap dilunasi — bukan dibiarkan menggantung — dan dicatat untuk audit.
  const reopened = attempt.status === 'EXPIRED' || attempt.status === 'FAILED'
  const duplicate = attempt.status === 'PAID'

  const bodyHash = await sha256Hex(raw)
  const now = Date.now()
  // Nama dari formulir hanya dicatat untuk pengelola; Papan Kebaikan tetap menampilkan "Hamba Allah".
  const donorName = cleanText(typeof attempt.donor_name === 'string' ? attempt.donor_name : '', 60)
  const donationName = donorName || 'Hamba Allah'
  const donationId = `cgs:${appliedPaymentId}`
  const message = cleanText(typeof attempt.message === 'string' ? attempt.message : '', 280)
  const amount = paidAmount ?? storedAmount ?? Math.round(Number(attempt.requested_amount) || 0)

  // Satu batch atomik: tandai lunas, catat event (dedup), dan (opsional) simpan donasi.
  // Ingest donasi CGS ke tabel yang sama dengan Trakteer dimatikan selama masa transisi karena
  // penyedia di balik CGS masih Trakteer — baris yang sama bisa masuk lewat /api/trakteer-webhook
  // atau cron syncSupports dengan ID berbeda sehingga Papan Kebaikan menghitung uang dua kali.
  const statements = [
    env.DB.prepare(
      `UPDATE cgs_payment_attempts
          SET status = 'PAID', cgs_payment_id = ?, cgs_order_id = ?, amount = ?,
              paid_at = COALESCE(paid_at, ?), paid_event_id = COALESCE(paid_event_id, ?), updated_at = ?
        WHERE attempt_id = ? AND status <> 'PAID'`
    ).bind(appliedPaymentId, orderId || attempt.cgs_order_id || null, amount, now, eventId, now, attempt.attempt_id),
    env.DB.prepare(
      `INSERT OR IGNORE INTO cgs_webhook_events (event_id, delivery_id, payment_id, order_id, body_hash, received_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).bind(eventId, deliveryId, appliedPaymentId, orderId || attempt.cgs_order_id || '', bodyHash, now)
  ]
  if (env.CGS_DONATION_INGEST === 'on') {
    statements.push(
      env.DB.prepare(
        `INSERT OR IGNORE INTO donations (id, name, unit, quantity, amount, type, is_test, created_at, message, source)
         VALUES (?, ?, 'CGS Pay', 1, ?, 'tip', 0, ?, ?, 'cgs')`
      ).bind(donationId, donationName, amount, now, message)
    )
  }
  await env.DB.batch(statements)
  if (relation === 'rounding') {
    try {
      await metaSet(env.DB, 'cgs:last_rounding', JSON.stringify({ at: now, attempt_id: attempt.attempt_id, requested: requestedAmount, stored: storedAmount, paid: amount }))
    } catch {
      /* audit opsional */
    }
  }
  if (reopened) {
    try {
      await metaSet(env.DB, 'cgs:last_reconcile', JSON.stringify({ at: now, attempt_id: attempt.attempt_id, from: attempt.status, payment_id: appliedPaymentId, amount, event_id: eventId }))
    } catch {
      /* pencatatan audit tidak boleh menggagalkan callback */
    }
  }

  // 200 = diterima/diproses (termasuk kiriman ulang event yang sama sehingga CGS berhenti mencoba).
  const applied = await env.DB.prepare('SELECT status FROM cgs_payment_attempts WHERE attempt_id = ?').bind(attempt.attempt_id).first()
  if (!applied || applied.status !== 'PAID') return replay('event_not_applied', 500)
  hit.duplicate = duplicate
  return accepted({ status: 'PAID', attempt: attempt.attempt_id, duplicate })
}
