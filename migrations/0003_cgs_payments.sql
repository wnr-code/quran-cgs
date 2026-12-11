-- Cloudflare D1: tabel CGS Pay untuk infaq (dibuat juga otomatis oleh ensureSchema di functions/lib/db.js).
-- `donations` sengaja TIDAK diubah: Papan Kebaikan tetap membaca tabel yang sama.
CREATE TABLE IF NOT EXISTS cgs_payment_attempts (
  attempt_id TEXT PRIMARY KEY,
  request_key TEXT NOT NULL UNIQUE,
  request_hash TEXT NOT NULL,
  external_reference TEXT NOT NULL UNIQUE,
  cgs_payment_id TEXT UNIQUE,
  cgs_order_id TEXT UNIQUE,
  payment_method TEXT NOT NULL DEFAULT 'qris',
  requested_amount INTEGER NOT NULL CHECK (requested_amount > 0),
  amount INTEGER CHECK (amount IS NULL OR amount > 0),
  currency TEXT NOT NULL DEFAULT 'IDR' CHECK (currency = 'IDR'),
  status TEXT NOT NULL DEFAULT 'CREATING' CHECK (status IN ('CREATING', 'PENDING', 'PAID', 'EXPIRED', 'FAILED')),
  provider_checkout_ready INTEGER NOT NULL DEFAULT 0 CHECK (provider_checkout_ready IN (0, 1)),
  checkout_url TEXT,
  message TEXT NOT NULL DEFAULT '',
  donor_name TEXT NOT NULL DEFAULT '',
  qr_string TEXT NOT NULL DEFAULT '',
  ip_hash TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at TEXT,
  paid_at INTEGER,
  paid_event_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_cgs_attempts_status_created ON cgs_payment_attempts (status, created_at);
CREATE INDEX IF NOT EXISTS idx_cgs_attempts_ip_created ON cgs_payment_attempts (ip_hash, created_at);

CREATE TABLE IF NOT EXISTS cgs_webhook_events (
  event_id TEXT PRIMARY KEY,
  delivery_id TEXT NOT NULL DEFAULT '',
  payment_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  body_hash TEXT NOT NULL,
  received_at INTEGER NOT NULL
);
