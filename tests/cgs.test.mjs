// Uji integrasi infaq CGS Pay: create (server memegang API key) → checkout halaman penuh →
// callback bertanda tangan HMAC → status. Plus pengamanan double-count saat transisi Trakteer.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { fakeD1 } from './helpers.mjs'
import { ensureSchema } from '../functions/lib/db.js'
import { normalizeCreateResponse, isCgsCheckoutUrl } from '../functions/lib/cgs.js'
import worker from '../worker/index.js'

const KEY = 'cgs_live_uji_rahasia'
const SECRET = 'cgs_whsec_uji_rahasia'
const baseEnv = () => ({ DB: fakeD1(), CGS_APP_API_KEY: KEY, CGS_WH_SECRET: SECRET })
const ctx = { waitUntil() {} }
const call = (env, path, init = {}) => worker.fetch(new Request('https://quran.cgs.my.id' + path, { ...init, headers: { 'CF-Connecting-IP': '1.2.3.4', ...(init.headers || {}) } }), env, ctx)
const post = (env, path, body) => call(env, path, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })
const reqKey = (seed = 'a') => seed.repeat(32)
const QRIS_TEST = '00020101021226670016COM.GOOGLE.PLAY1235802ID5910QURANKU.ID6007JAKARTA6304ABCD'
const checkout = (over = {}) => ({
  payment_id: 'pay_1',
  order_id: 'ord_1',
  status: 'PENDING',
  requested_amount: 10000,
  amount: 10000,
  currency: 'IDR',
  provider_checkout_ready: true,
  checkout_url: 'https://pay.cgs.my.id/checkout/abc123',
  expires_at: '2026-01-01T00:10:00.000Z',
  ...over
})

/** Ganti fetch global selama fn berjalan sambil merekam permintaan yang keluar. */
async function withFetch(impl, fn) {
  const orig = globalThis.fetch
  const seen = []
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), init, body: init?.body ? JSON.parse(init.body) : null })
    return impl(String(url), init)
  }
  try {
    return [await fn(seen), seen]
  } finally {
    globalThis.fetch = orig
  }
}
const checkpoint = () => checkout()
const jsonResponse = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } })
const noNetwork = async () => {
  throw new Error('jaringan tidak boleh dipanggil')
}

const sign = (secret, ts, raw) => `sha256=${createHmac('sha256', secret).update(`${ts}.${raw}`).digest('hex')}`
function webhook(env, payload, { ts = Math.floor(Date.now() / 1000), secret = SECRET, eventId = 'cgs_evt_1', headers = {}, path = '/api/cgs/webhook' } = {}) {
  const raw = JSON.stringify(payload)
  return call(env, path, {
    method: 'POST',
    body: raw,
    headers: { 'content-type': 'application/json', 'X-CGS-Event-Id': eventId, 'X-CGS-Delivery-Id': 'dlv_1', 'X-CGS-Timestamp': String(ts), 'X-CGS-Signature': sign(secret, ts, raw), ...headers }
  })
}
// Bentuk resmi CGS (docs/third-party-integration.md): data.payment_id, bukan data.id.
const paidPayload = (over = {}) => ({
  event: 'payment.paid',
  data: { payment_id: 'pay_1', order_id: 'ord_1', status: 'PAID', amount: 10000, currency: 'IDR', metadata: { external_reference: '' }, ...over }
})

/** Buat upaya lewat endpoint create dengan CGS tiruan, lalu kembalikan attempt_id + ref. */
async function makeAttempt(env, { amount = 10000, key = reqKey(), over = {} } = {}) {
  let out
  await withFetch(
    async () =>
      jsonResponse(
        checkout({
          requested_amount: amount,
          amount,
          metadata: { external_reference: 'diabaikan' },
          ...over
        })
      ),
    async () => {
      out = await (await post(env, '/api/cgs/infaq/create', { payment_method: 'qris', amount, message: 'Semoga berkah', client_request_key: key })).json()
    }
  )
  const row = env.DB._db.prepare('SELECT external_reference FROM cgs_payment_attempts WHERE attempt_id = ?').get(out.attempt_id)
  return { ...out, reference: row.external_reference }
}

test('create: server memegang API key, idempotensi lokal, checkout halaman penuh', async () => {
  const env = baseEnv()
  const [res, seen] = await withFetch(
    async () => jsonResponse(checkout()),
    async () => {
      const r = await post(env, '/api/cgs/infaq/create', { payment_method: 'qris', amount: 10000, message: '  Semoga   berkah <b>x</b> ', client_request_key: reqKey('b') })
      return { status: r.status, json: await r.json() }
    }
  )
  assert.equal(res.status, 201)
  assert.equal(res.json.checkout_url, 'https://pay.cgs.my.id/checkout/abc123')
  const sent = seen.filter((x) => x.url.endsWith('/payments/create'))
  assert.equal(sent.length, 1)
  const createInit = sent[0]
  assert.equal(createInit.url, 'https://pay.cgs.my.id/api/v1/payments/create')
  assert.equal(createInit.init.method, 'POST')
  assert.equal(createInit.init.headers.authorization, `Bearer ${KEY}`, 'API key hanya dikirim server→CGS')
  assert.equal(createInit.init.headers['idempotency-key'], `quranku-${res.json.attempt_id}`)
  assert.equal(createInit.body.payment_method, 'qris')
  assert.equal(createInit.body.amount, 10000)
  assert.equal(createInit.body.currency, 'IDR')
  assert.match(createInit.body.external_reference, /^QK-[A-F0-9]{32}$/)
  assert.match(createInit.body.return_url, new RegExp(`^https://quran\\.cgs\\.my\\.id/infaq\\?cgs_attempt=${res.json.attempt_id}$`))
  assert.ok(!('rounding' in createInit.body), 'tanpa persetujuan, tidak ada pembulatan')
  // Jawaban ke peramban tidak boleh memuat rahasia apa pun.
  assert.ok(!JSON.stringify(res.json).includes(KEY) && !JSON.stringify(res.json).includes(SECRET))
  // Pesan dibersihkan & disimpan hanya di server.
  const row = env.DB._db.prepare('SELECT message, status, amount FROM cgs_payment_attempts').get()
  assert.deepEqual({ ...row }, { message: 'Semoga berkah bx/b', status: 'PENDING', amount: 10000 })
})

test('create: permintaan ulang memakai URL tersimpan; isi berbeda dengan kunci sama ditolak', async () => {
  const env = baseEnv()
  const [first, seen] = await withFetch(
    async () => jsonResponse(checkout()),
    async () => (await post(env, '/api/cgs/infaq/create', { payment_method: 'qris', amount: 10000, client_request_key: reqKey('c') })).json()
  )
  assert.equal(seen.filter((x) => x.url.endsWith('/payments/create')).length, 1)
  // Kiriman ulang (mis. pengguna menekan lagi setelah jaringan putus) tidak membuat pembayaran baru.
  await withFetch(noNetwork, async () => {
    const again = await (await post(env, '/api/cgs/infaq/create', { payment_method: 'qris', amount: 10000, client_request_key: reqKey('c') })).json()
    assert.equal(again.attempt_id, first.attempt_id)
    assert.equal(again.checkout_url, first.checkout_url)
    // Nominal lain dengan kunci yang sama = permintaan berbeda.
    assert.equal((await post(env, '/api/cgs/infaq/create', { payment_method: 'qris', amount: 25000, client_request_key: reqKey('c') })).status, 409)
  })
  assert.equal(env.DB._db.prepare('SELECT COUNT(*) AS c FROM cgs_payment_attempts').get().c, 1)
})

