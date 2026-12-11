import { pageHeader } from '../components/page-layout.js'
import { submitReport } from '../api/report-api.js'

const TYPES = [
  ['bug', 'Bug / masalah'],
  ['error', 'Kesalahan aplikasi'],
  ['feature_request', 'Usulan fitur'],
  ['performance', 'Aplikasi lambat'],
  ['security', 'Masalah keamanan'],
  ['other', 'Lainnya']
]

export default function reportPage(root) {
  root.innerHTML = `<div class="page report-page">
    ${pageHeader('Laporkan masalah')}
    <section class="card">
      <p class="muted">Laporan dikirim ke tim QuranKu dan dicatat sebagai Issue di GitHub.</p>
      <form class="report-form" data-report-form>
        <label class="field"><span>Kategori</span>
          <select name="type" required>${TYPES.map(([value, label]) => `<option value="${value}">${label}</option>`).join('')}</select>
        </label>
        <label class="field"><span>Judul</span>
          <input name="title" type="text" maxlength="160" required autocomplete="off" placeholder="Ringkas masalahnya" />
        </label>
        <label class="field"><span>Detail</span>
          <textarea name="description" rows="6" maxlength="5000" required placeholder="Apa yang terjadi? Sebutkan langkah untuk mengulanginya bila bisa."></textarea>
        </label>
        <p class="hint">Versi aplikasi, platform, dan halaman yang sedang dibuka ikut disertakan. Jangan cantumkan kata sandi, token, data pribadi, atau isi bacaan/catatan pribadi.</p>
        <label class="switch-row report-consent">
          <input name="consent" type="checkbox" required />
          <span>Saya setuju detail di atas dikirim ke GitHub untuk ditindaklanjuti.</span>
        </label>
        <p class="report-status" data-report-status role="status" aria-live="polite"></p>
        <button type="submit" class="btn btn-primary btn-block" data-report-submit>Kirim laporan</button>
      </form>
    </section>
  </div>`

  const form = root.querySelector('[data-report-form]')
  const status = root.querySelector('[data-report-status]')
  const submit = root.querySelector('[data-report-submit]')
  let clientRequestKey = crypto.randomUUID()

  form.addEventListener('submit', async (event) => {
    event.preventDefault()
    if (!form.reportValidity() || submit.disabled) return

    const data = new FormData(form)
    submit.disabled = true
    status.textContent = 'Mengirim laporan…'
    status.dataset.state = 'pending'

    try {
      const result = await submitReport({
        type: data.get('type'),
        title: data.get('title'),
        description: data.get('description'),
        metadata: { route: location.pathname },
        clientRequestKey
      })
      form.reset()
      clientRequestKey = crypto.randomUUID()
      status.textContent = result.duplicate
        ? 'Laporan ini sudah diterima sebelumnya.'
        : 'Terima kasih. Laporan berhasil dikirim ke repository QuranKu.'
      status.dataset.state = 'success'
    } catch (error) {
      const messages = {
        offline: 'Tidak ada koneksi. Periksa internet lalu coba lagi.',
        timeout: 'Pengiriman terlalu lama. Coba lagi; laporan akan memakai kunci yang sama.',
        rate_limited: 'Batas pengiriman sementara tercapai. Coba lagi nanti.',
        relay_unavailable: 'Layanan laporan sementara tidak dapat dijangkau. Coba lagi nanti.',
        relay_rejected: 'Laporan belum diterima. Coba lagi nanti.',
        invalid_type: 'Kategori laporan tidak valid. Muat ulang halaman lalu coba lagi.'
      }
      status.textContent = messages[error.code] || 'Laporan gagal dikirim. Coba lagi nanti.'
      status.dataset.state = 'error'
    } finally {
      submit.disabled = false
    }
  })
}
