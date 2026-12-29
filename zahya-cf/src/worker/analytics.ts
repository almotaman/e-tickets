import {
  ALLOWED_ANALYTICS_EVENT_TYPES,
  ALLOWED_ANALYTICS_SCOPES,
  classifyTrafficSource,
  detectDeviceType,
  extractReferrerHost,
  formatAnalyticsSourceLabel,
  formatAnalyticsStepLabel,
  resolveAnalyticsRangeStartIso,
  sanitizeAnalyticsRange,
  sanitizeUtmTag,
  type AnalyticsEventType,
  type AnalyticsRange,
  type AnalyticsScope,
} from '../shared/analytics.ts';
import { isProviderProActive, PRO_PLAN_PRICE_EGP } from '../shared/proPlan.ts';
import type {
  AdminAnalyticsResponse,
  AnalyticsClickStat,
  AnalyticsExitStat,
  AnalyticsFunnelStep,
  AnalyticsSessionSummary,
  AnalyticsSourceStat,
  Provider,
  SuperadminAnalyticsResponse,
} from '../shared/types.ts';
import type { BookingRow, IgAutomationRuleRow, ProviderRow } from './db.ts';

export interface AnalyticsEventRow {
  id: string;
  session_id: string;
  visitor_id: string;
  store_slug: string;
  scope: string;
  event_type: string;
  step_name: string;
  page_path: string;
  target_id: string;
  target_label: string;
  source_channel: string;
  utm_source: string;
  utm_medium: string;
  utm_campaign: string;
  referrer_host: string;
  device_type: string;
  country: string;
  city: string;
  duration_ms: number;
  scroll_pct: number;
  meta_json: string;
  created_at: string;
}

const BOT_UA_RE = /\b(bot|crawler|spider|slurp|bingpreview|googlebot|yandexbot|baiduspider|ahrefsbot|semrushbot|headlesschrome|lighthouse)\b/i;

