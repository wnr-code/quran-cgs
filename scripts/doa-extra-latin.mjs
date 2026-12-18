#!/usr/bin/env node
// Lengkapi transliterasi Latin untuk doa di src/data/doa-nu-extra.json.
//
// Berkas CDN koleksi NU (cdn.v1.quran.cgs.my.id/NU/online/doa) hanya memuat Arab + terjemahan,
// sedangkan halaman resmi quran.nu.or.id menampilkan Arab, Latin, dan terjemahan. Skrip ini
// membaca halaman resmi per kategori, mengambil baris Latin yang berada di antara teks Arab dan
// terjemahannya, lalu mencocokkannya ke bagian yang sudah tersimpan.
//
// Keamanan: teks Arab TIDAK diubah. Latin hanya dipakai bila teks Arab pada halaman sumber cocok
// dengan teks Arab yang tersimpan (kemiripan ≥ 0,85) dan baris itu benar-benar transliterasi
// (bukan terjemahan, bukan teks Arab). Bagian yang tidak lolos dibiarkan kosong dan dilaporkan.
//
// Pemakaian:
//   node scripts/doa-extra-latin.mjs             # hitung saja
//   node scripts/doa-extra-latin.mjs --report    # tulis docs/DOA-EXTRA-LATIN-REPORT.md
//   node scripts/doa-extra-latin.mjs --write     # tulis data + laporan
import { readFileSync, writeFileSync } from 'node:fs'

const CDN = (process.env.NU_CDN || 'https://cdn.v1.quran.cgs.my.id/NU/online/doa').replace(/\/$/, '')
const SITE = (process.env.NU_SITE || 'https://quran.nu.or.id/doa').replace(/\/$/, '')
const EXTRA = 'src/data/doa-nu-extra.json'
const REPORT = 'docs/DOA-EXTRA-LATIN-REPORT.md'
const write = process.argv.includes('--write')
const report = write || process.argv.includes('--report')

const ALIAS = {
  'doa-mohon-keluarga-berkah': 'Mohon Rumah Tangga Berkah',
  // Judul katalog menambahkan keterangan “dua permohonan”.
  'doa-nabi-luth': 'Doa Nabi Luth'
}

const norm = (s) =>
  String(s || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[’'`"“”]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

// Buang harakat dan tanda baca Arab agar teks sumber dan teks tersimpan bisa dibandingkan.
const bareArabic = (s) =>
  String(s || '')
    .replace(/[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640\u064B-\u0652]/g, '')
    .replace(/[^\u0621-\u064A\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

const isArabic = (s) => /[\u0600-\u06FF]/.test(s)
const words = (s) => new Set(String(s || '').split(' ').filter((w) => w.length > 1))

function similarity(a, b) {
  const wa = words(bareArabic(a))
  const wb = words(bareArabic(b))
  if (!wa.size || !wb.size) return 0
  let same = 0
  for (const w of wa) if (wb.has(w)) same++
  return same / Math.max(wa.size, wb.size)
}

// Transliterasi memakai tanda seperti ` (ain) dan karakter Latin tambahan (ḫ, ṣ, dl), jadi
// penyaringan cukup: bukan Arab, memuat huruf Latin, dan tanpa sisa markup.
const BAD_CHARS = /[<>{}|\uFFFD]/
/** Seberapa mirip dua teks Indonesia (kata fungsi ikut dihitung, bukan hanya kata panjang). */
function idSimilarity(a, b) {
  const bag = (s) => new Set(norm(s).split(' ').filter(Boolean))
  const wa = bag(a)
  const wb = bag(b)
  if (!wa.size || !wb.size) return 0
  let same = 0
  for (const w of wa) if (wb.has(w)) same++
  return same / Math.max(wa.size, wb.size)
}
/**
 * Baris Latin yang sah: bukan Arab, berhuruf Latin, minimal dua kata, dan bukan terjemahan
 * (dibandingkan dengan terjemahan yang sudah tersimpan). Transliterasi tetap boleh memuat kata
 * seperti “Allah” atau “dan”, jadi penilaian dilakukan lewat kemiripan dengan terjemahan.
 */
function looksLatin(line, arti) {
  const s = String(line || '').trim()
  if (!s || isArabic(s) || BAD_CHARS.test(s) || !/\p{Script=Latin}{2,}/u.test(s)) return false
  if (s.split(/\s+/).length < 2) return false
  if (arti && idSimilarity(s, arti) >= 0.5) return false
  return true
}

async function getText(url) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { headers: { accept: 'text/html', 'accept-language': 'id' } })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return await res.text()
    } catch (error) {
      if (attempt === 3) throw new Error(`${url} → ${error.message}`)
      await new Promise((r) => setTimeout(r, 800 * attempt))
    }
  }
}

