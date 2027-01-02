import { formatStoreSlugBase } from '../shared/slug.ts';
import type { ProviderRow } from './db.ts';

const CASCADE_SLUG_TABLES = [
  'zernio_connections',
  'dm_conversations',
  'dm_messages',
  'dm_message_templates',
  'ig_automation_rules',
  'ig_ice_breakers',
  'analytics_events',
  'whatsapp_extra_message_units',
  'central_wa_dispatches',
  'booking_reviews',
  'central_wa_sessions',
] as const;

export async function resolveUniqueStoreSlug(
  db: D1Database,
  storeName: string,
  excludeProviderId?: string,
): Promise<string> {
  const base = formatStoreSlugBase(storeName);
  const excludeId = (excludeProviderId || '').trim();

  const res = await db
    .prepare(
      excludeId
        ? 'SELECT slug FROM providers WHERE (slug = ? OR slug LIKE ?) AND id != ?'
        : 'SELECT slug FROM providers WHERE slug = ? OR slug LIKE ?',
    )
    .bind(...(excludeId ? [base, `${base}-%`, excludeId] : [base, `${base}-%`]))
    .all<{ slug: string }>()
    .catch(() => ({ results: [] as Array<{ slug: string }> }));

  const taken = new Set((res.results ?? []).map((r) => String(r.slug ?? '').trim().toLowerCase()));
  if (!taken.has(base)) return base;

  for (let n = 2; n <= 99; n++) {
    const candidate = `${base.slice(0, 44)}-${n}`.replace(/-+$/g, '');
    if (!taken.has(candidate)) return candidate;
  }

  return `${base.slice(0, 36)}-${crypto.randomUUID().replace(/-/g, '').slice(0, 6)}`;
}

export async function cascadeProviderSlugRename(
  db: D1Database,
  providerId: string,
  oldSlug: string,
  newSlug: string,
  newName?: string,
): Promise<void> {
  const cleanOld = (oldSlug || '').trim().toLowerCase();
  const cleanNew = (newSlug || '').trim().toLowerCase();
  if (!cleanOld || !cleanNew || cleanOld === cleanNew) return;

  // If the store renamed back to an alias it previously owned, free that alias row first.
  await db
    .prepare('DELETE FROM provider_slug_aliases WHERE old_slug = ?')
    .bind(cleanNew)
    .run()
    .catch(() => {});

  await db
    .prepare(
      `INSERT INTO provider_slug_aliases (old_slug, provider_id, created_at)
       VALUES (?, ?, ?)
       ON CONFLICT(old_slug) DO UPDATE SET
         provider_id = excluded.provider_id,
         created_at = excluded.created_at`,
    )
    .bind(cleanOld, providerId, new Date().toISOString())
    .run()
    .catch(() => {});

  for (const table of CASCADE_SLUG_TABLES) {
    await db
      .prepare(`UPDATE ${table} SET store_slug = ? WHERE store_slug = ?`)
      .bind(cleanNew, cleanOld)
      .run()
      .catch(() => {});
  }

  await db
    .prepare(
      newName
        ? 'UPDATE pro_upgrade_requests SET store_slug = ?, store_name = ? WHERE provider_id = ? OR store_slug = ?'
        : 'UPDATE pro_upgrade_requests SET store_slug = ? WHERE provider_id = ? OR store_slug = ?',
    )
    .bind(...(newName ? [cleanNew, newName, providerId, cleanOld] : [cleanNew, providerId, cleanOld]))
    .run()
    .catch(() => {});

  await db
    .prepare('DELETE FROM whatsapp_monthly_quota_cache WHERE store_slug = ?')
    .bind(cleanOld)
    .run()
    .catch(() => {});
}

export async function findActiveProviderBySlugOrAlias(
  db: D1Database,
  slug: string,
): Promise<{ provider: ProviderRow | null; matchedViaAlias: boolean }> {
  const clean = (slug || '').trim().toLowerCase();
  if (!clean) return { provider: null, matchedViaAlias: false };

  const direct = await db
    .prepare('SELECT * FROM providers WHERE slug = ? AND is_active = 1 LIMIT 1')
    .bind(clean)
    .first<ProviderRow>();
  if (direct) {
    return { provider: direct, matchedViaAlias: false };
  }

  const viaAlias = await db
    .prepare(
      `SELECT p.* FROM provider_slug_aliases a
       JOIN providers p ON p.id = a.provider_id
       WHERE a.old_slug = ? AND p.is_active = 1
       LIMIT 1`,
    )
    .bind(clean)
    .first<ProviderRow>()
    .catch(() => null);

  if (viaAlias) {
    return { provider: viaAlias, matchedViaAlias: true };
  }
  return { provider: null, matchedViaAlias: false };
}

export async function listProviderAllowedSlugs(
  db: D1Database,
  providerId: string,
  currentSlug: string,
): Promise<string[]> {
  const out = new Set<string>();
  const cleanCurrent = (currentSlug || '').trim().toLowerCase();
  if (cleanCurrent) out.add(cleanCurrent);

  const aliasesRes = await db
    .prepare('SELECT old_slug FROM provider_slug_aliases WHERE provider_id = ?')
    .bind(providerId)
    .all<{ old_slug: string }>()
    .catch(() => ({ results: [] as Array<{ old_slug: string }> }));

  for (const row of aliasesRes.results ?? []) {
    const s = String(row.old_slug ?? '').trim().toLowerCase();
    if (s) out.add(s);
  }
  return [...out];
}
