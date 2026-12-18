// GET /api/cgs/infaq/status?attempt_id=... — status pembayaran infaq CGS untuk frontend.
//
// Hanya field publik yang dikembalikan: tanpa API key, tanpa whSecret, tanpa body webhook,
// tanpa nama/pesan donatur. `PAID` di sini hanya berasal dari D1 yang ditulis callback
// bertanda tangan (/api/cgs/webhook), bukan dari parameter browser.
import { ensureSchema, json } from '../lib/db.js'
import { cgsConfigured } from '../lib/cgs.js'
import { reconcileOne } from '../lib/cgs-reconcile.js'

const loadAttempt = (db, id) =>
  db
    .prepare(
      `SELECT attempt_id, cgs_payment_id, cgs_order_id, status, requested_amount, amount, currency,
              provider_checkout_ready, checkout_url, qr_string, expires_at, paid_at, updated_at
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

  // Tanya CGS (server-to-server) selama belum lunas:
  // 1. melengkapi QR/instruksi saat penyedia masih menyiapkan sesi, dan
  // 2. menyelamatkan pembayaran yang callback-nya tertahan/ditahan Relay — bila penyedia
  //    menyatakan PAID dengan identitas & nominal yang cocok, status lokal ikut dilunasi.
  // Penundaan singkat (SYNC_INTERVAL_MS) mencegah polling halaman membanjiri API CGS.
  // `?sync=1` dipakai tombol "Periksa status" (permintaan eksplisit pengguna); polling latar
  // belakang tidak memanggil CGS terus-menerus — pemulihan otomatis ditangani cron tiap 5 menit.
  const manualSync = new URL(request.url).searchParams.get('sync') === '1'
  if (row.status !== 'PAID' && row.cgs_payment_id && cgsConfigured(env)) {
    const needInstructions = !row.provider_checkout_ready
    if (needInstructions || manualSync) {
      await reconcileOne(env, row, { force: true }).catch(() => {})
      row = await loadAttempt(env.DB, id)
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
    qr: row.status === 'PENDING' && row.provider_checkout_ready ? row.qr_string || null : null,
    // Halaman CGS hanya untuk metode tanpa QR (handoff gateway).
    checkout_url: row.status === 'PENDING' && row.provider_checkout_ready && !row.qr_string ? row.checkout_url : null,
    expires_at: row.expires_at,
    paid_at: row.paid_at
  })
}