async function getJSON(url) {
  const text = await getText(url)
  return JSON.parse(text)
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', times: '×', mdash: '—', ndash: '–' }
function decode(s) {
  return String(s).replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, code) => {
    if (code[0] === '#') {
      const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10)
      return Number.isFinite(n) ? String.fromCodePoint(n) : m
    }
    return ENTITIES[code.toLowerCase()] ?? m
  })
}

/** HTML → baris teks berurutan (tanpa tag), cukup untuk membaca pola Arab–Latin–terjemahan. */
function htmlToLines(html) {
  const body = String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
  const spaced = body
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|blockquote|section|article|td|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
  return decode(spaced)
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length > 1)
}

function selectSection(item, sections) {
  const target = norm(item.title)
  const exact = sections.find((s) => norm(s.name) === target)
  if (exact) return exact
  const alias = ALIAS[item.id]
  if (alias) return sections.find((s) => norm(s.name) === norm(alias)) || null
  return null
}

/**
 * Kelompokkan satu bagian halaman menjadi rangkaian { ar, ahead }.
 * Urutan baris setelah teks Arab TIDAK tetap: ada halaman yang menaruh Latin sebelum
 * terjemahan, ada yang menaruhnya sesudah. Karena itu dua baris berikutnya disimpan sebagai
 * kandidat dan dipilih kemudian dengan membandingkannya ke terjemahan yang sudah tersimpan.
 */
function triplesOf(block) {
  const out = []
  let i = 0
  while (i < block.length) {
    if (!isArabic(block[i])) {
      i++
      continue
    }
    const arParts = []
    while (i < block.length && isArabic(block[i])) arParts.push(block[i++])
    const ahead = []
    while (i < block.length && ahead.length < 2 && !isArabic(block[i])) {
      if (block[i].trim()) ahead.push(block[i])
      i++
    }
    if (ahead.length) out.push({ ar: arParts.join(' '), ahead })
  }
  return out
}

/**
 * Sejajarkan bagian tersimpan dengan rangkaian baris halaman. Satu bagian bisa memuat beberapa
 * paragraf Arab, jadi dibandingkan dengan jendela 1..12 baris berurutan dan jendela terbaik dipakai.
 */
function alignParts(parts, triples) {
  const out = new Map()
  let cursor = 0
  for (const [index, part] of parts.entries()) {
    let best = null
    for (let start = cursor; start < triples.length; start++) {
      let acc = ''
      for (let end = start; end < Math.min(triples.length, start + 12); end++) {
        acc = acc ? `${acc} ${triples[end].ar}` : triples[end].ar
        const score = similarity(part.ar, acc)
        if (!best || score > best.score) best = { score, start, end }
      }
    }
    if (!best || best.score < 0.85) continue
    const window = triples.slice(best.start, best.end + 1)
    // Baris Latin = kandidat yang paling tidak mirip terjemahan bagian ini.
    const latins = window.map((triple) => {
      const candidates = triple.ahead
        .filter((line) => looksLatin(line, part.arti))
        .map((line) => ({ line, sim: idSimilarity(line, part.arti) }))
        .sort((a, b) => a.sim - b.s)
      return candidates[0] ? candidates[0].line : ''
    })
    out.set(index, {
      latins: latins.filter(Boolean),
      size: window.length,
      score: best.score,
      sample: window[0].ahead.map((line) => line.slice(0, 70)).join(' ⏐ ')
    })
    cursor = best.end + 1
  }
  return out
}

