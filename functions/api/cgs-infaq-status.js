// GET /api/cgs/infaq/status?attempt_id=... — status pembayaran infaq CGS untuk frontend.
//
// Hanya field publik yang dikembalikan: tanpa API key, tanpa whSecret, tanpa body webhook,
// tanpa nama/pesan donatur. `PAID` di sini hanya berasal dari D1 yang ditulis callback
// bertanda tangan (/api/cgs/webhook), bukan dari parameter browser.
import { ensureSchema, json } from '../lib/db.js'
import { CGS_BASE, cgsConfigured, isTerminalFailure } from '../lib/cgs.js'

const loadAttempt = (db, id) =>
  db
    .prepare(
      `SELECT attempt_id, cgs_payment_id, cgs_order_id, status, requested_amount, amount, currency,
              provider_checkout_ready, checkout_url, expires_at, paid_at
         FROM cgs_payment_attempts WHERE attempt_id = ? LIMIT 1`
    )
    .bind(id)
    .first()

export async function onRequestGet({ request, env }) {
  if (!env?.DB) return json({ ok: false, error: 'not_configured' }, 503)
  await ensureSchema(env.DB)
  const id = new URL(request.url).searchParams.get('attempt_id') || ''
  if (!/^[a-f0-9]{32}$/.test(id)) return json({ ok: false, error: 'invalid_attempt' }, 400)

  let row = await loadAttempt(env.DB, id)
  if (!row) return json({ ok: false, error: 'not_found' }, 404)

  // Checkout belum siap: tanya CGS (server-to-server) lalu simpan hanya kesiapan/status akhir.
  if (row.status === 'PENDING' && row.cgs_payment_id && !row.provider_checkout_ready && cgsConfigured(env)) {
    try {
      const response = await fetch(`${CGS_BASE}/api/v1/payments/${encodeURIComponent(row.cgs_payment_id)}`, {
        headers: { authorization: `Bearer ${env.CGS_APP_API_KEY}` },
        signal: AbortSignal.timeout(8000)
      })
      if (response.ok) {
        const cgs = await response.json()
        // Cocokkan identitas & nominal: jangan menulis status dari respons yang tidak cocok.
        if (
          cgs.payment_id !== row.cgs_payment_id ||
          cgs.order_id !== row.cgs_order_id ||
          Number(cgs.amount) !== Number(row.amount) ||
          cgs.currency !== row.currency
        ) {
          return json({ ok: false, error: 'payment_mismatch' }, 502)
        }
        const now = Date.now()
        if (isTerminalFailure(cgs.status)) {
          const localStatus = cgs.status === 'EXPIRED' ? 'EXPIRED' : 'FAILED'
          await env.DB.prepare(`UPDATE cgs_payment_attempts SET status = ?, updated_at = ? WHERE attempt_id = ? AND status = 'PENDING'`)
            .bind(localStatus, now, id)
            .run()
        } else if (cgs.provider_checkout_ready === true) {
          await env.DB.prepare(
            `UPDATE cgs_payment_attempts
                SET provider_checkout_ready = 1, expires_at = COALESCE(?, expires_at), updated_at = ?
              WHERE attempt_id = ? AND status = 'PENDING'`
          )
            .bind(typeof cgs.expires_at === 'string' ? cgs.expires_at : null, now, id)
            .run()
        }
        row = await loadAttempt(env.DB, id)
      }
    } catch {
      // Gangguan sementara: kembalikan status tersimpan agar frontend bisa polling lagi.
    }
  }

  return json({
    ok: true,
    attempt_id: row.attempt_id,
    status: row.status,
    requested_amount: Number(row.requested_amount),
    amount: row.amount === null ? null : Number(row.amount),
    currency: row.currency,
    provider_checkout_ready: Boolean(row.provider_checkout_ready),
    checkout_url: row.status === 'PENDING' && row.provider_checkout_ready ? row.checkout_url : null,
    expires_at: row.expires_at,
    paid_at: row.paid_at
  })
}
