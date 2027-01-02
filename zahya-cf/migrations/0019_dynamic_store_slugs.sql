-- Migration v19: Dynamic store URL slugs aligned with store name + alias redirect table

CREATE TABLE IF NOT EXISTS provider_slug_aliases (
  old_slug TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_provider_slug_aliases_provider
  ON provider_slug_aliases (provider_id);

-- Backfill 1: MELANIN (prv_877ce1e2594d4a31ac36ca80d35bef0e): saha-beauty-atelier -> melanin
INSERT OR IGNORE INTO provider_slug_aliases (old_slug, provider_id)
SELECT 'saha-beauty-atelier', id
FROM providers
WHERE id = 'prv_877ce1e2594d4a31ac36ca80d35bef0e'
  AND slug = 'saha-beauty-atelier'
  AND NOT EXISTS (SELECT 1 FROM providers WHERE slug = 'melanin');

UPDATE zernio_connections SET store_slug = 'melanin'
WHERE store_slug = 'saha-beauty-atelier'
  AND EXISTS (SELECT 1 FROM providers WHERE id = 'prv_877ce1e2594d4a31ac36ca80d35bef0e' AND slug = 'saha-beauty-atelier')
  AND NOT EXISTS (SELECT 1 FROM providers WHERE slug = 'melanin');

UPDATE dm_conversations SET store_slug = 'melanin'
WHERE store_slug = 'saha-beauty-atelier'
  AND EXISTS (SELECT 1 FROM providers WHERE id = 'prv_877ce1e2594d4a31ac36ca80d35bef0e' AND slug = 'saha-beauty-atelier')
  AND NOT EXISTS (SELECT 1 FROM providers WHERE slug = 'melanin');

UPDATE dm_messages SET store_slug = 'melanin'
WHERE store_slug = 'saha-beauty-atelier'
  AND EXISTS (SELECT 1 FROM providers WHERE id = 'prv_877ce1e2594d4a31ac36ca80d35bef0e' AND slug = 'saha-beauty-atelier')
  AND NOT EXISTS (SELECT 1 FROM providers WHERE slug = 'melanin');

UPDATE dm_message_templates SET store_slug = 'melanin'
WHERE store_slug = 'saha-beauty-atelier'
  AND EXISTS (SELECT 1 FROM providers WHERE id = 'prv_877ce1e2594d4a31ac36ca80d35bef0e' AND slug = 'saha-beauty-atelier')
  AND NOT EXISTS (SELECT 1 FROM providers WHERE slug = 'melanin');

UPDATE pro_upgrade_requests SET store_slug = 'melanin'
WHERE (provider_id = 'prv_877ce1e2594d4a31ac36ca80d35bef0e' OR store_slug = 'saha-beauty-atelier')
  AND EXISTS (SELECT 1 FROM providers WHERE id = 'prv_877ce1e2594d4a31ac36ca80d35bef0e' AND slug = 'saha-beauty-atelier')
  AND NOT EXISTS (SELECT 1 FROM providers WHERE slug = 'melanin');

UPDATE ig_automation_rules SET store_slug = 'melanin'
WHERE store_slug = 'saha-beauty-atelier'
  AND EXISTS (SELECT 1 FROM providers WHERE id = 'prv_877ce1e2594d4a31ac36ca80d35bef0e' AND slug = 'saha-beauty-atelier')
  AND NOT EXISTS (SELECT 1 FROM providers WHERE slug = 'melanin');

UPDATE ig_ice_breakers SET store_slug = 'melanin'
WHERE store_slug = 'saha-beauty-atelier'
  AND EXISTS (SELECT 1 FROM providers WHERE id = 'prv_877ce1e2594d4a31ac36ca80d35bef0e' AND slug = 'saha-beauty-atelier')
  AND NOT EXISTS (SELECT 1 FROM providers WHERE slug = 'melanin');

UPDATE analytics_events SET store_slug = 'melanin'
WHERE store_slug = 'saha-beauty-atelier'
  AND EXISTS (SELECT 1 FROM providers WHERE id = 'prv_877ce1e2594d4a31ac36ca80d35bef0e' AND slug = 'saha-beauty-atelier')
  AND NOT EXISTS (SELECT 1 FROM providers WHERE slug = 'melanin');

UPDATE whatsapp_extra_message_units SET store_slug = 'melanin'
WHERE store_slug = 'saha-beauty-atelier'
  AND EXISTS (SELECT 1 FROM providers WHERE id = 'prv_877ce1e2594d4a31ac36ca80d35bef0e' AND slug = 'saha-beauty-atelier')
  AND NOT EXISTS (SELECT 1 FROM providers WHERE slug = 'melanin');

DELETE FROM whatsapp_monthly_quota_cache
WHERE store_slug = 'saha-beauty-atelier'
  AND EXISTS (SELECT 1 FROM providers WHERE id = 'prv_877ce1e2594d4a31ac36ca80d35bef0e' AND slug = 'saha-beauty-atelier')
  AND NOT EXISTS (SELECT 1 FROM providers WHERE slug = 'melanin');

UPDATE central_wa_dispatches SET store_slug = 'melanin'
WHERE store_slug = 'saha-beauty-atelier'
  AND EXISTS (SELECT 1 FROM providers WHERE id = 'prv_877ce1e2594d4a31ac36ca80d35bef0e' AND slug = 'saha-beauty-atelier')
  AND NOT EXISTS (SELECT 1 FROM providers WHERE slug = 'melanin');

UPDATE booking_reviews SET store_slug = 'melanin'
WHERE store_slug = 'saha-beauty-atelier'
  AND EXISTS (SELECT 1 FROM providers WHERE id = 'prv_877ce1e2594d4a31ac36ca80d35bef0e' AND slug = 'saha-beauty-atelier')
  AND NOT EXISTS (SELECT 1 FROM providers WHERE slug = 'melanin');

UPDATE central_wa_sessions SET store_slug = 'melanin'
WHERE store_slug = 'saha-beauty-atelier'
  AND EXISTS (SELECT 1 FROM providers WHERE id = 'prv_877ce1e2594d4a31ac36ca80d35bef0e' AND slug = 'saha-beauty-atelier')
  AND NOT EXISTS (SELECT 1 FROM providers WHERE slug = 'melanin');

UPDATE providers SET slug = 'melanin'
WHERE id = 'prv_877ce1e2594d4a31ac36ca80d35bef0e'
  AND slug = 'saha-beauty-atelier'
  AND NOT EXISTS (SELECT 1 FROM providers WHERE slug = 'melanin');

-- Backfill 2: rashma_piercings (prv_d2097830fa744c7d97af403d5dc24cbd): lubna-store -> rashma-piercings
INSERT OR IGNORE INTO provider_slug_aliases (old_slug, provider_id)
SELECT 'lubna-store', id
FROM providers
WHERE id = 'prv_d2097830fa744c7d97af403d5dc24cbd'
  AND slug = 'lubna-store'
  AND NOT EXISTS (SELECT 1 FROM providers WHERE slug = 'rashma-piercings');

UPDATE zernio_connections SET store_slug = 'rashma-piercings'
WHERE store_slug = 'lubna-store'
  AND EXISTS (SELECT 1 FROM providers WHERE id = 'prv_d2097830fa744c7d97af403d5dc24cbd' AND slug = 'lubna-store')
  AND NOT EXISTS (SELECT 1 FROM providers WHERE slug = 'rashma-piercings');

UPDATE dm_conversations SET store_slug = 'rashma-piercings'
WHERE store_slug = 'lubna-store'
  AND EXISTS (SELECT 1 FROM providers WHERE id = 'prv_d2097830fa744c7d97af403d5dc24cbd' AND slug = 'lubna-store')
  AND NOT EXISTS (SELECT 1 FROM providers WHERE slug = 'rashma-piercings');

UPDATE dm_messages SET store_slug = 'rashma-piercings'
WHERE store_slug = 'lubna-store'
  AND EXISTS (SELECT 1 FROM providers WHERE id = 'prv_d2097830fa744c7d97af403d5dc24cbd' AND slug = 'lubna-store')
  AND NOT EXISTS (SELECT 1 FROM providers WHERE slug = 'rashma-piercings');

UPDATE dm_message_templates SET store_slug = 'rashma-piercings'
WHERE store_slug = 'lubna-store'
  AND EXISTS (SELECT 1 FROM providers WHERE id = 'prv_d2097830fa744c7d97af403d5dc24cbd' AND slug = 'lubna-store')
  AND NOT EXISTS (SELECT 1 FROM providers WHERE slug = 'rashma-piercings');

UPDATE pro_upgrade_requests SET store_slug = 'rashma-piercings'
WHERE (provider_id = 'prv_d2097830fa744c7d97af403d5dc24cbd' OR store_slug = 'lubna-store')
  AND EXISTS (SELECT 1 FROM providers WHERE id = 'prv_d2097830fa744c7d97af403d5dc24cbd' AND slug = 'lubna-store')
  AND NOT EXISTS (SELECT 1 FROM providers WHERE slug = 'rashma-piercings');

UPDATE ig_automation_rules SET store_slug = 'rashma-piercings'
WHERE store_slug = 'lubna-store'
  AND EXISTS (SELECT 1 FROM providers WHERE id = 'prv_d2097830fa744c7d97af403d5dc24cbd' AND slug = 'lubna-store')
  AND NOT EXISTS (SELECT 1 FROM providers WHERE slug = 'rashma-piercings');

UPDATE ig_ice_breakers SET store_slug = 'rashma-piercings'
WHERE store_slug = 'lubna-store'
  AND EXISTS (SELECT 1 FROM providers WHERE id = 'prv_d2097830fa744c7d97af403d5dc24cbd' AND slug = 'lubna-store')
  AND NOT EXISTS (SELECT 1 FROM providers WHERE slug = 'rashma-piercings');

UPDATE analytics_events SET store_slug = 'rashma-piercings'
WHERE store_slug = 'lubna-store'
  AND EXISTS (SELECT 1 FROM providers WHERE id = 'prv_d2097830fa744c7d97af403d5dc24cbd' AND slug = 'lubna-store')
  AND NOT EXISTS (SELECT 1 FROM providers WHERE slug = 'rashma-piercings');

UPDATE whatsapp_extra_message_units SET store_slug = 'rashma-piercings'
WHERE store_slug = 'lubna-store'
  AND EXISTS (SELECT 1 FROM providers WHERE id = 'prv_d2097830fa744c7d97af403d5dc24cbd' AND slug = 'lubna-store')
  AND NOT EXISTS (SELECT 1 FROM providers WHERE slug = 'rashma-piercings');

DELETE FROM whatsapp_monthly_quota_cache
WHERE store_slug = 'lubna-store'
  AND EXISTS (SELECT 1 FROM providers WHERE id = 'prv_d2097830fa744c7d97af403d5dc24cbd' AND slug = 'lubna-store')
  AND NOT EXISTS (SELECT 1 FROM providers WHERE slug = 'rashma-piercings');

UPDATE central_wa_dispatches SET store_slug = 'rashma-piercings'
WHERE store_slug = 'lubna-store'
  AND EXISTS (SELECT 1 FROM providers WHERE id = 'prv_d2097830fa744c7d97af403d5dc24cbd' AND slug = 'lubna-store')
  AND NOT EXISTS (SELECT 1 FROM providers WHERE slug = 'rashma-piercings');

UPDATE booking_reviews SET store_slug = 'rashma-piercings'
WHERE store_slug = 'lubna-store'
  AND EXISTS (SELECT 1 FROM providers WHERE id = 'prv_d2097830fa744c7d97af403d5dc24cbd' AND slug = 'lubna-store')
  AND NOT EXISTS (SELECT 1 FROM providers WHERE slug = 'rashma-piercings');

UPDATE central_wa_sessions SET store_slug = 'rashma-piercings'
WHERE store_slug = 'lubna-store'
  AND EXISTS (SELECT 1 FROM providers WHERE id = 'prv_d2097830fa744c7d97af403d5dc24cbd' AND slug = 'lubna-store')
  AND NOT EXISTS (SELECT 1 FROM providers WHERE slug = 'rashma-piercings');

UPDATE providers SET slug = 'rashma-piercings'
WHERE id = 'prv_d2097830fa744c7d97af403d5dc24cbd'
  AND slug = 'lubna-store'
  AND NOT EXISTS (SELECT 1 FROM providers WHERE slug = 'rashma-piercings');
