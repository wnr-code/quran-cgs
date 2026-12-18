#!/usr/bin/env node
// Isi teks doa untuk kategori "katalog judul" di src/data/doa-nu-extra.json.
//
// Kategori di doa-nu-extra.json hanya memuat judul + tautan sumber (tanpa teks). Skrip ini
// mengambil teksnya dari API Quran Edge (koleksi NU: /api/nu/doa/{kategori}/{bagian}) dan
// mencocokkan JUDUL bagian dengan judul item di data aplikasi. Kategori dan judul di kedua
// sisi berasal dari daftar quran.nu.or.id yang sama, jadi pencocokan bersifat judul-ke-judul.
//
// Pemakaian:
//   node scripts/doa-extra-fill.mjs              # hitung saja (stdout, tanpa menulis berkas)
//   node scripts/doa-extra-fill.mjs --report     # tulis docs/DOA-EXTRA-REPORT.md saja
//   node scripts/doa-extra-fill.mjs --write      # tulis doa-nu-extra.json + laporan
//   NU_API=https://.../api/nu node scripts/doa-extra-fill.mjs
//
// PENTING: server menandai koleksi ini "disusun AI, belum diverifikasi manusia"
// (status: belum_diverifikasi). Skrip tidak mengarang teks — semua Arab dan terjemahan
// adalah kutipan respons API — dan setiap item mencatat sumber serta status itu.
import { readFileSync, writeFileSync } from 'node:fs'

const BASE = (process.env.NU_API || 'https://v1.quran.cgs.my.id/api/nu').replace(/\/$/, '')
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

const clean = (s) => String(s ?? '').replace(/[ \t]+\n/g, '\n').trim()

async function getJSON(url) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { headers: { accept: 'application/json' } })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return await res.json()
    } catch (error) {
      if (attempt === 3) throw new Error(`${url} → ${error.message}`)
      await new Promise((r) => setTimeout(r, 600 * attempt))
    }
  }
}

/** Pilih bagian yang paling cocok dengan judul item; hanya terima kecocokan yang jelas. */
function pickBagian(title, bagianList, used) {
  const target = norm(title)
  const free = bagianList.filter((b) => !used.has(b.slug))
  const exact = free.find((b) => norm(b.judul) === target)
  if (exact) return exact
  const partial = free.filter((b) => {
    const n = norm(b.judul)
    return n.includes(target) || target.includes(n)
  })
  if (partial.length === 1) return partial[0]
  return null
}

const VERIFIKASI = 'Teks dari koleksi Quran Edge (/api/nu) yang disusun AI dan belum diverifikasi manusia; rujukan asal: NU Online.'

async function main() {
  const file = JSON.parse(readFileSync(EXTRA, 'utf8'))
  const filled = []
  const unmatched = []
  const failed = []
  let changed = 0

  for (const cat of file.categories) {
    const pending = (cat.items || []).filter((item) => !(Array.isArray(item.parts) && item.parts.length))
    if (!pending.length) {
      filled.push({ cat: cat.name, note: 'sudah berisi teks' })
      continue
    }
    let daftar
    try {
      const body = await getJSON(`${BASE}/doa/${cat.slug}`)
      daftar = Array.isArray(body?.bagian) ? body.bagian : []
    } catch (error) {
      failed.push({ cat: cat.name, reason: error.message })
      continue
    }
    const used = new Set()
    for (const item of pending) {
      const bagian = pickBagian(item.title, daftar, used)
      if (!bagian) {
        unmatched.push({ cat: cat.name, title: item.title, near: daftar.filter((b) => !used.has(b.slug)).map((b) => b.judul).slice(0, 3).join(' / ') })
        continue
      }
      let detail
      try {
        detail = await getJSON(`${BASE}/doa/${cat.slug}/${bagian.slug}`)
      } catch (error) {
        failed.push({ cat: cat.name, title: item.title, reason: error.message })
        continue
      }
      const bacaan = (detail?.bagian?.items || [])
        .map((row) => ({ ar: clean(row.arab), latin: clean(row.latin), arti: clean(row.terjemahan) }))
        .filter((row) => row.ar && row.arti)
      if (!bacaan.length) {
        unmatched.push({ cat: cat.name, title: item.title, near: `${bagian.judul} (tanpa teks)` })
        continue
      }
      used.add(bagian.slug)
      item.parts = bacaan.map((row) => (row.latin ? row : { ar: row.ar, latin: '', arti: row.arti }))
      item.sourceUrl = `https://quran.nu.or.id/doa/${cat.slug}/${bagian.slug}`
      item.note = `Sumber teks: ${VERIFIKASI} Bagian “${bagian.judul}”.`
      filled.push({ cat: cat.name, title: item.title, from: bagian.judul, n: bacaan.length })
      changed++
      await new Promise((r) => setTimeout(r, 120))
    }
  }

  const lines = [
    '# Laporan pengisian teks doa (kategori katalog)',
    '',
    `Sumber: ${BASE}/doa/{kategori}/{bagian} · ${new Date().toISOString().slice(0, 10)}`,
    '',
    '> Koleksi ini ditandai server sebagai **disusun AI dan belum diverifikasi manusia**',
    "> (`status: belum_diverifikasi`). Teks di bawah adalah kutipan apa adanya dari API;",
    '> tidak ada teks yang dikarang skrip ini. Periksa kembali sebelum dipakai untuk ibadah.',
    '',
    `## Terisi: **${filled.length}**`,
    ''
  ]
  for (const r of filled) lines.push(r.note ? `- ${r.cat} → ${r.note}` : `- ${r.cat} → ${r.title} (${r.n} bacaan)`)
  lines.push('', `## Belum ada padanan bagian: **${unmatched.length}**`, '')
  for (const r of unmatched) lines.push(`- ${r.cat} → ${r.title} · bagian terdekat: ${r.near || '-'}`)
  lines.push('', `## Gagal diambil: **${failed.length}**`, '')
  for (const r of failed) lines.push(`- ${r.cat} → ${r.title || '(kategori)'} · ${r.reason}`)
  lines.push('', 'Item yang belum terisi tetap tampil sebagai katalog judul + tautan sumber (perilaku sekarang).')

  if (report) writeFileSync(REPORT, lines.join('\n') + '\n')
  if (write && changed) {
    file.note = file.note.replace(/Teks Arab, Latin, dan terjemah tidak disalin ke data aplikasi; item/g, 'Sebagian item kini menyertakan teks Arab dan terjemahan; item')
    writeFileSync(EXTRA, JSON.stringify(file, null, 2) + '\n')
  }
  const summary = { filled: filled.length, unmatched: unmatched.length, failed: failed.length, changed, wrote: Boolean(write && changed), report: Boolean(report) }
  console.log(JSON.stringify(summary))
  for (const r of unmatched.slice(0, 20)) console.log(`KOSONG ${r.cat} → ${r.title} (terdekat: ${r.near || '-'})`)
  for (const r of failed.slice(0, 10)) console.log(`GAGAL ${r.cat} → ${r.title || '(kategori)'}: ${r.reason}`)
  if (failed.length) process.exitCode = 0 // dilaporkan, bukan kegagalan job
}

main().catch((error) => {
  console.error(`Gagal: ${error.message}`)
  process.exit(1)
})
