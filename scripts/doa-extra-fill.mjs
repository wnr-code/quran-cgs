#!/usr/bin/env node
// Isi teks doa untuk kategori "katalog judul" di src/data/doa-nu-extra.json.
//
// Kategori di doa-nu-extra.json hanya memuat judul + tautan sumber (tanpa teks). Skrip ini
// mengambil kumpulan doa ber-teks dari API Quran Edge (sumber: equran.id / Hisnul Muslim) dan
// mencocokkan JUDULNYA secara konservatif. Hanya kecocokan yang kuat yang diisi otomatis;
// sisanya dilaporkan sebagai "perlu ditinjau" dan tetap berupa katalog.
//
// Pemakaian:
//   node scripts/doa-extra-fill.mjs              # hitung saja (stdout, tanpa menulis berkas)
//   node scripts/doa-extra-fill.mjs --report     # tulis docs/DOA-EXTRA-REPORT.md saja
//   node scripts/doa-extra-fill.mjs --write      # tulis doa-nu-extra.json + laporan
//   DOA_API=https://.../api/doa node scripts/doa-extra-fill.mjs
//
// Catatan penting: teks agama tidak boleh dikarang. Skrip ini TIDAK membuat teks sendiri;
// isinya selalu kutipan dari respons API, dan setiap item yang diisi mencatat sumbernya.
import { readFileSync, writeFileSync } from 'node:fs'

// `?q=` kosong = seluruh daftar (227 doa); tanpa parameter, endpoint hanya mengembalikan doa #1.
const API = process.env.DOA_API || 'https://v1.quran.cgs.my.id/api/doa?q='
const EXTRA = 'src/data/doa-nu-extra.json'
const REPORT = 'docs/DOA-EXTRA-REPORT.md'
const write = process.argv.includes('--write') // tulis data + laporan
const report = write || process.argv.includes('--report') // tulis laporan saja

const STOP = new Set(['doa', 'dan', 'atau', 'yang', 'untuk', 'saat', 'ketika', 'akan', 'dari', 'ke', 'di', 'pada', 'dengan', 'sesudah', 'sebelum', 'nya'])

const norm = (s) =>
  String(s || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[’'`"“”]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

const tokens = (s) => norm(s).split(' ').filter((t) => t.length > 2 && !STOP.has(t))

/** Skor kemiripan judul 0..1 — konservatif: hanya bentuk yang benar-benar mirip yang tinggi. */
function score(a, b) {
  const na = norm(a)
  const nb = norm(b)
  if (!na || !nb) return 0
  if (na === nb) return 1
  const ta = new Set(tokens(a))
  const tb = new Set(tokens(b))
  if (!ta.size || !tb.size) return 0
  const inter = [...ta].filter((t) => tb.has(t)).length
  const jaccard = inter / new Set([...ta, ...tb]).size
  const containment = na.includes(nb) || nb.includes(na) ? Math.min(na.length, nb.length) / Math.max(na.length, nb.length) : 0
  return Math.max(jaccard * 0.9, containment * 0.95)
}

async function fetchDoa() {
  const res = await fetch(API, { headers: { accept: 'application/json' } })
  if (!res.ok) throw new Error(`API ${res.status}`)
  const text = await res.text()
  let body
  try {
    body = JSON.parse(text)
  } catch {
    throw new Error(`respons bukan JSON (HTTP ${res.status}): ${text.slice(0, 300)}`)
  }
  const list = Array.isArray(body?.data) ? body.data : Array.isArray(body) ? body : []
  if (!list.length) throw new Error(`respons API tidak memuat daftar doa (HTTP ${res.status}): ${text.slice(0, 300)}`)
  return list
}

const clean = (s) => String(s || '').replace(/\s+\n/g, '\n').trim()

function partsOf(entry) {
  const ar = clean(entry.ar)
  const latin = clean(entry.tr)
  const arti = clean(entry.idn)
  if (!ar || !arti) return null
  return [{ ar, latin, arti }]
}

async function main() {
  const file = JSON.parse(readFileSync(EXTRA, 'utf8'))
  const pool = await fetchDoa()

  const filled = []
  const review = []
  const unmatched = []
  let changed = 0

  for (const cat of file.categories) {
    for (const item of cat.items || []) {
      if (Array.isArray(item.parts) && item.parts.length) continue // sudah berisi teks
      const scored = pool
        .map((entry) => ({ entry, s: Math.max(score(item.title, entry.nama), score(item.title, (entry.tag || []).join(' ')) * 0.8) }))
        .sort((x, y) => y.s - x.s)
      const best = scored[0]
      const second = scored[1]
      if (!best || best.s < 0.75) {
        unmatched.push({ cat: cat.name, title: item.title, near: best ? `${best.s.toFixed(2)} · ${best.entry.nama}` : '-' })
        continue
      }
      // Ragu: dua kandidat berdekatan, atau skor sedang.
      if (best.s < 0.95 || (second && best.s - second.s < 0.08)) {
        review.push({ cat: cat.name, title: item.title, score: best.s.toFixed(2), candidate: best.entry.nama, id: best.entry.id })
        continue
      }
      const parts = partsOf(best.entry)
      if (!parts) {
        unmatched.push({ cat: cat.name, title: item.title, near: `${best.entry.nama} (tanpa teks lengkap)` })
        continue
      }
      item.parts = parts
      item.note = `Sumber teks: equran.id — “${best.entry.nama}” (${best.entry.grup || 'Hisnul Muslim'}), doa #${best.entry.id}.`
      item.titleSource = item.titleSource || 'Judul dari quran.nu.or.id'
      filled.push({ cat: cat.name, title: item.title, from: best.entry.nama, id: best.entry.id })
      changed++
    }
  }

  const lines = [
    '# Laporan pengisian teks doa (kategori katalog)',
    '',
    `Sumber teks: ${API.replace(/\?q=$/, "")} (equran.id / Hisnul Muslim) · ${new Date().toISOString().slice(0, 10)}`,
    `Daftar doa di sumber: **${pool.length}**`,
    '',
    `## Terisi otomatis: **${filled.length}**`,
    ''
  ]
  for (const r of filled) lines.push(`- ${r.cat} → ${r.title} ← “${r.from}” (#${r.id})`)
  lines.push('', `## Perlu ditinjau manusia: **${review.length}**`, '')
  for (const r of review) lines.push(`- ${r.cat} → ${r.title} · kandidat “${r.candidate}” (#${r.id}) · skor ${r.score}`)
  lines.push('', `## Belum ada padanan: **${unmatched.length}**`, '')
  for (const r of unmatched) lines.push(`- ${r.cat} → ${r.title} · kandidat terdekat ${r.near}`)
  lines.push('', 'Item yang tidak terisi tetap tampil sebagai katalog judul + tautan sumber (perilaku sekarang).')

  if (report) writeFileSync(REPORT, lines.join('\n') + '\n')
  if (write && changed) writeFileSync(EXTRA, JSON.stringify(file, null, 2) + '\n')
  // Ringkas ke stdout: dipakai workflow untuk anotasi.
  console.log(JSON.stringify({ pool: pool.length, filled: filled.length, review: review.length, unmatched: unmatched.length, changed, wrote: Boolean(write && changed), report: Boolean(report) }))
  for (const r of review.slice(0, 15)) console.log(`REVIEW ${r.cat} → ${r.title} ≈ ${r.candidate} (${r.score})`)
  for (const r of unmatched.slice(0, 15)) console.log(`KOSONG ${r.cat} → ${r.title} (terdekat: ${r.near})`)
}

main().catch((error) => {
  console.error(`Gagal: ${error.message}`)
  process.exit(1)
})
