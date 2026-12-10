// Infaq pengembang: formulir nominal + pesan di halaman ini, lalu pembayaran QRIS lewat CGS Pay.
//
// Alur: server aplikasi membuat pembayaran di CGS (/api/cgs/infaq/create) → browser/app membuka
// `checkout_url` sebagai HALAMAN PENUH (bukan iframe; CGS menolak dibingkai) → status PAID hanya
// ditetapkan callback bertanda tangan CGS ke /api/cgs/webhook → halaman ini menanyakan status ke
// server sendiri (/api/cgs/infaq/status). Tidak ada kunci pembayaran di sisi peramban, dan
// aplikasi tidak pernah menyimpulkan "sudah bayar" dari halaman penyedia yang ditutup pengguna.
import { pageHeader, skeleton } from '../components/page-layout.js'
import { icon } from '../components/icons.js'
import { getDonors } from '../api/donors-api.js'
import { cgsAttemptFromUrl, clearCgsAttemptFromUrl, createCgsInfaq, getCgsInfaqStatus, getCgsMethods } from '../api/cgs-infaq-api.js'
import { confirmDialog, openSheet } from '../components/modal.js'
import { $, esc, openExternal, sleep, toast } from '../utils/helpers.js'
import { formatDateTime } from '../utils/format.js'
import { Capacitor } from '@capacitor/core'

export const MIN_AMOUNT = 1000
export const MAX_AMOUNT = 10000000
export const INFAQ_PRESETS = [10000, 25000, 50000, 100000]
/** Upaya yang masih mungkin dibayar; di luar ini bentuk lama diabaikan. */
const PENDING_TTL = 30 * 60 * 1000
const PENDING_KEY = 'quranku:cgs-pending'

export const rupiah = (n) => `Rp${Number(n || 0).toLocaleString('id-ID')}`

/** Pesan masalah nominal ('' bila sah). Murni supaya bisa diuji tanpa DOM. */
export function amountProblem(value, method = null) {
  const n = Math.round(Number(value))
  if (String(value).trim() === '' || !Number.isFinite(n)) return 'Nominal infaq belum diisi.'
  const min = Number(method?.min) > 0 ? Number(method.min) : MIN_AMOUNT
  const max = Number(method?.max) > 0 ? Number(method.max) : MAX_AMOUNT
  if (n < min) return `Nominal minimal ${rupiah(min)}.`
  if (n > max) return `Nominal maksimal ${rupiah(max)}.`
  return ''
}

/** Label metode untuk tombol/teks; jatuh ke "QRIS" hanya bila daftar belum termuat. */
export const methodLabel = (m) => (m && (m.label || m.id) ? String(m.label || m.id) : 'QRIS')

