// POST /api/cgs/webhook — callback pembayaran CGS Pay (sumber kebenaran status PAID).
//
// Verifikasi: tanda tangan HMAC-SHA256 atas `${timestamp}.${body mentah}` dengan CGS_WH_SECRET,
// dibandingkan waktu-konstan sebelum JSON di-parse. Callback ganda dijawab 204; kegagalan
// sementara dijawab non-2xx agar CGS mengirim ulang.
import { cleanText, ensureSchema, metaSet } from '../lib/db.js'
import { CURRENCY, cgsConfigured, decodeJson, equalHex, hmacHex, readRawBody, sha256Hex } from '../lib/cgs.js'

const MAX_SKEW_SECONDS = 300
const replay = (body, status = 400) => new Response(JSON.stringify({ ok: false, error: body }), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })
const okNoContent = () => new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } })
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

const metaValue = (payment, key) => {
  const meta = payment?.metadata && typeof payment.metadata === 'object' ? payment.metadata : {}
  return meta[key] ?? payment?.[key] ?? null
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
    signed: Boolean(request.headers.get('x-cgs-signature')),
    event_id: (request.headers.get('x-cgs-event-id') || '').slice(0, 80),
    event: hit.event || '',
    reason: reason || hit.reason || '',
    fields: hit.fields || ''
  }
  if (typeof waitUntil === 'function') waitUntil(recordHit(env, info))
  else await recordHit(env, info)
  return res
}

async function handle({ request, env }, hit = {}) {
  if (!env?.CGS_WH_SECRET) return replay('not_configured', 503)

  let raw
  try {
    raw = await readRawBody(request, 128 * 1024)
  } catch (error) {
    return replay(error?.message === 'too_large' ? 'too_large' : 'bad_body', error?.message === 'too_large' ? 413 : 400)
  }

  const signatureHeader = request.headers.get('x-cgs-signature') || ''
  const timestamp = request.headers.get('x-cgs-timestamp') || ''
  const eventId = request.headers.get('x-cgs-event-id') || ''
  const deliveryId = request.headers.get('x-cgs-delivery-id') || ''

  if (!/^\d{10}$/.test(timestamp)) return replay('invalid_timestamp', 401)
  if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > MAX_SKEW_SECONDS) return replay('stale_timestamp', 401)
  const signature = signatureHeader.startsWith('sha256=') ? signatureHeader.slice(7) : ''
  const expected = await hmacHex(env.CGS_WH_SECRET, `${timestamp}.${new TextDecoder().decode(raw)}`)
  if (!equalHex(signature, expected)) return replay('invalid_signature', 401)
  if (!/^cgs_[A-Za-z0-9_-]{4,200}$/.test(eventId)) return replay('invalid_event_id', 400)

  let payload
  try {
    payload = decodeJson(raw)
  } catch {
    return replay('bad_json', 400)
  }
  // `id` di body harus sama dengan header — CGS memakai header sebagai identitas pengiriman.
  if (typeof payload?.id === 'string' && payload.id !== eventId) return replay('event_id_mismatch', 400)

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
  const payment = payload?.data
  if (!payment || typeof payment !== 'object' || Array.isArray(payment) || payment.status !== 'PAID') return replay('invalid_payment_status', 422)
  const paymentId = paymentIdOf(payment)
  const orderId = orderIdOf(payment)
  if (!paymentId) {
    // Bentuk payload tak dikenal: catat NAMA field saja (tanpa nilai) agar bisa didiagnosis.
    hit.fields = Object.keys(payment).slice(0, 24).join(',')
    return replay('invalid_payment_data', 422)
  }
  if (payment.currency !== CURRENCY) return replay('invalid_currency', 422)
  const paidAmount = payment.amount
  if (!Number.isSafeInteger(paidAmount) || paidAmount <= 0) return replay('invalid_amount', 422)
  const externalReference = metaValue(payment, 'external_reference')
  if (typeof externalReference !== 'string' || !externalReference) return replay('invalid_reference', 422)

  await ensureSchema(env.DB)
  const attempt = await env.DB.prepare('SELECT * FROM cgs_payment_attempts WHERE external_reference = ? LIMIT 1').bind(externalReference).first()
  if (!attempt) return replay('attempt_not_found', 404)

  // Cocokkan seluruh identitas yang kita simpan sebelum mengubah apa pun.
  if (attempt.cgs_payment_id && attempt.cgs_payment_id !== paymentId) return replay('payment_mismatch', 409)
  if (attempt.cgs_order_id && orderId && attempt.cgs_order_id !== orderId) return replay('payment_mismatch', 409)
  if (attempt.amount !== null && Number(attempt.amount) !== paidAmount) return replay('payment_mismatch', 409)
  // Uang benar-benar sudah masuk. Callback bertanda tangan dengan identitas yang cocok adalah sumber
  // kebenaran, jadi upaya yang terlanjur ditutup lokal (EXPIRED/FAILED, mis. karena callback sebelumnya
  // ditolak) tetap dilunasi — bukan dibiarkan menggantung — dan dicatat untuk audit.
  const reopened = attempt.status === 'EXPIRED' || attempt.status === 'FAILED'

  const bodyHash = await sha256Hex(raw)
  const now = Date.now()
  // Nama dari formulir hanya dicatat untuk pengelola; Papan Kebaikan tetap menampilkan "Hamba Allah".
  const donorName = cleanText(typeof attempt.donor_name === 'string' ? attempt.donor_name : '', 60)
  const donationName = donorName || 'Hamba Allah'
  const donationId = `cgs:${paymentId}`
  const message = cleanText(typeof attempt.message === 'string' ? attempt.message : '', 280)
  const amount = paidAmount

  // Satu batch atomik: tandai lunas, catat event (dedup), dan (opsional) simpan donasi.
  // Ingest donasi CGS ke tabel yang sama dengan Trakteer dimatikan selama masa transisi karena
  // penyedia di balik CGS masih Trakteer — baris yang sama bisa masuk lewat /api/trakteer-webhook
  // atau cron syncSupports dengan ID berbeda sehingga Papan Kebaikan menghitung uang dua kali.
  const statements = [
    env.DB.prepare(
      `UPDATE cgs_payment_attempts
          SET status = 'PAID', cgs_payment_id = ?, cgs_order_id = ?, amount = ?,
              paid_at = ?, paid_event_id = ?, updated_at = ?
        WHERE attempt_id = ? AND status <> 'PAID'`
    ).bind(paymentId, orderId || null, amount, now, eventId, now, attempt.attempt_id),
    env.DB.prepare(
      `INSERT OR IGNORE INTO cgs_webhook_events (event_id, delivery_id, payment_id, order_id, body_hash, received_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).bind(eventId, deliveryId, paymentId, orderId || null, bodyHash, now)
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
  if (reopened) {
    try {
      await metaSet(env.DB, 'cgs:last_reconcile', JSON.stringify({ at: now, attempt_id: attempt.attempt_id, from: attempt.status, payment_id: paymentId, amount, event_id: eventId }))
    } catch {
      /* pencatatan audit tidak boleh menggagalkan callback */
    }
  }

  // 204 = diterima/diproses (termasuk kiriman ulang event yang sama sehingga CGS berhenti mencoba).
  const applied = await env.DB.prepare('SELECT status FROM cgs_payment_attempts WHERE attempt_id = ?').bind(attempt.attempt_id).first()
  if (!applied || applied.status !== 'PAID') return replay('event_not_applied', 500)
  return okNoContent()
}
