-- Migration v5: Per-store DM menu pagination mode ('chunked' | 'paged') & paged cursor tracking

ALTER TABLE providers ADD COLUMN dm_menu_mode TEXT NOT NULL DEFAULT 'chunked';
ALTER TABLE dm_conversations ADD COLUMN menu_page INTEGER NOT NULL DEFAULT 0;
