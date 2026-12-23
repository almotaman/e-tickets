-- Migration v4: Per-store customizable Instagram DM message templates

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
