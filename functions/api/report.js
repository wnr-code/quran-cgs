import { ensureSchema, json } from '../lib/db.js'
import { readJsonBody, sha256Hex } from '../lib/cgs.js'

const RELAY_URL = 'https://laporan.appwnr.workers.dev/api/v1/report'
const APP_ID = 'quran-cgs'
const MAX_TITLE = 160
const MAX_DESCRIPTION = 5000
const MAX_METADATA = 2000
const PER_IP_PER_HOUR = 5
const GLOBAL_PER_HOUR = 60
const REPORT_TYPES = new Set(['bug', 'error', 'crash', 'feature_request', 'security', 'performance', 'other'])
const ALLOWED_ORIGINS = new Set([
  'https://quran.cgs.my.id',
  'https://quran-cgs.appwnr.workers.dev',
  'https://localhost'
])

export async function onRequestPost({ request, env }) {
  if (!env.LAPORAN_RELAY_APP_KEY) return json({ ok: false, error: 'not_configured' }, 503)
  if (!env.DB) return json({ ok: false, error: 'not_configured' }, 503)

  const origin = request.headers.get('Origin')
  if (origin && !ALLOWED_ORIGINS.has(origin)) return json({ ok: false, error: 'origin_not_allowed' }, 403)

  let report
  try {
    report = await readJsonBody(request, 8192)
  } catch (error) {
    const tooLarge = error?.message === 'too_large'
    return json({ ok: false, error: tooLarge ? 'too_large' : 'bad_json' }, tooLarge ? 413 : 400)
  }

  const type = typeof report?.type === 'string' ? report.type.trim().toLowerCase() : 'bug'
  if (!REPORT_TYPES.has(type)) return json({ ok: false, error: 'invalid_type' }, 400)

  const title = typeof report?.title === 'string' ? report.title.trim().replace(/\s+/g, ' ') : ''
  const description = typeof report?.description === 'string' ? report.description.trim() : ''
  if (!title || title.length > MAX_TITLE) return json({ ok: false, error: 'invalid_title' }, 400)
  if (!description || description.length > MAX_DESCRIPTION) return json({ ok: false, error: 'invalid_description' }, 400)

  const clientRequestKey = typeof report?.client_request_key === 'string' ? report.client_request_key : ''
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(clientRequestKey)) {
    return json({ ok: false, error: 'client_request_key_required' }, 400)
  }

  const metadata = report?.metadata ?? {}
  let metadataJson
  try {
    metadataJson = JSON.stringify(metadata)
  } catch {
    return json({ ok: false, error: 'invalid_metadata' }, 400)
  }
  if (metadataJson.length > MAX_METADATA) return json({ ok: false, error: 'metadata_too_large' }, 400)

  await ensureSchema(env.DB)
  const now = Date.now()
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown'
  const ipHash = (await sha256Hex(`quranku-report-v1|${ip}`)).slice(0, 32)
  const cutoff = now - 60 * 60 * 1000
  const rate = await env.DB.prepare(
    `INSERT INTO report_requests (request_id, ip_hash, created_at)
     SELECT ?, ?, ?
     WHERE (SELECT COUNT(*) FROM report_requests WHERE ip_hash = ? AND created_at >= ?) < ?
       AND (SELECT COUNT(*) FROM report_requests WHERE created_at >= ?) < ?`
  )
    .bind(crypto.randomUUID(), ipHash, now, ipHash, cutoff, PER_IP_PER_HOUR, cutoff, GLOBAL_PER_HOUR)
    .run()
  if (rate.meta.changes !== 1) return json({ ok: false, error: 'rate_limited' }, 429)

  // Buang batas yang lewat agar tabel tetap kecil tanpa menyimpan alamat IP mentah.
  await env.DB.prepare('DELETE FROM report_requests WHERE created_at < ?').bind(cutoff).run()

  const payload = {
    type,
    title,
    description,
    app_version: cleanField(report.app_version, 40),
    platform: cleanField(report.platform, 40),
    metadata
  }

  let upstream
  try {
    upstream = await fetch(RELAY_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-app-id': APP_ID,
        'x-app-key': env.LAPORAN_RELAY_APP_KEY,
        'idempotency-key': clientRequestKey
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000)
    })
  } catch {
    return json({ ok: false, error: 'relay_unavailable' }, 502)
  }

  let result
  try {
    result = await upstream.json()
  } catch {
    console.error('Report relay returned a non-JSON response', upstream.status)
    return json({ ok: false, error: 'relay_error' }, 502)
  }

  if (!upstream.ok) {
    console.error('Report relay rejected a report', upstream.status)
    return json(
      { ok: false, error: upstream.status === 429 ? 'rate_limited' : 'relay_rejected' },
      upstream.status === 429 ? 429 : 502
    )
  }

  return json({ ok: true, issue: result.issue, duplicate: result.duplicate === true }, upstream.status)
}

function cleanField(value, maxLength) {
  if (typeof value !== 'string') return ''
  return value.trim().replace(/[\r\n`]/g, ' ').slice(0, maxLength)
}