test('create: validasi masukan, pembulatan butuh persetujuan, URL checkout wajib milik CGS', async () => {
  const env = baseEnv()
  const bad = (body) => post(env, '/api/cgs/infaq/create', body)
  await withFetch(noNetwork, async () => {
    assert.equal((await bad({ amount: 10000, payment_method: 'qris' })).status, 400, 'kunci idempotensi wajib')
    assert.equal((await bad({ payment_method: 'qris', client_request_key: reqKey() })).status, 400, 'nominal wajib')
    assert.equal((await bad({ amount: 0, payment_method: 'qris', client_request_key: reqKey() })).status, 400)
    assert.equal((await bad({ amount: -5000, payment_method: 'qris', client_request_key: reqKey() })).status, 400)
    assert.equal((await bad({ amount: 1.5, payment_method: 'qris', client_request_key: reqKey() })).status, 400)
    assert.equal((await bad({ amount: 10000001, payment_method: 'qris', client_request_key: reqKey() })).status, 400)
    assert.equal((await bad({ amount: 10000, payment_method: 'qris', rounding: 'down', rounding_consent: true, client_request_key: reqKey() })).status, 400)
    const noConsent = await bad({ amount: 10050, payment_method: 'qris', rounding: 'up', client_request_key: reqKey() })
    assert.equal(noConsent.status, 400)
    assert.equal((await noConsent.json()).error, 'rounding_consent_required')
    const tooBig = await call(env, '/api/cgs/infaq/create', { method: 'POST', body: 'x'.repeat(9000), headers: { 'content-type': 'application/json' } })
    assert.equal(tooBig.status, 413)
    assert.equal((await bad({ amount: 10000, payment_method: 'qris', client_request_key: 'pendek' })).status, 400)
  })
  // Nominal yang butuh pembulatan: kode diteruskan, upaya lokal ditutup agar bisa dicoba ulang.
  await withFetch(
    async () => jsonResponse({ error: { code: 'amount_requires_rounding', message: 'bulatkan' } }, 400),
    async () => {
      const r = await post(env, '/api/cgs/infaq/create', { payment_method: 'qris', amount: 10050, client_request_key: reqKey('d') })
      assert.equal(r.status, 400)
      assert.equal((await r.json()).error, 'amount_requires_rounding')
    }
  )
  assert.equal(env.DB._db.prepare("SELECT status FROM cgs_payment_attempts WHERE request_key = ?").get(reqKey('d')).status, 'FAILED')
  // Alamat checkout di luar CGS tidak pernah dipakai.
  await withFetch(
    async () => jsonResponse(checkout({ checkout_url: 'https://jahat.example/checkout/x' })),
    async () => {
      const r = await post(env, '/api/cgs/infaq/create', { payment_method: 'qris', amount: 10000, client_request_key: reqKey('e') })
      assert.equal(r.status, 502)
      assert.equal((await r.json()).error, 'checkout_unavailable')
    }
  )
  // Nominal yang dibulatkan oleh penyedia: `amount` final disimpan, `rounding: up` terkirim.
  const [res, seen] = await withFetch(
    async () => jsonResponse(checkout({ requested_amount: 10050, amount: 10100 })),
    async () => (await post(env, '/api/cgs/infaq/create', { payment_method: 'qris', amount: 10050, rounding: 'up', rounding_consent: true, client_request_key: reqKey('f') })).json()
  )
  assert.equal(res.amount, 10100)
  assert.equal(seen.find((x) => x.url.endsWith('/payments/create')).body.rounding, 'up')
})

test('create: penyedia lambat siap → 202 tanpa URL, checkout menyusul lewat status', async () => {
  const env = baseEnv()
  const [res] = await withFetch(
    async () => jsonResponse(checkout({ provider_checkout_ready: false, checkout_url: 'https://pay.cgs.my.id/checkout/abc123' })),
    async () => (await post(env, '/api/cgs/infaq/create', { payment_method: 'qris', amount: 10000, client_request_key: reqKey('g') })).status === 202
  )
  assert.equal(res, true, 'dijawab 202 selama QRIS belum siap')
  const row = env.DB._db.prepare('SELECT provider_checkout_ready, checkout_url FROM cgs_payment_attempts').get()
  assert.equal(row.provider_checkout_ready, 0)
})

test('create: penyedia masih menyiapkan (202 tanpa instruksi) → id disimpan, QR menyusul lewat status', async () => {
  const env = baseEnv()
  let attemptId = ''
  await withFetch(
    async () => jsonResponse({ ...checkout({ provider_checkout_ready: false, checkout_url: '' }) }, 202),
    async () => {
      const r = await post(env, '/api/cgs/infaq/create', { payment_method: 'qris', amount: 10000, client_request_key: reqKey('h') })
      assert.equal(r.status, 202, 'sesi yang masih disiapkan bukan kegagalan')
      const body = await r.json()
      assert.equal(body.ok, true)
      assert.equal(body.provider_checkout_ready, false)
      assert.equal(body.qr, null)
      assert.equal(body.checkout_url, null)
      attemptId = body.attempt_id
    }
  )
  // Tanpa ini, QR tidak akan pernah bisa menyusul karena status tidak tahu payment_id CGS.
  const row = env.DB._db.prepare('SELECT cgs_payment_id, status, provider_checkout_ready FROM cgs_payment_attempts WHERE attempt_id = ?').get(attemptId)
  assert.equal(row.cgs_payment_id, 'pay_1')
  assert.equal(row.status, 'PENDING')
  assert.equal(row.provider_checkout_ready, 0)

  // Status menanyakan CGS; respons tanpa order_id/currency tetap diterima (bukan mismatch palsu).
  await withFetch(
    async (url) => {
      assert.match(url, /\/api\/v1\/payments\/pay_1$/)
      return jsonResponse({ payment_id: 'pay_1', status: 'PENDING', provider_checkout_ready: true, payment_instructions: { qr_string: QRIS } })
    },
    async () => {
      const s = await (await call(env, `/api/cgs/infaq/status?attempt_id=${attemptId}`)).json()
      assert.equal(s.status, 'PENDING')
      assert.equal(s.qr, QRIS, 'QR muncul setelah penyedia siap')
      assert.equal(s.checkout_url, null)
    }
  )

  // Respons yang benar-benar tidak memberi instruksi apa pun tetap ditolak (bukan QR kosong).
  const env2 = baseEnv()
  await withFetch(
    async () => jsonResponse(checkout({ checkout_url: '', provider_checkout_ready: true }), 201),
    async () => {
      const r = await post(env2, '/api/cgs/infaq/create', { payment_method: 'qris', amount: 10000, client_request_key: reqKey('i') })
      assert.equal(r.status, 502)
      assert.equal((await r.json()).error, 'checkout_unavailable')
    }
  )
})

test('status: hanya field publik, PAID hanya dari callback', async () => {
  const env = baseEnv()
  const a = await makeAttempt(env)
  await withFetch(noNetwork, async () => {
    assert.equal((await call(env, '/api/cgs/infaq/status?attempt_id=bukanhex')).status, 400)
    assert.equal((await call(env, '/api/cgs/infaq/status?attempt_id=' + 'f'.repeat(32))).status, 404)
    const s = await (await call(env, `/api/cgs/infaq/status?attempt_id=${a.attempt_id}`)).json()
    assert.equal(s.status, 'PENDING')
    assert.equal(s.requested_amount, 10000)
    assert.ok(!JSON.stringify(s).includes('Semoga'), 'pesan donatur tidak pernah dikirim ke publik')
    assert.ok(!JSON.stringify(s).includes(KEY) && !JSON.stringify(s).includes('QK-'), 'tanpa rahasia & rujukan internal')
  })
  // Halaman penyedia tidak bisa "menyatakan" lunas: status tetap PENDING sampai callback sah.
  await withFetch(noNetwork, async () => {
    assert.equal((await (await call(env, `/api/cgs/infaq/status?attempt_id=${a.attempt_id}&status=PAID`)).json()).status, 'PENDING')
  })
})

test('webhook: tanda tangan, identitas, dan deduplikasi', async () => {
  const env = baseEnv()
  const a = await makeAttempt(env)
  const payload = paidPayload()
  payload.data.metadata.external_reference = a.reference

  // Tanda tangan salah / terlalu tua / jam terlalu maju / bukan event lunas → ditolak.
  assert.equal((await webhook(env, payload, { secret: 'salah' })).status, 401)
  assert.equal((await webhook(env, payload, { ts: Math.floor(Date.now() / 1000) - 40 * 24 * 3600 })).status, 408, 'kedaluwarsa dijawab 408 (bukan 401)')
  assert.equal((await webhook(env, payload, { ts: Math.floor(Date.now() / 1000) + 3600 })).status, 425, 'jam terlalu maju dijawab 425')
  assert.equal((await webhook(env, { ...payload, event: 'payment.created' })).status, 400)
  const stranger = paidPayload({ payment_id: 'pay_tak_dikenal', order_id: 'ord_tak_dikenal' })
  assert.equal((await webhook(env, stranger)).status, 404, 'tanpa rujukan & payment_id asing → tidak ditemukan')
  const unknown = paidPayload({ payment_id: 'pay_tak_dikenal', order_id: 'ord_tak_dikenal' })
  unknown.data.metadata.external_reference = 'QK-' + '0'.repeat(32)
  assert.equal((await webhook(env, unknown)).status, 404, 'rujukan tidak dikenal')
  const mismatch = paidPayload({ amount: 25000 })
  mismatch.data.metadata.external_reference = a.reference
  assert.equal((await webhook(env, mismatch)).status, 409, 'nominal tidak cocok')
  assert.equal(env.DB._db.prepare('SELECT COUNT(*) AS c FROM cgs_webhook_events').get().c, 0)
  assert.equal(env.DB._db.prepare('SELECT status FROM cgs_payment_attempts').get().status, 'PENDING')

  // Callback sah: lunas + event tercatat.
  const ok = await webhook(env, payload)
  assert.equal(ok.status, 200, 'callback sah dijawab 200 supaya Relay berhenti mengulang')
  const row = env.DB._db.prepare('SELECT status, paid_at, paid_event_id, amount FROM cgs_payment_attempts').get()
  assert.equal(row.status, 'PAID')
  assert.equal(row.amount, 10000)
  assert.ok(row.paid_at > 0)
  assert.equal(row.paid_event_id, 'cgs_evt_1')
  assert.equal(env.DB._db.prepare('SELECT COUNT(*) AS c FROM cgs_webhook_events').get().c, 1)
  // Pengiriman ulang (retry CGS) dijawab 200 tanpa menggandakan apa pun.
  const paidAt = row.paid_at
  const again = await webhook(env, payload)
  assert.equal(again.status, 200)
  assert.equal((await again.json()).duplicate, true)
  assert.equal(env.DB._db.prepare('SELECT COUNT(*) AS c FROM cgs_webhook_events').get().c, 1)
  assert.equal(env.DB._db.prepare('SELECT paid_at FROM cgs_payment_attempts').get().paid_at, paidAt)
  // Event lain untuk pembayaran yang sudah lunas tidak mengubah nominal.
  const second = paidPayload({ amount: 99000 })
  second.data.metadata.external_reference = a.reference
  await webhook(env, second, { eventId: 'cgs_evt_2' })
  assert.equal(env.DB._db.prepare('SELECT amount, status FROM cgs_payment_attempts').get().amount, 10000)

  // Transisi: donasi TIDAK disalin ke tabel Trakteer agar Papan Kebaikan tidak menghitung dua kali.
  assert.equal(env.DB._db.prepare('SELECT COUNT(*) AS c FROM donations').get().c, 0)
  // Status akhirnya PAID untuk halaman (tanpa membocorkan rujukan internal).
  await withFetch(noNetwork, async () => {
    const s = await (await call(env, `/api/cgs/infaq/status?attempt_id=${a.attempt_id}`)).json()
    assert.equal(s.status, 'PAID')
    assert.equal(s.amount, 10000)
    assert.equal(s.checkout_url, null)
  })
})

