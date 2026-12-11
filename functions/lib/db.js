// Skema D1 dibuat otomatis saat pertama dipakai (tidak perlu menjalankan SQL manual).
const STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS donations (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, unit TEXT NOT NULL DEFAULT '', quantity INTEGER NOT NULL DEFAULT 1,
    amount INTEGER NOT NULL DEFAULT 0, type TEXT NOT NULL DEFAULT 'tip', is_test INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL, source TEXT NOT NULL DEFAULT 'webhook', message TEXT NOT NULL DEFAULT '')`,
  `CREATE INDEX IF NOT EXISTS idx_donations_created ON donations (created_at)`,
  `CREATE TABLE IF NOT EXISTS infaq_intents (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, quantity INTEGER NOT NULL, amount INTEGER NOT NULL,
    mode TEXT NOT NULL DEFAULT 'redirect', status TEXT NOT NULL DEFAULT 'pending', ref TEXT,
    donation_id TEXT UNIQUE, ip TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_intents_created ON infaq_intents (created_at)`,
  // CGS Pay (infaq): satu baris per upaya bayar. `request_key` = idempotensi lokal dari browser,
  // `external_reference` = rujukan stabil yang dikirim ke CGS dan dicocokkan saat callback.
  `CREATE TABLE IF NOT EXISTS cgs_payment_attempts (
    attempt_id TEXT PRIMARY KEY, request_key TEXT NOT NULL UNIQUE, request_hash TEXT NOT NULL,
    external_reference TEXT NOT NULL UNIQUE, cgs_payment_id TEXT UNIQUE, cgs_order_id TEXT UNIQUE,
    payment_method TEXT NOT NULL DEFAULT 'qris',
    requested_amount INTEGER NOT NULL CHECK (requested_amount > 0),
    amount INTEGER CHECK (amount IS NULL OR amount > 0),
    currency TEXT NOT NULL DEFAULT 'IDR' CHECK (currency = 'IDR'),
    status TEXT NOT NULL DEFAULT 'CREATING'
      CHECK (status IN ('CREATING', 'PENDING', 'PAID', 'EXPIRED', 'FAILED')),
    provider_checkout_ready INTEGER NOT NULL DEFAULT 0
      CHECK (provider_checkout_ready IN (0, 1)),
    checkout_url TEXT, qr_string TEXT NOT NULL DEFAULT '', message TEXT NOT NULL DEFAULT '', donor_name TEXT NOT NULL DEFAULT '', ip_hash TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, expires_at TEXT,
    paid_at INTEGER, paid_event_id TEXT)`,
  `CREATE INDEX IF NOT EXISTS idx_cgs_attempts_status_created ON cgs_payment_attempts(status, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_cgs_attempts_ip_created ON cgs_payment_attempts(ip_hash, created_at)`,
  // Event callback CGS yang sudah diproses (deduplikasi X-CGS-Event-Id + isi body).
  `CREATE TABLE IF NOT EXISTS cgs_webhook_events (
    event_id TEXT PRIMARY KEY, delivery_id TEXT NOT NULL DEFAULT '',
    payment_id TEXT NOT NULL, order_id TEXT NOT NULL, body_hash TEXT NOT NULL,
    received_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL, at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS report_requests (
    request_id TEXT PRIMARY KEY, ip_hash TEXT NOT NULL, created_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_report_requests_ip_created ON report_requests (ip_hash, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_report_requests_created ON report_requests (created_at)`,
  `CREATE TABLE IF NOT EXISTS push_subs (
    endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL, lat REAL NOT NULL, lng REAL NOT NULL,
    method TEXT NOT NULL DEFAULT 'kemenag', tz TEXT NOT NULL DEFAULT 'Asia/Jakarta', place TEXT NOT NULL DEFAULT '',
    hijri_adjust INTEGER NOT NULL DEFAULT 0, prefs TEXT NOT NULL DEFAULT '{}', last_id TEXT, updated_at INTEGER NOT NULL)`
]

const ready = new WeakSet()

export async function ensureSchema(db) {
  if (ready.has(db)) return
  for (const sql of STATEMENTS) await db.prepare(sql).run()
  // Tabel lama (dibuat dari migrations/0001) belum punya kolom `source`.
  try {
    await db.prepare(`ALTER TABLE donations ADD COLUMN source TEXT NOT NULL DEFAULT 'webhook'`).run()
  } catch {
    /* kolom sudah ada */
  }
  // Pesan/doa yang ditulis donatur di formulir Trakteer (ditampilkan di papan kebaikan).
  try {
    await db.prepare(`ALTER TABLE donations ADD COLUMN message TEXT NOT NULL DEFAULT ''`).run()
  } catch {
    /* kolom sudah ada */
  }
  // Nama donatur (opsional) pada upaya infaq CGS — hanya catatan pengelola, tidak tampil publik.
  try {
    await db.prepare(`ALTER TABLE cgs_payment_attempts ADD COLUMN donor_name TEXT NOT NULL DEFAULT ''`).run()
  } catch {
    /* kolom sudah ada / tabel belum dibuat */
  }
  // Instruksi QR inline dari CGS (dipakai untuk menampilkan QR di halaman Infaq & melanjutkan upaya).
  try {
    await db.prepare(`ALTER TABLE cgs_payment_attempts ADD COLUMN qr_string TEXT NOT NULL DEFAULT ''`).run()
  } catch {
    /* kolom sudah ada / tabel belum dibuat */
  }
  ready.add(db)
}

export const metaGet = async (db, k) => (await db.prepare('SELECT v, at FROM meta WHERE k = ?1').bind(k).first()) || null
export const metaSet = (db, k, v, at = Date.now()) => db.prepare('INSERT INTO meta (k, v, at) VALUES (?1, ?2, ?3) ON CONFLICT(k) DO UPDATE SET v = ?2, at = ?3').bind(k, String(v), at).run()

const DUP_WINDOW = 10 * 60 * 1000

/**
 * Menyimpan satu donasi. Mencegah hitung ganda bila transaksi yang sama datang dari dua jalur
 * (webhook & Public API) dengan ID berbeda: nominal sama + nama sama (atau nama tidak diketahui) + waktu berdekatan.
 * @returns {Promise<boolean>} true bila baris baru ditambahkan
 */
export async function insertDonation(db, d, source) {
  const msg = d.message || ''
  const exists = await db.prepare('SELECT id FROM donations WHERE id = ?1').bind(d.id).first()
  if (exists) {
    if (msg) await db.prepare(`UPDATE donations SET message = ?2 WHERE id = ?1 AND message = ''`).bind(d.id, msg).run()
    return false
  }
  const twin = await db
    .prepare(`SELECT id FROM donations WHERE source != ?1 AND amount = ?2 AND ABS(created_at - ?3) < ?4 AND (LOWER(name) = LOWER(?5) OR ?6 = 1) LIMIT 1`)
    .bind(source, d.amount, d.created_at, DUP_WINDOW, d.name, d.nameUnknown ? 1 : 0)
    .first()
  if (twin) {
    // Jalur lain sudah mencatat transaksi ini lebih dulu; lengkapi pesannya bila belum ada.
    if (msg) await db.prepare(`UPDATE donations SET message = ?2 WHERE id = ?1 AND message = ''`).bind(twin.id, msg).run()
    return false
  }
  await db
    .prepare('INSERT OR IGNORE INTO donations (id, name, unit, quantity, amount, type, is_test, created_at, source, message) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)')
    .bind(d.id, d.name, d.unit || '', d.quantity || 1, d.amount, d.type || 'tip', d.is_test ? 1 : 0, d.created_at, source, msg)
    .run()
  return true
}

export const cleanText = (v, max) =>
  String(v ?? '')
    .replace(/[\u0000-\u001F\u007F<>]/g, '')
    .trim()
    .slice(0, max)

export const json = (obj, status = 200, cache = 'no-store') =>
  new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': cache, 'X-Content-Type-Options': 'nosniff' } })
