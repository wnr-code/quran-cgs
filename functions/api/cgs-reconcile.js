// GET|POST /api/cgs/reconcile?token=…&limit=8 — sapu pembayaran yang belum lunas.
//
// Dipakai saat Relay CGS menunjukkan delivery `PENDING` atau Dead Letter padahal mutasi sudah
// berhasil: endpoint ini menanyakan status ke penyedia (server-to-server) lalu melunasi upaya yang
// identitas dan nominalnya cocok. Tidak pernah mengembalikan rahasia, nama, atau pesan donatur.
// Butuh token: CGS_DIAG_TOKEN, atau TRAKTEER_WEBHOOK_TOKEN bila token khusus belum diisi.
import { ensureSchema, json } from '../lib/db.js'
import { cgsConfigured } from '../lib/cgs.js'
import { reconcilePending } from '../lib/cgs-reconcile.js'

const notFound = () => new Response(JSON.stringify({ ok: false, error: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

async function handle({ request, env }) {
  const expected = String(env.CGS_DIAG_TOKEN || env.TRAKTEER_WEBHOOK_TOKEN || '')
  const url = new URL(request.url)
  if (!expected || !safeEqual(url.searchParams.get('token') || '', expected)) return notFound()
  if (!env.DB) return json({ ok: false, error: 'no_database' }, 503)
  if (!cgsConfigured(env)) return json({ ok: false, error: 'not_configured' }, 503)

  await ensureSchema(env.DB)
  const limit = Number(url.searchParams.get('limit') || 8)
  const result = await reconcilePending(env, { limit: Number.isFinite(limit) ? limit : 8 })
  return json({ ok: result.ok, checked: result.checked, paid: result.paid, failed: result.failed, results: result.results })
}

export const onRequestGet = handle
export const onRequestPost = handle
