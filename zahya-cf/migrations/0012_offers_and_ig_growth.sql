-- Migration v12: Offers & Packages (on services catalog) + Instagram Comment-to-DM, Story Reply Auto-DM, & Ice Breakers

ALTER TABLE services ADD COLUMN item_type TEXT NOT NULL DEFAULT 'service';
ALTER TABLE services ADD COLUMN original_prices_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE services ADD COLUMN badge_label TEXT NOT NULL DEFAULT '';
ALTER TABLE services ADD COLUMN included_service_ids TEXT NOT NULL DEFAULT '[]';
ALTER TABLE services ADD COLUMN valid_until TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_services_provider_type
  ON services (provider_id, item_type, is_active);

CREATE TABLE IF NOT EXISTS ig_automation_rules (
  id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL,
  store_slug TEXT NOT NULL,
  trigger_type TEXT NOT NULL,
  rule_name TEXT NOT NULL DEFAULT '',
  target_post_id TEXT NOT NULL DEFAULT '',
  target_post_label TEXT NOT NULL DEFAULT '',
  match_mode TEXT NOT NULL DEFAULT 'contains',
  keywords TEXT NOT NULL DEFAULT '',
  linked_offer_id TEXT NOT NULL DEFAULT '',
  reply_dm_text TEXT NOT NULL DEFAULT '',
  public_comment_reply TEXT NOT NULL DEFAULT '',
  cta_button_label TEXT NOT NULL DEFAULT '',
  priority INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  trigger_count INTEGER NOT NULL DEFAULT 0,
  last_triggered_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ig_automation_rules_lookup
  ON ig_automation_rules (store_slug, trigger_type, is_active, priority DESC);

CREATE TABLE IF NOT EXISTS ig_ice_breakers (
  id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL,
  store_slug TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  question TEXT NOT NULL,
  action_type TEXT NOT NULL DEFAULT 'open_menu',
  linked_offer_id TEXT NOT NULL DEFAULT '',
  custom_reply_text TEXT NOT NULL DEFAULT '',
  payload_key TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ig_ice_breakers_store
  ON ig_ice_breakers (store_slug, sort_order ASC);