const newRequestKey = () =>
  typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID().replace(/-/g, '')
    : Array.from({ length: 32 }, () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join('')

// Isi akad: ditampilkan sebelum formulir pembayaran dibuka.
// Disusun mengikuti kaidah hibah/tabarru': penerima jelas, qabul dinyatakan, dana menjadi milik
// penerima, tanpa imbalan (menutup riba), bukan zakat/fidyah/kafarah/nazar, dan nafkah wajib lebih utama.
const akadHtml = ({ lanjut = true } = {}) => `<div class="akad" data-akad>
      <p>QuranKu tidak mewajibkan apa pun. Aplikasi tetap gratis, lengkap, dan tanpa iklan, baik Anda berinfaq maupun tidak.</p>
      <p class="akad-jenis"><b>Ini hibah, bukan jual beli.</b> Anda memberikan uang secara sukarela kepada penerima di bawah ini, dan Anda niatkan sebagai infaq atau sedekah. Bukan pinjaman, bukan titipan, bukan investasi, dan bukan wakaf.</p>
      <p class="akad-pihak"><b>Penerima:</b> Aep (WNR Code), pengembang dan pengelola resmi aplikasi QuranKu. <b>Kanal pembayaran:</b> CGS Pay, layanan pembayaran pihak ketiga, dengan QRIS; CGS Pay dan mitra pembayarannya hanya memproses pembayaran dan tidak menjadi penerima dana. <b>Penerimaan (qabul):</b> dinyatakan dengan tersedianya kanal pembayaran ini. <b>Identitas penerima</b> dapat diverifikasi lewat kontak pengelola di halaman Tentang dan data pengembang pada listing aplikasi ini.</p>
      <ul class="akad-list">
        <li>${icon('check')}<span><b>Menjadi milik penerima setelah diterima.</b> Dana digunakan untuk keperluan yang halal: biaya server dan domain, pengembangan, pemeliharaan, operasional aplikasi, serta penghidupan pengelola.</span></li>
        <li>${icon('check')}<span><b>Tanpa imbalan apa pun.</b> Tidak ada barang, ayat, fitur, konten, layanan, hak istimewa, maupun pengaruh atas isi dan keputusan aplikasi yang diberikan sebagai balasan. Al-Qur'an dan seluruh isi aplikasi tidak diperjualbelikan.</span></li>
        <li>${icon('check')}<span><b>Bukan zakat, fidyah, kafarah, atau nazar.</b> Mohon tidak meniatkannya sebagai salah satunya; salurkan zakat Anda kepada amil yang berwenang.</span></li>
        <li>${icon('check')}<span><b>Nafkah keluarga lebih utama.</b> Infaq ini sunnah; nafkah keluarga hukumnya wajib. Mohon jangan berinfaq dengan berutang atau dengan mengurangi nafkah yang wajib.</span></li>
        <li>${icon('check')}<span><b>Tanpa paksaan dan tanpa batas nominal.</b> Berilah dari harta yang halal dan sesuai kemampuan. Jika ragu atau keberatan, tidak perlu berinfaq — tidak ada konsekuensi apa pun pada aplikasi.</span></li>
        <li>${icon('check')}<span><b>Transparan soal potongan.</b> CGS Pay dan mitra pembayarannya dapat mengenakan biaya layanan; jumlah yang sampai ke penerima adalah setelah potongan itu. Bila nominal perlu dibulatkan ke atas mengikuti satuan QRIS penyedia, nominal akhir ditampilkan dan Anda setujui lebih dulu sebelum membayar.</span></li>
        <li>${icon('check')}<span><b>Papan Kebaikan hanya menampilkan doa & ucapan.</b> Bukan imbalan dan bukan perlombaan. Nama dan nominal tidak ditampilkan demi menjaga keikhlasan; hanya pesan/doa yang Anda tulis yang dibagikan.</span></li>
      </ul>
      <p class="akad-ijab"><b>Pernyataan akad.</b> Dengan menekan “Bismillah, saya setuju &amp; lanjut” lalu menyelesaikan pembayaran, saya menyatakan memberikan dana tersebut secara sukarela, sadar, tanpa paksaan, dari harta yang halal, sebagai hibah kepada Aep (WNR Code) selaku pengembang dan pengelola QuranKu, untuk keperluan yang disebut di atas, tanpa mengharapkan imbalan apa pun; dan penerima menerimanya.</p>
      <p class="akad-batal">Bila terjadi pembayaran ganda, salah nominal, atau kesalahan teknis, ajukan pengembalian dalam 7 hari melalui kontak di halaman <b>Tentang</b>.</p>
      <p class="akad-doa">Semoga Allah menerimanya dan menjadikannya amal jariyah.<br /><b>Jazakumullahu khairan katsiran.</b></p>
    </div>
    <div class="akad-actions"><button type="button" class="btn btn-primary btn-block" data-akad-ok>${icon('check')}Bismillah, saya setuju${lanjut ? ' & lanjut' : ''}</button><button type="button" class="btn btn-block" data-close>${lanjut ? 'Nanti saja' : 'Tutup'}</button></div>`

// ---------------------------------------------------------------------------
// Persetujuan akad. Akad hanya perlu sekali (ijab-qabul penanda ridha, bukan
// syarat sah sedekah), tetapi terikat pada ISI yang disetujui: bila teks akad
// berubah, persetujuan lama batal dan akad tampil lagi. Selalu bisa dibatalkan.
// ---------------------------------------------------------------------------
const AKAD_KEY = 'quranku:akad-infaq'

/** Versi = hash isi teks akad. Berubah otomatis setiap teks akad diubah. */
export function akadVersion() {
  // Teks tanpa blok tombol: label tombol bergantung konteks, isi akad tidak.
  const text = akadHtml().split('<div class="akad-actions">')[0]
  // djb2 sederhana: cukup untuk mendeteksi perubahan teks, bukan untuk keamanan.
  let h = 5381
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) >>> 0
  return h.toString(36)
}

