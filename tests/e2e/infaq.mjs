// Uji halaman infaq (alur CGS Pay) di peramban terhadap Worker lokal (`npx wrangler dev --local`).
//
// Penyedia pembayaran tidak terjangkau dari lingkungan uji, jadi dua hal ditiru di sisi peramban:
//   1. `/api/cgs/*` (create & status) dijawab langsung oleh skrip uji — Worker asli tetap diuji
//      oleh tests/cgs.test.mjs.
//   2. Halaman checkout `https://pay.cgs.my.id/checkout/<id>` diganti halaman tiruan berisi tautan
//      kembali ke return_url, agar perilaku "halaman penuh + kembali ke aplikasi" ikut teruji.
// Papan Kebaikan tetap diisi lewat webhook Trakteer (jalur lama masih aktif selama masa transisi).
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
const puppeteer = (await import(process.env.PUPPETEER_PATH || 'puppeteer-core')).default
const BASE = process.env.BASE_URL || 'http://localhost:8787'
const TOKEN = process.env.WEBHOOK_TOKEN || 'token-uji-lokal'
const SHOTS = process.env.SHOTS_DIR || 'store/screenshots'
mkdirSync(SHOTS, { recursive: true })

const ATTEMPT = 'ab'.repeat(16)
const CHECKOUT = `https://pay.cgs.my.id/checkout/${ATTEMPT}`
// Payload QRIS tiruan: bentuknya sama dengan `payment_instructions.qr_string` dari CGS.
const QRIS = '00020101021226670016COM.GOOGLE.PLAY1235802ID5910QURANKU.ID6007JAKARTA6304ABCD'
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH, headless: 'shell', args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'] })
const page = await browser.newPage()
await page.setViewport({ width: 412, height: 915, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
const errors = []
page.on('pageerror', (e) => errors.push(String(e)))
const created = []
let paid = false
await page.setRequestInterception(true)
page.on('request', (req) => {
  const u = new URL(req.url())
  if (u.origin !== new URL(BASE).origin && u.origin !== 'https://pay.cgs.my.id') return req.abort()
  if (u.pathname === '/api/cgs/methods') {
    return req.respond({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, available: true, methods: [{ id: 'qris', label: 'QRIS', description: 'Semua bank & e-wallet', group: 'QRIS', min: 1000, max: 10000000 }] })
    })
  }
  if (u.pathname === '/api/cgs/infaq/create') {
    created.push(JSON.parse(req.postData() || '{}'))
    return req.respond({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, attempt_id: ATTEMPT, status: 'PENDING', requested_amount: 25000, amount: 25000, provider_checkout_ready: true, qr: QRIS, checkout_url: null, expires_at: null })
    })
  }
  if (u.pathname === '/api/cgs/infaq/status') {
    return req.respond({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, attempt_id: ATTEMPT, status: paid ? 'PAID' : 'PENDING', requested_amount: 25000, amount: 25000, currency: 'IDR', provider_checkout_ready: true, qr: paid ? null : QRIS, checkout_url: null, expires_at: null, paid_at: paid ? Date.now() : null })
    })
  }
  if (u.origin === 'https://pay.cgs.my.id') {
    return req.respond({
      status: 200,
      contentType: 'text/html',
      body: `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><body style="font-family:sans-serif;padding:24px">
        <h1>Checkout tiruan</h1><p>QRIS Rp25.000</p><a id="back" href="${BASE}/infaq?cgs_attempt=${ATTEMPT}">Kembali ke QuranKu</a>`
    })
  }
  req.continue()
})
const webhook = (tx) => fetch(BASE + '/api/trakteer-webhook', { method: 'POST', headers: { 'X-Webhook-Token': TOKEN, 'content-type': 'application/json' }, body: JSON.stringify(tx) })
const pagesBefore = (await browser.pages()).length
const uniq = Date.now().toString(36)
const T = { timeout: 30000 }
let failed = 0
const step = async (name, fn) => {
  try {
    await fn()
    console.log('✓', name)
  } catch (e) {
    failed++
    console.log('✗', name, '—', String(e.message).slice(0, 300))
    await page.screenshot({ path: `/tmp/infaq-gagal-${failed}.png` }).catch(() => {})
  }
}
// Navigasi bawah mengambang menutupi tepi bawah layar: gulir elemen ke tengah dulu sebelum disentuh.
const tap = async (sel) => {
  await page.waitForSelector(sel, T)
  await page.$eval(sel, (e) => e.scrollIntoView({ block: 'center' }))
  await page.click(sel)
}
/** Isi formulir nominal lalu tekan tombol infaq; bila akad muncul, setujui dulu. */
const submitInfaq = async ({ amount = 25000, message = '' } = {}) => {
  await page.$eval('[data-amount-input]', (e) => (e.value = ''))
  await tap(`[data-amount="${amount}"]`)
  if (message) await page.type('[data-message-input]', message)
  await tap('[data-infaq-pay]')
  const akad = await page.waitForSelector('.sheet-wrap.open [data-akad-ok]', { timeout: 3000 }).catch(() => null)
  if (akad) await page.$eval('[data-akad-ok]', (b) => b.click())
}

