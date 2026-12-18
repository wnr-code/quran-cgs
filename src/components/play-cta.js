// Ajakan memasang aplikasi Android — tampil seperti iklan Play Store, khusus peramban web.
//
// Muncul dari bawah layar (kartu HTML sendiri, bukan embed/iframe) sekali tiap menit. Tombol
// "Pasang" membuka **langsung** halaman aplikasi di aplikasi Play Store pada perangkat Android
// (`intent://` → Play Store, dengan URL web sebagai cadangan), jadi pengguna tinggal menekan
// Pasang di sana. Pemasangan tanpa konfirmasi memang tidak mungkin dari peramban — tidak ada API
// untuk itu — jadi ini jalur terdekat yang tersedia.
//
// Tidak pernah muncul di dalam APK Capacitor, di aplikasi yang dibuka dari Play (TWA), atau di PWA
// yang sudah dipasang.
import { APP } from '../config.js'
import { icon } from './icons.js'
import { isNativePlatform } from '../services/platform.js'

/** Irama kemunculan: sekali tiap 30 detik. */
export const PLAY_CTA_EVERY_MS = 30_000
/** Lama kartu bertahan sebelum turun sendiri. */
export const PLAY_CTA_VISIBLE_MS = 15_000
/** Kemunculan pertama tidak perlu menunggu satu putaran penuh. */
export const PLAY_CTA_FIRST_MS = 5_000
/** Jeda setelah pengguna menutupnya sendiri (sengaja pendek agar iklan tetap terlihat). */
export const PLAY_CTA_SNOOZE_MS = 2 * 60_000
// Kunci versi-baru: jeda panjang dari skrip lama (10/60 menit) tidak boleh ikut memblokir.
const SNOOZE_KEY = 'quranku:play-cta-snooze:v2'
const SNOOZE_MAX_MS = PLAY_CTA_SNOOZE_MS * 6

/**
 * Hanya peramban biasa yang ditawari. `twa` = dibuka dari Play Store (referrer `android-app://`),
 * `standalone` = PWA sudah dipasang.
 */
export function playCtaEligible({ native = false, twa = false, standalone = false } = {}) {
  return !native && !twa && !standalone
}

/**
 * Aplikasi ini dibuka sebagai TWA (hasil pasang dari Play Store)? Hanya TWA **milik aplikasi ini**
 * yang dihitung: peramban dalam aplikasi lain (WhatsApp, Facebook, Instagram, Google) juga memakai
 * referrer `android-app://…`, dan dulu referrer semacam itu membuat ajakan ikut hilang di peramban
 * biasa — penyebab "di web tidak muncul".
 */