/** @returns {{versi:string, tanggal:string}|null} persetujuan yang masih berlaku */
export function akadConsent() {
  try {
    const v = JSON.parse(localStorage.getItem(AKAD_KEY) || 'null')
    if (!v || v.versi !== akadVersion() || !v.tanggal) return null
    return v
  } catch {
    return null
  }
}

export function setAkadConsent(ok = true) {
  try {
    if (ok) localStorage.setItem(AKAD_KEY, JSON.stringify({ versi: akadVersion(), tanggal: new Date().toISOString() }))
    else localStorage.removeItem(AKAD_KEY)
  } catch {}
  return akadConsent()
}

// Upaya bayar yang belum selesai disimpan lokal supaya statusnya bisa dilanjutkan setelah
// pengguna kembali dari halaman CGS (terutama di aplikasi, saat tautan kembali tidak terbuka).
const readPending = () => {
  try {
    const v = JSON.parse(localStorage.getItem(PENDING_KEY) || 'null')
    return v && /^[a-f0-9]{32}$/.test(String(v.id)) ? v : null
  } catch {
    return null
  }
}
const writePending = (v) => {
  try {
    if (v) localStorage.setItem(PENDING_KEY, JSON.stringify(v))
    else localStorage.removeItem(PENDING_KEY)
  } catch {}
}

