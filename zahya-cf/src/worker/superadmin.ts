import {
  auditZernioLiveState,
  disconnectZernioAccountByAdmin,
  handleAdminDmHandoffRoutes,
  handleAdminDmTemplateRoutes,
  handleAdminIgGrowthRoutes,
  handleMerchantZernioRoutes,
  loadDmHandoffsForStore,
  type ZernioEnv,
} from './zernio.ts';
import { loadSuperadminAnalytics } from './analytics.ts';
import { handleSuperadminCentralWaRoutes } from './centralWa.ts';
import { mapProviderRow, type ProviderRow } from './db.ts';
import { buildZahyaHqAuth, buildZahyaHqProviderRow, getZahyaHqVirtualOffers } from './zahyaHq.ts';
import { ZAHYA_HQ_STORE_SLUG } from '../shared/zahyaHq.ts';
import { verifyClerkRequest } from './clerkAuth.ts';
import { storeUploadedImageInD1 } from './media.ts';
import {
  handleSuperadminProRoutes,
  loadAllProUpgradeRequests,
  loadProBillingSettings,
} from './proPlanWorker.ts';
import { cleanCurrencyCode } from '../shared/pricing.ts';
import { computeNextProExpiryIso, isProviderProActive } from '../shared/proPlan.ts';
import { DEFAULT_SITE_CONFIG, normalizeSiteConfig } from '../shared/siteConfig.ts';
import type { SiteConfig } from '../shared/types.ts';

export async function loadSiteConfig(db: D1Database): Promise<SiteConfig> {
  try {
    const row = await db
      .prepare("SELECT config_json FROM site_config WHERE id = 'default' LIMIT 1")
      .first<{ config_json: string }>();
    if (!row?.config_json) return { ...DEFAULT_SITE_CONFIG };
    const parsed = JSON.parse(row.config_json) as unknown;
    return normalizeSiteConfig(parsed);
  } catch {
    return { ...DEFAULT_SITE_CONFIG };
  }
}

export const ROOT_SUPERADMIN_EMAIL = 'almotamanabdalbagy@gmail.com';
export const ROOT_SUPERADMIN_CLERK_ID = 'user_3NfMalOwNy1Aqny95RMVQFJRPpz';

export interface SuperadminTeamRow {
  id: string;
  email: string;
  role: string;
  note: string;
  added_by: string;
  created_at: string;
}

export interface SuperadminIdentity {
  email: string;
  clerkUserId: string;
  role: 'owner' | 'team';
}

export interface SuperadminEnv extends ZernioEnv {
  DB: D1Database;
  CLERK_ISSUER?: string;
  SUPERADMIN_EMAILS?: string;
}

export function parseExtraSuperadminEmails(raw?: string): Set<string> {
  if (!raw) return new Set();
  return new Set(
    raw
      .split(',')
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean),
  );
}

export async function resolveSuperadmin(
  request: Request,
  env: SuperadminEnv,
): Promise<SuperadminIdentity | null> {
  const clerk = await verifyClerkRequest(request, env, { resolveEmailViaUserInfo: true });
  if (!clerk) return null;

  const email = clerk.email.trim().toLowerCase();
  const extraEmails = parseExtraSuperadminEmails(env.SUPERADMIN_EMAILS);

  if (
    clerk.clerkUserId === ROOT_SUPERADMIN_CLERK_ID ||
    email === ROOT_SUPERADMIN_EMAIL ||
    (email && extraEmails.has(email))
  ) {
    return {
      email: email || ROOT_SUPERADMIN_EMAIL,
      clerkUserId: clerk.clerkUserId,
      role: 'owner',
    };
  }

  if (email) {
    const member = await env.DB.prepare(
      'SELECT id, email, role FROM superadmin_team WHERE LOWER(email) = ? LIMIT 1',
    )
      .bind(email)
      .first<Pick<SuperadminTeamRow, 'id' | 'email' | 'role'>>();
    if (member) {
      return {
        email,
        clerkUserId: clerk.clerkUserId,
        role: member.role === 'owner' ? 'owner' : 'team',
      };
    }
  }

  return null;
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  const parsed = (await request.json().catch(() => null)) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  return parsed as Record<string, unknown>;
}

