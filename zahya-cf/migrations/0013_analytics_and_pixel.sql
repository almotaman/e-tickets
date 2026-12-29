-- Migration v13: First-party Pixel analytics, conversion funnels, & optional per-store Meta Pixel ID

ALTER TABLE providers ADD COLUMN meta_pixel_id TEXT NOT NULL DEFAULT '';

ALTER TABLE bookings ADD COLUMN source_channel TEXT NOT NULL DEFAULT '';
ALTER TABLE bookings ADD COLUMN utm_campaign TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS analytics_events (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  visitor_id TEXT NOT NULL DEFAULT '',
  store_slug TEXT NOT NULL DEFAULT '',
  scope TEXT NOT NULL DEFAULT 'store',
  event_type TEXT NOT NULL,
  step_name TEXT NOT NULL DEFAULT '',
  page_path TEXT NOT NULL DEFAULT '',
  target_id TEXT NOT NULL DEFAULT '',
  target_label TEXT NOT NULL DEFAULT '',
  source_channel TEXT NOT NULL DEFAULT '',
  utm_source TEXT NOT NULL DEFAULT '',
  utm_medium TEXT NOT NULL DEFAULT '',
  utm_campaign TEXT NOT NULL DEFAULT '',
  referrer_host TEXT NOT NULL DEFAULT '',
  device_type TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  duration_ms INTEGER NOT NULL DEFAULT 0,
  scroll_pct INTEGER NOT NULL DEFAULT 0,
  meta_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_analytics_store_time
  ON analytics_events (store_slug, created_at DESC, event_type);

CREATE INDEX IF NOT EXISTS idx_analytics_session
  ON analytics_events (session_id, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_analytics_scope_time
  ON analytics_events (scope, created_at DESC, event_type);
