// GET /api/cgs/diag?token=… — diagnosa pembayaran infaq CGS Pay dari peramban.
//
// Berguna saat halaman hanya menampilkan "Pembayaran belum dapat dibuat": endpoint ini
// menunjukkan galat CGS terakhir dan daftar metode yang aktif. Tidak pernah mengembalikan
// API key, whSecret, nama, pesan donatur, atau isi callback. Butuh token: CGS_DIAG_TOKEN
// (disarankan) atau TRAKTEER_WEBHOOK_TOKEN yang sudah ada; tanpa token, jawabannya 404.
import { ensureSchema, json, metaGet } from '../lib/db.js'
import { CGS_BASE, CHECKOUT_HOSTS, callbackSecrets, cgsConfigured, DEPLOY_MARKER, hmacHex } from '../lib/cgs.js'

const notFound = () => new Response(JSON.stringify({ ok: false, error: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

/** Hanya field yang aman: tanpa pesan,IP,atau id pembayaran penyedia. */
const publicAttempt = (r) => ({
  at: r.created_at,
  status: r.status,
  requested_amount: r.requested_amount,
  amount: r.amount,
  payment_method: r.payment_method,
  provider_checkout_ready: Boolean(r.provider_checkout_ready),
  has_checkout_url: Boolean(r.checkout_url),
  // Hanya penanda: isi `qr_string` tidak pernah dikirim ke luar (bisa dipakai membayar).
  has_qr: Boolean(r.qr_string),
  expires_at: r.expires_at
})

export async function onRequestGet({ request, env }) {
  const expected = String(env.CGS_DIAG_TOKEN || env.TRAKTEER_WEBHOOK_TOKEN || '')
  const token = new URL(request.url).searchParams.get('token') || ''
  if (!expected || !safeEqual(token, expected)) return notFound()
  if (!env.DB) return json({ ok: false, error: 'no_database' }, 503)

  await ensureSchema(env.DB)
  const out = {
    ok: true,
    at: Date.now(),
    base: CGS_BASE,
    allowed_checkout_hosts: CHECKOUT_HOSTS,
    configured: {
      api_key: Boolean(env.CGS_APP_API_KEY),
      wh_secret: Boolean(env.CGS_WH_SECRET),
      donation_ingest: env.CGS_DONATION_INGEST === 'on',
      cgs_mode: cgsConfigured(env)
    },
    // Petunjuk bentuk CGS_WH_SECRET (tanpa nilainya) — untuk membedakan salah tempel API key
    // dengan secret webhook, atau ada spasi/kutip yang ikut tersimpan.
    webhook_secret: null,
    last_error: null,
    last_webhook: null,
    last_reconcile: null,
    build: DEPLOY_MARKER,
    methods: null,
    recent: []
  }

  // Bentuk CGS_WH_SECRET (tanpa nilainya) + sidik jari untuk dicocokkan dengan sisi CGS:
  // sidik jari = 8 karakter pertama HMAC-SHA256(whSecret, "quranku-cgs-webhook"). Bisa dikirim ke
  // operator CGS agar mereka menghitung hal yang sama dari secret tersimpan — cocok/tidak cocok
  // terbukti tanpa pernah mengirim rahasianya. 32 bit tidak cukup untuk menebak secret.
  // Satu entri per slot rotasi: `active` (CGS_WH_SECRET), `next` (CGS_WH_SECRET_NEXT),
  // `previous` (CGS_WH_SECRET_PREVIOUS). Semua tanpa nilai rahasia, hanya bentuk + fingerprint
  // agar bisa dicocokkan dengan "FINGERPRINT whSecret" di dasbor CGS.
  out.webhook_secrets = await Promise.all(
    callbackSecrets(env).map(async ({ slot, value }) => {
      const raw = String(value || '')
      const trimmed = raw.trim().replace(/^["']|["']$/g, '').trim()
      let fingerprint = null
      try {
        fingerprint = (await hmacHex(trimmed, 'quranku-cgs-webhook')).slice(0, 8)
      } catch {
        fingerprint = null
      }
      return {
        slot,
        whsec_prefix: /^cgs_whsec_/i.test(trimmed),
        api_key_prefix: /^cgs_live_/i.test(trimmed),
        untrimmed: raw !== trimmed,
        long_enough: trimmed.length >= 32,
        fingerprint,
        fingerprint_algo: 'HMAC-SHA256(trim(whSecret), "quranku-cgs-webhook")[0..8]'
      }
    })
  )
  const activeSecret = out.webhook_secrets.find((x) => x.slot === 'active') || null
  out.webhook_secret = activeSecret
    ? { present: true, ...activeSecret }
    : { present: false, fingerprint: null, fingerprint_algo: 'HMAC-SHA256(trim(whSecret), "quranku-cgs-webhook")[0..8]' }

  try {
    const row = await metaGet(env.DB, 'cgs:last_error')
    if (row) out.last_error = JSON.parse(row.v)
  } catch {}

  // Bukti terakhir bahwa callback CGS benar-benar sampai ke Worker ini.
  // null = belum pernah ada permintaan yang mencapai handler webhook.
  try {
    const row = await metaGet(env.DB, 'cgs:last_webhook')
    if (row) out.last_webhook = JSON.parse(row.v)
  } catch {}

  // Terakhir kali callback PAID menyelamatkan upaya yang sudah ditutup lokal (replay Relay).
  try {
    const row = await metaGet(env.DB, 'cgs:last_reconcile')
    if (row) out.last_reconcile = JSON.parse(row.v)
  } catch {}

  // Daftar metode yang benar-benar aktif di aplikasi QuranKu menurut CGS (sumber kebenaran).
  if (cgsConfigured(env)) {
    try {
      const res = await fetch(`${CGS_BASE}/api/v1/payment-methods`, {
        headers: { authorization: `Bearer ${env.CGS_APP_API_KEY}`, accept: 'application/json' },
        signal: AbortSignal.timeout(10_000)
      })
      const text = await res.text()
      let body = null
      try {
        body = JSON.parse(text)
      } catch {
        body = text.slice(0, 2000)
      }
      out.methods = { http: res.status, body }
    } catch (error) {
      out.methods = { http: 0, error: error?.name === 'TimeoutError' ? 'timeout' : 'unreachable' }
    }
  }

  const { results } = await env.DB.prepare(
    `SELECT created_at, status, requested_amount, amount, payment_method, provider_checkout_ready, checkout_url, qr_string, expires_at
       FROM cgs_payment_attempts ORDER BY created_at DESC LIMIT 5`
  ).all()
  out.recent = (results || []).map(publicAttempt)
  out.counts = await env.DB.prepare(`SELECT status, COUNT(*) AS c FROM cgs_payment_attempts GROUP BY status`).all().then((r) => Object.fromEntries((r.results || []).map((x) => [x.status, x.c])))

  return json(out)
}
