#!/usr/bin/env node
// Isi teks doa untuk kategori "katalog judul" di src/data/doa-nu-extra.json.
//
// Sumber: koleksi NU di CDN Quran Edge —
//   https://cdn.v1.quran.cgs.my.id/NU/online/doa/index.json
//   https://cdn.v1.quran.cgs.my.id/NU/online/doa/<kategori>.json
// Setiap berkas kategori berisi `sections[]` dengan `name` (judul bagian) dan `prayers[]`
// (arabic + translation). Judul bagian di sana berasal dari daftar quran.nu.or.id yang sama
// dengan judul item di aplikasi, jadi pencocokan dilakukan judul-ke-judul.
//
// Pemakaian:
//   node scripts/doa-extra-fill.mjs              # hitung saja (stdout, tanpa menulis berkas)
//   node scripts/doa-extra-fill.mjs --report     # tulis docs/DOA-EXTRA-REPORT.md saja
//   node scripts/doa-extra-fill.mjs --write      # tulis doa-nu-extra.json + laporan
//   NU_CDN=https://.../index.json node scripts/doa-extra-fill.mjs
//
// PENTING: server menandai koleksi ini "disusun AI, belum diverifikasi manusia"
// (`status: belum_diverifikasi`, `sumber_penyusunan: AI`). Skrip tidak mengarang teks: Arab dan
// terjemahan adalah kutipan apa adanya dari berkas CDN, dan setiap item mencatat sumber +
// status verifikasi itu. Latin tidak tersedia di sumber, jadi dibiarkan kosong (tidak dikarang).
import { readFileSync, writeFileSync } from 'node:fs'

const INDEX_URL = process.env.NU_CDN || 'https://cdn.v1.quran.cgs.my.id/NU/online/doa/index.json'
const EXTRA = 'src/data/doa-nu-extra.json'
const REPORT = 'docs/DOA-EXTRA-REPORT.md'
const write = process.argv.includes('--write') // tulis data + laporan
const report = write || process.argv.includes('--report') // tulis laporan saja

const norm = (s) =>
  String(s || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[’'`"“”]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

const words = (s) => new Set(norm(s).split(' ').filter((w) => w.length > 2))
const overlap = (a, b) => {
  const wa = words(a)
  const wb = words(b)
  if (!wa.size || !wb.size) return 0
  let same = 0
  for (const w of wa) if (wb.has(w)) same++
  return same / Math.max(wa.size, wb.size)
}

const clean = (s) => String(s ?? '').replace(/[ \t]+\n/g, '\n').trim()

async function getJSON(url) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { headers: { accept: 'application/json' } })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return await res.json()
    } catch (error) {
      if (attempt === 3) throw new Error(`${url} → ${error.message}`)
      await new Promise((r) => setTimeout(r, 800 * attempt))
    }
  }
}

/** Pilih bagian yang paling cocok dengan judul item; tolak bila tidak jelas. */
function pickSection(item, sections, used) {
  const free = sections.filter((s) => !used.has(s.id))
  const target = norm(item.title)
  const exact = free.find((s) => norm(s.name) === target)
  if (exact) return { section: exact, how: 'judul sama' }
  const alias = ALIAS[item.id]
  if (alias) {
    const mapped = free.find((s) => norm(s.name) === norm(alias))
    if (mapped) return { section: mapped, how: 'padanan ditetapkan manual' }
  }
  const key = norm(item.id)
  const byId = free.find((s) => norm(s.id).replace(/^bagian /, '') === key)
  if (byId) return { section: byId, how: 'id sama' }
  const scored = free.map((s) => ({ s, score: overlap(item.title, s.name) })).sort((a, b) => b.score - a.score)
  if (scored[0] && scored[0].score >= 0.6 && (!scored[1] || scored[0].score - scored[1].score >= 0.2)) {
    return { section: scored[0].s, how: `mirip (${scored[0].score.toFixed(2)})` }
  }
  return { section: null, near: scored.slice(0, 3).map((x) => `${x.s.name} (${x.score.toFixed(2)})`).join(' / ') }
}

// Judul di katalog kadang berbeda tipis dari nama bagian di sumber. Pemetaan ini hanya
// dipakai bila kesetaraannya sudah dipastikan manusia (mis. dicek di halaman quran.nu.or.id).
const ALIAS = {
  // “Doa Mohon Keluarga Berkah” = bagian “Mohon Rumah Tangga Berkah”
  // (quran.nu.or.id/doa/doa-pernikahan-rumah-tangga/mohon-rumah-tangga-berkah).
  'doa-mohon-keluarga-berkah': 'Mohon Rumah Tangga Berkah'
}

const SUMBER_NOTE = 'Sumber teks: koleksi NU Quran Edge (disusun AI, belum diverifikasi manusia) — rujukan NU Online.'
const LATIN_NOTE = 'Latin tidak tersedia di sumber; bacalah dari tulisan Arab.'