test('webhook: tanda tangan diterima dalam beberapa bentuk (tanpa prefix, base64, body saja, stempel ms)', async () => {
  const cases = [
    {
      name: 'hex tanpa prefix sha256=',
      sign: (ts, raw) => createHmac('sha256', SECRET).update(`${ts}.${raw}`).digest('hex')
    },
    {
      name: 'base64 dari ts.body',
      sign: (ts, raw) => createHmac('sha256', SECRET).update(`${ts}.${raw}`).digest('base64')
    },
    {
      name: 'prefix v1=',
      sign: (ts, raw) => `v1=${createHmac('sha256', SECRET).update(`${ts}.${raw}`).digest('hex')}`
    }
  ]
  for (const item of cases) {
    const env = baseEnv()
    const a = await makeAttempt(env)
    const payload = paidPayload()
    payload.data.metadata.external_reference = a.reference
    const raw = JSON.stringify(payload)
    const ts = Math.floor(Date.now() / 1000)
    const res = await call(env, '/api/cgs/webhook', {
      method: 'POST',
      body: raw,
      headers: { 'content-type': 'application/json', 'X-CGS-Event-Id': `cgs_evt_${item.name.replace(/\W/g, '')}`, 'X-CGS-Timestamp': String(ts), 'X-CGS-Signature': item.sign(ts, raw) }
    })
    assert.equal(res.status, 200, `${item.name}: diterima`)
    assert.equal(env.DB._db.prepare('SELECT status FROM cgs_payment_attempts').get().status, 'PAID', `${item.name}: dilunasi`)
  }

  // Tanda tangan atas body saja DITOLAK: timestamp tidak ikut terautentikasi (spesifikasi CGS
  // selalu menandatangani `timestamp.body`).
  {
    const env = baseEnv()
    const a = await makeAttempt(env)
    const payload = paidPayload()
    payload.data.metadata.external_reference = a.reference
    const raw = JSON.stringify(payload)
    const ts = Math.floor(Date.now() / 1000)
    const res = await call(env, '/api/cgs/webhook', {
      method: 'POST',
      body: raw,
      headers: { 'content-type': 'application/json', 'X-CGS-Event-Id': 'cgs_pevt_body_only', 'X-CGS-Timestamp': String(ts), 'X-CGS-Signature': `sha256=${createHmac('sha256', SECRET).update(raw).digest('hex')}` }
    })
    assert.equal(res.status, 401, 'tanda tangan atas body saja tidak diterima')
    assert.equal(env.DB._db.prepare('SELECT status FROM cgs_payment_attempts').get().status, 'PENDING')
  }

  // Stempel waktu dalam milidetik (13 digit) juga diterima.
  const env = baseEnv()
  const a = await makeAttempt(env)
  const payload = paidPayload()
  payload.data.metadata.external_reference = a.reference
  const raw = JSON.stringify(payload)
  const ms = Date.now()
  const signed = createHmac('sha256', SECRET).update(`${ms}.${raw}`).digest('hex')
  const res = await call(env, '/api/cgs/webhook', {
    method: 'POST',
    body: raw,
    headers: { 'content-type': 'application/json', 'X-CGS-Event-Id': 'cgs_evt_ms', 'X-CGS-Timestamp': String(ms), 'X-CGS-Signature': `sha256=${signed}` }
  })
  assert.equal(res.status, 200, 'stempel milidetik diterima')
})

test('webhook: secret dengan spasi/kutip di tepi tetap cocok; secret salah dicatat di diag', async () => {
  const env = { DB: fakeD1(), CGS_APP_API_KEY: KEY, CGS_WH_SECRET: `  "${SECRET}"\n`, CGS_DIAG_TOKEN: 'tok' }
  const a = await makeAttempt(env)
  const payload = paidPayload()
  payload.data.metadata.external_reference = a.reference
  const raw = JSON.stringify(payload)
  const ts = Math.floor(Date.now() / 1000)
  const res = await call(env, '/api/cgs/webhook', {
    method: 'POST',
    body: raw,
    headers: { 'content-type': 'application/json', 'X-CGS-Event-Id': 'cgs_evt_secret_spasi', 'X-CGS-Timestamp': String(ts), 'X-CGS-Signature': `sha256=${createHmac('sha256', SECRET).update(`${ts}.${raw}`).digest('hex')}` }
  })
  assert.equal(res.status, 200, 'spasi & kutip di tepi secret tidak menggagalkan verifikasi')

  // Secret benar-benar salah: 401 dengan diagnosa bentuk tanda tangan (tanpa nilai rahasia).
  const bad = baseEnv()
  const b = await makeAttempt(bad)
  const p2 = paidPayload()
  p2.data.metadata.external_reference = b.reference
  const raw2 = JSON.stringify(p2)
  const ts2 = Math.floor(Date.now() / 1000)
  const res2 = await call(bad, '/api/cgs/webhook', {
    method: 'POST',
    body: raw2,
    headers: { 'content-type': 'application/json', 'X-CGS-Event-Id': 'cgs_evt_secret_salah', 'X-CGS-Timestamp': String(ts2), 'X-CGS-Signature': `sha256=${createHmac('sha256', 'secret-lain').update(`${ts2}.${raw2}`).digest('hex')}` }
  })
  assert.equal(res2.status, 401)
  const diag = await (await call({ ...bad, CGS_DIAG_TOKEN: 'tok' }, '/api/cgs/diag?token=tok')).json()
  assert.equal(diag.last_webhook.reason, 'invalid_signature')
  assert.equal(diag.last_webhook.sig_header, 'x-cgs-signature')
  assert.equal(diag.last_webhook.sig_len, 71)
  assert.equal(diag.last_webhook.sig_form, 'hex')
  assert.ok(!JSON.stringify(diag.last_webhook).includes(SECRET), 'secret tidak bocor di diagnosa')
})

test('webhook: jendela waktu — retry beberapa menit diterima, pesan sangat tua ditolak', async () => {
  const env = baseEnv()
  const a = await makeAttempt(env)
  const payload = paidPayload()
  payload.data.metadata.external_reference = a.reference
  // CGS membuat ulang timestamp tiap percobaan, tetapi antrean bisa tertunda beberapa menit.
  const late = await webhook(env, payload, { ts: Math.floor(Date.now() / 1000) - 6 * 60 })
  assert.equal(late.status, 200, 'kiriman ulang 6 menit tetap diproses')
  assert.equal(env.DB._db.prepare('SELECT status FROM cgs_payment_attempts').get().status, 'PAID')
  const diagEnv = { ...env, CGS_DIAG_TOKEN: 'tok' }
  const diag = await (await call(diagEnv, '/api/cgs/diag?token=tok')).json()
  assert.ok(diag.last_webhook.age > 0, 'umur pesan tercatat untuk diagnosa')
  assert.equal(diag.last_webhook.scheme, 'strict', 'jalur sesuai spesifikasi CGS ditandai')

  // Lebih dari 12 jam: bukan kiriman ulang yang wajar.
  const env2 = baseEnv()
  const b = await makeAttempt(env2)
  const p2 = paidPayload()
  p2.data.metadata.external_reference = b.reference
  assert.equal((await webhook(env2, p2, { ts: Math.floor(Date.now() / 1000) - 13 * 3600 })).status, 408)
  assert.equal(env2.DB._db.prepare('SELECT status FROM cgs_payment_attempts').get().status, 'PENDING')
})

