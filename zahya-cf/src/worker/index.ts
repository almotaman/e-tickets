import {
  cancelBookingRecord,
  purgeExpiredCancelledBookings,
  reactivateBookingRecord,
} from './bookingCleanup.ts';
import {
  hasStorePermission,
  resolveAuthedProviderFromRequest,
  verifyClerkRequest,
} from './clerkAuth.ts';
import { handleMcpRequest, handleProtectedResourceMetadata } from './mcp.ts';
import { handleSuperadminRequest, loadSiteConfig, resolveSuperadmin } from './superadmin.ts';
import { handleAdminProUpgradeRoutes } from './proPlanWorker.ts';
import {
  addDaysYmd,
  computeStaffWorkloads,
  handleAdminTeamAndRolesRoutes,
  handlePublicInviteRoutes,
  loadPublicStaffForProvider,
  loadTeamDashboardData,
} from './teamAdmin.ts';
import {
  dispatchCentralWaForBookingEvent,
  loadAdminReviews,
  processDueCentralWaAutomations,
} from './centralWa.ts';
import {
  handleAdminCrmRoutes,
  handleAdminDmHandoffRoutes,
  handleAdminDmTemplateRoutes,
  handleAdminIgGrowthRoutes,
  handleMerchantZernioRoutes,
  handleZernioWebhook,
  loadDmHandoffsForStore,
  normalizeZernioPlatform,
  sendCrmManualBookingNotification,
  sendInstagramBookingSubmittedAckIfLinked,
  sendInstagramQrPassOnConfirmIfLinked,
  type CrmManualBookingNotifyResult,
} from './zernio.ts';
import { verifyIgBookingContextToken } from './igLinkToken.ts';
import { processDueGreetingFollowups, type DmConversationRow } from './dmBookingBot.ts';
import { encodeQrCheckInPngBytes, encodeServicePlaceholderPngBytes } from './qrPng.ts';
import {
  mapBookingRow,
  mapPortfolioRow,
  mapProviderRow,
  mapServiceRow,
  splitServicesAndOffers,
  type BookingRow,
  type PortfolioRow,
  type ProviderRow,
  type ServiceRow,
} from './db.ts';
import {
  filterBookingsForBranchAvailability,
  getActiveBranches,
  getEligibleBranchesForServices,
  getEligibleStaffForBranch,
  isItemAvailableAtBranch,
  normalizeBranchIdList,
  resolveBranchSchedule,
  sanitizeStoreBranchesInput,
} from '../shared/branches.ts';
import { cleanIgSafeText, isOfferExpired } from '../shared/igGrowth.ts';
import { classifyTrafficSource, sanitizeMetaPixelId, sanitizeUtmTag } from '../shared/analytics.ts';
import { computeNextProExpiryIso, FREE_TRIAL_DAYS, isProviderProActive } from '../shared/proPlan.ts';
import { loadStoreAnalytics, recordAnalyticsEvents } from './analytics.ts';
import { isValidImageUrlInput, storeUploadedImageInD1 } from './media.ts';
import type { WorkersAiBinding } from './receiptVision.ts';
import {
  cleanCurrencyCode,
  computeMultiServiceQuote,
  generateAvailableSlots,
  MAX_BOOKING_SERVICES,
  normalizeCurrencyModeInput,
  normalizeServicePricesInput,
  roundMoney,
  toHHMM,
  toMinutes,
} from '../shared/pricing.ts';
import { parsePortfolioServiceIds, serializePortfolioServiceIds } from '../shared/portfolioLinks.ts';
import { getEligibleStaffForServices, pickOptimalStaffMember } from '../shared/staffAllocation.ts';
import type { CurrencyCode, CurrencyMode } from '../shared/types.ts';

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  AI?: WorkersAiBinding;
  DM_INTENT_MODEL?: string;
  AUTH_SECRET?: string;
  CLERK_ISSUER?: string;
  CLERK_MCP_RESOURCE_URL?: string;
  SUPERADMIN_EMAILS?: string;
  ZERNIO_API_KEY?: string;
  ZERNIO_WEBHOOK_SECRET?: string;
}

const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{1,46}[a-z0-9])?$/;
const RESERVED_SLUGS = new Set([
  'api',
  'admin',
  'superadmin',
  'signup',
  'login',
  'my-bookings',
  'check-in',
  'privacy',
  'terms',
  'docs',
  'assets',
  'mcp',
  'oauth',
  's',
]);

function json(data: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...(extraHeaders ?? {}),
    },
  });
}

function toSlug(name: string): string {
  const base = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  if (base.length >= 3 && !RESERVED_SLUGS.has(base)) return base;
  return `studio-${crypto.randomUUID().slice(0, 6)}`;
}

async function bumpSyncVersion(db: D1Database, providerId: string): Promise<void> {
  await db
    .prepare('UPDATE providers SET sync_version = COALESCE(sync_version, 1) + 1 WHERE id = ?')
    .bind(providerId)
    .run();
}

function cairoNow(): { date: string; minutes: number } {
  const now = new Date();
  const date = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Cairo',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const hh = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
  const mm = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
  return { date, minutes: hh * 60 + mm };
}

function parseServiceIdList(raw: unknown): string[] {
  const list: string[] = [];
  if (Array.isArray(raw)) {
    for (const v of raw) {
      if (typeof v === 'string' && v.trim()) list.push(v.trim());
    }
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (Array.isArray(parsed)) {
          for (const v of parsed) {
            if (typeof v === 'string' && v.trim()) list.push(v.trim());
          }
        }
      } catch {
        // Fallback below.
      }
    } else if (trimmed) {
      for (const p of trimmed.split(',')) {
        if (p.trim()) list.push(p.trim());
      }
    }
  }
  return [...new Set(list)].slice(0, MAX_BOOKING_SERVICES);
}

async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  const parsed = (await request.json().catch(() => null)) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {};
  }
  return parsed as Record<string, unknown>;
}

function normalizeStaffIdList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const clean = raw.map((v) => String(v).trim()).filter(Boolean);
  return [...new Set(clean)].slice(0, 50);
}

function cleanColor(value: string): string {
  return /^#[0-9a-fA-F]{6}$/.test(value.trim()) ? value.trim() : '#8b5e68';
}

