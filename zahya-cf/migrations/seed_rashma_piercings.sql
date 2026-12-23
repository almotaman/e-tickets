-- Safe idempotent seed & verification script for rashma_piercings ('lubna-store')
-- Clear any conflicting unlinked rows if re-linking
DELETE FROM zernio_connections
WHERE store_slug = 'lubna-store'
  AND (zernio_account_id IS NULL OR zernio_account_id = '')
  AND zernio_profile_id != '6b2a87963071d57621d22038';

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
ON CONFLICT(zernio_account_id) DO UPDATE SET
  store_slug = excluded.store_slug,
  zernio_profile_id = excluded.zernio_profile_id,
  ig_handle = CASE WHEN zernio_connections.ig_handle != '' THEN zernio_connections.ig_handle ELSE excluded.ig_handle END,
  status = 'connected',
  updated_at = datetime('now');

SELECT store_slug, zernio_profile_id, zernio_account_id, ig_handle, status, updated_at
FROM zernio_connections
WHERE store_slug IN ('lubna-store', 'saha-beauty-atelier')
ORDER BY store_slug ASC;