interface ProviderCurrencyRevRow {
  provider_id: string;
  currency: string;
  revenue: number;
}

interface ProviderAggRow extends ProviderRow {
  services_count: number;
  photos_count: number;
  bookings_count: number;
  active_bookings_count: number;
  revenue_egp: number;
  revenue_sdg: number;
}

export async function handleSuperadminRequest(
  request: Request,
  env: SuperadminEnv,
  path: string,
  method: string,
  bumpSyncVersion: (db: D1Database, providerId: string) => Promise<void>,
): Promise<Response> {
  const clerk = await verifyClerkRequest(request, env, { resolveEmailViaUserInfo: true });
  if (!clerk) {
    return json({ error: 'Sign in with your Clerk account to open Superadmin.' }, 401);
  }

  const viewer = await resolveSuperadmin(request, env);
  if (!viewer) {
    return json(
      {
        error: 'This account is not on the Zahya Superadmin team list.',
        signedInEmail: clerk.email || '',
        clerkUserId: clerk.clerkUserId,
      },
      403,
    );
  }

  if (path === '/api/superadmin/analytics' && method === 'GET') {
    const reqUrl = new URL(request.url);
    const report = await loadSuperadminAnalytics(
      env.DB,
      reqUrl.searchParams.get('range'),
      reqUrl.searchParams.get('storeSlug'),
    );
    return json(report);
  }

  if (path.startsWith('/api/superadmin/central-wa')) {
    const centralRes = await handleSuperadminCentralWaRoutes(request, env, path, method);
    if (centralRes) return centralRes;
  }

  if (path.startsWith('/api/superadmin/ig')) {
    const reqUrl = new URL(request.url);
    const hqAuth = buildZahyaHqAuth(viewer.email, viewer.clerkUserId);
    const hqCatalog = getZahyaHqVirtualOffers();
    const noopBump = async () => {};

    if (path === '/api/superadmin/ig/overview' && method === 'GET') {
      const handoffs = await loadDmHandoffsForStore(env.DB, ZAHYA_HQ_STORE_SLUG);
      return json({
        hqProvider: mapProviderRow(buildZahyaHqProviderRow()),
        hqDestinations: hqCatalog,
        handoffs,
      });
    }

    if (path.startsWith('/api/superadmin/ig/zernio')) {
      const mappedPath = `/api/integrations/zernio${path.slice('/api/superadmin/ig/zernio'.length)}`;
      const res = await handleMerchantZernioRoutes(
        request,
        env,
        hqAuth,
        mappedPath,
        method,
        reqUrl.origin,
        noopBump,
        {
          redirectPath: '/superadmin?tab=instagram&ig=connected',
          profileDescription: 'Zahya Official Platform Account (HQ)',
          skipProCheck: true,
        },
      );
      if (res) return res;
    }

    if (path.startsWith('/api/superadmin/ig/growth')) {
      const mappedPath = `/api/admin/ig-growth${path.slice('/api/superadmin/ig/growth'.length)}`;
      const res = await handleAdminIgGrowthRoutes(request, env, hqAuth, mappedPath, method, noopBump, {
        virtualOffers: hqCatalog,
      });
      if (res) return res;
    }

    if (path.startsWith('/api/superadmin/ig/dm-templates')) {
      const mappedPath = `/api/admin/dm-templates${path.slice('/api/superadmin/ig/dm-templates'.length)}`;
      const res = await handleAdminDmTemplateRoutes(
        request,
        env,
        hqAuth,
        mappedPath,
        method,
        reqUrl.origin,
        noopBump,
      );
      if (res) return res;
    }

    if (path.startsWith('/api/superadmin/ig/dm-handoffs')) {
      const mappedPath = `/api/admin/dm-handoffs${path.slice('/api/superadmin/ig/dm-handoffs'.length)}`;
      const res = await handleAdminDmHandoffRoutes(request, env, hqAuth, mappedPath, method, noopBump);
      if (res) return res;
    }
  }

  if (path === '/api/superadmin/overview' && method === 'GET') {
    const [storesRes, revByCurrRes, teamRes, siteConfig, billingSettings, proUpgradeRequests] = await Promise.all([
      env.DB.prepare(
        `SELECT
          p.*,
          (SELECT COUNT(*) FROM services s WHERE s.provider_id = p.id) AS services_count,
          (SELECT COUNT(*) FROM portfolio_items pf WHERE pf.provider_id = p.id) AS photos_count,
          (SELECT COUNT(*) FROM bookings b WHERE b.provider_id = p.id) AS bookings_count,
          (SELECT COUNT(*) FROM bookings b WHERE b.provider_id = p.id AND b.booking_status IN ('pending', 'confirmed', 'checked_in')) AS active_bookings_count,
          (SELECT COALESCE(SUM(b.total_price), 0) FROM bookings b WHERE b.provider_id = p.id AND b.booking_status != 'cancelled' AND b.currency = 'EGP') AS revenue_egp,
          (SELECT COALESCE(SUM(b.total_price), 0) FROM bookings b WHERE b.provider_id = p.id AND b.booking_status != 'cancelled' AND b.currency = 'SDG') AS revenue_sdg
         FROM providers p
         ORDER BY p.created_at DESC`,
      ).all<ProviderAggRow>(),
      env.DB.prepare(
        `SELECT provider_id, currency, COALESCE(SUM(total_price), 0) AS revenue
         FROM bookings
         WHERE booking_status != 'cancelled'
         GROUP BY provider_id, currency`,
      ).all<ProviderCurrencyRevRow>(),
      env.DB.prepare('SELECT * FROM superadmin_team ORDER BY created_at ASC').all<SuperadminTeamRow>(),
      loadSiteConfig(env.DB),
      loadProBillingSettings(env.DB),
      loadAllProUpgradeRequests(env.DB),
    ]);

    const perStoreRev = new Map<string, Record<string, number>>();
    const platformRevByCurrency: Record<string, number> = {};
    for (const r of revByCurrRes.results ?? []) {
      const code = cleanCurrencyCode(r.currency, 'EGP');
      const amt = Number(r.revenue ?? 0);
      if (amt <= 0) continue;
      const storeMap = perStoreRev.get(r.provider_id) ?? {};
      storeMap[code] = (storeMap[code] ?? 0) + amt;
      perStoreRev.set(r.provider_id, storeMap);
      platformRevByCurrency[code] = (platformRevByCurrency[code] ?? 0) + amt;
    }

    const nowIso = new Date().toISOString();
    const storeRows = storesRes.results ?? [];
    const stores = storeRows.map((row) => {
      const mapped = mapProviderRow(row);
      const activePro = isProviderProActive(mapped, nowIso);
      const storeRevMap = perStoreRev.get(row.id) ?? {};
      return {
        ...mapped,
        ownerEmail: row.email,
        planTier: activePro ? ('pro' as const) : ('free' as const),
        proExpiresAt: mapped.proExpiresAt || '',
        servicesCount: Number(row.services_count ?? 0),
        photosCount: Number(row.photos_count ?? 0),
        bookingsCount: Number(row.bookings_count ?? 0),
        revenueEgp: Number(row.revenue_egp ?? storeRevMap.EGP ?? 0),
        revenueSdg: Number(row.revenue_sdg ?? storeRevMap.SDG ?? 0),
        revenueByCurrency: storeRevMap,
        clerkLinked: Boolean(row.clerk_user_id),
      };
    });

    const proUpgradesWaiting = proUpgradeRequests.filter((r) => r.status === 'pending').length;
    const liveStores = stores.filter((s) => s.isActive).length;
    const stats = {
      totalStores: stores.length,
      liveStores,
      pausedStores: stores.length - liveStores,
      totalServices: stores.reduce((sum, s) => sum + s.servicesCount, 0),
      totalPhotos: stores.reduce((sum, s) => sum + s.photosCount, 0),
      totalBookings: stores.reduce((sum, s) => sum + s.bookingsCount, 0),
      activeBookings: storeRows.reduce((sum, row) => sum + Number(row.active_bookings_count ?? 0), 0),
      proUpgradesWaiting,
      revenueEgp: stores.reduce((sum, s) => sum + s.revenueEgp, 0),
      revenueSdg: stores.reduce((sum, s) => sum + s.revenueSdg, 0),
      revenueByCurrency: platformRevByCurrency,
    };

    const teamRows = (teamRes.results ?? []).map((t) => ({
      id: t.id,
      email: t.email,
      role: t.role === 'owner' ? 'owner' : 'team',
      note: t.note,
      addedBy: t.added_by,
      createdAt: t.created_at,
      protected: t.email.toLowerCase() === ROOT_SUPERADMIN_EMAIL,
    }));

    const hasRootInList = teamRows.some((t) => t.email.toLowerCase() === ROOT_SUPERADMIN_EMAIL);
    const team = hasRootInList
      ? teamRows
      : [
          {
            id: 'root-owner',
            email: ROOT_SUPERADMIN_EMAIL,
            role: 'owner' as const,
            note: 'Founder (Full Access)',
            addedBy: 'system',
            createdAt: '',
            protected: true,
          },
          ...teamRows,
        ];

    return json({ viewer, stats, stores, team, siteConfig, billingSettings, proUpgradeRequests });
  }

  if (path === '/api/superadmin/billing-settings' || path.startsWith('/api/superadmin/pro-upgrades/')) {
    const proHandled = await handleSuperadminProRoutes(
      request,
      env.DB,
      viewer.email,
      path,
      method,
      bumpSyncVersion,
    );
    if (proHandled) return proHandled;
  }

  if (path === '/api/superadmin/site-config' && (method === 'PUT' || method === 'PATCH')) {
    const body = await readBody(request);
    const config = normalizeSiteConfig(body.config ?? body);
    const updatedAt = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO site_config (id, config_json, updated_by, updated_at)
       VALUES ('default', ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         config_json = excluded.config_json,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at`,
    )
      .bind(JSON.stringify(config), viewer.email, updatedAt)
      .run();
    return json({ config, updatedAt });
  }

  if (path === '/api/superadmin/media' && method === 'POST') {
    const fd = await request.formData();
    const fileEntry = fd.get('file');
    if (!(fileEntry instanceof File)) {
      return json({ error: 'Select a logo image file to upload.' }, 400);
    }
    const stored = await storeUploadedImageInD1(env.DB, 'site_brand', fileEntry);
    if (!stored.ok) return json({ error: stored.error }, 400);
    return json({ imageUrl: stored.url }, 201);
  }

  const storeMatch = /^\/api\/superadmin\/stores\/([A-Za-z0-9_-]{4,64})$/.exec(path);
  if (storeMatch) {
    const storeId = storeMatch[1];
    const existing = await env.DB.prepare('SELECT * FROM providers WHERE id = ? LIMIT 1')
      .bind(storeId)
      .first<ProviderRow>();
    if (!existing) return json({ error: 'Store not found.' }, 404);

    if (method === 'PATCH') {
      const body = await readBody(request);
      const isActive =
        body.isActive !== undefined ? (body.isActive ? 1 : 0) : existing.is_active;
      const nextPlanTier =
        body.planTier === 'pro'
          ? 'pro'
          : body.planTier === 'free'
            ? 'free'
            : existing.plan_tier === 'pro'
              ? 'pro'
              : 'free';
      const nextExpiry =
        body.planTier === 'pro'
          ? computeNextProExpiryIso(existing.pro_expires_at)
          : body.planTier === 'free'
            ? ''
            : existing.pro_expires_at || '';

      await env.DB.prepare(
        `UPDATE providers SET
          is_active = ?,
          plan_tier = ?,
          pro_expires_at = ?,
          sync_version = COALESCE(sync_version, 1) + 1
         WHERE id = ?`,
      )
        .bind(isActive, nextPlanTier, nextExpiry, existing.id)
        .run();

      await bumpSyncVersion(env.DB, existing.id);
      const updated = await env.DB.prepare('SELECT * FROM providers WHERE id = ? LIMIT 1')
        .bind(existing.id)
        .first<ProviderRow>();
      return json({ store: updated ? mapProviderRow(updated) : null });
    }

    if (method === 'DELETE') {
      await env.DB.prepare('DELETE FROM provider_slug_aliases WHERE provider_id = ?').bind(existing.id).run().catch(() => {});
      await env.DB.prepare('DELETE FROM pro_upgrade_requests WHERE provider_id = ?').bind(existing.id).run().catch(() => {});
      await env.DB.prepare('DELETE FROM media WHERE provider_id = ?').bind(existing.id).run();
      await env.DB.prepare('DELETE FROM bookings WHERE provider_id = ?').bind(existing.id).run();
      await env.DB.prepare('DELETE FROM portfolio_items WHERE provider_id = ?').bind(existing.id).run();
      await env.DB.prepare('DELETE FROM services WHERE provider_id = ?').bind(existing.id).run();
      await env.DB.prepare('DELETE FROM providers WHERE id = ?').bind(existing.id).run();
      return json({ deleted: true, id: existing.id, name: existing.name });
    }
  }

  if (path === '/api/superadmin/team' && method === 'POST') {
    const body = await readBody(request);
    const email = String(body.email ?? '').trim().toLowerCase();
    const note = String(body.note ?? 'Team member').trim().slice(0, 80) || 'Team member';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 120) {
      return json({ error: 'Enter a valid email address.' }, 400);
    }
    if (email === ROOT_SUPERADMIN_EMAIL) {
      return json({ error: 'Founder email already has permanent owner access.' }, 409);
    }

    const existing = await env.DB.prepare('SELECT id FROM superadmin_team WHERE LOWER(email) = ? LIMIT 1')
      .bind(email)
      .first<{ id: string }>();
    if (existing) {
      return json({ error: 'That email is already on the team.' }, 409);
    }

    const id = `tm_${crypto.randomUUID().replace(/-/g, '')}`;
    const createdAt = new Date().toISOString();
    await env.DB.prepare(
      'INSERT INTO superadmin_team (id, email, role, note, added_by, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
      .bind(id, email, 'team', note, viewer.email, createdAt)
      .run();

    return json(
      {
        member: {
          id,
          email,
          role: 'team',
          note,
          addedBy: viewer.email,
          createdAt,
          protected: false,
        },
      },
      201,
    );
  }

  const teamMatch = /^\/api\/superadmin\/team\/([A-Za-z0-9_-]{3,64})$/.exec(path);
  if (teamMatch && method === 'DELETE') {
    const id = teamMatch[1];
    if (id === 'root-owner') {
      return json({ error: 'Founder owner access cannot be removed.' }, 400);
    }
    const row = await env.DB.prepare('SELECT id, email FROM superadmin_team WHERE id = ? LIMIT 1')
      .bind(id)
      .first<{ id: string; email: string }>();
    if (!row) return json({ error: 'Team member not found.' }, 404);
    if (row.email.toLowerCase() === ROOT_SUPERADMIN_EMAIL) {
      return json({ error: 'Founder owner access cannot be removed.' }, 400);
    }
    await env.DB.prepare('DELETE FROM superadmin_team WHERE id = ?').bind(id).run();
    return json({ deleted: true, id });
  }

  if (path === '/api/superadmin/zernio-audit' && method === 'GET') {
    const report = await auditZernioLiveState(env);
    return json(report);
  }

  if (path === '/api/superadmin/zernio-disconnect' && method === 'POST') {
    const body = await readBody(request);
    const targetAccountId = String(body.accountId ?? '').trim();
    const res = await disconnectZernioAccountByAdmin(env, targetAccountId);
    if (!res.ok) return json(res, 400);
    return json(res);
  }

  return json({ error: 'Not found.' }, 404);
}
