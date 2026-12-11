import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fakeD1 } from './helpers.mjs'
import { submitReport } from '../src/api/report-api.js'
import { APP } from '../src/config.js'
import worker from '../worker/index.js'

const APP_KEY = 'app_key_test_only'
const baseEnv = () => ({ DB: fakeD1(), LAPORAN_RELAY_APP_KEY: APP_KEY })
const ctx = { waitUntil() {} }
const call = (env, body, { origin = 'https://quran.cgs.my.id', ip = '203.0.113.8' } = {}) =>
  worker.fetch(
    new Request('https://quran.cgs.my.id/api/report', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'CF-Connecting-IP': ip,
        ...(origin ? { Origin: origin } : {})
      },
      body: JSON.stringify(body)
    }),
    env,
    ctx
  )
const report = (overrides = {}) => ({
  type: 'bug',
  title: 'Gagal membuka halaman',
  description: 'Terjadi kesalahan saat membuka halaman.',
  client_request_key: 'request-key-000001',
  app_version: '1.4.54',
  platform: 'web',
  metadata: { route: '/quran' },
  ...overrides
})

async function withFetch(implementation, fn) {
  const original = globalThis.fetch
  const requests = []
  globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), init, body: JSON.parse(init.body) })
    return implementation(String(url), init)
  }
  try {
    return [await fn(requests), requests]
  } finally {
    globalThis.fetch = original
  }
}

const relayResponse = (body = { ok: true, issue: { number: 7, url: 'https://github.com/wnr-code/quran-cgs/issues/7' } }, status = 201) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

test('report client: calls QuranKu backend without any relay credential', async () => {
  const originalFetch = globalThis.fetch
  const locationDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'location')
  const requests = []
  Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin: 'https://quran.cgs.my.id' } })
  globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), init, body: JSON.parse(init.body) })
    return relayResponse()
  }
  try {
    const result = await submitReport({
      type: 'bug',
      title: 'Gagal membuka halaman',
      description: 'Jelaskan langkah masalahnya.',
      metadata: { route: '/quran' }
    })
    assert.equal(result.ok, true)
    assert.equal(requests[0].url, 'https://quran.cgs.my.id/api/report')
    assert.equal(requests[0].body.type, 'bug')
    assert.equal(requests[0].body.platform, 'web')
    assert.equal(requests[0].body.app_version, APP.version)
    assert.match(requests[0].body.client_request_key, /^[a-f0-9]{32}$/)
    assert.ok(!JSON.stringify(requests[0].init.headers).includes('app-key'))
  } finally {
    globalThis.fetch = originalFetch
    if (locationDescriptor) Object.defineProperty(globalThis, 'location', locationDescriptor)
    else delete globalThis.location
  }
})

test('report: proxy server-side to fixed QuranKu app identity without exposing app key', async () => {
  const env = baseEnv()
  const [result, requests] = await withFetch(async () => relayResponse(), async () => {
    const response = await call(env, report())
    return { status: response.status, body: await response.json() }
  })

  assert.equal(result.status, 201)
  assert.deepEqual(result.body, {
    ok: true,
    issue: { number: 7, url: 'https://github.com/wnr-code/quran-cgs/issues/7' },
    duplicate: false
  })
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, 'https://laporan.appwnr.workers.dev/api/v1/report')
  assert.equal(requests[0].init.headers['x-app-id'], 'quran-cgs')
  assert.equal(requests[0].init.headers['x-app-key'], APP_KEY)
  assert.equal(requests[0].init.headers['idempotency-key'], 'request-key-000001')
  assert.equal(requests[0].body.title, 'Gagal membuka halaman')
  assert.equal(requests[0].body.app_version, '1.4.54')
  assert.ok(!JSON.stringify(result.body).includes(APP_KEY))
})

test('report: validates input and refuses non-QuranKu browser origins before forwarding', async () => {
  const env = baseEnv()
  await withFetch(async () => {
    throw new Error('request should be rejected before reaching relay')
  }, async () => {
    assert.equal((await call(env, report({ type: 'unexpected' }))).status, 400)
    assert.equal((await call(env, report({ title: '' }))).status, 400)
    assert.equal((await call(env, report({ description: '' }))).status, 400)
    assert.equal((await call(env, report({ client_request_key: 'short' }))).status, 400)
    assert.equal((await call(env, report(), { origin: 'https://attacker.example' })).status, 403)
  })

  const missingSecret = await worker.fetch(
    new Request('https://quran.cgs.my.id/api/report', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(report())
    }),
    { DB: fakeD1() },
    ctx
  )
  assert.equal(missingSecret.status, 503)
})

test('report: enforces per-IP and global hourly quotas', async () => {
  const env = baseEnv()
  await withFetch(async () => relayResponse(), async () => {
    for (let i = 0; i < 5; i++) {
      const response = await call(env, report({ client_request_key: `request-key-${String(i).padStart(6, '0')}` }))
      assert.equal(response.status, 201)
    }
    const limited = await call(env, report({ client_request_key: 'request-key-limit1' }))
    assert.equal(limited.status, 429)
  })

  const globalEnv = baseEnv()
  await withFetch(async () => relayResponse(), async () => {
    for (let i = 0; i < 60; i++) {
      const response = await call(
        globalEnv,
        report({ client_request_key: `request-key-${String(i).padStart(6, '0')}` }),
        { ip: `198.51.100.${i}` }
      )
      assert.equal(response.status, 201)
    }
    const limited = await call(globalEnv, report({ client_request_key: 'request-key-limit2' }), { ip: '192.0.2.1' })
    assert.equal(limited.status, 429)
  })
})