await step('Formulir infaq: nominal & pesan diisi di aplikasi, tanpa halaman sematan pihak ketiga', async () => {
  await page.goto(`${BASE}/infaq`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-infaq-form]', T)
  assert.equal(await page.$('iframe'), null, 'tidak ada iframe penyedia')
  assert.equal(await page.$('[data-infaq-open]'), null, 'tombol popup lama sudah tidak ada')
  const presets = await page.$$eval('[data-amount]', (bs) => bs.map((b) => b.textContent.trim()))
  assert.deepEqual(presets, ['Rp10.000', 'Rp25.000', 'Rp50.000', 'Rp100.000'])
  assert.ok(!/trakteer/i.test(await page.$eval('#view', (e) => e.textContent)), 'nama kanal lama tidak tampil')
  // Nominal kosong / terlalu kecil ditolak sebelum memanggil server.
  await tap('[data-infaq-pay]')
  await page.waitForFunction(() => document.body.textContent.includes('Nominal infaq belum diisi'), T)
  assert.equal(created.length, 0)
  await page.$eval('[data-amount-input]', (e) => {
    e.value = '500'
    e.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await tap('[data-infaq-pay]')
  await page.waitForFunction(() => document.body.textContent.includes('Nominal minimal'), T)
  assert.equal(created.length, 0)
  await page.$eval('[data-amount-input]', (e) => (e.value = ''))
  await tap('[data-amount="50000"]')
  assert.equal(await page.$eval('[data-amount="50000"]', (b) => b.getAttribute('aria-pressed')), 'true')
  // Akad dijelaskan sebelum pembayaran pertama: sukarela, bukan jual beli, bukan zakat.
  assert.equal(await page.$('[data-akad]'), null, 'akad tidak memenuhi halaman')
  await tap('[data-infaq-pay]')
  await page.waitForSelector('.sheet-wrap.open [data-akad]', T)
  const akad = await page.$eval('[data-akad]', (e) => e.textContent)
  await page.screenshot({ path: `${SHOTS}/13-infaq-akad.png` })
  await page.click('.sheet-head [data-close]')
  await page.waitForFunction(() => !document.querySelector('.sheet-wrap'), T)
  for (const w of [
    /hibah, bukan jual beli/i,
    /Aep \(WNR Code\), pengembang dan pengelola/,
    /dapat diverifikasi lewat kontak pengelola di halaman Tentang/,
    /Kanal pembayaran:\s*CGS Pay/,
    /Penerimaan \(qabul\)/,
    /Bukan zakat, fidyah, kafarah, atau nazar/i,
    /Nafkah keluarga lebih utama/i,
    /Bismillah, saya setuju & lanjut/,
    /Pernyataan akad/i
  ])
    assert.match(akad, w)
})

await step('Bayar: nominal & pesan dikirim ke server, QR tampil di halaman QuranKu (tanpa pindah ke CGS)', async () => {
  await submitInfaq({ amount: 25000, message: 'Semoga berkah ' + uniq })
  await page.waitForSelector('.sheet-wrap.open .qr-sheet-card svg', T)
  assert.equal(new URL(page.url()).hostname, new URL(BASE).hostname, 'pembayaran tetap di halaman QuranKu')
  assert.equal(created.length, 1)
  assert.equal(created[0].amount, 25000)
  assert.equal(created[0].payment_method, 'qris', 'metode berasal dari daftar CGS')
  assert.match(created[0].message, /Semoga berkah/)
  assert.match(created[0].client_request_key, /^[A-Za-z0-9_-]{16,128}$/)
  assert.equal(created[0].rounding, undefined, 'tanpa persetujuan, nominal tidak dibulatkan')
  assert.equal((await browser.pages()).length, pagesBefore, 'tetap satu tab')
  // Instruksi QRIS tampil sebagai popup dari bawah, bukan kartu di halaman.
  const qrPanel = await page.$eval('.sheet-wrap .qr-sheet', (e) => e.textContent.replace(/\s+/g, ' '))
  assert.match(qrPanel, /Pindai dengan aplikasi bank/)
  assert.equal(await page.$('[data-cgs-status] .infaq-status'), null, 'tidak ada kartu QRIS di halaman')
  await page.screenshot({ path: `${SHOTS}/15-infaq-qr.png` })
})

await step('Status: setelah penyedia mengonfirmasi, infaq tercatat tanpa meninggalkan halaman', async () => {
  // `PAID` hanya datang dari server (webhook bertanda tangan), bukan dari halaman penyedia.
  paid = true
  await tap('.sheet-wrap [data-cgs-check]')
  await page.waitForFunction(() => document.querySelector('.sheet-wrap .pay-status')?.textContent.includes('tercatat'), T)
  const card = await page.$eval('.sheet-wrap .pay-status', (e) => e.textContent.replace(/\s+/g, ' '))
  assert.match(card, /Rp25\.000/)
  await page.screenshot({ path: `${SHOTS}/15-infaq-terbayar.png` })
})

await step('Papan Kebaikan: hanya doa anonim, tanpa nama & nominal', async () => {
  const name = 'Penguji ' + uniq
  const r = await webhook({ transaction_id: 'e2e-m-' + uniq, supporter_name: name, supporter_message: 'Semoga berkah <script>x</script> ' + uniq, price: 25000, quantity: 25, unit: 'Kopi' })
  assert.equal(r.status, 200)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.doa-item .doa-msg', T)
  await page.waitForFunction((n) => [...document.querySelectorAll('.doa-item .doa-msg')].some((e) => e.textContent.includes(n)), T, uniq)
  const doa = await page.evaluate((n) => {
    const li = [...document.querySelectorAll('.doa-item')].find((e) => e.querySelector('.doa-msg').textContent.includes(n))
    return { msg: li.querySelector('.doa-msg').textContent, meta: li.querySelector('.doa-meta').textContent, html: li.innerHTML }
  }, uniq)
  assert.ok(doa.msg.startsWith('Semoga berkah') && doa.msg.includes(uniq), doa.msg)
  assert.match(doa.meta, /Hamba Allah/)
  assert.ok(!/<script/i.test(doa.html))
  const view = await page.$eval('#view', (e) => e.textContent)
  assert.ok(!view.includes('Penguji ' + uniq), 'nama donatur tidak tampil')
  assert.equal(await page.$('.podium'), null, 'podium dihapus')
  await page.$eval('.infaq-stats', (e) => e.scrollIntoView({ block: 'start' })).catch(() => {})
  await page.screenshot({ path: `${SHOTS}/14-infaq-papan.png` })
})

await step('Persetujuan akad: cukup sekali, bisa dibatalkan', async () => {
  // Bersihkan persetujuan lalu muat ulang halaman.
  await page.evaluate(() => localStorage.removeItem('quranku:akad-infaq'))
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-infaq-form]', T)

  // 1) Belum setuju → akad tampil, belum ada permintaan pembayaran.
  await tap('[data-infaq-pay]')
  await page.waitForSelector('.sheet-wrap.open [data-akad-ok]', T)
  assert.equal(created.length, 1, 'belum ada pembayaran baru sebelum akad disetujui')
  await page.click('.sheet-head [data-close]')
  await page.waitForFunction(() => !document.querySelector('.sheet-wrap'), T)
  assert.equal(await page.$eval('[data-akad-status]', (e) => e.hidden), true, 'belum ada status persetujuan')

  // 2) Setuju → tersimpan, status tampil, pembayaran langsung dibuat (QR di halaman ini).
  await submitInfaq({ amount: 10000 })
  await page.waitForSelector('.sheet-wrap.open .qr-sheet-card svg', T)
  assert.equal(new URL(page.url()).hostname, new URL(BASE).hostname)
  assert.equal(created.length, 2)
  const consent = await page.evaluate(() => JSON.parse(localStorage.getItem('quranku:akad-infaq') || 'null'))
  assert.ok(consent && consent.versi && Date.parse(consent.tanggal) > 0, 'persetujuan tersimpan')
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-infaq-form]', T)
  await page.waitForFunction(() => !document.querySelector('[data-akad-status]').hidden, T)
  assert.match(await page.$eval('[data-akad-status]', (e) => e.textContent), /sudah menyetujui akad/i)

  // 3) Klik lagi → tidak ada akad.
  await submitInfaq({ amount: 50000 })
  await page.waitForSelector('.sheet-wrap.open .qr-sheet-card svg', T)
  assert.equal(created.length, 3)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-infaq-form]', T)
  assert.equal(await page.$('.sheet-wrap [data-akad]'), null, 'akad tidak muncul lagi')

  // 4) Batalkan persetujuan → akad tampil lagi.
  await tap('[data-akad-reset]')
  await page.waitForFunction(() => document.querySelector('[data-akad-status]').hidden, T)
  assert.equal(await page.evaluate(() => localStorage.getItem('quranku:akad-infaq')), null, 'persetujuan terhapus')
  await tap('[data-infaq-pay]')
  await page.waitForSelector('.sheet-wrap.open [data-akad-ok]', T)
  await page.click('.sheet-head [data-close]')
  await page.waitForFunction(() => !document.querySelector('.sheet-wrap'), T)
})