test('webhook: toleran pada bentuk nilai (status/currency huruf kecil, nominal teks) dan id event bebas', async () => {
  const env = baseEnv()
  const a = await makeAttempt(env)
  const res = await webhook(
    env,
    {
      id: 'evt.9f1c2b7a-relay',
      event: 'payment.paid',
      data: { payment_id: 'pay_1', status: 'paid', amount: '10000', currency: 'idr', external_reference: a.reference }
    },
    { eventId: 'evt.9f1c2b7a-relay' }
  )
  assert.equal(res.status, 200, 'status "paid", currency "idr", dan nominal teks diterima')
  assert.equal(env.DB._db.prepare('SELECT status FROM cgs_payment_attempts').get().status, 'PAID')
  assert.equal(env.DB._db.prepare('SELECT COUNT(*) AS c FROM cgs_webhook_events').get().c, 1)
})

test('webhook: tanpa external_reference tetap dicocokkan lewat payment_id tersimpan', async () => {
  const env = baseEnv()
  await makeAttempt(env)
  const res = await webhook(env, paidPayload(), { eventId: 'cgs_evt_by_payment_id' })
  assert.equal(res.status, 200, 'payment_id sudah tersimpan sejak pembayaran dibuat')
  assert.equal(env.DB._db.prepare('SELECT status FROM cgs_payment_attempts').get().status, 'PAID')
})

test('rekonsiliasi: status menanyakan CGS dan melunasi walau callback tidak pernah datang', async () => {
  const env = baseEnv()
  const a = await makeAttempt(env)
  // Relay tertahan: tidak ada callback sama sekali. Aplikasi menekan "Periksa status".
  await withFetch(
    async (url) => {
      assert.match(url, /\/api\/v1\/payments\/pay_1$/)
      return jsonResponse({ payment_id: 'pay_1', order_id: 'ord_1', status: 'PAID', amount: 10000, currency: 'IDR' })
    },
    async () => {
      const s = await (await call(env, `/api/cgs/infaq/status?attempt_id=${a.attempt_id}&sync=1`)).json()
      assert.equal(s.status, 'PAID', 'status dari penyedia yang identitas & nominalnya cocok')
    }
  )
  const row = env.DB._db.prepare('SELECT status, paid_event_id, amount FROM cgs_payment_attempts WHERE attempt_id = ?').get(a.attempt_id)
  assert.equal(row.status, 'PAID')
  assert.equal(row.amount, 10000)
  assert.match(row.paid_event_id, /^sync:pay_1$/, 'sumber pelunasan dicatat')
  const diag = await (await call({ ...env, CGS_DIAG_TOKEN: 'tok' }, '/api/cgs/diag?token=tok')).json()
  assert.equal(diag.last_reconcile.source, 'provider-api')
})

test('rekonsiliasi: nominal berbeda ditolak; butuh token; sapuan menyelamatkan banyak upaya', async () => {
  const env = { ...baseEnv(), CGS_DIAG_TOKEN: 'tok' }
  await ensureSchema(env.DB)
  const a = await makeAttempt(env)
  const b = await makeAttempt(env, { key: reqKey('c'), over: { payment_id: 'pay_2', order_id: 'ord_2' } })

  // Tanpa token endpoint ini tidak ada.
  assert.equal((await call(env, '/api/cgs/reconcile')).status, 404)
  assert.equal((await call(env, '/api/cgs/reconcile?token=salah')).status, 404)

  // Nominal tidak cocok → status tidak diubah.
  await withFetch(
    async () => jsonResponse({ payment_id: 'pay_1', status: 'PAID', amount: 99000, currency: 'IDR' }),
    async () => {
      const s = await (await call(env, `/api/cgs/infaq/status?attempt_id=${a.attempt_id}&sync=1`)).json()
      assert.equal(s.status, 'PENDING', 'nominal beda tidak boleh melunasi')
    }
  )

  const [body, seen] = await withFetch(
    async (url) => {
      if (url.includes('pay_1')) return jsonResponse({ payment_id: 'pay_1', status: 'PAID', amount: 10000, currency: 'IDR' })
      return jsonResponse({ payment_id: 'pay_2', status: 'PENDING', currency: 'IDR' })
    },
    async () => (await call(env, '/api/cgs/reconcile?token=tok&limit=5')).json()
  )
  assert.equal(body.ok, true)
  assert.equal(body.checked, 2)
  assert.equal(body.paid, 1, 'hanya upaya yang benar-benar lunas diubah')
  assert.ok(seen.some((x) => x.url.includes('/api/v1/payments/')))
  assert.equal(env.DB._db.prepare('SELECT COUNT(*) AS c FROM cgs_payment_attempts WHERE status = ?').get('PAID').c, 1)
  assert.equal(env.DB._db.prepare('SELECT status FROM cgs_payment_attempts WHERE attempt_id = ?').get(b.attempt_id).status, 'PENDING')
})

test('webhook: pembulatan QRIS (diminta Rp1.500, dibayar Rp2.000) tetap dilunasi', async () => {
  const env = { ...baseEnv(), CGS_DIAG_TOKEN: 'tok' }
  await withFetch(
    async () =>
      jsonResponse(
        checkout({
          payment_id: 'pay_round',
          order_id: 'ord_round',
          requested_amount: 1500,
          amount: 1500,
          payment_instructions: { gateway: 'qris', qr_string: QRIS_TEST, total_price: 2000 }
        })
      ),
    async () => {
      await post(env, '/api/cgs/infaq/create', { amount: 1500, payment_method: 'qris', rounding: 'up', rounding_consent: true, client_request_key: reqKey('u') })
    }
  )
  const row = env.DB._db.prepare('SELECT external_reference, requested_amount, amount FROM cgs_payment_attempts').get()
  const payload = {
    id: 'cgs_pevt_round',
    event: 'payment.paid',
    data: { payment_id: 'pay_round', order_id: 'ord_round', status: 'PAID', currency: 'IDR', amount: 2000, external_reference: row.external_reference }
  }
  const res = await webhook(env, payload, { eventId: 'cgs_pevt_round' })
  assert.equal(res.status, 200, 'nominal dibayar lebih besar karena pembulatan tidak boleh ditolak')
  const after = env.DB._db.prepare('SELECT status, amount FROM cgs_payment_attempts').get()
  assert.equal(after.status, 'PAID')
  assert.equal(after.amount, 2000, 'nominal yang tercatat = yang benar-benar dibayar')
  const diag = await (await call(env, '/api/cgs/diag?token=tok')).json()
  assert.equal(diag.last_webhook.status, 200)

  // Nominal jauh lebih besar tetap ditolak (bukan pembulatan).
  const env2 = baseEnv()
  const a = await makeAttempt(env2)
  const bad = paidPayload({ amount: 25000 })
  bad.data.metadata.external_reference = a.reference
  assert.equal((await webhook(env2, bad)).status, 409)
})

test('rekonsiliasi: pembulatan QRIS juga diterima, nominal lebih kecil ditolak', async () => {
  const env = baseEnv()
  const a = await makeAttempt(env, { amount: 1500 })
  await withFetch(
    async () => jsonResponse({ payment_id: 'pay_1', order_id: 'ord_1', status: 'PAID', amount: 2000, currency: 'IDR' }),
    async () => {
      const s = await (await call(env, `/api/cgs/infaq/status?attempt_id=${a.attempt_id}&sync=1`)).json()
      assert.equal(s.status, 'PAID', 'dibayar Rp2.000 untuk permintaan Rp1.500 = pembulatan')
      assert.equal(s.amount, 2000)
    }
  )
  const env2 = baseEnv()
  const b = await makeAttempt(env2, { amount: 1500 })
  await withFetch(
    async () => jsonResponse({ payment_id: 'pay_1', status: 'PAID', amount: 1000, currency: 'IDR' }),
    async () => {
      const s = await (await call(env2, `/api/cgs/infaq/status?attempt_id=${b.attempt_id}&sync=1`)).json()
      assert.equal(s.status, 'PENDING', 'nominal lebih kecil dari permintaan ditolak')
    }
  )
})

test('status: polling latar tidak memanggil CGS; hanya ?sync=1 yang menanyakannya', async () => {
  const env = baseEnv()
  const a = await makeAttempt(env) // instruksi sudah siap → tidak perlu tanya penyedia
  let calls = 0
  await withFetch(
    async () => {
      calls += 1
      return jsonResponse({ payment_id: 'pay_1', status: 'PENDING' })
    },
    async () => {
      const s = await (await call(env, `/api/cgs/infaq/status?attempt_id=${a.attempt_id}`)).json()
      assert.equal(s.status, 'PENDING')
    }
  )
  assert.equal(calls, 0, 'polling berkala tidak membanjiri API CGS')
  // Permintaan eksplisit tetap menanyakan status ke penyedia.
  await withFetch(
    async () => {
      calls += 1
      return jsonResponse({ payment_id: 'pay_1', status: 'PENDING', currency: 'IDR' })
    },
    async () => {
      await call(env, `/api/cgs/infaq/status?attempt_id=${a.attempt_id}&sync=1`)
    }
  )
  assert.equal(calls, 1)
})