function cleanCurrencyMode(value: unknown, fallback: CurrencyMode = 'EGP'): CurrencyMode {
  return normalizeCurrencyModeInput(value, fallback);
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const method = request.method.toUpperCase();

    if (
      url.hostname.toLowerCase() === 'zahya.tech' &&
      (method === 'GET' || method === 'HEAD') &&
      !path.startsWith('/.well-known/') &&
      !path.startsWith('/api/') &&
      path !== '/mcp'
    ) {
      const target = new URL(request.url);
      target.hostname = 'www.zahya.tech';
      target.protocol = 'https:';
      return Response.redirect(target.toString(), 308);
    }

    if (
      path === '/.well-known/oauth-protected-resource' ||
      path === '/.well-known/oauth-protected-resource/mcp'
    ) {
      return handleProtectedResourceMetadata(request, env);
    }

    if (path === '/mcp') {
      return handleMcpRequest(request, env, bumpSyncVersion);
    }

    if (!path.startsWith('/api')) {
      return env.ASSETS.fetch(request);
    }

    try {
      // 1. Health check
      if (path === '/api/health' && method === 'GET') {
        const probe = await env.DB.prepare('SELECT 1 AS ok').first<{ ok: number }>();
        return json({ ok: Boolean(probe?.ok), runtime: 'cloudflare-workers-d1' });
      }

      if (path === '/api/site-config' && method === 'GET') {
        const config = await loadSiteConfig(env.DB);
        return json({ config });
      }

      if (path === '/api/track' && method === 'POST') {
        const body = await readJsonBody(request);
        const result = await recordAnalyticsEvents(request, env.DB, body);
        return json(result);
      }

      // 2. Cached Media Serve (/api/media/:id) & Public Booking QR PNG Images (/api/bookings/qr-image/:token.png)
      const qrImgMatch = /^\/api\/(?:bookings\/qr-image|qr)\/([A-Za-z0-9_-]{8,80})\.png$/.exec(path);
      if (qrImgMatch && (method === 'GET' || method === 'HEAD')) {
        const edgeCache =
          typeof caches !== 'undefined' && 'default' in caches
            ? (caches as CacheStorage & { default: Cache }).default
            : undefined;
        const cacheKey = new Request(url.toString(), { method: 'GET' });
        const cached = edgeCache ? await edgeCache.match(cacheKey) : undefined;
        if (cached) return cached;

        const row = await env.DB.prepare('SELECT qr_token, booking_status FROM bookings WHERE qr_token = ? LIMIT 1')
          .bind(qrImgMatch[1])
          .first<{ qr_token: string; booking_status: string }>();
        if (!row || row.booking_status === 'cancelled') {
          return json({ error: 'QR pass not found.' }, 404);
        }
        const checkInUrl = `${url.origin}/check-in/${encodeURIComponent(row.qr_token)}`;
        const pngBytes = encodeQrCheckInPngBytes(checkInUrl, 10, 4);
        const response = new Response(pngBytes as unknown as BodyInit, {
          status: 200,
          headers: {
            'Content-Type': 'image/png',
            'Cache-Control': 'public, max-age=3600',
            'X-Content-Type-Options': 'nosniff',
          },
        });
        if (edgeCache && method === 'GET') {
          ctx.waitUntil(edgeCache.put(cacheKey, response.clone()));
        }
        return response;
      }

      if (path === '/api/bookings/service-card-image.png' && (method === 'GET' || method === 'HEAD')) {
        const colorHex = `#${(url.searchParams.get('c') || '8b5e68').replace(/[^0-9a-fA-F]/g, '').slice(0, 6) || '8b5e68'}`;
        const pngBytes = encodeServicePlaceholderPngBytes(colorHex);
        return new Response(pngBytes as unknown as BodyInit, {
          status: 200,
          headers: {
            'Content-Type': 'image/png',
            'Cache-Control': 'public, max-age=86400',
            'X-Content-Type-Options': 'nosniff',
          },
        });
      }

      const mediaMatch = /^\/api\/media\/([A-Za-z0-9_-]{8,64})$/.exec(path);
      if (mediaMatch && method === 'GET') {
        const edgeCache =
          'default' in caches ? (caches as CacheStorage & { default: Cache }).default : undefined;
        const cacheKey = new Request(url.toString(), { method: 'GET' });
        const cached = edgeCache ? await edgeCache.match(cacheKey) : undefined;
        if (cached) return cached;

        const row = await env.DB.prepare('SELECT mime_type, data FROM media WHERE id = ? LIMIT 1')
          .bind(mediaMatch[1])
          .first<{ mime_type: string; data: ArrayBuffer | number[] }>();
        if (!row) {
          return json({ error: 'Image not found.' }, 404);
        }
        const bytes =
          row.data instanceof ArrayBuffer
            ? new Uint8Array(row.data)
            : new Uint8Array(Array.isArray(row.data) ? row.data : []);
        const response = new Response(bytes, {
          status: 200,
          headers: {
            'Content-Type': row.mime_type || 'image/jpeg',
            'Cache-Control': 'public, max-age=31536000, immutable',
            'X-Content-Type-Options': 'nosniff',
          },
        });
        if (edgeCache) {
          ctx.waitUntil(edgeCache.put(cacheKey, response.clone()));
        }
        return response;
      }

      // 3. Public Directory
      if (path === '/api/providers' && method === 'GET') {
        const { results } = await env.DB.prepare(
          `SELECT p.*, (SELECT COUNT(*) FROM services s WHERE s.provider_id = p.id AND s.is_active = 1) AS services_count
           FROM providers p
           WHERE p.is_active = 1
           ORDER BY p.created_at DESC`,
        ).all<ProviderRow>();
        return json({ providers: (results ?? []).map(mapProviderRow) });
      }

      // 4. Public Single Provider Catalog
      const providerMatch = /^\/api\/providers\/([a-z0-9-]+)$/.exec(path);
      if (providerMatch && method === 'GET') {
        const slug = providerMatch[1];
        if (!SLUG_PATTERN.test(slug)) {
          return json({ error: 'Studio not found.' }, 404);
        }
        const provRow = await env.DB.prepare('SELECT * FROM providers WHERE slug = ? AND is_active = 1 LIMIT 1')
          .bind(slug)
          .first<ProviderRow>();
        if (!provRow) {
          return json({ error: 'Studio not found.' }, 404);
        }
        const [svcRes, portRes, staff, zcConn] = await Promise.all([
          env.DB.prepare(
            'SELECT * FROM services WHERE provider_id = ? AND is_active = 1 ORDER BY sort_order ASC, created_at ASC',
          )
            .bind(provRow.id)
            .all<ServiceRow>(),
          env.DB.prepare(
            'SELECT * FROM portfolio_items WHERE provider_id = ? ORDER BY featured DESC, sort_order ASC, created_at DESC',
          )
            .bind(provRow.id)
            .all<PortfolioRow>(),
          loadPublicStaffForProvider(env.DB, provRow.id),
          env.DB.prepare(
            "SELECT ig_handle FROM zernio_connections WHERE store_slug = ? AND COALESCE(NULLIF(platform, ''), 'instagram') = 'instagram' AND status = 'connected' LIMIT 1",
          )
            .bind(provRow.slug)
            .first<{ ig_handle?: string }>()
            .catch(() => null),
        ]);
        const mappedProvider = mapProviderRow(provRow);
        if (!mappedProvider.instagramHandle && zcConn?.ig_handle) {
          mappedProvider.instagramHandle = zcConn.ig_handle.trim().replace(/^@+/, '');
        }
        const { services, offers } = splitServicesAndOffers(svcRes.results ?? [], {
          todayYmd: cairoNow().date,
          excludeExpiredOffers: true,
        });
        return json({
          provider: mappedProvider,
          services,
          offers,
          portfolio: (portRes.results ?? []).map(mapPortfolioRow),
          staff,
        });
      }

      // 5. Public Availability Slots
      const availMatch = /^\/api\/providers\/([a-z0-9-]+)\/availability$/.exec(path);
      if (availMatch && method === 'GET') {
        const slug = availMatch[1];
        const date = (url.searchParams.get('date') ?? '').trim();
        const ids = parseServiceIdList(url.searchParams.getAll('serviceIds'));
        const staffIdParam = (url.searchParams.get('staffId') ?? 'any').trim();
        const branchIdParam = (url.searchParams.get('branchId') ?? '').trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
          return json({ error: 'Choose a valid YYYY-MM-DD date.' }, 400);
        }
        const provRow = await env.DB.prepare('SELECT * FROM providers WHERE slug = ? AND is_active = 1 LIMIT 1')
          .bind(slug)
          .first<ProviderRow>();
        if (!provRow) return json({ error: 'Studio not found.' }, 404);
        const provider = mapProviderRow(provRow);

        const activeBranches = getActiveBranches(provider);
        const selectedBranch = branchIdParam
          ? activeBranches.find((b) => b.id === branchIdParam) ?? null
          : activeBranches.length === 1
            ? activeBranches[0]
            : null;
        if (branchIdParam && activeBranches.length > 0 && !selectedBranch) {
          return json({ error: 'Selected branch is unavailable.' }, 400);
        }

        const [svcRes, publicStaff, bookingsRes] = await Promise.all([
          env.DB.prepare('SELECT * FROM services WHERE provider_id = ? AND is_active = 1')
            .bind(provider.id)
            .all<ServiceRow>(),
          loadPublicStaffForProvider(env.DB, provider.id),
          env.DB.prepare(
            "SELECT start_time, end_time, booking_status, staff_member_id, branch_id FROM bookings WHERE provider_id = ? AND booking_date = ? AND booking_status NOT IN ('cancelled', 'completed')",
          )
            .bind(provider.id, date)
            .all<Pick<BookingRow, 'start_time' | 'end_time' | 'booking_status' | 'staff_member_id' | 'branch_id'>>(),
        ]);

        const now = cairoNow();
        const allServices = (svcRes.results ?? [])
          .map(mapServiceRow)
          .filter((s) => !isOfferExpired(s, now.date));
        const chosen = ids.length
          ? ids.map((id) => allServices.find((s) => s.id === id)).filter((s): s is NonNullable<typeof s> => Boolean(s))
          : allServices.slice(0, 1);
        if (selectedBranch && chosen.some((s) => !isItemAvailableAtBranch(s, selectedBranch.id))) {
          return json({ date, slots: [], eligibleStaff: [] });
        }
        const duration = chosen.reduce((acc, s) => acc + s.durationMinutes, 0) || 60;
        const buffer = chosen.reduce((max, s) => Math.max(max, s.bufferMinutes), 0);

        const branchStaff = selectedBranch
          ? getEligibleStaffForBranch(publicStaff, selectedBranch.id)
          : publicStaff;
        const eligibleStaff = getEligibleStaffForServices(branchStaff, chosen);
        const hasStaffConflictAcrossServices =
          branchStaff.length > 0 &&
          chosen.some((s) => s.staffIds.length > 0) &&
          eligibleStaff.length === 0;

        const scopedDayBookings = filterBookingsForBranchAvailability(
          bookingsRes.results ?? [],
          selectedBranch?.id || '',
          activeBranches,
        );
        const existingBookings = scopedDayBookings.map((b) => ({
          startTime: b.start_time,
          endTime: b.end_time,
          bookingStatus: b.booking_status as 'pending' | 'confirmed' | 'checked_in' | 'completed' | 'cancelled',
          staffMemberId: b.staff_member_id || '',
        }));
        const sched = resolveBranchSchedule(provider, selectedBranch);

        const slots = hasStaffConflictAcrossServices
          ? []
          : generateAvailableSlots({
              bookingDate: date,
              openHour: sched.openHour,
              closeHour: sched.closeHour,
              workingDays: sched.workingDays,
              durationMinutes: duration,
              bufferMinutes: buffer,
              existingBookings,
              eligibleStaffIds: eligibleStaff.map((s) => s.id),
              requestedStaffId: staffIdParam,
              nowCairoDate: now.date,
              nowCairoMinutes: now.minutes,
            });
        return json({ date, slots, eligibleStaff });
      }

      // 6. Create Public Booking
      if (path === '/api/bookings' && method === 'POST') {
        const contentType = request.headers.get('content-type') ?? '';
        let providerSlug = '';
        let rawServiceIds: unknown;
        let bookingDate = '';
        let startTime = '';
        let clientName = '';
        let clientWhatsapp = '';
        let locationMode: 'studio' | 'home' = 'studio';
        let requestedBranchId = '';
        let clientAddress = '';
        let notes = '';
        let requestedCurrency: CurrencyCode | undefined;
        let requestedStaffId = 'any';
        let igContextToken = '';
        let rawSourceChannel = '';
        let rawUtmCampaign = '';
        let receiptFile: File | null = null;

        if (contentType.includes('multipart/form-data')) {
          const fd = await request.formData();
          providerSlug = String(fd.get('providerSlug') ?? '').trim().toLowerCase();
          rawServiceIds = fd.has('serviceIds') ? fd.getAll('serviceIds') : fd.get('serviceId');
          bookingDate = String(fd.get('bookingDate') ?? '').trim();
          startTime = String(fd.get('startTime') ?? '').trim();
          clientName = String(fd.get('clientName') ?? '').trim();
          clientWhatsapp = String(fd.get('clientWhatsapp') ?? '').trim();
          locationMode = String(fd.get('locationMode') ?? 'studio') === 'home' ? 'home' : 'studio';
          requestedBranchId = String(fd.get('branchId') ?? '').trim();
          clientAddress = String(fd.get('clientAddress') ?? '').trim();
          notes = String(fd.get('notes') ?? '').trim();
          requestedStaffId = String(fd.get('staffMemberId') ?? 'any').trim() || 'any';
          igContextToken = String(fd.get('igContextToken') ?? '').trim();
          rawSourceChannel = String(fd.get('sourceChannel') ?? '').trim();
          rawUtmCampaign = String(fd.get('utmCampaign') ?? '').trim();
          const ccy = cleanCurrencyCode(fd.get('currency'));
          requestedCurrency = ccy || undefined;
          const fileEntry = fd.get('receipt');
          if (fileEntry instanceof File && fileEntry.size > 0) receiptFile = fileEntry;
        } else {
          const body = await readJsonBody(request);
          providerSlug = String(body.providerSlug ?? '').trim().toLowerCase();
          rawServiceIds = body.serviceIds ?? body.serviceId;
          bookingDate = String(body.bookingDate ?? '').trim();
          startTime = String(body.startTime ?? '').trim();
          clientName = String(body.clientName ?? '').trim();
          clientWhatsapp = String(body.clientWhatsapp ?? '').trim();
          locationMode = body.locationMode === 'home' ? 'home' : 'studio';
          requestedBranchId = String(body.branchId ?? '').trim();
          clientAddress = String(body.clientAddress ?? '').trim();
          notes = String(body.notes ?? '').trim();
          requestedStaffId = String(body.staffMemberId ?? 'any').trim() || 'any';
          igContextToken = String(body.igContextToken ?? '').trim();
          rawSourceChannel = String(body.sourceChannel ?? '').trim();
          rawUtmCampaign = String(body.utmCampaign ?? '').trim();
          const ccy = cleanCurrencyCode(body.currency);
          requestedCurrency = ccy || undefined;
        }

        if (!SLUG_PATTERN.test(providerSlug)) {
          return json({ error: 'Studio not found.' }, 404);
        }
        if (!clientName || clientName.length > 100 || !clientWhatsapp || clientWhatsapp.length > 32) {
          return json({ error: 'Enter your name and WhatsApp / phone number.' }, 400);
        }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(bookingDate) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(startTime)) {
          return json({ error: 'Choose a valid booking date and time.' }, 400);
        }

        const provRow = await env.DB.prepare('SELECT * FROM providers WHERE slug = ? AND is_active = 1 LIMIT 1')
          .bind(providerSlug)
          .first<ProviderRow>();
        if (!provRow) return json({ error: 'Studio not found.' }, 404);
        const provider = mapProviderRow(provRow);

        if (locationMode === 'home' && !provider.offersHomeService) {
          return json({ error: 'This studio only accepts in-studio appointments.' }, 400);
        }
        if (locationMode === 'home' && !clientAddress) {
          return json({ error: 'Enter your address for the home / on-site visit.' }, 400);
        }

        const serviceIds = parseServiceIdList(rawServiceIds);
        if (serviceIds.length === 0) {
          return json({ error: 'Choose at least one service.' }, 400);
        }
        const svcRes = await env.DB.prepare(
          'SELECT * FROM services WHERE provider_id = ? AND is_active = 1',
        )
          .bind(provider.id)
          .all<ServiceRow>();
        const activeServices = (svcRes.results ?? []).map(mapServiceRow);
        const selected = serviceIds
          .map((id) => activeServices.find((s) => s.id === id))
          .filter((s): s is NonNullable<typeof s> => Boolean(s));
        if (selected.length !== serviceIds.length) {
          return json({ error: 'One or more selected services are unavailable.' }, 400);
        }
        const bookingCairo = cairoNow();
        if (selected.some((s) => isOfferExpired(s, bookingCairo.date))) {
          return json({ error: 'One or more selected offers have expired.' }, 400);
        }

        let quote;
        try {
          quote = computeMultiServiceQuote(provider, selected, requestedCurrency);
        } catch (err) {
          return json({ error: err instanceof Error ? err.message : 'Unable to price selected services.' }, 400);
        }

        const activeBranches = getActiveBranches(provider);
        const eligibleBranches = getEligibleBranchesForServices(activeBranches, selected);
        let chosenBranch: (typeof activeBranches)[number] | null = null;
        if (locationMode === 'studio' && activeBranches.length > 0) {
          if (eligibleBranches.length === 0) {
            return json(
              { error: 'Selected services are offered at different branches — please book them separately.' },
              400,
            );
          }
          if (requestedBranchId) {
            chosenBranch = eligibleBranches.find((b) => b.id === requestedBranchId) ?? null;
            if (!chosenBranch) {
              return json({ error: 'Selected branch is not available for these services.' }, 400);
            }
          } else if (eligibleBranches.length === 1) {
            chosenBranch = eligibleBranches[0];
          } else {
            return json({ error: 'Please select a branch for your appointment.' }, 400);
          }
        }

        const [publicStaff, bookingsRes] = await Promise.all([
          loadPublicStaffForProvider(env.DB, provider.id),
          env.DB.prepare(
            "SELECT start_time, end_time, booking_status, staff_member_id, branch_id FROM bookings WHERE provider_id = ? AND booking_date = ? AND booking_status != 'cancelled'",
          )
            .bind(provider.id, bookingDate)
            .all<Pick<BookingRow, 'start_time' | 'end_time' | 'booking_status' | 'staff_member_id' | 'branch_id'>>(),
        ]);
        const branchStaff = chosenBranch
          ? getEligibleStaffForBranch(publicStaff, chosenBranch.id)
          : publicStaff;
        const eligibleStaff = getEligibleStaffForServices(branchStaff, selected);
        if (branchStaff.length > 0 && selected.some((s) => s.staffIds.length > 0) && eligibleStaff.length === 0) {
          return json(
            { error: 'Selected services are handled by different specialists — please book them separately.' },
            400,
          );
        }
        if (requestedStaffId && requestedStaffId !== 'any') {
          if (!eligibleStaff.some((s) => s.id === requestedStaffId)) {
            return json({ error: 'Selected specialist is not available for these services.' }, 400);
          }
        }

        const scopedBookings = filterBookingsForBranchAvailability(
          bookingsRes.results ?? [],
          chosenBranch?.id || '',
          activeBranches,
        );
        const existingBookings = scopedBookings.map((b) => ({
          startTime: b.start_time,
          endTime: b.end_time,
          bookingStatus: b.booking_status as 'pending' | 'confirmed' | 'checked_in' | 'completed' | 'cancelled',
          staffMemberId: b.staff_member_id || '',
        }));

        const now = cairoNow();
        if (bookingDate < now.date) {
          return json({ error: 'Pick today or a future date.' }, 400);
        }
        const sched = resolveBranchSchedule(provider, chosenBranch);
        const slots = generateAvailableSlots({
          bookingDate,
          openHour: sched.openHour,
          closeHour: sched.closeHour,
          workingDays: sched.workingDays,
          durationMinutes: quote.totalDurationMinutes,
          bufferMinutes: quote.combinedBufferMinutes,
          existingBookings,
          eligibleStaffIds: eligibleStaff.map((s) => s.id),
          requestedStaffId,
          nowCairoDate: now.date,
          nowCairoMinutes: now.minutes,
        });
        const chosenSlot = slots.find((s) => s.startTime === startTime && s.available);
        if (!chosenSlot) {
          return json({ error: 'That time slot was just booked. Please pick another time.' }, 409);
        }

        let assignedStaffId = '';
        let assignedStaffName = '';
        let staffAssignmentMode: 'auto' | 'preferred' = 'auto';
        if (eligibleStaff.length > 0) {
          if (requestedStaffId && requestedStaffId !== 'any') {
            const picked = eligibleStaff.find((s) => s.id === requestedStaffId)!;
            assignedStaffId = picked.id;
            assignedStaffName = picked.displayName;
            staffAssignmentMode = 'preferred';
          } else {
            const weekMin = addDaysYmd(bookingDate, -3);
            const weekMax = addDaysYmd(bookingDate, 3);
            const weekRes = await env.DB.prepare(
              "SELECT staff_member_id, booking_date, start_time, end_time, booking_status FROM bookings WHERE provider_id = ? AND booking_date >= ? AND booking_date <= ? AND booking_status != 'cancelled'",
            )
              .bind(provider.id, weekMin, weekMax)
              .all<Pick<BookingRow, 'staff_member_id' | 'booking_date' | 'start_time' | 'end_time' | 'booking_status'>>();
            const rollingStats = computeStaffWorkloads(weekRes.results ?? [], bookingDate);
            const winner = pickOptimalStaffMember({
              eligibleStaff,
              startTime: chosenSlot.startTime,
              endTime: chosenSlot.endTime,
              bufferMinutes: quote.combinedBufferMinutes,
              dayBookings: existingBookings,
              rollingStats,
            });
            if (!winner) {
              return json({ error: 'No specialist is free at that exact time. Please pick another slot.' }, 409);
            }
            assignedStaffId = winner.id;
            assignedStaffName = winner.displayName;
            staffAssignmentMode = 'auto';
          }
        }

        if (provider.requireDepositReceipt && quote.depositRequired > 0 && !receiptFile) {
          return json(
            {
              error: `Please upload your deposit transfer receipt photo (${quote.depositRequired} ${quote.currency}) to reserve this slot.`,
            },
            400,
          );
        }

        let receiptUrl = '';
        if (receiptFile) {
          const stored = await storeUploadedImageInD1(env.DB, provider.id, receiptFile);
          if (!stored.ok) return json({ error: stored.error }, 400);
          receiptUrl = stored.url;
        }

        const bookingId = `bk_${crypto.randomUUID().replace(/-/g, '')}`;
        const qrToken = `qr_${crypto.randomUUID().replace(/-/g, '')}`;
        const depositStatus = receiptUrl ? 'pending_review' : 'unpaid';
        const clerkCustomer = await verifyClerkRequest(request, env);
        const verifiedIg = igContextToken
          ? await verifyIgBookingContextToken(
              igContextToken,
              [env.ZERNIO_WEBHOOK_SECRET, env.AUTH_SECRET, env.ZERNIO_API_KEY],
              { expectedStoreSlug: provider.slug },
            )
          : null;
        const attributedSource = classifyTrafficSource({
          explicitChannel: rawSourceChannel || (verifiedIg?.ch === 'whatsapp' ? 'wa_dm' : undefined),
          hasIgToken: Boolean(verifiedIg),
        });
        const attributedCampaign = sanitizeUtmTag(rawUtmCampaign, 64);
        const createdAt = new Date().toISOString();

        await env.DB.prepare(
          `INSERT INTO bookings (
            id, provider_id, clerk_user_id, client_email, service_id, service_ids, service_summary,
            client_name, client_whatsapp, booking_date, start_time, end_time,
            location_mode, client_address, branch_id, branch_name, branch_address, total_price, deposit_required, currency,
            receipt_url, deposit_status, booking_status, qr_token, qr_status, notes,
            ig_sender_id, ig_username, staff_member_id, staff_member_name, staff_assignment_mode,
            source_channel, utm_campaign, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
          .bind(
            bookingId,
            provider.id,
            clerkCustomer?.clerkUserId || null,
            clerkCustomer?.email || '',
            selected[0].id,
            selected.map((s) => s.id).join(','),
            quote.titlesSummary,
            clientName,
            clientWhatsapp,
            bookingDate,
            chosenSlot.startTime,
            chosenSlot.endTime,
            locationMode,
            locationMode === 'home' ? clientAddress.slice(0, 300) : '',
            locationMode === 'studio' ? chosenBranch?.id || '' : '',
            locationMode === 'studio' ? chosenBranch?.name || '' : '',
            locationMode === 'studio' ? chosenBranch?.address || '' : '',
            quote.totalPrice,
            quote.depositRequired,
            quote.currency,
            receiptUrl,
            depositStatus,
            qrToken,
            notes.slice(0, 500),
            verifiedIg?.u ?? '',
            verifiedIg?.un ?? '',
            assignedStaffId,
            assignedStaffName,
            staffAssignmentMode,
            attributedSource,
            attributedCampaign,
            createdAt,
          )
          .run();

        await bumpSyncVersion(env.DB, provider.id);

        const createdBooking = await env.DB.prepare('SELECT * FROM bookings WHERE id = ? LIMIT 1')
          .bind(bookingId)
          .first<BookingRow>();

        let igLinked = false;
        let igAckSent = false;
        let igHandle = (provider.instagramHandle || '').trim().replace(/^@+/, '');
        if (verifiedIg && createdBooking) {
          igLinked = true;
          const [ackRes, zcConn] = await Promise.all([
            sendInstagramBookingSubmittedAckIfLinked(env.DB, {
              apiKey: env.ZERNIO_API_KEY,
              provider: provRow,
              booking: createdBooking,
              igContext: verifiedIg,
              origin: url.origin,
            }).catch(() => ({ ok: false })),
            env.DB.prepare(
              'SELECT ig_handle FROM zernio_connections WHERE zernio_account_id = ? AND store_slug = ? LIMIT 1',
            )
              .bind(verifiedIg.a, provider.slug)
              .first<{ ig_handle?: string }>()
              .catch(() => null),
          ]);
          igAckSent = ackRes.ok;
          if (!igHandle && zcConn?.ig_handle) {
            igHandle = zcConn.ig_handle.trim().replace(/^@+/, '');
          }
          await bumpSyncVersion(env.DB, provider.id);
        }

        if (!igAckSent && createdBooking) {
          await dispatchCentralWaForBookingEvent(
            env.DB,
            env,
            url.origin,
            createdBooking,
            provRow,
            createdBooking.booking_status === 'confirmed' ? 'booking_confirmed_qr' : 'booking_pending',
          ).catch(() => {});
        }

        return json(
          {
            booking: createdBooking ? mapBookingRow(createdBooking) : null,
            igLinked,
            igAckSent,
            igHandle,
            ...(verifiedIg ? { dmChannel: verifiedIg.ch === 'whatsapp' ? 'whatsapp' : 'instagram' } : {}),
          },
          201,
        );
      }

      // 7. Public Check-in Pass Details & Client Cancellation
      const qrCancelMatch = /^\/api\/check-in\/([A-Za-z0-9_-]{8,80})\/cancel$/.exec(path);
      if (qrCancelMatch && method === 'POST') {
        await purgeExpiredCancelledBookings(env.DB);
        const bRow = await env.DB.prepare('SELECT * FROM bookings WHERE qr_token = ? LIMIT 1')
          .bind(qrCancelMatch[1])
          .first<BookingRow>();
        if (!bRow) return json({ error: 'Booking pass not found or already removed.' }, 404);
        const body = await readJsonBody(request);
        const outcome = await cancelBookingRecord(
          env.DB,
          bRow,
          'client',
          String(body.reason ?? ''),
          bumpSyncVersion,
        );
        if (!outcome.ok) return json({ error: outcome.error }, outcome.status);
        return json({ booking: outcome.booking, retentionHours: 48 });
      }

      const clientCancelMatch = /^\/api\/bookings\/([A-Za-z0-9_-]{4,64})\/cancel$/.exec(path);
      if (clientCancelMatch && method === 'POST') {
        await purgeExpiredCancelledBookings(env.DB);
        const bRow = await env.DB.prepare('SELECT * FROM bookings WHERE id = ? LIMIT 1')
          .bind(clientCancelMatch[1])
          .first<BookingRow>();
        if (!bRow) return json({ error: 'Booking not found.' }, 404);
        const body = await readJsonBody(request);
        const bodyQr = String(body.qrToken ?? '').trim();
        const clerk = await verifyClerkRequest(request, env, { resolveEmailViaUserInfo: true });
        const ownsViaClerk =
          clerk &&
          (bRow.clerk_user_id === clerk.clerkUserId ||
            (Boolean(clerk.email) &&
              Boolean(bRow.client_email) &&
              bRow.client_email!.trim().toLowerCase() === clerk.email));
        const ownsViaQr = Boolean(bodyQr && bodyQr === bRow.qr_token);
        if (!ownsViaClerk && !ownsViaQr) {
          return json({ error: 'Sign in with your booking account or use your QR pass link to cancel.' }, 401);
        }
        const outcome = await cancelBookingRecord(
          env.DB,
          bRow,
          'client',
          String(body.reason ?? ''),
          bumpSyncVersion,
        );
        if (!outcome.ok) return json({ error: outcome.error }, outcome.status);
        return json({ booking: outcome.booking, retentionHours: 48 });
      }

      const qrMatch = /^\/api\/check-in\/([A-Za-z0-9_-]{8,80})$/.exec(path);
      if (qrMatch && method === 'GET') {
        await purgeExpiredCancelledBookings(env.DB);
        const bRow = await env.DB.prepare('SELECT * FROM bookings WHERE qr_token = ? LIMIT 1')
          .bind(qrMatch[1])
          .first<BookingRow>();
        if (!bRow || bRow.qr_status === 'disabled') return json({ error: 'Check-in pass not found.' }, 404);
        const pRow = await env.DB.prepare('SELECT * FROM providers WHERE id = ? LIMIT 1')
          .bind(bRow.provider_id)
          .first<ProviderRow>();
        return json({
          booking: mapBookingRow(bRow),
          provider: pRow ? mapProviderRow(pRow) : null,
        });
      }

      // 7.5 Public Staff Team Invites
      if (path.startsWith('/api/invites/')) {
        const inviteRes = await handlePublicInviteRoutes(request, env, path, method, bumpSyncVersion);
        if (inviteRes) return inviteRes;
      }

      // 8. Owner & Team Session + Clerk Onboarding
      if (path === '/api/auth/me' && method === 'GET') {
        const [resolved, superadmin] = await Promise.all([
          resolveAuthedProviderFromRequest(request, env),
          resolveSuperadmin(request, env),
        ]);
        return json({
          signedIn: Boolean(resolved.clerkUserId || resolved.provider),
          authSource: resolved.authSource,
          accessType: resolved.accessType,
          roleName: resolved.roleName,
          permissions: resolved.permissions,
          clerkUserId: resolved.clerkUserId,
          email: resolved.email || resolved.provider?.email || '',
          isSuperadmin: Boolean(superadmin),
          provider: resolved.provider ? mapProviderRow(resolved.provider) : null,
        });
      }

      if (path === '/api/auth/onboarding' && method === 'POST') {
        const clerk = await verifyClerkRequest(request, env);
        if (!clerk) {
          return json({ error: 'Sign in with Clerk first before creating your booking page.' }, 401);
        }

        const existingByClerk = await env.DB.prepare('SELECT id FROM providers WHERE clerk_user_id = ? LIMIT 1')
          .bind(clerk.clerkUserId)
          .first<{ id: string }>();
        if (existingByClerk) {
          return json({ error: 'This account already owns a Zahya studio.' }, 409);
        }

        const body = await readJsonBody(request);
        const name = String(body.name ?? '').trim();
        const whatsappNumber = String(body.whatsappNumber ?? '').trim();
        const businessType = String(body.businessType ?? 'general').trim() || 'general';
        const currencyMode = cleanCurrencyMode(body.currencyMode, 'EGP');
        const email = (clerk.email || String(body.email ?? '').trim().toLowerCase()).slice(0, 120);

        if (!name || name.length > 80) {
          return json({ error: 'Enter your business name (1–80 characters).' }, 400);
        }
        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          return json({ error: 'Verified email address missing on your Clerk account.' }, 400);
        }
        if (!whatsappNumber || whatsappNumber.length > 32) {
          return json({ error: 'Enter your WhatsApp business number.' }, 400);
        }

        const existingEmail = await env.DB.prepare('SELECT id FROM providers WHERE LOWER(email) = ? LIMIT 1')
          .bind(email)
          .first<{ id: string }>();
        if (existingEmail) {
          return json({ error: 'A store with this email already exists.' }, 409);
        }

        let slug = toSlug(name);
        const slugTaken = await env.DB.prepare('SELECT id FROM providers WHERE slug = ? LIMIT 1')
          .bind(slug)
          .first<{ id: string }>();
        if (slugTaken) {
          slug = `${slug.slice(0, 32)}-${crypto.randomUUID().slice(0, 5)}`;
        }

        const id = `prv_${crypto.randomUUID().replace(/-/g, '')}`;
        const createdAt = new Date().toISOString();
        const trialExpiresAt = computeNextProExpiryIso('', createdAt, FREE_TRIAL_DAYS);

        await env.DB.prepare(
          `INSERT INTO providers (
            id, clerk_user_id, slug, name, email, password_hash, tagline, business_type,
            whatsapp_number, currency_mode, plan_tier, pro_expires_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pro', ?, ?)`,
        )
          .bind(
            id,
            clerk.clerkUserId,
            slug,
            name,
            email,
            'clerk_managed',
            'Appointments, packages & bookings made simple.',
            businessType,
            whatsappNumber,
            currencyMode,
            trialExpiresAt,
            createdAt,
          )
          .run();

        const row = await env.DB.prepare('SELECT * FROM providers WHERE id = ? LIMIT 1')
          .bind(id)
          .first<ProviderRow>();
        return json({ provider: row ? mapProviderRow(row) : null }, 201);
      }

      if (path === '/api/me/bookings' && method === 'GET') {
        const clerk = await verifyClerkRequest(request, env);
        if (!clerk) {
          return json({ error: 'Unauthorized' }, 401);
        }
        await purgeExpiredCancelledBookings(env.DB);
        const stmt = clerk.email
          ? env.DB.prepare(
              `SELECT b.*, p.name AS provider_name, p.slug AS provider_slug
               FROM bookings b
               JOIN providers p ON b.provider_id = p.id
               WHERE b.clerk_user_id = ? OR (b.client_email != '' AND LOWER(b.client_email) = ?)
               ORDER BY b.booking_date DESC, b.start_time DESC, b.created_at DESC
               LIMIT 100`,
            ).bind(clerk.clerkUserId, clerk.email)
          : env.DB.prepare(
              `SELECT b.*, p.name AS provider_name, p.slug AS provider_slug
               FROM bookings b
               JOIN providers p ON b.provider_id = p.id
               WHERE b.clerk_user_id = ?
               ORDER BY b.booking_date DESC, b.start_time DESC, b.created_at DESC
               LIMIT 100`,
            ).bind(clerk.clerkUserId);
        const res = await stmt.all<BookingRow>();
        return json({
          email: clerk.email,
          bookings: (res.results ?? []).map(mapBookingRow),
        });
      }

      // 9.4 Zernio Instagram Webhook & Authenticated Merchant Integrations
      if (path === '/api/webhooks/zernio' && method === 'POST') {
        const webhookWork = handleZernioWebhook(request, env, url.origin, bumpSyncVersion);
        ctx.waitUntil(
          webhookWork.catch((err) => {
            console.error(
              JSON.stringify({
                level: 'error',
                event: 'zernio_webhook_unhandled',
                error: err instanceof Error ? err.message : String(err),
              }),
            );
          }),
        );
        return webhookWork;
      }

      if (path.startsWith('/api/integrations/zernio')) {
        const auth = await resolveAuthedProviderFromRequest(request, env);
        const handled = await handleMerchantZernioRoutes(
          request,
          env,
          auth,
          path,
          method,
          url.origin,
          bumpSyncVersion,
        );
        if (handled) return handled;
      }

      // 9.5 Superadmin Routes
      if (path.startsWith('/api/superadmin')) {
        return handleSuperadminRequest(request, env, path, method, bumpSyncVersion);
      }

      // 10. Authenticated Admin & Team Routes
      if (path.startsWith('/api/admin')) {
        const auth = await resolveAuthedProviderFromRequest(request, env);
        const authedProvider = auth.provider;
        if (!authedProvider || auth.accessType === 'none') {
          return json({ error: 'Unauthorized' }, 401);
        }

        if (path === '/api/admin/pulse' && method === 'GET') {
          const sweep = await processDueGreetingFollowups(env.DB, {
            storeSlug: authedProvider.slug,
            bumpSyncVersion,
          });
          let syncVersion = Number(authedProvider.sync_version) || 1;
          if (sweep.triggeredCount > 0) {
            const pRow = await env.DB.prepare('SELECT sync_version FROM providers WHERE id = ? LIMIT 1')
              .bind(authedProvider.id)
              .first<{ sync_version: number }>();
            if (pRow && typeof pRow.sync_version === 'number') {
              syncVersion = pRow.sync_version;
            }
          }
          return json({ syncVersion });
        }

        if (path === '/api/admin/analytics' && method === 'GET') {
          if (!hasStorePermission(auth, 'manage_settings')) {
            return json({ error: 'Missing permission to view store analytics.' }, 403);
          }
          const report = await loadStoreAnalytics(
            env.DB,
            mapProviderRow(authedProvider),
            url.searchParams.get('range'),
          );
          return json(report);
        }

        if (path === '/api/admin/dashboard' && method === 'GET') {
          await purgeExpiredCancelledBookings(env.DB, authedProvider.id);
          await processDueGreetingFollowups(env.DB, {
            storeSlug: authedProvider.slug,
            bumpSyncVersion,
          });
          const todayYmd = cairoNow().date;
          const [svcRes, portRes, bkRes, superadmin, dmHandoffs] = await Promise.all([
            env.DB.prepare('SELECT * FROM services WHERE provider_id = ? ORDER BY sort_order ASC, created_at ASC')
              .bind(authedProvider.id)
              .all<ServiceRow>(),
            env.DB.prepare(
              'SELECT * FROM portfolio_items WHERE provider_id = ? ORDER BY featured DESC, sort_order ASC, created_at DESC',
            )
              .bind(authedProvider.id)
              .all<PortfolioRow>(),
            env.DB.prepare(
              'SELECT * FROM bookings WHERE provider_id = ? ORDER BY booking_date DESC, start_time DESC, created_at DESC LIMIT 200',
            )
              .bind(authedProvider.id)
              .all<BookingRow>(),
            resolveSuperadmin(request, env),
            loadDmHandoffsForStore(env.DB, authedProvider.slug),
          ]);
          const bkRows = bkRes.results ?? [];
          const { services, offers } = splitServicesAndOffers(svcRes.results ?? []);
          const { roles, team } = await loadTeamDashboardData(env.DB, authedProvider.id, bkRows, todayYmd);
          return json({
            provider: mapProviderRow(authedProvider),
            email: auth.email || authedProvider.email,
            isSuperadmin: Boolean(superadmin),
            access: {
              isOwner: auth.accessType === 'owner',
              roleName: auth.roleName || (auth.accessType === 'owner' ? 'Owner' : 'Team'),
              permissions: auth.permissions,
              memberId: auth.teamMember?.id ?? null,
              displayName: auth.teamMember?.display_name ?? authedProvider.name,
            },
            syncVersion: Number(authedProvider.sync_version) || 1,
            services,
            offers,
            portfolio: (portRes.results ?? []).map(mapPortfolioRow),
            bookings: bkRows.map(mapBookingRow),
            roles,
            team,
            dmHandoffs,
          });
        }

        if (path === '/api/admin/media' && method === 'POST') {
          if (
            !hasStorePermission(auth, 'manage_services') &&
            !hasStorePermission(auth, 'manage_portfolio') &&
            !hasStorePermission(auth, 'manage_settings') &&
            !hasStorePermission(auth, 'manage_team')
          ) {
            return json({ error: 'You do not have permission to upload media.' }, 403);
          }
          const fd = await request.formData();
          const fileEntry = fd.get('file');
          if (!(fileEntry instanceof File)) {
            return json({ error: 'Select an image file to upload.' }, 400);
          }
          const stored = await storeUploadedImageInD1(env.DB, authedProvider.id, fileEntry);
          if (!stored.ok) return json({ error: stored.error }, 400);
          return json({ imageUrl: stored.url }, 201);
        }

        if (path.startsWith('/api/admin/crm')) {
          const handled = await handleAdminCrmRoutes(request, env, auth, path, method, bumpSyncVersion);
          if (handled) return handled;
        }

        if (path.startsWith('/api/admin/dm-handoffs')) {
          const handled = await handleAdminDmHandoffRoutes(request, env, auth, path, method, bumpSyncVersion);
          if (handled) return handled;
        }

        if (path.startsWith('/api/admin/pro-upgrade')) {
          const handled = await handleAdminProUpgradeRoutes(
            request,
            env.DB,
            auth,
            authedProvider,
            path,
            method,
            bumpSyncVersion,
          );
          if (handled) return handled;
        }

        if (path.startsWith('/api/admin/dm-templates')) {
          const handled = await handleAdminDmTemplateRoutes(
            request,
            env,
            auth,
            path,
            method,
            url.origin,
            bumpSyncVersion,
          );
          if (handled) return handled;
        }

        if (path.startsWith('/api/admin/ig-growth')) {
          const handled = await handleAdminIgGrowthRoutes(request, env, auth, path, method, bumpSyncVersion);
          if (handled) return handled;
        }

        if (path.startsWith('/api/admin/roles') || path.startsWith('/api/admin/team')) {
          if (!hasStorePermission(auth, 'manage_team')) {
            return json({ error: 'Only store owners or team managers can manage team & roles.' }, 403);
          }
          const handled = await handleAdminTeamAndRolesRoutes(
            request,
            env.DB,
            authedProvider.id,
            authedProvider.email,
            path,
            method,
            bumpSyncVersion,
          );
          if (handled) return handled;
        }

        if (path === '/api/admin/provider' && method === 'PATCH') {
          if (!hasStorePermission(auth, 'manage_settings')) {
            return json({ error: 'Missing permission to edit store settings.' }, 403);
          }
          const body = await readJsonBody(request);
          const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 80) : authedProvider.name;
          const tagline = typeof body.tagline === 'string' ? body.tagline.trim().slice(0, 180) : authedProvider.tagline;
          const businessType =
            typeof body.businessType === 'string' && body.businessType.trim()
              ? body.businessType.trim().slice(0, 40)
              : authedProvider.business_type;
          const logoUrl =
            typeof body.logoUrl === 'string'
              ? body.logoUrl.trim() === ''
                ? ''
                : isValidImageUrlInput(body.logoUrl)
                  ? body.logoUrl.trim()
                  : authedProvider.logo_url
              : authedProvider.logo_url;
          const accentColor =
            typeof body.accentColor === 'string' ? cleanColor(body.accentColor) : authedProvider.accent_color;
          let studioAddress =
            typeof body.studioAddress === 'string' ? body.studioAddress.trim().slice(0, 200) : authedProvider.studio_address;
          let studioMapsUrl =
            typeof body.studioMapsUrl === 'string' ? body.studioMapsUrl.trim().slice(0, 500) : authedProvider.studio_maps_url;
          let branchesJson = authedProvider.branches_json || '[]';
          if (body.branches !== undefined) {
            const sanitizedBranches = sanitizeStoreBranchesInput(body.branches);
            branchesJson = JSON.stringify(sanitizedBranches);
            const firstActiveBranch = sanitizedBranches.find((b) => b.isActive !== false);
            if (firstActiveBranch && !studioAddress) {
              studioAddress = firstActiveBranch.address;
            }
            if (firstActiveBranch && !studioMapsUrl && firstActiveBranch.mapsUrl) {
              studioMapsUrl = firstActiveBranch.mapsUrl;
            }
          }
          const whatsappNumber =
            typeof body.whatsappNumber === 'string' ? body.whatsappNumber.trim().slice(0, 32) : authedProvider.whatsapp_number;
          const instagramHandle =
            typeof body.instagramHandle === 'string'
              ? body.instagramHandle.trim().replace(/^@+/, '').slice(0, 64)
              : authedProvider.instagram_handle;
          const instapayHandle =
            typeof body.instapayHandle === 'string' ? body.instapayHandle.trim().slice(0, 100) : authedProvider.instapay_handle;
          const vodafoneCashNumber =
            typeof body.vodafoneCashNumber === 'string'
              ? body.vodafoneCashNumber.trim().slice(0, 32)
              : authedProvider.vodafone_cash_number;
          const bankakAccount =
            typeof body.bankakAccount === 'string' ? body.bankakAccount.trim().slice(0, 100) : authedProvider.bankak_account;
          const currencyMode = cleanCurrencyMode(body.currencyMode, cleanCurrencyMode(authedProvider.currency_mode));
          const depositPercent =
            body.depositPercent !== undefined
              ? Math.max(0, Math.min(100, Number(body.depositPercent) || 0))
              : authedProvider.deposit_percent;
          const requireDepositReceipt =
            body.requireDepositReceipt !== undefined
              ? body.requireDepositReceipt
                ? 1
                : 0
              : (authedProvider.require_deposit_receipt ?? 0);
          const dmMenuMode =
            body.dmMenuMode === 'paged'
              ? 'paged'
              : body.dmMenuMode === 'chunked'
                ? 'chunked'
                : authedProvider.dm_menu_mode === 'paged'
                  ? 'paged'
                  : 'chunked';
          const greetingFollowupMinutes =
            body.greetingFollowupMinutes !== undefined
              ? Math.min(1440, Math.max(0, Math.round(Number(body.greetingFollowupMinutes) || 0)))
              : Number(authedProvider.greeting_followup_minutes ?? 5);
          const offersHomeService =
            body.offersHomeService !== undefined ? (body.offersHomeService ? 1 : 0) : authedProvider.offers_home_service;
          const openHour =
            body.openHour !== undefined ? Math.max(0, Math.min(22, Math.round(Number(body.openHour) || 10))) : authedProvider.open_hour;
          const closeHour =
            body.closeHour !== undefined
              ? Math.max(openHour + 1, Math.min(24, Math.round(Number(body.closeHour) || 22)))
              : Math.max(openHour + 1, authedProvider.close_hour);
          const workingDays = Array.isArray(body.workingDays)
            ? JSON.stringify(body.workingDays.map((v) => String(v).trim()).filter(Boolean).slice(0, 7))
            : authedProvider.working_days;
          const serviceCategories = Array.isArray(body.serviceCategories)
            ? JSON.stringify(
                [...new Set(body.serviceCategories.map((v) => String(v).trim()).filter(Boolean))].slice(0, 20),
              )
            : authedProvider.service_categories;
          let metaPixelId = authedProvider.meta_pixel_id || '';
          if (body.metaPixelId !== undefined) {
            const pixelCheck = sanitizeMetaPixelId(body.metaPixelId);
            if (!pixelCheck.ok) {
              return json({ error: pixelCheck.error }, 400);
            }
            if (pixelCheck.value && !isProviderProActive(mapProviderRow(authedProvider))) {
              return json(
                {
                  error: 'Zahya Pro is required to connect a custom Meta Pixel.',
                  code: 'pro_required',
                  upgradeUrl: '/admin/upgrade?feature=analytics',
                },
                402,
              );
            }
            metaPixelId = pixelCheck.value;
          }

          const cancelRescueEnabled =
            body.cancelRescueEnabled !== undefined
              ? body.cancelRescueEnabled
                ? 1
                : 0
              : authedProvider.cancel_rescue_enabled === undefined
                ? 1
                : Number(authedProvider.cancel_rescue_enabled);
          const cancelRescueIncentive =
            typeof body.cancelRescueIncentive === 'string'
              ? body.cancelRescueIncentive.trim().slice(0, 220)
              : (authedProvider.cancel_rescue_incentive ?? '');

          await env.DB.prepare(
            `UPDATE providers SET
              name = ?, tagline = ?, business_type = ?, logo_url = ?, accent_color = ?,
              studio_address = ?, studio_maps_url = ?, branches_json = ?, whatsapp_number = ?, instagram_handle = ?,
              instapay_handle = ?, vodafone_cash_number = ?, bankak_account = ?,
              currency_mode = ?, deposit_percent = ?, require_deposit_receipt = ?, dm_menu_mode = ?, greeting_followup_minutes = ?, offers_home_service = ?,
              open_hour = ?, close_hour = ?, working_days = ?, service_categories = ?, meta_pixel_id = ?,
              cancel_rescue_enabled = ?, cancel_rescue_incentive = ?,
              sync_version = COALESCE(sync_version, 1) + 1
             WHERE id = ?`,
          )
            .bind(
              name,
              tagline,
              businessType,
              logoUrl,
              accentColor,
              studioAddress,
              studioMapsUrl,
              branchesJson,
              whatsappNumber,
              instagramHandle,
              instapayHandle,
              vodafoneCashNumber,
              bankakAccount,
              currencyMode,
              depositPercent,
              requireDepositReceipt,
              dmMenuMode,
              greetingFollowupMinutes,
              offersHomeService,
              openHour,
              closeHour,
              workingDays,
              serviceCategories,
              metaPixelId,
              cancelRescueEnabled,
              cancelRescueIncentive,
              authedProvider.id,
            )
            .run();

          const updated = await env.DB.prepare('SELECT * FROM providers WHERE id = ? LIMIT 1')
            .bind(authedProvider.id)
            .first<ProviderRow>();
          return json({ provider: updated ? mapProviderRow(updated) : null });
        }

        // Services & Offers CRUD (shared parameterized handler)
        if (
          path === '/api/admin/services' ||
          path === '/api/admin/offers' ||
          /^\/api\/admin\/(?:services|offers)\/[A-Za-z0-9_-]{4,64}$/.test(path)
        ) {
          const catalogResp = await handleAdminCatalogItemRoutes(
            request,
            env.DB,
            auth,
            authedProvider,
            path,
            method,
          );
          if (catalogResp) return catalogResp;
        }

        // Portfolio CRUD (with optional multi-service click-to-book linking)
        if (path === '/api/admin/portfolio' && method === 'POST') {
          if (!hasStorePermission(auth, 'manage_portfolio')) {
            return json({ error: 'Missing permission to add photos.' }, 403);
          }
          const body = await readJsonBody(request);
          const title = String(body.title ?? '').trim();
          const category = String(body.category ?? 'General').trim() || 'General';
          const imageUrl = String(body.imageUrl ?? '').trim();
          if (!title || title.length > 120) {
            return json({ error: 'Enter a photo name (1–120 characters).' }, 400);
          }
          if (!isValidImageUrlInput(imageUrl)) {
            return json({ error: 'Upload a photo or enter a valid image URL.' }, 400);
          }
          const rawIds = parseServiceIdList(body.serviceIds ?? body.serviceId);
          if (rawIds.length > 0) {
            const owned = await env.DB.prepare('SELECT id FROM services WHERE provider_id = ?')
              .bind(authedProvider.id)
              .all<{ id: string }>();
            const ownedSet = new Set((owned.results ?? []).map((s) => s.id));
            if (rawIds.some((id) => !ownedSet.has(id))) {
              return json({ error: 'Choose services that belong to your store.' }, 400);
            }
          }
          const links = serializePortfolioServiceIds(rawIds);
          const id = `prt_${crypto.randomUUID().replace(/-/g, '')}`;
          const createdAt = new Date().toISOString();

          await env.DB.prepare(
            `INSERT INTO portfolio_items (
              id, provider_id, service_id, service_ids, title, category, image_url, featured, sort_order, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
          )
            .bind(
              id,
              authedProvider.id,
              links.serviceId,
              links.serviceIds,
              title,
              category.slice(0, 64),
              imageUrl,
              body.featured ? 1 : 0,
              createdAt,
            )
            .run();

          await bumpSyncVersion(env.DB, authedProvider.id);

          const created = await env.DB.prepare('SELECT * FROM portfolio_items WHERE id = ? LIMIT 1')
            .bind(id)
            .first<PortfolioRow>();
          return json({ portfolioItem: created ? mapPortfolioRow(created) : null }, 201);
        }

        const prtMatch = /^\/api\/admin\/portfolio\/([A-Za-z0-9_-]{4,64})$/.exec(path);
        if (prtMatch) {
          if (!hasStorePermission(auth, 'manage_portfolio')) {
            return json({ error: 'Missing permission to edit or delete photos.' }, 403);
          }
          const existing = await env.DB.prepare('SELECT * FROM portfolio_items WHERE id = ? AND provider_id = ? LIMIT 1')
            .bind(prtMatch[1], authedProvider.id)
            .first<PortfolioRow>();
          if (!existing) return json({ error: 'Photo not found.' }, 404);

          if (method === 'DELETE') {
            await env.DB.prepare('DELETE FROM portfolio_items WHERE id = ? AND provider_id = ?')
              .bind(existing.id, authedProvider.id)
              .run();
            await bumpSyncVersion(env.DB, authedProvider.id);
            return json({ ok: true });
          }

          if (method === 'PATCH') {
            const body = await readJsonBody(request);
            const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim().slice(0, 120) : existing.title;
            const category = typeof body.category === 'string' && body.category.trim() ? body.category.trim().slice(0, 64) : existing.category;
            const imageUrl =
              typeof body.imageUrl === 'string' && body.imageUrl.trim()
                ? isValidImageUrlInput(body.imageUrl)
                  ? body.imageUrl.trim()
                  : existing.image_url
                : existing.image_url;
            const featured = body.featured !== undefined ? (body.featured ? 1 : 0) : existing.featured;

            let nextLinks = { serviceId: existing.service_id, serviceIds: existing.service_ids };
            if (body.serviceIds !== undefined || body.serviceId !== undefined) {
              const rawIds = parseServiceIdList(body.serviceIds ?? body.serviceId);
              if (rawIds.length > 0) {
                const owned = await env.DB.prepare('SELECT id FROM services WHERE provider_id = ?')
                  .bind(authedProvider.id)
                  .all<{ id: string }>();
                const ownedSet = new Set((owned.results ?? []).map((s) => s.id));
                if (rawIds.some((id) => !ownedSet.has(id))) {
                  return json({ error: 'Choose services that belong to your store.' }, 400);
                }
              }
              nextLinks = serializePortfolioServiceIds(rawIds);
            }

            await env.DB.prepare(
              `UPDATE portfolio_items SET
                title = ?, category = ?, image_url = ?, featured = ?, service_id = ?, service_ids = ?
               WHERE id = ? AND provider_id = ?`,
            )
              .bind(
                title,
                category,
                imageUrl,
                featured,
                nextLinks.serviceId,
                nextLinks.serviceIds,
                existing.id,
                authedProvider.id,
              )
              .run();

            await bumpSyncVersion(env.DB, authedProvider.id);

            const updated = await env.DB.prepare('SELECT * FROM portfolio_items WHERE id = ? LIMIT 1')
              .bind(existing.id)
              .first<PortfolioRow>();
            return json({ portfolioItem: updated ? mapPortfolioRow(updated) : null });
          }
        }

        // Bookings status / staff assignment / QR check-in
        const bkMatch = /^\/api\/admin\/bookings\/([A-Za-z0-9_-]{4,64})$/.exec(path);
        if (bkMatch && method === 'PATCH') {
          const existing = await env.DB.prepare('SELECT * FROM bookings WHERE id = ? AND provider_id = ? LIMIT 1')
            .bind(bkMatch[1], authedProvider.id)
            .first<BookingRow>();
          if (!existing) return json({ error: 'Booking not found.' }, 404);

          const body = await readJsonBody(request);
          const action = String(body.action ?? '');

          if (action === 'assign_staff') {
            if (!hasStorePermission(auth, 'manage_bookings')) {
              return json({ error: 'Missing permission to reassign staff.' }, 403);
            }
            const nextStaffId = String(body.staffMemberId ?? '').trim();
            let nextStaffName = '';
            if (nextStaffId) {
              const stRow = await env.DB.prepare(
                'SELECT id, display_name FROM store_team WHERE id = ? AND provider_id = ? AND is_active = 1 LIMIT 1',
              )
                .bind(nextStaffId, authedProvider.id)
                .first<{ id: string; display_name: string }>();
              if (!stRow) return json({ error: 'Staff member not found.' }, 404);
              nextStaffName = stRow.display_name;
            }
            await env.DB.prepare(
              'UPDATE bookings SET staff_member_id = ?, staff_member_name = ?, staff_assignment_mode = ? WHERE id = ? AND provider_id = ?',
            )
              .bind(nextStaffId, nextStaffName, nextStaffId ? 'preferred' : 'auto', existing.id, authedProvider.id)
              .run();
            await bumpSyncVersion(env.DB, authedProvider.id);
            const updated = await env.DB.prepare('SELECT * FROM bookings WHERE id = ? LIMIT 1')
              .bind(existing.id)
              .first<BookingRow>();
            return json({ booking: updated ? mapBookingRow(updated) : null });
          }

          if (action === 'check_in') {
            if (!hasStorePermission(auth, 'view_schedule') && !hasStorePermission(auth, 'manage_bookings')) {
              return json({ error: 'Missing permission for check-in.' }, 403);
            }
          } else if (!hasStorePermission(auth, 'manage_bookings')) {
            return json({ error: 'Missing permission to manage bookings.' }, 403);
          }

          if (action === 'cancel') {
            const outcome = await cancelBookingRecord(
              env.DB,
              existing,
              'admin',
              String(body.reason ?? ''),
              bumpSyncVersion,
            );
            if (!outcome.ok) return json({ error: outcome.error }, outcome.status);
            return json({ booking: outcome.booking });
          }

          if (action === 'reactivate') {
            const outcome = await reactivateBookingRecord(env.DB, existing, bumpSyncVersion);
            if (!outcome.ok) return json({ error: outcome.error }, outcome.status);
            return json({ booking: outcome.booking });
          }

          if (action === 'delete') {
            await env.DB.prepare('DELETE FROM bookings WHERE id = ? AND provider_id = ?')
              .bind(existing.id, authedProvider.id)
              .run();
            await bumpSyncVersion(env.DB, authedProvider.id);
            return json({ deleted: true, id: existing.id });
          }

          let nextBookingStatus = existing.booking_status;
          let nextDepositStatus = existing.deposit_status;
          let nextQrStatus = existing.qr_status;

          if (action === 'confirm') {
            nextBookingStatus = 'confirmed';
            nextDepositStatus = 'verified';
          } else if (action === 'reject_receipt') {
            nextDepositStatus = 'rejected';
          } else if (action === 'complete') {
            nextBookingStatus = 'completed';
            nextQrStatus = 'used';
          } else if (action === 'check_in') {
            nextBookingStatus = 'checked_in';
            nextQrStatus = 'used';
          } else {
            return json({ error: 'Invalid booking action.' }, 400);
          }

          await env.DB.prepare(
            'UPDATE bookings SET booking_status = ?, deposit_status = ?, qr_status = ? WHERE id = ? AND provider_id = ?',
          )
            .bind(nextBookingStatus, nextDepositStatus, nextQrStatus, existing.id, authedProvider.id)
            .run();

          await bumpSyncVersion(env.DB, authedProvider.id);

          const updated = await env.DB.prepare('SELECT * FROM bookings WHERE id = ? LIMIT 1')
            .bind(existing.id)
            .first<BookingRow>();

          let igQrSent = false;
          let igQrReason = '';
          if (action === 'confirm' && updated) {
            const qrNotifyRes = await sendInstagramQrPassOnConfirmIfLinked(env.DB, {
              apiKey: env.ZERNIO_API_KEY,
              provider: authedProvider,
              booking: updated,
              previousBookingStatus: existing.booking_status,
              previousDepositStatus: existing.deposit_status,
              origin: url.origin,
            }).catch(() => ({ sent: false, reason: 'unexpected_error' }));
            igQrSent = qrNotifyRes.sent;
            igQrReason = qrNotifyRes.reason ?? '';
            if (!igQrSent) {
              const centralRes = await dispatchCentralWaForBookingEvent(
                env.DB,
                env,
                url.origin,
                updated,
                authedProvider,
                'booking_confirmed_qr',
              ).catch(() => ({ sent: false }));
              if (centralRes.sent) igQrSent = true;
            }
          }

          return json({
            booking: updated ? mapBookingRow(updated) : null,
            igQrSent,
            ...(igQrReason ? { igQrReason } : {}),
          });
        }

        if (path === '/api/admin/reviews' && method === 'GET') {
          const data = await loadAdminReviews(env.DB, authedProvider.id);
          return json(data);
        }

        if (path === '/api/admin/bookings' && method === 'POST') {
          return handleAdminCreateManualBookingRoute(request, env, auth, url.origin, bumpSyncVersion);
        }

        if (path === '/api/admin/check-in' && method === 'POST') {
          if (!hasStorePermission(auth, 'view_schedule') && !hasStorePermission(auth, 'manage_bookings')) {
            return json({ error: 'Missing permission to redeem QR passes.' }, 403);
          }
          const body = await readJsonBody(request);
          const token = String(body.token ?? '').trim();
          const bRow = await env.DB.prepare('SELECT * FROM bookings WHERE qr_token = ? AND provider_id = ? LIMIT 1')
            .bind(token, authedProvider.id)
            .first<BookingRow>();
          if (!bRow) return json({ error: 'Invalid or unknown QR pass.' }, 404);
          if (bRow.booking_status === 'cancelled') {
            return json({ error: 'This booking was cancelled.', booking: mapBookingRow(bRow) }, 409);
          }
          if (bRow.booking_status === 'completed') {
            return json({ error: 'This appointment has already been completed.', booking: mapBookingRow(bRow) }, 409);
          }
          if (bRow.qr_status === 'used') {
            return json({ error: 'This QR check-in pass was already redeemed.', booking: mapBookingRow(bRow) }, 409);
          }
          await env.DB.prepare(
            "UPDATE bookings SET booking_status = 'checked_in', qr_status = 'used' WHERE id = ? AND provider_id = ?",
          )
            .bind(bRow.id, authedProvider.id)
            .run();
          await bumpSyncVersion(env.DB, authedProvider.id);
          const updated = await env.DB.prepare('SELECT * FROM bookings WHERE id = ? LIMIT 1')
            .bind(bRow.id)
            .first<BookingRow>();
          return json({ booking: updated ? mapBookingRow(updated) : null });
        }

        return json({ error: 'Not found.' }, 404);
      }

      return json({ error: 'Not found.' }, 404);
    } catch (err) {
      console.error(
        JSON.stringify({
          level: 'error',
          path,
          method,
          error: err instanceof Error ? err.message : 'Unhandled error',
        }),
      );
      return json({ error: 'Internal server error.' }, 500);
    }
  },
  async scheduled(_event: ScheduledEvent, env: Env, _ctx: ExecutionContext): Promise<void> {
    await purgeExpiredCancelledBookings(env.DB);
    await processDueGreetingFollowups(env.DB, { bumpSyncVersion });
    await processDueCentralWaAutomations(env.DB, env, 'https://www.zahya.tech').catch(() => {});
  },
};

export async function handleAdminCreateManualBookingRoute(
  request: Request,
  env: { DB: D1Database; ZERNIO_API_KEY?: string },
  auth: Awaited<ReturnType<typeof resolveAuthedProviderFromRequest>>,
  origin: string,
  bumpSync: (db: D1Database, providerId: string) => Promise<void> = bumpSyncVersion,
  testHooks?: {
    nowIso?: string;
    sendStructuredReply?: Parameters<typeof sendCrmManualBookingNotification>[1]['sendStructuredReply'];
  },
): Promise<Response> {
  if (!auth.provider || auth.accessType === 'none') {
    return json({ error: 'Unauthorized' }, 401);
  }
  if (!hasStorePermission(auth, 'manage_bookings')) {
    return json({ error: 'Missing permission to create manual bookings.' }, 403);
  }

  const authedProvider = auth.provider;
  const body = await readJsonBody(request);
  const clientName = String(body.clientName ?? '').trim().slice(0, 100);
  const rawContact = String(body.clientWhatsapp ?? body.igUsername ?? '').trim();
  let clientWhatsapp = rawContact.slice(0, 64);
  const conversationId = String(body.conversationId ?? body.fromHandoffThreadId ?? '').trim().slice(0, 160);
  const rawServiceIds = body.serviceIds ?? body.serviceId;
  const bookingDate = String(body.bookingDate ?? '').trim();
  const startTime = String(body.startTime ?? '').trim();
  const requestedStaffId = String(body.staffMemberId ?? 'any').trim() || 'any';
  const requestedBranchId = String(body.branchId ?? '').trim();
  const locationMode: 'studio' | 'home' = body.locationMode === 'home' ? 'home' : 'studio';
  const clientAddress = String(body.clientAddress ?? '').trim().slice(0, 200);
  const bookingStatus: 'confirmed' | 'pending' =
    body.bookingStatus === 'pending' ? 'pending' : 'confirmed';
  const depositStatus: 'verified' | 'unpaid' | 'pending_review' =
    body.depositStatus === 'verified' || body.depositStatus === 'pending_review'
      ? body.depositStatus
      : 'unpaid';
  const generateQr = body.generateQr !== false;
  const allowConflictOverride = body.allowConflictOverride === true;
  const notes = String(body.notes ?? '').trim().slice(0, 400);

  if (!clientName) {
    return json({ error: 'Client name is required.' }, 400);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(bookingDate) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(startTime)) {
    return json({ error: 'Choose a valid booking date (YYYY-MM-DD) and start time (HH:MM).' }, 400);
  }

  const serviceIds = parseServiceIdList(rawServiceIds);
  if (serviceIds.length === 0) {
    return json({ error: 'Select at least one service.' }, 400);
  }

  const provider = mapProviderRow(authedProvider);
  if (locationMode === 'home' && !clientAddress) {
    return json({ error: 'Enter the client address for a home / on-site appointment.' }, 400);
  }
  const activeBranches = getActiveBranches(provider);
  let chosenBranch: (typeof activeBranches)[number] | null = null;
  if (locationMode === 'studio' && activeBranches.length > 0) {
    if (requestedBranchId) {
      chosenBranch = activeBranches.find((b) => b.id === requestedBranchId) ?? null;
      if (!chosenBranch) {
        return json({ error: 'Selected branch was not found or is paused.' }, 400);
      }
    } else if (activeBranches.length === 1) {
      chosenBranch = activeBranches[0];
    } else {
      chosenBranch = activeBranches[0];
    }
  }

  const svcRes = await env.DB.prepare(
    'SELECT * FROM services WHERE provider_id = ? AND is_active = 1',
  )
    .bind(provider.id)
    .all<ServiceRow>();
  const activeServices = (svcRes.results ?? []).map(mapServiceRow);
  const selected = serviceIds
    .map((id) => activeServices.find((s) => s.id === id))
    .filter((s): s is NonNullable<typeof s> => Boolean(s));
  if (selected.length !== serviceIds.length) {
    return json({ error: 'One or more selected services do not belong to this studio or are inactive.' }, 400);
  }

  const requestedCurrency = cleanCurrencyCode(body.currency) || undefined;
  let quote;
  try {
    quote = computeMultiServiceQuote(provider, selected, requestedCurrency);
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'Unable to calculate service quote.' }, 400);
  }
  const startMin = toMinutes(startTime);
  const endMin = startMin + quote.totalDurationMinutes;
  if (endMin > 24 * 60) {
    return json({ error: 'Selected time + service duration goes past midnight.' }, 400);
  }
  const endTime = toHHMM(endMin);

  const [publicStaff, dayBookingsRes] = await Promise.all([
    loadPublicStaffForProvider(env.DB, provider.id),
    env.DB.prepare(
      "SELECT id, client_name, service_summary, start_time, end_time, booking_status, staff_member_id, staff_member_name, branch_id FROM bookings WHERE provider_id = ? AND booking_date = ? AND booking_status != 'cancelled'",
    )
      .bind(provider.id, bookingDate)
      .all<Pick<
        BookingRow,
        | 'id'
        | 'client_name'
        | 'service_summary'
        | 'start_time'
        | 'end_time'
        | 'booking_status'
        | 'staff_member_id'
        | 'staff_member_name'
        | 'branch_id'
      >>(),
  ]);

  const dayBookings = filterBookingsForBranchAvailability(
    dayBookingsRes.results ?? [],
    chosenBranch?.id || '',
    activeBranches,
  );
  const branchStaff = chosenBranch
    ? getEligibleStaffForBranch(publicStaff, chosenBranch.id)
    : publicStaff;
  const eligibleStaff = getEligibleStaffForServices(branchStaff, selected);
  const buf = quote.combinedBufferMinutes;

  const overlaps = (b: { start_time: string; end_time: string }) =>
    startMin < toMinutes(b.end_time) + buf && toMinutes(b.start_time) < endMin + buf;

  let assignedStaffId = '';
  let assignedStaffName = '';
  let staffAssignmentMode: 'auto' | 'preferred' = 'auto';
  let conflicts: Array<{
    id: string;
    clientName: string;
    serviceSummary: string;
    startTime: string;
    endTime: string;
    staffMemberName: string;
  }> = [];

  if (requestedStaffId !== 'any' && eligibleStaff.length > 0) {
    const chosenStaff = eligibleStaff.find((s) => s.id === requestedStaffId);
    if (!chosenStaff) {
      return json({ error: 'Selected specialist is not assigned to those services.' }, 400);
    }
    staffAssignmentMode = 'preferred';
    assignedStaffId = chosenStaff.id;
    assignedStaffName = chosenStaff.displayName;
    conflicts = dayBookings
      .filter((b) => (b.staff_member_id === chosenStaff.id || !b.staff_member_id) && overlaps(b))
      .map((b) => ({
        id: b.id,
        clientName: b.client_name,
        serviceSummary: b.service_summary,
        startTime: b.start_time,
        endTime: b.end_time,
        staffMemberName: b.staff_member_name || '',
      }));
  } else if (eligibleStaff.length > 0) {
    const weekMin = addDaysYmd(bookingDate, -3);
    const weekMax = addDaysYmd(bookingDate, 3);
    const weekRes = await env.DB.prepare(
      "SELECT staff_member_id, booking_date, start_time, end_time, booking_status FROM bookings WHERE provider_id = ? AND booking_date >= ? AND booking_date <= ? AND booking_status != 'cancelled'",
    )
      .bind(provider.id, weekMin, weekMax)
      .all<Pick<BookingRow, 'staff_member_id' | 'booking_date' | 'start_time' | 'end_time' | 'booking_status'>>();

    const winner = pickOptimalStaffMember({
      eligibleStaff,
      startTime,
      endTime,
      bufferMinutes: buf,
      dayBookings: dayBookings.map((b) => ({
        startTime: b.start_time,
        endTime: b.end_time,
        bookingStatus: b.booking_status as 'pending' | 'confirmed' | 'checked_in' | 'completed' | 'cancelled',
        staffMemberId: b.staff_member_id || '',
      })),
      rollingStats: computeStaffWorkloads(weekRes.results ?? [], bookingDate),
    });

    if (winner) {
      assignedStaffId = winner.id;
      assignedStaffName = winner.displayName;
      staffAssignmentMode = 'auto';
    } else {
      conflicts = dayBookings.filter(overlaps).map((b) => ({
        id: b.id,
        clientName: b.client_name,
        serviceSummary: b.service_summary,
        startTime: b.start_time,
        endTime: b.end_time,
        staffMemberName: b.staff_member_name || '',
      }));
      if (conflicts.length === 0) {
        conflicts = [
          {
            id: 'conflict_slot',
            clientName: 'Existing schedule',
            serviceSummary: quote.titlesSummary,
            startTime,
            endTime,
            staffMemberName: '',
          },
        ];
      }
    }
  } else {
    conflicts = dayBookings.filter(overlaps).map((b) => ({
      id: b.id,
      clientName: b.client_name,
      serviceSummary: b.service_summary,
      startTime: b.start_time,
      endTime: b.end_time,
      staffMemberName: b.staff_member_name || '',
    }));
  }

  if (conflicts.length > 0 && !allowConflictOverride) {
    return json(
      {
        error:
          'Selected time conflicts with an existing booking. Enable override to book this slot anyway.',
        conflict: true,
        conflicts,
      },
      409,
    );
  }

  const bookingId = `bk_${crypto.randomUUID().replace(/-/g, '')}`;
  const qrToken = generateQr
    ? `qr_${crypto.randomUUID().replace(/-/g, '')}`
    : `noqr_${crypto.randomUUID().replace(/-/g, '')}`;
  const qrStatus = generateQr ? 'active' : 'disabled';
  const createdAt = (testHooks?.nowIso || '').trim() || new Date().toISOString();
  const finalNotes =
    notes ||
    (allowConflictOverride && conflicts.length > 0
      ? 'Manual booking by staff (slot conflict override)'
      : 'Manual booking by staff');

  let linkedConvo: DmConversationRow | null = null;
  let linkedIgSenderId = '';
  let linkedIgUsername = '';
  let linkedSourceChannel = 'direct';
  if (conversationId) {
    linkedConvo = await env.DB.prepare(
      'SELECT * FROM dm_conversations WHERE id = ? AND store_slug = ? LIMIT 1',
    )
      .bind(conversationId, authedProvider.slug)
      .first<DmConversationRow>();
    if (linkedConvo) {
      linkedIgSenderId = (linkedConvo.sender_id || '').trim();
      linkedIgUsername = (linkedConvo.sender_username || '').trim();
      const convoPlatform = normalizeZernioPlatform(linkedConvo.platform);
      linkedSourceChannel = convoPlatform === 'whatsapp' ? 'wa_dm' : 'ig_dm';
      if (!clientWhatsapp) {
        clientWhatsapp = (
          convoPlatform === 'whatsapp'
            ? linkedIgUsername || linkedIgSenderId
            : linkedIgUsername
              ? `@${linkedIgUsername.replace(/^@+/, '')}`
              : ''
        ).slice(0, 64);
      }
    }
  }

  await env.DB.prepare(
    `INSERT INTO bookings (
      id, provider_id, clerk_user_id, client_email, service_id, service_ids, service_summary,
      client_name, client_whatsapp, booking_date, start_time, end_time,
      location_mode, client_address, branch_id, branch_name, branch_address, total_price, deposit_required, currency,
      receipt_url, deposit_status, booking_status, qr_token, qr_status, notes,
      ig_sender_id, ig_username, source_channel,
      staff_member_id, staff_member_name, staff_assignment_mode, created_at
    ) VALUES (?, ?, NULL, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      bookingId,
      provider.id,
      selected[0].id,
      serviceIds.join(','),
      quote.titlesSummary,
      clientName,
      clientWhatsapp,
      bookingDate,
      startTime,
      endTime,
      locationMode,
      clientAddress,
      locationMode === 'studio' ? chosenBranch?.id || '' : '',
      locationMode === 'studio' ? chosenBranch?.name || '' : '',
      locationMode === 'studio' ? chosenBranch?.address || '' : '',
      quote.totalPrice,
      quote.depositRequired,
      quote.currency,
      depositStatus,
      bookingStatus,
      qrToken,
      qrStatus,
      finalNotes,
      linkedIgSenderId,
      linkedIgUsername,
      linkedSourceChannel,
      assignedStaffId,
      assignedStaffName,
      staffAssignmentMode,
      createdAt,
    )
    .run();

  const inserted = await env.DB.prepare('SELECT * FROM bookings WHERE id = ? LIMIT 1')
    .bind(bookingId)
    .first<BookingRow>();

  let dmNotification: CrmManualBookingNotifyResult | undefined;
  if (conversationId && inserted) {
    dmNotification = await sendCrmManualBookingNotification(env.DB, {
      apiKey: env.ZERNIO_API_KEY,
      provider: authedProvider,
      conversationId,
      booking: inserted,
      generateQr,
      origin,
      nowIso: testHooks?.nowIso,
      sendStructuredReply: testHooks?.sendStructuredReply,
    }).catch(() => ({
      linked: Boolean(linkedConvo),
      sent: false,
      reason: 'unexpected_error',
    }));
  }

  if (!dmNotification?.sent && inserted && !testHooks?.sendStructuredReply) {
    await dispatchCentralWaForBookingEvent(
      env.DB,
      env,
      origin,
      inserted,
      authedProvider,
      inserted.booking_status === 'confirmed' ? 'booking_confirmed_qr' : 'booking_pending',
    ).catch(() => {});
  }

  await bumpSync(env.DB, provider.id);

  return json(
    {
      booking: inserted ? mapBookingRow(inserted) : null,
      checkInUrl: generateQr ? `${origin}/check-in/${qrToken}` : '',
      overrodeConflict: allowConflictOverride && conflicts.length > 0,
      ...(dmNotification ? { dmNotification } : {}),
    },
    201,
  );
}

function normalizeValidUntilInput(raw: unknown): { ok: boolean; value: string } {
  if (raw === undefined || raw === null) return { ok: true, value: '' };
  const clean = String(raw).trim();
  if (!clean) return { ok: true, value: '' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return { ok: false, value: '' };
  return { ok: true, value: clean };
}

async function handleAdminCatalogItemRoutes(
  request: Request,
  db: D1Database,
  auth: Awaited<ReturnType<typeof resolveAuthedProviderFromRequest>>,
  authedProvider: ProviderRow,
  path: string,
  method: string,
): Promise<Response | null> {
  const isOffersEndpoint = path === '/api/admin/offers' || path.startsWith('/api/admin/offers/');
  if ((path === '/api/admin/services' || path === '/api/admin/offers') && method === 'POST') {
    if (!hasStorePermission(auth, 'manage_services')) {
      return json({ error: `Missing permission to create ${isOffersEndpoint ? 'offers' : 'services'}.` }, 403);
    }
    const body = await readJsonBody(request);
    const itemType = isOffersEndpoint || body.itemType === 'offer' ? 'offer' : 'service';
    const title = cleanIgSafeText(body.title, 100, false);
    const fallbackCat = itemType === 'offer' ? 'Offers' : 'General';
    const category = cleanIgSafeText(body.category, 64, false) || fallbackCat;
    if (!title) {
      return json({ error: `Enter a ${itemType === 'offer' ? 'offer' : 'service'} name (1–100 characters).` }, 400);
    }
    const validUntilRes = normalizeValidUntilInput(body.validUntil);
    if (!validUntilRes.ok) {
      return json({ error: 'Valid-until date must use YYYY-MM-DD format.' }, 400);
    }
    const durationMinutes = Math.max(15, Math.min(720, Math.round(Number(body.durationMinutes) || 60)));
    const bufferMinutes = Math.max(0, Math.min(180, Math.round(Number(body.bufferMinutes) || 0)));
    const currencyMode = cleanCurrencyMode(body.currencyMode, cleanCurrencyMode(authedProvider.currency_mode, 'EGP'));
    const normalizedPrices = normalizeServicePricesInput({
      prices: body.prices,
      priceEgp: body.priceEgp,
      priceSdg: body.priceSdg,
    });
    const originalPricesObj =
      body.originalPrices && typeof body.originalPrices === 'object' && !Array.isArray(body.originalPrices)
        ? normalizeServicePricesInput({ prices: body.originalPrices }).prices
        : {};
    const badgeLabel = cleanIgSafeText(body.badgeLabel, 40, false);
    const includedServiceIds = normalizeStaffIdList(body.includedServiceIds).slice(0, 20);
    const depositAmount = roundMoney(Math.max(0, Number(body.depositAmount) || 0));
    const imageUrl = typeof body.imageUrl === 'string' && isValidImageUrlInput(body.imageUrl) ? body.imageUrl.trim() : '';
    const description = cleanIgSafeText(body.description, 600, true);
    const staffIds = normalizeStaffIdList(body.staffIds);
    const branchIds = normalizeBranchIdList(body.branchIds);
    const isActive = body.isActive === false ? 0 : 1;
    const id = `${itemType === 'offer' ? 'ofr' : 'svc'}_${crypto.randomUUID().replace(/-/g, '')}`;
    const createdAt = new Date().toISOString();

    await db
      .prepare(
        `INSERT INTO services (
          id, provider_id, title, category, duration_minutes, buffer_minutes,
          currency_mode, price_egp, price_sdg, prices_json, original_prices_json,
          item_type, badge_label, included_service_ids, valid_until,
          deposit_amount, image_url, description, staff_ids, branch_ids, is_active, sort_order, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      )
      .bind(
        id,
        authedProvider.id,
        title,
        category,
        durationMinutes,
        bufferMinutes,
        currencyMode,
        normalizedPrices.priceEgp,
        normalizedPrices.priceSdg,
        JSON.stringify(normalizedPrices.prices),
        JSON.stringify(originalPricesObj),
        itemType,
        badgeLabel,
        JSON.stringify(includedServiceIds),
        validUntilRes.value,
        depositAmount,
        imageUrl,
        description,
        JSON.stringify(staffIds),
        JSON.stringify(branchIds),
        isActive,
        createdAt,
      )
      .run();

    await bumpSyncVersion(db, authedProvider.id);

    const created = await db.prepare('SELECT * FROM services WHERE id = ? LIMIT 1').bind(id).first<ServiceRow>();
    const mapped = created ? mapServiceRow(created) : null;
    return json(itemType === 'offer' ? { offer: mapped, service: mapped } : { service: mapped }, 201);
  }

  const itemMatch = /^\/api\/admin\/(?:services|offers)\/([A-Za-z0-9_-]{4,64})$/.exec(path);
  if (!itemMatch) return null;

  if (!hasStorePermission(auth, 'manage_services')) {
    return json({ error: `Missing permission to modify ${isOffersEndpoint ? 'offers' : 'services'}.` }, 403);
  }
  const existing = await db
    .prepare('SELECT * FROM services WHERE id = ? AND provider_id = ? LIMIT 1')
    .bind(itemMatch[1], authedProvider.id)
    .first<ServiceRow>();
  if (!existing) {
    return json({ error: `${isOffersEndpoint ? 'Offer' : 'Service'} not found.` }, 404);
  }

  if (method === 'DELETE') {
    await db.prepare('DELETE FROM services WHERE id = ? AND provider_id = ?').bind(existing.id, authedProvider.id).run();
    await bumpSyncVersion(db, authedProvider.id);
    return json({ ok: true });
  }

  if (method === 'PATCH') {
    const body = await readJsonBody(request);
    const title = cleanIgSafeText(body.title, 100, false) || existing.title;
    const category = cleanIgSafeText(body.category, 64, false) || existing.category;
    const durationMinutes =
      body.durationMinutes !== undefined
        ? Math.max(15, Math.min(720, Math.round(Number(body.durationMinutes) || 60)))
        : existing.duration_minutes;
    const bufferMinutes =
      body.bufferMinutes !== undefined
        ? Math.max(0, Math.min(180, Math.round(Number(body.bufferMinutes) || 0)))
        : existing.buffer_minutes;
    const currencyMode = cleanCurrencyMode(body.currencyMode, cleanCurrencyMode(existing.currency_mode));
    const existingMapped = mapServiceRow(existing);
    const hasExplicitPricesMap = Boolean(body.prices && typeof body.prices === 'object' && !Array.isArray(body.prices));
    const normalizedPrices = normalizeServicePricesInput({
      existing: hasExplicitPricesMap ? undefined : existingMapped.prices,
      prices: hasExplicitPricesMap ? body.prices : undefined,
      priceEgp: body.priceEgp !== undefined ? body.priceEgp : hasExplicitPricesMap ? undefined : existing.price_egp,
      priceSdg: body.priceSdg !== undefined ? body.priceSdg : hasExplicitPricesMap ? undefined : existing.price_sdg,
    });
    const originalPricesJson =
      body.originalPrices !== undefined
        ? JSON.stringify(
            body.originalPrices && typeof body.originalPrices === 'object' && !Array.isArray(body.originalPrices)
              ? normalizeServicePricesInput({ prices: body.originalPrices }).prices
              : {},
          )
        : existing.original_prices_json || '{}';
    const badgeLabel =
      body.badgeLabel !== undefined ? cleanIgSafeText(body.badgeLabel, 40, false) : existing.badge_label || '';
    const includedServiceIdsJson =
      body.includedServiceIds !== undefined
        ? JSON.stringify(normalizeStaffIdList(body.includedServiceIds).slice(0, 20))
        : existing.included_service_ids || '[]';
    let validUntil = existing.valid_until || '';
    if (body.validUntil !== undefined) {
      const validUntilRes = normalizeValidUntilInput(body.validUntil);
      if (!validUntilRes.ok) {
        return json({ error: 'Valid-until date must use YYYY-MM-DD format.' }, 400);
      }
      validUntil = validUntilRes.value;
    }
    const itemType =
      body.itemType === 'offer'
        ? 'offer'
        : body.itemType === 'service'
          ? 'service'
          : existing.item_type === 'offer'
            ? 'offer'
            : 'service';
    const depositAmount =
      body.depositAmount !== undefined ? roundMoney(Math.max(0, Number(body.depositAmount) || 0)) : existing.deposit_amount;
    const imageUrl =
      typeof body.imageUrl === 'string'
        ? body.imageUrl.trim() === ''
          ? ''
          : isValidImageUrlInput(body.imageUrl)
            ? body.imageUrl.trim()
            : existing.image_url
        : existing.image_url;
    const description =
      typeof body.description === 'string' ? cleanIgSafeText(body.description, 600, true) : existing.description;
    const staffIdsJson =
      body.staffIds !== undefined ? JSON.stringify(normalizeStaffIdList(body.staffIds)) : existing.staff_ids || '[]';
    const branchIdsJson =
      body.branchIds !== undefined ? JSON.stringify(normalizeBranchIdList(body.branchIds)) : existing.branch_ids || '[]';
    const isActive = body.isActive !== undefined ? (body.isActive ? 1 : 0) : existing.is_active;

    await db
      .prepare(
        `UPDATE services SET
          title = ?, category = ?, duration_minutes = ?, buffer_minutes = ?,
          currency_mode = ?, price_egp = ?, price_sdg = ?, prices_json = ?, original_prices_json = ?,
          item_type = ?, badge_label = ?, included_service_ids = ?, valid_until = ?,
          deposit_amount = ?, image_url = ?, description = ?, staff_ids = ?, branch_ids = ?, is_active = ?
         WHERE id = ? AND provider_id = ?`,
      )
      .bind(
        title,
        category,
        durationMinutes,
        bufferMinutes,
        currencyMode,
        normalizedPrices.priceEgp,
        normalizedPrices.priceSdg,
        JSON.stringify(normalizedPrices.prices),
        originalPricesJson,
        itemType,
        badgeLabel,
        includedServiceIdsJson,
        validUntil,
        depositAmount,
        imageUrl,
        description,
        staffIdsJson,
        branchIdsJson,
        isActive,
        existing.id,
        authedProvider.id,
      )
      .run();

    await bumpSyncVersion(db, authedProvider.id);

    const updated = await db.prepare('SELECT * FROM services WHERE id = ? LIMIT 1').bind(existing.id).first<ServiceRow>();
    const mapped = updated ? mapServiceRow(updated) : null;
    return json(itemType === 'offer' ? { offer: mapped, service: mapped } : { service: mapped });
  }

  return null;
}
