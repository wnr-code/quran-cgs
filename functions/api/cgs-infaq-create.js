// POST /api/cgs/infaq/create — membuat pembayaran infaq di CGS Pay dari sisi Worker.
//
// Browser tidak pernah memegang API key CGS. Nominal berasal dari pilihan pengguna, divalidasi
// di sini; status lunas hanya ditetapkan oleh callback bertanda tangan (/api/cgs/webhook).
import { cleanText, ensureSchema, json } from '../lib/db.js'
import { CGS_BASE, CURRENCY, MAX_IDR, RETURN_URL, cgsConfigured, fetchMethods, isCgsCheckoutUrl, isTerminalFailure, normalizeCreateResponse, readJsonBody, recordCgsError, sha256Hex } from '../lib/cgs.js'

// Pembatas penyalahgunaan: satu IP tidak boleh membanjiri pembuatan pembayaran.
const PER_IP = 12 // upaya per IP per 10 menit (jaringan operator/CGNAT berbagi satu IP)
const GLOBAL = 120 // upaya per jam, seluruh pengguna
const PER_IP_WINDOW = 10 * 60 * 1000
const GLOBAL_WINDOW = 60 * 60 * 1000

/** Sidik jari IP (dengan garam tetap) — alamat IP mentah tidak disimpan. */
async function ipHashOf(request) {
  const ip = request.headers.get('CF-Connecting-IP') || '0'
  return (await sha256Hex(`quranku-cgs-infaq|${ip}`)).slice(0, 24)
}

const findAttempt = (db, requestKey) => db.prepare('SELECT * FROM cgs_payment_attempts WHERE request_key = ? LIMIT 1').bind(requestKey).first()