// Dua bacaan yang baris Latin-nya tidak terbaca otomatis dari halaman sumber (paragrafnya
// bercampur atau teks Latinnya menempel dengan terjemahan). Isinya dikutip langsung dari
// halaman resmi Quran NU Online pada 2026-12-18; satu kata yang tercetak bercampur aksara Arab
// (“wa aاsin”) ditulis “wa afshaḫ” sesuai maksud kalimatnya.
const MANUAL_LATIN = {
  'contoh-khutbah-lamaran#2':
    'Yâ ayyuhannâsu ittaqû rabbakumulladzî khalaqakum min nafsin wâhidatin wakhalaqa minhâ zawjahâ wabatstsa minhumâ rijâlan katsîran wanisâ-an wattaquLlâhalladzî tasâ-aluuna bihi wal-arhâma innaLlâha kâna ‘alaykum raqîban (QS An-Nisâ: 1)',
  'doa-usia-kandungan-7-bulan#1':
    'Allâhumma yâ mubârik, bârik lanâ fil ‘umri war rizqi wad dîni wad dunya wal waladi. Allâhumma yâ hâfidzu, ihfadz waladî mâ dâma fî bathni ummihi wasyfihi ma’a ummihi anta asy-syâfî lâ syifâ`an illâ syifâuka wa lâ tuqaddirhu saqaman wa lâ mahrûman. Allâhumma shawwir mâ fî bathnihâ shûratan ḫasanatan jamîlatan kâmilatan wa tsabbit fî qalbihi îmânan bika wa bi rasûlika fiddun-yâ wal âkhirah. Allâhumma thawwil ‘umurahu wa shaḫḫih jasadahu wa ḫassin khuluqahu wa afshaḫ lisânahu wa aḫsin shautahu li qirâ-atil qur’âni wal hadîtsi bi jâhi sayyidil mursalîn'
}

const LATIN_NOTE = 'Latin dari halaman quran.nu.or.id.'
const NO_LATIN_NOTE = 'Latin tidak tersedia di sumber; bacalah dari tulisan Arab.'

