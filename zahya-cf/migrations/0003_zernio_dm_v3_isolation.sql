-- Migration v3: Atomic DM turn leases, exclusive IG-handle/account tenant isolation, preferred language, & cleanup of leaked saha test overlap

CREATE TABLE IF NOT EXISTS dm_turn_leases (
  lease_key TEXT PRIMARY KEY,
  inbound_message_id TEXT NOT NULL DEFAULT '',
  expires_at TEXT NOT NULL
);

ALTER TABLE dm_conversations ADD COLUMN preferred_lang TEXT NOT NULL DEFAULT '';

-- Disconnect stale overlapping saha-beauty-atelier test account (6b2a803efbdc6beac4ce3a9e)
-- which shares the same test Instagram handle as lubna-store (rashma_piercings / 6b2a87a0d192aa489d38af41).
UPDATE zernio_connections
SET status = 'disconnected',
    zernio_account_id = NULL,
    ig_handle = '',
    updated_at = datetime('now')
WHERE store_slug = 'saha-beauty-atelier'
  AND zernio_account_id = '6b2a803efbdc6beac4ce3a9e';

-- Ensure lubna-store (rashma_piercings) remains cleanly mapped to its connected Zernio account & profile
UPDATE zernio_connections
SET zernio_profile_id = '6b2a87963071d57621d22038',
    zernio_account_id = '6b2a87a0d192aa489d38af41',
    status = 'connected',
    updated_at = datetime('now')
WHERE store_slug = 'lubna-store';

-- Enforce that one Zernio account ID and one Instagram handle can only be connected to one active store at a time
CREATE UNIQUE INDEX IF NOT EXISTS idx_zernio_connections_unique_account
  ON zernio_connections (zernio_account_id)
  WHERE status = 'connected' AND zernio_account_id IS NOT NULL AND zernio_account_id != '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_zernio_connections_unique_ig_handle
  ON zernio_connections (LOWER(ig_handle))
  WHERE status = 'connected' AND ig_handle != '';

-- Clean stale leaked DM conversations from dual-webhook overlap so next DM starts fresh
DELETE FROM dm_conversations
WHERE store_slug = 'saha-beauty-atelier'
  AND zernio_account_id = '6b2a803efbdc6beac4ce3a9e';

UPDATE dm_conversations
SET state = 'collecting',
    draft_service_id = '',
    draft_date = '',
    draft_time = '',
    last_inbound_message_id = '',
    last_reply_text = '',
    last_reply_at = '',
    preferred_lang = ''
WHERE store_slug = 'lubna-store'
  AND state != 'booked';