function cleanAnalyticsText(raw: unknown, maxLen: number): string {
  return String(raw ?? '')
    .replace(/[\u0000-\u001F\u007F<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function addRevenue(map: Record<string, number>, currency: string, amount: number): void {
  const code = (currency || 'EGP').toUpperCase().trim() || 'EGP';
  const val = Number(amount) || 0;
  if (val <= 0) return;
  map[code] = (map[code] || 0) + val;
}

export async function recordAnalyticsEvents(
  request: Request,
  db: D1Database,
  rawBody: unknown,
  nowOverrideIso?: string,
): Promise<{ ok: boolean; recorded: number; ignored?: string }> {
  const ua = request.headers.get('user-agent') || '';
  if (ua && BOT_UA_RE.test(ua) && !/instagram|fban|fbav/i.test(ua)) {
    return { ok: true, recorded: 0, ignored: 'bot' };
  }

  const bodyObj =
    rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody)
      ? (rawBody as Record<string, unknown>)
      : {};
  const listRaw = Array.isArray(bodyObj.events)
    ? bodyObj.events
    : Array.isArray(rawBody)
      ? rawBody
      : [bodyObj];

  const items = listRaw
    .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object' && !Array.isArray(x)))
    .slice(0, 25);

  if (items.length === 0) {
    return { ok: true, recorded: 0, ignored: 'empty' };
  }

  const cf = (request as Request & { cf?: { country?: string; city?: string } }).cf;
  const country = cleanAnalyticsText(cf?.country ?? '', 12).toUpperCase();
  const city = cleanAnalyticsText(cf?.city ?? '', 64);
  const detectedDevice = detectDeviceType(ua);
  const baseNow = nowOverrideIso || new Date().toISOString();

  const statements: D1PreparedStatement[] = [];
  for (const item of items) {
    const rawEventType = String(item.eventType ?? '').trim() as AnalyticsEventType;
    if (!ALLOWED_ANALYTICS_EVENT_TYPES.includes(rawEventType)) continue;

    const rawScope = String(item.scope ?? 'store').trim() as AnalyticsScope;
    const scope = ALLOWED_ANALYTICS_SCOPES.includes(rawScope) ? rawScope : 'store';
    const sessionId = cleanAnalyticsText(item.sessionId, 80);
    if (!sessionId) continue;

    const visitorId = cleanAnalyticsText(item.visitorId, 80) || sessionId;
    const storeSlug = cleanAnalyticsText(item.storeSlug, 80).toLowerCase().replace(/[^a-z0-9-]/g, '');
    const stepName = cleanAnalyticsText(item.stepName, 64);
    const pagePath = cleanAnalyticsText(item.pagePath, 240) || '/';
    const targetId = cleanAnalyticsText(item.targetId, 80);
    const targetLabel = cleanAnalyticsText(item.targetLabel, 120);
    const utmSource = sanitizeUtmTag(item.utmSource, 64);
    const utmMedium = sanitizeUtmTag(item.utmMedium, 64);
    const utmCampaign = sanitizeUtmTag(item.utmCampaign, 64);
    const referrerHost = extractReferrerHost(cleanAnalyticsText(item.referrer, 240));
    const explicitDevice = String(item.deviceType ?? '').trim();
    const deviceType =
      explicitDevice === 'ig_webview' || explicitDevice === 'mobile' || explicitDevice === 'desktop'
        ? explicitDevice
        : detectedDevice;
    const sourceChannel = classifyTrafficSource({
      explicitChannel: cleanAnalyticsText(item.sourceChannel, 40),
      utmSource,
      utmMedium,
      referrerHost,
      hasIgToken: Boolean(item.hasIgToken),
      igSourceHint: cleanAnalyticsText(item.igSourceHint, 24),
      isInternalDirectoryReferrer: Boolean(item.isInternalDirectoryReferrer),
    });
    const durationMs = Math.max(0, Math.min(3_600_000, Math.round(Number(item.durationMs) || 0)));
    const scrollPct = Math.max(0, Math.min(100, Math.round(Number(item.scrollPct) || 0)));
    const metaJson =
      item.meta && typeof item.meta === 'object' && !Array.isArray(item.meta)
        ? JSON.stringify(item.meta).slice(0, 400)
        : '{}';
    const createdAt =
      typeof item.timestamp === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(item.timestamp)
        ? item.timestamp.slice(0, 32)
        : baseNow;
    const id = `evt_${crypto.randomUUID().replace(/-/g, '')}`;

    statements.push(
      db
        .prepare(
          `INSERT INTO analytics_events (
            id, session_id, visitor_id, store_slug, scope, event_type, step_name,
            page_path, target_id, target_label, source_channel, utm_source, utm_medium,
            utm_campaign, referrer_host, device_type, country, city, duration_ms, scroll_pct,
            meta_json, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          id,
          sessionId,
          visitorId,
          storeSlug,
          scope,
          rawEventType,
          stepName,
          pagePath,
          targetId,
          targetLabel,
          sourceChannel,
          utmSource,
          utmMedium,
          utmCampaign,
          referrerHost,
          deviceType,
          country,
          city,
          durationMs,
          scrollPct,
          metaJson,
          createdAt,
        ),
    );
  }

  if (statements.length === 0) {
    return { ok: true, recorded: 0, ignored: 'no_valid_events' };
  }

  try {
    await db.batch(statements);
  } catch (err) {
    console.warn('analytics insert skipped:', err instanceof Error ? err.message : String(err));
    return { ok: true, recorded: 0 };
  }
  return { ok: true, recorded: statements.length };
}

interface GroupedSession {
  sessionId: string;
  visitorId: string;
  storeSlug: string;
  sourceChannel: string;
  utmCampaign: string;
  deviceType: string;
  country: string;
  city: string;
  startedAtMs: number;
  startedAt: string;
  maxDurationMs: number;
  maxScrollPct: number;
  steps: Set<string>;
  lastStep: string;
  lastExitPath: string;
  converted: boolean;
  events: AnalyticsEventRow[];
}

function buildSessionGroups(eventRows: AnalyticsEventRow[]): GroupedSession[] {
  const map = new Map<string, GroupedSession>();
  const chronological = [...eventRows].sort((a, b) => a.created_at.localeCompare(b.created_at));
  for (const row of chronological) {
    let sess = map.get(row.session_id);
    const ts = Date.parse(row.created_at) || 0;
    if (!sess) {
      sess = {
        sessionId: row.session_id,
        visitorId: row.visitor_id || row.session_id,
        storeSlug: row.store_slug || '',
        sourceChannel: row.source_channel || 'direct',
        utmCampaign: row.utm_campaign || '',
        deviceType: row.device_type || 'desktop',
        country: row.country || '',
        city: row.city || '',
        startedAtMs: ts,
        startedAt: row.created_at,
        maxDurationMs: 0,
        maxScrollPct: 0,
        steps: new Set<string>(),
        lastStep: '',
        lastExitPath: row.page_path || '/',
        converted: false,
        events: [],
      };
      map.set(row.session_id, sess);
    }
    if (!sess.storeSlug && row.store_slug) sess.storeSlug = row.store_slug;
    if (sess.sourceChannel === 'direct' && row.source_channel && row.source_channel !== 'direct') {
      sess.sourceChannel = row.source_channel;
    }
    if (!sess.utmCampaign && row.utm_campaign) sess.utmCampaign = row.utm_campaign;
    if (!sess.country && row.country) sess.country = row.country;
    if (!sess.city && row.city) sess.city = row.city;
    sess.maxDurationMs = Math.max(sess.maxDurationMs, Number(row.duration_ms) || 0);
    sess.maxScrollPct = Math.max(sess.maxScrollPct, Number(row.scroll_pct) || 0);
    if (row.step_name) {
      sess.steps.add(row.step_name);
      sess.lastStep = row.step_name;
    }
    if (row.page_path) sess.lastExitPath = row.page_path;
    if (row.event_type === 'booking_complete') {
      sess.converted = true;
      sess.steps.add('booking_complete');
      sess.lastStep = 'booking_complete';
    } else if (row.event_type === 'booking_receipt') {
      sess.steps.add('booking_receipt');
      sess.steps.add('booking_details');
    } else if (row.event_type === 'booking_details') {
      sess.steps.add('booking_details');
    } else if (row.event_type === 'booking_datetime') {
      sess.steps.add('booking_datetime');
    } else if (row.event_type === 'booking_open') {
      sess.steps.add('booking_open');
    } else if (row.event_type === 'service_view' || row.event_type === 'service_select') {
      sess.steps.add('service_view');
    } else if (row.event_type === 'page_view' && row.store_slug) {
      sess.steps.add('store_visit');
    }
    sess.events.push(row);
  }
  return [...map.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

function buildBookingFunnelSteps(sessions: GroupedSession[], confirmedBookingCount: number): AnalyticsFunnelStep[] {
  const storeSessions = sessions.filter((s) => Boolean(s.storeSlug));
  const visitCount = storeSessions.filter(
    (s) => s.steps.has('store_visit') || s.events.some((e) => e.scope === 'store'),
  ).length;
  const serviceCount = storeSessions.filter((s) => s.steps.has('service_view')).length;
  const openCount = storeSessions.filter((s) => s.steps.has('booking_open')).length;
  const timeCount = storeSessions.filter((s) => s.steps.has('booking_datetime')).length;
  const detailsCount = storeSessions.filter(
    (s) => s.steps.has('booking_details') || s.steps.has('booking_receipt') || s.steps.has('booking_submit'),
  ).length;
  const trackedComplete = storeSessions.filter((s) => s.converted).length;
  const completedCount = Math.max(trackedComplete, confirmedBookingCount);

  const rawStages = [
    { key: 'store_visit', label: formatAnalyticsStepLabel('store_visit', 'en'), count: Math.max(visitCount, serviceCount, openCount, completedCount) },
    { key: 'service_view', label: formatAnalyticsStepLabel('service_view', 'en'), count: Math.max(serviceCount, openCount, completedCount) },
    { key: 'booking_open', label: formatAnalyticsStepLabel('booking_open', 'en'), count: Math.max(openCount, timeCount, detailsCount, completedCount) },
    { key: 'booking_datetime', label: formatAnalyticsStepLabel('booking_datetime', 'en'), count: Math.max(timeCount, detailsCount, completedCount) },
    { key: 'booking_details', label: formatAnalyticsStepLabel('booking_details', 'en'), count: Math.max(detailsCount, completedCount) },
    { key: 'booking_complete', label: formatAnalyticsStepLabel('booking_complete', 'en'), count: completedCount },
  ];

  const top = Math.max(1, rawStages[0].count);
  return rawStages.map((stage, idx) => {
    const prevCount = idx === 0 ? top : Math.max(1, rawStages[idx - 1].count);
    const pctOfStart = rawStages[0].count === 0 ? 0 : Math.min(100, Math.round((stage.count / top) * 100));
    const dropOffFromPrevPct =
      idx === 0 || rawStages[idx - 1].count === 0
        ? 0
        : Math.max(0, Math.min(100, Math.round(((rawStages[idx - 1].count - stage.count) / prevCount) * 100)));
    return {
      key: stage.key,
      label: stage.label,
      count: stage.count,
      pctOfStart,
      dropOffFromPrevPct,
    };
  });
}

function buildTrafficSources(
  eventRows: AnalyticsEventRow[],
  bookingRows: BookingRow[],
): AnalyticsSourceStat[] {
  const bySource = new Map<
    string,
    {
      views: number;
      visitors: Set<string>;
      bookings: number;
      revenueByCurrency: Record<string, number>;
    }
  >();

  const ensure = (key: string) => {
    let cur = bySource.get(key);
    if (!cur) {
      cur = { views: 0, visitors: new Set<string>(), bookings: 0, revenueByCurrency: {} };
      bySource.set(key, cur);
    }
    return cur;
  };

  for (const row of eventRows) {
    if (row.event_type === 'page_exit') continue;
    const ch = row.source_channel || 'direct';
    const entry = ensure(ch);
    if (row.event_type === 'page_view' || row.event_type === 'signup_view' || row.event_type === 'upgrade_view') {
      entry.views += 1;
    }
    entry.visitors.add(row.visitor_id || row.session_id);
  }

  for (const bk of bookingRows) {
    if (bk.booking_status === 'cancelled') continue;
    const ch =
      (bk.source_channel || '').trim() ||
      (bk.ig_sender_id?.trim() ? 'ig_dm' : 'direct');
    const entry = ensure(ch);
    entry.bookings += 1;
    addRevenue(entry.revenueByCurrency, bk.currency, bk.total_price);
  }

  return [...bySource.entries()]
    .map(([sourceChannel, info]) => {
      const views = info.views || info.visitors.size;
      const denom = Math.max(views, info.bookings);
      return {
        sourceChannel,
        label: formatAnalyticsSourceLabel(sourceChannel, 'en'),
        views,
        visitors: info.visitors.size,
        bookings: info.bookings,
        conversionPct: denom > 0 ? Math.min(100, Math.round((info.bookings / denom) * 1000) / 10) : 0,
        revenueByCurrency: info.revenueByCurrency,
      };
    })
    .sort((a, b) => b.views + b.bookings * 5 - (a.views + a.bookings * 5));
}

function buildClicksAndExits(sessions: GroupedSession[], eventRows: AnalyticsEventRow[]): {
  topClicks: AnalyticsClickStat[];
  exitSteps: AnalyticsExitStat[];
} {
  const clickMap = new Map<string, AnalyticsClickStat>();
  for (const ev of eventRows) {
    if (
      ev.event_type !== 'cta_click' &&
      ev.event_type !== 'service_view' &&
      ev.event_type !== 'service_select' &&
      ev.event_type !== 'booking_open'
    ) {
      continue;
    }
    const label = (ev.target_label || ev.step_name || ev.event_type).trim();
    if (!label) continue;
    const k = `${ev.event_type}::${label}`;
    const existing = clickMap.get(k);
    if (existing) {
      existing.clicks += 1;
    } else {
      clickMap.set(k, { targetLabel: label, eventType: ev.event_type, clicks: 1 });
    }
  }
  const topClicks = [...clickMap.values()].sort((a, b) => b.clicks - a.clicks).slice(0, 12);

  const exitMap = new Map<
    string,
    { stepName: string; pagePath: string; exits: number; totalDuration: number; totalScroll: number }
  >();
  for (const s of sessions) {
    if (s.converted) continue;
    const step = s.lastStep || 'store_visit';
    const key = `${step}::${s.lastExitPath || '/'}`;
    const cur = exitMap.get(key) ?? {
      stepName: step,
      pagePath: s.lastExitPath || '/',
      exits: 0,
      totalDuration: 0,
      totalScroll: 0,
    };
    cur.exits += 1;
    cur.totalDuration += s.maxDurationMs;
    cur.totalScroll += s.maxScrollPct;
    exitMap.set(key, cur);
  }
  const exitSteps: AnalyticsExitStat[] = [...exitMap.values()]
    .map((x) => ({
      stepName: formatAnalyticsStepLabel(x.stepName, 'en'),
      pagePath: x.pagePath,
      exits: x.exits,
      avgDurationMs: x.exits > 0 ? Math.round(x.totalDuration / x.exits) : 0,
      avgScrollPct: x.exits > 0 ? Math.round(x.totalScroll / x.exits) : 0,
    }))
    .sort((a, b) => b.exits - a.exits)
    .slice(0, 10);

  return { topClicks, exitSteps };
}

function buildDevicesAndLocations(sessions: GroupedSession[]): {
  devices: Array<{ deviceType: string; sessions: number; bookings: number }>;
  locations: Array<{ label: string; sessions: number }>;
} {
  const devMap = new Map<string, { sessions: number; bookings: number }>();
  const locMap = new Map<string, number>();

  for (const s of sessions) {
    const dev = s.deviceType || 'desktop';
    const dCur = devMap.get(dev) ?? { sessions: 0, bookings: 0 };
    dCur.sessions += 1;
    if (s.converted) dCur.bookings += 1;
    devMap.set(dev, dCur);

    const locLabel = s.city && s.country ? `${s.city}, ${s.country}` : s.country || s.city || 'Unknown';
    locMap.set(locLabel, (locMap.get(locLabel) || 0) + 1);
  }

  return {
    devices: [...devMap.entries()]
      .map(([deviceType, v]) => ({ deviceType, ...v }))
      .sort((a, b) => b.sessions - a.sessions),
    locations: [...locMap.entries()]
      .map(([label, sessions]) => ({ label, sessions }))
      .sort((a, b) => b.sessions - a.sessions)
      .slice(0, 10),
  };
}

function buildSessionSummaries(sessions: GroupedSession[], limit: number): AnalyticsSessionSummary[] {
  return sessions.slice(0, limit).map((s) => ({
    sessionId: s.sessionId,
    storeSlug: s.storeSlug,
    sourceChannel: formatAnalyticsSourceLabel(s.sourceChannel, 'en'),
    utmCampaign: s.utmCampaign,
    deviceType: s.deviceType,
    country: s.country,
    city: s.city,
    startedAt: s.startedAt,
    lastStep: formatAnalyticsStepLabel(s.lastStep || 'store_visit', 'en'),
    converted: s.converted,
    totalDurationMs: s.maxDurationMs,
    maxScrollPct: s.maxScrollPct,
    events: s.events.slice(0, 15).map((ev) => ({
      eventType: ev.event_type,
      stepName: ev.step_name || ev.event_type,
      targetLabel: ev.target_label || ev.page_path,
      offsetSeconds: Math.max(0, Math.round(((Date.parse(ev.created_at) || s.startedAtMs) - s.startedAtMs) / 1000)),
    })),
  }));
}

function buildDailySeries(
  eventRows: AnalyticsEventRow[],
  bookingRows: BookingRow[],
  range: AnalyticsRange,
): Array<{ date: string; views: number; bookings: number }> {
  const days = range === 'today' ? 1 : range === '30d' ? 30 : 7;
  const map = new Map<string, { views: number; bookings: number }>();
  const now = new Date();
  for (let i = days - 1; i >= 0; i -= 1) {
    const d = new Date(now.getTime() - i * 86_400_000);
    const ymd = d.toISOString().slice(0, 10);
    map.set(ymd, { views: 0, bookings: 0 });
  }
  for (const ev of eventRows) {
    if (ev.event_type !== 'page_view') continue;
    const ymd = ev.created_at.slice(0, 10);
    const cur = map.get(ymd);
    if (cur) cur.views += 1;
    else if (range === 'all') map.set(ymd, { views: 1, bookings: 0 });
  }
  for (const bk of bookingRows) {
    if (bk.booking_status === 'cancelled') continue;
    const ymd = bk.created_at.slice(0, 10);
    const cur = map.get(ymd);
    if (cur) cur.bookings += 1;
    else if (range === 'all') map.set(ymd, { views: 0, bookings: 1 });
  }
  return [...map.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, val]) => ({ date, views: val.views, bookings: val.bookings }));
}

export async function loadStoreAnalytics(
  db: D1Database,
  provider: Provider,
  rawRange?: string | null,
  nowDate?: Date,
): Promise<AdminAnalyticsResponse> {
  const range = sanitizeAnalyticsRange(rawRange);
  const startIso = resolveAnalyticsRangeStartIso(range, nowDate);
  const isPro = isProviderProActive(provider);

  const [evRes, bkRes, ruleRes] = await Promise.all([
    db
      .prepare(
        'SELECT * FROM analytics_events WHERE store_slug = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 5000',
      )
      .bind(provider.slug, startIso)
      .all<AnalyticsEventRow>()
      .catch(() => ({ results: [] as AnalyticsEventRow[] })),
    db
      .prepare('SELECT * FROM bookings WHERE provider_id = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 3000')
      .bind(provider.id, startIso)
      .all<BookingRow>()
      .catch(() => ({ results: [] as BookingRow[] })),
    isPro
      ? db
          .prepare('SELECT * FROM ig_automation_rules WHERE store_slug = ?')
          .bind(provider.slug)
          .all<IgAutomationRuleRow>()
          .catch(() => ({ results: [] as IgAutomationRuleRow[] }))
      : Promise.resolve({ results: [] as IgAutomationRuleRow[] }),
  ]);

  const eventRows = evRes.results ?? [];
  const bookingRows = bkRes.results ?? [];

  const totalViews = eventRows.filter((e) => e.event_type === 'page_view').length;
  const uniqueVisitorSet = new Set(eventRows.map((e) => e.visitor_id || e.session_id));
  const nonCancelled = bookingRows.filter((b) => b.booking_status !== 'cancelled');
  const confirmedBookings = nonCancelled.filter(
    (b) => b.booking_status === 'confirmed' || b.booking_status === 'checked_in' || b.booking_status === 'completed',
  ).length;
  const cancelledBookings = bookingRows.filter((b) => b.booking_status === 'cancelled').length;
  const revenueByCurrency: Record<string, number> = {};
  const topSvcMap = new Map<string, { title: string; count: number; revenue: number; currency: string }>();

  for (const b of nonCancelled) {
    addRevenue(revenueByCurrency, b.currency, b.total_price);
    const svcTitle = b.service_summary || 'Service';
    const key = `${svcTitle}::${b.currency}`;
    const cur = topSvcMap.get(key) ?? { title: svcTitle, count: 0, revenue: 0, currency: b.currency || 'EGP' };
    cur.count += 1;
    cur.revenue += Number(b.total_price) || 0;
    topSvcMap.set(key, cur);
  }

  const denom = Math.max(uniqueVisitorSet.size || totalViews, nonCancelled.length);
  const conversionRatePct = denom > 0 ? Math.min(100, Math.round((nonCancelled.length / denom) * 1000) / 10) : 0;

  const basic: AdminAnalyticsResponse['basic'] = {
    totalViews,
    uniqueVisitors: uniqueVisitorSet.size,
    totalBookings: nonCancelled.length,
    confirmedBookings,
    cancelledBookings,
    conversionRatePct,
    revenueByCurrency,
    topBookedServices: [...topSvcMap.values()].sort((a, b) => b.count - a.count).slice(0, 6),
    dailySeries: buildDailySeries(eventRows, bookingRows, range),
  };

  if (!isPro) {
    return {
      range,
      isPro: false,
      metaPixelId: provider.metaPixelId || '',
      basic,
      proInsights: null,
    };
  }

  const sessions = buildSessionGroups(eventRows);
  const bookingFunnel = buildBookingFunnelSteps(sessions, nonCancelled.length);
  const trafficSources = buildTrafficSources(eventRows, bookingRows);
  const { topClicks, exitSteps } = buildClicksAndExits(sessions, eventRows);
  const { devices, locations } = buildDevicesAndLocations(sessions);

  const rules = ruleRes.results ?? [];
  const ruleTriggers = rules.reduce((sum, r) => sum + (Number(r.trigger_count) || 0), 0);
  const igBookings = nonCancelled.filter(
    (b) => Boolean(b.ig_sender_id?.trim()) || (b.source_channel || '').startsWith('ig_'),
  );
  const igRevenueByCurrency: Record<string, number> = {};
  for (const b of igBookings) addRevenue(igRevenueByCurrency, b.currency, b.total_price);

  return {
    range,
    isPro: true,
    metaPixelId: provider.metaPixelId || '',
    basic,
    proInsights: {
      trafficSources,
      bookingFunnel,
      topClicks,
      exitSteps,
      devices,
      locations,
      igAutomationRoi: {
        activeRules: rules.filter((r) => Number(r.is_active) === 1).length,
        ruleTriggers,
        igBookings: igBookings.length,
        igRevenueByCurrency,
      },
      recentSessions: buildSessionSummaries(sessions, 25),
    },
  };
}

export async function loadSuperadminAnalytics(
  db: D1Database,
  rawRange?: string | null,
  filterStoreSlug?: string | null,
  nowDate?: Date,
): Promise<SuperadminAnalyticsResponse> {
  const range = sanitizeAnalyticsRange(rawRange);
  const startIso = resolveAnalyticsRangeStartIso(range, nowDate);
  const slugFilter = (filterStoreSlug || '').trim().toLowerCase().replace(/[^a-z0-9-]/g, '');

  const [evRes, bkRes, provRes, svcCountsRes, connRes, upgRes] = await Promise.all([
    (slugFilter
      ? db
          .prepare('SELECT * FROM analytics_events WHERE store_slug = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 8000')
          .bind(slugFilter, startIso)
      : db
          .prepare('SELECT * FROM analytics_events WHERE created_at >= ? ORDER BY created_at DESC LIMIT 8000')
          .bind(startIso)
    )
      .all<AnalyticsEventRow>()
      .catch(() => ({ results: [] as AnalyticsEventRow[] })),
    db
      .prepare('SELECT * FROM bookings WHERE created_at >= ? ORDER BY created_at DESC LIMIT 5000')
      .bind(startIso)
      .all<BookingRow>()
      .catch(() => ({ results: [] as BookingRow[] })),
    db
      .prepare('SELECT * FROM providers ORDER BY created_at DESC')
      .all<ProviderRow>()
      .catch(() => ({ results: [] as ProviderRow[] })),
    db
      .prepare('SELECT provider_id, COUNT(*) AS cnt FROM services WHERE is_active = 1 GROUP BY provider_id')
      .all<{ provider_id: string; cnt: number }>()
      .catch(() => ({ results: [] as Array<{ provider_id: string; cnt: number }> })),
    db
      .prepare("SELECT store_slug FROM zernio_connections WHERE status = 'connected'")
      .all<{ store_slug: string }>()
      .catch(() => ({ results: [] as Array<{ store_slug: string }> })),
    db
      .prepare("SELECT id, status, reviewed_at, created_at FROM pro_upgrade_requests WHERE created_at >= ?")
      .bind(startIso)
      .all<{ id: string; status: string; reviewed_at?: string; created_at: string }>()
      .catch(() => ({ results: [] as Array<{ id: string; status: string; reviewed_at?: string; created_at: string }> })),
  ]);

  const eventRows = evRes.results ?? [];
  const allProviders = provRes.results ?? [];
  const filteredProviders = slugFilter ? allProviders.filter((p) => p.slug === slugFilter) : allProviders;
  const provIdSet = new Set(filteredProviders.map((p) => p.id));
  const bookingRows = (bkRes.results ?? []).filter((b) => !slugFilter || provIdSet.has(b.provider_id));
  const nonCancelled = bookingRows.filter((b) => b.booking_status !== 'cancelled');

  const svcCountByProv = new Map<string, number>();
  for (const r of svcCountsRes.results ?? []) {
    svcCountByProv.set(r.provider_id, Number(r.cnt) || 0);
  }
  const connectedSlugs = new Set((connRes.results ?? []).map((r) => r.store_slug));

  const sessions = buildSessionGroups(eventRows);
  const totalViews = eventRows.filter((e) => e.event_type === 'page_view' || e.event_type === 'signup_view').length;
  const uniqueVisitors = new Set(eventRows.map((e) => e.visitor_id || e.session_id)).size;

  const createdInRange = filteredProviders.filter((p) => p.created_at >= startIso);
  const activeProStores = allProviders.filter((p) =>
    isProviderProActive({
      planTier: p.plan_tier === 'pro' ? 'pro' : 'free',
      proExpiresAt: p.pro_expires_at || '',
    }),
  ).length;
  const gmvByCurrency: Record<string, number> = {};
  for (const b of nonCancelled) addRevenue(gmvByCurrency, b.currency, b.total_price);

  const bookingStarts = sessions.filter((s) => s.steps.has('booking_open')).length;
  const storeVisitCount = Math.max(
    sessions.filter((s) => Boolean(s.storeSlug)).length,
    bookingStarts,
    nonCancelled.length,
  );
  const completedBookingsRatePct =
    storeVisitCount > 0 ? Math.min(100, Math.round((nonCancelled.length / storeVisitCount) * 1000) / 10) : 0;

  // Build SaaS Onboarding Funnel
  const homeVisits = Math.max(
    sessions.filter((s) => s.steps.has('home_view') || s.events.some((e) => e.page_path === '/')).length,
    createdInRange.length,
  );
  const signupViews = Math.max(
    sessions.filter((s) => s.steps.has('signup_start') || s.events.some((e) => e.event_type === 'signup_view')).length,
    createdInRange.length,
  );
  const storesCreated = createdInRange.length;
  const storesWithService = createdInRange.filter((p) => (svcCountByProv.get(p.id) || 0) > 0).length;
  const storesConnectedIg = createdInRange.filter((p) => connectedSlugs.has(p.slug)).length;
  const bookingCountByProv = new Map<string, number>();
  for (const b of nonCancelled) {
    bookingCountByProv.set(b.provider_id, (bookingCountByProv.get(b.provider_id) || 0) + 1);
  }
  const storesWithBooking = createdInRange.filter((p) => (bookingCountByProv.get(p.id) || 0) > 0).length;
  const upgradeViews = sessions.filter((s) => s.events.some((e) => e.event_type === 'upgrade_view')).length;
  const approvedUpgrades = (upgRes.results ?? []).filter((u) => u.status === 'approved').length;

  const saasRaw = [
    { key: 'home_view', label: 'Landed on Zahya (/)', count: Math.max(homeVisits, signupViews) },
    { key: 'signup_start', label: 'Opened Signup (/signup)', count: Math.max(signupViews, storesCreated) },
    { key: 'store_created', label: 'Created Store', count: storesCreated },
    { key: 'added_service', label: 'Added >= 1 Service/Offer', count: storesWithService },
    { key: 'connected_ig', label: 'Connected Instagram', count: storesConnectedIg },
    { key: 'first_booking', label: 'Got >= 1 Booking', count: storesWithBooking },
    { key: 'upgrade_view', label: 'Visited Pro Upgrade', count: Math.max(upgradeViews, approvedUpgrades) },
    { key: 'pro_approved', label: 'Upgraded to Pro', count: approvedUpgrades },
  ];
  const saasTop = Math.max(1, saasRaw[0].count);
  const saasOnboardingFunnel: AnalyticsFunnelStep[] = saasRaw.map((st, idx) => {
    const prev = idx === 0 ? saasTop : Math.max(1, saasRaw[idx - 1].count);
    return {
      key: st.key,
      label: st.label,
      count: st.count,
      pctOfStart: saasRaw[0].count === 0 ? 0 : Math.min(100, Math.round((st.count / saasTop) * 100)),
      dropOffFromPrevPct:
        idx === 0 || saasRaw[idx - 1].count === 0
          ? 0
          : Math.max(0, Math.min(100, Math.round(((saasRaw[idx - 1].count - st.count) / prev) * 100))),
    };
  });

  const platformCustomerFunnel = buildBookingFunnelSteps(sessions, nonCancelled.length);
  const trafficSources = buildTrafficSources(eventRows, bookingRows);
  const { topClicks: clickHotspots, exitSteps: exitHotspots } = buildClicksAndExits(sessions, eventRows);
  const { devices, locations } = buildDevicesAndLocations(sessions);

  // Campaign UTM table
  const utmMap = new Map<string, { campaign: string; source: string; views: number; signups: number; bookings: number }>();
  for (const ev of eventRows) {
    if (!ev.utm_campaign && !ev.utm_source) continue;
    const camp = ev.utm_campaign || '(no campaign)';
    const src = ev.utm_source || ev.source_channel || 'direct';
    const key = `${camp}::${src}`;
    const cur = utmMap.get(key) ?? { campaign: camp, source: src, views: 0, signups: 0, bookings: 0 };
    if (ev.event_type === 'page_view' || ev.event_type === 'signup_view') cur.views += 1;
    if (ev.event_type === 'store_created') cur.signups += 1;
    utmMap.set(key, cur);
  }
  for (const b of nonCancelled) {
    if (!b.utm_campaign && !b.source_channel) continue;
    const camp = b.utm_campaign || '(direct/ig)';
    const src = b.source_channel || 'direct';
    const key = `${camp}::${src}`;
    const cur = utmMap.get(key) ?? { campaign: camp, source: src, views: 0, signups: 0, bookings: 0 };
    cur.bookings += 1;
    utmMap.set(key, cur);
  }

  // Per-store performance table
  const sessionsByStore = new Map<string, GroupedSession[]>();
  for (const s of sessions) {
    if (!s.storeSlug) continue;
    const arr = sessionsByStore.get(s.storeSlug) ?? [];
    arr.push(s);
    sessionsByStore.set(s.storeSlug, arr);
  }

  const storeBreakdown = filteredProviders
    .map((p) => {
      const storeSessions = sessionsByStore.get(p.slug) ?? [];
      const views = storeSessions.filter((s) => s.events.some((e) => e.event_type === 'page_view')).length || storeSessions.length;
      const starts = storeSessions.filter((s) => s.steps.has('booking_open')).length;
      const bookings = bookingCountByProv.get(p.id) || 0;
      const exitCounts = new Map<string, number>();
      for (const s of storeSessions) {
        if (s.converted) continue;
        const step = s.lastStep || 'store_visit';
        exitCounts.set(step, (exitCounts.get(step) || 0) + 1);
      }
      const topExitRaw = [...exitCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
      const denom = Math.max(views, bookings);
      return {
        slug: p.slug,
        name: p.name,
        planTier: isProviderProActive({ planTier: p.plan_tier === 'pro' ? 'pro' : 'free', proExpiresAt: p.pro_expires_at || '' })
          ? 'pro'
          : 'free',
        views,
        bookingStarts: starts,
        bookings,
        conversionPct: denom > 0 ? Math.min(100, Math.round((bookings / denom) * 1000) / 10) : 0,
        topExitStep: topExitRaw ? formatAnalyticsStepLabel(topExitRaw, 'en') : '—',
      };
    })
    .sort((a, b) => b.views + b.bookings * 5 - (a.views + a.bookings * 5))
    .slice(0, 30);

  return {
    range,
    kpis: {
      totalViews,
      uniqueVisitors,
      storeSignups: storesCreated,
      activeProStores,
      totalBookings: nonCancelled.length,
      completedBookingsRatePct,
      gmvByCurrency,
      estimatedMonthlyProEgp: activeProStores * PRO_PLAN_PRICE_EGP,
    },
    saasOnboardingFunnel,
    platformCustomerFunnel,
    trafficSources,
    utmCampaigns: [...utmMap.values()].sort((a, b) => b.views + b.bookings - (a.views + a.bookings)).slice(0, 15),
    storeBreakdown,
    clickHotspots,
    exitHotspots,
    devices,
    locations,
    recentSessions: buildSessionSummaries(sessions, 40),
  };
}
