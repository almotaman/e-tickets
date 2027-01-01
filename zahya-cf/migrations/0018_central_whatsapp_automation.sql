-- Migration 0018: Central Zahya WhatsApp Automation, Per-Store Cancel Rescue Incentives, Client Reviews & Limit Tracking

ALTER TABLE providers ADD COLUMN cancel_rescue_enabled INTEGER NOT NULL DEFAULT 1;
ALTER TABLE providers ADD COLUMN cancel_rescue_incentive TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS central_wa_config (
  id TEXT PRIMARY KEY,
  zernio_account_id TEXT NOT NULL DEFAULT '',
  zernio_profile_id TEXT NOT NULL DEFAULT '',
  phone_display TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 0,
  meta_daily_tier INTEGER NOT NULL DEFAULT 250,
  cf_paid_plan INTEGER NOT NULL DEFAULT 0,
  usd_to_egp REAL NOT NULL DEFAULT 50,
  steps_json TEXT NOT NULL DEFAULT '[]',
  flows_json TEXT NOT NULL DEFAULT '{}',
  last_rate_limit INTEGER NOT NULL DEFAULT 60,
  last_rate_remaining INTEGER NOT NULL DEFAULT 60,
  last_rate_reset TEXT NOT NULL DEFAULT '',
  last_cron_at TEXT NOT NULL DEFAULT '',
  last_cron_subrequests INTEGER NOT NULL DEFAULT 0,
  last_cron_sent INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS central_wa_dispatches (
  id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL DEFAULT '',
  provider_id TEXT NOT NULL DEFAULT '',
  store_slug TEXT NOT NULL DEFAULT '',
  recipient_phone TEXT NOT NULL,
  step_id TEXT NOT NULL,
  template_name TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'UTILITY',
  country_code TEXT NOT NULL DEFAULT 'EG',
  estimated_cost_usd REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'sent',
  external_message_id TEXT NOT NULL DEFAULT '',
  error_text TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_central_wa_dispatches_booking_step
  ON central_wa_dispatches (booking_id, step_id, status);
CREATE INDEX IF NOT EXISTS idx_central_wa_dispatches_created
  ON central_wa_dispatches (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_central_wa_dispatches_phone_created
  ON central_wa_dispatches (recipient_phone, created_at DESC);

CREATE TABLE IF NOT EXISTS booking_reviews (
  id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  store_slug TEXT NOT NULL,
  client_name TEXT NOT NULL DEFAULT '',
  client_phone TEXT NOT NULL DEFAULT '',
  service_summary TEXT NOT NULL DEFAULT '',
  rating_bucket TEXT NOT NULL,
  rating_score INTEGER NOT NULL DEFAULT 5,
  comment_text TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'awaiting_comment',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_booking_reviews_provider_created
  ON booking_reviews (provider_id, created_at DESC);

CREATE TABLE IF NOT EXISTS central_wa_sessions (
  phone TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL DEFAULT '',
  provider_id TEXT NOT NULL DEFAULT '',
  store_slug TEXT NOT NULL DEFAULT '',
  flow_state TEXT NOT NULL DEFAULT 'idle',
  draft_date TEXT NOT NULL DEFAULT '',
  review_id TEXT NOT NULL DEFAULT '',
  preferred_lang TEXT NOT NULL DEFAULT 'ar',
  window_expires_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS central_wa_optouts (
  phone TEXT PRIMARY KEY,
  created_at TEXT NOT NULL
);