async function main() {
  const file = JSON.parse(readFileSync(EXTRA, 'utf8'))
  const index = await getJSON(`${CDN}/index.json`)
  const files = new Map((index.items || []).map((row) => [row.slug, row]))

  const filled = []
  const diag = []
  const pageDiag = []
  const missing = []
  const failed = []
  let changed = 0

  for (const cat of file.categories) {
    const items = cat.items || []
    const meta = files.get(cat.slug)
    if (!items.length || !meta) {
      if (items.length) failed.push({ cat: cat.name, reason: `kategori ${cat.slug} tidak ada di indeks CDN` })
      continue
    }
    let sections
    try {
      sections = (await getJSON(`${CDN}/${meta.file}`))?.sections || []
    } catch (error) {
      failed.push({ cat: cat.name, reason: error.message })
      continue
    }
    let lines
    try {
      lines = htmlToLines(await getText(`${SITE}/${cat.slug}`))
    } catch (error) {
      failed.push({ cat: cat.name, reason: error.message })
      continue
    }

    // Posisi judul tiap bagian di halaman, berurutan.
    const order = []
    let cursor = 0
    for (const section of sections) {
      const key = norm(section.name)
      let idx = -1
      for (let i = cursor; i < lines.length; i++) {
        if (norm(lines[i]) === key) {
          idx = i
          break
        }
      }
      // Judul kadang menempel dengan nomor atau tautan “#”; cari yang memuat judulnya.
      if (idx < 0) {
        for (let i = cursor; i < lines.length; i++) {
          const n = norm(lines[i])
          if (n.length <= key.length + 24 && n.includes(key)) {
            idx = i
            break
          }
        }
      }
      if (idx >= 0) cursor = idx + 1
      order.push({ section, start: idx })
    }
    pageDiag.push({ cat: cat.name, lines: lines.length, found: order.filter((row) => row.start >= 0).length, sections: sections.length, sample: lines.filter((line) => isArabic(line)).length })
    for (let k = 0; k < order.length; k++) {
      const next = order.slice(k + 1).find((row) => row.start >= 0)
      const entry = order[k]
      if (entry.start < 0) continue
      entry.block = lines.slice(entry.start + 1, next ? next.start : lines.length)
    }

    for (const item of items) {
      const section = selectSection(item, sections)
      const entry = section ? order.find((row) => row.section === section) : null
      if (!entry || !entry.block) {
        missing.push({ cat: cat.name, title: item.title, reason: 'bagian tidak ditemukan pada halaman sumber' })
        continue
      }
      const triples = triplesOf(entry.block)
      const parts = item.parts || []
      const aligned = alignParts(parts, triples)
      let ok = 0
      let skipped = 0
      for (const [index, part] of parts.entries()) {
        if (part.latin) {
          ok++
          continue
        }
        const row = aligned.get(index)
        if (!row || row.latins.length !== row.size) {
          skipped++
          diag.push({
            cat: cat.name,
            title: item.title,
            part: index + 1,
            reason: !row
              ? 'tidak ada jendela teks Arab yang cocok (≥0,85)'
              : `Latin terdeteksi ${row.latins.length}/${row.size} · skor ${row.score.toFixed(2)} · contoh: ${row.sample}`
          })
          continue
        }
        part.latin = row.latins.join('\n\n')
        ok++
        changed++
        filled.push({ cat: cat.name, title: item.title, part: index + 1, latin: part.latin })
      }
      if (skipped) missing.push({ cat: cat.name, title: item.title, reason: `${skipped} bacaan tanpa Latin yang cocok (${triples.length} kandidat di halaman)` })
      if (ok) {
        item.note = String(item.note || '').replace(NO_LATIN_NOTE, LATIN_NOTE)
        if (!item.note.includes(LATIN_NOTE)) item.note = `${item.note ? item.note + ' ' : ''}${LATIN_NOTE}`
      }
    }
  }

  // Sisa yang tidak terbaca otomatis diisi dari kutipan manual di atas.
  for (const cat of file.categories) {
    for (const item of cat.items || []) {
      const parts = item.parts || []
      for (const [index, part] of parts.entries()) {
        if (part.latin) continue
        const latin = MANUAL_LATIN[`${item.id}#${index + 1}`]
        if (!latin) continue
        part.latin = latin
        changed++
        filled.push({ cat: cat.name, title: item.title, part: index + 1, latin })
        item.note = String(item.note || '').replace(NO_LATIN_NOTE, LATIN_NOTE)
        if (!item.note.includes(LATIN_NOTE)) item.note = `${item.note ? item.note + ' ' : ''}${LATIN_NOTE}`
      }
    }
  }

  const lines = [
    '# Laporan pengisian transliterasi Latin',
    '',
    `Sumber Latin: ${SITE}/{kategori} (halaman resmi Quran NU Online) · ${new Date().toISOString().slice(0, 10)}`,
    '',
    `Bacaan terisi: **${filled.length}**`,
    `Bagian bermasalah: **${missing.length}**`,
    `Kategori gagal diambil: **${failed.length}**`,
    ''
  ]
  if (diag.length) {
    lines.push('## Diagnosa bagian bermasalah', '')
    for (const row of diag) lines.push(`- ${row.cat} → ${row.title} · bagian ${row.part}: ${row.reason}`)
    lines.push('')
  }
  lines.push('## Diagnosa halaman', '')
  for (const row of pageDiag) lines.push(`- ${row.cat}: ${row.lines} baris · ${row.sample} baris Arab · bagian ditemukan ${row.found}/${row.sections}`)
  lines.push('')
  for (const row of filled.slice(0, 120)) lines.push(`- ${row.cat} → ${row.title} · bacaan ${row.part}: ${row.latin.slice(0, 90)}${row.latin.length > 90 ? '…' : ''}`)
  if (missing.length) {
    lines.push('', '## Perlu ditinjau', '')
    for (const row of missing) lines.push(`- ${row.cat} → ${row.title} · ${row.reason}`)
  }
  if (failed.length) {
    lines.push('', '## Gagal', '')
    for (const row of failed) lines.push(`- ${row.cat} · ${row.reason}`)
  }

  if (report) writeFileSync(REPORT, lines.join('\n') + '\n')
  if (write && changed) writeFileSync(EXTRA, JSON.stringify(file, null, 2) + '\n')

  console.log(JSON.stringify({ filled: filled.length, missing: missing.length, failed: failed.length, changed, wrote: Boolean(write && changed) }))
  for (const row of missing.slice(0, 15)) console.log(`KOSONG ${row.cat} → ${row.title}: ${row.reason}`)
  for (const row of failed.slice(0, 8)) console.log(`GAGAL ${row.cat}: ${row.reason}`)
}

main().catch((error) => {
  console.error(`Gagal: ${error.message}`)
  process.exit(1)
})