export function isPlayWrapper(
  referrer = typeof document !== 'undefined' ? document.referrer : '',
  packageId = APP.packageId
) {
  const paket = /^android-app:\/\/([^/?#]+)/i.exec(String(referrer || '').trim())
  return Boolean(paket) && paket[1].toLowerCase() === String(packageId).toLowerCase()
}

/**
 * Tujuan tombol "Pasang". Di Android: `intent://` yang membuka aplikasi Play Store tepat di halaman
 * aplikasi ini (fallback ke situs Play bila aplikasinya tidak ada). Di tempat lain: URL web biasa.
 */
export function installHref({ android = false, packageId = APP.packageId, playUrl = APP.playStoreUrl } = {}) {
  if (!android) return playUrl
  const target = `intent://details?id=${packageId}#Intent;scheme=market;package=com.android.vending;S.browser_fallback_url=${encodeURIComponent(playUrl)};end`
  return target
}

const isStandaloneMode = () => {
  try {
    return typeof matchMedia === 'function' && matchMedia('(display-mode: standalone)').matches
  } catch {
    return false
  }
}

const isAndroidUa = (ua = typeof navigator !== 'undefined' ? navigator.userAgent : '') => /Android/i.test(String(ua))

/**
 * Keadaan ajakan saat ini — dipakai untuk menjawab "kenapa tidak muncul?". Hasilnya juga
 * ditempel ke `window.playCta.status()` di peramban sehingga bisa diperiksa dari konsol.
 */
export function playCtaStatus() {
  const native = isNativePlatform()
  const twa = isPlayWrapper()
  const standalone = isStandaloneMode()
  const eligible = playCtaEligible({ native, twa, standalone })
  const reason = native
    ? 'sedang berjalan sebagai APK Capacitor (bukan peramban)'
    : twa
      ? 'dibuka dari aplikasi Play Store (TWA)'
      : standalone
        ? 'PWA sudah terpasang (mode standalone)'
        : 'peramban web'
  return {
    native,
    twa,
    standalone,
    eligible,
    reason,
    snoozedForMs: Math.max(0, snoozedUntil() - Date.now()),
    everyMs: PLAY_CTA_EVERY_MS,
    visibleMs: PLAY_CTA_VISIBLE_MS
  }
}

function snoozedUntil() {
  try {
    const sampai = Number(sessionStorage.getItem(SNOOZE_KEY) || 0)
    // Sisa jeda tidak pernah lebih lama dari batas, walau isi penyimpanan diubah dari luar.
    return Math.min(sampai, Date.now() + SNOOZE_MAX_MS)
  } catch {
    return 0
  }
}

function snooze(ms) {
  try {
    sessionStorage.setItem(SNOOZE_KEY, String(Date.now() + ms))
  } catch {}
}

function markup(href, { newTab = true } = {}) {
  // `intent://` (Android) harus dibuka di tab yang sama agar aplikasi Play Store terpicu;
  // tautan web di desktop lebih nyaman di tab baru.
  const linkTarget = newTab ? ' target="_blank" rel="noopener noreferrer"' : ''
  return `
    <div class="play-cta-card">
      <span class="play-cta-sheen" aria-hidden="true"></span>
      <img class="play-cta-icon" src="/icons/icon-192-v2.png" alt="" width="56" height="56" decoding="async" aria-hidden="true" />
      <div class="play-cta-text">
        <p class="play-cta-eyebrow">Gratis di Google Play</p>
        <strong>QuranKu — Al-Qur'an digital</strong>
        <p>Bacaan, murottal, dan pengingat salat dalam satu aplikasi. Tanpa akun, tanpa iklan.</p>
      </div>
      <div class="play-cta-actions">
        <a class="play-cta-open" href="${href}"${linkTarget} data-play-cta-open>${icon('download')}<span>Pasang</span></a>
        <button type="button" class="play-cta-close" data-play-cta-close aria-label="Tutup ajakan Play Store">${icon('close')}</button>
      </div>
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
  let nudgeTimer = 0
  let lastShownAt = 0

  const busy = () => document.body.classList.contains('sheet-open') || document.visibilityState === 'hidden'

  const hide = () => {
    clearTimeout(hideTimer)
    if (card) card.classList.remove('show')
  }

  const mount = () => {
    if (card && card.isConnected) return card
    card = document.createElement('aside')
    card.id = 'play-cta'
    card.className = 'play-cta'
    card.setAttribute('role', 'complementary')
    card.setAttribute('aria-label', 'Ajakan memasang aplikasi QuranKu di Play Store')
    const android = isAndroidUa()
    card.innerHTML = markup(installHref({ android }), { newTab: !android })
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
    lastShownAt = Date.now()
    const el = mount()
    // Dua bingkai agar transisi `translateY` benar-benar berjalan dari posisi tersembunyi.
    requestAnimationFrame(() => el.classList.add('show'))
    clearTimeout(hideTimer)
    if (visibleFor > 0) hideTimer = setTimeout(hide, visibleFor)
    return true
  }

  const stop = () => {
    clearTimeout(firstTimer)
    clearTimeout(nudgeTimer)
    clearInterval(timer)
    document.removeEventListener('visibilitychange', onVisible)
    window.removeEventListener('pageshow', nudge)
    document.removeEventListener('pointerdown', nudge)
    document.removeEventListener('keydown', nudge)
    hide()
    if (card) card.remove()
    card = null
  }

  /**
   * Jangan menunggu satu putaran penuh bila momen 5/30 detik jatuh saat tab tidak aktif, saat popup
   * terbuka, atau saat peramban menunda timer latar belakang: coba lagi begitu tab terlihat atau
   * pengguna menyentuh layar (dibatasi 10 detik sejak tampil terakhir agar tidak terasa mengganggu).
   */
  function nudge() {
    if (document.visibilityState === 'hidden') return
    if (Date.now() - lastShownAt < 10_000) return
    clearTimeout(nudgeTimer)
    nudgeTimer = setTimeout(show, 350)
  }

  function onVisible() {
    if (document.visibilityState === 'visible') nudge()
  }

  const firstTimer = setTimeout(show, PLAY_CTA_FIRST_MS)
  const timer = setInterval(show, every)
  document.addEventListener('visibilitychange', onVisible)
  window.addEventListener('pageshow', nudge)
  document.addEventListener('pointerdown', nudge, { passive: true })
  document.addEventListener('keydown', nudge)
  return {
    show,
    hide,
    stop,
    get visible() {
      return Boolean(card && card.classList.contains('show'))
    }
  }
}

/**
 * Muat otomatis saat aplikasi dibuka (dipanggil dari app.js). `window.playCta` disediakan untuk
 * memeriksa dari konsol: `playCta.status()` menjelaskan kenapa kartu muncul/tidak, `playCta.show()`
 * memaksa tampil sekarang, `playCta.hide()` menutupnya.
 */
export function startPlayCta() {
  let ctl = null
  try {
    ctl = initPlayCta()
  } catch (err) {
    ctl = null
    if (typeof console !== 'undefined') console.warn('[play-cta] gagal dipasang:', err)
  }
  // Satu baris di konsol supaya bisa dipastikan bundel baru benar-benar termuat dan alasan
  // kartu (tidak) muncul langsung terbaca: "playCta.status()".
  if (typeof console !== 'undefined' && console.info) {
    const st = playCtaStatus()
    if (ctl) console.info('[play-cta] aktif — tiap', PLAY_CTA_EVERY_MS / 1000, 'dtk; periksa: playCta.status()')
    else console.info('[play-cta] tidak ditampilkan —', st.reason)
  }
  if (typeof window !== 'undefined') {
    window.playCta = {
      status: playCtaStatus,
      show: () => (ctl ? ctl.show() : (window.playCta.retry(), false)),
      hide: () => ctl && ctl.hide(),
      retry: () => {
        ctl = initPlayCta()
        return Boolean(ctl)
      },
      get visible() {
        return Boolean(ctl && ctl.visible)
      }
    }
  }
  return ctl
}
