// Notifikasi "infaq diterima" setelah status PAID dipastikan webhook bertanda tangan CGS di server.
//
// Satu jalur untuk dua target:
// - APK Android (Capacitor): notifikasi sistem lewat @capacitor/local-notifications (kanal "infaq").
// - Web/PWA: notifikasi sistem lewat Service Worker (butuh izin Notification; sw.js menangani klik).
//
// Izin diminta saat pengguna menekan tombol bayar (`preparePaidNotification`), bukan tiba-tiba.
// Bila izin ditolak atau perangkat tidak mendukung, pesan singkat di dalam aplikasi tetap tampil,
// jadi konfirmasi pembayaran tidak pernah hilang. Kedatangan notifikasi saat aplikasi tertutup
// total memerlukan push server (FCM/Web Push) — di luar cakupan modul ini.
import { isAndroidApp, isNativePlatform } from './platform.js'
import { recordInboxReminder } from './inbox.js'
import { toast } from '../utils/helpers.js'
import { navigate } from '../router.js'
import { paidNoticeId, paidNoticeKey, paidNoticeText } from '../utils/payment-notice.js'

const SEEN_KEY = 'quranku:paid-notified:v1'
const MAX_SEEN = 50
const CHANNEL_ID = 'infaq'
/** Ketukan notifikasi mendarat di Papan Kebaikan (doa & ucapan donatur), bukan puncak halaman. */
const ROUTE = '/infaq?papan=1'
/** Catatan Kotak Masuk memakai halaman infaq biasa. */
const INBOX_ROUTE = '/infaq'

function seenList() {
  try {
    const value = JSON.parse(localStorage.getItem(SEEN_KEY) || '[]')
    return Array.isArray(value) ? value.filter((x) => typeof x === 'string') : []
  } catch {
    return []
  }
}

function markSeen(key) {
  try {
    const list = seenList().filter((x) => x !== key)
    list.push(key)
    localStorage.setItem(SEEN_KEY, JSON.stringify(list.slice(-MAX_SEEN)))
  } catch {}
}

/** Sudah pernah dinotifikasi untuk upaya ini? Dipakai juga untuk menghindari notifikasi ganda. */
export const paidAlreadyNotified = (attemptId) => seenList().includes(paidNoticeKey(attemptId))

async function ensureChannel(LocalNotifications) {
  try {
    await LocalNotifications.createChannel({
      id: CHANNEL_ID,
      name: 'Infaq & pembayaran',
      description: 'Konfirmasi infaq yang sudah dibayar',
      importance: 4,
      visibility: 1,
      vibration: true
    })
  } catch {
    // Kanal sudah ada atau platform mengabaikan — biarkan plugin memakai kanal bawaannya.
  }
}

let tapListener = false

/** Ketukan notifikasi di laci Android → buka Papan Kebaikan di dalam aplikasi (bukan tab baru). */
async function armAndroidTap() {
  if (tapListener || !isAndroidApp()) return
  tapListener = true
  try {
    const { LocalNotifications } = await import('@capacitor/local-notifications')
    await LocalNotifications.addListener('localNotificationActionPerformed', (event) => {
      const route = event && event.notification && event.notification.extra && event.notification.extra.route
      if (typeof route !== 'string' || !route.startsWith('/') || route.startsWith('//')) return
      void navigate(route)
    })
  } catch {
    tapListener = false
  }
}

async function showAndroid(title, body, key) {
  try {
    const { LocalNotifications } = await import('@capacitor/local-notifications')
    await ensureChannel(LocalNotifications)
    void armAndroidTap()
    const perm = await LocalNotifications.checkPermissions().catch(() => ({ display: 'denied' }))
    if (perm.display !== 'granted') return false
    await LocalNotifications.schedule({
      notifications: [
        {
          id: paidNoticeId(key),
          title,
          body,
          channelId: CHANNEL_ID,
          schedule: { at: new Date(Date.now() + 200), allowWhileIdle: true },
          extra: { route: ROUTE },
          autoCancel: true
        }
      ]
    })
    return true
  } catch {
    return false
  }
}

async function showWeb(title, body, key) {
  if (!('Notification' in globalThis) || Notification.permission !== 'granted') return false
  const options = {
    body,
    tag: `infaq:${key}`,
    renotify: true,
    lang: 'id',
    icon: '/icons/icon-192-v2.png',
    badge: '/icons/badge-96-v2.png',
    data: { route: ROUTE, inboxId: `infaq:${key}` }
  }
  try {
    const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : null
    if (reg) await reg.showNotification(title, options)
    else new Notification(title, options)
    return true
  } catch {
    return false
  }
}

/** Minta izin notifikasi saat pengguna memulai pembayaran (harus dari gestur pengguna). */
export async function preparePaidNotification() {
  if (isAndroidApp()) {
    try {
      const { LocalNotifications } = await import('@capacitor/local-notifications')
      await ensureChannel(LocalNotifications)
      void armAndroidTap()
      const current = await LocalNotifications.checkPermissions().catch(() => ({ display: 'prompt' }))
      if (current.display === 'granted') return 'granted'
      const asked = await LocalNotifications.requestPermissions().catch(() => ({ display: 'denied' }))
      return asked.display || 'denied'
    } catch {
      return 'unsupported'
    }
  }
  if (isNativePlatform()) return 'unsupported'
  if (!('Notification' in globalThis)) return 'unsupported'
  if (Notification.permission === 'granted') return 'granted'
  if (Notification.permission === 'denied') return 'denied'
  try {
    return await Notification.requestPermission()
  } catch {
    return 'denied'
  }
}

/**
 * Kabari pengguna bahwa infaqnya sudah lunas. Aman dipanggil berkali-kali:
 * satu upaya bayar hanya menghasilkan satu notifikasi.
 * @param {{id:string, amount?:number}} p
 */
export async function notifyInfaqPaid({ id, amount = 0 } = {}) {
  const key = paidNoticeKey(id)
  if (!key || paidAlreadyNotified(key)) return false
  const { title, body } = paidNoticeText({ amount })
  markSeen(key)
  recordInboxReminder({ id: `infaq:${key}`, title, body, route: INBOX_ROUTE, source: isNativePlatform() ? 'android' : 'web' })
  const shown = isAndroidApp() ? await showAndroid(title, body, key) : isNativePlatform() ? false : await showWeb(title, body, key)
  // Notifikasi sistem tidak selalu bisa tampil (izin ditolak, PWA tanpa Service Worker).
  // Pesan dalam aplikasi memastikan konfirmasi tetap sampai ke pengguna.
  if (!shown) toast(`${title} ${body}`, 6000)
  return shown
}