test('webhook: rotasi aman — kandidat (NEXT) & secret lama (PREVIOUS) diterima bersamaan', async () => {
  const NEXT = 'cgs_whsec_kandidat_baru_uji_1234567890'
  const PREV = 'cgs_whsec_lama_sebelum_rotasi_0987654321'
  const env = { DB: fakeD1(), CGS_APP_API_KEY: KEY, CGS_WH_SECRET: SECRET, CGS_WH_SECRET_NEXT: NEXT, CGS_WH_SECRET_PREVIOUS: PREV, CGS_DIAG_TOKEN: 'tok' }
  await ensureSchema(env.DB)

  const signWith = (secret, ts, raw) => `sha256=${createHmac('sha256', secret).update(`${ts}.${raw}`).digest('hex')}`
  const send = async (secret, eventId) => {
    const a = await makeAttempt(env, { key: reqKey(eventId.slice(-1)), over: { payment_id: `pay_${eventId}`, order_id: `ord_${eventId}` } })
    const payload = paidPayload({ payment_id: `pay_${eventId}`, order_id: `ord_${eventId}` })
    payload.data.metadata.external_reference = a.reference
    const raw = JSON.stringify(payload)
    const ts = Math.floor(Date.now() / 1000)
    return call(env, '/api/cgs/webhook', {
      method: 'POST',
      body: raw,
      headers: { 'content-type': 'application/json', 'X-CGS-Event-Id': eventId, 'X-CGS-Timestamp': String(ts), 'X-CGS-Signature': signWith(secret, ts, raw) }
    })
  }

  // "Tes kandidat whSecret" di dasbor menandatangani dengan kandidat.
  assert.equal((await send(NEXT, 'cgs_test_evt_next')).status, 200, 'kandidat NEXT diterima')
  let diag = await (await call(env, '/api/cgs/diag?token=tok')).json()
  assert.equal(diag.last_webhook.secret_slot, 'next', 'slot yang cocok tercatat')

  assert.equal((await send(PREV, 'cgs_test_evt_prev')).status, 200, 'secret lama PREVIOUS tetap diterima')
  diag = await (await call(env, '/api/cgs/diag?token=tok')).json()
  assert.equal(diag.last_webhook.secret_slot, 'previous')

  assert.equal((await send(SECRET, 'cgs_test_evt_aktif')).status, 200, 'secret aktif tetap diterima')
  diag = await (await call(env, '/api/cgs/diag?token=tok')).json()
  assert.equal(diag.last_webhook.secret_slot, 'active')

  // Secret asing tetap ditolak.
  assert.equal((await send('cgs_whsec_bukan_milik_siapa_pun_1234', 'cgs_test_evt_asing')).status, 401)

  // Diagnosa: satu entri per slot + fingerprint yang bisa dibandingkan dengan dasbor CGS.
  const slots = diag.webhook_secrets.map((x) => x.slot)
  assert.deepEqual(slots, ['active', 'next', 'previous'])
  const expected = Object.fromEntries(
    [['active', SECRET], ['next', NEXT], ['previous', PREV]].map(([slot, value]) => [slot, createHmac('sha256', value).update('quranku-cgs-webhook').digest('hex').slice(0, 8)])
  )
  for (const item of diag.webhook_secrets) {
    assert.equal(item.fingerprint, expected[item.slot], `fingerprint slot ${item.slot} sesuai rumus`)
    assert.equal(item.whsec_prefix, true)
    assert.equal(item.api_key_prefix, false)
  }
  assert.ok(!JSON.stringify(diag.webhook_secrets).includes(NEXT), 'nilai secret tidak pernah dikirim')
})

test('webhook: tanpa whSecret tidak memproses apa pun', async () => {
  const env = { DB: fakeD1() }
  const raw = JSON.stringify(paidPayload())
  const res = await call(env, '/api/cgs/webhook', {
    method: 'POST',
    body: raw,
    headers: { 'content-type': 'application/json', 'X-CGS-Event-Id': 'cgs_evt_1', 'X-CGS-Timestamp': String(Math.floor(Date.now() / 1000)), 'X-CGS-Signature': sign(SECRET, Math.floor(Date.now() / 1000), raw) }
  })
  assert.equal(res.status, 503)
})

test('create: pembatas laju per IP, tanpa menyimpan alamat IP mentah', async () => {
  const env = baseEnv()
  const statuses = []
  let n = 0
  await withFetch(
    async () =>
      jsonResponse(
        checkout({
          payment_id: `pay_${++n}`,
          order_id: `ord_${n}`,
          external_reference: `QK-${String(n).padStart(32, '0')}`
        })
      ),
    async () => {
      for (let i = 0; i < 13; i++) statuses.push((await post(env, '/api/cgs/infaq/create', { payment_method: 'qris', amount: 10000, client_request_key: `key-${i}`.padEnd(16, 'x') })).status)
    }
  )
  // 12 upaya per IP per 10 menit (CGNAT: banyak pengguna sah berbagi satu IP).
  assert.deepEqual(statuses, [201, 201, 201, 201, 201, 201, 201, 201, 201, 201, 201, 201, 429])
  const rows = env.DB._db.prepare('SELECT ip_hash FROM cgs_payment_attempts').all()
  assert.equal(rows.length, 12, 'permintaan yang ditolak tidak membuat baris')
  assert.match(rows[0].ip_hash, /^[a-f0-9]{24}$/)
  assert.ok(!JSON.stringify(rows).includes('1.2.3.4'), 'alamat IP mentah tidak disimpan')
  // IP lain punya kuota sendiri.
  await withFetch(
    async () => jsonResponse(checkout({ payment_id: 'pay_other', order_id: 'ord_other' })),
    async () => {
      const other = await call(env, '/api/cgs/infaq/create', { method: 'POST', body: JSON.stringify({ amount: 10000, payment_method: 'qris', client_request_key: reqKey('z') }), headers: { 'content-type': 'application/json', 'CF-Connecting-IP': '9.9.9.9' } })
      assert.equal(other.status, 201, 'IP lain punya kuota sendiri')
    }
  )
})

test('transisi: ingest Trakteer berhenti otomatis saat CGS aktif', async () => {
  const env = { DB: fakeD1(), CGS_APP_API_KEY: KEY, TRAKTEER_WEBHOOK_TOKEN: 'tok', TRAKTEER_API_KEY: 'kunci-api' }
  await ensureSchema(env.DB)
  const res = await call(env, '/api/trakteer-webhook', { method: 'POST', headers: { 'X-Webhook-Token': 'tok' }, body: JSON.stringify({ transaction_id: 'w1', supporter_name: 'Umar', price: 5000, quantity: 1 }) })
  assert.equal(res.status, 200)
  assert.equal((await res.json()).skipped, 'cgs_mode')
  assert.equal(env.DB._db.prepare('SELECT COUNT(*) AS c FROM donations').get().c, 0)
  // Tanpa CGS aktif, jalur lama tetap bekerja (rollback aman).
  const old = { DB: fakeD1(), TRAKTEER_WEBHOOK_TOKEN: 'tok' }
  await ensureSchema(old.DB)
  assert.equal((await call(old, '/api/trakteer-webhook', { method: 'POST', headers: { 'X-Webhook-Token': 'tok' }, body: JSON.stringify({ transaction_id: 'w1', supporter_name: 'Umar', price: 5000, quantity: 1 }) })).status, 200)
  assert.equal(old.DB._db.prepare('SELECT COUNT(*) AS c FROM donations').get().c, 1)
  // Cron tidak menarik Public API Trakteer saat CGS aktif.
  await withFetch(noNetwork, async () => {
    await worker.scheduled({ scheduledTime: Date.UTC(2026, 0, 1, 0, 15) }, env, { waitUntil: (p) => p })
  })
})

