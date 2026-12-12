// GET /api/cgs/methods — daftar metode pembayaran yang aktif menurut CGS Pay.
//
// Halaman Infaq tidak boleh mengunci QRIS: ID metode berasal dari CGS dan bisa berubah mengikuti
// status provider. Endpoint ini meneruskan daftar itu (di-cache singkat di D1) tanpa rahasia.
import { DEPLOY_MARKER, cgsConfigured, fetchMethods } from '../lib/cgs.js'
import { ensureSchema, json } from '../lib/db.js'

export async function onRequestGet({ env }) {
  if (!env?.DB) return json({ ok: false, error: 'not_configured', methods: [] }, 503)
  // Tabel `meta` dipakai sebagai cache singkat daftar metode.
  try {
    await ensureSchema(env.DB)
  } catch {}
  const result = await fetchMethods(env)
  if (!result.ok) {
    // Sesuai panduan: bila daftar tidak bisa dibaca, tampilkan keadaan "metode tidak tersedia",
    // jangan membuat pembayaran dengan ID tebakan.
    return json({ ok: true, available: false, methods: [], configured: cgsConfigured(env), build: DEPLOY_MARKER }, 200, 'public, max-age=30')
  }
  return json(
    {
      ok: true,
      available: result.methods.length > 0,
      configured: cgsConfigured(env),
      build: DEPLOY_MARKER,
      stale: result.stale,
      methods: result.methods
    },
    200,
    'public, max-age=120'
  )
}
