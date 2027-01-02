import assert from 'node:assert/strict';
import test from 'node:test';
import type { ProviderRow } from './db.ts';
import { signIgBookingContextToken, verifyIgBookingContextToken } from './igLinkToken.ts';
import {
  cascadeProviderSlugRename,
  findActiveProviderBySlugOrAlias,
  listProviderAllowedSlugs,
  resolveUniqueStoreSlug,
} from './storeSlug.ts';

function createSlugMockDb() {
  const providers: Array<ProviderRow> = [
    {
      id: 'prv_1',
      slug: 'old-salon',
      name: 'Old Salon',
      email: 'a@example.com',
      password_hash: 'clerk_managed',
      tagline: '',
      business_type: 'salon',
      logo_url: '',
      accent_color: '#1c1917',
      studio_address: '',
      studio_maps_url: '',
      whatsapp_number: '201012345678',
      instagram_handle: '',
      instapay_handle: '',
      vodafone_cash_number: '',
      bankak_account: '',
      currency_mode: 'EGP',
      deposit_percent: 0,
      offers_home_service: 0,
      open_hour: 10,
      close_hour: 22,
      working_days: '[]',
      service_categories: '[]',
      is_active: 1,
      created_at: '2027-01-01T00:00:00.000Z',
    },
    {
      id: 'prv_2',
      slug: 'melanin',
      name: 'MELANIN',
      email: 'b@example.com',
      password_hash: 'clerk_managed',
      tagline: '',
      business_type: 'salon',
      logo_url: '',
      accent_color: '#1c1917',
      studio_address: '',
      studio_maps_url: '',
      whatsapp_number: '201099999999',
      instagram_handle: '',
      instapay_handle: '',
      vodafone_cash_number: '',
      bankak_account: '',
      currency_mode: 'EGP',
      deposit_percent: 0,
      offers_home_service: 0,
      open_hour: 10,
      close_hour: 22,
      working_days: '[]',
      service_categories: '[]',
      is_active: 1,
      created_at: '2027-01-01T00:00:00.000Z',
    },
  ];
  const aliases = new Map<string, string>(); // old_slug -> provider_id
  const storeSlugTables: Record<string, Array<{ store_slug: string }>> = {
    zernio_connections: [{ store_slug: 'old-salon' }],
    dm_conversations: [{ store_slug: 'old-salon' }],
    dm_messages: [{ store_slug: 'old-salon' }],
    dm_message_templates: [{ store_slug: 'old-salon' }],
    ig_automation_rules: [{ store_slug: 'old-salon' }],
    ig_ice_breakers: [{ store_slug: 'old-salon' }],
    analytics_events: [{ store_slug: 'old-salon' }],
    whatsapp_extra_message_units: [{ store_slug: 'old-salon' }],
    central_wa_dispatches: [{ store_slug: 'old-salon' }],
    booking_reviews: [{ store_slug: 'old-salon' }],
    central_wa_sessions: [{ store_slug: 'old-salon' }],
  };
  const upgrades = [{ provider_id: 'prv_1', store_slug: 'old-salon', store_name: 'Old Salon' }];
  const quotaCache = [{ store_slug: 'old-salon' }];

  const db = {
    prepare(sql: string) {
      const norm = sql.replace(/\s+/g, ' ').trim();
      const runner = (params: unknown[]) => ({
        async first<T>() {
          if (norm.startsWith('SELECT * FROM providers WHERE slug = ?')) {
            const found = providers.find((p) => p.slug === params[0] && p.is_active === 1);
            return (found ?? null) as unknown as T;
          }
          if (norm.includes('FROM provider_slug_aliases a JOIN providers p')) {
            const pid = aliases.get(String(params[0]));
            const found = pid ? providers.find((p) => p.id === pid && p.is_active === 1) : null;
            return (found ?? null) as unknown as T;
          }
          return null as unknown as T;
        },
        async all<T>() {
          if (norm.startsWith('SELECT slug FROM providers WHERE')) {
            const base = String(params[0]);
            const exclude = params[2] ? String(params[2]) : '';
            const results = providers
              .filter((p) => p.id !== exclude && (p.slug === base || p.slug.startsWith(`${base}-`)))
              .map((p) => ({ slug: p.slug }));
            return { results: results as unknown as T[] };
          }
          if (norm.startsWith('SELECT old_slug FROM provider_slug_aliases WHERE provider_id = ?')) {
            const pid = String(params[0]);
            const results: Array<{ old_slug: string }> = [];
            for (const [oldSlug, ownerPid] of aliases.entries()) {
              if (ownerPid === pid) results.push({ old_slug: oldSlug });
            }
            return { results: results as unknown as T[] };
          }
          return { results: [] as T[] };
        },
        async run() {
          if (norm.startsWith('DELETE FROM provider_slug_aliases WHERE old_slug = ?')) {
            aliases.delete(String(params[0]));
          } else if (norm.startsWith('INSERT INTO provider_slug_aliases')) {
            aliases.set(String(params[0]), String(params[1]));
          } else if (norm.startsWith('UPDATE pro_upgrade_requests SET store_slug = ?')) {
            for (const u of upgrades) {
              if (u.provider_id === params[params.length - 2] || u.store_slug === params[params.length - 1]) {
                u.store_slug = String(params[0]);
                if (params.length === 4) u.store_name = String(params[1]);
              }
            }
          } else if (norm.startsWith('DELETE FROM whatsapp_monthly_quota_cache WHERE store_slug = ?')) {
            const idx = quotaCache.findIndex((q) => q.store_slug === params[0]);
            if (idx >= 0) quotaCache.splice(idx, 1);
          } else {
            const m = /^UPDATE ([a-z_]+) SET store_slug = \? WHERE store_slug = \?$/.exec(norm);
            if (m && storeSlugTables[m[1]]) {
              for (const row of storeSlugTables[m[1]]) {
                if (row.store_slug === params[1]) row.store_slug = String(params[0]);
              }
            }
          }
          return { success: true };
        },
      });
      return {
        ...runner([]),
        bind(...params: unknown[]) {
          return runner(params);
        },
      };
    },
  } as unknown as D1Database;

  return { db, providers, aliases, storeSlugTables, upgrades, quotaCache };
}

