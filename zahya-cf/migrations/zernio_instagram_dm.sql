-- Fresh install / idempotent schema for Zernio Instagram DM multi-tenant booking & handoff

CREATE TABLE IF NOT EXISTS zernio_connections (
  id TEXT PRIMARY KEY,
  store_slug TEXT NOT NULL,
  zernio_profile_id TEXT NOT NULL,
  zernio_account_id TEXT UNIQUE,
  ig_handle TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'connecting',
  connected_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_zernio_connections_unique_slug
  ON zernio_connections (store_slug);

CREATE UNIQUE INDEX IF NOT EXISTS idx_zernio_connections_unique_account
  ON zernio_connections (zernio_account_id)
  WHERE status = 'connected' AND zernio_account_id IS NOT NULL AND zernio_account_id != '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_zernio_connections_unique_ig_handle
  ON zernio_connections (LOWER(ig_handle))
  WHERE status = 'connected' AND ig_handle != '';

CREATE TABLE IF NOT EXISTS dm_conversations (
  id TEXT PRIMARY KEY,
  store_slug TEXT NOT NULL,
  zernio_account_id TEXT NOT NULL DEFAULT '',
  sender_id TEXT NOT NULL DEFAULT '',
  thread_id TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'collecting',
  draft_service_id TEXT NOT NULL DEFAULT '',
  draft_date TEXT NOT NULL DEFAULT '',
  draft_time TEXT NOT NULL DEFAULT '',
  handoff_paused INTEGER NOT NULL DEFAULT 0,
  last_message_at TEXT NOT NULL DEFAULT '',
  last_inbound_message_id TEXT NOT NULL DEFAULT '',
  last_reply_text TEXT NOT NULL DEFAULT '',
  last_reply_at TEXT NOT NULL DEFAULT '',
  preferred_lang TEXT NOT NULL DEFAULT '',
  menu_page INTEGER NOT NULL DEFAULT 0,
  sender_name TEXT NOT NULL DEFAULT '',
  sender_username TEXT NOT NULL DEFAULT '',
  last_message_text TEXT NOT NULL DEFAULT '',
  handoff_reason TEXT NOT NULL DEFAULT '',
  last_booking_id TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_dm_conversations_store_paused
  ON dm_conversations (store_slug, handoff_paused, last_message_at DESC);

CREATE INDEX IF NOT EXISTS idx_dm_conversations_tenant_sender
  ON dm_conversations (store_slug, zernio_account_id, sender_id);

CREATE TABLE IF NOT EXISTS webhook_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  received_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS dm_turn_leases (
  lease_key TEXT PRIMARY KEY,
  inbound_message_id TEXT NOT NULL DEFAULT '',
  expires_at TEXT NOT NULL,
  pending_text TEXT NOT NULL DEFAULT '',
  pending_message_id TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS dm_message_templates (
  id TEXT PRIMARY KEY,
  store_slug TEXT NOT NULL,
  template_key TEXT NOT NULL,
  lang TEXT NOT NULL,
  body_text TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(store_slug, template_key, lang)
);

CREATE INDEX IF NOT EXISTS idx_dm_message_templates_store_lang
  ON dm_message_templates (store_slug, lang);

CREATE TABLE IF NOT EXISTS dm_messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  store_slug TEXT NOT NULL,
  zernio_account_id TEXT NOT NULL DEFAULT '',
  thread_id TEXT NOT NULL DEFAULT '',
  sender_id TEXT NOT NULL DEFAULT '',
  direction TEXT NOT NULL,
  sender_role TEXT NOT NULL,
  sender_name TEXT NOT NULL DEFAULT '',
  body_text TEXT NOT NULL,
  external_message_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_dm_messages_convo_time
  ON dm_messages (store_slug, conversation_id, created_at DESC);
