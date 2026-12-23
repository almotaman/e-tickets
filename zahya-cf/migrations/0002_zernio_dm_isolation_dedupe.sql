-- Migration v2: Tenant isolation by (store_slug, zernio_account_id, sender_id) & inbound/outbound turn deduplication

-- 1. Ensure each store has at most one canonical zernio_connections row and remove stale unlinked duplicates
DELETE FROM zernio_connections
WHERE id NOT IN (
  SELECT id FROM (
    SELECT id,
           ROW_NUMBER() OVER (
             PARTITION BY store_slug
             ORDER BY CASE WHEN status = 'connected' AND zernio_account_id IS NOT NULL THEN 0 ELSE 1 END,
                      updated_at DESC,
                      connected_at DESC
           ) AS rn
    FROM zernio_connections
  )
  WHERE rn = 1
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_zernio_connections_unique_slug
  ON zernio_connections (store_slug);

-- 2. Scope dm_conversations tightly by (store_slug, zernio_account_id, sender_id) + turn dedupe columns
ALTER TABLE dm_conversations ADD COLUMN zernio_account_id TEXT NOT NULL DEFAULT '';
ALTER TABLE dm_conversations ADD COLUMN last_inbound_message_id TEXT NOT NULL DEFAULT '';
ALTER TABLE dm_conversations ADD COLUMN last_reply_text TEXT NOT NULL DEFAULT '';
ALTER TABLE dm_conversations ADD COLUMN last_reply_at TEXT NOT NULL DEFAULT '';

UPDATE dm_conversations
SET zernio_account_id = COALESCE(
  (
    SELECT zernio_account_id
    FROM zernio_connections
    WHERE zernio_connections.store_slug = dm_conversations.store_slug
      AND zernio_account_id IS NOT NULL
    LIMIT 1
  ),
  ''
)
WHERE zernio_account_id = '';

CREATE INDEX IF NOT EXISTS idx_dm_conversations_tenant_sender
  ON dm_conversations (store_slug, zernio_account_id, sender_id);

-- 3. Upsert connected rashma_piercings (store_slug = 'lubna-store') Zernio IG account & profile
INSERT INTO zernio_connections (
  id, store_slug, zernio_profile_id, zernio_account_id, ig_handle, status, connected_at, updated_at
) VALUES (
  'zc_lubna_rashma',
  'lubna-store',
  '6b2a87963071d57621d22038',
  '6b2a87a0d192aa489d38af41',
  '@rashma_piercings',
  'connected',
  datetime('now'),
  datetime('now')
)
ON CONFLICT(store_slug) DO UPDATE SET
  zernio_profile_id = excluded.zernio_profile_id,
  zernio_account_id = excluded.zernio_account_id,
  ig_handle = CASE WHEN zernio_connections.ig_handle != '' THEN zernio_connections.ig_handle ELSE excluded.ig_handle END,
  status = 'connected',
  connected_at = CASE WHEN zernio_connections.connected_at != '' THEN zernio_connections.connected_at ELSE excluded.connected_at END,
  updated_at = datetime('now');