test('normalisasi respons CGS: pembungkus data, angka teks, dan detail galat', () => {
  const base = { payment_id: 'pay_1', order_id: 'ord_1', status: 'PENDING', currency: 'IDR', amount: 10000, checkout_url: 'https://pay.cgs.my.id/checkout/x' }
  assert.equal(normalizeCreateResponse(base).value.paymentId, 'pay_1')
  // Sebagian API membungkus hasil dalam `data`.
  const wrapped = normalizeCreateResponse({ data: base })
  assert.equal(wrapped.ok, true)
  assert.equal(wrapped.value.paymentId, 'pay_1')
  // Nominal berbentuk teks & huruf kecil pada mata uang tetap diterima.
  assert.equal(normalizeCreateResponse({ ...base, amount: '15000', currency: 'idr' }).value.amount, 15000)
  // `provider_checkout_ready` yang tidak dikirim + ada URL → dianggap siap.
  assert.equal(normalizeCreateResponse(base).value.ready, true)
  assert.equal(normalizeCreateResponse({ ...base, provider_checkout_ready: false }).value.ready, false)
  // order_id tidak wajib (dicocokkan lewat external_reference saat callback).
  assert.equal(normalizeCreateResponse({ ...base, order_id: undefined }).value.orderId, null)
  // Detail menyebut medan yang bermasalah, tanpa nilainya.
  assert.deepEqual(normalizeCreateResponse({ data: { status: 'PENDING' } }), { ok: false, detail: 'payment_id' })
  assert.deepEqual(normalizeCreateResponse({ ...base, status: 'ANEh' }).detail, 'status')
  assert.deepEqual(normalizeCreateResponse({ ...base, currency: 'USD' }).detail, 'currency')
  assert.deepEqual(normalizeCreateResponse({ ...base, amount: 'abc' }).detail, 'amount')
  // Host checkout tetap dikunci ke CGS, jalur boleh berubah.
  assert.equal(isCgsCheckoutUrl('https://pay.cgs.my.id/pay/abc'), true)
  assert.equal(isCgsCheckoutUrl('https://checkout.cgs.my.id/x'), true)
  assert.equal(isCgsCheckoutUrl('https://pay.cgs.my.id.evil.example/checkout/x'), false)
  assert.equal(isCgsCheckoutUrl('http://pay.cgs.my.id/checkout/x'), false)
  assert.equal(isCgsCheckoutUrl('https://quran.cgs.my.id/checkout/x'), false)
})

test('create: respons terbungkus tetap dipakai; galat menyebut detail', async () => {
  const env = baseEnv()
  const [res] = await withFetch(
    async () => jsonResponse({ data: checkpoint() }),
    async () => (await post(env, '/api/cgs/infaq/create', { payment_method: 'qris', amount: 10000, client_request_key: reqKey('w') })).status
  )
  assert.equal(res, 201, 'respons { data: … } tidak lagi ditolak')

  // URL checkout di host lain → 502 dengan detail host (bukan rahasia).
  const [bad] = await withFetch(
    async () => jsonResponse(checkout({ checkout_url: 'https://trakteer.id/lanteraku/tip?quantity=10' })),
    async () => {
      const r = await post(env, '/api/cgs/infaq/create', { payment_method: 'qris', amount: 10000, client_request_key: reqKey('x') })
      return { status: r.status, body: await r.json() }
    }
  )
  assert.equal(bad.status, 502)
  assert.equal(bad.body.error, 'checkout_unavailable')
  assert.equal(bad.body.detail, 'trakteer.id')

  // Respons cacat menyebut medan yang hilang.
  const [missing] = await withFetch(
    async () => jsonResponse({ data: { status: 'PENDING', amount: 10000, currency: 'IDR' } }),
    async () => {
      const r = await post(env, '/api/cgs/infaq/create', { payment_method: 'qris', amount: 10000, client_request_key: reqKey('y') })
      return { status: r.status, body: await r.json() }
    }
  )
  assert.equal(missing.status, 502)
  assert.deepEqual({ error: missing.body.error, detail: missing.body.detail }, { error: 'invalid_cgs_response', detail: 'payment_id' })
})

test('diagnosa /api/cgs/diag: butuh token, tanpa rahasia, sebut galat & metode', async () => {
  const env = { ...baseEnv(), TRAKTEER_WEBHOOK_TOKEN: 'tok' }
  await ensureSchema(env.DB)
  assert.equal((await call(env, '/api/cgs/diag')).status, 404, 'tanpa token = tidak ada')
  assert.equal((await call(env, '/api/cgs/diag?token=salah')).status, 404)
  // Tanpa token apa pun di Worker, endpoint ini tidak ada sama sekali.
  assert.equal((await call(baseEnv(), '/api/cgs/diag?token=tok')).status, 404)

  await makeAttempt(env)
  await withFetch(
    async () => jsonResponse(checkout({ checkout_url: 'https://jahat.example/checkout/x' })),
    async () => {
      await post(env, '/api/cgs/infaq/create', { payment_method: 'qris', amount: 10000, client_request_key: reqKey('q') })
    }
  )
  const [body, seen] = await withFetch(
    async () => jsonResponse({ data: [{ id: 'qris', name: 'QRIS' }] }),
    async () => (await call(env, '/api/cgs/diag?token=tok')).json()
  )
  assert.equal(body.ok, true)
  assert.deepEqual(body.configured, { api_key: true, wh_secret: true, donation_ingest: false, cgs_mode: true })
  assert.equal(body.webhook_secret.present, true)
  assert.equal(body.webhook_secret.api_key_prefix, false, 'secret webhook bukan API key')
  assert.ok(!JSON.stringify(body.webhook_secret).includes(SECRET), 'nilai secret tidak pernah dikirim')
  assert.match(body.webhook_secret.fingerprint, /^[a-f0-9]{8}$/, 'sidik jari untuk dicocokkan dengan CGS')
  assert.equal(body.last_error.code, 'checkout_unavailable')
  assert.equal(body.last_error.host, 'jahat.example')
  assert.equal(body.methods.http, 200)
  assert.deepEqual(body.methods.body.data[0].id, 'qris')
  assert.equal(body.recent.length >= 2, true)
  // Upaya terbaru = yang gagal (URL-nya ditolak), upaya sebelumnya menyimpan URL.
  assert.equal(body.recent[0].status, 'CREATING')
  assert.equal(body.recent[0].has_checkout_url, false)
  assert.equal(body.recent.some((r) => r.has_checkout_url && r.status === 'PENDING'), true)
  assert.ok(!('message' in body.recent[0]) && !('ip_hash' in body.recent[0]))
  assert.ok(!JSON.stringify(body).includes(KEY) && !JSON.stringify(body).includes(SECRET), 'rahasia tidak boleh bocor')
  assert.equal(seen[0].url, 'https://pay.cgs.my.id/api/v1/payment-methods')
  assert.equal(seen[0].init.headers.authorization, `Bearer ${KEY}`)
})

test('metode: daftar dari CGS dipakai apa adanya; ID tebakan ditolak', async () => {
  const env = baseEnv()
  const methodsBody = {
    data: [
      { id: 'qris', label: 'QRIS', description: 'Semua bank & e-wallet', group_label: 'QRIS', min_price: 1000, max_price: 5000000 },
      { id: 'ovo', label: 'OVO', description: 'Butuh nomor telepon', group_label: 'E-Wallet', min_price: 2000, max_price: 2000000 }
    ]
  }
  const impl = async (url) =>
    url.endsWith('/api/v1/payment-methods') ? jsonResponse(methodsBody) : jsonResponse(checkout())
  const [list, seenList] = await withFetch(impl, async () => (await call(env, '/api/cgs/methods')).json())
  assert.equal(list.available, true)
  assert.deepEqual(list.methods.map((m) => m.id), ['qris', 'ovo'])
  assert.equal(seenList[0].url, 'https://pay.cgs.my.id/api/v1/payment-methods')
  assert.ok(!seenList[0].init.headers.authorization, 'daftar metode tidak butuh API key')

  // Daftar di-cache di D1: permintaan berikutnya tidak memanggil CGS lagi.
  await withFetch(noNetwork, async () => {
    const again = await (await call(env, '/api/cgs/methods')).json()
    assert.deepEqual(again.methods.map((m) => m.id), ['qris', 'ovo'])
  })

  // Metode di luar daftar tidak diteruskan ke CGS.
  await withFetch(noNetwork, async () => {
    const r = await post(env, '/api/cgs/infaq/create', { amount: 10000, payment_method: 'dana', client_request_key: reqKey('m') })
    assert.equal(r.status, 400)
    const body = await r.json()
    assert.equal(body.error, 'unsupported_payment_method')
    assert.deepEqual(body.methods, ['qris', 'ovo'])
    // Batas nominal metode juga dihormati.
    const big = await post(env, '/api/cgs/infaq/create', { amount: 6000000, payment_method: 'qris', client_request_key: reqKey('n') })
    assert.equal(big.status, 400)
    assert.equal((await big.json()).error, 'amount_above_maximum')
  })

  // Metode yang dipilih benar-benar dikirim, dan nama hanya jadi bagian deskripsi.
  const [res, seen] = await withFetch(impl, async () =>
    (await post(env, '/api/cgs/infaq/create', { amount: 5000, payment_method: 'ovo', name: 'Ahmad  Fauzi', client_request_key: reqKey('o') })).json()
  )
  const create = seen.find((s) => s.url.endsWith('/payments/create'))
  assert.equal(create.body.payment_method, 'ovo')
  assert.equal(create.body.description, 'Infaq QuranKu — Ahmad Fauzi')
  assert.ok(!JSON.stringify(res).includes('Ahmad'), 'nama tidak dikembalikan ke peramban')
  const row = env.DB._db.prepare("SELECT donor_name, payment_method FROM cgs_payment_attempts WHERE request_key = ?").get(reqKey('o'))
  assert.deepEqual({ ...row }, { donor_name: 'Ahmad Fauzi', payment_method: 'ovo' })
})