export async function onRequestPost({ request, env }) {
  if (!cgsConfigured(env)) return json({ ok: false, error: 'not_configured' }, 503)

  let body
  try {
    body = await readJsonBody(request)
  } catch (error) {
    const tooLarge = error?.message === 'too_large'
    return json({ ok: false, error: tooLarge ? 'too_large' : 'bad_json' }, tooLarge ? 413 : 400)
  }

  // Kunci idempotensi lokal per upaya klik. Dikirim di body (bukan header) karena peramban
  // Android/Capacitor tidak boleh memakai header khusus untuk permintaan lintas origin.
  const requestKey = typeof body?.client_request_key === 'string' ? body.client_request_key : ''
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(requestKey)) return json({ ok: false, error: 'idempotency_key_required' }, 400)

  const requestedAmount = body?.amount
  if (typeof requestedAmount !== 'number' || !Number.isSafeInteger(requestedAmount) || requestedAmount <= 0 || requestedAmount > MAX_IDR) {
    return json({ ok: false, error: 'invalid_amount' }, 400)
  }

  // Metode TIDAK boleh dikunci ke QRIS: ID berasal dari GET /api/v1/payment-methods dan bisa
  // berubah mengikuti status provider. Tanpa metode yang eksplisit, pembayaran tidak dibuat.
  const paymentMethod = typeof body?.payment_method === 'string' ? body.payment_method.trim().toLowerCase() : ''
  if (!/^[a-z0-9_-]{1,32}$/.test(paymentMethod)) return json({ ok: false, error: 'payment_method_required' }, 400)

  // Metode tertentu (mis. OVO/LinkAja/Jenius) memerlukan nomor telepon atau cashtag.
  const phone = typeof body?.phone === 'string' ? body.phone.replace(/[^0-9+]/g, '') : ''
  const cashtag = typeof body?.cashtag === 'string' ? body.cashtag.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 40) : ''
  if (phone && !/^\+?[0-9]{8,16}$/.test(phone)) return json({ ok: false, error: 'invalid_phone' }, 400)
  if (cashtag && !/^[A-Za-z0-9._-]{2,40}$/.test(cashtag)) return json({ ok: false, error: 'invalid_cashtag' }, 400)

  const rounding = body?.rounding === 'up' ? 'up' : null
  if (body?.rounding !== undefined && body.rounding !== null && body.rounding !== 'up') return json({ ok: false, error: 'invalid_rounding' }, 400)
  if (rounding && body?.rounding_consent !== true) return json({ ok: false, error: 'rounding_consent_required' }, 400)

  const message = cleanText(String(body?.message || '').replace(/\s+/g, ' '), 280)
  // Nama hanya untuk catatan pengelola (Papan Kebaikan tetap anonim); CGS tidak punya kolom nama.
  const donorName = cleanText(String(body?.name || '').replace(/\s+/g, ' '), 60)
  const requestHash = await sha256Hex(JSON.stringify({ requestedAmount, paymentMethod, phone, cashtag, rounding, message, donorName }))

  // Validasi metode terhadap daftar aktif CGS (bila daftar bisa dibaca; CGS tetap otoritatif).
  // Schema dipastikan lebih dulu: daftar metode di-cache di tabel `meta`.
  await ensureSchema(env.DB)
  const list = await fetchMethods(env)
  if (list.ok && list.methods.length) {
    const chosen = list.methods.find((m) => m.id === paymentMethod)
    if (!chosen) return json({ ok: false, error: 'unsupported_payment_method', methods: list.methods.map((m) => m.id) }, 400)
    if (chosen.min && requestedAmount < chosen.min) return json({ ok: false, error: 'amount_below_minimum', detail: String(chosen.min) }, 400)
    if (chosen.max && requestedAmount > chosen.max) return json({ ok: false, error: 'amount_above_maximum', detail: String(chosen.max) }, 400)
  }

  let attempt = await findAttempt(env.DB, requestKey)
  if (attempt && attempt.request_hash !== requestHash) return json({ ok: false, error: 'idempotency_conflict' }, 409)
  if (attempt && (attempt.status === 'FAILED' || attempt.status === 'EXPIRED')) {
    return json({ ok: false, error: 'attempt_terminal', attempt_id: attempt.attempt_id }, 409)
  }

  if (!attempt) {
    const now = Date.now()
    const ipHash = await ipHashOf(request)
    const mine = await env.DB.prepare('SELECT COUNT(*) AS c FROM cgs_payment_attempts WHERE ip_hash = ?1 AND created_at >= ?2').bind(ipHash, now - PER_IP_WINDOW).first()
    const all = await env.DB.prepare('SELECT COUNT(*) AS c FROM cgs_payment_attempts WHERE created_at >= ?1').bind(now - GLOBAL_WINDOW).first()
    if (Number(mine?.c) >= PER_IP || Number(all?.c) >= GLOBAL) return json({ ok: false, error: 'rate_limited' }, 429)
    const attemptId = crypto.randomUUID().replace(/-/g, '')
    const externalReference = `QK-${attemptId.toUpperCase()}`
    await env.DB.prepare(
      `INSERT OR IGNORE INTO cgs_payment_attempts
         (attempt_id, request_key, request_hash, external_reference, payment_method,
          requested_amount, currency, status, message, donor_name, ip_hash, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'IDR', 'CREATING', ?, ?, ?, ?, ?)`
    )
      .bind(attemptId, requestKey, requestHash, externalReference, paymentMethod, requestedAmount, message, donorName, ipHash, now, now)
      .run()
    attempt = await findAttempt(env.DB, requestKey)
    if (!attempt || attempt.request_hash !== requestHash) return json({ ok: false, error: 'idempotency_conflict' }, 409)
  }

  if (attempt.status === 'PAID') {
    return json({
      ok: true,
      attempt_id: attempt.attempt_id,
      payment_id: attempt.cgs_payment_id,
      order_id: attempt.cgs_order_id,
      status: 'PAID',
      requested_amount: attempt.requested_amount,
      amount: attempt.amount
    })
  }

  // Retry untuk request_key yang sama mengembalikan URL yang sudah tersimpan — bukan membuat
  // pembayaran baru di CGS.
  if (attempt.provider_checkout_ready && (attempt.qr_string || attempt.checkout_url)) {
    return json({
      ok: true,
      attempt_id: attempt.attempt_id,
      payment_id: attempt.cgs_payment_id,
      order_id: attempt.cgs_order_id,
      status: attempt.status,
      requested_amount: attempt.requested_amount,
      amount: attempt.amount,
      // QR lebih dulu: pembayaran tetap di halaman QuranKu. URL CGS hanya cadangan.
      qr: attempt.qr_string || null,
      checkout_url: attempt.qr_string ? null : attempt.checkout_url,
      expires_at: attempt.expires_at
    })
  }

  const attemptId = attempt.attempt_id
  const payload = {
    amount: requestedAmount,
    currency: CURRENCY,
    payment_method: paymentMethod,
    external_reference: attempt.external_reference,
    description: donorName ? `Infaq QuranKu — ${donorName}`.slice(0, 250) : 'Infaq sukarela QuranKu',
    return_url: `${RETURN_URL}?cgs_attempt=${encodeURIComponent(attemptId)}`,
    ...(phone ? { phone } : {}),
    ...(cashtag ? { cashtag } : {}),
    ...(rounding ? { rounding } : {})
  }

  let upstream
  let data
  try {
    upstream = await fetch(`${CGS_BASE}/api/v1/payments/create`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.CGS_APP_API_KEY}`,
        'idempotency-key': `quranku-${attemptId}`,
        'content-type': 'application/json'
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(20_000)
    })
    data = await upstream.json()
  } catch {
    // Permintaan mungkin sudah diterima CGS: pengguna boleh mengulang dengan request_key sama.
    await recordCgsError(env, { code: 'cgs_unavailable', attempt: attemptId })
    return json({ ok: false, error: 'cgs_unavailable', attempt_id: attemptId }, 502)
  }

  if (!upstream.ok) {
    const code = data?.error?.code || data?.code || 'cgs_api_error'
    await recordCgsError(env, { code, http: upstream.status, attempt: attemptId, fields: Object.keys(data?.error || data || {}).slice(0, 8) })
    if (upstream.status >= 400 && upstream.status < 500 && upstream.status !== 408 && upstream.status !== 429) {
      await env.DB.prepare(`UPDATE cgs_payment_attempts SET status = 'FAILED', updated_at = ? WHERE attempt_id = ? AND status = 'CREATING'`)
        .bind(Date.now(), attemptId)
        .run()
    }
    return json({ ok: false, error: code, attempt_id: attemptId }, upstream.status)
  }

  const parsed = normalizeCreateResponse(data)
  if (!parsed.ok) {
    await recordCgsError(env, { code: 'invalid_cgs_response', field: parsed.detail, attempt: attemptId, keys: Object.keys(data && typeof data === 'object' ? data : {}).slice(0, 8) })
    return json({ ok: false, error: 'invalid_cgs_response', detail: parsed.detail, attempt_id: attemptId }, 502)
  }
  const payment = parsed.value

  if (isTerminalFailure(payment.status)) {
    const localStatus = payment.status === 'EXPIRED' ? 'EXPIRED' : 'FAILED'
    await env.DB.prepare(
      `UPDATE cgs_payment_attempts
          SET cgs_payment_id = ?, cgs_order_id = ?, amount = ?, status = ?,
              provider_checkout_ready = 0, checkout_url = NULL, qr_string = '', expires_at = ?, updated_at = ?
        WHERE attempt_id = ? AND request_hash = ? AND status <> 'PAID'`
    )
      .bind(payment.paymentId, payment.orderId, payment.amount, localStatus, payment.expiresAt, Date.now(), attemptId, requestHash)
      .run()
    return json({ ok: false, error: 'payment_terminal', attempt_id: attemptId, status: localStatus }, 409)
  }

  // Sesi yang masih disiapkan penyedia (HTTP 202 / provider_checkout_ready:false tanpa instruksi
  // apa pun) BUKAN kegagalan: simpan id pembayaran agar QR bisa menyusul lewat /status.
  const preparing = !payment.qr && !payment.checkoutUrl && (upstream.status === 202 || data?.provider_checkout_ready === false)
  if (preparing) {
    const now = Date.now()
    await env.DB.prepare(
      `UPDATE cgs_payment_attempts
          SET cgs_payment_id = ?, cgs_order_id = ?, amount = ?, status = 'PENDING', expires_at = ?,
              provider_checkout_ready = 0, checkout_url = NULL, qr_string = '', updated_at = ?
        WHERE attempt_id = ? AND request_hash = ? AND status IN ('CREATING', 'PENDING') AND provider_checkout_ready = 0`
    )
      .bind(payment.paymentId, payment.orderId, payment.amount, payment.expiresAt, now, attemptId, requestHash)
      .run()
    return json(
      {
        ok: true,
        attempt_id: attemptId,
        payment_id: payment.paymentId,
        order_id: payment.orderId,
        status: 'PENDING',
        requested_amount: payment.requestedAmount,
        amount: payment.amount,
        provider_checkout_ready: false,
        qr: null,
        checkout_url: null,
        expires_at: payment.expiresAt
      },
      202
    )
  }

  // Instruksi aman wajib ada: QR inline (utama) atau halaman checkout CGS (cadangan).
  // URL provider (Trakteer/Xendit/Midtrans) tidak pernah dipakai langsung dari sini.
  const hasQr = Boolean(payment.qr)
  const checkoutOk = isCgsCheckoutUrl(payment.checkoutUrl)
  if (!hasQr && !checkoutOk) {
    let host = ''
    try {
      host = new URL(payment.checkoutUrl).host
    } catch {}
    await recordCgsError(env, { code: 'checkout_unavailable', host, attempt: attemptId })
    return json(
      { ok: false, error: 'checkout_unavailable', detail: host || 'kosong', attempt_id: attemptId },
      502
    )
  }

  const checkout = checkoutOk ? new URL(payment.checkoutUrl) : null
  const ready = payment.ready
  const now = Date.now()
  try {
    await env.DB.prepare(
      `UPDATE cgs_payment_attempts
          SET cgs_payment_id = ?, cgs_order_id = ?, amount = ?,
              status = CASE WHEN status IN ('PAID', 'EXPIRED', 'FAILED') THEN status ELSE 'PENDING' END,
              checkout_url = ?, qr_string = ?, provider_checkout_ready = ?, expires_at = ?, updated_at = ?
        WHERE attempt_id = ? AND request_hash = ?`
    )
      .bind(
        payment.paymentId,
        payment.orderId,
        payment.amount,
        checkout ? checkout.href : null,
        payment.qr,
        ready ? 1 : 0,
        payment.expiresAt,
        now,
        attemptId,
        requestHash
      )
      .run()
  } catch {
    // ID pembayaran/order sudah terikat ke upaya lain (tidak boleh terjadi bila CGS sehat):
    // jangan menimpa data, minta pengguna mencoba lagi.
    return json({ ok: false, error: 'provider_duplicate' }, 502)
  }

  const saved = await findAttempt(env.DB, requestKey)
  if (!saved) return json({ ok: false, error: 'attempt_not_saved' }, 500)
  if (saved.status === 'FAILED' || saved.status === 'EXPIRED') {
    return json({ ok: false, error: 'attempt_terminal', attempt_id: attemptId, status: saved.status }, 409)
  }
  const checkoutReady = Boolean(saved.provider_checkout_ready)
  return json(
    {
      ok: true,
      attempt_id: attemptId,
      payment_id: payment.paymentId,
      order_id: payment.orderId,
      status: saved.status,
      requested_amount: payment.requestedAmount,
      amount: payment.amount,
      provider_checkout_ready: checkoutReady,
      qr: saved.status === 'PENDING' && checkoutReady ? payment.qr || null : null,
      // Halaman CGS hanya dikirim bila tidak ada QR (mis. metode handoff gateway).
      checkout_url: saved.status === 'PENDING' && checkoutReady && !payment.qr && checkout ? checkout.href : null,
      expires_at: payment.expiresAt
    },
    saved.status === 'PAID' ? 200 : checkoutReady ? 201 : 202
  )
}
