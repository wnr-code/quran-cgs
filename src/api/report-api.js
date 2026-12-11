import { Capacitor } from '@capacitor/core'
import { APP } from '../config.js'
import { cgsEndpoint } from './cgs-infaq-api.js'

const TYPES = new Set(['bug', 'error', 'crash', 'feature_request', 'security', 'performance', 'other'])

function requestKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/**
 * Kirim laporan yang diprakarsai pengguna melalui Worker QuranKu.
 * Rahasia relay hanya berada di Worker, tidak pernah dikirim dari aplikasi.
 */
export async function submitReport({ type = 'bug', title, description, metadata = {}, clientRequestKey = requestKey() }) {
  const normalizedType = String(type).trim().toLowerCase()
  if (!TYPES.has(normalizedType)) throw Object.assign(new Error('invalid_type'), { code: 'invalid_type' })

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 15_000)
  try {
    const response = await fetch(cgsEndpoint('/api/report'), {
      method: 'POST',
      signal: controller.signal,
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: normalizedType,
        title,
        description,
        client_request_key: clientRequestKey,
        app_version: APP.version,
        platform: Capacitor.isNativePlatform() ? Capacitor.getPlatform() : 'web',
        metadata
      })
    })
    const contentType = response.headers.get('content-type') || ''
    const result = contentType.includes('json') ? await response.json() : null
    if (!result || typeof result !== 'object') {
      throw Object.assign(new Error('unavailable'), { code: 'unavailable', status: response.status })
    }
    if (!response.ok || result.ok !== true) {
      throw Object.assign(new Error(result.error || 'error'), {
        code: result.error || 'error',
        status: response.status
      })
    }
    return result
  } catch (error) {
    if (error?.code) throw error
    const timedOut = error?.name === 'AbortError'
    throw Object.assign(new Error(timedOut ? 'timeout' : 'offline'), {
      code: timedOut ? 'timeout' : 'offline',
      status: 0
    })
  } finally {
    clearTimeout(timer)
  }
}