test('webhook: tes dari dasbor CGS dijawab 200 dengan challenge, tanpa menandai lunas', async () => {
  const env = baseEnv()
  await ensureSchema(env.DB)
  const res = await webhook(env, { id: 'cgs_evt_test_1', event: 'webhook.test', data: { challenge: 'abc-123' } }, { eventId: 'cgs_evt_test_1' })
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.equal(body.event, 'webhook.test')
  assert.equal(body.challenge, 'abc-123')
  const rows = env.DB._db.prepare('SELECT COUNT(*) AS c FROM cgs_webhook_events').get()
  assert.equal(rows.c, 0, 'tes webhook tidak mencatat event pembayaran')
  const donations = env.DB._db.prepare('SELECT COUNT(*) AS c FROM donations').get()
  assert.equal(donations.c, 0)
  // `id` body yang berbeda dari header hanya dicatat (tanda tangan tetap penentu keamanan).
  const mismatch = await webhook(env, { id: 'cgs_evt_lain', event: 'webhook.test', data: { challenge: 'x' } }, { eventId: 'cgs_evt_1' })
  assert.equal(mismatch.status, 200)
  // Event lain tetap ditolak agar CGS mengirim ulang hanya yang penting.
  const other = await webhook(env, { id: 'cgs_evt_2', event: 'payment.created', data: {} }, { eventId: 'cgs_evt_2' })
  assert.equal(other.status, 400)
})

test('webhook: menerima data.payment_id (bentuk resmi CGS) dan bentuk lama data.id', async () => {
  for (const [label, field] of [['payment_id', 'payment_id'], ['id lama', 'id']]) {
    const env = baseEnv()
    const { reference } = await makeAttempt(env)
    const res = await webhook(env, { id: 'cgs_evt_shape', event: 'payment.paid', data: { [field]: 'pay_1', order_id: 'ord_1', status: 'PAID', amount: 10000, currency: 'IDR', external_reference: reference } }, { eventId: 'cgs_evt_shape' })
    assert.equal(res.status, 200, `${label}: callback diterima`)
    const row = env.DB._db.prepare('SELECT status, cgs_payment_id, cgs_order_id FROM cgs_payment_attempts').get()
    assert.equal(row.status, 'PAID', `${label}: upaya ditandai lunas`)
    assert.equal(row.cgs_payment_id, 'pay_1')
    assert.equal(row.cgs_order_id, 'ord_1')
  }
})

test('webhook: callback PAID tetap diterima saat upaya lokal sudah ditutup (replay Relay)', async () => {
  const env = baseEnv()
  const { attempt_id, reference } = await makeAttempt(env)
  // Simulasi: status lokal sempat EXPIRED (mis. callback sebelumnya ditolak), lalu CGS mengirim ulang.
  env.DB._db.prepare("UPDATE cgs_payment_attempts SET status = 'EXPIRED' WHERE attempt_id = ?").run(attempt_id)
  const payload = {
    id: 'cgs_evt_replay',
    event: 'payment.paid',
    data: { payment_id: 'pay_1', order_id: 'ord_1', status: 'PAID', amount: 10000, currency: 'IDR', external_reference: reference }
  }
  const res = await webhook(env, payload, { eventId: 'cgs_evt_replay' })
  assert.equal(res.status, 200, 'uang sudah masuk → dilunasi, bukan ditolak')
  const row = env.DB._db.prepare('SELECT status, paid_event_id FROM cgs_payment_attempts WHERE attempt_id = ?').get(attempt_id)
  assert.equal(row.status, 'PAID')
  assert.equal(row.paid_event_id, 'cgs_evt_replay')
  // Pengiriman ulang event yang sama: 200 tanpa baris ganda.
  const again = await webhook(env, payload, { eventId: 'cgs_evt_replay' })
  assert.equal(again.status, 200)
  assert.equal(env.DB._db.prepare('SELECT COUNT(*) AS c FROM cgs_webhook_events').get().c, 1)
})

test('webhook: bentuk asing ditolak 422 & alasannya tercatat; rujukan saja tetap diproses', async () => {
  const env = { ...baseEnv(), CGS_DIAG_TOKEN: 'tok_diag' }
  const { reference } = await makeAttempt(env)
  // Tanpa `payment_id`/`id`/rujukan apa pun: bentuk yang tidak dikenal. Nama field dicatat, nilainya tidak.
  const res = await webhook(env, { id: 'cgs_evt_unknown', event: 'payment.paid', data: { razor_id: 'pay_1', status: 'PAID', amount: 10000, currency: 'IDR' } }, { eventId: 'cgs_evt_unknown' })
  assert.equal(res.status, 422)
  assert.equal((await res.json()).error, 'invalid_payment_data')
  assert.equal(env.DB._db.prepare('SELECT status FROM cgs_payment_attempts').get().status, 'PENDING')
  const diag = await (await call(env, '/api/cgs/diag?token=tok_diag')).json()
  assert.equal(diag.last_webhook.status, 422)
  assert.equal(diag.last_webhook.reason, 'invalid_payment_data')
  assert.match(diag.last_webhook.fields, /razor_id/)
  assert.ok(!JSON.stringify(diag.last_webhook).includes('pay_1'), 'nilai pembayaran tidak dicatat')

  // Hanya rujukan internal (tanpa payment_id) — tetap bisa dicocokkan dan dilunasi.
  const env2 = baseEnv()
  const a = await makeAttempt(env2)
  const only = await webhook(env2, { id: 'cgs_evt_ref_only', event: 'payment.paid', data: { status: 'PAID', amount: 10000, currency: 'IDR', external_reference: a.reference } }, { eventId: 'cgs_evt_ref_only' })
  assert.equal(only.status, 200, 'rujukan internal cukup untuk mencocokkan upaya')
  assert.equal(env2.DB._db.prepare('SELECT status FROM cgs_payment_attempts').get().status, 'PAID')
})

test('webhook: nama dari formulir masuk ke donasi hanya saat ingest diaktifkan', async () => {
  const env = { ...baseEnv(), CGS_DONATION_INGEST: 'on' }
  await withFetch(
    async () => jsonResponse(checkout({ payment_id: 'pay_n', order_id: 'ord_n', requested_amount: 15000, amount: 15000 })),
    async () => {
      await post(env, '/api/cgs/infaq/create', { amount: 15000, payment_method: 'qris', name: 'Siti', client_request_key: reqKey('p') })
    }
  )
  const attempt = env.DB._db.prepare('SELECT external_reference FROM cgs_payment_attempts').get()
  const payload = {
    id: 'cgs_evt_paid_n',
    event: 'payment.paid',
    data: { payment_id: 'pay_n', order_id: 'ord_n', status: 'PAID', currency: 'IDR', amount: 15000, external_reference: attempt.external_reference }
  }
  const res = await webhook(env, payload, { eventId: 'cgs_evt_paid_n' })
  assert.equal(res.status, 200)
  const row = env.DB._db.prepare("SELECT name, source FROM donations WHERE id = 'cgs:pay_n'").get()
  assert.deepEqual({ ...row }, { name: 'Siti', source: 'cgs' })
})

const QRIS = '00020101021226670016COM.GOOGLE.PLAY1235802ID5910QURANKU.ID6007JAKARTA6304ABCD'
const withQr = (over = {}) =>
  checkout({
    payment_instructions: { payment_method: 'qris', gateway: 'qris', qr_string: QRIS, checkout_url: null, total_price: 10000, estimated_fee: 0 },
    checkout_url: 'https://pay.cgs.my.id/checkout/abc123',
    ...over
  })

test('create: QR inline dipakai (pembayaran tetap di halaman QuranKu)', async () => {
  const env = baseEnv()
  const [res, seen] = await withFetch(
    async () => jsonResponse(withQr()),
    async () => (await post(env, '/api/cgs/infaq/create', { payment_method: 'qris', amount: 10000, client_request_key: reqKey('r') })).json()
  )
  assert.equal(res.qr, QRIS, 'qr_string diteruskan ke peramban')
  assert.equal(res.checkout_url, null, 'tanpa QR, halaman CGS hanya dipakai sebagai cadangan')
  assert.equal(seen.filter((x) => x.url.endsWith('/payments/create')).length, 1)
  const row = env.DB._db.prepare('SELECT qr_string, checkout_url, provider_checkout_ready FROM cgs_payment_attempts').get()
  assert.equal(row.qr_string, QRIS)
  assert.equal(row.provider_checkout_ready, 1)

  // Status publik juga membawa QR agar upaya bisa dilanjutkan setelah aplikasi ditutup.
  await withFetch(noNetwork, async () => {
    const s = await (await call(env, `/api/cgs/infaq/status?attempt_id=${res.attempt_id}`)).json()
    assert.equal(s.qr, QRIS)
    assert.equal(s.checkout_url, null)
  })

  // Permintaan ulang dengan kunci sama tidak membuat pembayaran baru dan tetap memberi QR.
  await withFetch(noNetwork, async () => {
    const again = await (await post(env, '/api/cgs/infaq/create', { payment_method: 'qris', amount: 10000, client_request_key: reqKey('r') })).json()
    assert.equal(again.attempt_id, res.attempt_id)
    assert.equal(again.qr, QRIS)
  })
})

