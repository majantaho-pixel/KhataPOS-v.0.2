-- KhataPOS SQLite Initial Schema (Migration 001)
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS stores (
  store_id TEXT PRIMARY KEY,
  sync_secret_hash TEXT NOT NULL,
  shop_name TEXT NOT NULL DEFAULT '',
  sharing_preference TEXT NOT NULL DEFAULT 'whatsapp',
  custom_share_template TEXT NOT NULL DEFAULT '',
  state_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS owner_accounts (
  account_id TEXT PRIMARY KEY,
  phone_e164 TEXT UNIQUE NOT NULL,
  store_id TEXT UNIQUE NOT NULL,
  owner_name TEXT NOT NULL DEFAULT '',
  recovery_key_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (store_id) REFERENCES stores(store_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS owner_devices (
  device_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  device_name TEXT NOT NULL DEFAULT 'Owner Device',
  secret_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  revoked_at TEXT,
  FOREIGN KEY (account_id) REFERENCES owner_accounts(account_id) ON DELETE CASCADE,
  FOREIGN KEY (store_id) REFERENCES stores(store_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS otp_challenges (
  challenge_id TEXT PRIMARY KEY,
  phone_e164 TEXT NOT NULL,
  purpose TEXT NOT NULL,
  otp_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS deleted_products (
  store_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  deleted_at TEXT NOT NULL,
  PRIMARY KEY (store_id, product_id),
  FOREIGN KEY (store_id) REFERENCES stores(store_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS customers (
  store_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  portal_code TEXT NOT NULL DEFAULT 'CUS-0000',
  ledger_json TEXT NOT NULL DEFAULT '[]',
  balance INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (store_id, customer_id),
  FOREIGN KEY (store_id) REFERENCES stores(store_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS deleted_customers (
  store_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  deleted_at TEXT NOT NULL,
  PRIMARY KEY (store_id, customer_id),
  FOREIGN KEY (store_id) REFERENCES stores(store_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS customer_share_tokens (
  token TEXT PRIMARY KEY,
  store_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  revoked_at TEXT,
  FOREIGN KEY (store_id, customer_id) REFERENCES customers(store_id, customer_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS sync_operations (
  store_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  response_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (store_id, idempotency_key),
  FOREIGN KEY (store_id) REFERENCES stores(store_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS ledger_attachments (
  store_id TEXT NOT NULL,
  attachment_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  transaction_id TEXT NOT NULL,
  bill_id TEXT,
  attachment_type TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  data_url TEXT NOT NULL,
  storage_backend TEXT NOT NULL DEFAULT 'sqlite_inline',
  object_key TEXT,
  sha256 TEXT,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  width INTEGER NOT NULL DEFAULT 0,
  height INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  PRIMARY KEY (store_id, attachment_id),
  UNIQUE (store_id, customer_id, transaction_id),
  FOREIGN KEY (store_id) REFERENCES stores(store_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id TEXT,
  actor_type TEXT NOT NULL,
  action TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_share_tokens_customer ON customer_share_tokens (store_id, customer_id, revoked_at);
CREATE INDEX IF NOT EXISTS idx_attachments_customer ON ledger_attachments (store_id, customer_id);
CREATE INDEX IF NOT EXISTS idx_owner_devices_store ON owner_devices (store_id, revoked_at);
CREATE INDEX IF NOT EXISTS idx_otp_phone_created ON otp_challenges (phone_e164, created_at);
CREATE INDEX IF NOT EXISTS idx_audit_store_time ON audit_logs (store_id, created_at);
