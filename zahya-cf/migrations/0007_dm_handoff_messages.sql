-- Migration v7: Persist per-conversation Instagram DM thread messages for paused handoff staff replies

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