test('create: QR saja (tanpa checkout_url CGS) tetap sah; tanpa instruksi apa pun ditolak', async () => {
  const env = baseEnv()
  const [onlyQr] = await withFetch(
    async () => jsonResponse(withQr({ checkout_url: '' })),
    async () => (await post(env, '/api/cgs/infaq/create', { payment_method: 'qris', amount: 10000, client_request_key: reqKey('s') })).json()
  )
  assert.equal(onlyQr.ok, true)
  assert.equal(onlyQr.qr, QRIS)

  // Tidak ada QR dan checkout_url bukan milik CGS (mis. halaman Trakteer) → instruksi tidak aman.
  const [bad, seen] = await withFetch(
    async () => jsonResponse({ ...withQr({ checkout_url: 'https://trakteer.id/lanteraku/tip' }), payment_instructions: { payment_method: 'qris' } }),
    async () => {
      const r = await post(env, '/api/cgs/infaq/create', { payment_method: 'qris', amount: 10000, client_request_key: reqKey('t') })
      return { status: r.status, body: await r.json() }
    }
  )
  assert.equal(bad.status, 502)
  assert.equal(bad.body.error, 'checkout_unavailable')
  assert.equal(seen.filter((x) => x.url.includes('trakteer')).length, 0, 'URL provider tidak pernah dipanggil')
})

test('QR: qr_string divalidasi (kontrol/terlalu panjang ditolak) dan digambar lokal', async () => {
  const { cleanQrString, paymentInstructions } = await import('../functions/lib/cgs.js')
  assert.equal(cleanQrString(QRIS), QRIS)
  assert.equal(cleanQrString('  ' + QRIS + '  '), QRIS)
  assert.equal(cleanQrString('kedua baris\n000201'), '')
  assert.equal(cleanQrString('x'.repeat(2100)), '')
  assert.equal(cleanQrString(12345), '')
  assert.deepEqual(paymentInstructions({ payment_instructions: { qr_string: QRIS, gateway: 'qris', total_price: 12000 } }), {
    qr: QRIS,
    gateway: 'qris',
    total: 12000
  })

  const { qrSvg } = await import('../src/components/qr-code.js')
  const svg = qrSvg(QRIS, { size: 200 })
  assert.match(svg, /^<svg [^>]*viewBox="0 0 \d+ \d+"/)
  assert.match(svg, /<path d="M/)
  assert.match(svg, /fill="#000000"/)
  assert.equal(qrSvg(''), '')
  assert.equal(qrSvg('x'.repeat(2100)), '')
  // Ukuran dibatasi agar tidak merusak tata letak di layar kecil.
  assert.match(qrSvg(QRIS, { size: 5000 }), /width="400"/)
})

test('kartu QRIS: memakai QR qr_string yang sama (level H) dan templat lengkap', async () => {
  const { qrisCardSvg } = await import('../src/components/qris-card.js')
  const { qrModel } = await import('../src/components/qr-code.js')
  const svg = qrisCardSvg({ qr: QRIS, amount: 12000, method: 'QRIS', logo: 'data:image/png;base64,AAA', icon: '' })
  assert.match(svg, /^<svg [^>]*viewBox="0 0 1080 1620"/)
  // Modul QR di kartu = modul dari qr_string yang sama (level H, ada logo QRIS di tengah).
  const model = qrModel(QRIS, 'H')
  let dark = 0
  for (let r = 0; r < model.count; r++) for (let c = 0; c < model.count; c++) if (model.isDark(r, c)) dark++
  const qrPath = /<path d="([^"]*)" fill="#0b3d2e"\/>/.exec(svg)?.[1] || ''
  assert.equal((qrPath.match(/z/g) || []).length, dark, 'jumlah modul gelap harus sama dengan qr_string')
  // Templat: header, badge, logo QRIS (data URI), nominal, CTA, footer.
  for (const part of ['QuranKu', 'AI-Quran Digital', 'BRIDGE CGS PAY', 'Rp12.000', 'SCAN UNTUK INFAQ / BAYAR', 'pay.cgs.my.id', 'POWERED BY CGS PAY BRIDGE']) {
    assert.ok(svg.includes(part), `kartu harus memuat ${part}`)
  }
  assert.match(svg, /<image href="data:image\/png;base64,AAA"/)
  // Tanpa QR yang sah tidak ada kartu (jangan pernah menggambar QR kosong).
  assert.equal(qrisCardSvg({ qr: '' }), '')
})

test('webhook: rute mudah diperiksa (405/204, alias) dan setiap panggilan tercatat', async () => {
  const env = baseEnv()
  // Peramban (GET) tidak lagi mendapat 404: rute ini ada, hanya metodenya salah.
  const probe = await call(env, '/api/cgs/webhook')
  assert.equal(probe.status, 405)
  const probeBody = await probe.json()
  assert.equal(probeBody.endpoint, 'cgs_webhook')
  assert.equal(probeBody.allow, 'POST')
  assert.match(probeBody.build, /^cgs-routes-/)

  // HEAD untuk pemeriksaan uptime/rute tanpa membaca body.
  const head = await call(env, '/api/cgs/webhook', { method: 'HEAD' })
  assert.equal(head.status, 204)
  assert.equal(head.headers.get('x-cgs-endpoint'), 'cgs_webhook')

  // Alias yang dipakai contoh dokumentasi CGS tetap menerima callback bertanda tangan.
  const payload = { id: 'cgs_evt_test_2', event: 'webhook.test', data: { challenge: 'z-9' } }
  const alias = await webhook(env, payload, { eventId: 'cgs_evt_test_2', path: '/api/webhooks/cgs' })
  assert.equal(alias.status, 200)
  assert.equal((await alias.json()).challenge, 'z-9')

  // `webhook.test` yang gagal tanda tangan tetap tercatat sebagai bukti request sampai.
  await webhook(env, payload, { eventId: 'cgs_evt_test_2', secret: 'salah' })
  const hit = JSON.parse(env.DB._db.prepare("SELECT v FROM meta WHERE k = 'cgs:last_webhook'").get().v)
  assert.equal(hit.status, 401)
  assert.equal(hit.path, '/api/cgs/webhook', 'path permintaan terakhir tercatat')
  assert.equal(hit.signed, true)

  // Diagnosa menyebut build + bukti callback terakhir (tanpa isi body).
  const diag = await (await call({ ...env, TRAKTEER_WEBHOOK_TOKEN: 'tok' }, '/api/cgs/diag?token=tok')).json()
  assert.match(diag.build, /^cgs-routes-/)
  assert.equal(diag.last_webhook.status, 401)
  assert.equal(diag.last_webhook.signed, true)
  // Tanda tangan salah ditolak sebelum body di-parse, jadi jenis event memang belum diketahui.
  assert.equal(diag.last_webhook.event, '')
  assert.ok(!JSON.stringify(diag.last_webhook).includes('z-9'), 'challenge tidak disimpan')
})

test('QR: isi kode sama persis dengan qr_string CGS (didekode ulang)', async () => {
  const { qrModel } = await import('../src/components/qr-code.js')
  const jsQR = (await import('jsqr')).default
  /** Rasterisasi matriks QR menjadi RGBA, lalu dekode ulang seperti aplikasi bank. */
  const decode = (text, level) => {
    const model = qrModel(text, level)
    assert.ok(model, 'QR harus bisa dibuat')
    const margin = 4
    const scale = 6
    const total = model.count + margin * 2
    const px = total * scale
    const data = new Uint8ClampedArray(px * px * 4).fill(255)
    for (let row = 0; row < model.count; row++) {
      for (let col = 0; col < model.count; col++) {
        if (!model.isDark(row, col)) continue
        for (let y = 0; y < scale; y++) {
          for (let x = 0; x < scale; x++) {
            const px0 = ((row + margin) * scale + y) * px + (col + margin) * scale + x
            data[px0 * 4] = 0
            data[px0 * 4 + 1] = 0
            data[px0 * 4 + 2] = 0
          }
        }
      }
    }
    return jsQR(data, px, px)?.data || ''
  }

  // Payload contoh dari CGS, termasuk QRIS yang panjang (EMVCo asli bisa >300 karakter).
  const samples = [
    '00020101021226670016COM.GOOGLE.PLAY1235802ID5910QURANKU.ID6007JAKARTA6304ABCD',
    '00020101021126610014COM.GOOGLE.PLAY4240303UMI51440014ID.CO.QRIS.WWW0215ID10200123456780303UMI5204481453033605802ID5910QURANKU.ID6007JAKARTA61051234062070703A0163041A2B'
  ]
  for (const text of samples) {
    for (const level of ['M', 'H']) assert.equal(decode(text, level), text, `level ${level} harus terbaca persis`)
  }
  // Level H dipakai di layar (ada logo QRIS di tengah) agar tetap terbaca.
  assert.ok(qrModel(samples[1], 'H').count > qrModel(samples[1], 'M').count, 'level H lebih rapat modulnya')
})
