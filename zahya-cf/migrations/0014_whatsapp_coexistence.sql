-- Migration v14: Multi-platform Zernio connections (Instagram + WhatsApp Coexistence) per store
-- Keeps existing Instagram rows cleanly on platform = 'instagram' while allowing each store to
-- simultaneously connect an Instagram account and a WhatsApp Business number via Coexistence QR.

DROP INDEX IF EXISTS idx_zernio_connections_unique_slug;
DROP INDEX IF EXISTS idx_zernio_connections_unique_ig_handle;

ALTER TABLE zernio_connections ADD COLUMN platform TEXT NOT NULL DEFAULT 'instagram';

CREATE UNIQUE INDEX IF NOT EXISTS idx_zernio_connections_unique_store_platform
  ON zernio_connections (store_slug, platform);

CREATE UNIQUE INDEX IF NOT EXISTS idx_zernio_connections_unique_platform_handle
  ON zernio_connections (platform, LOWER(ig_handle))
  WHERE status = 'connected' AND ig_handle != '';

ALTER TABLE dm_conversations ADD COLUMN platform TEXT NOT NULL DEFAULT 'instagram';