async function main() {
  const file = JSON.parse(readFileSync(EXTRA, 'utf8'))
  const index = await getJSON(INDEX_URL)
  const files = new Map((index.items || []).map((row) => [row.slug, row]))
  const base = INDEX_URL.replace(/[^/]+$/, '')

  const filled = []
  const already = []
  const unmatched = []
  const failed = []
  let changed = 0
  let links = 0

  for (const cat of file.categories) {
    const items = cat.items || []
    const pending = items.filter((item) => !(Array.isArray(item.parts) && item.parts.length))
    if (!items.length) continue
    if (!pending.length) already.push(cat.name)
    const meta = files.get(cat.slug)
    if (!meta) {
      failed.push({ cat: cat.name, reason: `kategori ${cat.slug} tidak ada di index CDN` })
      continue
    }
    let data
    try {
      data = await getJSON(`${base}${meta.file}`)
    } catch (error) {
      failed.push({ cat: cat.name, reason: error.message })
      continue
    }
    const sections = Array.isArray(data?.sections) ? data.sections : []
    const used = new Set()
    // Semua item dicocokkan, termasuk yang sudah berisi teks, agar tautan sumbernya bisa
    // diarahkan ke halaman doa yang tepat. Teks yang sudah ada tidak ditimpa.
    for (const item of items) {
      const hasText = Array.isArray(item.parts) && item.parts.length > 0
      const pick = pickSection(item, sections, used)
      if (!pick.section) {
        if (!hasText) unmatched.push({ cat: cat.name, title: item.title, near: pick.near })
        continue
      }
      used.add(pick.section.id)
      // Bagian memakai id `bagian-<slug resmi quran.nu.or.id>`; slug itu tautan halamannya.
      const sectionSlug = String(pick.section.id).replace(/^bagian-/, '')
      const deepLink = `${cat.sourceUrl}/${sectionSlug}`
      if (item.sourceUrl !== deepLink) {
        item.sourceUrl = deepLink
        links++
      }
      if (hasText) continue
      const bacaan = (pick.section.prayers || [])
        .map((p) => ({ ar: clean(p.arabic), latin: clean(p.latin), arti: clean(p.translation) }))
        .filter((p) => p.ar && p.arti)
      if (!bacaan.length) {
        unmatched.push({ cat: cat.name, title: item.title, near: `${pick.section.name} (tanpa teks)` })
        continue
      }
      item.parts = bacaan
      item.note = `${SUMBER_NOTE} Bagian “${pick.section.name}”.${bacaan.every((p) => !p.latin) ? ' ' + LATIN_NOTE : ''}`
      filled.push({ cat: cat.name, title: item.title, from: pick.section.name, how: pick.how, n: bacaan.length, id: pick.section.id })
      changed++
    }
  }

  const lines = [
    '# Laporan pengisian teks doa (kategori katalog)',
    '',
    `Sumber: ${base} · ${new Date().toISOString().slice(0, 10)}`,
    `Berkas: ${files.size} kategori · ${index.jumlah_bacaan ?? '?'} bacaan · status indeks: ${index.status || '-'}`,
    '',
    '> Server menandai koleksi ini **disusun AI dan belum diverifikasi manusia**',
    '> (`status: belum_diverifikasi`). Teks di bawah adalah kutipan apa adanya dari berkas CDN;',
    '> skrip ini tidak mengarang teks. Periksa kembali sebelum dipakai untuk ibadah.',
    '',
    `## Terisi: **${filled.length}**`,
    '',
    `Tautan sumber diarahkan ke halaman doa yang tepat: **${links}** item diperbarui.`,
    ''
  ]
  for (const r of filled) lines.push(`- ${r.cat} → ${r.title} ← “${r.from}” · ${r.n} bacaan · ${r.how}`)
  lines.push('', `## Sudah berisi teks sebelumnya: ${already.length ? already.join(', ') : '-'}`, '')
  lines.push(`## Belum ada padanan bagian: **${unmatched.length}**`, '')
  for (const r of unmatched) lines.push(`- ${r.cat} → ${r.title} · bagian terdekat: ${r.near || '-'}`)
  if (failed.length) {
    lines.push('', `## Gagal diambil: **${failed.length}**`, '')
    for (const r of failed) lines.push(`- ${r.cat} · ${r.reason}`)
  }
  lines.push('', 'Item yang belum terisi tetap tampil sebagai katalog judul + tautan sumber (perilaku sekarang).')

  if (report) writeFileSync(REPORT, lines.join('\n') + '\n')
  if (write && (changed || links)) writeFileSync(EXTRA, JSON.stringify(file, null, 2) + '\n')

  const summary = { filled: filled.length, unmatched: unmatched.length, failed: failed.length, changed, links, wrote: Boolean(write && changed), report: Boolean(report) }
  console.log(JSON.stringify(summary))
  for (const r of unmatched.slice(0, 20)) console.log(`KOSONG ${r.cat} → ${r.title} (terdekat: ${r.near || '-'})`)
  for (const r of failed.slice(0, 10)) console.log(`GAGAL ${r.cat}: ${r.reason}`)
}

main().catch((error) => {
  console.error(`Gagal: ${error.message}`)
  process.exit(1)
})
