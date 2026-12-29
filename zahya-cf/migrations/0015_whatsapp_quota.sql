-- Migration v15: Real monthly WhatsApp service-message 1,000-limit counter & Meta analytics cache
-- Stores extra multi-bubble API message dispatches (beyond 1 row per turn in dm_messages)
-- and caches periodic Meta /v1/whatsapp/pricing-analytics + /v1/whatsapp/number-info snapshots.

CREATE TABLE IF NOT EXISTS whatsapp_monthly_quota_cache (
  connection_key TEXT PRIMARY KEY,
  store_slug TEXT NOT NULL,
  zernio_account_id TEXT NOT NULL DEFAULT '',
  month_key TEXT NOT NULL,
  meta_service_used INTEGER,
  meta_total_cost REAL NOT NULL DEFAULT 0,
  meta_currency TEXT NOT NULL DEFAULT '',
  messaging_limit_tier TEXT NOT NULL DEFAULT '',
  quality_rating TEXT NOT NULL DEFAULT '',
  synced_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS whatsapp_extra_message_units (
  id TEXT PRIMARY KEY,
  store_slug TEXT NOT NULL,
  zernio_account_id TEXT NOT NULL DEFAULT '',
  conversation_id TEXT NOT NULL DEFAULT '',
  extra_units INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_wa_extra_units_store_time
  ON whatsapp_extra_message_units (store_slug, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_dm_messages_store_dir_time
  ON dm_messages (store_slug, direction, created_at DESC);
