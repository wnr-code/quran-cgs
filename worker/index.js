// Entry Cloudflare Workers: menyajikan aplikasi statis (dist/) dan merutekan /api/* ke handler di functions/.
// Handler yang sama juga tetap bisa dipakai sebagai Pages Functions.
import { onRequestGet as quranGet } from '../functions/api/quran/[[path]].js'
import { onRequestGet as donorsGet } from '../functions/api/donors.js'
import { onConfig, onCreate, onStatus, onClaim, onDiag } from '../functions/api/infaq.js'
import { syncSupports } from '../functions/lib/provider.js'
import { ensureSchema } from '../functions/lib/db.js'
import { onKey, onSubscribe, onUnsubscribe } from '../functions/api/push.js'
import { pushDue } from '../functions/lib/adzan.js'
import { onRequestPost as webhookPost, onRequestGet as webhookGet } from '../functions/api/trakteer-webhook.js'
import { onRequestGet as playVersionGet } from '../functions/api/play-version.js'
import { onRequestPost as cgsCreatePost } from '../functions/api/cgs-infaq-create.js'
import { onRequestGet as cgsStatusGet } from '../functions/api/cgs-infaq-status.js'
import { onRequestPost as cgsWebhookPost } from '../functions/api/cgs-webhook.js'
import { onRequestGet as cgsDiagGet } from '../functions/api/cgs-diag.js'
import { onRequestGet as cgsMethodsGet } from '../functions/api/cgs-methods.js'
import { onRequestGet as cgsReconcileGet, onRequestPost as cgsReconcilePost } from '../functions/api/cgs-reconcile.js'
import { onRequestPost as reportPost } from '../functions/api/report.js'
import { DEPLOY_MARKER } from '../functions/lib/cgs.js'
import { reconcilePending } from '../functions/lib/cgs-reconcile.js'

const json = (obj, status) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } })

// Rute aplikasi memakai URL bersih (/surah/2/255). Semua jalur tanpa ekstensi berkas dilayani
// shell yang sama supaya tautan bisa dibuka langsung, di-refresh, dan dibagikan tanpa tanda #.
const hasFileExtension = (path) => /\.[a-z0-9]+$/i.test(path)
const isAssetPath = (path) =>
  path.startsWith('/assets/') ||
  path.startsWith('/data/') ||
  path.startsWith('/fonts/') ||
  path.startsWith('/icons/') ||
  path.startsWith('/brand') ||
  path.startsWith('/share-templates/') ||
  path.startsWith('/.well-known/')

/**
 * PENTING: Cloudflare menyajikan aset statis SEBELUM Worker, dan memetakan berkas x.html → /x.
 * Karena itu kode di sini TIDAK pernah menerima permintaan yang cocok dengan berkas statis.
 * Jangan memberi nama berkas statis sama dengan rute aplikasi: `public/offline.html` pernah
 * membuat rute `/offline` (halaman Kelola Offline) tertutupi halaman darurat "Anda sedang
 * offline" di produksi. Halaman darurat kini bernama `offline-fallback.html`, dan tes
 * "tidak ada berkas statis yang menutupi rute aplikasi" menjaga agar tidak terulang.
 */

/** Ambil shell (index.html) dari aset statis untuk jalur aplikasi. */
async function serveShell(request, env) {
  const url = new URL(request.url)
  const assetUrl = new URL('/index.html', url.origin)
  const res = await env.ASSETS.fetch(new Request(assetUrl.toString(), request))
  const out = new Response(res.body, res)
  // Shell tidak boleh di-cache lama: versinya berubah setiap deploy.
  out.headers.set('Cache-Control', 'public, max-age=0, must-revalidate')
  out.headers.set('Content-Type', 'text/html; charset=utf-8')
  return out
}

