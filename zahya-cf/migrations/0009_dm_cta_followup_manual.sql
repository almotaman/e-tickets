-- Add configurable greeting no-reply follow-up window (minutes), thread follow-up alert tracking, and manual booking support
ALTER TABLE providers ADD COLUMN greeting_followup_minutes INTEGER NOT NULL DEFAULT 5;

ALTER TABLE dm_conversations ADD COLUMN greeting_sent_at TEXT NOT NULL DEFAULT '';
ALTER TABLE dm_conversations ADD COLUMN followup_due_at TEXT NOT NULL DEFAULT '';
ALTER TABLE dm_conversations ADD COLUMN followup_triggered_at TEXT NOT NULL DEFAULT '';
ALTER TABLE dm_conversations ADD COLUMN alert_type TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_dm_convos_followup
  ON dm_conversations(store_slug, state, handoff_paused, followup_due_at);
