// Ajakan memasang aplikasi Android di Play Store — KHUSUS peramban web.
//
// Muncul dari bawah layar (kartu sendiri, bukan embed/iframe Play) satu kali tiap menit, tampil
// beberapa detik, lalu turun lagi. Tidak pernah muncul di dalam APK Capacitor, di aplikasi yang
// dibuka dari Play (TWA), atau di PWA yang sudah dipasang — pengguna di sana sudah memakai
// aplikasinya.
//
// Aturan kesopanan yang dipertahankan: tidak muncul saat lembar (popup) sedang terbuka — penting
// agar tidak menutupi formulir/instruksi pembayaran infaq — dan tidak muncul saat tab tidak aktif.
import { APP } from '../config.js'
import { icon } from './icons.js'
import { isNativePlatform } from '../services/platform.js'

/** Irama kemunculan: sekali tiap menit. */
export const PLAY_CTA_EVERY_MS = 60_000
/** Lama kartu bertahan sebelum turun sendiri (bisa muncul lagi pada menit berikutnya). */
export const PLAY_CTA_VISIBLE_MS = 12_000
/** Jeda setelah pengguna menutupnya sendiri, supaya tidak terasa memaksa. */
export const PLAY_CTA_SNOOZE_MS = 10 * 60_000
const SNOOZE_KEY = 'quranku:play-cta-snooze'
const CTA_ID = 'play-cta'

/**
 * Hanya peramban biasa yang ditawari. `twa` = aplikasi dibuka dari Play Store (referrer
 * `android-app://`), `standalone` = PWA sudah dipasang.
 */
export function playCtaEligible({ native = false, twa = false, standalone = false } = {}) {
  return !native && !twa && !standalone
}

/** Aplikasi ini dibuka sebagai TWA (hasil pasang dari Play Store)? */
export function isPlayWrapper(referrer = typeof document !== 'undefined' ? document.referrer : '') {
  return /^android-app:\/\//i.test(String(referrer || ''))
}

const isStandaloneMode = () => {
  try {
    return typeof matchMedia === 'function' && matchMedia('(display-mode: standalone)').matches
  } catch {
    return false
  }
}

function snoozedUntil() {
  try {
    return Number(sessionStorage.getItem(SNOOZE_KEY) || 0)
  } catch {
    return 0
  }
}

function snooze(ms) {
  try {
    sessionStorage.setItem(SNOOZE_KEY, String(Date.now() + ms))
  } catch {}
}

function markup() {
  return `
    <div class="play-cta-card">
      <span class="play-cta-badge" aria-hidden="true">${icon('download')}</span>
      <div class="play-cta-text">
        <strong>QuranKu untuk Android</strong>
        <p>Aplikasi resmi di Play Store — pasang sekali, buka dari layar utama.</p>
      </div>
      <a class="play-cta-open" href="${APP.playStoreUrl}" target="_blank" rel="noopener noreferrer" data-play-cta-open>Play Store</a>
      <button type="button" class="play-cta-close" data-play-cta-close aria-label="Tutup ajakan Play Store">${icon('close')}</button>
    </div>`
}

/**
 * Pasang ajakan Play Store. Mengembalikan pemegang kendali (`show`/`hide`/`stop`) atau `null`
 * bila lingkungannya tidak memenuhi syarat (APK, TWA, PWA terpasang, tanpa DOM).
 * @param {{every?:number, visibleFor?:number, snoozeFor?:number}} [options]
 */
export function initPlayCta(options = {}) {
  const every = Number(options.every) > 0 ? Number(options.every) : PLAY_CTA_EVERY_MS
  const visibleFor = Number(options.visibleFor) > 0 ? Number(options.visibleFor) : PLAY_CTA_VISIBLE_MS
  const snoozeFor = Number(options.snoozeFor) >= 0 ? Number(options.snoozeFor) : PLAY_CTA_SNOOZE_MS
  if (typeof document === 'undefined' || !document.body) return null
  if (!playCtaEligible({ native: isNativePlatform(), twa: isPlayWrapper(), standalone: isStandaloneMode() })) return null

  let card = null
  let hideTimer = 0

  const busy = () => document.body.classList.contains('sheet-open') || document.visibilityState === 'hidden'

  const hide = () => {
    clearTimeout(hideTimer)
    if (card) card.classList.remove('show')
  }

  const mount = () => {
    if (card && card.isConnected) return card
    card = document.createElement('aside')
    card.id = CTA_ID
    card.className = 'play-cta'
    card.setAttribute('role', 'complementary')
    card.setAttribute('aria-label', 'Ajakan memasang aplikasi Android di Play Store')
    card.innerHTML = markup()
    card.querySelector('[data-play-cta-close]').addEventListener('click', () => {
      hide()
      snooze(snoozeFor)
    })
    card.querySelector('[data-play-cta-open]').addEventListener('click', () => {
      // Pengguna sudah menuju Play: jangan diganggu lagi selama sesi ini.
      snooze(snoozeFor * 6)
      hide()
    })
    document.body.appendChild(card)
    return card
  }

  const show = () => {
    if (snoozedUntil() > Date.now() || busy()) return false
    const el = mount()
    // Dua bingkai agar transisi `translateY` benar-benar berjalan dari posisi tersembunyi.
    requestAnimationFrame(() => el.classList.add('show'))
    clearTimeout(hideTimer)
    if (visibleFor > 0) hideTimer = setTimeout(hide, visibleFor)
    return true
  }

  const stop = () => {
    clearInterval(timer)
    hide()
    card && card.remove()
    card = null
  }

  const timer = setInterval(show, every)
  return { show, hide, stop, get visible() { return Boolean(card && card.classList.contains('show')) } }
}

/** Muat otomatis saat aplikasi dibuka (dipanggil dari app.js). */
export function startPlayCta() {
  try {
    return initPlayCta()
  } catch {
    return null
  }
}