const app = {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    const p = url.pathname.replace(/\/+$/, '')
    const m = request.method
    const base = { request, env, waitUntil: (pr) => ctx.waitUntil(pr) }
    try {
      if (p.startsWith('/api/')) {
        if (p.startsWith('/api/quran/')) {
          if (m !== 'GET') return json({ ok: false, error: 'method_not_allowed' }, 405)
          return await quranGet({ ...base, params: { path: p.slice('/api/quran/'.length).split('/') } })
        }
        if (p === '/api/play/version') {
          if (m !== 'GET' && m !== 'HEAD') return json({ ok: false, error: 'method_not_allowed' }, 405)
          return await playVersionGet({ ...base, params: {} })
        }
        if (p === '/api/donors') {
          if (m !== 'GET') return json({ ok: false, error: 'method_not_allowed' }, 405)
          return await donorsGet({ ...base, params: {} })
        }
        if (p === '/api/report') {
          if (m !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405)
          return await reportPost({ ...base, params: {} })
        }
        // CGS Pay (infaq). Callback diverifikasi dengan HMAC CGS_WH_SECRET; create/status memakai
        // CGS_APP_API_KEY yang hanya ada di sisi Worker.
        // Callback CGS: POST (utama); PUT/PATCH diterima bila bertanda tangan (beberapa pengirim
        // memakai keduanya); HEAD/OPTIONS untuk memastikan rute benar-benar ter-deploy.
        // Alias `/api/webhooks/cgs` mengikuti contoh di dokumentasi CGS.
        if (p === '/api/cgs/webhook' || p === '/api/cgs/webhooks' || p === '/api/webhooks/cgs') {
          if (m === 'POST' || m === 'PUT' || m === 'PATCH') return await cgsWebhookPost({ ...base, params: {} })
          if (m === 'HEAD' || m === 'OPTIONS') {
            return new Response(null, {
              status: 204,
              headers: { 'cache-control': 'no-store', 'x-cgs-endpoint': 'cgs_webhook', 'x-cgs-build': DEPLOY_MARKER }
            })
          }
          // Bukan 404: rute ini ADA, hanya metodenya salah. Memudahkan pemeriksaan dari peramban.
          return json(
            {
              ok: false,
              error: 'method_not_allowed',
              endpoint: 'cgs_webhook',
              allow: 'POST',
              build: DEPLOY_MARKER,
              hint: 'Endpoint webhook aktif. CGS mengirim POST bertanda tangan ke alamat ini.'
            },
            405
          )
        }
        const cgs = {
          'POST /api/cgs/infaq/create': cgsCreatePost,
          'GET /api/cgs/infaq/status': cgsStatusGet,
          'GET /api/cgs/methods': cgsMethodsGet,
          'GET /api/cgs/diag': cgsDiagGet,
          'GET /api/cgs/reconcile': cgsReconcileGet,
          'POST /api/cgs/reconcile': cgsReconcilePost
        }[`${m} ${p}`]
        if (cgs) return await cgs({ ...base, params: {} })
        if (p === '/api/trakteer-webhook') {
          if (m === 'POST') return await webhookPost({ ...base, params: {} })
          if (m === 'GET') return await webhookGet({ ...base, params: {} })
          return json({ ok: false, error: 'method_not_allowed' }, 405)
        }
        const infaq = { 'GET /api/infaq/config': onConfig, 'POST /api/infaq/create': onCreate, 'GET /api/infaq/status': onStatus, 'POST /api/infaq/claim': onClaim, 'GET /api/infaq/diag': onDiag }[`${m} ${p}`]
        if (infaq) return await infaq({ ...base, params: {} })
        const push = { 'GET /api/push/key': onKey, 'POST /api/push/subscribe': onSubscribe, 'POST /api/push/unsubscribe': onUnsubscribe }[`${m} ${p}`]
        if (push) return await push({ ...base, params: {} })
        return json({ ok: false, error: 'not_found' }, 404)
      }
    } catch (e) {
      return json({ ok: false, error: 'server_error' }, 500)
    }
    // Jalur aplikasi tanpa ekstensi (/, /surah/2/255, /infaq, ...) → shell yang sama.
    if ((m === 'GET' || m === 'HEAD') && !hasFileExtension(p) && !isAssetPath(p) && !p.startsWith('/api/')) {
      // Struktur lama yang masih dipakai peta situs / tautan luar: /surat → /quran, /doa → /doa/harian.
      const legacy = { '/surat': '/quran', '/surah': '/quran', '/doa': '/doa/harian', '/jadwal': '/salat' }[p]
      if (legacy) return Response.redirect(new URL(legacy + url.search, url.origin).toString(), 301)
      return serveShell(request, env)
    }
    return env.ASSETS.fetch(request)
  },

  // Cron tiap menit: (1) push adzan/imsak/tarhim yang jatuh tempo; (2) tiap 15 menit menarik riwayat dukungan
  // dari Public API agar donasi yang webhook-nya terlewat tetap tercatat.
  async scheduled(event, env, ctx) {
    if (!env.DB) return
    ctx.waitUntil(
      ensureSchema(env.DB).then(async () => {
        await pushDue(env, new Date(event.scheduledTime || Date.now())).catch(() => {})
        // Sinkronisasi Public API Trakteer berhenti otomatis saat CGS aktif (lihat docs/INFAQ.md):
        // selama transisi, donasi CGS juga tercatat di Trakteer dengan ID berbeda.
        if (!env.CGS_APP_API_KEY && env.TRAKTEER_API_KEY && new Date(event.scheduledTime || Date.now()).getUTCMinutes() % 15 === 0) await syncSupports(env, { minInterval: 60000 })
        // Tiap 5 menit: tanyakan status pembayaran CGS yang belum lunas. Relay bisa tertahan atau
        // berakhir di Dead Letter walaupun uang sudah masuk; ini jalur pemulihannya.
        if (env.CGS_APP_API_KEY && new Date(event.scheduledTime || Date.now()).getUTCMinutes() % 5 === 0) await reconcilePending(env, { limit: 10 }).catch(() => {})
      })
    )
  }
}

// Situs utama/cadangan serta Capacitor's fixed https://localhost WebView origin may call the public app APIs.
const ALLOWED_ORIGINS = new Set(['https://quran.cgs.my.id', 'https://quran-cgs.appwnr.workers.dev', 'https://localhost'])
export const corsHeaders = (origin) =>
  ALLOWED_ORIGINS.has(origin) ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400', Vary: 'Origin' } : null

export default {
  async fetch(request, env, ctx) {
    const cors = new URL(request.url).pathname.startsWith('/api/') && corsHeaders(request.headers.get('Origin') || '')
    if (cors && request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
    const res = await app.fetch(request, env, ctx)
    if (!cors) return res
    const out = new Response(res.body, res)
    for (const [k, v] of Object.entries(cors)) out.headers.set(k, v)
    return out
  },
  scheduled: (event, env, ctx) => app.scheduled(event, env, ctx)
}
