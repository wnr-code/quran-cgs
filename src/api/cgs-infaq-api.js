// Klien pembayaran infaq lewat CGS Pay (/api/cgs/*). Tidak ada kunci pembayaran di peramban:
// API key & whSecret hanya ada di Worker. Nominal, pesan, dan kunci idempotensi lokal dikirim ke
// server aplikasi sendiri, lalu server yang berbicara ke CGS.
import { Capacitor } from '@capacitor/core'
import { APP } from '../config.js'

/** Di WebView Capacitor, alamat relatif tidak boleh dipakai — pakai origin resmi aplikasi. */
export const cgsEndpoint = (path) => new URL(path, Capacitor.isNativePlatform() ? APP.origin : location.origin).href

async function request(path, { method = 'GET', body, timeout = 25000 } = {}) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeout)
  try {
    const res = await fetch(cgsEndpoint(path), {
      method,
      signal: ctrl.signal,
      headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined
    })
    const type = res.headers.get('content-type') || ''
    const json = type.includes('json') ? await res.json() : null
    if (!json || typeof json !== 'object') throw Object.assign(new Error('unavailable'), { code: 'unavailable', status: res.status })
    if (!res.ok || json.ok !== true) throw Object.assign(new Error(json.error || 'error'), { code: json.error || 'error', status: res.status, data: json })
    return json
  } catch (e) {
    if (e && e.code) throw e
    const aborted = e && e.name === 'AbortError'
    throw Object.assign(new Error(aborted ? 'timeout' : 'offline'), { code: aborted ? 'timeout' : 'offline', status: 0 })
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Daftar metode pembayaran aktif dari CGS (lewat server sendiri). ID metode TIDAK boleh
 * dikarang/dikunci di aplikasi — daftar ini sumbernya.
 * @returns {Promise<{available:boolean, methods:Array<{id:string,label:string,description:string,group:string,min:number|null,max:number|null}>}>}
 */
export function getCgsMethods() {
  return request('/api/cgs/methods', { timeout: 12000 }).catch(() => ({ ok: true, available: false, methods: [] }))
}

/**
 * Buat upaya pembayaran infaq.
 * @param {{amount:number, paymentMethod:string, name?:string, message?:string, phone?:string, cashtag?:string, clientRequestKey:string, rounding?:'up', roundingConsent?:boolean}} p
 */
export const createCgsInfaq = ({ amount, paymentMethod, name = '', message = '', phone = '', cashtag = '', clientRequestKey, rounding, roundingConsent }) =>
  request('/api/cgs/infaq/create', {
    method: 'POST',
    body: {
      amount,
      payment_method: paymentMethod,
      name,
      message,
      client_request_key: clientRequestKey,
      ...(phone ? { phone } : {}),
      ...(cashtag ? { cashtag } : {}),
      ...(rounding ? { rounding, rounding_consent: roundingConsent === true } : {})
    }
  })

/**
 * QR inline dari respons create/status. Bila ada, pembayaran dilakukan di halaman QuranKu;
 * `checkout_url` hanya cadangan untuk metode tanpa QR (handoff gateway).
 */
export const qrOf = (res) => (typeof res?.qr === 'string' && res.qr.length >= 8 ? res.qr : '')

/** Status upaya pembayaran (tanpa rahasia, tanpa nama/pesan). */
// `sync: true` = permintaan eksplisit (tombol "Periksa status"): server ikut menanyakan status ke
// CGS Pay sehingga pembayaran yang callback-nya tertahan tetap bisa dikenali lunas.
export const getCgsInfaqStatus = (attemptId, { sync = false } = {}) =>
  request(`/api/cgs/infaq/status?attempt_id=${encodeURIComponent(attemptId)}${sync ? '&sync=1' : ''}`, { timeout: 12000 })

/** ID upaya yang dikembalikan halaman pembayaran lewat return_url (?cgs_attempt=<32 hex>). */
export function cgsAttemptFromUrl(href = location.href) {
  try {
    const id = new URL(href).searchParams.get('cgs_attempt') || ''
    return /^[a-f0-9]{32}$/.test(id) ? id : ''
  } catch {
    return ''
  }
}

/** Buang ?cgs_attempt= dari address bar setelah statusnya terbaca. */
export function clearCgsAttemptFromUrl() {
  try {
    const url = new URL(location.href)
    if (!url.searchParams.has('cgs_attempt')) return
    url.searchParams.delete('cgs_attempt')
    history.replaceState(history.state, '', url.pathname + url.search + url.hash)
  } catch {}
}
