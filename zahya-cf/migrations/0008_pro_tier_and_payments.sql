-- Migration v8: Zahya Pro Tier (1,500 EGP/mo), founder payout settings, and manual transfer receipt verification

ALTER TABLE providers ADD COLUMN plan_tier TEXT NOT NULL DEFAULT 'free';
ALTER TABLE providers ADD COLUMN pro_expires_at TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS platform_billing_settings (
  id TEXT PRIMARY KEY,
  price_egp INTEGER NOT NULL DEFAULT 1500,
  instapay_handle TEXT NOT NULL DEFAULT '',
  vodafone_cash_number TEXT NOT NULL DEFAULT '',
  bankak_account TEXT NOT NULL DEFAULT '',
  bankak_account_name TEXT NOT NULL DEFAULT '',
  payment_notes TEXT NOT NULL DEFAULT '',
  updated_by TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT ''
);

INSERT OR IGNORE INTO platform_billing_settings (
  id, price_egp, instapay_handle, vodafone_cash_number, bankak_account, bankak_account_name, payment_notes, updated_by, updated_at
) VALUES ('default', 1500, '', '', '', '', '', '', '');

CREATE TABLE IF NOT EXISTS pro_upgrade_requests (
  id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL,
  store_slug TEXT NOT NULL,
  store_name TEXT NOT NULL,
  owner_email TEXT NOT NULL DEFAULT '',
  submitted_by_user_id TEXT NOT NULL DEFAULT '',
  submitted_by_email TEXT NOT NULL DEFAULT '',
  plan_tier TEXT NOT NULL DEFAULT 'pro',
  amount_egp INTEGER NOT NULL DEFAULT 1500,
  payment_method TEXT NOT NULL,
  sender_reference TEXT NOT NULL DEFAULT '',
  receipt_url TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  review_note TEXT NOT NULL DEFAULT '',
  reviewed_by TEXT NOT NULL DEFAULT '',
  reviewed_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_pro_upgrades_status_created
  ON pro_upgrade_requests (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_pro_upgrades_provider_created
  ON pro_upgrade_requests (provider_id, created_at DESC);
