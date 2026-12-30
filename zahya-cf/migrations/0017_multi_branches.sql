-- Migration v17: Multi-branch locations, per-branch service/staff scoping, and booking branch attribution
ALTER TABLE providers ADD COLUMN branches_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE services ADD COLUMN branch_ids TEXT NOT NULL DEFAULT '[]';
ALTER TABLE store_team ADD COLUMN branch_ids TEXT NOT NULL DEFAULT '[]';
ALTER TABLE bookings ADD COLUMN branch_id TEXT NOT NULL DEFAULT '';
ALTER TABLE bookings ADD COLUMN branch_name TEXT NOT NULL DEFAULT '';
ALTER TABLE bookings ADD COLUMN branch_address TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_bookings_provider_branch_date
  ON bookings (provider_id, branch_id, booking_date);
