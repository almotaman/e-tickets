-- Allow per-service prices in any currency code (ISO or custom) alongside legacy price_egp/price_sdg columns
ALTER TABLE services ADD COLUMN prices_json TEXT NOT NULL DEFAULT '{}';
