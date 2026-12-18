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
import { cgsAttemptFromUrl, clearCgsAttemptFromUrl, createCgsInfaq, getCgsInfaqStatus, getCgsMethods, qrOf } from '../api/cgs-infaq-api.js'
import { qrisCardAssets, qrisCardPng, qrisCardSvg } from '../components/qris-card.js'
import { confirmDialog, openSheet } from '../components/modal.js'
import { $, downloadImage, esc, openExternal, sleep, toast } from '../utils/helpers.js'
import { formatDateTime } from '../utils/format.js'
import { notifyInfaqPaid, preparePaidNotification } from '../services/payment-notify.js'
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
    if (!v || !/^[a-f0-9]{32}$/.test(String(v.id))) return null
    // Instruksi disimpan agar QR bisa ditampilkan lagi setelah aplikasi ditutup.
    return {
      id: v.id,
      amount: Number(v.amount) || null,
      method: typeof v.method === 'string' ? v.method : '',
      qr: typeof v.qr === 'string' ? v.qr : '',
      checkoutUrl: typeof v.checkoutUrl === 'string' ? v.checkoutUrl : '',
      expiresAt: typeof v.expiresAt === 'string' ? v.expiresAt : null,
      at: Number(v.at) || 0
    }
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
    <section class="infaq-hero ornament" aria-labelledby="infaq-title">${icon('heart', 'infaq-ic')}
      <h2 id="infaq-title">Dukung Pengembangan QuranKu</h2>
      <p class="np-sub">Gratis, lengkap, tanpa iklan dan tanpa pelacak. Tentukan nominal serta doa Anda — pembayaran QRIS diproses CGS Pay.</p>
    </section>
    <section class="card infaq-form-card">
      <form class="infaq-form" data-infaq-form novalidate>
        <p class="infaq-section-label">Nominal infaq</p>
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
          <p class="infaq-section-label">Metode pembayaran</p>
          <button type="button" class="infaq-picker" data-method-open aria-haspopup="dialog">
            <span class="infaq-picker-ic" aria-hidden="true">${icon('flow')}</span>
            <span class="infaq-picker-text">
              <b data-method-name>Metode pembayaran</b>
              <small data-method-sub>Daftar resmi CGS Pay</small>
            </span>
            <span class="infaq-picker-act">Ubah${icon('forward')}</span>
          </button>
          <p class="infaq-method-note" data-method-note hidden></p>
        </div>
        <div class="infaq-methods-down" data-methods-down hidden>
          ${icon('cloudOff', 'infaq-down-ic')}
          <div>
            <b>Metode pembayaran sedang tidak tersedia</b>
            <p data-methods-down-text>Kami tidak bisa membaca daftar metode dari penyedia. Infaq belum bisa diproses saat ini.</p>
          </div>
          <button type="button" class="btn sm" data-methods-retry>${icon('refresh')}Coba lagi</button>
        </div>
        <button type="submit" class="btn btn-primary btn-block infaq-pay" data-infaq-pay>${icon('heart')}Infaq</button>
      </form>
      <button type="button" class="akad-link" data-akad-open>${icon('info')}Baca akad &amp; tujuan infaq</button>
      <p class="akad-status" data-akad-status hidden></p>
    </section>
    <div class="infaq-stats" data-stats hidden></div>
    <section class="card" id="papan-kebaikan" data-doa-board><div class="doa-head"><p class="eyebrow">${icon('heart')} Mutiara Doa &amp; Ucapan</p><button type="button" class="doa-reload" data-reload aria-label="Muat ulang papan kebaikan">${icon('refresh')}</button></div>
      <p class="doa-ayat">“Perumpamaan orang yang menginfakkan hartanya di jalan Allah seperti sebutir biji yang menumbuhkan tujuh tangkai, pada setiap tangkai seratus biji.” <small>QS. Al-Baqarah: 261</small></p>
      <div data-doa>${skeleton(4)}</div>
      <p class="doa-marquee-hint" data-marquee-hint hidden>Ketuk papan doa untuk menjeda atau melanjutkan gulir.</p></section>
    <p class="hint pad">Nama & nominal tidak ditampilkan demi menjaga keikhlasan. Hanya doa/ucapan yang Anda tulis di formulir infaq yang dibagikan di sini (boleh dikosongkan). Papan diperbarui otomatis setelah pembayaran dikonfirmasi penyedia.</p>
  </div>`
  const page = root.firstElementChild
  const doaEl = $('[data-doa]', root)
  const doaBoardEl = $('[data-doa-board]', root)
  const doaHintEl = $('[data-marquee-hint]', root)
  const statsEl = $('[data-stats]', root)
  const akadStatus = $('[data-akad-status]', root)
  const form = $('[data-infaq-form]', root)
  const amountInput = $('[data-amount-input]', root)
  const messageInput = $('[data-message-input]', root)
  const nameInput = $('[data-name-input]', root)
  const payBtn = $('[data-infaq-pay]', root)
  const methodsBox = $('[data-methods]', root)
  const methodNoteEl = $('[data-method-note]', root)
  const methodNameEl = $('[data-method-name]', root)
  const methodSubEl = $('[data-method-sub]', root)
  const methodsDownEl = $('[data-methods-down]', root)
  const methodsDownText = $('[data-methods-down-text]', root)
  let alive = true
  let busy = false
  let sheet = null
  /** @type {Array<{id:string,label:string,description:string,group:string,min:number|null,max:number|null}>} */
  let methods = []
  let methodId = ''
  /** QRIS tersedia → QRIS jadi pilihan awal; metode lain tetap ada di popup pilih metode. */
  let qrisAvailable = false
  /** @type {{id:string, amount:number|null, qr?:string, checkoutUrl?:string, expiresAt?:string|null}|null} upaya bayar yang sedang dipantau */
  let pending = null
  let pollToken = 0
  // Waktu doa terbaru yang sudah pernah tampil. Dipakai sekali untuk menyorot doa baru;
  // bukan penanda "sudah bayar", hanya hiasan tampilan.
  let seenLatest = 0
  /** Sidik isi papan doa: render ulang hanya bila isinya berubah, supaya posisi gulir tidak direset.
   *  `null` = belum pernah dirender (papan kosong juga harus menggantikan kerangka pemuatan). */
  let doaSig = null
  let intent = null

  // ---------- Metode pembayaran ----------
  const currentMethod = () => methods.find((m) => m.id === methodId) || null
  const selectedLabel = () => methodLabel(currentMethod())
  /** Label metode untuk kartu status: ikut metode upaya yang berjalan, bukan pilihan formulir. */
  const pendingLabel = () => {
    const id = pending?.method
    const found = id ? methods.find((m) => m.id === id) : null
    return found ? methodLabel(found) : selectedLabel()
  }

  /** Ringkasan metode terpilih — daftar lengkap ada di popup, bukan terbuka di halaman. */
  function renderMethods() {
    const current = currentMethod()
    methodsBox.hidden = methods.length === 0
    methodsDownEl.hidden = true
    methodNameEl.textContent = selectedLabel() || 'Metode pembayaran'
    methodSubEl.textContent = current?.description || limitHint(current) || 'Daftar resmi CGS Pay'
    methodNoteEl.hidden = true
    updatePayLabel()
  }

  /** Label tombol bayar mengikuti nominal dan metode yang benar-benar dipilih. */
  /**
   * Formulir saat ini masih mewakili upaya berjalan? Nominal kosong (mis. sesi dipulihkan sebelum
   * formulir diisi) dianggap cocok supaya upaya tersimpan tetap bisa dilanjutkan.
   */
  function sameIntentAsForm() {
    const amount = currentAmount()
    if (!amount) return !methodId || !pending?.method || pending.method === methodId
    return matchesPending(amount, methodId)
  }

  function updatePayLabel() {
    // "Lanjutkan" hanya untuk upaya yang mewakili formulir; niat yang sudah berubah kembali normal.
    if (pending && sameIntentAsForm()) {
      payBtn.innerHTML = `${icon('refresh')}Lanjutkan pembayaran`
      return
    }
    const amount = currentAmount()
    const label = methods.length ? selectedLabel() : ''
    payBtn.innerHTML = `${icon('heart')}Infaq${amount > 0 ? ` ${esc(rupiah(amount))}` : ''}${label ? ` · ${esc(label)}` : ''}`
  }

  // ---------- Popup pilih metode (lembar dari bawah, sama seperti kartu QRIS) ----------
  /** @type {{close:Function}|null} */
  let methodSheet = null
  function openMethodSheet() {
    if (!methods.length) return toast('Daftar metode belum tersedia. Coba lagi sebentar lagi.')
    if (methodSheet) return
    const list = methods
      .map((m) => {
        const on = m.id === methodId
        const limits = limitHint(m)
        return `<button type="button" class="method-opt" data-pick="${esc(m.id)}" role="radio" aria-checked="${on ? 'true' : 'false'}">
          <span class="method-opt-radio" aria-hidden="true">${icon('check')}</span>
          <span class="method-opt-text">
            <b>${esc(methodLabel(m))}${m.id === 'qris' ? '<span class="method-opt-tag">Di aplikasi</span>' : ''}</b>
            ${m.description ? `<small>${esc(m.description)}</small>` : ''}
            ${limits ? `<small>${esc(limits)}</small>` : ''}
          </span>
        </button>`
      })
      .join('')
    methodSheet = openSheet({
      title: 'Pilih metode pembayaran',
      content: `<div class="method-sheet">
        <p class="method-sheet-hint">Daftar resmi dari CGS Pay. QRIS dipindai tanpa meninggalkan aplikasi; metode lain membuka halaman pembayaran penyedia.</p>
        ${pending ? '<p class="method-sheet-warn">Masih ada pembayaran berjalan. Memilih metode lain akan meninggalkannya — pembayaran yang sudah terlanjur dilakukan tetap tercatat.</p>' : ''}
        <div class="method-sheet-list" role="radiogroup" aria-label="Metode pembayaran">${list}</div>
      </div>`,
      onOpen(body, close) {
        for (const el of body.querySelectorAll('[data-pick]')) {
          el.onclick = () => {
            const next = el.dataset.pick
            const changed = methods.some((m) => m.id === next) && next !== methodId
            if (methods.some((m) => m.id === next)) methodId = next
            renderMethods()
            close()
            // Niat baru: upaya metode lama tidak boleh muncul lagi saat tombol infaq ditekan.
            if (changed && pending && pending.method !== methodId) abandonPending()
          }
        }
      },
      onClose() {
        methodSheet = null
      }
    })
  }

  /** Keterangan batas nominal metode (dipakai di kartu pilihan). */
  function limitHint(m) {
    const min = Number(m?.min) > 0 ? rupiah(m.min) : ''
    const max = Number(m?.max) > 0 ? rupiah(m.max) : ''
    if (min && max) return `${min} – ${max}`
    if (min) return `Minimal ${min}`
    if (max) return `Maksimal ${max}`
    return ''
  }

  /** Keadaan "metode tidak terbaca": penyedia gangguan, bukan pilihan pengguna. */
  function showMethodsDown(text) {
    methods = []
    methodId = ''
    qrisAvailable = false
    methodsBox.hidden = true
    methodsDownEl.hidden = false
    if (text) methodsDownText.textContent = text
    if (!busy) payBtn.disabled = false
    payBtn.innerHTML = `${icon('heart')}Infaq`
  }

  /** Muat daftar metode dari server (sumber: GET /api/v1/payment-methods di CGS). */
  async function loadMethods({ silent = false } = {}) {
    let res = null
    try {
      res = await getCgsMethods()
    } catch {}
    if (!alive) return
    methods = Array.isArray(res?.methods) ? res.methods.filter((m) => m && m.id) : []
    if (!methods.length) {
      // Jangan mengarang ID metode. Tampilkan keadaan gangguan; tombol tetap aktif agar akad
      // masih bisa dibaca, dan pesan jelas muncul saat pengguna menekan Infaq.
      showMethodsDown(
        res?.available === false && !silent
          ? 'Penyedia pembayaran belum mengaktifkan metode apa pun untuk aplikasi ini. Coba lagi beberapa saat lagi.'
          : undefined
      )
      return
    }
    methodsDownEl.hidden = true
    qrisAvailable = methods.some((m) => m.id === 'qris')
    // QRIS jadi pilihan awal (bisa dibayar penuh di aplikasi); metode lain tetap tersedia di popup.
    if (qrisAvailable) methodId = 'qris'
    else if (!methods.some((m) => m.id === methodId)) methodId = methods[0].id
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
  amountInput.addEventListener('input', () => {
    markPreset(amountInput.value)
    updatePayLabel()
  })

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
    // Upaya yang berjalan hanya dilanjutkan bila niatnya sama (nominal & metode yang sama).
    if (pending && matchesPending(amount, methodId)) {
      if (reopenPending()) return
    }
    // Niat berubah: tinggalkan upaya lama supaya QR/halaman metode sebelumnya tidak muncul lagi.
    if (pending) abandonPending()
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

  // ---------- Lembar status pembayaran (popup dari bawah, bukan kartu di halaman) ----------
  /** @type {{close:Function}|null} */
  let statusSheet = null
  /** true saat lembar diganti/ditutup karena pembayaran berakhir, bukan oleh pengguna. */
  let quietStatus = false
  function closeStatusSheet() {
    if (!statusSheet) return
    const handle = statusSheet
    statusSheet = null
    handle.close()
  }
  /**
   * Semua instruksi & hasil pembayaran memakai lembar bawah yang sama dengan QRIS:
   * judul, isi ringkas, dan tombol aksi besar (gaya Android).
   */
  function payStatusSheet({ title, html, actions = '', bind }) {
    quietStatus = true
    closeStatusSheet()
    quietStatus = false
    statusSheet = openSheet({
      title,
      content: `<div class="pay-status">${html}${actions ? `<div class="pay-status-actions">${actions}</div>` : ''}</div>`,
      onOpen(body, close) {
        for (const el of body.querySelectorAll('[data-ps-close]')) el.onclick = () => close()
        for (const el of body.querySelectorAll('[data-ps-cancel]')) {
          el.onclick = () => {
            clearPending()
            close()
          }
        }
        for (const el of body.querySelectorAll('[data-ps-check]')) {
          el.onclick = () => {
            if (!pending?.id) return close()
            void pollAttempt(pending.id, { interval: 1000, total: 45_000, sync: true })
          }
        }
        bind?.(body, close)
      },
      onClose() {
        statusSheet = null
        // Upaya tetap hidup: tombol bayar berubah jadi "Lanjutkan pembayaran" (kecuali sudah berakhir).
        if (!quietStatus && pending) updatePayLabel()
      }
    })
  }
  const cardWaiting = () =>
    payStatusSheet({
      title: 'Menunggu pembayaran',
      html: `<p class="pay-status-label">${icon('gift')}${esc(pendingLabel())}</p>
        <p class="pay-status-amount">${pending?.amount ? rupiah(pending.amount) : 'Menunggu konfirmasi'}</p>
        <p class="pay-status-text">Status diperbarui otomatis setelah penyedia mengonfirmasi pembayaran. Jangan menutup aplikasi bank sebelum pembayaran selesai.</p>`,
      actions: `<button type="button" class="btn btn-primary btn-block" data-ps-check>${icon('refresh')}Periksa status</button>
        <button type="button" class="btn btn-block" data-ps-close>${icon('close')}Tutup</button>
        <button type="button" class="pay-cancel" data-ps-cancel>Batalkan pembayaran &amp; pilih metode lain</button>`
    })
  /** Hitung sisa waktu instruksi (dd/HH:MM) dari `expires_at`; '' bila tidak diketahui. */
  function expiryText(expiresAt) {
    const at = Date.parse(String(expiresAt || ''))
    if (!Number.isFinite(at)) return ''
    const left = at - Date.now()
    if (left <= 0) return 'Instruksi ini sudah kedaluwarsa.'
    const minutes = Math.floor(left / 60000)
    const mm = String(minutes % 60).padStart(2, '0')
    const hh = Math.floor(minutes / 60)
    return hh > 0 ? `Berlaku sekitar ${hh} jam ${mm} menit.` : `Berlaku sekitar ${mm} menit.`
  }

  // ---------- Lembar pembayaran QRIS (popup dari bawah) ----------
  /** @type {{close:Function, el:HTMLElement}|null} */
  let paySheet = null
  /** true saat popup ditutup karena pembayaran selesai/kedaluwarsa, bukan oleh pengguna. */
  let quietClose = false

  /** SVG kartu QRIS (tampilan aplikasi) — sumber yang sama dengan hasil unduhan. */
  async function buildQrisCard({ forDownload = false } = {}) {
    if (!pending?.qr) return ''
    const assets = await qrisCardAssets()
    return qrisCardSvg({
      qr: pending.qr,
      amount: Number(pending.amount) || 0,
      method: pendingLabel(),
      expiresAt: pending.expiresAt,
      includeCta: true,
      logo: assets.qris,
      icon: assets.icon
    })
  }

  /**
   * Tampilkan pembayaran QRIS sebagai popup dari bawah (gaya Android).
   * Pembayaran tetap di aplikasi: QR dari CGS dirender lokal, status dipantau ke server sendiri.
   */
  async function openPaySheet() {
    if (paySheet || !pending?.qr) return
    const svg = await buildQrisCard()
    if (!alive) return
    if (!svg) return cardPreparing()
    paySheet = openSheet({
      title: 'Pembayaran QRIS',
      wide: true,
      content: `<div class="qr-sheet">
        <div class="qr-sheet-card" data-qr-card>${svg}</div>
        <button type="button" class="infaq-pay-cta" data-qr-download>${icon('download')}Unduh QRIS</button>
        <div class="qr-sheet-actions">
          <button type="button" class="btn sm" data-cgs-check>${icon('refresh')}Periksa status</button>
          <button type="button" class="btn sm" data-close>${icon('close')}Tutup</button>
        </div>
        <button type="button" class="pay-cancel" data-cancel>Batalkan pembayaran &amp; pilih metode lain</button>
        <p class="qr-sheet-hint">Pindai dengan aplikasi bank atau e-wallet. Status diperbarui otomatis — jangan menutup aplikasi bank sebelum pembayaran selesai.</p>
        <p class="qr-sheet-expiry" data-qr-expiry>${esc(expiryText(pending.expiresAt))}</p>
        <p class="qr-sheet-foot">pay.cgs.my.id · POWERED BY CGS PAY BRIDGE</p>
      </div>`,
      onOpen(body, close) {
        body.querySelector('[data-qr-download]').onclick = (e) => void downloadQris(e.currentTarget)
        body.querySelector('[data-cgs-check]').onclick = () => {
          if (!pending) return
          void pollAttempt(pending.id, { interval: 900, total: 30_000, sync: true })
        }
        body.querySelector('[data-close]').onclick = () => close()
        body.querySelector('[data-cancel]').onclick = () => {
          close()
          abandonPending()
        }
      },
      onClose() {
        paySheet = null
        // Upaya tetap hidup: tombol bayar berubah jadi "Lanjutkan pembayaran" (kecuali sudah berakhir).
        if (!quietClose && pending) updatePayLabel()
      }
    })
  }

  function closePaySheet() {
    if (!paySheet) return
    const handle = paySheet
    paySheet = null
    handle.close()
  }

  /** Buka lagi popup pembayaran yang sedang berjalan (QRIS, halaman CGS, atau menunggu). */
  function reopenPending() {
    if (!pending) return false
    if (pending.qr) {
      void openPaySheet()
      return true
    }
    if (pending.checkoutUrl) {
      cardPayPage({ amount: pending.amount, url: pending.checkoutUrl })
      return true
    }
    if (pending.id) {
      cardWaiting()
      return true
    }
    return false
  }

  /**
   * Metode tanpa QR (handoff gateway): satu-satunya kondisi untuk membuka halaman CGS.
   * Di APK: Chrome Custom Tab (bukan WebView aplikasi). Di peramban/TWA: tab baru, sehingga
   * jendela aplikasi QuranKu tidak ikut berpindah ke domain checkout.
   */
  const cardPayPage = ({ amount, url }) => {
    const native = Capacitor.isNativePlatform()
    const open = native
      ? `<button type="button" class="btn btn-primary btn-block" data-ps-open>${icon('gift')}Buka halaman pembayaran</button>`
      : `<a class="btn btn-primary btn-block" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${icon('gift')}Buka halaman pembayaran</a>`
    return payStatusSheet({
      title: 'Lanjutkan pembayaran',
      html: `<p class="pay-status-label">${icon('info')}Pembayaran di luar aplikasi</p>
        <p class="pay-status-amount">${rupiah(amount)}</p>
        <p class="pay-status-text">Metode <b>${esc(pendingLabel())}</b> memerlukan halaman pembayaran CGS Pay. Kode QR tidak tersedia untuk metode ini, jadi pembayaran dilanjutkan di halaman aman penyedia${
          native ? ' (tab Chrome di atas aplikasi)' : ' (tab baru; aplikasi tetap terbuka)'
        }.</p>`,
      actions: `${open}
        <button type="button" class="btn btn-block" data-ps-check>${icon('refresh')}Periksa status</button>
        <button type="button" class="btn btn-block" data-ps-cancel>${icon('close')}Batal</button>`,
      bind(body) {
        const button = body.querySelector('[data-ps-open]')
        if (!button) return
        button.onclick = () => void openCheckout(url)
      }
    })
  }

  const cardPreparing = () =>
    payStatusSheet({
      title: 'Menyiapkan pembayaran',
      html: `<p class="pay-status-label"><span class="spinner sm" aria-hidden="true"></span>Menghubungi penyedia</p>
        <p class="pay-status-text">Instruksi pembayaran sedang dibuat di sisi penyedia. Mohon tunggu sebentar…</p>`,
      actions: `<button type="button" class="btn btn-block" data-ps-cancel>${icon('close')}Batal</button>`
    })
  const cardPaid = (amount) =>
    payStatusSheet({
      title: 'Infaq diterima',
      html: `<p class="pay-status-ok" aria-hidden="true">${icon('check')}</p>
        <p class="pay-status-amount">${amount ? rupiah(amount) : 'Terima kasih'}</p>
        <p class="pay-status-text">Infaq Anda tercatat. Semoga Allah menerimanya dan menjadikannya amal jariyah. Doa yang Anda tulis tampil di Papan Kebaikan tanpa nama &amp; nominal.</p>`,
      actions: `<button type="button" class="btn btn-primary btn-block" data-ps-close>Tutup</button>`
    })
  const cardEnded = (text) =>
    payStatusSheet({
      title: 'Pembayaran tidak selesai',
      html: `<p class="pay-status-label">${icon('info')}Belum terbayar</p>
        <p class="pay-status-text">${text}</p>
        <p class="pay-status-text">Belum ada dana yang tercatat. Anda dapat mencoba lagi kapan saja.</p>`,
      actions: `<button type="button" class="btn btn-block" data-ps-close>Tutup</button>`
    })

  /**
   * Simpan kartu QRIS sebagai PNG (Galeri di Android, unduhan biasa di peramban).
   * Isinya sama persis dengan kartu di layar + pita "SCAN UNTUK INFAQ / BAYAR".
   */
  async function downloadQris(btn = null) {
    // Snapshot dulu: `pending` bisa dikosongkan (mis. status berubah) selama aset dimuat.
    const qr = pending?.qr || ''
    if (!qr) return toast('Instruksi QRIS belum tersedia.')
    const amount = Number(pending.amount) || 0
    const name = `qris-quranku-${amount > 0 ? amount : 'infaq'}.png`
    if (btn) btn.disabled = true
    let blob = null
    try {
      const assets = await qrisCardAssets()
      blob = await qrisCardPng({
        qr,
        amount,
        method: pendingLabel(),
        expiresAt: pending?.expiresAt || null,
        includeCta: true,
        logo: assets.qris,
        icon: assets.icon
      })
    } catch {}
    let result = 'failed'
    if (blob) {
      try {
        result = await downloadImage(name, blob, 'image/png')
      } catch {}
    }
    if (btn) btn.disabled = false
    if (!blob) return toast('Gagal membuat gambar QRIS. Coba lagi.')
    if (result === 'saved') toast('QRIS disimpan di Galeri (Pictures/QuranKu).')
    else if (result === 'downloaded') toast('QRIS diunduh. Buka gambarnya di aplikasi bank/e-wallet.')
    else toast('Gagal menyimpan QRIS. Coba lagi.')
  }

  function setBusy(on) {
    busy = on
    payBtn.disabled = on
  }

  // Kunci idempotensi dipertahankan selama isi permintaan sama, supaya menekan Infaq lagi
  // setelah jaringan putus TIDAK membuat pembayaran/QR kedua di penyedia.
  const REQUEST_KEY_TTL = 10 * 60 * 1000
  let requestKey = { sig: '', key: '', at: 0 }
  function keyFor(payload) {
    const sig = JSON.stringify([payload.amount, payload.paymentMethod, payload.name || '', payload.message || '', payload.rounding || ''])
    const now = Date.now()
    if (requestKey.sig !== sig || now - requestKey.at > REQUEST_KEY_TTL) requestKey = { sig, key: newRequestKey(), at: now }
    return requestKey.key
  }
  const clearRequestKey = () => {
    requestKey = { sig: '', key: '', at: 0 }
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
    // Izin notifikasi diminta di sini karena hanya gestur pengguna yang diizinkan peramban.
    // Konfirmasi "infaq diterima" nanti dikirim lewat notifikasi sistem (Android/Web).
    void preparePaidNotification()
    const payload = { amount, message, name, paymentMethod: method || methodId, rounding }
    let res
    try {
      res = await createCgsInfaq({
        amount,
        message,
        name,
        paymentMethod: payload.paymentMethod,
        clientRequestKey: keyFor(payload),
        rounding: rounding || undefined,
        roundingConsent: rounding ? true : undefined
      })
    } catch (e) {
      setBusy(false)
      // Gangguan jaringan: kunci disimpan agar percobaan ulang bersifat idempoten.
      if (e.code !== 'timeout' && e.code !== 'offline' && e.code !== 'cgs_unavailable') clearRequestKey()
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
      if (e.code === 'trakteer_inline_checkout_unavailable' || e.code === 'trakteer_checkout_unavailable' || e.code === 'checkout_unavailable') {
        await loadMethods({ silent: true })
        return cardEnded(`Metode ${selectedLabel()} belum bisa menampilkan instruksi pembayaran. Silakan pilih metode lain dari daftar terbaru.`)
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
    pending = {
      id: res.attempt_id,
      amount: Number(res.amount || amount),
      requested: Number(amount) || Number(res.amount) || 0,
      method: method || methodId,
      qr: qrOf(res),
      checkoutUrl: typeof res.checkout_url === 'string' ? res.checkout_url : '',
      expiresAt: typeof res.expires_at === 'string' ? res.expires_at : null
    }
    writePending({ ...pending, at: Date.now() })
    clearRequestKey()
    // Selama upaya berjalan, tombol utama menjadi "Lanjutkan pembayaran".
    updatePayLabel()

    if (res.status === 'PAID') {
      // Nominal dibaca SEBELUM clearPending() mengosongkan `pending`.
      const paidAmount = Number(res.amount || pending.amount) || 0
      void notifyInfaqPaid({ id: res.attempt_id, amount: paidAmount })
      clearPending()
      cardPaid(paidAmount)
      load(true)
      return
    }
    // Pembulatan hanya boleh setelah nominal akhirnya jelas (QR belum ditampilkan sebelum ini).
    if (res.amount && Number(res.amount) !== Number(amount)) {
      const lanjut = await confirmDialog(`Nominal akhir dari penyedia: ${rupiah(res.amount)}. Lanjutkan ke pembayaran?`, { ok: 'Lanjut bayar' })
      if (!lanjut) {
        clearPending()
        return
      }
    }
    // Instruksi utama: QRIS tampil sebagai popup dari bawah. Halaman CGS hanya bila tidak ada QR.
    if (pending.qr) {
      void openPaySheet()
      await pollAttempt(pending.id, { interval: 4000, total: 10 * 60 * 1000 })
      return
    }
    if (pending.checkoutUrl) {
      cardPayPage({ amount: pending.amount, url: pending.checkoutUrl })
      await pollAttempt(pending.id, { interval: 5000, total: 10 * 60 * 1000 })
      return
    }
    cardPreparing()
    await pollAttempt(res.attempt_id, { autoOpen: true, interval: 2500, total: 60_000 })
  }

  /** Upaya tersimpan masih mewakili niat formulir saat ini (nominal awal & metode)? */
  function matchesPending(amount, method) {
    if (!pending) return false
    const asked = Number(pending.requested || pending.amount) || 0
    if (asked !== Number(amount)) return false
    return !pending.method || !method || pending.method === method
  }

  /** Tinggalkan upaya berjalan (mis. pengguna berganti metode) tanpa layar "belum selesai". */
  function abandonPending() {
    if (!pending) return
    clearPending()
    toast('Upaya sebelumnya dibatalkan. Pembayaran yang sudah terlanjur dilakukan tetap tercatat.')
  }

  function clearPending() {
    // Tutup popup tanpa memunculkan kartu "belum selesai" (pembayaran sudah berakhir).
    pending = null
    quietClose = true
    closePaySheet()
    quietStatus = true
    closeStatusSheet()
    quietStatus = false
    quietClose = false
    pollToken++
    writePending(null)
    updatePayLabel()
  }

  /** Halaman penuh — CGS menolak iframe; di aplikasi dipakai Custom Tab (bukan WebView sematan). */
  async function openCheckout(url) {
    // Hanya URL CGS yang sudah lolos validasi server yang boleh dibuka.
    if (!/^https:\/\//.test(String(url || ''))) return
    if (!Capacitor.isNativePlatform()) {
      // Web/PWA/TWA: buka tab baru (di TWA menjadi Custom Tab) supaya aplikasi tidak berpindah
      // ke domain checkout. Bila peramban memblokir popup, pengguna memakai tautan di lembar status.
      const opened = window.open(url, '_blank', 'noopener,noreferrer')
      if (opened) {
        if (pending?.id) cardWaiting()
        return
      }
      showManualCheckout(url)
      return
    }
    if (await openExternal(url)) return cardWaiting()
    // Custom Tab gagal dibuka: jangan memindahkan WebView aplikasi, beri tautan yang bisa diketuk.
    showManualCheckout(url)
  }

  /** Tautan checkout yang bisa diketuk sendiri (Custom Tab / tab baru gagal dibuka otomatis). */
  function showManualCheckout(url) {
    payStatusSheet({
      title: 'Halaman pembayaran',
      html: `<p class="pay-status-label">${icon('info')}Tautan manual</p>
        <p class="pay-status-text">Halaman pembayaran tidak dapat dibuka otomatis. Ketuk tombol di bawah untuk melanjutkan.</p>`,
      actions: `<a class="btn btn-primary btn-block" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${icon('gift')}Buka halaman pembayaran</a>
        <button type="button" class="btn btn-block" data-ps-cancel>${icon('close')}Tutup</button>`
    })
  }

  /**
   * Tanyakan status ke server aplikasi sampai lunas/berakhir. PAID hanya berasal dari callback
   * bertanda tangan CGS, bukan dari halaman penyedia.
   */
  async function pollAttempt(id, { autoOpen = false, interval = 4000, total = 10 * 60 * 1000, sync = false } = {}) {
    const token = ++pollToken
    // Sinkronisasi ke penyedia hanya pada permintaan pertama agar tidak membanjiri CGS.
    let firstSync = sync
    const deadline = Date.now() + total
    let opened = !autoOpen
    while (alive && pending?.id === id && token === pollToken) {
      await sleep(interval)
      if (!alive || pending?.id !== id || token !== pollToken) return
      let s = null
      try {
        s = await getCgsInfaqStatus(id, { sync: firstSync })
      } catch {}
      firstSync = false
      if (!alive || pending?.id !== id || token !== pollToken) return
      if (s) {
        if (s.status === 'PAID') {
          const amount = Number(s.amount || pending.amount)
          void notifyInfaqPaid({ id, amount })
          clearPending()
          cardPaid(amount)
          return load(true)
        }
        if (s.status === 'EXPIRED' || s.status === 'FAILED') {
          clearPending()
          cardEnded('Pembayaran kedaluwarsa atau dibatalkan penyedia.')
          return load(true)
        }
        const qr = qrOf(s)
        if (qr && !pending?.qr) {
          // Instruksi QR menyusul setelah 202: tampilkan tanpa meninggalkan halaman.
          pending = { ...pending, id, qr, expiresAt: s.expires_at || pending?.expiresAt || null }
          writePending({ ...pending, at: Date.now() })
          void openPaySheet()
        } else if (!opened && !qr && s.checkout_url) {
          // Metode tanpa QR: tawarkan halaman pembayaran CGS, jangan memindahkan pengguna paksa.
          opened = true
          pending = { ...pending, id, checkoutUrl: s.checkout_url, expiresAt: s.expires_at || pending?.expiresAt || null }
          writePending({ ...pending, at: Date.now() })
          cardPayPage({ amount: pending.amount, url: s.checkout_url })
        }
      }
      // Batas waktu QR ikut diperbarui agar tidak terlihat "beku".
      const expiryEl = paySheet?.el?.querySelector('[data-qr-expiry]')
      if (pending?.qr && expiryEl) expiryEl.textContent = expiryText(pending.expiresAt)
      if (Date.now() > deadline) {
        // Biarkan instruksi QR tetap terlihat; hanya perbarui bila memang belum ada instruksi.
        if (!pending?.qr) cardWaiting()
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
      const sig = data.doa.map((r) => `${r.at}:${r.message.length}:${r.message.slice(0, 12)}`).join('|')
      if (doaSig !== null && sig === doaSig) return
      doaSig = sig
      const card = (r, i, dup = false) =>
        `<article class="doa-item${dup ? ' doa-dup' : ''}${markNew && r.at > 0 && r.at === latest ? ' is-new' : ''}" style="--i:${Math.min(i, 6)}"${dup ? ' aria-hidden="true"' : ''}><blockquote class="doa-msg">${esc(r.message)}</blockquote><small class="doa-meta">Hamba Allah · ${formatDateTime(r.at)}</small></article>`
      const cards = data.doa.map((r, i) => card(r, i)).join('')
      // Bergulir: dua salinan konten dalam satu lintasan, animasi CSS -50% = lingkaran tanpa jeda.
      const marquee = data.doa.length >= 3
      doaEl.innerHTML = data.doa.length
        ? marquee
          ? `<div class="doa-marquee" data-marquee tabindex="0" role="group" aria-label="Papan doa dan ucapan, bergulir otomatis. Ketuk untuk menjeda."><div class="doa-track" data-track style="--doa-dur:${Math.min(180, Math.max(26, data.doa.length * 7))}s">${cards}${data.doa.map((r, i) => card(r, i, true)).join('')}</div></div>`
          : `<ul class="doa-list" aria-label="Doa & ucapan">${data.doa.map((r, i) => `<li class="doa-item${markNew && r.at > 0 && r.at === latest ? ' is-new' : ''}" style="--i:${Math.min(i, 6)}"><blockquote class="doa-msg">${esc(r.message)}</blockquote><small class="doa-meta">Hamba Allah · ${formatDateTime(r.at)}</small></li>`).join('')}</ul>`
        : `<div class="infaq-empty">${icon('heart')}<p>Belum ada doa yang dibagikan.<br />Tulis doa atau pesan Anda di formulir infaq — ia akan tampil di sini tanpa nama & nominal.</p></div>`
      if (doaHintEl) doaHintEl.hidden = !marquee
    } catch {
      if (!alive) return
      // Paksa render ulang pada percobaan berikutnya (isi papan belum berubah, tampilan gagal).
      doaSig = ''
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
      updatePayLabel()
      return
    }
    if (t.closest('[data-method-open]')) return openMethodSheet()
    if (t.closest('[data-akad-open]')) return openAkad()
    if (t.closest('[data-akad-reset]')) {
      setAkadConsent(false)
      renderAkadStatus()
      toast('Persetujuan dibatalkan. Akad akan tampil lagi saat Anda berinfaq.')
      return
    }
    if (t.closest('[data-qr-download]')) {
      void downloadQris(t.closest('[data-qr-download]'))
      return
    }
    if (t.closest('[data-methods-retry]')) {
      methodsDownText.textContent = 'Membaca ulang daftar metode…'
      return loadMethods()
    }
    if (t.closest('[data-reload]')) {
      doaSig = ''
      doaEl.innerHTML = skeleton(3)
      return load(true)
    }
    // Papan doa bergulir: ketuk untuk menjeda, ketuk lagi untuk melanjutkan.
    const marquee = t.closest('[data-marquee]')
    if (marquee) {
      const paused = marquee.classList.toggle('is-paused')
      marquee.setAttribute('aria-label', `Papan doa dan ucapan${paused ? ', dijeda' : ', bergulir otomatis'}. Ketuk untuk ${paused ? 'melanjutkan' : 'menjeda'}.`)
      if (doaHintEl) doaHintEl.textContent = paused ? 'Gulir dijeda. Ketuk papan doa untuk melanjutkan.' : 'Ketuk papan doa untuk menjeda atau melanjutkan gulir.'
    }
  })
  page.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return
    const marquee = e.target instanceof Element ? e.target.closest('[data-marquee]') : null
    if (!marquee) return
    e.preventDefault()
    marquee.click()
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
    if (!pending) return
    // Kembali dari aplikasi bank: buka lagi popup instruksinya, jangan menutup popup yang masih terbuka.
    if (!paySheet && !statusSheet) reopenPending()
    void pollAttempt(pending.id, { interval: 1500, total: 60_000 })
  }
  document.addEventListener('visibilitychange', onVisible)

  renderAkadStatus()
  load()
  void loadMethods()
  // Notifikasi "infaq diterima" mengetuk ke sini: /infaq?papan=1 → Papan Kebaikan (doa & ucapan
  // para donatur) langsung terlihat. Tetap tanpa login: tidak ada identitas yang dibuka.
  if (new URLSearchParams(location.search).get('papan')) revealDoaBoard()
  if (resume) {
    const same = saved && saved.id === resume
    pending = {
      id: resume,
      amount: same ? Number(saved.amount) || null : null,
      requested: same ? Number(saved.requested || saved.amount) || null : null,
      method: same && typeof saved.method === 'string' ? saved.method : '',
      qr: same && typeof saved.qr === 'string' ? saved.qr : '',
      checkoutUrl: same && typeof saved.checkoutUrl === 'string' ? saved.checkoutUrl : '',
      expiresAt: same && typeof saved.expiresAt === 'string' ? saved.expiresAt : null
    }
    // Upaya yang belum selesai: popup instruksinya dibuka lagi (tanpa kartu di halaman).
    if (fromUrl) reopenPending()
    else updatePayLabel()
    void pollAttempt(resume, { interval: 2500, total: 10 * 60 * 1000 })
  }

  /**
   * Bawa Papan Kebaikan ke layar setelah ketukan notifikasi. Papan dirender ulang beberapa kali
   * (memuat → isi), jadi gulir diulang sekali lagi setelah data pertama masuk.
   */
  function revealDoaBoard() {
    const scroll = (flash) => {
      if (!alive || !doaBoardEl) return
      doaBoardEl.scrollIntoView({ block: 'start', behavior: 'smooth' })
      if (!flash) return
      doaBoardEl.classList.add('doa-flash')
      setTimeout(() => doaBoardEl && doaBoardEl.classList.remove('doa-flash'), 1600)
    }
    scroll(true)
    setTimeout(() => scroll(false), 900)
  }

  return () => {
    alive = false
    sheet && sheet.close()
    closeStatusSheet()
    closePaySheet()
    document.removeEventListener('visibilitychange', onVisible)
  }
}
