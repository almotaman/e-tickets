-- Migration v6: Active turn lease coalescing columns & gratitude/closing support

ALTER TABLE dm_turn_leases ADD COLUMN pending_text TEXT NOT NULL DEFAULT '';
ALTER TABLE dm_turn_leases ADD COLUMN pending_message_id TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_dm_conversations_last_reply
  ON dm_conversations (store_slug, zernio_account_id, sender_id, last_reply_at);