test('resolveUniqueStoreSlug preserves own slug, avoids collisions with -2/-3, and cascades renames with aliases', async () => {
  const { db, providers, aliases, storeSlugTables, upgrades, quotaCache } = createSlugMockDb();

  // No-op rename keeps own slug
  assert.equal(await resolveUniqueStoreSlug(db, 'MELANIN', 'prv_2'), 'melanin');

  // Collision with existing store appends -2
  assert.equal(await resolveUniqueStoreSlug(db, 'MELANIN', 'prv_1'), 'melanin-2');

  // Rename prv_1 from old-salon -> rashma-piercings
  const newSlug = await resolveUniqueStoreSlug(db, 'rashma_piercings', 'prv_1');
  assert.equal(newSlug, 'rashma-piercings');
  providers[0].slug = newSlug;
  await cascadeProviderSlugRename(db, 'prv_1', 'old-salon', newSlug, 'rashma_piercings');

  assert.equal(aliases.get('old-salon'), 'prv_1');
  for (const [table, rows] of Object.entries(storeSlugTables)) {
    assert.equal(rows[0].store_slug, 'rashma-piercings', `Expected ${table} to cascade to rashma-piercings`);
  }
  assert.equal(upgrades[0].store_slug, 'rashma-piercings');
  assert.equal(upgrades[0].store_name, 'rashma_piercings');
  assert.equal(quotaCache.length, 0);

  // Old link still resolves via alias
  const byAlias = await findActiveProviderBySlugOrAlias(db, 'old-salon');
  assert.equal(byAlias.provider?.id, 'prv_1');
  assert.equal(byAlias.matchedViaAlias, true);

  // Pre-rename IG booking token still verifies against allowed slugs
  const allowed = await listProviderAllowedSlugs(db, 'prv_1', 'rashma-piercings');
  assert.deepEqual(allowed.sort(), ['old-salon', 'rashma-piercings']);

  const token = await signIgBookingContextToken(
    { storeSlug: 'old-salon', senderId: 'u_1', accountId: 'acc_1' },
    'test_secret',
  );
  const verified = await verifyIgBookingContextToken(token, 'test_secret', {
    expectedStoreSlug: allowed,
  });
  assert.ok(verified);
  assert.equal(verified!.s, 'old-salon');
});
