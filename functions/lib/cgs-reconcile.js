// Rekonsiliasi status pembayaran CGS tanpa menunggu callback.
//
// Relay CGS bisa tertahan (delivery `PENDING`) atau berakhir di Dead Letter walaupun uang sudah
// masuk dan tercatat di mutasi. Penyebabnya bisa apa saja di jalur webhook: Worker sedang deploy,
// D1 sibuk, tanda tangan lama ditolak, atau payload berubah bentuk. Uangnya tetap sah, jadi status
// tidak boleh menggantung.
//
// Sumber kebenaran kedua (sesuai aturan di lib/cgs.js): `GET /api/v1/payments/{payment_id}` dengan
// API key server. Hasil penyedia TIDAK dipercaya mentah-mentah — payment_id, order_id, dan nominal
// dicocokkan lebih dulu dengan baris D1 sebelum status diubah.
import { CGS_BASE, CURRENCY, amountRelation, cgsConfigured, isTerminalFailure } from './cgs.js'
import { metaSet } from './db.js'

/** Status lokal yang masih boleh diselamatkan oleh hasil penyedia. */
export const RECONCILABLE = ['PENDING', 'CREATING', 'EXPIRED', 'FAILED']

/** Nominal dari penyedia: angka, angka berbentuk teks, atau desimal bulat. */
export const amountOf = (value) => {
  if (value === null || value === undefined || value === '') return null
  const n = Math.round(Number(value))
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

const pickString = (...values) => {
  for (const value of values) if (typeof value === 'string' && value.trim()) return value.trim()
  return ''
}

/** Jangan menanyakan CGS lebih sering daripada ini untuk satu upaya (polling halaman ~3 detik). */
export const SYNC_INTERVAL_MS = 6000

async function recordReconcile(env, info) {
  try {
    await metaSet(env.DB, 'cgs:last_reconcile', JSON.stringify({ at: Date.now(), source: 'provider-api', ...info }))
  } catch {
    /* catatan audit tidak boleh menggagalkan rekonsiliasi */
  }
}

/**
 * Sinkronkan satu upaya dengan CGS.
 * @returns {Promise<{ok:boolean, reason?:string, status?:string, paid?:boolean, changed?:boolean,
 *   qr?:string, ready?:boolean, expiresAt?:string|null, amount?:number|null}>}
 */
export async function reconcileOne(env, row, { now = Date.now(), force = true } = {}) {
  if (!row || !row.attempt_id) return { ok: false, reason: 'no_attempt' }
  if (!cgsConfigured(env) || !row.cgs_payment_id) return { ok: false, reason: 'no_provider_id' }
  // Sudah lunas: tidak ada yang perlu ditanyakan lagi.
  if (row.status === 'PAID') return { ok: true, status: 'PAID', paid: true, changed: false }
  if (!force && now - Number(row.updated_at || 0) < SYNC_INTERVAL_MS) return { ok: false, reason: 'throttled' }

  let res
  try {
    res = await fetch(`${CGS_BASE}/api/v1/payments/${encodeURIComponent(row.cgs_payment_id)}`, {
      headers: { authorization: `Bearer ${env.CGS_APP_API_KEY}`, accept: 'application/json' },
      signal: AbortSignal.timeout(8000)
    })
  } catch {
    return { ok: false, reason: 'unreachable' }
  }
  if (!res.ok) return { ok: false, reason: `http_${res.status}` }

  let body
  try {
    body = await res.json()
  } catch {
    return { ok: false, reason: 'bad_json' }
  }
  // Sebagian respons dibungkus `{ data: … }`.
  const value = body && typeof body.data === 'object' && body.data ? body.data : body
  if (!value || typeof value !== 'object') return { ok: false, reason: 'bad_body' }

  // Identitas: payment_id wajib sama; order_id & mata uang hanya dibandingkan bila dikirim.
  const providerPaymentId = pickString(value.payment_id, value.paymentId, value.id)
  if (providerPaymentId !== String(row.cgs_payment_id)) return { ok: false, reason: 'payment_mismatch' }
  const providerOrderId = pickString(value.order_id, value.orderId)
  if (providerOrderId && row.cgs_order_id && providerOrderId !== String(row.cgs_order_id)) return { ok: false, reason: 'order_mismatch' }
  const providerCurrency = pickString(value.currency).toUpperCase()
  if (providerCurrency && providerCurrency !== String(row.currency || CURRENCY).toUpperCase()) return { ok: false, reason: 'currency_mismatch' }

  const status = pickString(value.status).toUpperCase()
  const instructions = value.payment_instructions && typeof value.payment_instructions === 'object' ? value.payment_instructions : value
  const qr = typeof instructions.qr_string === 'string' ? instructions.qr_string : typeof instructions.qr === 'string' ? instructions.qr : ''
  const ready = value.provider_checkout_ready === true || Boolean(qr)
  const expiresAt = pickString(value.expires_at) || null

  // Belum lunas: simpan hanya kesiapan/QR/kedaluwarsa (perilaku lama), jangan sentuh status lunas.
  if (status !== 'PAID') {
    if (row.status === 'PENDING' && (ready || expiresAt)) {
      await env.DB.prepare(
        `UPDATE cgs_payment_attempts
            SET provider_checkout_ready = CASE WHEN ? = 1 THEN 1 ELSE provider_checkout_ready END,
                qr_string = CASE WHEN ? = '' THEN qr_string ELSE ? END,
                expires_at = COALESCE(?, expires_at),
                updated_at = ?
          WHERE attempt_id = ? AND status = 'PENDING'`
      )
        .bind(ready ? 1 : 0, qr, qr, expiresAt, now, row.attempt_id)
        .run()
    } else if (row.status === 'PENDING' && isTerminalFailure(status)) {
      await env.DB.prepare(`UPDATE cgs_payment_attempts SET status = ?, updated_at = ? WHERE attempt_id = ? AND status = 'PENDING'`)
        .bind(status === 'EXPIRED' ? 'EXPIRED' : 'FAILED', now, row.attempt_id)
        .run()
    }
    return { ok: true, status, paid: false, changed: false, qr, ready, expiresAt }
  }

  // Penyedia menyatakan lunas. Nominal dicek terhadap baris D1 sebelum status diubah.
  const providerAmount = amountOf(value.amount)
  const storedAmount = row.amount === null || row.amount === undefined ? null : Number(row.amount)
  const requested = row.requested_amount === null || row.requested_amount === undefined ? null : Number(row.requested_amount)
  const amount = providerAmount ?? storedAmount ?? requested
  if (!amount) return { ok: false, reason: 'amount_unknown', paid: false }
  const relation = providerAmount === null ? 'exact' : amountRelation(storedAmount, providerAmount, requested)
  if (relation === 'mismatch') return { ok: false, reason: 'amount_mismatch', paid: false }
  if (relation === 'rounding') {
    // Pembulatan QRIS yang disetujui pengguna menaikkan nominal; dicatat sebagai audit.
    await recordReconcile(env, { attempt_id: row.attempt_id, note: 'rounding', stored: storedAmount, requested, paid: providerAmount })
  }

  const result = await env.DB.prepare(
    `UPDATE cgs_payment_attempts
        SET status = 'PAID', amount = ?, paid_at = COALESCE(paid_at, ?),
            paid_event_id = CASE WHEN paid_event_id IS NULL OR paid_event_id = '' THEN ? ELSE paid_event_id END,
            updated_at = ?
      WHERE attempt_id = ? AND status <> 'PAID'`
  )
    .bind(amount, now, `sync:${row.cgs_payment_id}`, now, row.attempt_id)
    .run()

  const changed = Number(result?.meta?.changes ?? result?.changes ?? 0) > 0
  if (changed) {
    await recordReconcile(env, { attempt_id: row.attempt_id, from: row.status, payment_id: row.cgs_payment_id, amount })
  }
  return { ok: true, status: 'PAID', paid: true, changed, amount }
}

/**
 * Sapu upaya terbaru yang belum lunas (dipakai cron tiap 5 menit dan endpoint manual).
 * @returns {Promise<{ok:boolean, checked:number, paid:number, failed:number, results:Array}>}
 */
export async function reconcilePending(env, { limit = 8, maxAgeMs = 48 * 60 * 60 * 1000, now = Date.now() } = {}) {
  if (!env?.DB || !cgsConfigured(env)) return { ok: false, error: 'not_configured', checked: 0, paid: 0, failed: 0, results: [] }
  const safeLimit = Math.min(Math.max(Math.trunc(limit) || 8, 1), 25)
  const { results } = await env.DB.prepare(
    `SELECT attempt_id, cgs_payment_id, cgs_order_id, status, requested_amount, amount, currency, updated_at, created_at
       FROM cgs_payment_attempts
      WHERE cgs_payment_id IS NOT NULL AND cgs_payment_id <> ''
        AND status IN ('PENDING','CREATING','EXPIRED','FAILED')
        AND created_at >= ?
      ORDER BY created_at DESC LIMIT ?`
  )
    .bind(now - maxAgeMs, safeLimit)
    .all()

  const out = { ok: true, checked: 0, paid: 0, failed: 0, results: [] }
  for (const row of results || []) {
    const r = await reconcileOne(env, row, { now })
    out.checked += 1
    if (r.ok && r.paid) out.paid += 1
    if (!r.ok) out.failed += 1
    // Ringkasan tanpa data sensitif: tidak ada nama donatur, pesan, atau isi QR.
    out.results.push({ attempt_id: row.attempt_id, status: r.status || row.status, ok: Boolean(r.ok), reason: r.reason || '', paid: Boolean(r.paid) })
  }
  try {
    await metaSet(env.DB, 'cgs:last_sync', JSON.stringify({ at: now, checked: out.checked, paid: out.paid, failed: out.failed }))
  } catch {
    /* audit opsional */
  }
  return out
}