await step('Halaman Lainnya: identitas, slogan, kartu bertema & menu tampil', async () => {
  await page.evaluate(() => { history.pushState(null, '', '/lainnya'); dispatchEvent(new PopStateEvent('popstate')) })
  await page.waitForSelector('.more-page .more-infaq', T)
  assert.ok((await page.$$('.more-page .menu-item')).length >= 12)
  assert.equal(await page.$eval('.more-hero h2', (e) => e.textContent), 'QuranKu')
  assert.equal(await page.$eval('.more-arabic', (e) => e.textContent), 'كَلَامُ اللَّهِ')
  const arabicRightGap = await page.$eval('.more-arabic', (e) => Math.abs(e.getBoundingClientRect().right - e.parentElement.getBoundingClientRect().right))
  assert.ok(arabicRightGap < 2, `teks Arab rata ke pinggir kanan: ${arabicRightGap}px`)
  assert.ok((await page.$eval('[data-more-slogan]', (e) => e.textContent.trim())).length > 10)
  assert.equal(await page.$eval('.more-promise', (e) => e.textContent.replace(/\s+/g, ' ').trim()), 'Gratis • Tanpa Iklan • Tanpa Analitik')
  assert.equal(await page.$('.more-page .version-card'), null, 'cek versi dipindah ke Pengaturan')
  const colors = await page.evaluate(() => {
    const root = document.documentElement
    const card = document.querySelector('.more-infaq')
    const previous = root.dataset.theme
    const before = getComputedStyle(card).backgroundImage
    root.dataset.theme = 'ramadan'
    const after = getComputedStyle(card).backgroundImage
    const color = getComputedStyle(card).color
    const probe = document.createElement('span')
    probe.style.color = 'var(--primary-ink)'
    document.body.appendChild(probe)
    const ink = getComputedStyle(probe).color
    probe.remove()
    root.dataset.theme = previous
    return { before, after, color, ink }
  })
  assert.notEqual(colors.before, colors.after, 'kartu infaq berubah mengikuti tema')
  assert.equal(colors.color, colors.ink, 'teks kartu mengikuti warna kontras tema')
  await page.screenshot({ path: `${SHOTS}/16-lainnya.png` })
  await tap('.more-infaq')
  await page.waitForSelector('[data-infaq-form]', T)
})

await step('Tidak ada error JavaScript', async () => assert.deepEqual(errors, []))
await browser.close()
process.exit(failed ? 1 : 0)
