-- Migration v16: Multi-channel CRM Inbox state, staff assignment, tags, unread tracking, and 24h window clock
ALTER TABLE dm_conversations ADD COLUMN crm_status TEXT NOT NULL DEFAULT '';
ALTER TABLE dm_conversations ADD COLUMN assigned_team_member_id TEXT NOT NULL DEFAULT '';
ALTER TABLE dm_conversations ADD COLUMN assigned_staff_name TEXT NOT NULL DEFAULT '';
ALTER TABLE dm_conversations ADD COLUMN crm_tags TEXT NOT NULL DEFAULT '[]';
ALTER TABLE dm_conversations ADD COLUMN unread_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE dm_conversations ADD COLUMN last_inbound_at TEXT NOT NULL DEFAULT '';
ALTER TABLE dm_conversations ADD COLUMN last_staff_read_at TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_dm_conversations_crm_inbox
  ON dm_conversations (store_slug, platform, crm_status, last_message_at DESC);

UPDATE dm_conversations
SET last_inbound_at = COALESCE(
  (
    SELECT MAX(m.created_at)
    FROM dm_messages m
    WHERE m.conversation_id = dm_conversations.id AND m.direction = 'inbound'
  ),
  last_message_at
)
WHERE last_inbound_at = '';
