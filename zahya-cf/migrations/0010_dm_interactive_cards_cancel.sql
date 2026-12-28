-- Instagram interactive 3-button greeting, service carousels, mandatory name/phone capture,
-- and IG-scoped cancellation / rescheduling lookup.

ALTER TABLE dm_conversations ADD COLUMN draft_client_name TEXT NOT NULL DEFAULT '';
ALTER TABLE dm_conversations ADD COLUMN draft_client_phone TEXT NOT NULL DEFAULT '';
ALTER TABLE dm_conversations ADD COLUMN draft_flow_mode TEXT NOT NULL DEFAULT 'book';
ALTER TABLE dm_conversations ADD COLUMN draft_cancel_booking_ids TEXT NOT NULL DEFAULT '';

ALTER TABLE bookings ADD COLUMN ig_sender_id TEXT NOT NULL DEFAULT '';
ALTER TABLE bookings ADD COLUMN ig_username TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_bookings_provider_ig
  ON bookings(provider_id, ig_sender_id, booking_status);