export default function infaq(root) {
  root.innerHTML = `<div class="page infaq-page">${pageHeader('Infaq Pengembang')}
    <section class="card infaq-hero ornament">${icon('heart', 'infaq-ic')}
      <h2>Dukung Pengembangan QuranKu</h2>
      <p class="np-sub">QuranKu tetap gratis, lengkap, dan tanpa iklan, baik Anda berinfaq maupun tidak. Tidak ada pelacak iklan atau analitik. Tentukan nominal dan pesan Anda di bawah; pembayaran diproses CGS Pay di halaman aman penyedia.</p>
      <form class="infaq-form" data-infaq-form novalidate>
        <div class="infaq-amounts" role="group" aria-label="Pilih nominal infaq">
          ${INFAQ_PRESETS.map((n) => `<button type="button" class="infaq-amount" data-amount="${n}" aria-pressed="false">${rupiah(n)}</button>`).join('')}
        </div>
        <label class="infaq-field">Nominal lain (Rp)
          <input type="number" inputmode="numeric" step="1000" min="${MIN_AMOUNT}" max="${MAX_AMOUNT}" placeholder="10000" data-amount-input autocomplete="off" />
        </label>
        <label class="infaq-field">Nama Anda (boleh dikosongkan)
          <input type="text" maxlength="60" data-name-input autocomplete="name" placeholder="Nama untuk catatan pengelola" />
          <small>Hanya untuk catatan pengelola. Papan Kebaikan tetap menampilkan doa tanpa nama.</small>
        </label>
        <label class="infaq-field">Doa atau ucapan (boleh dikosongkan)
          <textarea rows="2" maxlength="280" data-message-input placeholder="Semoga menjadi amal jariyah…"></textarea>
          <small>Tampil di Papan Kebaikan tanpa nama &amp; nominal. Mohon tidak menulis data pribadi.</small>
        </label>
        <div class="infaq-method" data-methods hidden>
          <p class="infaq-method-label">Metode pembayaran</p>
          <div class="infaq-method-list" data-method-list role="radiogroup" aria-label="Metode pembayaran"></div>
          <p class="infaq-method-note" data-method-note hidden></p>
        </div>
        <button type="submit" class="btn btn-primary btn-block infaq-pay" data-infaq-pay>${icon('heart')}Infaq</button>
      </form>
      <button type="button" class="akad-link" data-akad-open>${icon('info')}Baca akad & tujuan infaq</button>
      <p class="akad-status" data-akad-status hidden></p>
    </section>
    <div data-cgs-status></div>
    <div class="infaq-stats" data-stats hidden></div>
    <section class="card"><p class="eyebrow">${icon('heart')} Mutiara Doa & Ucapan</p>
      <p class="doa-ayat">“Perumpamaan orang yang menginfakkan hartanya di jalan Allah seperti sebutir biji yang menumbuhkan tujuh tangkai, pada setiap tangkai seratus biji.” <small>QS. Al-Baqarah: 261</small></p>
      <div data-doa>${skeleton(4)}</div></section>
    <p class="hint pad">Nama & nominal tidak ditampilkan demi menjaga keikhlasan. Hanya doa/ucapan yang Anda tulis di formulir infaq yang dibagikan di sini (boleh dikosongkan). Papan diperbarui otomatis setelah pembayaran dikonfirmasi penyedia.</p>
  </div>`
  const page = root.firstElementChild
  const doaEl = $('[data-doa]', root)
  const statsEl = $('[data-stats]', root)
  const akadStatus = $('[data-akad-status]', root)
  const statusEl = $('[data-cgs-status]', root)
  const form = $('[data-infaq-form]', root)
  const amountInput = $('[data-amount-input]', root)
  const messageInput = $('[data-message-input]', root)
  const nameInput = $('[data-name-input]', root)
  const payBtn = $('[data-infaq-pay]', root)
  const methodsBox = $('[data-methods]', root)
  const methodListEl = $('[data-method-list]', root)
  const methodNoteEl = $('[data-method-note]', root)
  let alive = true
  let busy = false
  let sheet = null
  /** @type {Array<{id:string,label:string,description:string,group:string,min:number|null,max:number|null}>} */
  let methods = []
  let methodId = ''
  /** @type {{id:string, amount:number|null}|null} upaya bayar yang sedang dipantau */
  let pending = null
  let pollToken = 0
  // Waktu doa terbaru yang sudah pernah tampil. Dipakai sekali untuk menyorot doa baru;
  // bukan penanda "sudah bayar", hanya hiasan tampilan.
  let seenLatest = 0
  let intent = null

  // ---------- Metode pembayaran ----------
  const currentMethod = () => methods.find((m) => m.id === methodId) || null
  const selectedLabel = () => methodLabel(currentMethod())

  function renderMethods() {
    const one = methods.length === 1
    methodsBox.hidden = methods.length === 0
    methodListEl.innerHTML = methods
      .map(
        (m) => `<label class="infaq-method-item${one ? ' is-single' : ''}">
          <input type="radio" name="infaq-method" value="${esc(m.id)}" data-method${m.id === methodId ? ' checked' : ''} />
          <span class="infaq-method-text"><b>${esc(methodLabel(m))}</b>${m.description ? `<small>${esc(m.description)}</small>` : ''}</span>
        </label>`
      )
      .join('')
    // Satu metode aktif: tampilkan sebagai keterangan, bukan pilihan palsu.
    if (one) methodListEl.querySelector('input')?.setAttribute('hidden', '')
    payBtn.innerHTML = `${icon('heart')}Infaq via ${esc(selectedLabel())}`
    methodNoteEl.hidden = true
  }

  /** Muat daftar metode dari server (sumber: GET /api/v1/payment-methods di CGS). */
  async function loadMethods() {
    let res
    try {
      res = await getCgsMethods()
    } catch {
      res = null
    }
    if (!alive) return
    methods = Array.isArray(res?.methods) ? res.methods.filter((m) => m && m.id) : []
    if (!methods.length) {
      methodsBox.hidden = true
      methodId = ''
      methodNoteEl.hidden = false
      methodNoteEl.textContent = 'Metode pembayaran sedang tidak tersedia. Coba muat ulang halaman ini beberapa saat lagi.'
      // Tombol tetap aktif: akad boleh dibaca kapan saja, dan pesan jelas muncul saat menekan Infaq.
      if (!busy) payBtn.disabled = false
      payBtn.innerHTML = `${icon('heart')}Infaq`
      return
    }
    // Pertahankan pilihan pengguna; kalau tidak ada, pakai QRIS bila tersedia, selain itu yang pertama.
    if (!methods.some((m) => m.id === methodId)) methodId = (methods.find((m) => m.id === 'qris') || methods[0]).id
    if (!busy) payBtn.disabled = false
    renderMethods()
  }

  // ---------- Nominal ----------
  const markPreset = (value) => {
    for (const b of page.querySelectorAll('[data-amount]')) b.setAttribute('aria-pressed', String(Number(b.dataset.amount) === Number(value)))
  }
  const currentAmount = () => {
    const typed = String(amountInput.value).trim()
    const picked = page.querySelector('[data-amount][aria-pressed="true"]')
    return Math.round(Number(typed !== '' ? typed : picked ? picked.dataset.amount : 0))
  }
  amountInput.addEventListener('input', () => markPreset(amountInput.value))

  // ---------- Akad & persetujuan ----------
  function renderAkadStatus() {
    const consent = akadConsent()
    akadStatus.hidden = !consent
    if (!consent) return
    const tgl = new Date(consent.tanggal)
    const label = Number.isFinite(tgl.getTime()) ? tgl.toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' }) : ''
    akadStatus.innerHTML = `Anda sudah menyetujui akad ini${label ? ` pada ${esc(label)}` : ''}. <button type="button" class="akad-reset" data-akad-reset>Batalkan persetujuan</button>`
  }

  function mulaiInfaq() {
    const amount = currentAmount()
    const bad = amountProblem(amount, currentMethod())
    if (bad) {
      toast(bad)
      amountInput.focus()
      return
    }
    const message = String(messageInput.value || '').trim().slice(0, 280)
    const name = String(nameInput.value || '').trim().slice(0, 60)
    const payload = { amount, message, name, method: methodId }
    if (!akadConsent()) {
      intent = payload
      return openAkad({ lanjut: true })
    }
    void startPayment(payload)
  }

  /** @param {{lanjut?: boolean}} [opts] lanjut: setelah setuju, lanjut ke pembayaran. */
  function openAkad({ lanjut = false } = {}) {
    if (sheet) return
    sheet = openSheet({
      title: 'Akad & Tujuan Infaq',
      content: akadHtml({ lanjut }),
      onOpen(body, close) {
        body.querySelector('[data-akad-ok]').onclick = () => {
          // Niat dibaca SEBELUM close(): onClose mengosongkan `intent`.
          const next = lanjut ? intent : null
          intent = null
          setAkadConsent(true)
          renderAkadStatus()
          close()
          if (next) void startPayment(next)
          else toast('Persetujuan akad disimpan.')
        }
      },
      onClose() {
        sheet = null
        intent = null
      }
    })
  }

  // ---------- Status pembayaran ----------
  const statusCard = (html, { paid = false } = {}) => {
    statusEl.innerHTML = `<section class="card infaq-status${paid ? ' is-paid' : ''}" role="status" aria-live="polite">${html}</section>`
  }
  const clearStatus = () => {
    statusEl.innerHTML = ''
  }
  const cardWaiting = (id) =>
    statusCard(`<p class="eyebrow">${icon('gift')}Menunggu pembayaran</p>
      <h3>${pending?.amount ? rupiah(pending.amount) : `Pembayaran ${esc(selectedLabel())}`}</h3>
      <p>Selesaikan pembayaran di halaman CGS Pay. Status di sini diperbarui otomatis setelah penyedia mengonfirmasi — jangan menutup aplikasi bank sebelum pembayaran selesai.</p>
      <div class="btn-row"><button type="button" class="btn sm" data-cgs-check="${id}">${icon('refresh')}Periksa status</button><button type="button" class="btn sm" data-cgs-dismiss>${icon('close')}Tutup</button></div>`)
  const cardPreparing = () =>
    statusCard(`<p class="eyebrow"><span class="spinner sm" aria-hidden="true"></span>Menyiapkan pembayaran</p>
      <p>Kode QRIS dibuat di sisi penyedia. Mohon tunggu sebentar…</p>
      <div class="btn-row"><button type="button" class="btn sm" data-cgs-dismiss>${icon('close')}Batal</button></div>`)
  const cardPaid = (amount) =>
    statusCard(`<p class="eyebrow">${icon('check')}Terima kasih</p>
      <h3>Infaq Anda tercatat${amount ? ` — ${rupiah(amount)}` : ''}.</h3>
      <p>Semoga Allah menerimanya dan menjadikannya amal jariyah. Doa yang Anda tulis tampil di Papan Kebaikan tanpa nama &amp; nominal.</p>
      <div class="btn-row"><button type="button" class="btn sm" data-cgs-dismiss>Tutup</button></div>`, { paid: true })
  const cardEnded = (text) =>
    statusCard(`<p class="eyebrow">${icon('info')}Belum terbayar</p>
      <p>${text}</p>
      <p>Belum ada dana yang tercatat. Anda dapat mencoba lagi kapan saja.</p>
      <div class="btn-row"><button type="button" class="btn sm" data-cgs-dismiss>Tutup</button></div>`)

  function setBusy(on) {
    busy = on
    payBtn.disabled = on
  }

  /**
   * Buat pembayaran lalu buka halaman CGS.
   * `rounding` hanya dikirim setelah pengguna menyetujui pembulatan (kunci/upaya baru).
   */
  async function startPayment({ amount, message = '', name = '', method = '', rounding = null }) {
    if (busy) return
    if (!method && !methodId) {
      toast('Metode pembayaran belum termuat. Periksa koneksi lalu coba lagi.')
      void loadMethods()
      return
    }
    if (!navigator.onLine) {
      toast('Infaq memerlukan koneksi internet.')
      return
    }
    setBusy(true)
    let res
    try {
      res = await createCgsInfaq({
        amount,
        message,
        name,
        paymentMethod: method || methodId,
        clientRequestKey: newRequestKey(),
        rounding: rounding || undefined,
        roundingConsent: rounding ? true : undefined
      })
    } catch (e) {
      setBusy(false)
      if (e.code === 'amount_requires_rounding' && !rounding) {
        const lanjut = await confirmDialog(
          `Nominal ${rupiah(amount)} perlu dibulatkan ke atas mengikuti satuan QRIS penyedia. Lanjutkan? Nominal akhir ditampilkan di halaman pembayaran sebelum Anda membayar.`,
          { ok: 'Ya, bulatkan' }
        )
        if (lanjut) return startPayment({ amount, message, name, method, rounding: 'up' })
        return
      }
      if (e.code === 'attempt_terminal') return cardEnded('Upaya pembayaran sebelumnya sudah ditutup penyedia.')
      if (e.code === 'not_configured') return toast('Infaq belum tersedia saat ini. Coba lagi nanti.')
      if (e.code === 'invalid_amount') return toast('Nominal tidak diterima penyedia. Periksa kembali nominal Anda.')
      if (e.code === 'timeout' || e.code === 'offline') return toast('Jaringan bermasalah. Coba lagi.')
      if (e.code === 'payment_method_required') {
        await loadMethods()
        return toast('Pilih metode pembayaran lalu coba lagi.')
      }
      if (e.code === 'unsupported_payment_method' || e.code === 'invalid_payment_method') {
        await loadMethods()
        return cardEnded('Metode pembayaran itu tidak lagi aktif di CGS Pay. Silakan pilih metode lain di formulir.')
      }
      if (e.code === 'amount_below_minimum' || e.code === 'amount_above_maximum') {
        return toast(`Nominal di luar batas metode ${selectedLabel()}${e.data?.detail ? ` (${rupiah(e.data.detail)})` : ''}.`)
      }
      if (e.code === 'trakteer_inline_checkout_unavailable') {
        return cardEnded(`Metode ${selectedLabel()} belum bisa menampilkan halaman pembayaran di kanal ini. Silakan pilih metode lain.`)
      }
      if (e.code === 'external_reference_conflict' || e.code === 'idempotency_conflict') {
        return toast('Upaya sebelumnya bentrok. Silakan tekan tombol infaq sekali lagi.')
      }
      // Kode & detail ditamplikan supaya galat penyedia bisa dilaporkan tanpa membuka log.
      const reason = [e.code, e.data?.detail].filter(Boolean).join(': ')
      toast(`Pembayaran belum dapat dibuat (${reason}). Coba lagi.`)
      return
    }
    setBusy(false)
    pending = { id: res.attempt_id, amount: Number(res.amount || amount) }
    writePending({ ...pending, at: Date.now() })

    if (res.status === 'PAID') {
      clearPending()
      cardPaid(pending.amount)
      load(true)
      return
    }
    // Pembulatan hanya boleh setelah nominal akhirnya jelas.
    if (res.amount && Number(res.amount) !== Number(amount)) {
      const lanjut = await confirmDialog(`Nominal akhir dari penyedia: ${rupiah(res.amount)}. Lanjutkan ke pembayaran?`, { ok: 'Lanjut bayar' })
      if (!lanjut) {
        clearPending()
        clearStatus()
        return
      }
    }
    if (res.checkout_url) return openCheckout(res.checkout_url)
    cardPreparing()
    await pollAttempt(res.attempt_id, { autoOpen: true, interval: 2500, total: 60_000 })
  }

  function clearPending() {
    pending = null
    pollToken++
    writePending(null)
  }

  /** Halaman penuh — CGS menolak iframe; di aplikasi dipakai Custom Tab (bukan WebView sematan). */
  async function openCheckout(url) {
    if (!Capacitor.isNativePlatform()) {
      cardWaiting(pending.id)
      location.assign(url)
      return
    }
    if (await openExternal(url)) return cardWaiting(pending.id)
    // Custom Tab gagal dibuka: jangan memindahkan WebView aplikasi, beri tautan yang bisa diketuk.
    statusCard(`<p class="eyebrow">${icon('info')}Halaman pembayaran</p>
      <p>Halaman pembayaran tidak dapat dibuka otomatis. Ketuk tautan di bawah untuk melanjutkan.</p>
      <p><a class="btn sm" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Buka halaman pembayaran</a></p>
      <div class="btn-row"><button type="button" class="btn sm" data-cgs-dismiss>${icon('close')}Tutup</button></div>`)
  }

  /**
   * Tanyakan status ke server aplikasi sampai lunas/berakhir. PAID hanya berasal dari callback
   * bertanda tangan CGS, bukan dari halaman penyedia.
   */
  async function pollAttempt(id, { autoOpen = false, interval = 4000, total = 10 * 60 * 1000 } = {}) {
    const token = ++pollToken
    const deadline = Date.now() + total
    let opened = !autoOpen
    while (alive && pending?.id === id && token === pollToken) {
      await sleep(interval)
      if (!alive || pending?.id !== id || token !== pollToken) return
      let s = null
      try {
        s = await getCgsInfaqStatus(id)
      } catch {}
      if (!alive || pending?.id !== id || token !== pollToken) return
      if (s) {
        if (s.status === 'PAID') {
          const amount = Number(s.amount || pending.amount)
          clearPending()
          cardPaid(amount)
          return load(true)
        }
        if (s.status === 'EXPIRED' || s.status === 'FAILED') {
          clearPending()
          cardEnded('Pembayaran kedaluwarsa atau dibatalkan penyedia.')
          return load(true)
        }
        if (!opened && s.checkout_url) {
          opened = true
          return openCheckout(s.checkout_url)
        }
      }
      if (Date.now() > deadline) {
        cardWaiting(id)
        return
      }
    }
  }

  // ---------- Papan Kebaikan (anonim: hanya doa/ucapan + hitungan) ----------
  async function load(fresh = false) {
    try {
      const data = await getDonors(fresh)
      if (!alive) return
      statsEl.hidden = !data.totals.count
      statsEl.innerHTML = `<div class="infaq-stat"><small>Kebaikan tercatat</small><b>${data.totals.count}×</b></div><div class="infaq-stat"><small>Doa & ucapan</small><b>${data.totals.doaCount} doa</b></div>`
      // Doa yang `at`-nya lebih baru dari render sebelumnya diberi sorotan singkat (sekali saja).
      // Pada muat pertama seenLatest = 0 sehingga tidak ada yang disorot.
      const latest = data.doa.reduce((m, r) => Math.max(m, r.at), 0)
      const markNew = seenLatest > 0 && latest > seenLatest
      seenLatest = Math.max(seenLatest, latest)
      doaEl.innerHTML = data.doa.length
        ? `<ul class="doa-list" aria-label="Doa & ucapan">${data.doa
            .map(
              (r, i) =>
                `<li class="doa-item${markNew && r.at > 0 && r.at === latest ? ' is-new' : ''}" style="--i:${Math.min(i, 6)}"><blockquote class="doa-msg">${esc(r.message)}</blockquote><small class="doa-meta">Hamba Allah · ${formatDateTime(r.at)}</small></li>`
            )
            .join('')}</ul>`
        : `<div class="infaq-empty">${icon('heart')}<p>Belum ada doa yang dibagikan.<br />Tulis doa atau pesan Anda di formulir infaq — ia akan tampil di sini tanpa nama & nominal.</p></div>`
    } catch {
      if (!alive) return
      doaEl.innerHTML = `<div class="state small">${icon('cloudOff', 'state-icon')}<p>${navigator.onLine ? 'Papan kebaikan belum dapat dimuat.' : 'Papan kebaikan memerlukan koneksi internet.'}</p><button class="btn sm" data-reload>${icon('refresh')}Muat ulang</button></div>`
    }
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault()
    mulaiInfaq()
  })
  page.addEventListener('click', (e) => {
    const t = e.target
    const preset = t.closest('[data-amount]')
    if (preset) {
      amountInput.value = preset.dataset.amount
      markPreset(preset.dataset.amount)
      return
    }
    const picked = t.closest('[data-method]')
    if (picked) {
      methodId = picked.value
      payBtn.innerHTML = `${icon('heart')}Infaq via ${esc(selectedLabel())}`
      return
    }
    if (t.closest('[data-akad-open]')) return openAkad()
    if (t.closest('[data-akad-reset]')) {
      setAkadConsent(false)
      renderAkadStatus()
      toast('Persetujuan dibatalkan. Akad akan tampil lagi saat Anda berinfaq.')
      return
    }
    if (t.closest('[data-cgs-dismiss]')) {
      // Menutup kartu bukan bukti bayar: hentikan pemantauan, status tetap di server.
      clearPending()
      clearStatus()
      return
    }
    const check = t.closest('[data-cgs-check]')
    if (check) {
      pending = pending || { id: check.dataset.cgsCheck, amount: null }
      writePending({ ...pending, at: Date.now() })
      cardWaiting(pending.id)
      return pollAttempt(pending.id, { interval: 1200, total: 45_000 })
    }
    if (t.closest('[data-reload]')) {
      doaEl.innerHTML = skeleton(3)
      return load(true)
    }
  })

  // Kembali dari halaman CGS: aplikasi dibuka lewat App Link (/infaq?cgs_attempt=…), atau
  // peramban web memuat ulang halaman ini dengan parameter yang sama.
  const fromUrl = cgsAttemptFromUrl()
  if (fromUrl) clearCgsAttemptFromUrl()
  const saved = readPending()
  const resume = fromUrl || (saved && Date.now() - Number(saved.at) < PENDING_TTL ? saved.id : '')
  if (saved && !resume) writePending(null)

  const onVisible = () => {
    if (document.visibilityState !== 'visible' || !alive) return
    load(true)
    if (pending) {
      cardWaiting(pending.id)
      void pollAttempt(pending.id, { interval: 1500, total: 60_000 })
    }
  }
  document.addEventListener('visibilitychange', onVisible)

  renderAkadStatus()
  load()
  void loadMethods()
  if (resume) {
    pending = { id: resume, amount: saved && saved.id === resume ? Number(saved.amount) || null : null }
    cardWaiting(resume)
    void pollAttempt(resume, { interval: 2500, total: 10 * 60 * 1000 })
  }

  return () => {
    alive = false
    clearStatus()
    sheet && sheet.close()
    document.removeEventListener('visibilitychange', onVisible)
  }
}
