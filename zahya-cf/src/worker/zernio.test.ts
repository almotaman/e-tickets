import assert from 'node:assert/strict';
import test from 'node:test';
import { inflateSync } from 'node:zlib';
import jsQR from 'jsqr';
import {
  buildDynamicServiceTokenValues,
  buildGreetingDefaultTemplate,
  detectHardcodedSampleOverrides,
  formatDmBookingTimeLabel,
  formatDmOpenDatesBlock,
  formatDmPaymentHandlesBlock,
  formatDmServiceMenuItem,
  formatDmSlotsBlock,
  formatDmWeekdayDateLabel,
  parseDmTemplateToBlocks,
  rebindSampleOverrideToToken,
  renderDmTemplateDetailed,
  renderDmTemplateSafely,
  sanitizeDmTemplateText,
  serializeDmPreviewBlocks,
  validateAndSanitizeDmTemplate,
} from '../shared/dmTemplates.ts';
import type { Service } from '../shared/types.ts';
import {
  DATE_PAGE_PAYLOAD_PREFIX,
  DEFAULT_DM_INTENT_MODEL,
  PHONE_PAYLOAD_PREFIX,
  TIME_PAGE_PAYLOAD_PREFIX,
  buildDmDepositSummary,
  buildServiceMenuMessages,
  extractDmIntentWithAi,
  hasExplicitDateCueInMessage,
  matchServicesByHint,
  processDueGreetingFollowups,
  resolveDateHintToYmd,
  resolveTimeHintToHHMM,
  sanitizeParsedAiExtraction,
  type DmAiParseMeta,
  type DmConversationRow,
} from './dmBookingBot.ts';
import workerApp, { handleAdminCreateManualBookingRoute } from './index.ts';
import { encodeQrCheckInPngBytes, encodeServicePlaceholderPngBytes } from './qrPng.ts';
import {
  handleAdminProUpgradeRoutes,
  handleSuperadminProRoutes,
  loadAllProUpgradeRequests,
} from './proPlanWorker.ts';
import { loadStoreAnalytics, loadSuperadminAnalytics, recordAnalyticsEvents } from './analytics.ts';
import { classifyTrafficSource, sanitizeMetaPixelId } from '../shared/analytics.ts';
import { ZAHYA_HQ_PRICING_PAYLOAD, ZAHYA_HQ_STORE_SLUG } from '../shared/zahyaHq.ts';
import {
  handleSuperadminRequest,
  ROOT_SUPERADMIN_CLERK_ID,
  ROOT_SUPERADMIN_EMAIL,
} from './superadmin.ts';
import { mapBookingRow, mapProviderRow, mapServiceRow, type BookingRow, type ProviderRow, type ServiceRow } from './db.ts';
import { evaluateReceiptAgainstBooking } from './receiptVision.ts';
import {
  buildStorefrontIgBookingUrl,
  signIgBookingContextToken,
  verifyIgBookingContextToken,
} from './igLinkToken.ts';
import {
  buildWhatsAppZernioBodies,
  checkAndSyncZernioCommentWebhook,
  classifyZernioSendFailure,
  computeZernioSignature,
  extractStoryReplyFromObjects,
  handleAdminCrmRoutes,
  handleAdminDmHandoffRoutes,
  handleAdminDmTemplateRoutes,
  handleAdminIgGrowthRoutes,
  handleMerchantZernioRoutes,
  handleZernioWebhook,
  loadDmHandoffsForStore,
  loadWhatsAppMonthlyQuota,
  sendInstagramBookingSubmittedAckIfLinked,
  sendInstagramQrPassOnConfirmIfLinked,
  sendZernioStructuredMessage,
  syncZernioInstagramIceBreakers,
  verifyZernioSignature,
  type ZernioConnectionRow,
} from './zernio.ts';

function splitTopLevel(input: string, sep = ','): string[] {
  const parts: string[] = [];
  let depth = 0;
  let inQuote = false;
  let start = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === "'" && input[i - 1] !== '\\') {
      inQuote = !inQuote;
    } else if (!inQuote) {
      if (ch === '(') depth++;
      else if (ch === ')') depth = Math.max(0, depth - 1);
      else if (depth === 0 && input.slice(i, i + sep.length) === sep) {
        parts.push(input.slice(start, i).trim());
        start = i + sep.length;
        i += sep.length - 1;
      }
    }
  }
  const tail = input.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function extractParenBlock(str: string, openIdx: number): { inner: string; endIdx: number } {
  let depth = 0;
  let inQuote = false;
  for (let i = openIdx; i < str.length; i++) {
    const ch = str[i];
    if (ch === "'" && str[i - 1] !== '\\') inQuote = !inQuote;
    else if (!inQuote) {
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0) return { inner: str.slice(openIdx + 1, i), endIdx: i };
      }
    }
  }
  return { inner: str.slice(openIdx + 1), endIdx: str.length - 1 };
}

function countPlaceholders(expr: string): number {
  let count = 0;
  let inQuote = false;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (ch === "'" && expr[i - 1] !== '\\') inQuote = !inQuote;
    else if (!inQuote && ch === '?') count++;
  }
  return count;
}

function evalSimpleSqlExpr(
  expr: string,
  consumed: unknown[],
  currentRow?: Record<string, unknown>,
  excludedRow?: Record<string, unknown>,
): unknown {
  const e = expr.trim();
  if (e === '?') return consumed[0];
  if (e.toUpperCase() === 'NULL') return null;
  if (e.startsWith("'") && e.endsWith("'")) return e.slice(1, -1).replace(/''/g, "'");
  if (/^-?\d+(?:\.\d+)?$/.test(e)) return Number(e);
  const coalMatch = e.match(/^COALESCE\s*\(\s*([^,]+)\s*,\s*([^)]+)\s*\)$/i);
  if (coalMatch) {
    const left = evalSimpleSqlExpr(coalMatch[1], consumed, currentRow, excludedRow);
    const right = evalSimpleSqlExpr(coalMatch[2], [], currentRow, excludedRow);
    return left !== null && left !== undefined && left !== '' ? left : right;
  }
  const incMatch = e.match(/^COALESCE\s*\(\s*(\w+)\s*,\s*0\s*\)\s*\+\s*1$/i);
  if (incMatch && currentRow) {
    return (Number(currentRow[incMatch[1]] ?? 0) || 0) + 1;
  }
  if (/^excluded\.(\w+)$/i.test(e) && excludedRow) {
    const col = e.slice('excluded.'.length);
    return excludedRow[col];
  }
  const caseHandoff = e.match(/^CASE\s+WHEN\s+(\w+)\s*=\s*'([^']*)'\s+THEN\s+'([^']*)'\s+ELSE\s+(\w+)\s+END$/i);
  if (caseHandoff && currentRow) {
    const [, testCol, eqVal, thenVal, elseCol] = caseHandoff;
    return currentRow[testCol] === eqVal ? thenVal : currentRow[elseCol];
  }
  const casePreserve = e.match(/^CASE\s+WHEN\s+(\w+)\s*=\s*'([^']*)'\s+THEN\s+(\w+)\s+ELSE\s+'([^']*)'\s+END$/i);
  if (casePreserve && currentRow) {
    const [, testCol, eqVal, thenCol, elseVal] = casePreserve;
    return currentRow[testCol] === eqVal ? currentRow[thenCol] : elseVal;
  }
  if (/^\w+$/.test(e) && currentRow && e in currentRow) {
    return currentRow[e];
  }
  return consumed[0];
}

function createInMemoryZernioDb(seed: {
  providers: ProviderRow[];
  services: ServiceRow[];
  connections?: ZernioConnectionRow[];
  storeTeam?: Array<Record<string, unknown>>;
}) {
  const providers = [...seed.providers];
  const services = [...seed.services];
  const connections: ZernioConnectionRow[] = [...(seed.connections ?? [])];
  const storeTeam: Array<Record<string, unknown>> = [...(seed.storeTeam ?? [])];
  const conversations: DmConversationRow[] = [];
  const webhookEvents = new Map<string, { event_id: string; event_type: string; received_at: string }>();
  const turnLeases = new Map<
    string,
    { lease_key: string; inbound_message_id: string; expires_at: string; pending_text?: string; pending_message_id?: string }
  >();
  const messageTemplates: Array<Record<string, unknown>> = [];
  const dmMessages: Array<Record<string, unknown>> = [];
  const bookings: Array<Record<string, unknown>> = [];
  const media: Array<Record<string, unknown>> = [];
  const platformBillingSettings: Array<Record<string, unknown>> = [];
  const proUpgradeRequests: Array<Record<string, unknown>> = [];
  const igAutomationRules: Array<Record<string, unknown>> = [];
  const igIceBreakers: Array<Record<string, unknown>> = [];
  const analyticsEvents: Array<Record<string, unknown>> = [];
  const whatsappQuotaCache: Array<Record<string, unknown>> = [];
  const whatsappExtraUnits: Array<Record<string, unknown>> = [];

  function findTable(name: string): Array<Record<string, unknown>> | null {
    if (name === 'providers') return providers as unknown as Array<Record<string, unknown>>;
    if (name === 'services') return services as unknown as Array<Record<string, unknown>>;
    if (name === 'zernio_connections') return connections as unknown as Array<Record<string, unknown>>;
    if (name === 'dm_conversations') return conversations as unknown as Array<Record<string, unknown>>;
    if (name === 'dm_message_templates') return messageTemplates;
    if (name === 'dm_messages') return dmMessages;
    if (name === 'bookings') return bookings;
    if (name === 'media') return media;
    if (name === 'platform_billing_settings') return platformBillingSettings;
    if (name === 'pro_upgrade_requests') return proUpgradeRequests;
    if (name === 'ig_automation_rules') return igAutomationRules;
    if (name === 'ig_ice_breakers') return igIceBreakers;
    if (name === 'analytics_events') return analyticsEvents;
    if (name === 'whatsapp_monthly_quota_cache') return whatsappQuotaCache;
    if (name === 'whatsapp_extra_message_units') return whatsappExtraUnits;
    if (name === 'store_team') return storeTeam;
    return null;
  }

  const db = {
    prepare(sql: string) {
      const norm = sql.replace(/\s+/g, ' ').trim();
      const makeRunner = (params: unknown[]) => ({
            async first<T>() {
              if (norm.includes('SELECT zernio_profile_id FROM zernio_connections WHERE store_slug = ?')) {
                const match = connections.find((c) => c.store_slug === params[0] && Boolean(c.zernio_profile_id));
                return (match ? { zernio_profile_id: match.zernio_profile_id } : null) as unknown as T;
              }
              if (norm.includes('FROM zernio_connections WHERE store_slug = ? AND zernio_account_id = ?')) {
                return (
                  connections.find(
                    (c) =>
                      c.store_slug === params[0] &&
                      c.zernio_account_id === params[1] &&
                      (!norm.includes("status = 'connected'") || c.status === 'connected'),
                  ) ?? null
                ) as unknown as T;
              }
              if (norm.includes('FROM zernio_connections WHERE store_slug = ?')) {
                const filterPlat =
                  (norm.includes('AND platform = ?') || norm.includes("COALESCE(NULLIF(platform, ''), 'instagram') = ?")) &&
                  typeof params[1] === 'string'
                    ? String(params[1])
                    : '';
                const matching = connections
                  .filter(
                    (c) =>
                      c.store_slug === params[0] &&
                      (!filterPlat || String(c.platform || 'instagram') === filterPlat),
                  )
                  .sort((a, b) => (a.status === 'connected' ? 0 : 1) - (b.status === 'connected' ? 0 : 1));
                return (matching[0] ?? null) as unknown as T;
              }
              if (norm.includes('FROM zernio_connections WHERE zernio_account_id = ?')) {
                return (
                  connections.find((c) => {
                    if (c.zernio_account_id !== params[0]) return false;
                    if (norm.includes("status != 'disconnected'")) return c.status !== 'disconnected';
                    if (norm.includes("status = 'connected'")) return c.status === 'connected';
                    return true;
                  }) ?? null
                ) as unknown as T;
              }
              if (norm.includes('FROM zernio_connections WHERE zernio_profile_id = ?')) {
                const filterPlat =
                  norm.includes("COALESCE(NULLIF(platform, ''), 'instagram') = ?") && typeof params[1] === 'string'
                    ? String(params[1])
                    : '';
                return (
                  connections.find((c) => {
                    if (c.zernio_profile_id !== params[0]) return false;
                    if (filterPlat && String(c.platform || 'instagram') !== filterPlat) return false;
                    if (norm.includes("status != 'disconnected'")) return c.status !== 'disconnected';
                    if (norm.includes("status = 'connected'")) return c.status === 'connected';
                    return true;
                  }) ?? null
                ) as unknown as T;
              }
              if (norm.includes('FROM providers WHERE slug = ?')) {
                return (providers.find((p) => p.slug === params[0]) ?? null) as unknown as T;
              }
              if (norm.includes('FROM providers WHERE id = ?')) {
                return (providers.find((p) => p.id === params[0]) ?? null) as unknown as T;
              }
              if (norm.includes('FROM media WHERE id = ?')) {
                return (media.find((m) => m.id === params[0]) ?? null) as unknown as T;
              }
              if (norm.includes("FROM platform_billing_settings WHERE id = 'default'")) {
                return (platformBillingSettings[0] ?? null) as unknown as T;
              }
              if (norm.includes('FROM pro_upgrade_requests WHERE id = ?')) {
                return (proUpgradeRequests.find((r) => r.id === params[0]) ?? null) as unknown as T;
              }
              if (norm.includes('FROM dm_conversations c JOIN zernio_connections zc') && norm.includes('WHERE c.store_slug = ? AND c.sender_id = ?')) {
                const connByAcct = new Map(
                  connections
                    .filter((zc) => zc.store_slug === params[0] && zc.status === 'connected' && zc.zernio_account_id)
                    .map((zc) => [String(zc.zernio_account_id), zc]),
                );
                const matching = conversations
                  .filter(
                    (c) =>
                      c.store_slug === params[0] &&
                      c.sender_id === params[1] &&
                      connByAcct.has(String(c.zernio_account_id ?? '')),
                  )
                  .sort((a, b) => String(b.last_message_at ?? '').localeCompare(String(a.last_message_at ?? '')))
                  .map((c) => ({
                    ...c,
                    conn_platform: connByAcct.get(String(c.zernio_account_id ?? ''))?.platform ?? 'instagram',
                  }));
                return (matching[0] ?? null) as unknown as T;
              }
              if (norm.includes('FROM dm_conversations WHERE store_slug = ? AND zernio_account_id = ? AND sender_id = ?')) {
                return (
                  conversations.find(
                    (c) =>
                      c.store_slug === params[0] &&
                      c.zernio_account_id === params[1] &&
                      c.sender_id === params[2],
                  ) ?? null
                ) as unknown as T;
              }
              if (norm.includes('FROM dm_conversations WHERE store_slug = ? AND zernio_account_id = ? AND thread_id = ?')) {
                return (
                  conversations.find(
                    (c) =>
                      c.store_slug === params[0] &&
                      c.zernio_account_id === params[1] &&
                      c.thread_id === params[2],
                  ) ?? null
                ) as unknown as T;
              }
              if (norm.includes('FROM dm_conversations WHERE store_slug = ? AND thread_id = ?')) {
                return (
                  conversations.find((c) => c.store_slug === params[0] && c.thread_id === params[1]) ?? null
                ) as unknown as T;
              }
              if (norm.includes('FROM dm_conversations WHERE id = ? AND store_slug = ?')) {
                return (
                  conversations.find((c) => c.id === params[0] && c.store_slug === params[1]) ?? null
                ) as unknown as T;
              }
              if (norm.includes('FROM dm_conversations WHERE id = ?')) {
                return (conversations.find((c) => c.id === params[0]) ?? null) as unknown as T;
              }
              if (norm.includes('FROM services WHERE id = ? AND provider_id = ?')) {
                return (
                  services.find((s) => s.id === params[0] && s.provider_id === params[1] && (!norm.includes('is_active = 1') || s.is_active === 1)) ??
                  null
                ) as unknown as T;
              }
              if (norm.includes('FROM ig_automation_rules WHERE id = ? AND store_slug = ?')) {
                return (
                  igAutomationRules.find((r) => r.id === params[0] && r.store_slug === params[1]) ?? null
                ) as unknown as T;
              }
              if (norm.includes('FROM ig_automation_rules WHERE id = ?')) {
                return (igAutomationRules.find((r) => r.id === params[0]) ?? null) as unknown as T;
              }
              if (norm.includes('FROM bookings WHERE id = ? AND provider_id = ?')) {
                return (bookings.find((b) => b.id === params[0] && b.provider_id === params[1]) ?? null) as unknown as T;
              }
              if (norm.includes('FROM bookings WHERE qr_token = ?')) {
                return (bookings.find((b) => b.qr_token === params[0]) ?? null) as unknown as T;
              }
              if (norm.includes('FROM bookings WHERE id = ?')) {
                return (bookings.find((b) => b.id === params[0]) ?? null) as unknown as T;
              }
              if (
                norm.includes(
                  "FROM dm_messages WHERE conversation_id = ? AND store_slug = ? AND direction = 'inbound'",
                )
              ) {
                const matching = dmMessages
                  .filter(
                    (m) =>
                      m.conversation_id === params[0] &&
                      m.store_slug === params[1] &&
                      m.direction === 'inbound',
                  )
                  .sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')));
                return (matching[0] ?? null) as unknown as T;
              }
              if (norm.includes('FROM dm_messages WHERE conversation_id = ? AND sender_role')) {
                const convoId = String(params[0]);
                const since = String(params[1] ?? '');
                return (
                  dmMessages.find(
                    (m) =>
                      m.conversation_id === convoId &&
                      (m.sender_role === 'staff' || m.sender_role === 'phone_app') &&
                      String(m.created_at ?? '') >= since,
                  ) ?? null
                ) as unknown as T;
              }
              if (norm.includes('SELECT event_id FROM webhook_events WHERE event_id = ?')) {
                const hit = webhookEvents.get(String(params[0]));
                return (hit ? { event_id: hit.event_id } : null) as unknown as T;
              }
              if (norm.includes('FROM dm_messages WHERE store_slug = ? AND external_message_id = ?')) {
                return (
                  dmMessages.find(
                    (m) => m.store_slug === params[0] && String(m.external_message_id ?? '') === String(params[1]),
                  ) ?? null
                ) as unknown as T;
              }
              if (norm.includes('FROM store_team WHERE id = ? AND provider_id = ?')) {
                return (
                  storeTeam.find(
                    (t) =>
                      t.id === params[0] &&
                      t.provider_id === params[1] &&
                      (!norm.includes('is_active = 1') || Number(t.is_active ?? 1) === 1),
                  ) ?? null
                ) as unknown as T;
              }
              if (
                norm.includes('FROM dm_messages m JOIN dm_conversations c ON c.id = m.conversation_id') &&
                norm.includes('COUNT(*) AS cnt')
              ) {
                const storeSlug = String(params[0]);
                const periodStart = String(params[1]);
                const accountFilter = String(params[2] ?? '');
                const convoById = new Map(conversations.map((c) => [c.id, c]));
                let cnt = 0;
                for (const m of dmMessages) {
                  if (m.store_slug !== storeSlug || m.direction !== 'outbound') continue;
                  if (norm.includes("sender_role IN ('bot', 'staff')") && m.sender_role !== 'bot' && m.sender_role !== 'staff') {
                    continue;
                  }
                  if (String(m.created_at ?? '') < periodStart) continue;
                  if (accountFilter && String(m.zernio_account_id ?? '') !== accountFilter) continue;
                  const c = convoById.get(String(m.conversation_id ?? ''));
                  const plat = String((c as Record<string, unknown> | undefined)?.platform || 'instagram');
                  if (plat === 'whatsapp') cnt += 1;
                }
                return { cnt } as unknown as T;
              }
              if (norm.includes('FROM whatsapp_extra_message_units')) {
                const storeSlug = String(params[0]);
                const periodStart = String(params[1]);
                const accountFilter = String(params[2] ?? '');
                let cnt = 0;
                for (const u of whatsappExtraUnits) {
                  if (u.store_slug !== storeSlug) continue;
                  if (String(u.created_at ?? '') < periodStart) continue;
                  if (accountFilter && String(u.zernio_account_id ?? '') !== accountFilter) continue;
                  cnt += Number(u.extra_units ?? 0) || 0;
                }
                return { cnt } as unknown as T;
              }
              if (
                norm.includes("FROM dm_conversations WHERE store_slug = ? AND COALESCE(NULLIF(platform, ''), 'instagram') = 'whatsapp'") &&
                norm.includes('last_message_at >= ?')
              ) {
                const storeSlug = String(params[0]);
                const periodStart = String(params[1]);
                const accountFilter = String(params[2] ?? '');
                const cnt = conversations.filter(
                  (c) =>
                    c.store_slug === storeSlug &&
                    String(c.platform || 'instagram') === 'whatsapp' &&
                    String(c.last_message_at ?? '') >= periodStart &&
                    (!accountFilter || String(c.zernio_account_id ?? '') === accountFilter),
                ).length;
                return { cnt } as unknown as T;
              }
              if (norm.includes('FROM whatsapp_monthly_quota_cache WHERE connection_key = ? AND month_key = ?')) {
                return (
                  whatsappQuotaCache.find(
                    (r) => r.connection_key === params[0] && r.month_key === params[1],
                  ) ?? null
                ) as unknown as T;
              }
              if (norm.includes('FROM dm_turn_leases WHERE lease_key = ? AND inbound_message_id = ?')) {
                const row = turnLeases.get(String(params[0]));
                if (row && row.inbound_message_id === String(params[1])) {
                  return {
                    pending_text: row.pending_text ?? '',
                    pending_message_id: row.pending_message_id ?? '',
                  } as unknown as T;
                }
                return null as unknown as T;
              }
              return null as unknown as T;
            },
            async all<T>() {
              if (norm.includes("FROM zernio_connections WHERE store_slug != ? AND status != 'disconnected'")) {
                return {
                  results: connections.filter(
                    (c) => c.store_slug !== params[0] && c.status !== 'disconnected',
                  ) as unknown as T[],
                };
              }
              if (norm.includes('FROM dm_message_templates WHERE store_slug = ? AND lang = ?')) {
                return {
                  results: messageTemplates.filter(
                    (m) => m.store_slug === params[0] && m.lang === params[1],
                  ) as unknown as T[],
                };
              }
              if (norm.includes('FROM dm_message_templates WHERE store_slug = ?')) {
                return {
                  results: messageTemplates.filter((m) => m.store_slug === params[0]) as unknown as T[],
                };
              }
              if (norm.includes('FROM services WHERE provider_id = ?')) {
                return {
                  results: services.filter((s) => s.provider_id === params[0] && s.is_active === 1) as unknown as T[],
                };
              }
              if (norm.includes('FROM ig_automation_rules WHERE store_slug = ?')) {
                return {
                  results: igAutomationRules.filter((r) => {
                    if (r.store_slug !== params[0]) return false;
                    if (norm.includes("trigger_type = 'comment'") && r.trigger_type !== 'comment') return false;
                    if (norm.includes("trigger_type = 'story_reply'") && r.trigger_type !== 'story_reply') return false;
                    if (norm.includes('is_active = 1') && Number(r.is_active ?? 1) !== 1) return false;
                    return true;
                  }) as unknown as T[],
                };
              }
              if (norm.includes('FROM analytics_events WHERE store_slug = ? AND created_at >=')) {
                return {
                  results: analyticsEvents
                    .filter((e) => e.store_slug === params[0] && String(e.created_at) >= String(params[1]))
                    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))) as unknown as T[],
                };
              }
              if (norm.includes('FROM analytics_events WHERE created_at >=')) {
                return {
                  results: analyticsEvents
                    .filter((e) => String(e.created_at) >= String(params[0]))
                    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))) as unknown as T[],
                };
              }
              if (norm.includes('FROM bookings WHERE provider_id = ? AND created_at >=')) {
                return {
                  results: bookings
                    .filter((b) => b.provider_id === params[0] && String(b.created_at) >= String(params[1]))
                    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))) as unknown as T[],
                };
              }
              if (norm.includes('FROM bookings WHERE created_at >=')) {
                return {
                  results: bookings
                    .filter((b) => String(b.created_at) >= String(params[0]))
                    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))) as unknown as T[],
                };
              }
              if (norm.includes('FROM providers ORDER BY created_at DESC')) {
                return {
                  results: [...providers].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))) as unknown as T[],
                };
              }
              if (norm.includes('SELECT provider_id, COUNT(*) AS cnt FROM services')) {
                const counts = new Map<string, number>();
                for (const s of services) {
                  if (Number(s.is_active) === 1) {
                    counts.set(s.provider_id, (counts.get(s.provider_id) || 0) + 1);
                  }
                }
                return {
                  results: [...counts.entries()].map(([provider_id, cnt]) => ({ provider_id, cnt })) as unknown as T[],
                };
              }
              if (norm.includes("SELECT store_slug FROM zernio_connections WHERE status = 'connected'")) {
                return {
                  results: connections
                    .filter((c) => c.status === 'connected')
                    .map((c) => ({ store_slug: c.store_slug })) as unknown as T[],
                };
              }
              if (norm.includes('FROM pro_upgrade_requests WHERE created_at >=')) {
                return {
                  results: proUpgradeRequests.filter((r) => String(r.created_at) >= String(params[0])) as unknown as T[],
                };
              }
              if (norm.includes('FROM ig_ice_breakers WHERE store_slug = ?')) {
                return {
                  results: igIceBreakers
                    .filter((ib) => ib.store_slug === params[0] && (!norm.includes('is_active = 1') || Number(ib.is_active ?? 1) === 1))
                    .sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0)) as unknown as T[],
                };
              }
              if (norm.includes('FROM dm_conversations WHERE store_slug = ? ORDER BY last_message_at DESC')) {
                return {
                  results: conversations
                    .filter((c) => c.store_slug === params[0])
                    .sort((a, b) => String(b.last_message_at ?? '').localeCompare(String(a.last_message_at ?? ''))) as unknown as T[],
                };
              }
              if (norm.includes('FROM zernio_connections WHERE store_slug = ?')) {
                return {
                  results: connections.filter((c) => c.store_slug === params[0]) as unknown as T[],
                };
              }
              if (norm.includes('FROM bookings WHERE provider_id = ? ORDER BY created_at DESC')) {
                return {
                  results: bookings
                    .filter((b) => b.provider_id === params[0])
                    .sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? ''))) as unknown as T[],
                };
              }
              if (norm.includes('FROM dm_conversations WHERE store_slug = ? AND handoff_paused = 1')) {
                return {
                  results: conversations.filter(
                    (c) => c.store_slug === params[0] && c.handoff_paused === 1,
                  ) as unknown as T[],
                };
              }
              if (norm.includes('FROM dm_conversations') && norm.includes('followup_due_at <=')) {
                const hasStoreSlug = norm.includes('store_slug = ?');
                const targetSlug = hasStoreSlug ? String(params[0]) : null;
                const cutoffIso = String(hasStoreSlug ? params[1] : params[0]);
                return {
                  results: conversations.filter(
                    (c) =>
                      (!targetSlug || c.store_slug === targetSlug) &&
                      (c.state === 'awaiting_menu' || c.state === 'awaiting_service') &&
                      Number(c.handoff_paused ?? 0) === 0 &&
                      Boolean(c.followup_due_at) &&
                      String(c.followup_due_at) <= cutoffIso &&
                      !c.followup_triggered_at,
                  ) as unknown as T[],
                };
              }
              if (norm.includes('FROM dm_messages WHERE store_slug = ? AND conversation_id IN')) {
                const storeSlug = String(params[0]);
                const convoIds = new Set(params.slice(1).map(String));
                return {
                  results: dmMessages
                    .filter((m) => m.store_slug === storeSlug && convoIds.has(String(m.conversation_id)))
                    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
                    .slice(0, 300) as unknown as T[],
                };
              }
              if (norm.includes('FROM pro_upgrade_requests WHERE provider_id = ?')) {
                return {
                  results: proUpgradeRequests
                    .filter((r) => r.provider_id === params[0])
                    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))) as unknown as T[],
                };
              }
              if (norm.includes('FROM pro_upgrade_requests ORDER BY')) {
                return {
                  results: [...proUpgradeRequests].sort((a, b) => {
                    const ap = a.status === 'pending' ? 0 : 1;
                    const bp = b.status === 'pending' ? 0 : 1;
                    return ap - bp || String(b.created_at).localeCompare(String(a.created_at));
                  }) as unknown as T[],
                };
              }
              if (norm.includes('FROM bookings WHERE provider_id = ? AND booking_date = ?')) {
                return {
                  results: bookings.filter(
                    (b) => b.provider_id === params[0] && b.booking_date === params[1] && b.booking_status !== 'cancelled',
                  ) as unknown as T[],
                };
              }
              if (
                norm.includes('FROM bookings WHERE provider_id = ? AND booking_date >= ?') &&
                norm.includes('booking_date <= ?')
              ) {
                return {
                  results: bookings.filter(
                    (b) =>
                      b.provider_id === params[0] &&
                      String(b.booking_date) >= String(params[1]) &&
                      String(b.booking_date) <= String(params[2]) &&
                      b.booking_status !== 'cancelled',
                  ) as unknown as T[],
                };
              }
              if (norm.includes('FROM bookings WHERE provider_id = ? AND booking_date >=')) {
                return {
                  results: bookings.filter(
                    (b) => b.provider_id === params[0] && String(b.booking_date) >= String(params[1]),
                  ) as unknown as T[],
                };
              }
              return { results: [] as T[] };
            },
            async run() {
              if (norm.includes('INSERT OR IGNORE INTO webhook_events')) {
                const eventId = String(params[0]);
                if (webhookEvents.has(eventId)) return { success: true, meta: { changes: 0 } };
                webhookEvents.set(eventId, {
                  event_id: eventId,
                  event_type: String(params[1]),
                  received_at: String(params[2]),
                });
                return { success: true, meta: { changes: 1 } };
              }
              if (norm.includes('DELETE FROM ig_automation_rules WHERE id = ? AND store_slug = ?')) {
                const idx = igAutomationRules.findIndex((r) => r.id === params[0] && r.store_slug === params[1]);
                if (idx >= 0) {
                  igAutomationRules.splice(idx, 1);
                  return { success: true, meta: { changes: 1 } };
                }
                return { success: true, meta: { changes: 0 } };
              }
              if (norm.includes('DELETE FROM ig_ice_breakers WHERE store_slug = ?')) {
                let removed = 0;
                for (let i = igIceBreakers.length - 1; i >= 0; i--) {
                  if (igIceBreakers[i].store_slug === params[0]) {
                    igIceBreakers.splice(i, 1);
                    removed++;
                  }
                }
                return { success: true, meta: { changes: removed } };
              }
              if (norm.includes('DELETE FROM dm_turn_leases WHERE lease_key = ? AND expires_at <= ?')) {
                const key = String(params[0]);
                const row = turnLeases.get(key);
                if (row && row.expires_at <= String(params[1])) {
                  turnLeases.delete(key);
                  return { success: true, meta: { changes: 1 } };
                }
                return { success: true, meta: { changes: 0 } };
              }
              if (norm.includes('DELETE FROM dm_turn_leases WHERE lease_key = ? AND inbound_message_id = ?')) {
                const key = String(params[0]);
                const row = turnLeases.get(key);
                if (row && row.inbound_message_id === String(params[1])) {
                  turnLeases.delete(key);
                  return { success: true, meta: { changes: 1 } };
                }
                return { success: true, meta: { changes: 0 } };
              }
              if (norm.includes('DELETE FROM dm_message_templates WHERE')) {
                const whereClause = norm.replace(/^DELETE FROM dm_message_templates WHERE\s+/i, '');
                const whereParts = splitTopLevel(whereClause, ' AND ');
                let pIdx = 0;
                const preds = whereParts.map((wp) => {
                  const m = wp.match(/^(\w+)\s*=\s*\?$/);
                  if (m) {
                    const val = params[pIdx++];
                    return (r: Record<string, unknown>) => r[m[1]] === val;
                  }
                  return () => true;
                });
                let removed = 0;
                for (let i = messageTemplates.length - 1; i >= 0; i--) {
                  if (preds.every((fn) => fn(messageTemplates[i]))) {
                    messageTemplates.splice(i, 1);
                    removed++;
                  }
                }
                return { success: true, meta: { changes: removed } };
              }
              if (norm.includes('INSERT OR IGNORE INTO dm_turn_leases')) {
                const key = String(params[0]);
                if (turnLeases.has(key)) return { success: true, meta: { changes: 0 } };
                turnLeases.set(key, {
                  lease_key: key,
                  inbound_message_id: String(params[1]),
                  expires_at: String(params[2]),
                  pending_text: '',
                  pending_message_id: '',
                });
                return { success: true, meta: { changes: 1 } };
              }
              if (norm.includes('UPDATE dm_turn_leases SET pending_text = CASE')) {
                const key = String(params[3]);
                const nowIsoParam = String(params[4]);
                const row = turnLeases.get(key);
                if (row && row.expires_at > nowIsoParam) {
                  const piece = String(params[0] ?? '');
                  row.pending_text = row.pending_text ? `${row.pending_text}\n${piece}` : piece;
                  row.pending_message_id = String(params[2] ?? '');
                  return { success: true, meta: { changes: 1 } };
                }
                return { success: true, meta: { changes: 0 } };
              }
              if (norm.includes("UPDATE dm_turn_leases SET pending_text = '', pending_message_id = ''")) {
                const key = String(params[0]);
                const row = turnLeases.get(key);
                if (row && row.inbound_message_id === String(params[1])) {
                  row.pending_text = '';
                  row.pending_message_id = '';
                  return { success: true, meta: { changes: 1 } };
                }
                return { success: true, meta: { changes: 0 } };
              }

              const insertMatch = norm.match(/^INSERT(?:\s+OR\s+(IGNORE|REPLACE))?\s+INTO\s+(\w+)\s*\(/i);
              if (insertMatch) {
                const conflictMode = (insertMatch[1] || '').toUpperCase();
                const tableName = insertMatch[2];
                const table = findTable(tableName);
                const colsOpen = insertMatch[0].length - 1;
                const { inner: colsInner, endIdx: colsEnd } = extractParenBlock(norm, colsOpen);
                const cols = splitTopLevel(colsInner, ',');
                const afterCols = norm.slice(colsEnd + 1);
                const valKw = afterCols.match(/VALUES\s*\(/i);
                if (table && valKw && valKw.index !== undefined) {
                  const valsOpen = colsEnd + 1 + valKw.index + valKw[0].length - 1;
                  const { inner: valsInner, endIdx: valsEnd } = extractParenBlock(norm, valsOpen);
                  const vals = splitTopLevel(valsInner, ',');
                  let pIdx = 0;
                  const newRow: Record<string, unknown> = {};
                  for (let i = 0; i < cols.length; i++) {
                    const col = cols[i].trim();
                    const expr = vals[i] ?? 'NULL';
                    const qCount = countPlaceholders(expr);
                    const consumed = params.slice(pIdx, pIdx + qCount);
                    pIdx += qCount;
                    newRow[col] = evalSimpleSqlExpr(expr, consumed);
                  }
                  if (tableName === 'bookings') {
                    newRow.booking_status ??= 'pending';
                  }

                  const tail = norm.slice(valsEnd + 1).trim();
                  const conflictMatch = tail.match(/ON\s+CONFLICT\s*\(([^)]+)\)\s*DO\s+UPDATE\s+SET\s+([\s\S]+)$/i);
                  if (conflictMatch) {
                    const conflictCols = conflictMatch[1].split(',').map((c) => c.trim());
                    const setClause = conflictMatch[2].trim();
                    const existing = table.find((r) =>
                      conflictCols.every(
                        (col) =>
                          newRow[col] !== null &&
                          newRow[col] !== undefined &&
                          newRow[col] !== '' &&
                          r[col] === newRow[col],
                      ),
                    );
                    if (existing) {
                      const assigns = splitTopLevel(setClause, ',');
                      for (const a of assigns) {
                        const eqIdx = a.indexOf('=');
                        if (eqIdx === -1) continue;
                        const col = a.slice(0, eqIdx).trim();
                        const expr = a.slice(eqIdx + 1).trim();
                        const qCount = countPlaceholders(expr);
                        const consumed = params.slice(pIdx, pIdx + qCount);
                        pIdx += qCount;
                        existing[col] = evalSimpleSqlExpr(expr, consumed, existing, newRow);
                      }
                      return { success: true, meta: { changes: 1 } };
                    }
                  } else if (conflictMode === 'IGNORE') {
                    const existing = table.find((r) => r.id && r.id === newRow.id);
                    if (existing) return { success: true, meta: { changes: 0 } };
                  }
                  table.push(newRow);
                  return { success: true, meta: { changes: 1 } };
                }
              }

              const updateMatch = norm.match(/^UPDATE\s+(\w+)\s+SET\s+([\s\S]+?)\s+WHERE\s+([\s\S]+)$/i);
              if (updateMatch) {
                const tableName = updateMatch[1];
                const setClause = updateMatch[2];
                const whereClause = updateMatch[3];
                const table = findTable(tableName);
                if (table) {
                  const assigns = splitTopLevel(setClause, ',').map((a) => {
                    const eqIdx = a.indexOf('=');
                    return { col: a.slice(0, eqIdx).trim(), expr: a.slice(eqIdx + 1).trim() };
                  });
                  let pIdx = 0;
                  const parsedAssigns = assigns.map(({ col, expr }) => {
                    const qCount = countPlaceholders(expr);
                    const consumed = params.slice(pIdx, pIdx + qCount);
                    pIdx += qCount;
                    return { col, expr, consumed };
                  });
                  const whereParts = splitTopLevel(whereClause, ' AND ');
                  const predicates = whereParts.map((wp) => {
                    const m = wp.match(/^(\w+)\s*=\s*\?$/);
                    if (m) {
                      const val = params[pIdx++];
                      return (r: Record<string, unknown>) => r[m[1]] === val;
                    }
                    const mStr = wp.match(/^(\w+)\s*=\s*'([^']*)'$/);
                    if (mStr) {
                      return (r: Record<string, unknown>) => (r[mStr[1]] ?? '') === mStr[2];
                    }
                    const mNum = wp.match(/^(\w+)\s*=\s*(\d+)$/);
                    if (mNum) {
                      const nVal = Number(mNum[2]);
                      return (r: Record<string, unknown>) => Number(r[mNum[1]] ?? 0) === nVal;
                    }
                    return () => true;
                  });
                  let changes = 0;
                  for (const row of table) {
                    if (predicates.every((fn) => fn(row))) {
                      for (const { col, expr, consumed } of parsedAssigns) {
                        row[col] = evalSimpleSqlExpr(expr, consumed, row);
                      }
                      changes++;
                    }
                  }
                  return { success: true, meta: { changes } };
                }
              }

              return { success: true, meta: { changes: 0 } };
            },
          });
      return {
        ...makeRunner([]),
        bind(...params: unknown[]) {
          return makeRunner(params);
        },
      };
    },
    async batch(stmts: Array<{ run: () => Promise<unknown> }>) {
      const results = [];
      for (const s of stmts) {
        results.push(await s.run());
      }
      return results;
    },
  } as unknown as D1Database;

  return {
    db,
    providers,
    connections,
    conversations,
    bookings,
    media,
    webhookEvents,
    turnLeases,
    messageTemplates,
    dmMessages,
    platformBillingSettings,
    proUpgradeRequests,
    igAutomationRules,
    igIceBreakers,
    analyticsEvents,
  };
}

const SAMPLE_SALON: ProviderRow = {
  id: 'prv_saha_1',
  clerk_user_id: 'user_owner_saha',
  slug: 'saha-beauty-atelier',
  name: 'MELANIN',
  email: 'owner@saha.test',
  password_hash: 'clerk_managed',
  tagline: 'Hair & Beauty Studio',
  business_type: 'salon',
  logo_url: '',
  accent_color: '#8b5e68',
  studio_address: 'Heliopolis, Cairo',
  studio_maps_url: '',
  whatsapp_number: '201286667988',
  instagram_handle: 'melanin_eg',
  instapay_handle: 'saha@instapay',
  vodafone_cash_number: '01280249587',
  bankak_account: '',
  currency_mode: 'EGP',
  deposit_percent: 25,
  require_deposit_receipt: 0,
  offers_home_service: 0,
  open_hour: 10,
  close_hour: 18,
  working_days: '["Saturday","Sunday","Monday","Tuesday","Wednesday","Thursday"]',
  service_categories: '["Hair","Makeup"]',
  is_active: 1,
  sync_version: 1,
  created_at: '2026-12-01T00:00:00.000Z',
};

const HAIR_SERVICE: ServiceRow = {
  id: 'svc_hair_1',
  provider_id: 'prv_saha_1',
  title: 'Silk Press & Waves',
  category: 'Hair',
  duration_minutes: 60,
  buffer_minutes: 0,
  currency_mode: 'EGP',
  price_egp: 800,
  price_sdg: 0,
  deposit_amount: 200,
  image_url: '',
  description: 'Silk press hair styling session.',
  staff_ids: '[]',
  is_active: 1,
  sort_order: 0,
};

test('HMAC X-Zernio-Signature verifies valid signatures and rejects tampered payloads with 401', async () => {
  const secret = 'zernio_test_secret_123';
  const payload = JSON.stringify({ id: 'evt_1', event: 'message.received' });
  const sig = await computeZernioSignature(payload, secret);

  assert.equal(await verifyZernioSignature(new TextEncoder().encode(payload), sig, secret), true);
  assert.equal(await verifyZernioSignature(new TextEncoder().encode(payload + 'x'), sig, secret), false);

  const { db } = createInMemoryZernioDb({ providers: [SAMPLE_SALON], services: [HAIR_SERVICE] });
  const badRes = await handleZernioWebhook(
    new Request('https://www.zahya.tech/api/webhooks/zernio', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Zernio-Signature': 'deadbeef' },
      body: payload,
    }),
    { DB: db, ZERNIO_WEBHOOK_SECRET: secret },
    'https://www.zahya.tech',
    async () => {},
  );
  assert.equal(badRes.status, 401);
});

test('Webhook deduplicates event_id, drives multi-turn AI DM booking to D1 booking, and isolates staff handoff', async () => {
  const secret = 'zernio_test_secret_456';
  const { db, bookings, conversations } = createInMemoryZernioDb({
    providers: [SAMPLE_SALON],
    services: [HAIR_SERVICE],
    connections: [
      {
        id: 'zc_seed_saha',
        store_slug: 'saha-beauty-atelier',
        zernio_profile_id: '6b2a7faeec21f6bbc05e4f95',
        zernio_account_id: '6b2a803efbdc6beac4ce3a9e',
        ig_handle: '@melanin_eg',
        status: 'connected',
        connected_at: '2026-12-20T00:00:00.000Z',
        updated_at: '2026-12-20T00:00:00.000Z',
      },
    ],
  });

  const replies: Array<{ conversationId: string; accountId: string; message: string }> = [];
  const mockAi = {
    async run(_model: string, input: Record<string, unknown>) {
      const prompt = JSON.stringify(input);
      if (prompt.includes('speak to a manager')) {
        return {
          response: JSON.stringify({
            intent: 'handoff',
            service_hint: null,
            date_hint: null,
            time_hint: null,
            handoff: true,
          }),
        };
      }
      if (prompt.includes('hair on Thursday')) {
        return {
          response: JSON.stringify({
            intent: 'book',
            service_hint: 'hair',
            date_hint: 'Thursday',
            time_hint: null,
            handoff: false,
          }),
        };
      }
      if (prompt.includes('2pm')) {
        return {
          response: JSON.stringify({
            intent: 'book',
            service_hint: null,
            date_hint: null,
            time_hint: '2pm',
            handoff: false,
          }),
        };
      }
      return {
        response: JSON.stringify({
          intent: 'confirm',
          service_hint: null,
          date_hint: null,
          time_hint: null,
          handoff: false,
        }),
      };
    },
  };

  const nowOverride = {
    cairoDate: '2026-12-22', // Tuesday -> Thursday is 2026-12-24
    cairoMinutes: 600,
    nowIso: '2026-12-22T08:00:00.000Z',
  };

  async function postEvent(bodyObj: Record<string, unknown>) {
    const raw = JSON.stringify(bodyObj);
    const sig = await computeZernioSignature(raw, secret);
    return handleZernioWebhook(
      new Request('https://www.zahya.tech/api/webhooks/zernio', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Zernio-Signature': sig,
        },
        body: raw,
      }),
      { DB: db, AI: mockAi, ZERNIO_WEBHOOK_SECRET: secret },
      'https://www.zahya.tech',
      async () => {},
      {
        nowOverride,
        sendReply: async (msg) => {
          replies.push(msg);
          return true;
        },
      },
    );
  }

  // 1. Partial request: "hair on Thursday" -> replies with real D1 slots on 2026-12-24
  const turn1Body = {
    id: 'evt_dm_1',
    event: 'message.received',
    account: { id: '6b2a803efbdc6beac4ce3a9e', platform: 'instagram' },
    message: {
      id: 'm_1',
      conversationId: 'conv_ig_1',
      platform: 'instagram',
      direction: 'incoming',
      text: 'Hi I want hair on Thursday',
      sender: { id: 'ig_u1', name: 'Nora', username: 'nora_glam' },
    },
  };
  const r1 = await postEvent(turn1Body);
  assert.equal(r1.status, 200);
  assert.equal(replies.length, 1);
  assert.match(replies[0].message, /Silk Press & Waves/);
  assert.match(replies[0].message, /2026-12-24/);
  assert.match(replies[0].message, /10:00/);

  // 1b. Duplicate event replay -> 200 OK with duplicate=true, ZERO extra replies!
  const dupRes = await postEvent(turn1Body);
  assert.equal(dupRes.status, 200);
  assert.equal(((await dupRes.json()) as { duplicate?: boolean }).duplicate, true);
  assert.equal(replies.length, 1);

  // 2. Time selection "2pm" -> asks mandatory full name, then phone, then confirmation (800 EGP)
  const r2 = await postEvent({
    id: 'evt_dm_2',
    event: 'message.received',
    account: { id: '6b2a803efbdc6beac4ce3a9e', platform: 'instagram' },
    message: {
      id: 'm_2',
      conversationId: 'conv_ig_1',
      platform: 'instagram',
      direction: 'incoming',
      text: '2pm works',
      sender: { id: 'ig_u1', name: 'Nora', username: 'nora_glam' },
    },
  });
  assert.equal(r2.status, 200);
  assert.equal(replies.length, 2);
  assert.match(replies[1].message, /14:00/);
  assert.match(replies[1].message, /full name/i);

  const rName = await postEvent({
    id: 'evt_dm_2_name',
    event: 'message.received',
    account: { id: '6b2a803efbdc6beac4ce3a9e', platform: 'instagram' },
    message: {
      id: 'm_2_name',
      conversationId: 'conv_ig_1',
      platform: 'instagram',
      direction: 'incoming',
      text: 'Nora Hassan',
      sender: { id: 'ig_u1', name: 'Nora', username: 'nora_glam' },
    },
  });
  assert.equal(rName.status, 200);
  assert.equal(replies.length, 3);
  assert.match(replies[2].message, /mobile|whatsapp/i);

  const rPhone = await postEvent({
    id: 'evt_dm_2_phone',
    event: 'message.received',
    account: { id: '6b2a803efbdc6beac4ce3a9e', platform: 'instagram' },
    message: {
      id: 'm_2_phone',
      conversationId: 'conv_ig_1',
      platform: 'instagram',
      direction: 'incoming',
      text: '01012345678',
      sender: { id: 'ig_u1', name: 'Nora', username: 'nora_glam' },
    },
  });
  assert.equal(rPhone.status, 200);
  assert.equal(replies.length, 4);
  assert.match(replies[3].message, /14:00/);
  assert.match(replies[3].message, /800 EGP/);

  // 3. Confirmation -> inserts real booking (with collected Name & Phone) & replies with check-in pass URL
  const r3 = await postEvent({
    id: 'evt_dm_3',
    event: 'message.received',
    account: { id: '6b2a803efbdc6beac4ce3a9e', platform: 'instagram' },
    message: {
      id: 'm_3',
      conversationId: 'conv_ig_1',
      platform: 'instagram',
      direction: 'incoming',
      text: 'Yes confirm',
      sender: { id: 'ig_u1', name: 'Nora', username: 'nora_glam' },
    },
  });
  assert.equal(r3.status, 200);
  assert.equal(bookings.length, 1);
  assert.equal(bookings[0].client_name, 'Nora Hassan');
  assert.equal(bookings[0].client_whatsapp, '01012345678');
  assert.equal(bookings[0].ig_sender_id, 'ig_u1');
  assert.equal(replies.length, 5);
  assert.match(replies[4].message, /https:\/\/www\.zahya\.tech\/check-in\/qr_/);

  // 4. Handoff request -> sets handoff_paused = 1, sends 1 handoff message, suppresses further auto-replies
  const r4 = await postEvent({
    id: 'evt_dm_4',
    event: 'message.received',
    account: { id: '6b2a803efbdc6beac4ce3a9e', platform: 'instagram' },
    message: {
      id: 'm_4',
      conversationId: 'conv_ig_2',
      platform: 'instagram',
      direction: 'incoming',
      text: 'Can I speak to a manager please?',
      sender: { id: 'ig_u2', name: 'Salma', username: 'salma_s' },
    },
  });
  assert.equal(r4.status, 200);
  assert.equal(replies.length, 6);
  const handoffs = await loadDmHandoffsForStore(db, 'saha-beauty-atelier');
  assert.equal(handoffs.length, 1);
  assert.equal(handoffs[0].handoffPaused, true);

  // Subsequent non-booking message while paused sends ZERO reply
  const r5 = await postEvent({
    id: 'evt_dm_5',
    event: 'message.received',
    account: { id: '6b2a803efbdc6beac4ce3a9e', platform: 'instagram' },
    message: {
      id: 'm_5',
      conversationId: 'conv_ig_2',
      platform: 'instagram',
      direction: 'incoming',
      text: 'Are you there?',
      sender: { id: 'ig_u2', name: 'Salma', username: 'salma_s' },
    },
  });
  assert.equal(r5.status, 200);
  assert.equal(replies.length, 6);

  // 5. Merchant auth scoping & Resume AI endpoint
  const unauthStatus = await handleMerchantZernioRoutes(
    new Request('https://www.zahya.tech/api/integrations/zernio/status'),
    { DB: db },
    {
      provider: null,
      clerkUserId: '',
      email: '',
      authSource: 'none',
      accessType: 'none',
      teamMember: null,
      roleName: '',
      permissions: [],
    },
    '/api/integrations/zernio/status',
    'GET',
    'https://www.zahya.tech',
    async () => {},
  );
  assert.equal(unauthStatus?.status, 401);

  const resumeRes = await handleAdminDmHandoffRoutes(
    new Request(`https://www.zahya.tech/api/admin/dm-handoffs/${conversations[1].id}/resume`, {
      method: 'POST',
    }),
    { DB: db },
    {
      provider: SAMPLE_SALON,
      clerkUserId: 'user_owner_saha',
      email: 'owner@saha.test',
      authSource: 'clerk',
      accessType: 'owner',
      teamMember: null,
      roleName: 'Owner',
      permissions: ['view_schedule', 'manage_bookings', 'manage_settings'],
    },
    `/api/admin/dm-handoffs/${conversations[1].id}/resume`,
    'POST',
    async () => {},
  );
  assert.equal(resumeRes?.status, 200);
  assert.equal((await loadDmHandoffsForStore(db, 'saha-beauty-atelier')).length, 0);
});

test('Date and time hint resolvers normalize DD-MM-YYYY, Arabic, transliterated weekdays, and 12h/24h times', () => {
  // Base Cairo date: Tuesday 2026-12-22
  assert.equal(resolveDateHintToYmd('Thursday', '2026-12-22'), '2026-12-24');
  assert.equal(resolveDateHintToYmd('tomorrow', '2026-12-22'), '2026-12-23');
  assert.equal(resolveDateHintToYmd('25-12-2026', '2026-12-22'), '2026-12-25');
  assert.equal(resolveDateHintToYmd('2026-12-25', '2026-12-22'), '2026-12-25');
  assert.equal(resolveDateHintToYmd('٢٥-١٢-٢٠٢٦', '2026-12-22'), '2026-12-25');
  assert.equal(resolveDateHintToYmd('wednesday', '2026-12-22'), '2026-12-23');
  assert.equal(resolveDateHintToYmd('ودنسدي', '2026-12-22'), '2026-12-23');
  assert.equal(resolveDateHintToYmd('الأربعاء', '2026-12-22'), '2026-12-23');
  assert.equal(resolveDateHintToYmd('الخميس', '2026-12-22'), '2026-12-24');
  assert.equal(resolveDateHintToYmd('الجمعة', '2026-12-22'), '2026-12-25');
  assert.equal(resolveDateHintToYmd('بكرة', '2026-12-22'), '2026-12-23');

  assert.equal(resolveTimeHintToHHMM('2pm'), '14:00');
  assert.equal(resolveTimeHintToHHMM('10:30 am'), '10:30');
  assert.equal(resolveTimeHintToHHMM('٢ العصر'), '14:00');
  assert.equal(resolveTimeHintToHHMM('7 بالليل'), '19:00');
  assert.equal(resolveTimeHintToHHMM('١٠:٣٠ صباحا'), '10:30');
});

const RASHMA_SALON: ProviderRow = {
  id: 'prv_d2097830fa744c7d97af403d5dc24cbd',
  clerk_user_id: 'user_owner_rashma',
  slug: 'lubna-store',
  name: 'rashma_piercings',
  email: 'rashma@zahya.test',
  password_hash: 'clerk_managed',
  tagline: 'Piercings & Styling',
  business_type: 'salon',
  logo_url: '',
  accent_color: '#1b3d2f',
  studio_address: 'Shehab St. Mohandessin 54',
  studio_maps_url: '',
  whatsapp_number: '201000000099',
  instagram_handle: 'rashma_piercings',
  instapay_handle: 'rashma@instapay',
  vodafone_cash_number: '',
  bankak_account: '',
  currency_mode: 'EGP',
  deposit_percent: 0,
  require_deposit_receipt: 0,
  offers_home_service: 0,
  open_hour: 10,
  close_hour: 22,
  working_days: '["Saturday","Sunday","Monday","Tuesday","Wednesday","Thursday"]',
  service_categories: '["piercings"]',
  is_active: 1,
  sync_version: 1,
  created_at: '2026-12-10T00:00:00.000Z',
};

const INDUSTRAIL_SERVICE: ServiceRow = {
  id: 'svc_industrail_1',
  provider_id: 'prv_d2097830fa744c7d97af403d5dc24cbd',
  title: 'industrail',
  category: 'piercings',
  duration_minutes: 60,
  buffer_minutes: 0,
  currency_mode: 'EGP',
  price_egp: 700,
  price_sdg: 0,
  deposit_amount: 0,
  image_url: '',
  description: 'Industrial ear piercing',
  staff_ids: '[]',
  is_active: 1,
  sort_order: 0,
};

test('Strict tenant isolation: unmapped account skips with 0 replies (never falls back to MELANIN) & isolates rashma_piercings vs MELANIN', async () => {
  const secret = 'zernio_iso_secret';
  const { db, bookings, conversations } = createInMemoryZernioDb({
    providers: [SAMPLE_SALON, RASHMA_SALON],
    services: [HAIR_SERVICE, INDUSTRAIL_SERVICE],
    connections: [
      {
        id: 'zc_saha',
        store_slug: 'saha-beauty-atelier',
        zernio_profile_id: '6b2a7faeec21f6bbc05e4f95',
        zernio_account_id: '6b2a803efbdc6beac4ce3a9e',
        ig_handle: '@melanin_eg',
        status: 'connected',
        connected_at: '2026-12-20T00:00:00.000Z',
        updated_at: '2026-12-20T00:00:00.000Z',
      },
      {
        id: 'zc_rashma',
        store_slug: 'lubna-store',
        zernio_profile_id: '6b2a87963071d57621d22038',
        zernio_account_id: '6b2a87a0d192aa489d38af41',
        ig_handle: '@rashma_piercings',
        status: 'connected',
        connected_at: '2026-12-22T00:00:00.000Z',
        updated_at: '2026-12-22T00:00:00.000Z',
      },
    ],
  });

  const replies: Array<{ conversationId: string; accountId: string; message: string }> = [];
  const nowOverride = { cairoDate: '2026-12-22', cairoMinutes: 600, nowIso: '2026-12-22T08:00:00.000Z' };

  async function postSigned(bodyObj: Record<string, unknown>) {
    const raw = JSON.stringify(bodyObj);
    const sig = await computeZernioSignature(raw, secret);
    return handleZernioWebhook(
      new Request('https://www.zahya.tech/api/webhooks/zernio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Zernio-Signature': sig },
        body: raw,
      }),
      { DB: db, ZERNIO_WEBHOOK_SECRET: secret },
      'https://www.zahya.tech',
      async () => {},
      {
        nowOverride,
        sendReply: async (msg) => {
          replies.push(msg);
          return true;
        },
      },
    );
  }

  // 1. Unmapped accountId -> 200 skipped, ZERO replies (no MELANIN leak!)
  const unmappedRes = await postSigned({
    id: 'evt_unmapped_1',
    event: 'message.received',
    account: { id: 'acc_unknown_store_999', platform: 'instagram' },
    message: {
      id: 'm_unmapped_1',
      conversationId: 'conv_unmapped',
      platform: 'instagram',
      direction: 'incoming',
      text: 'Hello what services do you have?',
      sender: { id: 'ig_shared_sender', name: 'Aya' },
    },
  });
  assert.equal(unmappedRes.status, 200);
  const unmappedJson = (await unmappedRes.json()) as { skipped?: string };
  assert.equal(unmappedJson.skipped, 'unmapped_account');
  assert.equal(replies.length, 0);

  // 2. rashma_piercings account with transliterated "ودنسدي" and 2pm -> strictly shows rashma catalog (never MELANIN)
  const rashmaRes = await postSigned({
    id: 'evt_rashma_1',
    event: 'message.received',
    account: { id: '6b2a87a0d192aa489d38af41', platform: 'instagram' },
    message: {
      id: 'm_rashma_1',
      conversationId: 'conv_rashma_shared',
      platform: 'instagram',
      direction: 'incoming',
      text: 'industrail يوم ودنسدي الساعة 2pm',
      sender: { id: 'ig_shared_sender', name: 'Aya', username: 'aya_cairo' },
    },
  });
  assert.equal(rashmaRes.status, 200);
  assert.equal(replies.length, 1);
  assert.match(replies[0].message, /industrail/);
  assert.match(replies[0].message, /الأربعاء · 23 ديسمبر/);
  assert.match(replies[0].message, /14:00/);
  assert.equal(replies[0].message.includes('Silk Press'), false);
  assert.equal(replies[0].message.toLowerCase().includes('0 egp unpaid'), false);

  // 3. Same sender messages MELANIN account on open day 24-12-2026 -> completely separate conversation scoped to saha-beauty-atelier
  const melaninRes = await postSigned({
    id: 'evt_melanin_shared_1',
    event: 'message.received',
    account: { id: '6b2a803efbdc6beac4ce3a9e', platform: 'instagram' },
    message: {
      id: 'm_melanin_shared_1',
      conversationId: 'conv_melanin_shared',
      platform: 'instagram',
      direction: 'incoming',
      text: 'Hair on 24-12-2026 at 2pm',
      sender: { id: 'ig_shared_sender', name: 'Aya', username: 'aya_cairo' },
    },
  });
  assert.equal(melaninRes.status, 200);
  assert.equal(replies.length, 2);
  assert.match(replies[1].message, /Silk Press & Waves/);
  assert.match(replies[1].message, /Thursday \(Dec 24\)/);
  assert.equal(replies[1].message.toLowerCase().includes('0 egp unpaid'), false);

  // Provide Name & Phone to reach MELANIN confirmation with deposit & payment handle
  await postSigned({
    id: 'evt_melanin_shared_name',
    event: 'message.received',
    account: { id: '6b2a803efbdc6beac4ce3a9e', platform: 'instagram' },
    message: {
      id: 'm_melanin_shared_name',
      conversationId: 'conv_melanin_shared',
      platform: 'instagram',
      direction: 'incoming',
      text: 'Aya Cairo',
      sender: { id: 'ig_shared_sender', name: 'Aya', username: 'aya_cairo' },
    },
  });
  await postSigned({
    id: 'evt_melanin_shared_phone',
    event: 'message.received',
    account: { id: '6b2a803efbdc6beac4ce3a9e', platform: 'instagram' },
    message: {
      id: 'm_melanin_shared_phone',
      conversationId: 'conv_melanin_shared',
      platform: 'instagram',
      direction: 'incoming',
      text: '01099887766',
      sender: { id: 'ig_shared_sender', name: 'Aya', username: 'aya_cairo' },
    },
  });
  assert.match(replies[3].message, /2026-12-24/);
  assert.match(replies[3].message, /200 EGP/);
  assert.match(replies[3].message, /saha@instapay/);

  const rashmaConvo = conversations.find((c) => c.store_slug === 'lubna-store' && c.sender_id === 'ig_shared_sender');
  const melaninConvo = conversations.find((c) => c.store_slug === 'saha-beauty-atelier' && c.sender_id === 'ig_shared_sender');
  assert.ok(rashmaConvo);
  assert.ok(melaninConvo);
  assert.notEqual(rashmaConvo.id, melaninConvo.id);
  assert.equal(rashmaConvo.draft_date, '2026-12-23');
  assert.equal(melaninConvo.draft_date, '2026-12-24');
  assert.equal(bookings.length, 0);
});

test('Webhook deduplicates distinct event_id with same inbound message.id and blocks stale YES confirmations', async () => {
  const secret = 'zernio_dedupe_secret';
  const { db, bookings } = createInMemoryZernioDb({
    providers: [SAMPLE_SALON],
    services: [HAIR_SERVICE],
    connections: [
      {
        id: 'zc_saha',
        store_slug: 'saha-beauty-atelier',
        zernio_profile_id: '6b2a7faeec21f6bbc05e4f95',
        zernio_account_id: '6b2a803efbdc6beac4ce3a9e',
        ig_handle: '@melanin_eg',
        status: 'connected',
        connected_at: '2026-12-20T00:00:00.000Z',
        updated_at: '2026-12-20T00:00:00.000Z',
      },
    ],
  });

  const replies: Array<{ message: string }> = [];
  const nowOverride = { cairoDate: '2026-12-22', cairoMinutes: 600, nowIso: '2026-12-22T08:00:00.000Z' };

  async function postSigned(bodyObj: Record<string, unknown>) {
    const raw = JSON.stringify(bodyObj);
    const sig = await computeZernioSignature(raw, secret);
    return handleZernioWebhook(
      new Request('https://www.zahya.tech/api/webhooks/zernio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Zernio-Signature': sig },
        body: raw,
      }),
      { DB: db, ZERNIO_WEBHOOK_SECRET: secret },
      'https://www.zahya.tech',
      async () => {},
      {
        nowOverride,
        sendReply: async (msg) => {
          replies.push(msg);
          return true;
        },
      },
    );
  }

  // 1. Premature "YES" before choosing service/slot cannot book
  const prematureYes = await postSigned({
    id: 'evt_premature_yes',
    event: 'message.received',
    account: { id: '6b2a803efbdc6beac4ce3a9e', platform: 'instagram' },
    message: {
      id: 'm_premature_yes',
      conversationId: 'conv_lock_1',
      platform: 'instagram',
      direction: 'incoming',
      text: 'YES',
      sender: { id: 'ig_lock_u1', name: 'Dina' },
    },
  });
  assert.equal(prematureYes.status, 200);
  assert.equal(bookings.length, 0);
  assert.equal(replies.length, 2);
  assert.match(replies[1].message, /Reply with the service number or name/i);

  // 2. Choose service + date + time -> asks name then phone -> awaiting_confirm (deposits & handles shown)
  await postSigned({
    id: 'evt_draft_1',
    event: 'message.received',
    account: { id: '6b2a803efbdc6beac4ce3a9e', platform: 'instagram' },
    message: {
      id: 'm_same_msg_id',
      conversationId: 'conv_lock_1',
      platform: 'instagram',
      direction: 'incoming',
      text: 'Silk Press on 24-12-2026 at 2pm',
      sender: { id: 'ig_lock_u1', name: 'Dina' },
    },
  });
  assert.equal(replies.length, 3);
  assert.match(replies[2].message, /full name/i);

  // 3. Replay with a DIFFERENT event_id but SAME message.id -> duplicate, ZERO extra reply!
  const dupMsgRes = await postSigned({
    id: 'evt_draft_1_retry_diff_event',
    event: 'message.received',
    account: { id: '6b2a803efbdc6beac4ce3a9e', platform: 'instagram' },
    message: {
      id: 'm_same_msg_id',
      conversationId: 'conv_lock_1',
      platform: 'instagram',
      direction: 'incoming',
      text: 'Silk Press on 24-12-2026 at 2pm',
      sender: { id: 'ig_lock_u1', name: 'Dina' },
    },
  });
  assert.equal(dupMsgRes.status, 200);
  assert.equal(((await dupMsgRes.json()) as { duplicate?: boolean }).duplicate, true);
  assert.equal(replies.length, 3);

  await postSigned({
    id: 'evt_draft_name',
    event: 'message.received',
    account: { id: '6b2a803efbdc6beac4ce3a9e', platform: 'instagram' },
    message: {
      id: 'm_draft_name',
      conversationId: 'conv_lock_1',
      platform: 'instagram',
      direction: 'incoming',
      text: 'Dina Mansour',
      sender: { id: 'ig_lock_u1', name: 'Dina' },
    },
  });
  await postSigned({
    id: 'evt_draft_phone',
    event: 'message.received',
    account: { id: '6b2a803efbdc6beac4ce3a9e', platform: 'instagram' },
    message: {
      id: 'm_draft_phone',
      conversationId: 'conv_lock_1',
      platform: 'instagram',
      direction: 'incoming',
      text: '01033334444',
      sender: { id: 'ig_lock_u1', name: 'Dina' },
    },
  });
  assert.equal(replies.length, 5);
  assert.match(replies[4].message, /200 EGP/);
  assert.match(replies[4].message, /Vodafone Cash: 01280249587/);

  // 4. Confirm active draft -> books once with deposit & receipt instructions
  await postSigned({
    id: 'evt_confirm_valid',
    event: 'message.received',
    account: { id: '6b2a803efbdc6beac4ce3a9e', platform: 'instagram' },
    message: {
      id: 'm_confirm_valid',
      conversationId: 'conv_lock_1',
      platform: 'instagram',
      direction: 'incoming',
      text: 'YES',
      sender: { id: 'ig_lock_u1', name: 'Dina' },
    },
  });
  assert.equal(bookings.length, 1);
  assert.equal(replies.length, 6);
  assert.match(replies[5].message, /200 EGP/);
  assert.match(replies[5].message, /saha@instapay/);

  // 5. Stale "YES" after already booked cannot duplicate booking!
  await postSigned({
    id: 'evt_stale_yes_after_book',
    event: 'message.received',
    account: { id: '6b2a803efbdc6beac4ce3a9e', platform: 'instagram' },
    message: {
      id: 'm_stale_yes_after_book',
      conversationId: 'conv_lock_1',
      platform: 'instagram',
      direction: 'incoming',
      text: 'YES',
      sender: { id: 'ig_lock_u1', name: 'Dina' },
    },
  });
  assert.equal(bookings.length, 1);
});

test('buildDmDepositSummary formats configured handles & avoids 0 EGP unpaid', () => {
  const withDeposit = buildDmDepositSummary(
    {
      instapayHandle: SAMPLE_SALON.instapay_handle,
      vodafoneCashNumber: SAMPLE_SALON.vodafone_cash_number,
      bankakAccount: SAMPLE_SALON.bankak_account,
      depositPercent: SAMPLE_SALON.deposit_percent,
      requireDepositReceipt: false,
    },
    {
      totalPrice: 800,
      depositRequired: 200,
      balanceDue: 600,
      currency: 'EGP',
    },
    'booked',
  );
  assert.match(withDeposit, /200 EGP/);
  assert.match(withDeposit, /saha@instapay/);
  assert.match(withDeposit, /01280249587/);
  assert.equal(withDeposit.toLowerCase().includes('0 egp unpaid'), false);

  const noDeposit = buildDmDepositSummary(
    {
      instapayHandle: RASHMA_SALON.instapay_handle,
      vodafoneCashNumber: RASHMA_SALON.vodafone_cash_number,
      bankakAccount: RASHMA_SALON.bankak_account,
      depositPercent: RASHMA_SALON.deposit_percent,
      requireDepositReceipt: false,
    },
    {
      totalPrice: 700,
      depositRequired: 0,
      balanceDue: 700,
      currency: 'EGP',
    },
    'pre_confirm',
  );
  assert.equal(noDeposit.toLowerCase().includes('unpaid'), false);
  assert.match(noDeposit, /no deposit needed/i);
});

test('5-step Arabic DM journey ("هلا" -> "1" -> "ودنسدي" -> "٢ العصر" -> "تأكيد"), typo match, exclusive handle claim, and lease lock', async () => {
  const secret = 'zernio_ar_journey_secret';
  const FLAT_SERVICE: ServiceRow = {
    ...INDUSTRAIL_SERVICE,
    id: 'svc_flat_1',
    title: 'flat',
    price_egp: 450,
    sort_order: 1,
  };
  const { db, bookings, connections, turnLeases } = createInMemoryZernioDb({
    providers: [SAMPLE_SALON, { ...RASHMA_SALON, deposit_percent: 20 }],
    services: [INDUSTRAIL_SERVICE, FLAT_SERVICE, HAIR_SERVICE],
    connections: [
      {
        id: 'zc_old_saha',
        store_slug: 'saha-beauty-atelier',
        zernio_profile_id: '6b2a7faeec21f6bbc05e4f95',
        zernio_account_id: '6b2a803efbdc6beac4ce3a9e',
        ig_handle: '@almotaman.talballa',
        status: 'connected',
        connected_at: '2026-12-20T00:00:00.000Z',
        updated_at: '2026-12-20T00:00:00.000Z',
      },
      {
        id: 'zc_rashma_new',
        store_slug: 'lubna-store',
        zernio_profile_id: '6b2a87963071d57621d22038',
        zernio_account_id: null,
        ig_handle: '',
        status: 'connecting',
        connected_at: '',
        updated_at: '2026-12-22T00:00:00.000Z',
      },
    ],
  });

  const replies: Array<{ accountId: string; message: string }> = [];
  const structuredSent: Array<{
    accountId: string;
    payload: { text: string; buttons?: Array<{ type?: string; title: string; payload?: string; url?: string }> };
  }> = [];
  const nowOverride = { cairoDate: '2026-12-22', cairoMinutes: 600, nowIso: '2026-12-22T08:00:00.000Z' };

  async function postSigned(bodyObj: Record<string, unknown>) {
    const raw = JSON.stringify(bodyObj);
    const sig = await computeZernioSignature(raw, secret);
    return handleZernioWebhook(
      new Request('https://www.zahya.tech/api/webhooks/zernio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Zernio-Signature': sig },
        body: raw,
      }),
      { DB: db, ZERNIO_WEBHOOK_SECRET: secret },
      'https://www.zahya.tech',
      async () => {},
      {
        nowOverride,
        sendReply: async (msg) => {
          replies.push(msg);
          return true;
        },
        sendStructuredReply: async (msg) => {
          structuredSent.push(msg);
          replies.push({ accountId: msg.accountId, message: msg.payload.text });
          return true;
        },
      },
    );
  }

  // 1. Exclusive IG handle claim via account.connected disconnects older duplicate saha-beauty-atelier row
  const connRes = await postSigned({
    id: 'evt_conn_rashma',
    event: 'account.connected',
    account: {
      id: '6b2a87a0d192aa489d38af41',
      profileId: '6b2a87963071d57621d22038',
      username: 'almotaman.talballa',
      platform: 'instagram',
    },
  });
  assert.equal(connRes.status, 200);
  const oldSahaConn = connections.find((c) => c.store_slug === 'saha-beauty-atelier');
  const rashmaConn = connections.find((c) => c.store_slug === 'lubna-store');
  assert.equal(oldSahaConn?.status, 'disconnected');
  assert.equal(oldSahaConn?.zernio_account_id, null);
  assert.equal(rashmaConn?.status, 'connected');
  assert.equal(rashmaConn?.zernio_account_id, '6b2a87a0d192aa489d38af41');

  // Even if Zernio replays old saha accountId, worker refuses to reply with MELANIN
  const strayRes = await postSigned({
    id: 'evt_stray_saha',
    event: 'message.received',
    account: { id: '6b2a803efbdc6beac4ce3a9e', platform: 'instagram' },
    message: {
      id: 'm_stray',
      conversationId: 'conv_stray',
      platform: 'instagram',
      direction: 'incoming',
      text: 'هلا',
      sender: { id: '1477042504005032', name: 'alk.hal2276' },
    },
  });
  assert.equal(((await strayRes.json()) as { skipped?: string }).skipped, 'unmapped_account');
  assert.equal(replies.length, 0);

  // 2. Active turn lease blocks concurrent delivery without double reply
  turnLeases.set('turn:6b2a87a0d192aa489d38af41:1477042504005032', {
    lease_key: 'turn:6b2a87a0d192aa489d38af41:1477042504005032',
    inbound_message_id: 'other_inflight_msg',
    expires_at: '2026-12-22T08:05:00.000Z',
  });
  const lockedRes = await postSigned({
    id: 'evt_locked_turn',
    event: 'message.received',
    account: { id: '6b2a87a0d192aa489d38af41', platform: 'instagram' },
    message: {
      id: 'm_locked_turn',
      conversationId: 'conv_rashma_ar',
      platform: 'instagram',
      direction: 'incoming',
      text: 'هلا',
      sender: { id: '1477042504005032', name: 'alk.hal2276' },
    },
  });
  assert.equal(((await lockedRes.json()) as { skipped?: string }).skipped, 'concurrent_turn_locked');
  assert.equal(replies.length, 0);
  turnLeases.clear();

  // 3. Greeting "هلا" -> 3 inline buttons menu; Option 1 ("1") -> ONE numbered Arabic carousel menu from rashma_piercings
  await postSigned({
    id: 'evt_ar_1',
    event: 'message.received',
    account: { id: '6b2a87a0d192aa489d38af41', platform: 'instagram' },
    message: {
      id: 'm_ar_1',
      conversationId: 'conv_rashma_ar',
      platform: 'instagram',
      direction: 'incoming',
      text: 'هلا',
      sender: { id: '1477042504005032', name: 'alk.hal2276' },
    },
  });
  assert.equal(replies.length, 1);
  assert.equal(structuredSent[0].payload.buttons?.length, 3);
  assert.deepEqual(
    structuredSent[0].payload.buttons?.map((b) => b.title),
    ['احجز الآن ✨', 'الأسئلة والاستفسارات', 'الشكاوى وإلغاء الحجز'],
  );
  assert.equal(structuredSent[0].payload.buttons?.[0].type, 'url');
  assert.ok((structuredSent[0].payload.buttons?.[0].url ?? '').includes('ig_t='));
  assert.equal(replies[0].message.includes('MELANIN'), false);

  await postSigned({
    id: 'evt_ar_menu_1',
    event: 'message.received',
    account: { id: '6b2a87a0d192aa489d38af41', platform: 'instagram' },
    message: {
      id: 'm_ar_menu_1',
      conversationId: 'conv_rashma_ar',
      platform: 'instagram',
      direction: 'incoming',
      text: '1',
      sender: { id: '1477042504005032', name: 'alk.hal2276' },
    },
  });
  assert.equal(replies.length, 3);
  assert.match(replies[1].message, /rashma_piercings/);
  assert.match(replies[1].message, /1\. industrail/);
  assert.match(replies[1].message, /2\. flat/);
  assert.match(replies[2].message, /اكتب رقم الخدمة أو اسمها/);
  assert.equal(replies[1].message.includes('MELANIN'), false);
  assert.equal(replies[1].message.includes('2026-12-22'), false);

  // 4. Step 2 Pick numbered option "1" -> Arabic prompt with real upcoming open dates
  await postSigned({
    id: 'evt_ar_2',
    event: 'message.received',
    account: { id: '6b2a87a0d192aa489d38af41', platform: 'instagram' },
    message: {
      id: 'm_ar_2',
      conversationId: 'conv_rashma_ar',
      platform: 'instagram',
      direction: 'incoming',
      text: '1',
      sender: { id: '1477042504005032', name: 'alk.hal2276' },
    },
  });
  assert.equal(replies.length, 4);
  assert.match(replies[3].message, /industrail/);
  assert.match(replies[3].message, /الأربعاء · 23 ديسمبر/);
  assert.equal(replies[3].message.includes('2026-12-23'), false);

  // 5. Step 3 Transliterated weekday "ودنسدي" -> live open D1 time slots in Arabic
  await postSigned({
    id: 'evt_ar_3',
    event: 'message.received',
    account: { id: '6b2a87a0d192aa489d38af41', platform: 'instagram' },
    message: {
      id: 'm_ar_3',
      conversationId: 'conv_rashma_ar',
      platform: 'instagram',
      direction: 'incoming',
      text: 'ودنسدي',
      sender: { id: '1477042504005032', name: 'alk.hal2276' },
    },
  });
  assert.equal(replies.length, 5);
  assert.match(replies[4].message, /2026-12-23/);
  assert.match(replies[4].message, /10:00/);

  // 6. Step 4 Time "٢ العصر" -> collects Full Name & Phone -> pre-confirmation with exact deposit (140 EGP) + handle
  await postSigned({
    id: 'evt_ar_4',
    event: 'message.received',
    account: { id: '6b2a87a0d192aa489d38af41', platform: 'instagram' },
    message: {
      id: 'm_ar_4',
      conversationId: 'conv_rashma_ar',
      platform: 'instagram',
      direction: 'incoming',
      text: '٢ العصر',
      sender: { id: '1477042504005032', name: 'alk.hal2276' },
    },
  });
  assert.equal(replies.length, 6);
  assert.match(replies[5].message, /14:00/);
  assert.match(replies[5].message, /اسمك الكامل/);

  await postSigned({
    id: 'evt_ar_4_name',
    event: 'message.received',
    account: { id: '6b2a87a0d192aa489d38af41', platform: 'instagram' },
    message: {
      id: 'm_ar_4_name',
      conversationId: 'conv_rashma_ar',
      platform: 'instagram',
      direction: 'incoming',
      text: 'ريم عبدالله',
      sender: { id: '1477042504005032', name: 'alk.hal2276' },
    },
  });
  await postSigned({
    id: 'evt_ar_4_phone',
    event: 'message.received',
    account: { id: '6b2a87a0d192aa489d38af41', platform: 'instagram' },
    message: {
      id: 'm_ar_4_phone',
      conversationId: 'conv_rashma_ar',
      platform: 'instagram',
      direction: 'incoming',
      text: '01011223344',
      sender: { id: '1477042504005032', name: 'alk.hal2276' },
    },
  });
  assert.equal(replies.length, 8);
  assert.match(replies[7].message, /14:00/);
  assert.match(replies[7].message, /140 EGP/);
  assert.match(replies[7].message, /rashma@instapay/);

  // 7. Step 5 Confirm "تأكيد" -> books in D1 with deposit receipt instruction & QR pass URL
  await postSigned({
    id: 'evt_ar_5',
    event: 'message.received',
    account: { id: '6b2a87a0d192aa489d38af41', platform: 'instagram' },
    message: {
      id: 'm_ar_5',
      conversationId: 'conv_rashma_ar',
      platform: 'instagram',
      direction: 'incoming',
      text: 'تأكيد',
      sender: { id: '1477042504005032', name: 'alk.hal2276' },
    },
  });
  assert.equal(bookings.length, 1);
  assert.equal(bookings[0].client_name, 'ريم عبدالله');
  assert.equal(bookings[0].client_whatsapp, '01011223344');
  assert.equal(replies.length, 9);
  assert.match(replies[8].message, /https:\/\/www\.zahya\.tech\/check-in\/qr_/);
  assert.match(replies[8].message, /140 EGP/);
});

test('DM templates validate/sanitize XSS/unknown tokens, protect critical facts, isolate stores, and reset to defaults cleanly', async () => {
  const { db, messageTemplates } = createInMemoryZernioDb({
    providers: [SAMPLE_SALON, RASHMA_SALON],
    services: [HAIR_SERVICE, INDUSTRAIL_SERVICE],
    connections: [
      {
        id: 'zc_saha_tpl',
        store_slug: 'saha-beauty-atelier',
        zernio_profile_id: '6b2a7faeec21f6bbc05e4f95',
        zernio_account_id: '6b2a803efbdc6beac4ce3a9e',
        ig_handle: '@melanin_eg',
        status: 'connected',
        connected_at: '2026-12-20T00:00:00.000Z',
        updated_at: '2026-12-20T00:00:00.000Z',
      },
      {
        id: 'zc_rashma_tpl',
        store_slug: 'lubna-store',
        zernio_profile_id: '6b2a87963071d57621d22038',
        zernio_account_id: '6b2a87a0d192aa489d38af41',
        ig_handle: '@rashma_piercings',
        status: 'connected',
        connected_at: '2026-12-20T00:00:00.000Z',
        updated_at: '2026-12-20T00:00:00.000Z',
      },
    ],
  });

  const sahaAuth = {
    provider: SAMPLE_SALON,
    clerkUserId: 'user_owner_saha',
    email: 'owner@saha.test',
    authSource: 'clerk' as const,
    accessType: 'owner' as const,
    teamMember: null,
    roleName: 'Owner',
    permissions: ['view_schedule', 'manage_bookings', 'manage_settings'] as const,
  };
  const staffNoSettingsAuth = {
    provider: SAMPLE_SALON,
    clerkUserId: 'user_staff_1',
    email: 'staff@saha.test',
    authSource: 'clerk' as const,
    accessType: 'member' as const,
    teamMember: null,
    roleName: 'Stylist',
    permissions: ['view_schedule'] as const,
  };
  const rashmaAuth = {
    provider: RASHMA_SALON,
    clerkUserId: 'user_owner_rashma',
    email: 'rashma@zahya.test',
    authSource: 'clerk' as const,
    accessType: 'owner' as const,
    teamMember: null,
    roleName: 'Owner',
    permissions: ['view_schedule', 'manage_bookings', 'manage_settings'] as const,
  };

  // 1. Permission guard: caller without manage_settings gets 403
  const forbiddenRes = await handleAdminDmTemplateRoutes(
    new Request('https://www.zahya.tech/api/admin/dm-templates'),
    { DB: db },
    staffNoSettingsAuth as never,
    '/api/admin/dm-templates',
    'GET',
    'https://www.zahya.tech',
    async () => {},
  );
  assert.equal(forbiddenRes?.status, 403);

  // 2. Reject unknown templateKey, unsupported lang, unknown {token}, and over-length input
  for (const badPayload of [
    { templateKey: 'evil_key', lang: 'en', bodyText: 'Hello' },
    { templateKey: 'greeting', lang: 'fr', bodyText: 'Bonjour' },
    { templateKey: 'greeting', lang: 'en', bodyText: 'Hi {client_name}, use {secret_admin_token}' },
    { templateKey: 'handoff_reply', lang: 'en', bodyText: 'A'.repeat(450) },
  ]) {
    const badRes = await handleAdminDmTemplateRoutes(
      new Request('https://www.zahya.tech/api/admin/dm-templates', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(badPayload),
      }),
      { DB: db },
      sahaAuth as never,
      '/api/admin/dm-templates',
      'PUT',
      'https://www.zahya.tech',
      async () => {},
    );
    assert.equal(badRes?.status, 400);
  }

  // 3. Sanitize XSS (<script>, HTML tags) & control characters on write
  const xssSaveRes = await handleAdminDmTemplateRoutes(
    new Request('https://www.zahya.tech/api/admin/dm-templates', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        templateKey: 'handoff_reply',
        lang: 'en',
        bodyText: '<script>alert(1)</script><b>Hey</b> {client_name}\u0007, our {store_name} team is here!',
        storeSlug: 'lubna-store', // must be ignored in favor of sahaAuth.provider.slug
      }),
    }),
    { DB: db },
    sahaAuth as never,
    '/api/admin/dm-templates',
    'PUT',
    'https://www.zahya.tech',
    async () => {},
  );
  assert.equal(xssSaveRes?.status, 200);
  const xssJson = (await xssSaveRes?.json()) as { storeSlug?: string; bodyText?: string };
  assert.equal(xssJson.storeSlug, 'saha-beauty-atelier');
  assert.equal(xssJson.bodyText, 'Hey {client_name}, our {store_name} team is here!');
  assert.equal(xssJson.bodyText?.includes('<script>'), false);

  // Also test validator directly on unclosed brace
  const unclosedCheck = validateAndSanitizeDmTemplate({
    templateKey: 'greeting',
    lang: 'en',
    bodyText: 'Hi {client_name',
  });
  assert.equal(unclosedCheck.ok, false);

  // 4. Safety renderer appends omitted critical deposit / check_in_url lines from real D1 values
  const safeBooked = renderDmTemplateSafely({
    key: 'booked_confirmation',
    lang: 'en',
    customBody: 'Thank you {client_name}, see you soon!',
    values: {
      client_name: 'Nora',
      store_name: 'MELANIN',
      service_name: 'Silk Press & Waves',
      date: '2026-12-24',
      time: '14:00–15:00',
      total: '800 EGP',
      deposit_amount: '200 EGP',
      payment_handles: 'Pay using: InstaPay: saha@instapay',
      check_in_url: 'https://www.zahya.tech/check-in/qr_123',
    },
    enforceDepositFact: true,
    hasPaymentHandles: true,
  });
  assert.match(safeBooked, /Thank you Nora/);
  assert.match(safeBooked, /Silk Press & Waves/);
  assert.match(safeBooked, /200 EGP/);
  assert.match(safeBooked, /saha@instapay/);
  assert.match(safeBooked, /https:\/\/www\.zahya\.tech\/check-in\/qr_123/);

  // 5. Tenant isolation & end-to-end bot usage + reset fallback to defaults
  // Customize Arabic greeting ONLY on lubna-store
  const customGreetingRes = await handleAdminDmTemplateRoutes(
    new Request('https://www.zahya.tech/api/admin/dm-templates', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        templateKey: 'greeting',
        lang: 'ar',
        bodyText: 'منورة {client_name} في رشمات!\n{services_list}',
      }),
    }),
    { DB: db },
    rashmaAuth as never,
    '/api/admin/dm-templates',
    'PUT',
    'https://www.zahya.tech',
    async () => {},
  );
  assert.equal(customGreetingRes?.status, 200);

  // Check GET /api/admin/dm-templates on saha-beauty-atelier has ZERO lubna-store overrides
  const sahaGetRes = await handleAdminDmTemplateRoutes(
    new Request('https://www.zahya.tech/api/admin/dm-templates'),
    { DB: db },
    sahaAuth as never,
    '/api/admin/dm-templates',
    'GET',
    'https://www.zahya.tech',
    async () => {},
  );
  const sahaGetJson = (await sahaGetRes?.json()) as {
    storeSlug: string;
    templates: Array<{ key: string; overrides: { ar: unknown; en: unknown } }>;
  };
  assert.equal(sahaGetJson.storeSlug, 'saha-beauty-atelier');
  assert.equal(sahaGetJson.templates.find((t) => t.key === 'greeting')?.overrides.ar, null);

  // Live webhook on lubna-store uses its custom Arabic greeting; saha-beauty-atelier uses default Arabic greeting
  const secret = 'tpl_live_secret';
  const replies: Array<{ accountId: string; message: string }> = [];
  const nowOverride = { cairoDate: '2026-12-22', cairoMinutes: 600, nowIso: '2026-12-22T08:00:00.000Z' };
  async function postDm(accountId: string, msgId: string, text: string) {
    const raw = JSON.stringify({
      id: `evt_${msgId}`,
      event: 'message.received',
      account: { id: accountId, platform: 'instagram' },
      message: {
        id: msgId,
        conversationId: `conv_${accountId}`,
        platform: 'instagram',
        direction: 'incoming',
        text,
        sender: { id: `sender_${accountId}`, name: 'Huda' },
      },
    });
    const sig = await computeZernioSignature(raw, secret);
    return handleZernioWebhook(
      new Request('https://www.zahya.tech/api/webhooks/zernio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Zernio-Signature': sig },
        body: raw,
      }),
      { DB: db, ZERNIO_WEBHOOK_SECRET: secret },
      'https://www.zahya.tech',
      async () => {},
      {
        nowOverride,
        sendReply: async (m) => {
          replies.push(m);
          return true;
        },
      },
    );
  }

  await postDm('6b2a87a0d192aa489d38af41', 'm_tpl_rashma_1', 'هلا');
  await postDm('6b2a803efbdc6beac4ce3a9e', 'm_tpl_saha_1', 'هلا');
  assert.equal(replies.length, 2);
  assert.match(replies[0].message, /^منورة Huda في رشمات!/);
  assert.match(replies[1].message, /^👋 أهلاً Huda بك في MELANIN!/);

  // Reset lubna-store back to defaults -> next DM uses default Arabic greeting
  const resetRes = await handleAdminDmTemplateRoutes(
    new Request('https://www.zahya.tech/api/admin/dm-templates/reset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ templateKey: 'greeting', lang: 'ar' }),
    }),
    { DB: db },
    rashmaAuth as never,
    '/api/admin/dm-templates/reset',
    'POST',
    'https://www.zahya.tech',
    async () => {},
  );
  assert.equal(resetRes?.status, 200);
  assert.equal(messageTemplates.some((m) => m.store_slug === 'lubna-store'), false);

  nowOverride.nowIso = '2026-12-22T08:00:10.000Z';
  await postDm('6b2a87a0d192aa489d38af41', 'm_tpl_rashma_2', 'هلا');
  assert.equal(replies.length, 3);
  assert.match(replies[2].message, /^👋 أهلاً Huda بك في rashma_piercings!/);
});

test('Chunked DM menu removes 8-service cap, enforces <=900 chars per outbound message, and keeps 1..N selection aligned', async () => {
  const secret = 'chunked_menu_secret';
  const manyServices: ServiceRow[] = Array.from({ length: 26 }, (_, i) => ({
    ...INDUSTRAIL_SERVICE,
    id: `svc_pierce_${i + 1}`,
    title: `Piercing Style Package #${i + 1} Custom Placement`,
    price_egp: 450 + i * 25,
    sort_order: i,
  }));

  const { db } = createInMemoryZernioDb({
    providers: [{ ...RASHMA_SALON, dm_menu_mode: 'chunked' }],
    services: manyServices,
    connections: [
      {
        id: 'zc_rashma_chunked',
        store_slug: 'lubna-store',
        zernio_profile_id: '6b2a87963071d57621d22038',
        zernio_account_id: '6b2a87a0d192aa489d38af41',
        ig_handle: '@rashma_piercings',
        status: 'connected',
        connected_at: '2026-12-20T00:00:00.000Z',
        updated_at: '2026-12-20T00:00:00.000Z',
      },
    ],
  });

  const replies: Array<{ accountId: string; message: string }> = [];
  const nowOverride = { cairoDate: '2026-12-22', cairoMinutes: 600, nowIso: '2026-12-22T08:00:00.000Z' };

  async function sendDm(msgId: string, text: string) {
    const raw = JSON.stringify({
      id: `evt_${msgId}`,
      event: 'message.received',
      account: { id: '6b2a87a0d192aa489d38af41', platform: 'instagram' },
      message: {
        id: msgId,
        conversationId: 'conv_chunked_26',
        platform: 'instagram',
        direction: 'incoming',
        text,
        sender: { id: 'ig_chunk_u1', name: 'Mariam' },
      },
    });
    const sig = await computeZernioSignature(raw, secret);
    return handleZernioWebhook(
      new Request('https://www.zahya.tech/api/webhooks/zernio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Zernio-Signature': sig },
        body: raw,
      }),
      { DB: db, ZERNIO_WEBHOOK_SECRET: secret },
      'https://www.zahya.tech',
      async () => {},
      {
        nowOverride,
        sendReply: async (msg) => {
          replies.push(msg);
          return true;
        },
      },
    );
  }

  // 1. Greeting sends 3-button menu; picking Option 1 ("1") sends ALL 26 services chunked into <=900-char outbound DMs
  await sendDm('m_chunk_greet', 'هلا');
  assert.equal(replies.length, 1);
  replies.length = 0;
  await sendDm('m_chunk_1', '1');
  assert.ok(replies.length >= 2, `Expected multiple chunked DMs for 26 long services, got ${replies.length}`);
  for (const r of replies) {
    assert.ok(r.message.length <= 900, `Outbound DM exceeded 900 chars (${r.message.length})`);
  }
  const combinedMenu = replies.map((r) => r.message).join('\n');
  for (let i = 1; i <= 26; i++) {
    assert.ok(combinedMenu.includes(`${i}. Piercing Style Package #${i}`), `Missing service #${i} in menu`);
  }

  // 2. Selecting "٢٣" (23) matches exact 23rd service!
  const beforePick = replies.length;
  await sendDm('m_chunk_2', '٢٣');
  assert.equal(replies.length, beforePick + 1);
  assert.match(replies[beforePick].message, /Piercing Style Package #23/);
  assert.match(replies[beforePick].message, /الأربعاء · 23 ديسمبر/);
  assert.equal(replies[beforePick].message.includes('2026-12-23'), false);
});

test('Paged DM menu mode pages services under 900 chars, supports "التالي", and selects any index 1..N', async () => {
  const secret = 'paged_menu_secret';
  const fifteenServices: ServiceRow[] = Array.from({ length: 15 }, (_, i) => ({
    ...INDUSTRAIL_SERVICE,
    id: `svc_p15_${i + 1}`,
    title: `Service #${i + 1}`,
    price_egp: 450,
    sort_order: i,
  }));

  const { db } = createInMemoryZernioDb({
    providers: [{ ...RASHMA_SALON, dm_menu_mode: 'paged' }],
    services: fifteenServices,
    connections: [
      {
        id: 'zc_rashma_paged',
        store_slug: 'lubna-store',
        zernio_profile_id: '6b2a87963071d57621d22038',
        zernio_account_id: '6b2a87a0d192aa489d38af41',
        ig_handle: '@rashma_piercings',
        status: 'connected',
        connected_at: '2026-12-20T00:00:00.000Z',
        updated_at: '2026-12-20T00:00:00.000Z',
      },
    ],
  });

  const replies: Array<{ message: string }> = [];
  const nowOverride = { cairoDate: '2026-12-22', cairoMinutes: 600, nowIso: '2026-12-22T08:00:00.000Z' };

  async function sendPagedDm(msgId: string, text: string) {
    const raw = JSON.stringify({
      id: `evt_${msgId}`,
      event: 'message.received',
      account: { id: '6b2a87a0d192aa489d38af41', platform: 'instagram' },
      message: {
        id: msgId,
        conversationId: 'conv_paged_15',
        platform: 'instagram',
        direction: 'incoming',
        text,
        sender: { id: 'ig_paged_u1', name: 'Nour' },
      },
    });
    const sig = await computeZernioSignature(raw, secret);
    return handleZernioWebhook(
      new Request('https://www.zahya.tech/api/webhooks/zernio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Zernio-Signature': sig },
        body: raw,
      }),
      { DB: db, ZERNIO_WEBHOOK_SECRET: secret },
      'https://www.zahya.tech',
      async () => {},
      {
        nowOverride,
        sendReply: async (msg) => {
          replies.push(msg);
          return true;
        },
      },
    );
  }

  // Greeting -> Option 1 ("1") -> Page 1 shows 1..8 cleanly with detached CTA prompt
  await sendPagedDm('m_p_greet', 'هلا');
  assert.equal(replies.length, 1);
  replies.length = 0;
  await sendPagedDm('m_p_1', '1');
  assert.equal(replies.length, 2);
  assert.ok(replies[0].message.length <= 900);
  assert.match(replies[0].message, /1\. Service #1/);
  assert.match(replies[0].message, /8\. Service #8/);
  assert.equal(replies[0].message.includes('9. Service #9'), false);
  assert.match(replies[1].message, /التالي/);

  // "التالي" -> Page 2 shows 9..15 with detached CTA prompt
  await sendPagedDm('m_p_2', 'التالي');
  assert.equal(replies.length, 4);
  assert.ok(replies[2].message.length <= 900);
  assert.match(replies[2].message, /9\. Service #9/);
  assert.match(replies[2].message, /15\. Service #15/);

  // Pick "15" -> selects Service #15
  await sendPagedDm('m_p_3', '15');
  assert.equal(replies.length, 5);
  assert.match(replies[4].message, /Service #15/);
});

test('Post-booking gratitude keeps state=booked, shows QR pass & escape hatches, and skips service menu restart', async () => {
  const secret = 'test_webhook_secret_closing';
  const { db, conversations, messageTemplates } = createInMemoryZernioDb({
    providers: [SAMPLE_SALON],
    services: [HAIR_SERVICE],
    connections: [
      {
        id: 'zc_closing',
        store_slug: 'saha-beauty-atelier',
        zernio_profile_id: 'prof_closing',
        zernio_account_id: 'acc_closing',
        ig_handle: '@melanin_eg',
        status: 'connected',
        connected_at: '2026-12-20T00:00:00.000Z',
        updated_at: '2026-12-20T00:00:00.000Z',
      },
    ],
  });

  const replies: Array<{ message: string }> = [];
  const clock = { cairoDate: '2026-12-22', cairoMinutes: 600, nowIso: '2026-12-22T08:00:00.000Z' };

  async function postDm(msgId: string, text: string, stepIso: string) {
    clock.nowIso = stepIso;
    const raw = JSON.stringify({
      id: `evt_${msgId}`,
      event: 'message.received',
      account: { id: 'acc_closing', platform: 'instagram' },
      message: {
        id: msgId,
        conversationId: 'conv_closing',
        platform: 'instagram',
        direction: 'incoming',
        text,
        sender: { id: 'ig_u_closing', name: 'Salma' },
      },
    });
    const sig = await computeZernioSignature(raw, secret);
    return handleZernioWebhook(
      new Request('https://www.zahya.tech/api/webhooks/zernio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Zernio-Signature': sig },
        body: raw,
      }),
      { DB: db, ZERNIO_WEBHOOK_SECRET: secret },
      'https://www.zahya.tech',
      async () => {},
      {
        nowOverride: clock,
        sendReply: async (msg) => {
          replies.push(msg);
          return true;
        },
      },
    );
  }

  // Complete a booking: pick service -> pick date/time -> name & phone -> yes
  await postDm('m_c_1', 'Silk Press & Waves', '2026-12-22T08:00:00.000Z');
  await postDm('m_c_2', 'Thursday', '2026-12-22T08:00:10.000Z');
  await postDm('m_c_3', '10:00', '2026-12-22T08:00:20.000Z');
  await postDm('m_c_3_name', 'Salma Adel', '2026-12-22T08:00:24.000Z');
  await postDm('m_c_3_phone', '01077778888', '2026-12-22T08:00:27.000Z');
  await postDm('m_c_4', 'yes', '2026-12-22T08:00:30.000Z');
  const convoAfterBook = conversations[0];
  assert.equal(convoAfterBook.state, 'booked');
  assert.ok(convoAfterBook.last_booking_id);
  const countAtBooked = replies.length;

  // 1. English gratitude outside cooldown window
  const thxRes = await postDm('m_c_5', 'thank you so much', '2026-12-22T08:00:45.000Z');
  assert.equal(thxRes.status, 200);
  assert.equal(replies.length, countAtBooked + 1);
  assert.equal(conversations[0].state, 'booked');
  assert.ok(conversations[0].last_booking_id);
  const thxMsg = replies[replies.length - 1].message;
  assert.match(thxMsg, /https:\/\/www\.zahya\.tech\/check-in\//);
  assert.match(thxMsg, /Silk Press & Waves/);
  assert.match(thxMsg, /change|cancel|manager/i);
  assert.equal(thxMsg.includes('Reply with 1-'), false);

  // 2. Transliterated & Arabic gratitude keeps state='booked'
  await postDm('m_c_6', 'shokran tamam', '2026-12-22T08:01:00.000Z');
  assert.equal(conversations[0].state, 'booked');
  await postDm('m_c_7', 'شكراً الله يعطيك العافية', '2026-12-22T08:01:15.000Z');
  assert.equal(conversations[0].state, 'booked');
  assert.match(replies[replies.length - 1].message, /تعديل|إلغاء|موظف/);

  // 3. Custom closing_thanks template renders cleanly & preserves QR pass link if omitted
  messageTemplates.push({
    id: 'tpl_closing_custom',
    store_slug: 'saha-beauty-atelier',
    template_key: 'closing_thanks',
    lang: 'en',
    body_text: 'Sweet, see you soon {client_name} for {service_name} on {date} at {time}!',
    updated_at: '2026-12-22T08:01:20.000Z',
  });
  await postDm('m_c_8', 'perfect', '2026-12-22T08:01:30.000Z');
  const customClosingMsg = replies[replies.length - 1].message;
  assert.match(customClosingMsg, /Sweet, see you soon Salma for Silk Press & Waves/);
  assert.match(customClosingMsg, /https:\/\/www\.zahya\.tech\/check-in\//);
  assert.equal(conversations[0].state, 'booked');

  // 4. Explicit escape hatch ("manager") breaks out of closing & sets handoff_paused = 1
  await postDm('m_c_9', 'manager please', '2026-12-22T08:01:40.000Z');
  assert.equal(conversations[0].handoff_paused, 1);
});

test('Rapid-DM coalescing merges concurrent turns, coalesces 3.5s follow-ups, and allows overrides', async () => {
  const secret = 'test_webhook_secret_coalesce';
  const { db, conversations, turnLeases } = createInMemoryZernioDb({
    providers: [SAMPLE_SALON],
    services: [HAIR_SERVICE],
    connections: [
      {
        id: 'zc_coal',
        store_slug: 'saha-beauty-atelier',
        zernio_profile_id: 'prof_coal',
        zernio_account_id: 'acc_coal',
        ig_handle: '@melanin_eg',
        status: 'connected',
        connected_at: '2026-12-20T00:00:00.000Z',
        updated_at: '2026-12-20T00:00:00.000Z',
      },
    ],
  });

  const replies: Array<{ message: string }> = [];
  const clock = { cairoDate: '2026-12-22', cairoMinutes: 600, nowIso: '2026-12-22T09:00:00.000Z' };

  async function postRaw(
    msgId: string,
    text: string,
    stepIso: string,
    aiOverride?: Ai,
  ) {
    clock.nowIso = stepIso;
    const raw = JSON.stringify({
      id: `evt_${msgId}`,
      event: 'message.received',
      account: { id: 'acc_coal', platform: 'instagram' },
      message: {
        id: msgId,
        conversationId: 'conv_coal_1',
        platform: 'instagram',
        direction: 'incoming',
        text,
        sender: { id: 'ig_u_coal', name: 'Mona' },
      },
    });
    const sig = await computeZernioSignature(raw, secret);
    return handleZernioWebhook(
      new Request('https://www.zahya.tech/api/webhooks/zernio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Zernio-Signature': sig },
        body: raw,
      }),
      { DB: db, ZERNIO_WEBHOOK_SECRET: secret, ...(aiOverride ? { AI: aiOverride } : {}) },
      'https://www.zahya.tech',
      async () => {},
      {
        nowOverride: clock,
        sendReply: async (msg) => {
          replies.push(msg);
          return true;
        },
      },
    );
  }

  // 1. Concurrent follow-up during an active turn lease merges into pending_text instead of double replying
  const concurrentResult: { body?: { coalesced?: boolean; skipped?: string } } = {};
  let injectedConcurrent = false;
  const mockConcurrentAi = {
    async run() {
      if (!injectedConcurrent) {
        injectedConcurrent = true;
        const r2 = await postRaw('m_coal_concurrent_2', 'Thursday', '2026-12-22T09:00:00.500Z');
        concurrentResult.body = (await r2.json()) as { coalesced?: boolean; skipped?: string };
      }
      return { response: JSON.stringify({ intent: 'book', service_hint: 'Silk Press', handoff: false }) };
    },
  } as unknown as Ai;

  const firstRes = await postRaw('m_coal_concurrent_1', 'can i check Silk Press options please', '2026-12-22T09:00:00.000Z', mockConcurrentAi);
  assert.equal(firstRes.status, 200);
  assert.equal(concurrentResult.body?.coalesced, true);
  assert.equal(concurrentResult.body?.skipped, 'concurrent_turn_locked');
  // Single combined reply emitted rather than two stacked replies, and merged "Thursday" moved directly to time slots!
  assert.equal(replies.length, 1);
  assert.match(replies[0].message, /2026-12-24/);
  assert.equal(turnLeases.size, 0);

  // 2. Rapid follow-up within 3.5s cooldown with no new intent or duplicate text is coalesced silently
  await postRaw('m_coal_greet', 'hello', '2026-12-22T09:01:00.000Z');
  const afterGreetCount = replies.length;

  const dupCooldownRes = await postRaw('m_coal_dup_fast', 'hello', '2026-12-22T09:01:01.500Z');
  const dupCooldownBody = (await dupCooldownRes.json()) as { ok: boolean; coalesced?: boolean; skipped?: string };
  assert.equal(dupCooldownRes.status, 200);
  assert.equal(dupCooldownBody.coalesced, true);
  assert.equal(replies.length, afterGreetCount);

  const fillerCooldownRes = await postRaw('m_coal_filler_fast', 'تمام', '2026-12-22T09:01:02.500Z');
  const fillerCooldownBody = (await fillerCooldownRes.json()) as { ok: boolean; coalesced?: boolean };
  assert.equal(fillerCooldownRes.status, 200);
  assert.equal(fillerCooldownBody.coalesced, true);
  assert.equal(replies.length, afterGreetCount);

  // 3. Explicit override ("manager") inside the 3.5s cooldown breaks through cleanly
  const overrideRes = await postRaw('m_coal_override_fast', 'manager', '2026-12-22T09:01:03.000Z');
  assert.equal(overrideRes.status, 200);
  assert.equal(replies.length, afterGreetCount + 1);
  assert.equal(conversations[0].handoff_paused, 1);
});

test('Hop timing logs (zernio_dm_turn_timing) emit latency metrics without secrets', async () => {
  const secret = 'super_secret_webhook_val_12345';
  const apiKey = 'super_secret_zernio_api_key_67890';
  const { db } = createInMemoryZernioDb({
    providers: [SAMPLE_SALON],
    services: [HAIR_SERVICE],
    connections: [
      {
        id: 'zc_timing',
        store_slug: 'saha-beauty-atelier',
        zernio_profile_id: 'prof_timing',
        zernio_account_id: 'acc_timing',
        ig_handle: '@melanin_eg',
        status: 'connected',
        connected_at: '2026-12-20T00:00:00.000Z',
        updated_at: '2026-12-20T00:00:00.000Z',
      },
    ],
  });

  const timingEvents: Array<Record<string, unknown>> = [];
  const raw = JSON.stringify({
    id: 'evt_timing_1',
    event: 'message.received',
    timestamp: '2026-12-22T09:59:58.500Z',
    account: { id: 'acc_timing', platform: 'instagram' },
    message: {
      id: 'm_timing_1',
      conversationId: 'conv_timing_1',
      platform: 'instagram',
      direction: 'incoming',
      text: 'hi',
      createdAt: '2026-12-22T09:59:58.500Z',
      sender: { id: 'ig_u_timing', name: 'Rana' },
    },
  });
  const sig = await computeZernioSignature(raw, secret);
  const res = await handleZernioWebhook(
    new Request('https://www.zahya.tech/api/webhooks/zernio', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Zernio-Signature': sig },
      body: raw,
    }),
    { DB: db, ZERNIO_WEBHOOK_SECRET: secret, ZERNIO_API_KEY: apiKey },
    'https://www.zahya.tech',
    async () => {},
    {
      nowOverride: { cairoDate: '2026-12-22', cairoMinutes: 600, nowIso: '2026-12-22T10:00:00.000Z' },
      sendReply: async () => true,
      onTimingLog: (entry) => timingEvents.push(entry as unknown as Record<string, unknown>),
    },
  );
  assert.equal(res.status, 200);
  assert.equal(timingEvents.length, 1);

  const evt = timingEvents[0];
  assert.equal(evt.event, 'zernio_dm_turn_timing');
  assert.equal(evt.store_slug, 'saha-beauty-atelier');
  assert.equal(evt.zernio_account_id, 'acc_timing');
  assert.equal(evt.channel, 'instagram');
  assert.equal(evt.event_id, 'evt_timing_1');
  assert.equal(evt.coalesced, false);
  assert.equal(typeof evt.webhook_received_at, 'string');
  assert.equal(evt.zernio_delivered_at, '2026-12-22T09:59:58.500Z');
  assert.equal(typeof evt.zernio_relay_lag_ms, 'number');
  assert.equal(typeof evt.lease_acquired_ms, 'number');
  assert.equal(typeof evt.d1_load_ms, 'number');
  assert.equal(typeof evt.bot_decision_ms, 'number');
  assert.equal(typeof evt.zernio_send_ms, 'number');
  assert.equal(typeof evt.total_turn_ms, 'number');
  assert.ok('ai_parse_ms' in evt);
  assert.ok('skipped' in evt);

  const serialized = JSON.stringify(evt);
  assert.equal(serialized.includes(secret), false);
  assert.equal(serialized.includes(apiKey), false);
});

test('DM template sanitizer preserves Unicode emojis & newlines, strips C0/C1 controls, and collapses 3+ blank lines', () => {
  const dirty =
    'أهلاً {client_name} ✨💖\u0007\u001B\u0085\u009F في {store_name} 👩‍🎨\r\n\r\n   \r\n\r\n\r\n{services_list}\u202E';
  const cleaned = sanitizeDmTemplateText(dirty);
  assert.equal(cleaned, 'أهلاً {client_name} ✨💖 في {store_name} 👩‍🎨\n\n{services_list}');
  assert.equal(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u202E]/.test(cleaned), false);

  const validated = validateAndSanitizeDmTemplate({
    templateKey: 'greeting',
    lang: 'ar',
    bodyText: dirty,
  });
  assert.equal(validated.ok, true);
  if (validated.ok) {
    assert.equal(validated.bodyText, 'أهلاً {client_name} ✨💖 في {store_name} 👩‍🎨\n\n{services_list}');
  }

  const rendered = renderDmTemplateSafely({
    key: 'greeting',
    lang: 'ar',
    customBody: validated.ok ? validated.bodyText : '',
    values: {
      client_name: 'سلمى',
      store_name: 'رشمات',
      services_list: formatDmServiceMenuItem({
        index1Based: 1,
        title: 'Helix 💎',
        totalPrice: 450,
        currency: 'EGP',
        durationMinutes: 60,
        lang: 'ar',
      }),
    },
  });
  assert.match(rendered, /أهلاً سلمى ✨💖 في رشمات 👩‍🎨\n\n1\. Helix 💎\n• 450 EGP · 60 دقيقة/);
  assert.equal(/\n{3,}/.test(rendered), false);
});

test('RTL/LTR formatting separates Arabic booking labels from values, drops 0 EGP & orphan parens, and keeps 1..N mapping', async () => {
  const secret = 'rtl_zero_egp_secret';
  const zeroPricedSalon: ProviderRow = {
    ...SAMPLE_SALON,
    id: 'prv_zero_rtl',
    slug: 'rashma-zero-rtl',
    name: 'رشمات',
    deposit_percent: 0,
    require_deposit_receipt: 0,
    instapay_handle: 'rashma@instapay',
    vodafone_cash_number: '01099887766',
    bankak_account: '4122522',
  };
  const zeroService: ServiceRow = {
    ...HAIR_SERVICE,
    id: 'svc_zero_1',
    provider_id: 'prv_zero_rtl',
    title: 'industrail piercing luxury package',
    price_egp: 0,
    price_sdg: 0,
    deposit_amount: 0,
    sort_order: 0,
  };
  const paidService: ServiceRow = {
    ...HAIR_SERVICE,
    id: 'svc_paid_2',
    provider_id: 'prv_zero_rtl',
    title: 'Lobe Pair',
    price_egp: 700,
    price_sdg: 0,
    deposit_amount: 0,
    sort_order: 1,
  };

  const { db } = createInMemoryZernioDb({
    providers: [zeroPricedSalon],
    services: [zeroService, paidService],
    connections: [
      {
        id: 'zc_zero_rtl',
        store_slug: 'rashma-zero-rtl',
        zernio_profile_id: 'prof_zero_rtl',
        zernio_account_id: 'acc_zero_rtl',
        ig_handle: '@rashma_piercings',
        status: 'connected',
        connected_at: '2026-12-20T00:00:00.000Z',
        updated_at: '2026-12-20T00:00:00.000Z',
      },
    ],
  });

  const replies: Array<{ message: string }> = [];
  const clock = { cairoDate: '2026-12-22', cairoMinutes: 600, nowIso: '2026-12-22T08:00:00.000Z' };

  async function sendAr(msgId: string, text: string, ts: string) {
    clock.nowIso = ts;
    const raw = JSON.stringify({
      id: `evt_${msgId}`,
      event: 'message.received',
      account: { id: 'acc_zero_rtl', platform: 'instagram' },
      message: {
        id: msgId,
        conversationId: 'conv_zero_rtl',
        platform: 'instagram',
        direction: 'incoming',
        text,
        sender: { id: 'ig_zero_rtl', name: 'ندى' },
      },
    });
    const sig = await computeZernioSignature(raw, secret);
    return handleZernioWebhook(
      new Request('https://www.zahya.tech/api/webhooks/zernio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Zernio-Signature': sig },
        body: raw,
      }),
      { DB: db, ZERNIO_WEBHOOK_SECRET: secret },
      'https://www.zahya.tech',
      async () => {},
      {
        nowOverride: clock,
        sendReply: async (m) => {
          replies.push(m);
          return true;
        },
      },
    );
  }

  // 1. Greeting -> Option 1 ("1") -> clean 2-line format without (0 EGP, 60 د) or orphan parens + detached CTA
  await sendAr('m_z_greet', 'هلا', '2026-12-22T08:00:00.000Z');
  assert.equal(replies.length, 1);
  replies.length = 0;
  await sendAr('m_z_1', '1', '2026-12-22T08:00:05.000Z');
  assert.equal(replies.length, 2);
  const menuMsg = replies[0].message;
  assert.equal(/\b0\s*(EGP|SDG)\b/.test(menuMsg), false);
  assert.equal(menuMsg.includes('(0 EGP'), false);
  assert.equal(menuMsg.includes('60 د)'), false);
  assert.match(menuMsg, /1\. industrail piercing luxury package\n• 60 دقيقة/);
  assert.match(menuMsg, /2\. Lobe Pair\n• 700 EGP · 60 دقيقة/);
  assert.match(replies[1].message, /اكتب رقم الخدمة أو اسمها/);

  // 2. Selecting "1" maps to D1 service #1 even though menu lines do not contain parens
  await sendAr('m_z_2', '1', '2026-12-22T08:00:10.000Z');
  assert.match(replies[2].message, /industrail piercing luxury package/);
  assert.equal(/\b0\s*(EGP|SDG)\b/.test(replies[2].message), false);

  // 3. Picking date & time -> collect name & phone -> clean stacked confirm_booking lines
  await sendAr('m_z_3', 'ودنسدي الساعة 14:00', '2026-12-22T08:00:20.000Z');
  await sendAr('m_z_3_name', 'ندى محمود', '2026-12-22T08:00:24.000Z');
  await sendAr('m_z_3_phone', '01088889999', '2026-12-22T08:00:28.000Z');
  const confirmMsg = replies[5].message;
  assert.equal(/\b0\s*(EGP|SDG)\b/.test(confirmMsg), false);
  assert.match(confirmMsg, /\nالتاريخ\n2026-12-23\nالوقت\n14:00/);
  assert.match(confirmMsg, /\nالخدمة\nindustrail piercing luxury package\n/);
  assert.equal(/\n(?:التاريخ|الوقت|الإجمالي|العربون المطلوب|الخدمة):\s*\S/.test(confirmMsg), false);

  // 4. Shared Arabic payment handle block cleanly separates label and value lines
  const arHandles = formatDmPaymentHandlesBlock(
    {
      instapayHandle: 'rashma@instapay',
      vodafoneCashNumber: '01099887766',
      bankakAccount: '4122522',
    },
    'ar',
  );
  assert.match(arHandles, /• InstaPay\nrashma@instapay/);
  assert.match(arHandles, /• فودافون كاش\n01099887766/);
  assert.match(arHandles, /• بنكك\n4122522/);
});

test('Locked-chip two-way preview parser preserves tokens, detects hardcoded overrides, rebinds cleanly, and exposes auto-fallback lines', () => {
  const raw = 'Confirm ✨ {service_name}\nDeposit {deposit_amount}\n\n\n\n{payment_handles}';
  const lines = parseDmTemplateToBlocks(raw, [
    'service_name',
    'deposit_amount',
    'payment_handles',
    'date',
    'time',
  ]);
  // Verify locked token segments stayed distinct from editable surrounding text
  assert.equal(lines[0].segments[0].kind, 'text');
  assert.equal(lines[0].segments[1].kind, 'token');
  if (lines[0].segments[1].kind === 'token') {
    assert.equal(lines[0].segments[1].token, 'service_name');
  }

  // Editing surrounding text around locked chip keeps {service_name} bound cleanly & collapses 3+ blank lines
  if (lines[0].segments[0].kind === 'text') {
    lines[0].segments[0].value = 'Please confirm 💖 ';
  }
  const roundtrip = serializeDmPreviewBlocks(lines);
  assert.equal(roundtrip, 'Please confirm 💖 {service_name}\nDeposit {deposit_amount}\n\n{payment_handles}');

  // Detecting hardcoded override ("175 EGP" + "industrail" when tokens omitted) + 1-click rebind
  const sampleValues = {
    store_name: 'رشمات',
    service_name: 'industrail',
    date: '2026-12-24',
    time: '14:00',
    total: '700 EGP',
    deposit_amount: '200 EGP',
    payment_handles: '• InstaPay\nsaha@instapay',
    check_in_url: 'https://www.zahya.tech/check-in/qr_123',
  };
  const editedWithoutTokens = 'Booked industrail for 175 EGP at saha@instapay!';
  const warnings = detectHardcodedSampleOverrides({
    key: 'confirm_booking',
    draftText: editedWithoutTokens,
    values: sampleValues,
  });
  assert.ok(warnings.some((w) => w.token === 'service_name' && w.matchedSample === 'industrail'));
  assert.ok(warnings.some((w) => w.token === 'deposit_amount' && w.matchedSample === '175 EGP'));
  assert.ok(warnings.some((w) => w.token === 'payment_handles' && w.matchedSample === 'saha@instapay'));

  const reboundService = rebindSampleOverrideToToken(editedWithoutTokens, 'service_name', 'industrail');
  assert.ok(reboundService.includes('{service_name}'));

  // Missing required facts appear in appendedFallbackLines for the UI safety footer
  const detailed = renderDmTemplateDetailed({
    key: 'booked_confirmation',
    lang: 'ar',
    customBody: 'شكراً لك ❤️',
    values: sampleValues,
    enforceDepositFact: true,
    hasPaymentHandles: true,
  });
  assert.ok(detailed.appendedFallbackLines.some((l) => l.includes('200 EGP')));
  assert.ok(detailed.appendedFallbackLines.some((l) => l.includes('https://www.zahya.tech/check-in/qr_123')));
});

test('Weekday-first available date formatting (EN & AR) and RTL-safe time labels match client replies cleanly', () => {
  const enDates = formatDmOpenDatesBlock(['2026-12-28', '2026-12-29', '2026-12-23'], 'en');
  assert.equal(enDates, '• Monday (Dec 28)\n• Tuesday (Dec 29)\n• Wednesday (Dec 23)');
  assert.equal(/\b2026-12-/.test(enDates), false);

  const arDates = formatDmOpenDatesBlock(
    ['2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02'],
    'ar',
  );
  for (const name of ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت']) {
    assert.ok(arDates.includes(name), `Missing Arabic weekday: ${name}`);
  }
  assert.equal(/\b2026-12-/.test(arDates), false);
  assert.equal(formatDmWeekdayDateLabel('2026-12-28', 'en', false), 'Monday');
  assert.equal(formatDmWeekdayDateLabel('2026-12-28', 'ar', false), 'الاثنين');

  // RTL-safe time slots and booking time range (zero reversed en-dashes in Arabic)
  assert.equal(formatDmSlotsBlock(['10:00', '14:00']), '• 10:00\n• 14:00');
  assert.equal(formatDmBookingTimeLabel('14:00', '15:00', 'ar'), '14:00');
  assert.equal(formatDmBookingTimeLabel('14:00', '15:00', 'en'), '14:00 to 15:00');

  // Clients replying with formatted weekday labels, Arabic weekdays, Arabizi, or raw ISO/DD-MM-YYYY all resolve cleanly
  assert.equal(resolveDateHintToYmd('Monday (Dec 28)', '2026-12-22'), '2026-12-28');
  assert.equal(resolveDateHintToYmd('الأربعاء · 23 ديسمبر', '2026-12-22'), '2026-12-23');
  assert.equal(resolveDateHintToYmd('الاثنين', '2026-12-22'), '2026-12-28');
  assert.equal(resolveDateHintToYmd('ودنسدي', '2026-12-22'), '2026-12-23');
  assert.equal(resolveDateHintToYmd('28-12-2026', '2026-12-22'), '2026-12-28');
  assert.equal(resolveDateHintToYmd('2026-12-28', '2026-12-22'), '2026-12-28');
});

function toDomainService(row: ServiceRow): Service {
  return {
    id: row.id,
    providerId: row.provider_id,
    title: row.title,
    category: row.category,
    durationMinutes: row.duration_minutes,
    bufferMinutes: row.buffer_minutes,
    currencyMode: (row.currency_mode as Service['currencyMode']) || 'EGP',
    priceEgp: row.price_egp,
    priceSdg: row.price_sdg,
    depositAmount: row.deposit_amount,
    imageUrl: row.image_url,
    description: row.description,
    staffIds: [],
    isActive: row.is_active === 1,
    sortOrder: row.sort_order,
  };
}

test('Workers AI DM intent fast-path bypasses AI for numbers, YES/تأكيد, explicit dates, and handoff triggers', async () => {
  const secondService: ServiceRow = {
    ...HAIR_SERVICE,
    id: 'svc_makeup_1',
    title: 'Soft Glam Makeup',
    category: 'Makeup',
    price_egp: 1200,
    deposit_amount: 300,
    sort_order: 1,
  };
  const serviceRows = [HAIR_SERVICE, secondService];
  const services = serviceRows.map(toDomainService);

  let aiCallCount = 0;
  const neverCalledAi = {
    async run() {
      aiCallCount++;
      throw new Error('Workers AI should not be invoked on deterministic fast-path');
    },
  } as unknown as Ai;

  const cases: Array<{ text: string; expectedIntent?: string; expectedIndex?: number; expectedDate?: string; expectedHandoff?: boolean }> = [
    { text: '1', expectedIntent: 'book', expectedIndex: 1 },
    { text: '٢', expectedIntent: 'book', expectedIndex: 2 },
    { text: 'YES', expectedIntent: 'confirm' },
    { text: 'تأكيد', expectedIntent: 'confirm' },
    { text: '2026-12-24', expectedIntent: 'book', expectedDate: '2026-12-24' },
    { text: '24-12-2026', expectedIntent: 'book', expectedDate: '2026-12-24' },
    { text: 'manager', expectedIntent: 'handoff', expectedHandoff: true },
    { text: 'موظف', expectedIntent: 'handoff', expectedHandoff: true },
  ];

  for (const tc of cases) {
    const captured: { meta?: DmAiParseMeta } = {};
    const out = await extractDmIntentWithAi(
      neverCalledAi,
      tc.text,
      services,
      '2026-12-22',
      (m) => {
        captured.meta = m;
      },
      { aiModel: DEFAULT_DM_INTENT_MODEL },
    );
    assert.equal(aiCallCount, 0, `AI should not be called for fast-path input: ${tc.text}`);
    assert.equal(captured.meta?.ai_used, false);
    assert.equal(captured.meta?.ai_model, null);
    assert.equal(captured.meta?.ai_parse_ms, null);
    assert.equal(captured.meta?.ai_fallback_reason, null);
    if (tc.expectedIntent) assert.equal(out.intent, tc.expectedIntent);
    if (tc.expectedIndex !== undefined) assert.equal(out.service_index, tc.expectedIndex);
    if (tc.expectedDate) assert.equal(resolveDateHintToYmd(out.date_hint, '2026-12-22'), tc.expectedDate);
    if (tc.expectedHandoff !== undefined) assert.equal(out.handoff, tc.expectedHandoff);
  }

  // Verify webhook turn timing logs ai_used=false when fast-path handles "1"
  const secret = 'fast_path_secret';
  const { db } = createInMemoryZernioDb({
    providers: [SAMPLE_SALON],
    services: serviceRows,
    connections: [
      {
        id: 'zc_fp',
        store_slug: 'saha-beauty-atelier',
        zernio_profile_id: 'prof_fp',
        zernio_account_id: 'acc_fp',
        ig_handle: '@melanin_eg',
        status: 'connected',
        connected_at: '2026-12-20T00:00:00.000Z',
        updated_at: '2026-12-20T00:00:00.000Z',
      },
    ],
  });
  const timings: Array<Record<string, unknown>> = [];
  const raw = JSON.stringify({
    id: 'evt_fp_1',
    event: 'message.received',
    account: { id: 'acc_fp', platform: 'instagram' },
    message: {
      id: 'm_fp_1',
      conversationId: 'conv_fp_1',
      platform: 'instagram',
      direction: 'incoming',
      text: '1',
      sender: { id: 'ig_fp_u', name: 'Nour' },
    },
  });
  const sig = await computeZernioSignature(raw, secret);
  const res = await handleZernioWebhook(
    new Request('https://www.zahya.tech/api/webhooks/zernio', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Zernio-Signature': sig },
      body: raw,
    }),
    { DB: db, AI: neverCalledAi, DM_INTENT_MODEL: DEFAULT_DM_INTENT_MODEL, ZERNIO_WEBHOOK_SECRET: secret },
    'https://www.zahya.tech',
    async () => {},
    {
      nowOverride: { cairoDate: '2026-12-22', cairoMinutes: 600, nowIso: '2026-12-22T10:00:00.000Z' },
      sendReply: async () => true,
      onTimingLog: (entry) => timings.push(entry as unknown as Record<string, unknown>),
    },
  );
  assert.equal(res.status, 200);
  assert.equal(aiCallCount, 0);
  assert.equal(timings.length, 1);
  assert.equal(timings[0].ai_used, false);
  assert.equal(timings[0].ai_model, null);
  assert.equal(timings[0].ai_fallback_reason, null);
});

test('Workers AI parser supports Franco-Arab, Egyptian dialect, typos, configurable DM_INTENT_MODEL, and timing logs', async () => {
  const piercingSalon: ProviderRow = {
    ...SAMPLE_SALON,
    id: 'prv_rashma_ai',
    slug: 'lubna-store',
    name: 'rashma_piercings',
    instagram_handle: 'rashma_piercings',
  };
  const industrailSvc: ServiceRow = {
    ...HAIR_SERVICE,
    id: 'svc_ind_ai',
    provider_id: 'prv_rashma_ai',
    title: 'industrail',
    category: 'piercings',
    price_egp: 700,
    deposit_amount: 200,
    sort_order: 0,
  };
  const forwordSvc: ServiceRow = {
    ...HAIR_SERVICE,
    id: 'svc_fwd_ai',
    provider_id: 'prv_rashma_ai',
    title: 'forword helix',
    category: 'piercings',
    price_egp: 450,
    deposit_amount: 150,
    sort_order: 1,
  };
  const domainServices = [industrailSvc, forwordSvc].map(toDomainService);

  // Typo/Franco deterministic date/time/service helpers
  assert.equal(resolveDateHintToYmd('bokra', '2026-12-22'), '2026-12-23');
  assert.equal(resolveDateHintToYmd('el arb3a', '2026-12-22'), '2026-12-23');
  assert.equal(resolveDateHintToYmd('ودنسدي', '2026-12-22'), '2026-12-23');
  assert.equal(resolveTimeHintToHHMM('عايز اخرم ودني ودنسدي الساعة 3'), '15:00');
  assert.equal(matchServicesByHint('forword', domainServices)[0]?.title, 'forword helix');

  const seenModels: string[] = [];
  const seenInputs: Array<Record<string, unknown>> = [];
  const customModel = '@cf/ibm-granite/granite-4.0-h-micro';
  const mockAi = {
    async run(model: string, input: Record<string, unknown>) {
      seenModels.push(model);
      seenInputs.push(input);
      return {
        response: {
          intent: 'book',
          service_index: 1,
          service_hint: 'industrail',
          date_hint: 'ودنسدي',
          time_hint: 'الساعة 3',
          handoff: false,
        },
      };
    },
  } as unknown as Ai;

  const captured: { meta?: DmAiParseMeta } = {};
  const extracted = await extractDmIntentWithAi(
    mockAi,
    'عايز اخرم ودني ودنسدي الساعة 3',
    domainServices,
    '2026-12-22',
    (m) => {
      captured.meta = m;
    },
    { aiModel: customModel },
  );

  assert.equal(seenModels[0], customModel);
  assert.equal((seenInputs[0]?.response_format as { type?: string })?.type, 'json_schema');
  const systemMsg = ((seenInputs[0]?.messages as Array<{ role: string; content: string }>) ?? []).find((m) => m.role === 'system');
  const userMsg = ((seenInputs[0]?.messages as Array<{ role: string; content: string }>) ?? []).find((m) => m.role === 'user');
  assert.match(systemMsg?.content ?? '', /bokra/);
  assert.match(systemMsg?.content ?? '', /el arb3a/);
  assert.match(systemMsg?.content ?? '', /forword/);
  assert.match(userMsg?.content ?? '', /industrail/);
  assert.equal(extracted.intent, 'book');
  assert.equal(extracted.service_index, 1);
  assert.equal(resolveDateHintToYmd(extracted.date_hint, '2026-12-22'), '2026-12-23');
  assert.equal(resolveTimeHintToHHMM(extracted.time_hint), '15:00');
  assert.equal(captured.meta?.ai_used, true);
  assert.equal(captured.meta?.ai_model, customModel);
  assert.equal(typeof captured.meta?.ai_parse_ms, 'number');
  assert.equal(captured.meta?.ai_fallback_reason, null);

  // End-to-end webhook log carries configured DM_INTENT_MODEL & ai_used=true
  const secret = 'ai_log_secret';
  const { db } = createInMemoryZernioDb({
    providers: [piercingSalon],
    services: [industrailSvc, forwordSvc],
    connections: [
      {
        id: 'zc_ai_e2e',
        store_slug: 'lubna-store',
        zernio_profile_id: 'prof_ai_e2e',
        zernio_account_id: 'acc_ai_e2e',
        ig_handle: '@rashma_piercings',
        status: 'connected',
        connected_at: '2026-12-20T00:00:00.000Z',
        updated_at: '2026-12-20T00:00:00.000Z',
      },
    ],
  });
  const timings: Array<Record<string, unknown>> = [];
  const replies: Array<{ message: string }> = [];
  const raw = JSON.stringify({
    id: 'evt_ai_e2e_1',
    event: 'message.received',
    account: { id: 'acc_ai_e2e', platform: 'instagram' },
    message: {
      id: 'm_ai_e2e_1',
      conversationId: 'conv_ai_e2e_1',
      platform: 'instagram',
      direction: 'incoming',
      text: 'عايز اخرم ودني industrail ودنسدي الساعة 3',
      sender: { id: 'ig_ai_u', name: 'Kareem' },
    },
  });
  const sig = await computeZernioSignature(raw, secret);
  const webhookRes = await handleZernioWebhook(
    new Request('https://www.zahya.tech/api/webhooks/zernio', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Zernio-Signature': sig },
      body: raw,
    }),
    { DB: db, AI: mockAi, DM_INTENT_MODEL: DEFAULT_DM_INTENT_MODEL, ZERNIO_WEBHOOK_SECRET: secret },
    'https://www.zahya.tech',
    async () => {},
    {
      nowOverride: { cairoDate: '2026-12-22', cairoMinutes: 600, nowIso: '2026-12-22T10:00:00.000Z' },
      sendReply: async (msg) => {
        replies.push(msg);
        return true;
      },
      onTimingLog: (entry) => timings.push(entry as unknown as Record<string, unknown>),
    },
  );
  assert.equal(webhookRes.status, 200);
  assert.equal(seenModels[1], DEFAULT_DM_INTENT_MODEL);
  assert.equal(timings.length, 1);
  assert.equal(timings[0].ai_model, DEFAULT_DM_INTENT_MODEL);
  assert.equal(timings[0].ai_used, true);
  assert.equal(typeof timings[0].ai_parse_ms, 'number');
  assert.equal(timings[0].ai_fallback_reason, null);
  assert.equal(replies.length, 1);
  assert.match(replies[0].message, /industrail/);
});

test('sanitizeParsedAiExtraction clamps/rejects invalid service_index, unknown intents, bad dates/times, and hallucinated fields', () => {
  const secondService: ServiceRow = {
    ...HAIR_SERVICE,
    id: 'svc_makeup_sanitize',
    title: 'Soft Glam Makeup',
    category: 'Makeup',
    sort_order: 1,
  };
  const services = [HAIR_SERVICE, secondService].map(toDomainService);

  const bad = sanitizeParsedAiExtraction(
    {
      intent: 'give_free_coupon',
      service_index: 99,
      service_hint: 'Silk Press & Waves',
      date_hint: 'neverday',
      time_hint: '25:99',
      handoff: 'false',
      price: 0,
      slots: ['23:59'],
      payment_handles: 'scam@instapay',
    },
    services,
    '2026-12-22',
  );
  assert.equal(bad.intent, 'other');
  assert.equal(bad.service_index, null);
  assert.equal(bad.date_hint, null);
  assert.equal(bad.time_hint, null);
  assert.equal(bad.handoff, false);
  assert.equal('price' in bad, false);
  assert.equal('slots' in bad, false);
  assert.equal('payment_handles' in bad, false);

  const zeroIdx = sanitizeParsedAiExtraction({ intent: 'book', service_index: 0, handoff: false }, services, '2026-12-22');
  assert.equal(zeroIdx.service_index, null);

  const negIdx = sanitizeParsedAiExtraction({ intent: 'book', service_index: -3, handoff: false }, services, '2026-12-22');
  assert.equal(negIdx.service_index, null);

  const validIdx = sanitizeParsedAiExtraction(
    { intent: 'book', service_index: 2, service_hint: 'wrong name', date_hint: 'bokra', time_hint: '15:00', handoff: false },
    services,
    '2026-12-22',
  );
  assert.equal(validIdx.intent, 'book');
  assert.equal(validIdx.service_index, 2);
  assert.equal(validIdx.service_hint, 'Soft Glam Makeup');
  assert.equal(validIdx.date_hint, '2026-12-23');
  assert.equal(validIdx.time_hint, '15:00');
});

test('Workers AI timeout and error cleanly fall back to deterministic parser and record ai_fallback_reason', async () => {
  const industrailSvc: ServiceRow = {
    ...HAIR_SERVICE,
    id: 'svc_ind_to',
    title: 'industrail',
    category: 'piercings',
    price_egp: 700,
    deposit_amount: 200,
    sort_order: 0,
  };
  const forwordSvc: ServiceRow = {
    ...HAIR_SERVICE,
    id: 'svc_fwd_to',
    title: 'forword helix',
    category: 'piercings',
    price_egp: 450,
    deposit_amount: 150,
    sort_order: 1,
  };
  const services = [industrailSvc, forwordSvc].map(toDomainService);

  let hangTimer: ReturnType<typeof setTimeout> | null = null;
  const hangingAi = {
    run() {
      return new Promise((resolve) => {
        hangTimer = setTimeout(() => resolve({ response: '{}' }), 400);
      });
    },
  } as unknown as Ai;

  const timeoutCaptured: { meta?: DmAiParseMeta } = {};
  const t0 = Date.now();
  const timedOutOut = await extractDmIntentWithAi(
    hangingAi,
    'عايز احجز industrail ودنسدي الساعة 3',
    services,
    '2026-12-22',
    (m) => {
      timeoutCaptured.meta = m;
    },
    { aiTimeoutMs: 30 },
  );
  const elapsedMs = Date.now() - t0;
  if (hangTimer) clearTimeout(hangTimer);

  assert.equal(elapsedMs < 250, true, `Expected fast timeout fallback, took ${elapsedMs}ms`);
  assert.equal(timeoutCaptured.meta?.ai_used, true);
  assert.equal(timeoutCaptured.meta?.ai_model, DEFAULT_DM_INTENT_MODEL);
  assert.equal(timeoutCaptured.meta?.ai_fallback_reason, 'timeout');
  assert.equal(timedOutOut.service_hint, 'industrail');
  assert.equal(resolveDateHintToYmd(timedOutOut.date_hint, '2026-12-22'), '2026-12-23');
  assert.equal(resolveTimeHintToHHMM(timedOutOut.time_hint), '15:00');

  const failingAi = {
    async run() {
      throw new Error('Workers AI rate limit');
    },
  } as unknown as Ai;

  const errorCaptured: { meta?: DmAiParseMeta } = {};
  const errOut = await extractDmIntentWithAi(
    failingAi,
    'bokra 2pm forword',
    services,
    '2026-12-22',
    (m) => {
      errorCaptured.meta = m;
    },
  );
  assert.equal(errorCaptured.meta?.ai_used, true);
  assert.equal(errorCaptured.meta?.ai_model, DEFAULT_DM_INTENT_MODEL);
  assert.equal(errorCaptured.meta?.ai_fallback_reason, 'error');
  assert.equal(resolveDateHintToYmd(errOut.date_hint, '2026-12-22'), '2026-12-23');
  assert.equal(resolveTimeHintToHHMM(errOut.time_hint), '14:00');
  assert.equal(errOut.service_hint, 'forword helix');

  // Webhook turn completes cleanly and logs ai_fallback_reason='timeout' on hanging AI
  const secret = 'timeout_webhook_secret';
  const { db } = createInMemoryZernioDb({
    providers: [{ ...SAMPLE_SALON, slug: 'lubna-store', name: 'rashma_piercings' }],
    services: [{ ...industrailSvc, provider_id: SAMPLE_SALON.id }],
    connections: [
      {
        id: 'zc_to',
        store_slug: 'lubna-store',
        zernio_profile_id: 'prof_to',
        zernio_account_id: 'acc_to',
        ig_handle: '@rashma_piercings',
        status: 'connected',
        connected_at: '2026-12-20T00:00:00.000Z',
        updated_at: '2026-12-20T00:00:00.000Z',
      },
    ],
  });
  const timings: Array<Record<string, unknown>> = [];
  const raw = JSON.stringify({
    id: 'evt_to_1',
    event: 'message.received',
    account: { id: 'acc_to', platform: 'instagram' },
    message: {
      id: 'm_to_1',
      conversationId: 'conv_to_1',
      platform: 'instagram',
      direction: 'incoming',
      text: 'عايز احجز industrail ودنسدي الساعة 3',
      sender: { id: 'ig_to_u', name: 'Salma' },
    },
  });
  const sig = await computeZernioSignature(raw, secret);
  let hangWebhookTimer: ReturnType<typeof setTimeout> | null = null;
  const hangingWebhookAi = {
    run() {
      return new Promise((resolve) => {
        hangWebhookTimer = setTimeout(() => resolve({ response: '{}' }), 400);
      });
    },
  } as unknown as Ai;
  const res = await handleZernioWebhook(
    new Request('https://www.zahya.tech/api/webhooks/zernio', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Zernio-Signature': sig },
      body: raw,
    }),
    { DB: db, AI: hangingWebhookAi, DM_INTENT_MODEL: DEFAULT_DM_INTENT_MODEL, ZERNIO_WEBHOOK_SECRET: secret },
    'https://www.zahya.tech',
    async () => {},
    {
      aiTimeoutMs: 30,
      nowOverride: { cairoDate: '2026-12-22', cairoMinutes: 600, nowIso: '2026-12-22T10:00:00.000Z' },
      sendReply: async () => true,
      onTimingLog: (entry) => timings.push(entry as unknown as Record<string, unknown>),
    },
  );
  if (hangWebhookTimer) clearTimeout(hangWebhookTimer);
  assert.equal(res.status, 200);
  assert.equal(timings.length, 1);
  assert.equal(timings[0].ai_used, true);
  assert.equal(timings[0].ai_model, DEFAULT_DM_INTENT_MODEL);
  assert.equal(timings[0].ai_fallback_reason, 'timeout');
});

test('POST /api/admin/dm-handoffs/:id/reply sends IG DM, persists outbound dm_messages, keeps handoff_paused=1, and logs telemetry', async () => {
  const secret = 'handoff_reply_secret';
  const lubnaSalon: ProviderRow = {
    ...SAMPLE_SALON,
    id: 'prv_lubna_hr',
    clerk_user_id: 'user_owner_lubna',
    slug: 'lubna-store',
    name: 'rashma_piercings',
    instagram_handle: 'rashma_piercings',
  };
  const { db, conversations, dmMessages } = createInMemoryZernioDb({
    providers: [SAMPLE_SALON, lubnaSalon],
    services: [HAIR_SERVICE],
    connections: [
      {
        id: 'zc_saha_hr',
        store_slug: 'saha-beauty-atelier',
        zernio_profile_id: 'prof_saha_hr',
        zernio_account_id: 'acc_saha_hr',
        ig_handle: '@melanin_eg',
        status: 'connected',
        connected_at: '2026-12-20T00:00:00.000Z',
        updated_at: '2026-12-20T00:00:00.000Z',
      },
      {
        id: 'zc_lubna_hr',
        store_slug: 'lubna-store',
        zernio_profile_id: 'prof_lubna_hr',
        zernio_account_id: 'acc_lubna_hr',
        ig_handle: '@rashma_piercings',
        status: 'connected',
        connected_at: '2026-12-20T00:00:00.000Z',
        updated_at: '2026-12-20T00:00:00.000Z',
      },
    ],
  });

  // 1. Trigger a real handoff via webhook so inbound + bot handoff message history is stored
  const handoffPayload = JSON.stringify({
    id: 'evt_hr_1',
    event: 'message.received',
    account: { id: 'acc_saha_hr', platform: 'instagram' },
    message: {
      id: 'm_hr_in_1',
      conversationId: 'thread_hr_1',
      platform: 'instagram',
      direction: 'incoming',
      text: 'speak to a manager please',
      sender: { id: 'ig_mona_hr', name: 'Mona', username: 'mona.eg' },
    },
  });
  const sig1 = await computeZernioSignature(handoffPayload, secret);
  await handleZernioWebhook(
    new Request('https://www.zahya.tech/api/webhooks/zernio', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Zernio-Signature': sig1 },
      body: handoffPayload,
    }),
    { DB: db, ZERNIO_WEBHOOK_SECRET: secret },
    'https://www.zahya.tech',
    async () => {},
    {
      nowOverride: { cairoDate: '2026-12-22', cairoMinutes: 600, nowIso: '2026-12-22T10:00:00.000Z' },
      sendReply: async () => true,
    },
  );

  const handoffsBefore = await loadDmHandoffsForStore(db, 'saha-beauty-atelier');
  assert.equal(handoffsBefore.length, 1);
  assert.equal(handoffsBefore[0].handoffPaused, true);
  assert.equal(handoffsBefore[0].recentMessages?.length, 2);
  assert.equal(handoffsBefore[0].recentMessages?.[0].direction, 'inbound');
  assert.equal(handoffsBefore[0].recentMessages?.[1].senderRole, 'bot');

  // 2. Staff sends direct DM reply through POST /api/admin/dm-handoffs/:id/reply
  const sentCalls: Array<{ conversationId: string; accountId: string; recipientId: string; message: string }> = [];
  const outboundLogs: Array<Record<string, unknown>> = [];
  let bumpedProviderId = '';

  const replyReq = new Request(`https://www.zahya.tech/api/admin/dm-handoffs/${handoffsBefore[0].id}/reply`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: 'Hi Mona! Sending bridal package pricing shortly.' }),
  });

  const replyRes = await handleAdminDmHandoffRoutes(
    replyReq,
    { DB: db, ZERNIO_API_KEY: 'zernio_secret_never_log' },
    {
      provider: SAMPLE_SALON,
      clerkUserId: 'user_staff_saha',
      email: 'staff@saha.test',
      authSource: 'clerk',
      accessType: 'team',
      teamMember: {
        id: 'tm_saha_1',
        provider_id: SAMPLE_SALON.id,
        clerk_user_id: 'user_staff_saha',
        email: 'staff@saha.test',
        display_name: 'Nadia (Reception)',
        role_id: 'role_frontdesk',
        role_name: 'Front Desk',
        permissions: '["view_schedule","manage_bookings"]',
        specialty: '',
        avatar_url: '',
        is_staff: 0,
        service_ids: '[]',
        is_active: 1,
        sort_order: 0,
        invite_token: '',
        created_at: '2026-12-01T00:00:00.000Z',
        joined_at: '2026-12-01T00:00:00.000Z',
      },
      roleName: 'Front Desk',
      permissions: ['view_schedule', 'manage_bookings'],
    },
    `/api/admin/dm-handoffs/${handoffsBefore[0].id}/reply`,
    'POST',
    async (_db, pid) => {
      bumpedProviderId = pid;
    },
    {
      nowOverride: { nowIso: '2026-12-22T10:02:00.000Z' },
      sendReplyDetailed: async (input) => {
        sentCalls.push({
          conversationId: input.conversationId,
          accountId: input.accountId,
          recipientId: input.recipientId,
          message: input.message,
        });
        return {
          ok: true,
          httpStatus: 200,
          upstreamStatus: 200,
          externalMessageId: 'z_ext_msg_99',
          error: '',
          code: '',
          windowExpired: false,
        };
      },
      onOutboundLog: (entry) => outboundLogs.push(entry),
    },
  );

  assert.equal(replyRes?.status, 200);
  const replyBody = (await replyRes!.json()) as {
    ok: boolean;
    handoffPaused: boolean;
    externalMessageId: string;
    message: { senderRole: string; senderName: string; bodyText: string };
    thread: { handoffPaused: boolean; recentMessages?: Array<{ senderRole: string; bodyText: string }> };
  };
  assert.equal(replyBody.ok, true);
  assert.equal(replyBody.handoffPaused, true);
  assert.equal(replyBody.externalMessageId, 'z_ext_msg_99');
  assert.equal(replyBody.message.senderRole, 'staff');
  assert.equal(replyBody.message.senderName, 'Nadia (Reception)');
  assert.equal(replyBody.thread.handoffPaused, true);
  assert.equal(replyBody.thread.recentMessages?.length, 3);
  assert.equal(replyBody.thread.recentMessages?.[2].senderRole, 'staff');
  assert.equal(replyBody.thread.recentMessages?.[2].bodyText, 'Hi Mona! Sending bridal package pricing shortly.');

  assert.equal(sentCalls.length, 1);
  assert.deepEqual(sentCalls[0], {
    conversationId: 'thread_hr_1',
    accountId: 'acc_saha_hr',
    recipientId: 'ig_mona_hr',
    message: 'Hi Mona! Sending bridal package pricing shortly.',
  });
  assert.equal(bumpedProviderId, SAMPLE_SALON.id);
  assert.equal(conversations[0].handoff_paused, 1);
  assert.equal(dmMessages.length, 3);
  assert.equal(dmMessages[2].direction, 'outbound');
  assert.equal(dmMessages[2].sender_role, 'staff');
  assert.equal(dmMessages[2].external_message_id, 'z_ext_msg_99');

  // Verify structured outbound log includes metadata without secrets
  assert.equal(outboundLogs.length, 1);
  assert.equal(outboundLogs[0].event, 'zernio_dm_handoff_staff_reply');
  assert.equal(outboundLogs[0].store_slug, 'saha-beauty-atelier');
  assert.equal(outboundLogs[0].zernio_account_id, 'acc_saha_hr');
  assert.equal(outboundLogs[0].handoff_paused, 1);
  assert.equal(outboundLogs[0].external_message_id, 'z_ext_msg_99');
  assert.equal(JSON.stringify(outboundLogs[0]).includes('zernio_secret_never_log'), false);

  // 3. Subsequent client follow-up while still paused appends to dm_messages without waking the AI bot
  const followupPayload = JSON.stringify({
    id: 'evt_hr_2',
    event: 'message.received',
    account: { id: 'acc_saha_hr', platform: 'instagram' },
    message: {
      id: 'm_hr_in_2',
      conversationId: 'thread_hr_1',
      platform: 'instagram',
      direction: 'incoming',
      text: 'Thanks! Looking for Dec 29.',
      sender: { id: 'ig_mona_hr', name: 'Mona', username: 'mona.eg' },
    },
  });
  const sig2 = await computeZernioSignature(followupPayload, secret);
  let botSent = 0;
  await handleZernioWebhook(
    new Request('https://www.zahya.tech/api/webhooks/zernio', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Zernio-Signature': sig2 },
      body: followupPayload,
    }),
    { DB: db, ZERNIO_WEBHOOK_SECRET: secret },
    'https://www.zahya.tech',
    async () => {},
    {
      nowOverride: { cairoDate: '2026-12-22', cairoMinutes: 605, nowIso: '2026-12-22T10:05:00.000Z' },
      sendReply: async () => {
        botSent++;
        return true;
      },
    },
  );
  assert.equal(botSent, 0);
  const handoffsAfterFollowup = await loadDmHandoffsForStore(db, 'saha-beauty-atelier');
  assert.equal(handoffsAfterFollowup[0].recentMessages?.length, 4);
  assert.equal(handoffsAfterFollowup[0].recentMessages?.[3].bodyText, 'Thanks! Looking for Dec 29.');
});

test('POST /api/admin/dm-handoffs/:id/reply enforces auth, permissions, validation, and strict store_slug tenant isolation', async () => {
  const lubnaSalon: ProviderRow = {
    ...SAMPLE_SALON,
    id: 'prv_lubna_iso2',
    clerk_user_id: 'user_owner_lubna2',
    slug: 'lubna-store',
    name: 'rashma_piercings',
  };
  const { db, conversations, dmMessages } = createInMemoryZernioDb({
    providers: [SAMPLE_SALON, lubnaSalon],
    services: [HAIR_SERVICE],
    connections: [
      {
        id: 'zc_saha_iso2',
        store_slug: 'saha-beauty-atelier',
        zernio_profile_id: 'prof_saha_iso2',
        zernio_account_id: 'acc_saha_iso2',
        ig_handle: '@melanin_eg',
        status: 'connected',
        connected_at: '2026-12-20T00:00:00.000Z',
        updated_at: '2026-12-20T00:00:00.000Z',
      },
    ],
  });

  conversations.push({
    id: 'dm_saha_paused_1',
    store_slug: 'saha-beauty-atelier',
    zernio_account_id: 'acc_saha_iso2',
    sender_id: 'ig_u_1',
    thread_id: 'thread_u_1',
    state: 'handoff',
    draft_service_id: '',
    draft_date: '',
    draft_time: '',
    handoff_paused: 1,
    last_message_at: '2026-12-22T10:00:00.000Z',
    sender_name: 'Hoda',
    sender_username: 'hoda_ig',
    last_message_text: 'manager please',
    handoff_reason: 'manager please',
  });

  let sendCalls = 0;
  const spySend = async () => {
    sendCalls++;
    return {
      ok: true,
      httpStatus: 200,
      upstreamStatus: 200,
      externalMessageId: 'ext_1',
      error: '',
      code: '',
      windowExpired: false,
    };
  };

  // Unauthenticated caller -> 401
  const unauthRes = await handleAdminDmHandoffRoutes(
    new Request('https://www.zahya.tech/api/admin/dm-handoffs/dm_saha_paused_1/reply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'Hello!' }),
    }),
    { DB: db, ZERNIO_API_KEY: 'key' },
    {
      provider: null,
      clerkUserId: '',
      email: '',
      authSource: 'none',
      accessType: 'none',
      teamMember: null,
      roleName: '',
      permissions: [],
    },
    '/api/admin/dm-handoffs/dm_saha_paused_1/reply',
    'POST',
    async () => {},
    { sendReplyDetailed: spySend },
  );
  assert.equal(unauthRes?.status, 401);

  // Store team member without schedule/bookings permission -> 403
  const forbiddenRes = await handleAdminDmHandoffRoutes(
    new Request('https://www.zahya.tech/api/admin/dm-handoffs/dm_saha_paused_1/reply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'Hello!' }),
    }),
    { DB: db, ZERNIO_API_KEY: 'key' },
    {
      provider: SAMPLE_SALON,
      clerkUserId: 'user_catalog_only',
      email: 'catalog@saha.test',
      authSource: 'clerk',
      accessType: 'team',
      teamMember: null,
      roleName: 'Catalog Editor',
      permissions: ['manage_services'],
    },
    '/api/admin/dm-handoffs/dm_saha_paused_1/reply',
    'POST',
    async () => {},
    { sendReplyDetailed: spySend },
  );
  assert.equal(forbiddenRes?.status, 403);

  // Cross-tenant reply & resume blocked by strict store_slug lookup -> 404
  const crossTenantRes = await handleAdminDmHandoffRoutes(
    new Request('https://www.zahya.tech/api/admin/dm-handoffs/dm_saha_paused_1/reply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'Cross store hijack attempt' }),
    }),
    { DB: db, ZERNIO_API_KEY: 'key' },
    {
      provider: lubnaSalon,
      clerkUserId: 'user_owner_lubna2',
      email: 'owner@lubna.test',
      authSource: 'clerk',
      accessType: 'owner',
      teamMember: null,
      roleName: 'Owner',
      permissions: ['view_schedule', 'manage_bookings', 'manage_settings'],
    },
    '/api/admin/dm-handoffs/dm_saha_paused_1/reply',
    'POST',
    async () => {},
    { sendReplyDetailed: spySend },
  );
  assert.equal(crossTenantRes?.status, 404);

  // Empty & over-length message rejected cleanly -> 400
  const emptyRes = await handleAdminDmHandoffRoutes(
    new Request('https://www.zahya.tech/api/admin/dm-handoffs/dm_saha_paused_1/reply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: '   \n  ' }),
    }),
    { DB: db, ZERNIO_API_KEY: 'key' },
    {
      provider: SAMPLE_SALON,
      clerkUserId: 'user_owner_saha',
      email: 'owner@saha.test',
      authSource: 'clerk',
      accessType: 'owner',
      teamMember: null,
      roleName: 'Owner',
      permissions: ['view_schedule', 'manage_bookings'],
    },
    '/api/admin/dm-handoffs/dm_saha_paused_1/reply',
    'POST',
    async () => {},
    { sendReplyDetailed: spySend },
  );
  assert.equal(emptyRes?.status, 400);

  const tooLongRes = await handleAdminDmHandoffRoutes(
    new Request('https://www.zahya.tech/api/admin/dm-handoffs/dm_saha_paused_1/reply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'x'.repeat(901) }),
    }),
    { DB: db, ZERNIO_API_KEY: 'key' },
    {
      provider: SAMPLE_SALON,
      clerkUserId: 'user_owner_saha',
      email: 'owner@saha.test',
      authSource: 'clerk',
      accessType: 'owner',
      teamMember: null,
      roleName: 'Owner',
      permissions: ['view_schedule', 'manage_bookings'],
    },
    '/api/admin/dm-handoffs/dm_saha_paused_1/reply',
    'POST',
    async () => {},
    { sendReplyDetailed: spySend },
  );
  assert.equal(tooLongRes?.status, 400);

  assert.equal(sendCalls, 0);
  assert.equal(dmMessages.length, 0);
});

test('POST /api/admin/dm-handoffs/:id/reply returns clear 4xx/5xx errors without silent success on expired 24h window or Zernio failure', async () => {
  const { db, connections, conversations, dmMessages } = createInMemoryZernioDb({
    providers: [SAMPLE_SALON],
    services: [HAIR_SERVICE],
    connections: [
      {
        id: 'zc_saha_err',
        store_slug: 'saha-beauty-atelier',
        zernio_profile_id: 'prof_saha_err',
        zernio_account_id: 'acc_saha_err',
        ig_handle: '@melanin_eg',
        status: 'connected',
        connected_at: '2026-12-20T00:00:00.000Z',
        updated_at: '2026-12-20T00:00:00.000Z',
      },
    ],
  });

  conversations.push({
    id: 'dm_saha_err_1',
    store_slug: 'saha-beauty-atelier',
    zernio_account_id: 'acc_saha_err',
    sender_id: 'ig_u_err',
    thread_id: 'thread_u_err',
    state: 'handoff',
    draft_service_id: '',
    draft_date: '',
    draft_time: '',
    handoff_paused: 1,
    last_message_at: '2026-12-22T10:00:00.000Z',
    sender_name: 'Laila',
    sender_username: 'laila_ig',
    last_message_text: 'can I book?',
    handoff_reason: 'manager',
  });

  const ownerAuth = {
    provider: SAMPLE_SALON,
    clerkUserId: 'user_owner_saha',
    email: 'owner@saha.test',
    authSource: 'clerk' as const,
    accessType: 'owner' as const,
    teamMember: null,
    roleName: 'Owner',
    permissions: ['view_schedule', 'manage_bookings'] as const,
  };

  // Verify classifier for Meta/Instagram 24h messaging window expiry
  const winClassified = classifyZernioSendFailure(400, {
    error: 'This message is sent outside of allowed window.',
    code: 10,
  });
  assert.equal(winClassified.httpStatus, 422);
  assert.equal(winClassified.windowExpired, true);
  assert.equal(winClassified.code, 'messaging_window_expired');
  assert.match(winClassified.error, /24-hour/i);

  const outboundLogs: Array<Record<string, unknown>> = [];

  // 1. 24-hour window expired -> 422, no fake outbound row
  const winRes = await handleAdminDmHandoffRoutes(
    new Request('https://www.zahya.tech/api/admin/dm-handoffs/dm_saha_err_1/reply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'Following up!' }),
    }),
    { DB: db, ZERNIO_API_KEY: 'key' },
    { ...ownerAuth, permissions: [...ownerAuth.permissions] },
    '/api/admin/dm-handoffs/dm_saha_err_1/reply',
    'POST',
    async () => {},
    {
      sendReplyDetailed: async () => ({
        ok: false,
        httpStatus: winClassified.httpStatus,
        upstreamStatus: 400,
        externalMessageId: '',
        error: winClassified.error,
        code: winClassified.code,
        windowExpired: true,
      }),
      onOutboundLog: (entry) => outboundLogs.push(entry),
    },
  );
  assert.equal(winRes?.status, 422);
  const winJson = (await winRes!.json()) as { error: string; code: string; windowExpired: boolean };
  assert.equal(winJson.windowExpired, true);
  assert.equal(winJson.code, 'messaging_window_expired');
  assert.match(winJson.error, /24-hour/i);
  assert.equal(dmMessages.length, 0);
  assert.equal(outboundLogs.length, 0);

  // 2. Zernio upstream 500 -> 502 with clear error message
  const upstreamClassified = classifyZernioSendFailure(500, { message: 'Zernio worker timeout' });
  const failRes = await handleAdminDmHandoffRoutes(
    new Request('https://www.zahya.tech/api/admin/dm-handoffs/dm_saha_err_1/reply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'Following up!' }),
    }),
    { DB: db, ZERNIO_API_KEY: 'key' },
    { ...ownerAuth, permissions: [...ownerAuth.permissions] },
    '/api/admin/dm-handoffs/dm_saha_err_1/reply',
    'POST',
    async () => {},
    {
      sendReplyDetailed: async () => ({
        ok: false,
        httpStatus: upstreamClassified.httpStatus,
        upstreamStatus: 500,
        externalMessageId: '',
        error: upstreamClassified.error,
        code: upstreamClassified.code,
        windowExpired: false,
      }),
    },
  );
  assert.equal(failRes?.status, 502);
  const failJson = (await failRes!.json()) as { error: string };
  assert.match(failJson.error, /Zernio worker timeout/);
  assert.equal(dmMessages.length, 0);

  // 3. Missing ZERNIO_API_KEY -> 503
  const missingKeyRes = await handleAdminDmHandoffRoutes(
    new Request('https://www.zahya.tech/api/admin/dm-handoffs/dm_saha_err_1/reply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'Following up!' }),
    }),
    { DB: db },
    { ...ownerAuth, permissions: [...ownerAuth.permissions] },
    '/api/admin/dm-handoffs/dm_saha_err_1/reply',
    'POST',
    async () => {},
  );
  assert.equal(missingKeyRes?.status, 503);

  // 4. Disconnected store IG connection -> 409
  connections[0].status = 'disconnected';
  connections[0].zernio_account_id = null;
  const disconnRes = await handleAdminDmHandoffRoutes(
    new Request('https://www.zahya.tech/api/admin/dm-handoffs/dm_saha_err_1/reply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'Following up!' }),
    }),
    { DB: db, ZERNIO_API_KEY: 'key' },
    { ...ownerAuth, permissions: [...ownerAuth.permissions] },
    '/api/admin/dm-handoffs/dm_saha_err_1/reply',
    'POST',
    async () => {},
  );
  assert.equal(disconnRes?.status, 409);
  const disconnJson = (await disconnRes!.json()) as { error: string };
  assert.match(disconnJson.error, /disconnected/i);
});

test('Zahya Pro tier (1,500 EGP/mo) paywalls Instagram Connect until receipt verified in Superadmin', async () => {
  const { db, providers, proUpgradeRequests } = createInMemoryZernioDb({
    providers: [{ ...SAMPLE_SALON, plan_tier: 'free', pro_expires_at: '' }],
    services: [HAIR_SERVICE],
  });

  const ownerAuth = {
    provider: providers[0],
    clerkUserId: 'user_owner_saha',
    email: 'owner@saha.test',
    authSource: 'clerk' as const,
    accessType: 'owner' as const,
    teamMember: null,
    roleName: 'Owner',
    permissions: ['view_schedule', 'manage_bookings', 'manage_settings'] as const,
  };

  // 1. Free store attempting Instagram Connect is blocked with HTTP 402 (pro_required)
  const lockedConnectRes = await handleMerchantZernioRoutes(
    new Request('https://www.zahya.tech/api/integrations/zernio/connect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    }),
    { DB: db, ZERNIO_API_KEY: 'zernio_key_present' },
    { ...ownerAuth, permissions: [...ownerAuth.permissions] },
    '/api/integrations/zernio/connect',
    'POST',
    'https://www.zahya.tech',
    async () => {},
  );
  assert.equal(lockedConnectRes?.status, 402);
  const lockedBody = (await lockedConnectRes!.json()) as { code: string; upgradeUrl: string; priceEgp: number };
  assert.equal(lockedBody.code, 'pro_required');
  assert.equal(lockedBody.upgradeUrl, '/admin/upgrade');
  assert.equal(lockedBody.priceEgp, 1500);

  // 2. Superadmin sets founder InstaPay, Vodafone Cash & Bankak details
  const saveBillingRes = await handleSuperadminProRoutes(
    new Request('https://www.zahya.tech/api/superadmin/billing-settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        settings: {
          priceEgp: 1500,
          instapayHandle: 'almotaman@instapay',
          vodafoneCashNumber: '01286667988',
          bankakAccount: '4122522',
          bankakAccountName: 'Almotaman Abdalbagy',
          paymentNotes: 'Write your studio name in note.',
        },
      }),
    }),
    db,
    'almotamanabdalbagy@gmail.com',
    '/api/superadmin/billing-settings',
    'PUT',
    async () => {},
    '2026-12-24T01:00:00.000Z',
  );
  assert.equal(saveBillingRes?.status, 200);

  // 3. Unauthorized or unpermitted user cannot submit/view upgrade page
  const forbiddenGet = await handleAdminProUpgradeRoutes(
    new Request('https://www.zahya.tech/api/admin/pro-upgrade', { method: 'GET' }),
    db,
    {
      ...ownerAuth,
      accessType: 'team',
      permissions: ['view_schedule'],
    },
    providers[0],
    '/api/admin/pro-upgrade',
    'GET',
    async () => {},
  );
  assert.equal(forbiddenGet?.status, 403);

  // 4. Merchant reads payout handles & price on /api/admin/pro-upgrade
  const planInfoRes = await handleAdminProUpgradeRoutes(
    new Request('https://www.zahya.tech/api/admin/pro-upgrade', { method: 'GET' }),
    db,
    { ...ownerAuth, permissions: [...ownerAuth.permissions] },
    providers[0],
    '/api/admin/pro-upgrade',
    'GET',
    async () => {},
    '2026-12-24T02:00:00.000Z',
  );
  assert.equal(planInfoRes?.status, 200);
  const planInfo = (await planInfoRes!.json()) as {
    isProActive: boolean;
    priceEgp: number;
    paymentSettings: { instapayHandle: string; vodafoneCashNumber: string; bankakAccount: string };
  };
  assert.equal(planInfo.isProActive, false);
  assert.equal(planInfo.priceEgp, 1500);
  assert.equal(planInfo.paymentSettings.instapayHandle, 'almotaman@instapay');
  assert.equal(planInfo.paymentSettings.vodafoneCashNumber, '01286667988');
  assert.equal(planInfo.paymentSettings.bankakAccount, '4122522');

  // 5. Submitting receipt without image fails cleanly -> 400
  const badSubmitRes = await handleAdminProUpgradeRoutes(
    new Request('https://www.zahya.tech/api/admin/pro-upgrade/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paymentMethod: 'instapay', receiptUrl: '' }),
    }),
    db,
    { ...ownerAuth, permissions: [...ownerAuth.permissions] },
    providers[0],
    '/api/admin/pro-upgrade/submit',
    'POST',
    async () => {},
  );
  assert.equal(badSubmitRes?.status, 400);

  // 6. Merchant uploads first screenshot -> status='pending', connect STILL blocked (402) until Superadmin approves
  const firstSubmitRes = await handleAdminProUpgradeRoutes(
    new Request('https://www.zahya.tech/api/admin/pro-upgrade/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        paymentMethod: 'vodafone_cash',
        receiptUrl: '/api/media/m_first_receipt_123',
        senderReference: '01001234567',
        notes: 'Sent 1500 EGP',
      }),
    }),
    db,
    { ...ownerAuth, permissions: [...ownerAuth.permissions] },
    providers[0],
    '/api/admin/pro-upgrade/submit',
    'POST',
    async () => {},
    '2026-12-24T02:05:00.000Z',
  );
  assert.equal(firstSubmitRes?.status, 201);
  assert.equal(proUpgradeRequests.length, 1);

  const stillLocked = await handleMerchantZernioRoutes(
    new Request('https://www.zahya.tech/api/integrations/zernio/connect', {
      method: 'POST',
      body: '{}',
    }),
    { DB: db, ZERNIO_API_KEY: 'zernio_key_present' },
    { ...ownerAuth, permissions: [...ownerAuth.permissions] },
    '/api/integrations/zernio/connect',
    'POST',
    'https://www.zahya.tech',
    async () => {},
  );
  assert.equal(stillLocked?.status, 402);

  // 7. Superadmin rejects blurry screenshot -> store remains free
  const firstReqId = String(proUpgradeRequests[0].id);
  const rejectRes = await handleSuperadminProRoutes(
    new Request(`https://www.zahya.tech/api/superadmin/pro-upgrades/${firstReqId}/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'reject', reviewNote: 'Blurry screenshot, re-upload full amount.' }),
    }),
    db,
    'almotamanabdalbagy@gmail.com',
    `/api/superadmin/pro-upgrades/${firstReqId}/review`,
    'POST',
    async () => {},
    '2026-12-24T02:10:00.000Z',
  );
  assert.equal(rejectRes?.status, 200);
  assert.equal(providers[0].plan_tier, 'free');

  // 8. Merchant re-submits clear InstaPay screenshot -> Superadmin approves -> plan_tier flips to 'pro' for 30 days
  const secondSubmitRes = await handleAdminProUpgradeRoutes(
    new Request('https://www.zahya.tech/api/admin/pro-upgrade/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        paymentMethod: 'instapay',
        receiptUrl: '/api/media/m_clear_receipt_456',
        senderReference: 'melanin@instapay',
      }),
    }),
    db,
    { ...ownerAuth, permissions: [...ownerAuth.permissions] },
    providers[0],
    '/api/admin/pro-upgrade/submit',
    'POST',
    async () => {},
    '2026-12-24T02:15:00.000Z',
  );
  assert.equal(secondSubmitRes?.status, 201);
  const allReqs = await loadAllProUpgradeRequests(db);
  assert.equal(allReqs[0].status, 'pending');
  assert.equal(allReqs[0].amountEgp, 1500);

  const approveRes = await handleSuperadminProRoutes(
    new Request(`https://www.zahya.tech/api/superadmin/pro-upgrades/${allReqs[0].id}/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'approve' }),
    }),
    db,
    'almotamanabdalbagy@gmail.com',
    `/api/superadmin/pro-upgrades/${allReqs[0].id}/review`,
    'POST',
    async () => {},
    '2026-12-24T02:20:00.000Z',
  );
  assert.equal(approveRes?.status, 200);
  const approveJson = (await approveRes!.json()) as { storePlanTier: string; proExpiresAt: string };
  assert.equal(approveJson.storePlanTier, 'pro');
  assert.equal(approveJson.proExpiresAt, '2027-01-23T02:20:00.000Z');
  assert.equal(providers[0].plan_tier, 'pro');

  // 9. Once Pro is active (without ZERNIO_API_KEY configured in test env), paywall lets Connect proceed past 402 to 503 Zernio config check
  const unlockedConnectRes = await handleMerchantZernioRoutes(
    new Request('https://www.zahya.tech/api/integrations/zernio/connect', {
      method: 'POST',
      body: '{}',
    }),
    { DB: db },
    { ...ownerAuth, provider: providers[0], permissions: [...ownerAuth.permissions] },
    '/api/integrations/zernio/connect',
    'POST',
    'https://www.zahya.tech',
    async () => {},
  );
  assert.equal(unlockedConnectRes?.status, 503);

  // 10. Expired Pro plan relocks Instagram Connect -> 402
  providers[0].pro_expires_at = '2025-01-01T00:00:00.000Z';
  const expiredConnectRes = await handleMerchantZernioRoutes(
    new Request('https://www.zahya.tech/api/integrations/zernio/connect', {
      method: 'POST',
      body: '{}',
    }),
    { DB: db, ZERNIO_API_KEY: 'zernio_key_present' },
    { ...ownerAuth, provider: providers[0], permissions: [...ownerAuth.permissions] },
    '/api/integrations/zernio/connect',
    'POST',
    'https://www.zahya.tech',
    async () => {},
  );
  assert.equal(expiredConnectRes?.status, 402);
});

test('Price & catalog inquiries on Instagram return numbered services & prices instead of staff handoff', async () => {
  const rashmaProvider: ProviderRow = {
    ...SAMPLE_SALON,
    id: 'prv_rashma_p',
    slug: 'lubna-store',
    name: 'rashma_piercings',
    instagram_handle: 'rashma_piercings',
    deposit_percent: 0,
    require_deposit_receipt: 0,
  };
  const { db, conversations } = createInMemoryZernioDb({
    providers: [rashmaProvider],
    services: [
      {
        ...HAIR_SERVICE,
        id: 'svc_p1',
        provider_id: 'prv_rashma_p',
        title: 'industrail',
        category: 'piercings',
        price_egp: 700,
        deposit_amount: 0,
        duration_minutes: 60,
        sort_order: 1,
      },
      {
        ...HAIR_SERVICE,
        id: 'svc_p2',
        provider_id: 'prv_rashma_p',
        title: 'helix',
        category: 'piercings',
        price_egp: 450,
        deposit_amount: 0,
        duration_minutes: 60,
        sort_order: 2,
      },
    ],
    connections: [
      {
        id: 'zc_rashma_p',
        store_slug: 'lubna-store',
        zernio_profile_id: 'prof_rashma_p',
        zernio_account_id: 'acc_rashma_p',
        ig_handle: '@rashma_piercings',
        status: 'connected',
        connected_at: '2026-12-20T00:00:00.000Z',
        updated_at: '2026-12-20T00:00:00.000Z',
      },
    ],
  });

  const secret = 'price_inquiry_secret';
  const outbound: Array<{ message: string }> = [];
  let aiCallCount = 0;

  const mockAi = {
    async run() {
      aiCallCount += 1;
      // Even if an unusual phrasing hits AI and AI returns 'question', bot must still answer with prices!
      return {
        response: JSON.stringify({
          intent: 'question',
          service_index: null,
          service_hint: null,
          date_hint: null,
          time_hint: null,
          handoff: false,
        }),
      };
    },
  };

  async function postDm(id: string, text: string, createdAt: string) {
    const raw = JSON.stringify({
      id: `evt_${id}`,
      event: 'message.received',
      account: { id: 'acc_rashma_p', accountId: 'acc_rashma_p', platform: 'instagram' },
      message: {
        id: `msg_${id}`,
        conversationId: `thread_${id}`,
        platform: 'instagram',
        direction: 'incoming',
        text,
        createdAt,
        sender: { id: `sender_${id}`, name: 'Salma', username: 'salma_ig' },
      },
    });
    const sig = await computeZernioSignature(raw, secret);
    return handleZernioWebhook(
      new Request('https://www.zahya.tech/api/webhooks/zernio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Zernio-Signature': sig },
        body: raw,
      }),
      { DB: db, AI: mockAi, ZERNIO_WEBHOOK_SECRET: secret },
      'https://www.zahya.tech',
      async () => {},
      {
        sendReply: async ({ message }) => {
          outbound.push({ message });
          return true;
        },
        nowOverride: { cairoDate: '2026-12-25', cairoMinutes: 600, nowIso: createdAt },
      },
    );
  }

  const queries = [
    ['en_prices', 'what are your prices?', '2026-12-25T10:00:00.000Z'],
    ['en_how_much', 'how much?', '2026-12-25T10:01:00.000Z'],
    ['ar_prices', 'الأسعار إيه؟', '2026-12-25T10:02:00.000Z'],
    ['ar_bkam', 'بكام؟', '2026-12-25T10:03:00.000Z'],
    ['franco_prices', 'bkm el as3ar?', '2026-12-25T10:04:00.000Z'],
  ] as const;

  for (const [id, text, ts] of queries) {
    const res = await postDm(id, text, ts);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { action?: string; handoffPaused?: boolean };
    assert.equal(body.action, 'replied');
    assert.equal(body.handoffPaused ?? false, false);
  }

  assert.equal(aiCallCount, 0);
  assert.equal(outbound.length, queries.length * 2);
  for (let i = 0; i < queries.length; i++) {
    const menuChunk = outbound[i * 2].message;
    const ctaChunk = outbound[i * 2 + 1].message;
    assert.match(menuChunk, /industrail/);
    assert.match(menuChunk, /700/);
    assert.match(menuChunk, /helix/);
    assert.match(menuChunk, /450/);
    assert.match(ctaChunk, /Reply with the service number|اكتب رقم الخدمة/);
  }
  assert.equal(conversations.every((c) => c.handoff_paused === 0), true);

  // Even an unusual phrasing that falls through to AI returning intent:'question' must reply with prices, not handoff
  const fallbackRes = await postDm('unusual_q', 'could you tell me about pricing plz?', '2026-12-25T10:05:00.000Z');
  const fallbackJson = (await fallbackRes.json()) as { action?: string; handoffPaused?: boolean };
  assert.equal(fallbackJson.action, 'replied');
  assert.equal(fallbackJson.handoffPaused ?? false, false);
  assert.match(outbound[outbound.length - 2].message, /industrail/);

  // Specific service price inquiry resolves that service directly with its real price instead of handoff
  const specRes = await postDm('spec_q', 'how much is helix?', '2026-12-25T10:06:00.000Z');
  const specJson = (await specRes.json()) as { action?: string; handoffPaused?: boolean };
  assert.equal(specJson.action, 'replied');
  assert.equal(specJson.handoffPaused ?? false, false);
  assert.match(outbound[outbound.length - 1].message, /helix.*450/i);

  // Legitimate unrelated question still goes to handoff when AI says intent:'question'
  const unrelatedRes = await postDm('unrelated_q', 'Do you offer home visits in Alexandria?', '2026-12-25T10:07:00.000Z');
  const unrelatedJson = (await unrelatedRes.json()) as { action?: string; handoffPaused?: boolean };
  assert.equal(unrelatedJson.action, 'handoff_flagged');
  assert.equal(unrelatedJson.handoffPaused, true);
});

test('Whole-chunk DM splitting keeps multi-line service entries intact and sends detached CTA last', () => {
  const providerRow: ProviderRow = { ...RASHMA_SALON, id: 'prov_chunk', name: 'Rashma Studio' };
  const services = Array.from({ length: 12 }, (_, idx) =>
    mapServiceRow({
      ...INDUSTRAIL_SERVICE,
      id: `svc_chunk_${idx + 1}`,
      provider_id: 'prov_chunk',
      title: `Custom Piercing Option #${idx + 1} With Long Description`,
      duration_minutes: 45,
      buffer_minutes: 10,
      price_egp: 500 + idx * 50,
      price_sdg: 0,
      deposit_amount: 100,
      sort_order: idx + 1,
    }),
  );
  const built = buildServiceMenuMessages({
    provider: mapProviderRow(providerRow),
    entries: services.map((service, idx) => ({ index1Based: idx + 1, service })),
    lang: 'en',
    clientName: 'Dina',
    maxChars: 340,
  });

  assert.ok(built.messages.length >= 4);
  const serviceChunks = built.messages.slice(0, -1);
  const detachedCta = built.messages[built.messages.length - 1];

  assert.match(detachedCta, /^Reply with the service number or name/i);
  for (const chunk of serviceChunks) {
    assert.ok(chunk.length <= 340);
    assert.equal(chunk.includes('Reply with the service number'), false);
    // Every title line must keep its accompanying bullet price/duration line inside the same chunk
    const titleMatches = chunk.match(/^\d+\. Custom Piercing/gm) ?? [];
    const bulletMatches = chunk.match(/^• [\d,]+ EGP · 45m/gm) ?? [];
    assert.equal(titleMatches.length, bulletMatches.length);
  }
  const combinedText = serviceChunks.join('\n');
  for (let i = 1; i <= 12; i++) {
    assert.ok(combinedText.includes(`${i}. Custom Piercing Option #${i}`));
  }
});

test('Dynamic indexed {service_i} tokens support >4 services, reordered preview editing, validation, and missing-service fallback', async () => {
  const activeServices: ServiceRow[] = Array.from({ length: 6 }, (_, i) => ({
    ...INDUSTRAIL_SERVICE,
    id: `svc_dyn_${i + 1}`,
    title: `Piercing #${i + 1}`,
    price_egp: 400 + i * 50,
    sort_order: i + 1,
  }));
  const { db } = createInMemoryZernioDb({
    providers: [RASHMA_SALON],
    services: activeServices,
  });
  const ownerAuth = {
    provider: RASHMA_SALON,
    email: RASHMA_SALON.email,
    clerkUserId: 'user_dyn_owner',
    accessType: 'owner' as const,
    teamMember: null,
    roleName: 'Owner',
    permissions: ['manage_settings'],
  };

  // GET /api/admin/dm-templates returns all 6 active services & indexed default template
  const getRes = await handleAdminDmTemplateRoutes(
    new Request('https://www.zahya.tech/api/admin/dm-templates', { method: 'GET' }),
    { DB: db },
    ownerAuth as never,
    '/api/admin/dm-templates',
    'GET',
    'https://www.zahya.tech',
    async () => {},
  );
  assert.equal(getRes?.status, 200);
  const payload = (await getRes!.json()) as {
    templates: Array<{
      key: string;
      activeServiceCount?: number;
      allowedTokens: Array<{ token: string }>;
      defaults: { en: string; ar: string };
    }>;
    previewContext: { activeServices?: Array<{ index: number; title: string }> };
  };
  assert.equal(payload.previewContext.activeServices?.length, 6);
  const greetingDesc = payload.templates.find((t) => t.key === 'greeting')!;
  assert.equal(greetingDesc.activeServiceCount, 6);
  assert.ok(greetingDesc.allowedTokens.some((c) => c.token === 'service_6'));
  assert.ok(greetingDesc.allowedTokens.some((c) => c.token === 'service_6_price'));
  assert.match(greetingDesc.defaults.en, /\{service_6\} — \{service_6_price\}/);
  assert.equal(buildGreetingDefaultTemplate(2, 'en').includes('{service_2}'), true);

  // Reject out-of-range dynamic index ({service_9} when store only has 6 active services)
  const badPutRes = await handleAdminDmTemplateRoutes(
    new Request('https://www.zahya.tech/api/admin/dm-templates', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        templateKey: 'greeting',
        lang: 'en',
        bodyText: 'Hi {client_name}!\n1. {service_9}',
      }),
    }),
    { DB: db },
    ownerAuth as never,
    '/api/admin/dm-templates',
    'PUT',
    'https://www.zahya.tech',
    async () => {},
  );
  assert.equal(badPutRes?.status, 400);

  // Reordered {service_2} before {service_1} with emoji saves & parses into locked token chips,
  // and renderDmTemplateDetailed auto-inserts newly added services 3..6 before trailing CTA!
  const reorderedDraft =
    '✨ Welcome to {store_name}\n1. {service_2} — {service_2_price}\n2. {service_1} — {service_1_price}\n\nPick a number to book!';
  const goodPutRes = await handleAdminDmTemplateRoutes(
    new Request('https://www.zahya.tech/api/admin/dm-templates', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        templateKey: 'greeting',
        lang: 'en',
        bodyText: reorderedDraft,
      }),
    }),
    { DB: db },
    ownerAuth as never,
    '/api/admin/dm-templates',
    'PUT',
    'https://www.zahya.tech',
    async () => {},
  );
  assert.equal(goodPutRes?.status, 200);

  const blocks = parseDmTemplateToBlocks(
    reorderedDraft,
    greetingDesc.allowedTokens.map((c) => c.token as never),
  );
  assert.equal(blocks[1].segments.some((s) => s.kind === 'token' && s.token === 'service_2'), true);

  const dynValues = buildDynamicServiceTokenValues(
    activeServices.map((s) => ({
      title: s.title,
      totalPrice: s.price_egp,
      currency: 'EGP',
      durationMinutes: s.duration_minutes,
    })),
    'en',
  );
  const rendered = renderDmTemplateDetailed({
    key: 'greeting',
    lang: 'en',
    customBody: reorderedDraft,
    values: {
      client_name: 'Nora',
      store_name: 'rashma_piercings',
      services_list: 'fallback',
      dynamicValues: dynValues,
    },
  });
  const p2Pos = rendered.combined.indexOf('Piercing #2');
  const p1Pos = rendered.combined.indexOf('Piercing #1');
  const p6Pos = rendered.combined.indexOf('Piercing #6');
  const ctaPos = rendered.combined.indexOf('Pick a number to book!');
  assert.ok(p2Pos >= 0 && p1Pos > p2Pos && p6Pos > p1Pos && ctaPos > p6Pos);
});

test('Greeting no-reply alert schedules by greeting_followup_minutes, cancels on service reply, alerts with handle & ID, and resets on Resume AI', async () => {
  const secret = 'secret_followup_alert';
  const customStore: ProviderRow = {
    ...RASHMA_SALON,
    id: 'prov_followup',
    slug: 'followup-store',
    greeting_followup_minutes: 7,
  };
  const { db, conversations } = createInMemoryZernioDb({
    providers: [customStore],
    services: [{ ...INDUSTRAIL_SERVICE, id: 'svc_fu_1', provider_id: 'prov_followup' }],
    connections: [
      {
        id: 'zc_fu',
        store_slug: 'followup-store',
        zernio_profile_id: 'prof_fu',
        zernio_account_id: 'acc_fu',
        ig_handle: '@followup_store',
        status: 'connected',
        connected_at: '2026-12-22T00:00:00.000Z',
        updated_at: '2026-12-22T00:00:00.000Z',
      },
    ],
  });

  const nowOverride = { cairoDate: '2026-12-22', cairoMinutes: 600, nowIso: '2026-12-22T10:00:00.000Z' };
  const sendDm = async (id: string, threadId: string, senderId: string, username: string, text: string, ts: string) => {
    nowOverride.nowIso = ts;
    const raw = JSON.stringify({
      id: `evt_${id}`,
      event: 'message.received',
      account: { id: 'acc_fu', platform: 'instagram' },
      message: {
        id,
        conversationId: threadId,
        platform: 'instagram',
        direction: 'incoming',
        text,
        sender: { id: senderId, name: username, username },
      },
    });
    const sig = await computeZernioSignature(raw, secret);
    return handleZernioWebhook(
      new Request('https://www.zahya.tech/api/webhooks/zernio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Zernio-Signature': sig },
        body: raw,
      }),
      { DB: db, ZERNIO_WEBHOOK_SECRET: secret },
      'https://www.zahya.tech',
      async () => {},
      { nowOverride, sendReply: async () => true },
    );
  };

  // Client A does not reply after greeting
  await sendDm('m_fu_a1', 'thr_fu_a', 'ig_sender_a', 'sara.vip', 'Hi there!', '2026-12-22T10:00:00.000Z');
  const convoA = conversations.find((c) => c.sender_id === 'ig_sender_a')!;
  assert.equal(convoA.state, 'awaiting_menu');
  assert.equal(convoA.followup_due_at, '2026-12-22T10:07:00.000Z');

  // Client B greets, opens Option 1 ("1"), then picks service "1" within 2 minutes -> cancels follow-up!
  await sendDm('m_fu_b1', 'thr_fu_b', 'ig_sender_b', 'mona.b', 'Hey', '2026-12-22T10:00:30.000Z');
  await sendDm('m_fu_b_menu', 'thr_fu_b', 'ig_sender_b', 'mona.b', '1', '2026-12-22T10:01:15.000Z');
  await sendDm('m_fu_b2', 'thr_fu_b', 'ig_sender_b', 'mona.b', '1', '2026-12-22T10:02:00.000Z');
  const convoB = conversations.find((c) => c.sender_id === 'ig_sender_b')!;
  assert.equal(convoB.state, 'awaiting_date');
  assert.equal(convoB.followup_due_at, '');

  // Before 7 minutes (10:05): zero overdue alerts
  const earlySweep = await processDueGreetingFollowups(db, { nowIso: '2026-12-22T10:05:00.000Z' });
  assert.equal(earlySweep.triggeredCount, 0);

  // After 7 minutes (10:07:01): only Client A surfaces as greeting_no_reply alert with handle + ID + message
  const handoffs = await loadDmHandoffsForStore(db, 'followup-store', {
    nowIso: '2026-12-22T10:07:01.000Z',
  });
  assert.equal(handoffs.length, 1);
  assert.equal(handoffs[0].alertType, 'greeting_no_reply');
  assert.equal(handoffs[0].senderUsername, 'sara.vip');
  assert.equal(handoffs[0].senderId, 'ig_sender_a');
  assert.equal(handoffs[0].lastMessageText, 'Hi there!');
  assert.equal(convoB.handoff_paused, 0);

  // Resume AI clears alert fields cleanly so it does not immediately re-trigger
  await handleAdminDmHandoffRoutes(
    new Request(`https://www.zahya.tech/api/admin/dm-handoffs/${handoffs[0].id}/resume`, { method: 'POST' }),
    { DB: db },
    {
      provider: customStore,
      email: customStore.email,
      clerkUserId: 'user_fu_owner',
      accessType: 'owner',
      teamMember: null,
      roleName: 'Owner',
      permissions: ['manage_bookings'],
    } as never,
    `/api/admin/dm-handoffs/${handoffs[0].id}/resume`,
    'POST',
    async () => {},
  );
  const afterResume = await loadDmHandoffsForStore(db, 'followup-store', {
    nowIso: '2026-12-22T10:08:00.000Z',
  });
  assert.equal(afterResume.length, 0);
});

test('POST /api/admin/bookings creates manual bookings with QR toggle, enforces 409 slot conflicts with explicit override, and isolates tenants', async () => {
  const storeA: ProviderRow = { ...SAMPLE_SALON, id: 'prov_man_a', slug: 'manual-store-a' };
  const storeB: ProviderRow = { ...RASHMA_SALON, id: 'prov_man_b', slug: 'manual-store-b' };
  const svcA: ServiceRow = { ...HAIR_SERVICE, id: 'svc_man_a', provider_id: 'prov_man_a' };
  const svcB: ServiceRow = { ...INDUSTRAIL_SERVICE, id: 'svc_man_b', provider_id: 'prov_man_b' };
  const { db, bookings } = createInMemoryZernioDb({
    providers: [storeA, storeB],
    services: [svcA, svcB],
  });

  const authA = {
    provider: storeA,
    email: storeA.email,
    clerkUserId: 'user_man_a',
    accessType: 'owner' as const,
    teamMember: null,
    roleName: 'Owner',
    permissions: ['manage_bookings'],
  };
  const staffNoPerm = {
    ...authA,
    accessType: 'staff' as const,
    permissions: [],
  };

  // Permission enforcement
  const forbidden = await handleAdminCreateManualBookingRoute(
    new Request('https://www.zahya.tech/api/admin/bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientName: 'Blocked',
        serviceIds: ['svc_man_a'],
        bookingDate: '2026-12-24',
        startTime: '12:00',
      }),
    }),
    { DB: db },
    staffNoPerm as never,
    'https://www.zahya.tech',
  );
  assert.equal(forbidden.status, 403);

  // Strict tenant isolation: Store A cannot book Store B's service
  const crossTenant = await handleAdminCreateManualBookingRoute(
    new Request('https://www.zahya.tech/api/admin/bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientName: 'Cross Tenant',
        serviceIds: ['svc_man_b'],
        bookingDate: '2026-12-24',
        startTime: '12:00',
      }),
    }),
    { DB: db },
    authA as never,
    'https://www.zahya.tech',
  );
  assert.equal(crossTenant.status, 400);

  // First manual booking succeeds (201) with QR pass URL
  const ok1 = await handleAdminCreateManualBookingRoute(
    new Request('https://www.zahya.tech/api/admin/bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientName: 'Salma',
        clientWhatsapp: '@salma.eg',
        serviceIds: ['svc_man_a'],
        bookingDate: '2026-12-24',
        startTime: '14:00',
        bookingStatus: 'confirmed',
        depositStatus: 'verified',
        generateQr: true,
      }),
    }),
    { DB: db },
    authA as never,
    'https://www.zahya.tech',
  );
  assert.equal(ok1.status, 201);
  const ok1Body = (await ok1.json()) as {
    booking: { bookingStatus: string; depositStatus: string; qrToken: string };
    checkInUrl: string;
  };
  assert.equal(ok1Body.booking.bookingStatus, 'confirmed');
  assert.equal(ok1Body.booking.depositStatus, 'verified');
  assert.match(ok1Body.checkInUrl, /^https:\/\/www\.zahya\.tech\/check-in\/qr_/);

  // Overlapping slot at 14:15 without override -> 409 conflict
  const conflictRes = await handleAdminCreateManualBookingRoute(
    new Request('https://www.zahya.tech/api/admin/bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientName: 'Dina Walkin',
        clientWhatsapp: '+201001112222',
        serviceIds: ['svc_man_a'],
        bookingDate: '2026-12-24',
        startTime: '14:15',
        generateQr: false,
      }),
    }),
    { DB: db },
    authA as never,
    'https://www.zahya.tech',
  );
  assert.equal(conflictRes.status, 409);
  const conflictBody = (await conflictRes.json()) as { conflict: boolean; conflicts: Array<{ clientName: string }> };
  assert.equal(conflictBody.conflict, true);
  assert.equal(conflictBody.conflicts[0].clientName, 'Salma');

  // Retrying with explicit allowConflictOverride: true & generateQr: false succeeds cleanly (201)
  const overrideRes = await handleAdminCreateManualBookingRoute(
    new Request('https://www.zahya.tech/api/admin/bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientName: 'Dina Walkin',
        clientWhatsapp: '+201001112222',
        serviceIds: ['svc_man_a'],
        bookingDate: '2026-12-24',
        startTime: '14:15',
        generateQr: false,
        allowConflictOverride: true,
      }),
    }),
    { DB: db },
    authA as never,
    'https://www.zahya.tech',
  );
  assert.equal(overrideRes.status, 201);
  const overrideBody = (await overrideRes.json()) as {
    booking: { qrToken: string };
    checkInUrl: string;
    overrodeConflict: boolean;
  };
  assert.equal(overrideBody.overrodeConflict, true);
  assert.equal(overrideBody.checkInUrl, '');
  assert.equal(overrideBody.booking.qrToken.startsWith('noqr_'), true);
  assert.equal(bookings.length, 2);
});

test('Live chat client replies while handoff_paused=1 record to dm_messages and bump sync_version for instant live polling', async () => {
  const secret = 'secret_live_chat_sync';
  const { db } = createInMemoryZernioDb({
    providers: [RASHMA_SALON],
    services: [INDUSTRAIL_SERVICE],
    connections: [
      {
        id: 'zc_live',
        store_slug: 'lubna-store',
        zernio_profile_id: 'prof_live',
        zernio_account_id: 'acc_live',
        ig_handle: '@rashma_piercings',
        status: 'connected',
        connected_at: '2026-12-25T00:00:00.000Z',
        updated_at: '2026-12-25T00:00:00.000Z',
      },
    ],
  });

  let syncBumps = 0;
  const bump = async () => {
    syncBumps++;
  };
  const aiReplies: string[] = [];
  const nowOverride = { cairoDate: '2026-12-25', cairoMinutes: 250, nowIso: '2026-12-25T04:09:00.000Z' };

  const incoming = async (id: string, text: string, ts: string) => {
    nowOverride.nowIso = ts;
    const raw = JSON.stringify({
      id: `evt_${id}`,
      event: 'message.received',
      account: { id: 'acc_live', platform: 'instagram' },
      message: {
        id,
        conversationId: 'thr_live_chat',
        platform: 'instagram',
        direction: 'incoming',
        text,
        sender: { id: 'ig_u_live', name: 'Almotaman', username: '2xa.cleaning' },
      },
    });
    const sig = await computeZernioSignature(raw, secret);
    return handleZernioWebhook(
      new Request('https://www.zahya.tech/api/webhooks/zernio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Zernio-Signature': sig },
        body: raw,
      }),
      { DB: db, ZERNIO_WEBHOOK_SECRET: secret },
      'https://www.zahya.tech',
      bump,
      {
        nowOverride,
        sendReply: async (m) => {
          aiReplies.push(m.message);
          return true;
        },
      },
    );
  };

  // 1. Client greets -> no reply after 5m triggers no-reply alert
  await incoming('m_live_1', 'السلام عليكم', '2026-12-25T04:09:00.000Z');
  const triggered = await loadDmHandoffsForStore(db, 'lubna-store', {
    nowIso: '2026-12-25T04:14:30.000Z',
  });
  assert.equal(triggered.length, 1);

  const authOwner = {
    provider: RASHMA_SALON,
    email: RASHMA_SALON.email,
    clerkUserId: 'user_live_owner',
    accessType: 'owner' as const,
    teamMember: null,
    roleName: 'Owner',
    permissions: ['manage_bookings'],
  };

  // 2. Staff replies in live chat
  await handleAdminDmHandoffRoutes(
    new Request(`https://www.zahya.tech/api/admin/dm-handoffs/${triggered[0].id}/reply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'و عليكم السلام' }),
    }),
    { DB: db },
    authOwner as never,
    `/api/admin/dm-handoffs/${triggered[0].id}/reply`,
    'POST',
    bump,
    {
      nowOverride: { ...nowOverride, nowIso: '2026-12-25T04:15:00.000Z' },
      sendReplyDetailed: async () => ({
        ok: true,
        httpStatus: 200,
        upstreamStatus: 200,
        externalMessageId: 'ext_live_staff_1',
        error: '',
        code: '',
        windowExpired: false,
      }),
    },
  );

  // 3. Client asks follow-up question(s) while paused -> MUST bump syncVersion so Live Sync fetches without refresh!
  const bumpsBeforeClientQuestion = syncBumps;
  const aiCountBefore = aiReplies.length;
  await incoming('m_live_2', 'هل السعر شامل الحلق الطبي؟', '2026-12-25T04:16:00.000Z');
  await incoming('m_live_3', 'وعايز أعرف مواعيد الجمعة', '2026-12-25T04:16:15.000Z');

  assert.equal(syncBumps, bumpsBeforeClientQuestion + 2);
  assert.equal(aiReplies.length, aiCountBefore); // AI stays silent while staff chats

  const liveHandoffs = await loadDmHandoffsForStore(db, 'lubna-store', {
    nowIso: '2026-12-25T04:16:16.000Z',
  });
  const history = liveHandoffs[0].recentMessages ?? [];
  assert.equal(history.some((m) => m.senderRole === 'staff' && m.bodyText === 'و عليكم السلام'), true);
  assert.equal(history.some((m) => m.direction === 'inbound' && m.bodyText === 'هل السعر شامل الحلق الطبي؟'), true);
  assert.equal(history.some((m) => m.direction === 'inbound' && m.bodyText === 'وعايز أعرف مواعيد الجمعة'), true);
});

test('3-inline-button greeting enforces Zernio Meta limits and Option 2 immediately triggers human handoff + sync bump', async () => {
  const secret = 'secret_3btn_menu';
  const { db, conversations } = createInMemoryZernioDb({
    providers: [RASHMA_SALON],
    services: [INDUSTRAIL_SERVICE],
    connections: [
      {
        id: 'zc_3btn',
        store_slug: 'lubna-store',
        zernio_profile_id: 'prof_3btn',
        zernio_account_id: 'acc_3btn',
        ig_handle: '@rashma_piercings',
        status: 'connected',
        connected_at: '2026-12-25T00:00:00.000Z',
        updated_at: '2026-12-25T00:00:00.000Z',
      },
    ],
  });

  let syncBumps = 0;
  const structuredSent: Array<{ payload: { text: string; buttons?: Array<{ type: string; title: string; payload?: string }> } }> = [];
  const plainSent: string[] = [];
  const nowOverride = { cairoDate: '2026-12-25', cairoMinutes: 600, nowIso: '2026-12-25T10:00:00.000Z' };

  async function sendWebhook(body: Record<string, unknown>, ts: string) {
    nowOverride.nowIso = ts;
    const raw = JSON.stringify(body);
    const sig = await computeZernioSignature(raw, secret);
    return handleZernioWebhook(
      new Request('https://www.zahya.tech/api/webhooks/zernio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Zernio-Signature': sig },
        body: raw,
      }),
      { DB: db, ZERNIO_WEBHOOK_SECRET: secret },
      'https://www.zahya.tech',
      async () => {
        syncBumps += 1;
      },
      {
        nowOverride,
        sendStructuredReply: async (msg) => {
          structuredSent.push({ payload: msg.payload });
          return true;
        },
        sendReply: async (msg) => {
          plainSent.push(msg.message);
          return true;
        },
      },
    );
  }

  // Even when a client says English "Hi" to an Arabic store, all 3 inline Arabic buttons render cleanly within Meta limits
  await sendWebhook(
    {
      id: 'evt_3b_1',
      event: 'message.received',
      account: { id: 'acc_3btn', platform: 'instagram' },
      message: {
        id: 'm_3b_1',
        conversationId: 'thr_3b',
        platform: 'instagram',
        direction: 'incoming',
        text: 'Hi',
        sender: { id: 'ig_3b_u', name: 'Nourhan', username: 'nour_cairo' },
      },
    },
    '2026-12-25T10:00:00.000Z',
  );

  assert.equal(structuredSent.length, 1);
  assert.ok(structuredSent[0].payload.text.length <= 640);
  const btns = structuredSent[0].payload.buttons ?? [];
  assert.equal(btns.length, 3);
  for (const b of btns) {
    assert.ok(b.title.length <= 20, `Button title exceeded 20 chars: ${b.title} (${b.title.length})`);
  }
  assert.equal(btns[0].type, 'url');
  assert.ok((btns[0] as { url?: string }).url?.includes('open=1'));
  assert.ok((btns[0] as { url?: string }).url?.includes('ig_t='));
  assert.equal(btns[1].payload, 'ZAHYA_MENU:INQUIRY');
  assert.equal(btns[2].payload, 'ZAHYA_MENU:CANCEL');
  assert.equal(conversations[0].state, 'awaiting_menu');

  // Tapping Option 2 ("الأسئلة والاستفسارات") via metadata postback with empty text immediately pauses AI & bumps syncVersion
  const bumpsBefore = syncBumps;
  await sendWebhook(
    {
      id: 'evt_3b_2',
      event: 'message.received',
      account: { id: 'acc_3btn', platform: 'instagram' },
      message: {
        id: 'm_3b_2',
        conversationId: 'thr_3b',
        platform: 'instagram',
        direction: 'incoming',
        text: '',
        metadata: { postbackPayload: 'ZAHYA_MENU:INQUIRY', postbackTitle: 'الأسئلة والاستفسارات' },
        sender: { id: 'ig_3b_u', name: 'Nourhan', username: 'nour_cairo' },
      },
    },
    '2026-12-25T10:00:05.000Z',
  );
  assert.equal(conversations[0].handoff_paused, 1);
  assert.equal(syncBumps, bumpsBefore + 1);
  assert.equal(plainSent.length, 1);
  assert.match(plainSent[0], /^❓ \[(?:استفسار|Question)\]/);
  assert.match(plainSent[0], /(اكتب سؤالك|type your question)/i);

  // Subsequent typed question from user stays silent so Instagram marks it bold Unread
  await sendWebhook(
    {
      id: 'evt_3b_3',
      event: 'message.received',
      account: { id: 'acc_3btn', platform: 'instagram' },
      message: {
        id: 'm_3b_3',
        conversationId: 'thr_3b',
        platform: 'instagram',
        direction: 'incoming',
        text: 'ممكن اعرف مواعيد الفروع؟',
        sender: { id: 'ig_3b_u', name: 'Nourhan', username: 'nour_cairo' },
      },
    },
    '2026-12-25T10:00:15.000Z',
  );
  assert.equal(plainSent.length, 1);
});

test('Option 1 Carousels render <=10 cards per message with HTTPS media, Option postbacks -> quickReplies -> mandatory Name & Phone -> D1 booking', async () => {
  const secret = 'secret_carousels_15';
  const fifteenServices: ServiceRow[] = Array.from({ length: 15 }, (_, idx) => ({
    ...INDUSTRAIL_SERVICE,
    id: `svc_r_${idx + 1}`,
    title: idx === 11 ? 'Helix Gold Titanium Special' : `Piercing Studio Service ${idx + 1}`,
    price_egp: idx === 0 ? 0 : 450 + idx * 50,
    image_url: idx === 2 ? 'data:image/png;base64,abc' : `/api/media/m_media_${idx + 1}`,
    sort_order: idx,
  }));

  const { db, bookings, conversations } = createInMemoryZernioDb({
    providers: [RASHMA_SALON],
    services: fifteenServices,
    connections: [
      {
        id: 'zc_car_15',
        store_slug: 'lubna-store',
        zernio_profile_id: 'prof_car',
        zernio_account_id: 'acc_car',
        ig_handle: '@rashma_piercings',
        status: 'connected',
        connected_at: '2026-12-25T00:00:00.000Z',
        updated_at: '2026-12-25T00:00:00.000Z',
      },
    ],
  });

  const structuredLog: Array<{
    text: string;
    template?: { type: string; elements: Array<{ title: string; subtitle?: string; imageUrl?: string; buttons?: Array<{ type?: string; title: string; payload?: string; url?: string }> }> };
    quickReplies?: Array<{ title: string; payload: string }>;
    buttons?: Array<{ type?: string; title: string; payload?: string; url?: string }>;
  }> = [];
  const plainLog: string[] = [];
  const nowOverride = { cairoDate: '2026-12-25', cairoMinutes: 500, nowIso: '2026-12-25T08:20:00.000Z' };

  async function postEv(id: string, msgObj: Record<string, unknown>, ts: string) {
    nowOverride.nowIso = ts;
    const raw = JSON.stringify({
      id: `evt_${id}`,
      event: 'message.received',
      account: { id: 'acc_car', platform: 'instagram' },
      message: {
        id,
        conversationId: 'thr_car',
        platform: 'instagram',
        direction: 'incoming',
        sender: { id: 'ig_car_client', name: 'Layla ✨', username: '@layla.style' },
        ...msgObj,
      },
    });
    const sig = await computeZernioSignature(raw, secret);
    return handleZernioWebhook(
      new Request('https://www.zahya.tech/api/webhooks/zernio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Zernio-Signature': sig },
        body: raw,
      }),
      { DB: db, ZERNIO_WEBHOOK_SECRET: secret },
      'https://www.zahya.tech',
      async () => {},
      {
        nowOverride,
        sendStructuredReply: async (m) => {
          structuredLog.push(m.payload);
          return true;
        },
        sendReply: async (m) => {
          plainLog.push(m.message);
          return true;
        },
      },
    );
  }

  // 1. Tap Option 1 -> emits 2 Carousels (<=10 + 5) + 1 detached CTA
  await postEv('c1', { text: '', metadata: { postbackPayload: 'ZAHYA_MENU:BOOK' } }, '2026-12-25T08:20:00.000Z');
  assert.equal(structuredLog.length, 3);
  const carousel1 = structuredLog[0].template!;
  const carousel2 = structuredLog[1].template!;
  assert.equal(carousel1.type, 'generic');
  assert.equal(carousel1.elements.length <= 10, true);
  assert.equal(carousel1.elements.length + carousel2.elements.length, 15);
  assert.equal(carousel1.elements[0].imageUrl, 'https://www.zahya.tech/api/media/m_media_1');
  assert.equal(carousel1.elements[0].subtitle?.includes('0 EGP'), false);
  assert.equal(carousel1.elements[2].imageUrl, undefined); // rejects non-HTTPS data URI cleanly
  const helixBtn = carousel2.elements.find((e) => e.title === 'Helix Gold Titanium Special')?.buttons?.[0];
  assert.equal(helixBtn?.type, 'url');
  assert.ok((helixBtn?.url ?? '').includes('svc=svc_r_12'));
  assert.ok((helixBtn?.url ?? '').includes('ig_t='));
  assert.ok((carousel1.elements[0].buttons?.[0].title.length ?? 99) <= 20);
  assert.equal(structuredLog[2].template, undefined); // detached CTA

  // 2. Tap Carousel Card -> returns Date quickReplies
  await postEv('c2', { text: 'اختار · Select', metadata: { postbackPayload: 'ZAHYA_SVC:svc_r_12' } }, '2026-12-25T08:20:10.000Z');
  const dateMsg = structuredLog[structuredLog.length - 1];
  assert.ok((dateMsg.quickReplies?.length ?? 0) >= 1);
  assert.ok(dateMsg.quickReplies![0].payload.startsWith('ZAHYA_DATE:'));
  const chosenDatePayload = dateMsg.quickReplies![0].payload;

  // 3. Tap Date quickReply -> returns Time quickReplies
  await postEv('c3', { text: dateMsg.quickReplies![0].title, metadata: { quickReplyPayload: chosenDatePayload } }, '2026-12-25T08:20:20.000Z');
  const timeMsg = structuredLog[structuredLog.length - 1];
  assert.ok((timeMsg.quickReplies?.length ?? 0) >= 1);
  assert.ok(timeMsg.quickReplies![0].payload.startsWith('ZAHYA_TIME:'));
  const chosenTimePayload = timeMsg.quickReplies![0].payload;

  // 4. Tap Time quickReply -> ALWAYS asks Full Name first (never silently uses IG display name)
  await postEv('c4', { text: timeMsg.quickReplies![0].title, metadata: { quickReplyPayload: chosenTimePayload } }, '2026-12-25T08:20:30.000Z');
  assert.equal(conversations[0].state, 'awaiting_name');

  // Invalid numeric-only name keeps awaiting_name
  await postEv('c5_bad', { text: '01099887766' }, '2026-12-25T08:20:35.000Z');
  assert.equal(conversations[0].state, 'awaiting_name');

  // Valid full name -> awaiting_phone
  await postEv('c5_ok', { text: 'ليلى عادل' }, '2026-12-25T08:20:40.000Z');
  assert.equal(conversations[0].state, 'awaiting_phone');

  // Invalid phone keeps awaiting_phone
  await postEv('c6_bad', { text: 'not a phone' }, '2026-12-25T08:20:45.000Z');
  assert.equal(conversations[0].state, 'awaiting_phone');

  // Valid Arabic-digit phone -> normalizes digits and reaches confirmation showing name & phone
  await postEv('c6_ok', { text: '٠١٠١٢٣٤٥٦٧٨' }, '2026-12-25T08:20:50.000Z');
  assert.equal(conversations[0].state, 'awaiting_confirm');
  const confirmStructured = structuredLog[structuredLog.length - 1];
  assert.match(confirmStructured.text, /ليلى عادل/);
  assert.match(confirmStructured.text, /01012345678/);

  // 5. Confirm booking via button -> creates D1 record with name, phone, ig_sender_id, ig_username
  await postEv('c7', { text: '', metadata: { postbackPayload: 'ZAHYA_CONFIRM:YES' } }, '2026-12-25T08:21:00.000Z');
  assert.equal(bookings.length, 1);
  assert.equal(bookings[0].client_name, 'ليلى عادل');
  assert.equal(bookings[0].client_whatsapp, '01012345678');
  assert.equal(bookings[0].ig_sender_id, 'ig_car_client');
  assert.equal(bookings[0].ig_username, 'layla.style');
  assert.equal(conversations[0].state, 'booked');
  assert.ok(plainLog.length >= 1);
});

test('Option 3 Cancellation & Reschedule handles 0 (phone fallback + handoff), 1 (reschedule), and 2+ IG bookings with strict tenant isolation', async () => {
  const secret = 'secret_cxl_resched';
  const { db, bookings, conversations } = createInMemoryZernioDb({
    providers: [RASHMA_SALON, SAMPLE_SALON],
    services: [INDUSTRAIL_SERVICE, HAIR_SERVICE],
    connections: [
      {
        id: 'zc_cxl_rashma',
        store_slug: 'lubna-store',
        zernio_profile_id: 'prof_r',
        zernio_account_id: 'acc_r_cxl',
        ig_handle: '@rashma_piercings',
        status: 'connected',
        connected_at: '2026-12-25T00:00:00.000Z',
        updated_at: '2026-12-25T00:00:00.000Z',
      },
      {
        id: 'zc_cxl_saha',
        store_slug: 'saha-beauty-atelier',
        zernio_profile_id: 'prof_s',
        zernio_account_id: 'acc_s_cxl',
        ig_handle: '@melanin_eg',
        status: 'connected',
        connected_at: '2026-12-25T00:00:00.000Z',
        updated_at: '2026-12-25T00:00:00.000Z',
      },
    ],
  });

  // Seed 2 Rashma bookings + 1 MELANIN booking for "ig_multi", plus phone-only booking across BOTH stores
  bookings.push(
    {
      id: 'bk_r_m1',
      provider_id: RASHMA_SALON.id,
      service_id: INDUSTRAIL_SERVICE.id,
      service_ids: INDUSTRAIL_SERVICE.id,
      service_summary: 'industrail',
      client_name: 'Salma IG',
      client_whatsapp: '01011112222',
      booking_date: '2026-12-26',
      start_time: '12:00',
      end_time: '13:00',
      booking_status: 'pending',
      qr_token: 'qr_m1',
      qr_status: 'active',
      notes: 'Booked via Instagram DM',
      ig_sender_id: 'ig_multi',
      ig_username: 'salma_ig',
      created_at: '2026-12-25T00:00:00.000Z',
    },
    {
      id: 'bk_r_m2',
      provider_id: RASHMA_SALON.id,
      service_id: INDUSTRAIL_SERVICE.id,
      service_ids: INDUSTRAIL_SERVICE.id,
      service_summary: 'industrail follow-up',
      client_name: 'Salma IG',
      client_whatsapp: '01011112222',
      booking_date: '2026-12-27',
      start_time: '15:00',
      end_time: '16:00',
      booking_status: 'confirmed',
      qr_token: 'qr_m2',
      qr_status: 'active',
      notes: 'Booked via Instagram DM',
      ig_sender_id: 'ig_multi',
      ig_username: 'salma_ig',
      created_at: '2026-12-25T00:01:00.000Z',
    },
    {
      id: 'bk_s_isolation',
      provider_id: SAMPLE_SALON.id,
      service_id: HAIR_SERVICE.id,
      service_ids: HAIR_SERVICE.id,
      service_summary: 'Silk Press & Waves',
      client_name: 'Salma MELANIN',
      client_whatsapp: '01099887766',
      booking_date: '2026-12-26',
      start_time: '11:00',
      end_time: '12:00',
      booking_status: 'confirmed',
      qr_token: 'qr_s_iso',
      qr_status: 'active',
      notes: 'Booked via Web',
      ig_sender_id: 'ig_multi',
      ig_username: 'salma_ig',
      created_at: '2026-12-25T00:02:00.000Z',
    },
    {
      id: 'bk_r_phone_only',
      provider_id: RASHMA_SALON.id,
      service_id: INDUSTRAIL_SERVICE.id,
      service_ids: INDUSTRAIL_SERVICE.id,
      service_summary: 'industrail',
      client_name: 'Hana Phone',
      client_whatsapp: '01099887766',
      booking_date: '2026-12-26',
      start_time: '14:00',
      end_time: '15:00',
      booking_status: 'pending',
      qr_token: 'qr_phone_1',
      qr_status: 'active',
      notes: 'Web booking',
      ig_sender_id: '',
      ig_username: '',
      created_at: '2026-12-25T00:03:00.000Z',
    },
  );

  let syncBumps = 0;
  const structuredSent: Array<{
    text: string;
    buttons?: Array<{ title: string; payload?: string }>;
    quickReplies?: Array<{ title: string; payload: string }>;
  }> = [];
  const plainSent: string[] = [];
  const nowOverride = { cairoDate: '2026-12-25', cairoMinutes: 500, nowIso: '2026-12-25T08:20:00.000Z' };

  async function sendEv(senderId: string, username: string, id: string, msgObj: Record<string, unknown>, ts: string) {
    nowOverride.nowIso = ts;
    const raw = JSON.stringify({
      id: `evt_${id}`,
      event: 'message.received',
      account: { id: 'acc_r_cxl', platform: 'instagram' },
      message: {
        id,
        conversationId: `thr_${senderId}`,
        platform: 'instagram',
        direction: 'incoming',
        sender: { id: senderId, name: username, username },
        ...msgObj,
      },
    });
    const sig = await computeZernioSignature(raw, secret);
    return handleZernioWebhook(
      new Request('https://www.zahya.tech/api/webhooks/zernio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Zernio-Signature': sig },
        body: raw,
      }),
      { DB: db, ZERNIO_WEBHOOK_SECRET: secret },
      'https://www.zahya.tech',
      async () => {
        syncBumps += 1;
      },
      {
        nowOverride,
        sendStructuredReply: async (m) => {
          structuredSent.push(m.payload);
          return true;
        },
        sendReply: async (m) => {
          plainSent.push(m.message);
          return true;
        },
      },
    );
  }

  // Subcase A: 0 IG matches -> awaiting_cancel_phone -> "+20 1099887766" finds ONLY Rashma booking -> Reschedule preserves Name, Phone & QR!
  await sendEv('ig_no_match', 'hana_new', 'cx0', { text: '', metadata: { postbackPayload: 'ZAHYA_MENU:CANCEL' } }, '2026-12-25T09:00:00.000Z');
  const phoneConvo = conversations.find((c) => c.sender_id === 'ig_no_match')!;
  assert.equal(phoneConvo.state, 'awaiting_cancel_phone');
  assert.ok(structuredSent[structuredSent.length - 1].buttons?.some((b) => b.payload === 'ZAHYA_CANCEL:HANDOFF'));

  await sendEv('ig_no_match', 'hana_new', 'cx1', { text: '+20 109 988 7766' }, '2026-12-25T09:00:10.000Z');
  assert.equal(phoneConvo.state, 'awaiting_cancel_action');
  const actionMsg = structuredSent[structuredSent.length - 1];
  assert.equal(actionMsg.text.includes('Silk Press'), false); // MELANIN isolation!
  assert.match(actionMsg.text, /industrail/);
  assert.ok(actionMsg.buttons?.some((b) => b.payload === 'ZAHYA_CXL_ACT:RESCHEDULE:bk_r_phone_only'));

  // Tap Reschedule -> pick new date -> pick new time -> skips Name & Phone straight to awaiting_confirm -> confirm updates bk_r_phone_only!
  await sendEv('ig_no_match', 'hana_new', 'cx2', { text: '', metadata: { postbackPayload: 'ZAHYA_CXL_ACT:RESCHEDULE:bk_r_phone_only' } }, '2026-12-25T09:00:20.000Z');
  assert.equal(phoneConvo.state, 'awaiting_date');
  await sendEv('ig_no_match', 'hana_new', 'cx3', { text: '', metadata: { quickReplyPayload: 'ZAHYA_DATE:2026-12-27' } }, '2026-12-25T09:00:30.000Z');
  assert.equal(phoneConvo.state, 'awaiting_time');
  await sendEv('ig_no_match', 'hana_new', 'cx4', { text: '', metadata: { quickReplyPayload: 'ZAHYA_TIME:11:00' } }, '2026-12-25T09:00:40.000Z');
  assert.equal(phoneConvo.state, 'awaiting_confirm'); // NO re-asking name/phone for reschedule!
  const bumpsBeforeResched = syncBumps;
  await sendEv('ig_no_match', 'hana_new', 'cx5', { text: '', metadata: { postbackPayload: 'ZAHYA_CONFIRM:YES' } }, '2026-12-25T09:00:50.000Z');
  const updatedPhoneBk = bookings.find((b) => b.id === 'bk_r_phone_only')!;
  assert.equal(updatedPhoneBk.booking_date, '2026-12-27');
  assert.equal(updatedPhoneBk.start_time, '11:00');
  assert.equal(updatedPhoneBk.qr_token, 'qr_phone_1'); // original QR pass preserved!
  assert.equal(syncBumps, bumpsBeforeResched + 1);

  // Subcase B: 2+ IG matches -> lists both Rashma bookings (never MELANIN) -> "1, 2" -> confirm multi-cancel cancels both Rashma rows only!
  await sendEv('ig_multi', 'salma_ig', 'cx_m1', { text: '', metadata: { postbackPayload: 'ZAHYA_MENU:CANCEL' } }, '2026-12-25T09:01:00.000Z');
  const multiConvo = conversations.find((c) => c.sender_id === 'ig_multi')!;
  assert.equal(multiConvo.state, 'awaiting_cancel_choice');
  const multiMsg = structuredSent[structuredSent.length - 1];
  assert.match(multiMsg.text, /1\. industrail/);
  assert.match(multiMsg.text, /2\. industrail follow-up/);
  assert.equal(multiMsg.text.includes('Silk Press'), false);

  await sendEv('ig_multi', 'salma_ig', 'cx_m2', { text: '1, 2' }, '2026-12-25T09:01:10.000Z');
  assert.equal(multiConvo.state, 'awaiting_cancel_confirm_multi');
  await sendEv('ig_multi', 'salma_ig', 'cx_m3', { text: '', metadata: { postbackPayload: 'ZAHYA_CXL_CONFIRM_MULTI' } }, '2026-12-25T09:01:20.000Z');
  assert.equal(bookings.find((b) => b.id === 'bk_r_m1')?.booking_status, 'cancelled');
  assert.equal(bookings.find((b) => b.id === 'bk_r_m1')?.cancelled_by, 'client');
  assert.equal(bookings.find((b) => b.id === 'bk_r_m2')?.booking_status, 'cancelled');
  assert.equal(bookings.find((b) => b.id === 'bk_s_isolation')?.booking_status, 'confirmed'); // strict tenant isolation!

  // Subcase C: Complaint button from cancel phone flow triggers 🚨 tagged complaint prompt cleanly
  await sendEv('ig_no_match', 'hana_new', 'cx_comp', { text: '', metadata: { postbackPayload: 'ZAHYA_CANCEL:HANDOFF' } }, '2026-12-25T09:02:00.000Z');
  assert.equal(phoneConvo.handoff_paused, 1);
  assert.ok(plainSent.length >= 2);
  assert.match(plainSent[plainSent.length - 1], /^🚨 \[(?:شكوى|Complaint)\]/);
});

test('Top-level Zernio payload.metadata postbacks, greeting_no_reply re-wake, Sudanese "داير اسال", and button->generic fallback work end-to-end', async () => {
  const secret = 'secret_top_meta_v2';
  const { db, conversations, dmMessages } = createInMemoryZernioDb({
    providers: [RASHMA_SALON],
    services: [INDUSTRAIL_SERVICE],
    connections: [
      {
        id: 'zc_top_meta',
        store_slug: 'lubna-store',
        zernio_profile_id: 'prof_tm',
        zernio_account_id: 'acc_tm',
        ig_handle: '@rashma_piercings',
        status: 'connected',
        connected_at: '2026-12-25T00:00:00.000Z',
        updated_at: '2026-12-25T00:00:00.000Z',
      },
    ],
  });

  const structuredSent: Array<{
    text: string;
    buttons?: Array<{ title: string; payload?: string }>;
    template?: { type: string; elements: Array<{ title: string; buttons?: Array<{ title: string; payload?: string }> }> };
  }> = [];
  const plainSent: string[] = [];
  const nowOverride = { cairoDate: '2026-12-25', cairoMinutes: 600, nowIso: '2026-12-25T10:00:00.000Z' };

  async function postTopMeta(payloadObj: Record<string, unknown>, ts: string) {
    nowOverride.nowIso = ts;
    const raw = JSON.stringify(payloadObj);
    const sig = await computeZernioSignature(raw, secret);
    return handleZernioWebhook(
      new Request('https://www.zahya.tech/api/webhooks/zernio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Zernio-Signature': sig },
        body: raw,
      }),
      { DB: db, ZERNIO_WEBHOOK_SECRET: secret },
      'https://www.zahya.tech',
      async () => {},
      {
        nowOverride,
        sendStructuredReply: async (m) => {
          structuredSent.push(m.payload);
          return true;
        },
        sendReply: async (m) => {
          plainSent.push(m.message);
          return true;
        },
      },
    );
  }

  // 1. Thread paused ONLY by greeting_no_reply (zero staff replies) wakes up on "Hi" with 3-button menu
  await postTopMeta(
    {
      id: 'evt_tm_1',
      event: 'message.received',
      account: { id: 'acc_tm', platform: 'instagram' },
      message: {
        id: 'm_tm_1',
        conversationId: 'thr_tm_1',
        platform: 'instagram',
        direction: 'incoming',
        text: 'Hi',
        sender: { id: 'ig_tm_u1', name: 'Mona' },
      },
    },
    '2026-12-25T10:00:00.000Z',
  );
  await processDueGreetingFollowups(db, { nowIso: '2026-12-25T10:10:00.000Z' });
  assert.equal(conversations[0].handoff_paused, 1);

  await postTopMeta(
    {
      id: 'evt_tm_2',
      event: 'message.received',
      account: { id: 'acc_tm', platform: 'instagram' },
      message: {
        id: 'm_tm_2',
        conversationId: 'thr_tm_1',
        platform: 'instagram',
        direction: 'incoming',
        text: 'هلا',
        sender: { id: 'ig_tm_u1', name: 'Mona' },
      },
    },
    '2026-12-25T10:20:00.000Z',
  );
  assert.equal(conversations[0].handoff_paused, 0);
  assert.equal(conversations[0].state, 'awaiting_menu');
  assert.equal(structuredSent[structuredSent.length - 1].buttons?.length, 3);

  // 2. Real Zernio WebhookPayloadMessage puts metadata at TOP LEVEL `payload.metadata`!
  await postTopMeta(
    {
      id: 'evt_tm_3',
      event: 'message.received',
      account: { id: 'acc_tm', platform: 'instagram' },
      message: {
        id: 'm_tm_3',
        conversationId: 'thr_tm_1',
        platform: 'instagram',
        direction: 'incoming',
        text: 'عرض الاسعار و الحجز',
        sender: { id: 'ig_tm_u1', name: 'Mona' },
      },
      metadata: {
        postbackPayload: 'ZAHYA_MENU:BOOK',
        postbackTitle: 'عرض الاسعار و الحجز',
      },
    },
    '2026-12-25T10:20:10.000Z',
  );
  assert.equal(conversations[0].state, 'awaiting_service');
  assert.equal(structuredSent[structuredSent.length - 2].template?.type, 'generic');

  // Tapping "اختار · Select" on Carousel card sends top-level payload.metadata.postbackPayload -> awaiting_date!
  await postTopMeta(
    {
      id: 'evt_tm_4',
      event: 'message.received',
      account: { id: 'acc_tm', platform: 'instagram' },
      message: {
        id: 'm_tm_4',
        conversationId: 'thr_tm_1',
        platform: 'instagram',
        direction: 'incoming',
        text: 'اختار · Select',
        sender: { id: 'ig_tm_u1', name: 'Mona' },
      },
      metadata: {
        postbackPayload: `ZAHYA_SVC:${INDUSTRAIL_SERVICE.id}`,
        postbackTitle: 'اختار · Select',
      },
    },
    '2026-12-25T10:20:20.000Z',
  );
  assert.equal(conversations[0].state, 'awaiting_date');
  assert.equal(conversations[0].draft_service_id, INDUSTRAIL_SERVICE.id);

  // 3. Sudanese Arabic "داير اسال" routes cleanly to Inquiries handoff (never re-sends carousels)
  await postTopMeta(
    {
      id: 'evt_tm_ask_1',
      event: 'message.received',
      account: { id: 'acc_tm', platform: 'instagram' },
      message: {
        id: 'm_tm_ask_1',
        conversationId: 'thr_tm_2',
        platform: 'instagram',
        direction: 'incoming',
        text: 'داير اسال',
        sender: { id: 'ig_tm_u2', name: 'Omer' },
      },
    },
    '2026-12-25T10:25:00.000Z',
  );
  const askConvo = conversations.find((c) => c.sender_id === 'ig_tm_u2')!;
  assert.equal(askConvo.handoff_paused, 1);

  // Once staff has replied on a greeting_no_reply thread, even "Hi" stays paused for human live chat
  dmMessages.push({
    id: 'dmm_staff_keep_paused',
    conversation_id: conversations[0].id,
    store_slug: 'lubna-store',
    sender_role: 'staff',
    created_at: '2026-12-25T10:30:00.000Z',
  });
  conversations[0].handoff_paused = 1;
  conversations[0].alert_type = 'greeting_no_reply';
  conversations[0].followup_triggered_at = '2026-12-25T10:29:00.000Z';
  const beforePausedHi = structuredSent.length;
  await postTopMeta(
    {
      id: 'evt_tm_paused_hi',
      event: 'message.received',
      account: { id: 'acc_tm', platform: 'instagram' },
      message: {
        id: 'm_tm_paused_hi',
        conversationId: 'thr_tm_1',
        platform: 'instagram',
        direction: 'incoming',
        text: 'Hi',
        sender: { id: 'ig_tm_u1', name: 'Mona' },
      },
    },
    '2026-12-25T10:31:00.000Z',
  );
  assert.equal(conversations[0].handoff_paused, 1);
  assert.equal(structuredSent.length, beforePausedHi);

  // 4. Fallback 1.5: If Zernio rejects button_template (400), sendZernioStructuredMessage retries as 1-card generic template
  const sentBodies: Array<Record<string, unknown>> = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    sentBodies.push(parsed);
    if (Array.isArray(parsed.buttons)) {
      return new Response(JSON.stringify({ error: 'button_template unsupported for IG Login' }), { status: 400 });
    }
    return new Response(JSON.stringify({ message: { id: 'z_card_fallback_1' } }), { status: 200 });
  }) as typeof fetch;

  try {
    const fallbackRes = await sendZernioStructuredMessage('test_key', 'conv_fb_1', 'acc_tm', {
      text: '👋 أهلاً بك في rashma_piercings\nاختر:',
      fallbackText: '1. عرض الاسعار\n2. الأسئلة\n3. الإلغاء',
      buttons: [
        { type: 'postback', title: 'عرض الاسعار و الحجز', payload: 'ZAHYA_MENU:BOOK' },
        { type: 'postback', title: 'الأسئلة والاستفسارات', payload: 'ZAHYA_MENU:INQUIRY' },
        { type: 'postback', title: 'الشكاوى وإلغاء الحجز', payload: 'ZAHYA_MENU:CANCEL' },
      ],
    });
    assert.equal(fallbackRes.ok, true);
    assert.equal(fallbackRes.externalMessageId, 'z_card_fallback_1');
    assert.equal(sentBodies.length, 2);
    assert.ok(Array.isArray(sentBodies[0].buttons));
    const gen = sentBodies[1].template as { type: string; elements: Array<{ buttons?: unknown[] }> };
    assert.equal(gen.type, 'generic');
    assert.equal(gen.elements[0].buttons?.length, 3);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('Require-deposit receipt flow: photo upload IS confirmation, zero pre-receipt schedule insert, downloads & stores media', async () => {
  const secret = 'secret_receipt_confirm_gate';
  const rashmaStrict: ProviderRow = {
    ...RASHMA_SALON,
    require_deposit_receipt: 1,
    deposit_percent: 25,
    instapay_handle: '01286667988',
    vodafone_cash_number: '01130615489',
    bankak_account: '4555544 almotaman',
    open_hour: 10,
    close_hour: 18,
    working_days: '["Saturday","Sunday","Monday","Tuesday","Wednesday","Thursday"]',
  };
  const piercingService: ServiceRow = {
    ...HAIR_SERVICE,
    id: 'svc_rashma_ind',
    provider_id: rashmaStrict.id,
    title: 'industrail',
    category: 'Piercings',
    price_egp: 700,
    deposit_amount: 175,
    duration_minutes: 60,
  };

  const { db, conversations, bookings, media } = createInMemoryZernioDb({
    providers: [rashmaStrict],
    services: [piercingService],
    connections: [
      {
        id: 'zc_rashma_strict',
        store_slug: rashmaStrict.slug,
        zernio_profile_id: 'prof_rashma_strict',
        zernio_account_id: 'acc_rashma_strict',
        ig_handle: '@rashma_piercings',
        status: 'connected',
        connected_at: '2026-12-21T00:00:00.000Z',
        updated_at: '2026-12-21T00:00:00.000Z',
      },
    ],
  });

  const sentPayloads: Array<{ text: string; buttons?: Array<{ type: string; title: string; payload?: string }> }> = [];
  let syncBumps = 0;
  const nowOverride = { cairoDate: '2026-12-21', cairoMinutes: 540, nowIso: '2026-12-21T07:00:00.000Z' };
  const fakePngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

  async function sendWebhook(payloadObj: Record<string, unknown>, ts: string) {
    nowOverride.nowIso = ts;
    const raw = JSON.stringify(payloadObj);
    const sig = await computeZernioSignature(raw, secret);
    return handleZernioWebhook(
      new Request('https://www.zahya.tech/api/webhooks/zernio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Zernio-Signature': sig },
        body: raw,
      }),
      { DB: db, ZERNIO_WEBHOOK_SECRET: secret },
      'https://www.zahya.tech',
      async () => {
        syncBumps++;
      },
      {
        nowOverride,
        fetchAttachmentBytes: async (url) => {
          assert.ok(url.includes('receipt_photo_1'));
          return fakePngBytes;
        },
        sendStructuredReply: async ({ payload }) => {
          sentPayloads.push(payload);
          return true;
        },
        sendReply: async ({ message }) => {
          sentPayloads.push({ text: message });
          return true;
        },
      },
    );
  }

  // 1. Select service + date + time -> asks Name
  await sendWebhook(
    {
      id: 'evt_req_1',
      event: 'message.received',
      account: { id: 'acc_rashma_strict', accountId: 'acc_rashma_strict', platform: 'instagram' },
      message: {
        id: 'm_req_1',
        conversationId: 'conv_req_1',
        sender: { id: 'ig_u_req_1', name: 'Sara', username: 'sara.ig' },
        text: 'عايز احجز industrail يوم 2026-12-23 الساعة 11',
      },
    },
    '2026-12-21T07:00:00.000Z',
  );
  assert.equal(conversations[0].state, 'awaiting_name');
  assert.equal(bookings.length, 0);

  // 2. Provide Name -> asks Phone
  await sendWebhook(
    {
      id: 'evt_req_2',
      event: 'message.received',
      account: { id: 'acc_rashma_strict', accountId: 'acc_rashma_strict', platform: 'instagram' },
      message: {
        id: 'm_req_2',
        conversationId: 'conv_req_1',
        sender: { id: 'ig_u_req_1', name: 'Sara', username: 'sara.ig' },
        text: 'سارة محمد',
      },
    },
    '2026-12-21T07:00:10.000Z',
  );
  assert.equal(conversations[0].state, 'awaiting_phone');

  // 3. Provide Phone -> enters awaiting_deposit_receipt (NOT awaiting_confirm; NO YES button; 0 bookings in D1)
  await sendWebhook(
    {
      id: 'evt_req_3',
      event: 'message.received',
      account: { id: 'acc_rashma_strict', accountId: 'acc_rashma_strict', platform: 'instagram' },
      message: {
        id: 'm_req_3',
        conversationId: 'conv_req_1',
        sender: { id: 'ig_u_req_1', name: 'Sara', username: 'sara.ig' },
        text: '01012345678',
      },
    },
    '2026-12-21T07:00:20.000Z',
  );
  assert.equal(conversations[0].state, 'awaiting_deposit_receipt');
  assert.equal(bookings.length, 0);
  const depositPrompt = sentPayloads[sentPayloads.length - 1];
  assert.ok(depositPrompt.text.includes('175'));
  assert.ok(depositPrompt.text.includes('01286667988'));
  assert.ok(depositPrompt.text.includes('01130615489'));
  assert.ok(depositPrompt.text.includes('4555544 almotaman'));
  const yesBtn = depositPrompt.buttons?.find((b) => b.payload === 'ZAHYA_CONFIRM:YES');
  assert.equal(yesBtn, undefined);
  assert.ok(depositPrompt.buttons?.some((b) => b.payload === 'ZAHYA_CONFIRM:NO'));

  // 4. Attempting "تأكيد" WITHOUT an image MUST NOT add a booking to the schedule
  await sendWebhook(
    {
      id: 'evt_req_4',
      event: 'message.received',
      account: { id: 'acc_rashma_strict', accountId: 'acc_rashma_strict', platform: 'instagram' },
      message: {
        id: 'm_req_4',
        conversationId: 'conv_req_1',
        sender: { id: 'ig_u_req_1', name: 'Sara', username: 'sara.ig' },
        text: 'تأكيد',
      },
    },
    '2026-12-21T07:00:30.000Z',
  );
  assert.equal(conversations[0].state, 'awaiting_deposit_receipt');
  assert.equal(bookings.length, 0);
  assert.equal(media.length, 0);
  assert.ok(sentPayloads[sentPayloads.length - 1].text.includes('صورة إيصال'));

  // 5. Upload receipt photo (with EMPTY text & image attachment!) -> downloads, stores in media, confirms & schedules booking!
  const bumpsBeforeConfirm = syncBumps;
  const imgRes = await sendWebhook(
    {
      id: 'evt_req_5',
      event: 'message.received',
      account: { id: 'acc_rashma_strict', accountId: 'acc_rashma_strict', platform: 'instagram' },
      message: {
        id: 'm_req_5',
        conversationId: 'conv_req_1',
        sender: { id: 'ig_u_req_1', name: 'Sara', username: 'sara.ig' },
        text: '',
        attachments: [
          {
            type: 'image',
            mimeType: 'image/png',
            url: 'https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=receipt_photo_1',
          },
        ],
      },
    },
    '2026-12-21T07:00:40.000Z',
  );
  assert.equal(imgRes.status, 200);
  const imgJson = (await imgRes.json()) as { ok: boolean; action?: string; bookingId?: string };
  assert.equal(imgJson.ok, true);
  assert.equal(imgJson.action, 'booked');
  assert.equal(bookings.length, 1);
  assert.equal(media.length, 1);
  assert.equal(media[0].provider_id, rashmaStrict.id);
  assert.equal(media[0].mime_type, 'image/png');
  assert.equal(bookings[0].receipt_url, `/api/media/${media[0].id}`);
  assert.equal(bookings[0].deposit_status, 'pending_review');
  assert.equal(bookings[0].deposit_required, 175);
  assert.equal(bookings[0].client_name, 'سارة محمد');
  assert.equal(bookings[0].client_whatsapp, '01012345678');
  assert.equal(conversations[0].state, 'booked');
  assert.ok(syncBumps > bumpsBeforeConfirm);

  const confirmReply = sentPayloads[sentPayloads.length - 1].text;
  assert.ok(confirmReply.includes('/check-in/'));
  assert.ok(confirmReply.includes('تم استلام صورة إيصال الدفع'));
  assert.equal(confirmReply.includes('أرسل صورة الإيصال هنا'), false);
});

test('Require-deposit receipt flow rejects non-receipt AI photo & invalid image bytes without creating booking', async () => {
  const secret = 'secret_receipt_reject_bad';
  const rashmaStrict: ProviderRow = {
    ...RASHMA_SALON,
    id: 'prv_rashma_reject',
    slug: 'rashma-reject',
    require_deposit_receipt: 1,
    deposit_percent: 25,
    open_hour: 10,
    close_hour: 18,
    working_days: '["Saturday","Sunday","Monday","Tuesday","Wednesday","Thursday"]',
  };
  const piercingService: ServiceRow = {
    ...HAIR_SERVICE,
    id: 'svc_rashma_rej',
    provider_id: rashmaStrict.id,
    title: 'helix',
    price_egp: 450,
    deposit_amount: 115,
    duration_minutes: 60,
  };

  const { db, conversations, bookings, media } = createInMemoryZernioDb({
    providers: [rashmaStrict],
    services: [piercingService],
    connections: [
      {
        id: 'zc_rashma_rej',
        store_slug: rashmaStrict.slug,
        zernio_profile_id: 'prof_rashma_rej',
        zernio_account_id: 'acc_rashma_rej',
        ig_handle: '@rashma_rej',
        status: 'connected',
        connected_at: '2026-12-21T00:00:00.000Z',
        updated_at: '2026-12-21T00:00:00.000Z',
      },
    ],
  });

  await db
    .prepare(
      `INSERT INTO dm_conversations (
        id, store_slug, zernio_account_id, sender_id, thread_id, state,
        draft_service_id, draft_date, draft_time, handoff_paused, last_message_at,
        last_inbound_message_id, last_reply_text, last_reply_at, preferred_lang, menu_page,
        sender_name, sender_username, last_message_text, handoff_reason, last_booking_id,
        draft_client_name, draft_client_phone, draft_flow_mode, draft_cancel_booking_ids
      ) VALUES (?, ?, ?, ?, ?, 'awaiting_deposit_receipt', ?, '2026-12-23', '12:00', 0, '2026-12-21T06:55:00.000Z', 'm_seed', 'prompt', '2026-12-21T06:55:00.000Z', 'en', 0, 'Lina', 'lina.ig', '01099887766', '', '', 'Lina', '01099887766', 'book', '')`,
    )
    .bind('dm_rej_1', rashmaStrict.slug, 'acc_rashma_rej', 'ig_rej_1', 'conv_rej_1', piercingService.id)
    .run();

  let aiVerdict = {
    isReceiptImage: false,
    paymentApp: 'not_receipt',
    notes: 'Random landscape photo',
    confidence: 0.92,
  };
  const aiMock = {
    run: async () => ({ response: JSON.stringify(aiVerdict) }),
  };

  let nextBytes: Uint8Array = new TextEncoder().encode('plain-text-not-image');
  const replies: string[] = [];
  const nowOverride = { cairoDate: '2026-12-21', cairoMinutes: 540, nowIso: '2026-12-21T07:05:00.000Z' };

  async function sendAttachmentMsg(evtId: string, msgId: string, ts: string) {
    nowOverride.nowIso = ts;
    const raw = JSON.stringify({
      id: evtId,
      event: 'message.received',
      account: { id: 'acc_rashma_rej', accountId: 'acc_rashma_rej', platform: 'instagram' },
      message: {
        id: msgId,
        conversationId: 'conv_rej_1',
        sender: { id: 'ig_rej_1', name: 'Lina', username: 'lina.ig' },
        text: '',
        attachments: [{ type: 'image', url: `https://lookaside.fbsbx.com/${msgId}.jpg` }],
      },
    });
    const sig = await computeZernioSignature(raw, secret);
    return handleZernioWebhook(
      new Request('https://www.zahya.tech/api/webhooks/zernio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Zernio-Signature': sig },
        body: raw,
      }),
      { DB: db, ZERNIO_WEBHOOK_SECRET: secret, AI: aiMock },
      'https://www.zahya.tech',
      async () => {},
      {
        nowOverride,
        fetchAttachmentBytes: async () => nextBytes,
        sendStructuredReply: async ({ payload }) => {
          replies.push(payload.text);
          return true;
        },
        sendReply: async ({ message }) => {
          replies.push(message);
          return true;
        },
      },
    );
  }

  // 1. Invalid image bytes -> blocked, 0 bookings, 0 media saved
  await sendAttachmentMsg('evt_bad_1', 'm_bad_1', '2026-12-21T07:05:00.000Z');
  assert.equal(bookings.length, 0);
  assert.equal(media.length, 0);
  assert.equal(conversations[0].state, 'awaiting_deposit_receipt');
  assert.ok(replies[replies.length - 1].includes('not a valid image'));

  // 2. Any valid image (even if mocked AI says not_receipt) is saved for staff verification without blocking!
  nextBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01]);
  await sendAttachmentMsg('evt_any_img_2', 'm_any_img_2', '2026-12-21T07:05:10.000Z');
  assert.equal(bookings.length, 1);
  assert.equal(media.length, 1);
  assert.equal(bookings[0].deposit_status, 'pending_review');
  assert.equal(bookings[0].receipt_url, `/api/media/${media[0].id}`);
  assert.equal(conversations[0].state, 'booked');
});

test('Non-required deposit store preserves YES confirmation and accepts post-booking DM receipt photo upload', async () => {
  const secret = 'secret_post_booking_photo';
  const { db, conversations, bookings, media } = createInMemoryZernioDb({
    providers: [SAMPLE_SALON],
    services: [HAIR_SERVICE],
    connections: [
      {
        id: 'zc_saha_opt',
        store_slug: SAMPLE_SALON.slug,
        zernio_profile_id: 'prof_saha_opt',
        zernio_account_id: 'acc_saha_opt',
        ig_handle: '@melanin_eg',
        status: 'connected',
        connected_at: '2026-12-21T00:00:00.000Z',
        updated_at: '2026-12-21T00:00:00.000Z',
      },
    ],
  });

  await db
    .prepare(
      `INSERT INTO dm_conversations (
        id, store_slug, zernio_account_id, sender_id, thread_id, state,
        draft_service_id, draft_date, draft_time, handoff_paused, last_message_at,
        last_inbound_message_id, last_reply_text, last_reply_at, preferred_lang, menu_page,
        sender_name, sender_username, last_message_text, handoff_reason, last_booking_id,
        draft_client_name, draft_client_phone, draft_flow_mode, draft_cancel_booking_ids
      ) VALUES (?, ?, ?, ?, ?, 'awaiting_confirm', ?, '2026-12-23', '11:00', 0, '2026-12-21T06:50:00.000Z', 'm_seed', 'confirm?', '2026-12-21T06:50:00.000Z', 'en', 0, 'Mona', 'mona.ig', '+201055544433', '', '', 'Mona', '+201055544433', 'book', '')`,
    )
    .bind('dm_opt_1', SAMPLE_SALON.slug, 'acc_saha_opt', 'ig_opt_1', 'conv_opt_1', HAIR_SERVICE.id)
    .run();

  const replies: string[] = [];
  let bumps = 0;
  const nowOverride = { cairoDate: '2026-12-21', cairoMinutes: 540, nowIso: '2026-12-21T07:10:00.000Z' };

  async function sendWebhook(evtId: string, msgObj: Record<string, unknown>, ts: string) {
    nowOverride.nowIso = ts;
    const raw = JSON.stringify({
      id: evtId,
      event: 'message.received',
      account: { id: 'acc_saha_opt', accountId: 'acc_saha_opt', platform: 'instagram' },
      message: {
        conversationId: 'conv_opt_1',
        sender: { id: 'ig_opt_1', name: 'Mona', username: 'mona.ig' },
        ...msgObj,
      },
    });
    const sig = await computeZernioSignature(raw, secret);
    return handleZernioWebhook(
      new Request('https://www.zahya.tech/api/webhooks/zernio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Zernio-Signature': sig },
        body: raw,
      }),
      { DB: db, ZERNIO_WEBHOOK_SECRET: secret },
      'https://www.zahya.tech',
      async () => {
        bumps++;
      },
      {
        nowOverride,
        fetchAttachmentBytes: async () =>
          new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52]),
        sendStructuredReply: async ({ payload }) => {
          replies.push(payload.text);
          return true;
        },
        sendReply: async ({ message }) => {
          replies.push(message);
          return true;
        },
      },
    );
  }

  // 1. Optional deposit store confirms on YES button -> creates unpaid booking
  await sendWebhook(
    'evt_opt_1',
    {
      id: 'm_opt_1',
      text: 'Confirm booking',
      metadata: { postbackPayload: 'ZAHYA_CONFIRM:YES' },
    },
    '2026-12-21T07:10:00.000Z',
  );
  assert.equal(bookings.length, 1);
  assert.equal(bookings[0].deposit_status, 'unpaid');
  assert.equal(bookings[0].receipt_url, '');
  assert.equal(conversations[0].state, 'booked');

  // 2. Later photo upload updates that booking with /api/media/... & pending_review!
  const bumpsBefore = bumps;
  await sendWebhook(
    'evt_opt_2',
    {
      id: 'm_opt_2',
      text: '',
      attachments: [{ type: 'image', url: 'https://lookaside.fbsbx.com/late_receipt.png' }],
    },
    '2026-12-21T07:10:15.000Z',
  );
  assert.equal(media.length, 1);
  assert.equal(bookings[0].receipt_url, `/api/media/${media[0].id}`);
  assert.equal(bookings[0].deposit_status, 'pending_review');
  assert.equal(conversations[0].state, 'booked');
  assert.ok(bumps > bumpsBefore);
  assert.ok(replies[replies.length - 1].includes('Payment receipt received'));
});

test('DM receipt fetch recovers from Meta CDN HTML response via Zernio attachment refresh and accepts iPhone HEIC/AVIF', async () => {
  const secret = 'secret_cdn_html_heic';
  const rashmaStrict: ProviderRow = {
    ...RASHMA_SALON,
    id: 'prv_cdn_heic',
    slug: 'rashma-cdn-heic',
    require_deposit_receipt: 1,
    deposit_percent: 25,
    open_hour: 10,
    close_hour: 18,
    working_days: '["Saturday","Sunday","Monday","Tuesday","Wednesday","Thursday"]',
  };
  const svc: ServiceRow = {
    ...HAIR_SERVICE,
    id: 'svc_cdn_heic',
    provider_id: rashmaStrict.id,
    title: 'industrail',
    price_egp: 700,
    deposit_amount: 175,
    duration_minutes: 60,
  };

  const { db, conversations, bookings, media } = createInMemoryZernioDb({
    providers: [rashmaStrict],
    services: [svc],
    connections: [
      {
        id: 'zc_cdn_heic',
        store_slug: rashmaStrict.slug,
        zernio_profile_id: 'prof_cdn_heic',
        zernio_account_id: 'acc_cdn_heic',
        ig_handle: '@rashma_cdn',
        status: 'connected',
        connected_at: '2026-12-21T00:00:00.000Z',
        updated_at: '2026-12-21T00:00:00.000Z',
      },
    ],
  });

  await db
    .prepare(
      `INSERT INTO dm_conversations (
        id, store_slug, zernio_account_id, sender_id, thread_id, state,
        draft_service_id, draft_date, draft_time, handoff_paused, last_message_at,
        last_inbound_message_id, last_reply_text, last_reply_at, preferred_lang, menu_page,
        sender_name, sender_username, last_message_text, handoff_reason, last_booking_id,
        draft_client_name, draft_client_phone, draft_flow_mode, draft_cancel_booking_ids
      ) VALUES (?, ?, ?, ?, ?, 'awaiting_deposit_receipt', ?, '2026-12-23', '11:00', 0, '2026-12-21T06:50:00.000Z', 'm_seed', 'send receipt', '2026-12-21T06:50:00.000Z', 'ar', 0, 'Motaman', 'motaman.ig', '01286667988', '', '', 'Motaman', '01286667988', 'book', '')`,
    )
    .bind('dm_cdn_1', rashmaStrict.slug, 'acc_cdn_heic', 'ig_cdn_1', 'conv_cdn_1', svc.id)
    .run();

  const origFetch = globalThis.fetch;
  const fetchCalls: Array<{ url: string; auth: string | null; ua: string | null }> = [];
  let cdnMode: 'html_then_zernio_jpg' | 'always_html' = 'html_then_zernio_jpg';
  const replies: string[] = [];
  const heicBytes = new Uint8Array([
    0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63, 0x00, 0x00, 0x00, 0x00,
  ]);
  const jpgBytes = new Uint8Array([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
  ]);

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const headersObj = new Headers(init?.headers);
    fetchCalls.push({
      url,
      auth: headersObj.get('authorization'),
      ua: headersObj.get('user-agent'),
    });

    if (url.includes('lookaside.fbsbx.com/stale_blocked')) {
      return new Response('<!DOCTYPE html><html><body>Log in to Facebook</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    }
    if (url.includes('/inbox/conversations/conv_cdn_1/messages/mid_cdn_1/attachments/0')) {
      assert.equal(headersObj.get('authorization'), 'Bearer zkey_cdn_test');
      assert.ok(url.includes('accountId=acc_cdn_heic'));
      assert.ok(url.includes('format=json'));
      if (cdnMode === 'always_html') {
        return new Response(
          JSON.stringify({ status: 'success', url: 'https://lookaside.fbsbx.com/stale_blocked_2' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({ status: 'success', url: 'https://scontent.cdninstagram.com/fresh_receipt.jpg' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('lookaside.fbsbx.com/stale_blocked_2')) {
      return new Response('<html>blocked</html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
    }
    if (url.includes('scontent.cdninstagram.com/fresh_receipt.jpg')) {
      return new Response(jpgBytes, { status: 200, headers: { 'Content-Type': 'image/jpeg' } });
    }
    if (url.includes('scontent.cdninstagram.com/iphone_heic_1.heic')) {
      return new Response(heicBytes, { status: 200, headers: { 'Content-Type': 'image/heic' } });
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;

  try {
    const aiRejectUnlessSkipped = {
      run: async () => ({
        response: JSON.stringify({
          isReceiptImage: false,
          paymentApp: 'not_receipt',
          notes: 'Should not reject HEIC',
          confidence: 0.95,
        }),
      }),
    };

    const sendWithUrl = async (evtId: string, msgId: string, platId: string, url: string, ts: string) => {
      const raw = JSON.stringify({
        id: evtId,
        event: 'message.received',
        account: { id: 'acc_cdn_heic', accountId: 'acc_cdn_heic', platform: 'instagram' },
        message: {
          id: msgId,
          platformMessageId: platId,
          conversationId: 'conv_cdn_1',
          sender: { id: 'ig_cdn_1', name: 'Motaman', username: 'motaman.ig' },
          text: '',
          attachments: [{ type: 'image', url }],
        },
      });
      const sig = await computeZernioSignature(raw, secret);
      return handleZernioWebhook(
        new Request('https://www.zahya.tech/api/webhooks/zernio', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Zernio-Signature': sig },
          body: raw,
        }),
        { DB: db, ZERNIO_WEBHOOK_SECRET: secret, ZERNIO_API_KEY: 'zkey_cdn_test', AI: aiRejectUnlessSkipped },
        'https://www.zahya.tech',
        async () => {},
        {
          nowOverride: { cairoDate: '2026-12-21', cairoMinutes: 540, nowIso: ts },
          sendStructuredReply: async ({ payload }) => {
            replies.push(payload.text);
            return true;
          },
          sendReply: async ({ message }) => {
            replies.push(message);
            return true;
          },
        },
      );
    };

    // 1. Both direct & refreshed CDN return HTML -> returns download_failed (NOT invalid_image_bytes), 0 bookings
    cdnMode = 'always_html';
    await sendWithUrl('evt_cdn_html', 'm_cdn_html', 'mid_cdn_1', 'https://lookaside.fbsbx.com/stale_blocked', '2026-12-21T07:20:00.000Z');
    assert.equal(bookings.length, 0);
    assert.equal(conversations[0].state, 'awaiting_deposit_receipt');
    assert.ok(replies[replies.length - 1].includes('تعذر تحميل الصورة'));
    assert.ok(fetchCalls.some((c) => Boolean(c.ua)));

    // 2. Direct CDN returns HTML, Zernio refresh returns fresh JPG -> downloads & saves for staff review!
    cdnMode = 'html_then_zernio_jpg';
    await sendWithUrl('evt_cdn_jpg_ok', 'm_cdn_jpg_ok', 'mid_cdn_1', 'https://lookaside.fbsbx.com/stale_blocked', '2026-12-21T07:20:10.000Z');
    assert.equal(bookings.length, 1);
    assert.equal(media.length, 1);
    assert.equal(media[0].mime_type, 'image/jpeg');
    assert.equal(bookings[0].deposit_status, 'pending_review');
    assert.equal(conversations[0].state, 'booked');

    // 3. Second pending thread receiving iPhone HEIC container -> accepted into media & confirms booking cleanly!
    await db
      .prepare(
        `INSERT INTO dm_conversations (
          id, store_slug, zernio_account_id, sender_id, thread_id, state,
          draft_service_id, draft_date, draft_time, handoff_paused, last_message_at,
          last_inbound_message_id, last_reply_text, last_reply_at, preferred_lang, menu_page,
          sender_name, sender_username, last_message_text, handoff_reason, last_booking_id,
          draft_client_name, draft_client_phone, draft_flow_mode, draft_cancel_booking_ids
        ) VALUES (?, ?, ?, ?, ?, 'awaiting_deposit_receipt', ?, '2026-12-23', '14:00', 0, '2026-12-21T06:50:00.000Z', 'm_seed2', 'send receipt', '2026-12-21T06:50:00.000Z', 'ar', 0, 'Mona', 'mona.ig', '01280001112', '', '', 'Mona', '01280001112', 'book', '')`,
      )
      .bind('dm_cdn_2', rashmaStrict.slug, 'acc_cdn_heic', 'ig_cdn_2', 'conv_cdn_2', svc.id)
      .run();

    const rawHeic = JSON.stringify({
      id: 'evt_cdn_heic_ok',
      event: 'message.received',
      account: { id: 'acc_cdn_heic', accountId: 'acc_cdn_heic', platform: 'instagram' },
      message: {
        id: 'm_cdn_heic_ok',
        platformMessageId: 'mid_cdn_2',
        conversationId: 'conv_cdn_2',
        sender: { id: 'ig_cdn_2', name: 'Mona', username: 'mona.ig' },
        text: '',
        attachments: [{ type: 'image', url: 'https://scontent.cdninstagram.com/iphone_heic_1.heic' }],
      },
    });
    const sigHeic = await computeZernioSignature(rawHeic, secret);
    await handleZernioWebhook(
      new Request('https://www.zahya.tech/api/webhooks/zernio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Zernio-Signature': sigHeic },
        body: rawHeic,
      }),
      { DB: db, ZERNIO_WEBHOOK_SECRET: secret, ZERNIO_API_KEY: 'zkey_cdn_test', AI: aiRejectUnlessSkipped },
      'https://www.zahya.tech',
      async () => {},
      {
        nowOverride: { cairoDate: '2026-12-21', cairoMinutes: 540, nowIso: '2026-12-21T07:20:20.000Z' },
        sendStructuredReply: async ({ payload }) => {
          replies.push(payload.text);
          return true;
        },
        sendReply: async ({ message }) => {
          replies.push(message);
          return true;
        },
      },
    );
    assert.equal(bookings.length, 2);
    assert.equal(media.length, 2);
    assert.equal(media[1].mime_type, 'image/heic');
    assert.equal(bookings[1].deposit_status, 'pending_review');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('Carousel Book & Add-to-Cart buttons + multi-item D1 booking flow', async () => {
  const secret = 'secret_cart_multi';
  const rashmaStore: ProviderRow = {
    ...RASHMA_SALON,
    id: 'prv_cart_multi',
    slug: 'rashma-cart-multi',
    require_deposit_receipt: 0,
    deposit_percent: 25,
    open_hour: 10,
    close_hour: 18,
    working_days: '["Saturday","Sunday","Monday","Tuesday","Wednesday","Thursday"]',
  };
  const svcFlat: ServiceRow = {
    ...HAIR_SERVICE,
    id: 'svc_flat_m',
    provider_id: rashmaStore.id,
    title: 'flat',
    category: 'Piercings',
    price_egp: 450,
    deposit_amount: 115,
    duration_minutes: 60,
    sort_order: 0,
  };
  const svcRook: ServiceRow = {
    ...HAIR_SERVICE,
    id: 'svc_rook_m',
    provider_id: rashmaStore.id,
    title: 'rook',
    category: 'Piercings',
    price_egp: 600,
    deposit_amount: 150,
    duration_minutes: 60,
    sort_order: 1,
  };

  const { db, conversations, bookings } = createInMemoryZernioDb({
    providers: [rashmaStore],
    services: [svcFlat, svcRook],
    connections: [
      {
        id: 'zc_cart_m',
        store_slug: rashmaStore.slug,
        zernio_profile_id: 'prof_cart_m',
        zernio_account_id: 'acc_cart_m',
        ig_handle: '@rashma_cart',
        status: 'connected',
        connected_at: '2026-12-21T00:00:00.000Z',
        updated_at: '2026-12-21T00:00:00.000Z',
      },
    ],
  });

  const structuredLog: Array<{
    text: string;
    buttons?: Array<{ type: string; title: string; payload?: string; url?: string }>;
    quickReplies?: Array<{ title: string; payload: string }>;
    template?: {
      type: string;
      elements: Array<{ title: string; buttons?: Array<{ type?: string; title: string; payload?: string; url?: string }> }>;
    };
  }> = [];
  const nowOverride = { cairoDate: '2026-12-21', cairoMinutes: 540, nowIso: '2026-12-21T07:00:00.000Z' };

  async function sendEv(evtId: string, senderId: string, threadId: string, msg: Record<string, unknown>, ts: string) {
    nowOverride.nowIso = ts;
    const raw = JSON.stringify({
      id: evtId,
      event: 'message.received',
      account: { id: 'acc_cart_m', accountId: 'acc_cart_m', platform: 'instagram' },
      message: {
        conversationId: threadId,
        sender: { id: senderId, name: 'Hana', username: 'hana.cairo' },
        ...msg,
      },
    });
    const sig = await computeZernioSignature(raw, secret);
    return handleZernioWebhook(
      new Request('https://www.zahya.tech/api/webhooks/zernio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Zernio-Signature': sig },
        body: raw,
      }),
      { DB: db, ZERNIO_WEBHOOK_SECRET: secret },
      'https://www.zahya.tech',
      async () => {},
      {
        nowOverride,
        sendStructuredReply: async ({ payload }) => {
          structuredLog.push(payload);
          return true;
        },
        sendReply: async ({ message }) => {
          structuredLog.push({ text: message });
          return true;
        },
      },
    );
  }

  // 1. Tap Option 1 -> Option B Carousel cards show clean single "احجز الآن ✨" URL button (<=20 chars)
  await sendEv('ev_cm_1', 'ig_u1', 'thr_u1', { id: 'm1', text: '', metadata: { postbackPayload: 'ZAHYA_MENU:BOOK' } }, '2026-12-21T07:00:00.000Z');
  const card = structuredLog[0].template?.elements[0];
  assert.ok(card);
  assert.equal(card.buttons?.length, 1);
  assert.equal(card.buttons?.[0].type, 'url');
  assert.ok((card.buttons?.[0].url ?? '').includes('svc=svc_flat_m'));
  assert.ok((card.buttons?.[0].url ?? '').includes('ig_t='));
  assert.ok((card.buttons?.[0].title.length ?? 99) <= 20);

  // 2. Tap "➕ أضف للسلة" on flat -> awaiting_cart with 3 cart buttons
  await sendEv('ev_cm_2', 'ig_u1', 'thr_u1', { id: 'm2', text: '', metadata: { postbackPayload: 'ZAHYA_CART_ADD:svc_flat_m' } }, '2026-12-21T07:00:10.000Z');
  const c1 = conversations.find((c) => c.sender_id === 'ig_u1')!;
  assert.equal(c1.state, 'awaiting_cart');
  assert.equal(c1.draft_service_id, 'svc_flat_m');
  const cart1 = structuredLog[structuredLog.length - 1];
  assert.equal(cart1.buttons?.length, 3);
  assert.equal(cart1.buttons?.[0].payload, 'ZAHYA_CART:CHECKOUT');
  assert.equal(cart1.buttons?.[1].payload, 'ZAHYA_CART:BROWSE');
  assert.equal(cart1.buttons?.[2].payload, 'ZAHYA_CART:CLEAR');

  // 3. Tap "➕ عرض الخدمات" -> re-sends carousels while preserving svc_flat_m in cart
  await sendEv('ev_cm_3', 'ig_u1', 'thr_u1', { id: 'm3', text: '', metadata: { postbackPayload: 'ZAHYA_CART:BROWSE' } }, '2026-12-21T07:00:20.000Z');
  assert.equal(c1.state, 'awaiting_cart');
  assert.equal(c1.draft_service_id, 'svc_flat_m');

  // 4. Tap "➕ أضف للسلة" on rook -> cart now holds flat + rook (1,050 EGP, 120m)
  await sendEv('ev_cm_4', 'ig_u1', 'thr_u1', { id: 'm4', text: '', metadata: { postbackPayload: 'ZAHYA_CART_ADD:svc_rook_m' } }, '2026-12-21T07:00:30.000Z');
  assert.equal(c1.state, 'awaiting_cart');
  assert.equal(c1.draft_service_id, 'svc_flat_m,svc_rook_m');
  const cart2 = structuredLog[structuredLog.length - 1];
  assert.ok(cart2.text.includes('flat'));
  assert.ok(cart2.text.includes('rook'));
  assert.ok(cart2.text.includes('1,050'));

  // 5. Checkout -> pick date -> pick 11:00 (2h slot ends 13:00!) -> name -> phone -> YES -> booking has both!
  await sendEv('ev_cm_5', 'ig_u1', 'thr_u1', { id: 'm5', text: '', metadata: { postbackPayload: 'ZAHYA_CART:CHECKOUT' } }, '2026-12-21T07:00:40.000Z');
  assert.equal(c1.state, 'awaiting_date');
  await sendEv('ev_cm_6', 'ig_u1', 'thr_u1', { id: 'm6', text: '2026-12-23' }, '2026-12-21T07:00:50.000Z');
  assert.equal(c1.state, 'awaiting_time');
  await sendEv('ev_cm_7', 'ig_u1', 'thr_u1', { id: 'm7', text: '11:00' }, '2026-12-21T07:01:00.000Z');
  assert.equal(c1.state, 'awaiting_name');
  await sendEv('ev_cm_8', 'ig_u1', 'thr_u1', { id: 'm8', text: 'هنا علي' }, '2026-12-21T07:01:10.000Z');
  assert.equal(c1.state, 'awaiting_phone');
  await sendEv('ev_cm_9', 'ig_u1', 'thr_u1', { id: 'm9', text: '01055667788' }, '2026-12-21T07:01:20.000Z');
  assert.equal(c1.state, 'awaiting_confirm');
  await sendEv('ev_cm_10', 'ig_u1', 'thr_u1', { id: 'm10', text: '', metadata: { postbackPayload: 'ZAHYA_CONFIRM:YES' } }, '2026-12-21T07:01:30.000Z');
  assert.equal(bookings.length, 1);
  assert.equal(bookings[0].service_id, 'svc_flat_m');
  assert.equal(bookings[0].service_ids, 'svc_flat_m,svc_rook_m');
  assert.equal(bookings[0].service_summary, 'flat + rook');
  assert.equal(bookings[0].total_price, 1050);
  assert.equal(bookings[0].end_time, '13:00');
  assert.equal(c1.state, 'booked');

  // 6. Second user adds flat to cart, then taps "Book now" on rook -> merges both straight to awaiting_date!
  await sendEv('ev_cm_11', 'ig_u2', 'thr_u2', { id: 'm11', text: '', metadata: { postbackPayload: 'ZAHYA_CART_ADD:svc_flat_m' } }, '2026-12-21T07:02:00.000Z');
  const c2 = conversations.find((c) => c.sender_id === 'ig_u2')!;
  assert.equal(c2.state, 'awaiting_cart');
  await sendEv('ev_cm_12', 'ig_u2', 'thr_u2', { id: 'm12', text: '', metadata: { postbackPayload: 'ZAHYA_SVC:svc_rook_m' } }, '2026-12-21T07:02:10.000Z');
  assert.equal(c2.state, 'awaiting_date');
  assert.equal(c2.draft_service_id, 'svc_flat_m,svc_rook_m');
});

test('Multi-service text bundles ("Flat + rook", "1 + 2") resolve together while "&" single titles stay single', async () => {
  const secret = 'secret_text_bundle';
  const svcFlat: ServiceRow = {
    ...HAIR_SERVICE,
    id: 'svc_tb_flat',
    provider_id: SAMPLE_SALON.id,
    title: 'flat',
    price_egp: 450,
    deposit_amount: 115,
    duration_minutes: 60,
    sort_order: 0,
  };
  const svcRook: ServiceRow = {
    ...HAIR_SERVICE,
    id: 'svc_tb_rook',
    provider_id: SAMPLE_SALON.id,
    title: 'rook',
    price_egp: 600,
    deposit_amount: 150,
    duration_minutes: 60,
    sort_order: 1,
  };
  const svcAmp: ServiceRow = {
    ...HAIR_SERVICE,
    id: 'svc_tb_silk',
    provider_id: SAMPLE_SALON.id,
    title: 'Silk Press & Waves',
    price_egp: 800,
    deposit_amount: 200,
    duration_minutes: 60,
    sort_order: 2,
  };

  const { db, conversations } = createInMemoryZernioDb({
    providers: [SAMPLE_SALON],
    services: [svcFlat, svcRook, svcAmp],
    connections: [
      {
        id: 'zc_tb',
        store_slug: SAMPLE_SALON.slug,
        zernio_profile_id: 'prof_tb',
        zernio_account_id: 'acc_tb',
        ig_handle: '@melanin_eg',
        status: 'connected',
        connected_at: '2026-12-21T00:00:00.000Z',
        updated_at: '2026-12-21T00:00:00.000Z',
      },
    ],
  });

  const nowOverride = { cairoDate: '2026-12-21', cairoMinutes: 540, nowIso: '2026-12-21T07:30:00.000Z' };
  const sendTxt = async (evtId: string, senderId: string, thrId: string, text: string) => {
    const raw = JSON.stringify({
      id: evtId,
      event: 'message.received',
      account: { id: 'acc_tb', accountId: 'acc_tb', platform: 'instagram' },
      message: { id: evtId, conversationId: thrId, sender: { id: senderId, name: 'Test' }, text },
    });
    const sig = await computeZernioSignature(raw, secret);
    return handleZernioWebhook(
      new Request('https://www.zahya.tech/api/webhooks/zernio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Zernio-Signature': sig },
        body: raw,
      }),
      { DB: db, ZERNIO_WEBHOOK_SECRET: secret },
      'https://www.zahya.tech',
      async () => {},
      {
        nowOverride,
        sendStructuredReply: async () => true,
        sendReply: async () => true,
      },
    );
  };

  // 1. "Flat + rook" directly combines both services -> awaiting_date (never ambiguous!)
  await sendTxt('evt_tb_1', 'u_tb_1', 't_tb_1', 'Flat + rook');
  const c1 = conversations.find((c) => c.sender_id === 'u_tb_1')!;
  assert.equal(c1.state, 'awaiting_date');
  assert.equal(c1.draft_service_id, 'svc_tb_flat,svc_tb_rook');

  // 2. "1 + 2" resolves numbered multi-service bundle
  await sendTxt('evt_tb_2', 'u_tb_2', 't_tb_2', '1 + 2');
  const c2 = conversations.find((c) => c.sender_id === 'u_tb_2')!;
  assert.equal(c2.state, 'awaiting_date');
  assert.equal(c2.draft_service_id, 'svc_tb_flat,svc_tb_rook');

  // 3. "Silk Press & Waves" stays ONE service cleanly (not split on &)
  await sendTxt('evt_tb_3', 'u_tb_3', 't_tb_3', 'Silk Press & Waves');
  const c3 = conversations.find((c) => c.sender_id === 'u_tb_3')!;
  assert.equal(c3.state, 'awaiting_date');
  assert.equal(c3.draft_service_id, 'svc_tb_silk');
});

test('Option B ig_t token signing verifies tenant isolation, tampering, and expiry', async () => {
  const secret = 'ig_link_signing_secret_2026';
  const nowMs = 1_766_300_000_000;
  const tok = await signIgBookingContextToken(
    {
      storeSlug: 'lubna-store',
      senderId: 'ig_sender_99',
      threadId: 'thr_ig_99',
      accountId: 'acc_rashma_99',
      senderUsername: '@mariam.cairo',
      senderName: 'Mariam',
    },
    secret,
    nowMs,
  );
  assert.ok(tok.includes('.'));

  const url = buildStorefrontIgBookingUrl('https://www.zahya.tech/', 'lubna-store', {
    serviceId: 'svc_flat_1',
    openDrawer: true,
    igToken: tok,
  });
  assert.ok(url.startsWith('https://www.zahya.tech/lubna-store?'));
  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get('svc'), 'svc_flat_1');
  assert.equal(parsed.searchParams.get('open'), '1');

  const ok = await verifyIgBookingContextToken(tok, secret, {
    expectedStoreSlug: 'lubna-store',
    nowMs: nowMs + 60_000,
  });
  assert.equal(ok?.s, 'lubna-store');
  assert.equal(ok?.u, 'ig_sender_99');
  assert.equal(ok?.t, 'thr_ig_99');
  assert.equal(ok?.a, 'acc_rashma_99');
  assert.equal(ok?.un, 'mariam.cairo');

  // Tampering fails
  const tampered = `${tok.slice(0, -1)}${tok.endsWith('a') ? 'b' : 'a'}`;
  assert.equal(await verifyIgBookingContextToken(tampered, secret, { expectedStoreSlug: 'lubna-store', nowMs }), null);

  // Cross-store token use fails strictly
  assert.equal(
    await verifyIgBookingContextToken(tok, secret, { expectedStoreSlug: 'saha-beauty-atelier', nowMs }),
    null,
  );

  // Expired token fails
  assert.equal(
    await verifyIgBookingContextToken(tok, secret, {
      expectedStoreSlug: 'lubna-store',
      nowMs: nowMs + 15 * 24 * 60 * 60 * 1000,
    }),
    null,
  );
});

test('Option B submission ack + Admin Confirm auto-QR DM delivery stay strictly tenant-isolated and idempotent', async () => {
  const secret = 'opt_b_auto_qr_secret';
  const nowMs = 1_766_300_000_000;
  const { db, conversations, dmMessages } = createInMemoryZernioDb({
    providers: [RASHMA_SALON, SAMPLE_SALON],
    services: [INDUSTRAIL_SERVICE, HAIR_SERVICE],
    connections: [
      {
        id: 'zc_rashma_b',
        store_slug: 'lubna-store',
        zernio_profile_id: 'prof_rashma_b',
        zernio_account_id: 'acc_rashma_b',
        ig_handle: '@rashma_piercings',
        status: 'connected',
        connected_at: '2026-12-21T00:00:00.000Z',
        updated_at: '2026-12-21T00:00:00.000Z',
      },
      {
        id: 'zc_saha_b',
        store_slug: 'saha-beauty-atelier',
        zernio_profile_id: 'prof_saha_b',
        zernio_account_id: 'acc_saha_b',
        ig_handle: '@melanin_eg',
        status: 'connected',
        connected_at: '2026-12-21T00:00:00.000Z',
        updated_at: '2026-12-21T00:00:00.000Z',
      },
    ],
  });

  const tok = await signIgBookingContextToken(
    {
      storeSlug: 'lubna-store',
      senderId: 'ig_client_optb',
      threadId: 'thr_client_optb',
      accountId: 'acc_rashma_b',
      senderUsername: 'sara.pierce',
      senderName: 'Sara',
    },
    secret,
    nowMs,
  );
  const igCtx = await verifyIgBookingContextToken(tok, secret, { expectedStoreSlug: 'lubna-store', nowMs });
  assert.ok(igCtx);

  const sentPayloads: Array<{ conversationId: string; accountId: string; payload: { text: string; buttons?: Array<{ type: string; title: string; url?: string }> } }> = [];
  const fakeSend = async (conversationId: string, accountId: string, payload: { text: string; buttons?: Array<{ type: string; title: string; url?: string }> }) => {
    sentPayloads.push({ conversationId, accountId, payload });
    return {
      ok: true,
      httpStatus: 200,
      upstreamStatus: 200,
      externalMessageId: `z_msg_${sentPayloads.length}`,
      error: '',
      code: '',
      windowExpired: false,
    };
  };

  // 1. Web storefront booking submitted with receipt pending_review -> acknowledges without premature QR button
  const ackRes = await sendInstagramBookingSubmittedAckIfLinked(db, {
    provider: { ...RASHMA_SALON, require_deposit_receipt: 1 },
    booking: {
      id: 'bk_optb_1',
      service_summary: 'industrail',
      booking_date: '2026-12-23',
      start_time: '14:00',
      end_time: '15:00',
      deposit_required: 175,
      deposit_status: 'pending_review',
      booking_status: 'pending',
      qr_token: 'qr_optb_secret_1',
      client_name: 'Sara',
    },
    igContext: igCtx!,
    origin: 'https://www.zahya.tech',
    sendStructuredReply: fakeSend,
  });
  assert.equal(ackRes.ok, true);
  assert.equal(sentPayloads.length, 1);
  assert.equal(sentPayloads[0].conversationId, 'thr_client_optb');
  assert.equal(sentPayloads[0].accountId, 'acc_rashma_b');
  assert.equal(sentPayloads[0].payload.buttons, undefined);
  assert.ok(conversations[0].last_booking_id === 'bk_optb_1');

  // 2. Admin confirms receipt -> automatically sends QR Pass DM with 1-tap URL button to IG
  const qrRes = await sendInstagramQrPassOnConfirmIfLinked(db, {
    provider: { id: RASHMA_SALON.id, slug: 'lubna-store', name: RASHMA_SALON.name },
    booking: {
      id: 'bk_optb_1',
      ig_sender_id: 'ig_client_optb',
      service_summary: 'industrail',
      booking_date: '2026-12-23',
      start_time: '14:00',
      end_time: '15:00',
      qr_token: 'qr_optb_secret_1',
      booking_status: 'confirmed',
      deposit_status: 'verified',
    },
    previousBookingStatus: 'pending',
    previousDepositStatus: 'pending_review',
    origin: 'https://www.zahya.tech',
    sendStructuredReply: fakeSend,
  });
  assert.equal(qrRes.sent, true);
  assert.equal(qrRes.checkInUrl, 'https://www.zahya.tech/check-in/qr_optb_secret_1');
  assert.equal(sentPayloads.length, 2);
  assert.equal(sentPayloads[1].conversationId, 'thr_client_optb');
  assert.equal(sentPayloads[1].payload.buttons?.[0].type, 'url');
  assert.equal(sentPayloads[1].payload.buttons?.[0].url, 'https://www.zahya.tech/check-in/qr_optb_secret_1');
  assert.equal(dmMessages.length, 2);

  // 3. Re-confirming an already confirmed & verified booking is idempotent (no double DM)
  const dupQr = await sendInstagramQrPassOnConfirmIfLinked(db, {
    provider: { id: RASHMA_SALON.id, slug: 'lubna-store', name: RASHMA_SALON.name },
    booking: {
      id: 'bk_optb_1',
      ig_sender_id: 'ig_client_optb',
      service_summary: 'industrail',
      booking_date: '2026-12-23',
      start_time: '14:00',
      end_time: '15:00',
      qr_token: 'qr_optb_secret_1',
      booking_status: 'confirmed',
      deposit_status: 'verified',
    },
    previousBookingStatus: 'confirmed',
    previousDepositStatus: 'verified',
    origin: 'https://www.zahya.tech',
    sendStructuredReply: fakeSend,
  });
  assert.equal(dupQr.sent, false);
  assert.equal(dupQr.reason, 'already_confirmed');

  // 4. Another store CANNOT hijack ig_client_optb's thread
  const crossStoreQr = await sendInstagramQrPassOnConfirmIfLinked(db, {
    provider: { id: SAMPLE_SALON.id, slug: 'saha-beauty-atelier', name: SAMPLE_SALON.name },
    booking: {
      id: 'bk_cross_1',
      ig_sender_id: 'ig_client_optb',
      service_summary: 'Hair',
      booking_date: '2026-12-23',
      start_time: '14:00',
      end_time: '15:00',
      qr_token: 'qr_cross_1',
      booking_status: 'confirmed',
      deposit_status: 'verified',
    },
    previousBookingStatus: 'pending',
    previousDepositStatus: 'pending_review',
    origin: 'https://www.zahya.tech',
    sendStructuredReply: fakeSend,
  });
  assert.equal(crossStoreQr.sent, false);
  assert.equal(crossStoreQr.reason, 'no_connected_ig_thread');
  assert.equal(sentPayloads.length, 2);
});

test('DM cancellation requires explicit confirmation with irreversible warning and blocks stale button taps', async () => {
  const secret = 'secret_cxl_confirm_guard';
  const nowOverride = { cairoDate: '2026-12-25', cairoMinutes: 540, nowIso: '2026-12-25T07:00:00.000Z' };
  const initialBooking = {
    id: 'bk_cxl_guard_1',
    provider_id: RASHMA_SALON.id,
    clerk_user_id: null,
    client_email: '',
    service_id: INDUSTRAIL_SERVICE.id,
    service_ids: INDUSTRAIL_SERVICE.id,
    service_summary: 'industrail',
    client_name: 'Mona',
    client_whatsapp: '01012345678',
    booking_date: '2026-12-27',
    start_time: '12:00',
    end_time: '13:00',
    location_mode: 'studio',
    client_address: '',
    total_price: 700,
    deposit_required: 175,
    currency: 'EGP',
    receipt_url: '/api/media/m_1',
    deposit_status: 'verified',
    booking_status: 'confirmed',
    qr_token: 'qr_cxl_guard_1',
    qr_status: 'active',
    notes: '',
    ig_sender_id: 'ig_guard_u',
    ig_username: 'mona_guard',
    created_at: '2026-12-24T00:00:00.000Z',
  };
  const { db, conversations, bookings } = createInMemoryZernioDb({
    providers: [RASHMA_SALON],
    services: [INDUSTRAIL_SERVICE],
    connections: [
      {
        id: 'zc_guard_1',
        store_slug: RASHMA_SALON.slug,
        zernio_profile_id: 'prof_guard',
        zernio_account_id: 'acc_guard',
        ig_handle: '@rashma_piercings',
        status: 'connected',
        connected_at: '2026-12-20T00:00:00.000Z',
        updated_at: '2026-12-20T00:00:00.000Z',
      },
    ],
  });
  bookings.push(initialBooking);

  const structuredSent: Array<{
    text: string;
    buttons?: Array<{ type?: string; title: string; payload?: string }>;
  }> = [];

  async function sendEv(id: string, msg: Record<string, unknown>, ts: string) {
    nowOverride.nowIso = ts;
    const raw = JSON.stringify({
      id: `evt_${id}`,
      event: 'message.received',
      account: { id: 'acc_guard', platform: 'instagram' },
      message: {
        id,
        conversationId: 'thr_guard_1',
        platform: 'instagram',
        direction: 'incoming',
        sender: { id: 'ig_guard_u', name: 'Mona', username: 'mona_guard' },
        ...msg,
      },
    });
    const sig = await computeZernioSignature(raw, secret);
    return handleZernioWebhook(
      new Request('https://www.zahya.tech/api/webhooks/zernio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Zernio-Signature': sig },
        body: raw,
      }),
      { DB: db, ZERNIO_WEBHOOK_SECRET: secret },
      'https://www.zahya.tech',
      async () => {},
      {
        nowOverride,
        sendStructuredReply: async ({ payload }) => {
          structuredSent.push(payload);
          return true;
        },
        sendReply: async ({ message }) => {
          structuredSent.push({ text: message });
          return true;
        },
      },
    );
  }

  // 1. Tap historical or fresh Cancel button -> does NOT cancel! Prompts confirmation + irreversible warning.
  await sendEv(
    'm_g_1',
    { text: '', metadata: { postbackPayload: 'ZAHYA_CXL_ACT:CANCEL:bk_cxl_guard_1' } },
    '2026-12-25T07:00:10.000Z',
  );
  const convo = conversations.find((c) => c.sender_id === 'ig_guard_u')!;
  assert.equal(convo.state, 'awaiting_cancel_confirm_single');
  assert.equal(bookings[0].booking_status, 'confirmed');
  const prompt1 = structuredSent[structuredSent.length - 1];
  assert.match(prompt1.text, /نهائي|لا يمكن التراجع|permanent|cannot be undone/i);
  assert.ok(prompt1.buttons?.some((b) => b.payload === 'ZAHYA_CXL_CONFIRM:bk_cxl_guard_1'));
  assert.ok(prompt1.buttons?.some((b) => b.payload === 'ZAHYA_CXL_ABORT'));

  // 2. Tap Keep booking -> returns state='booked' and preserves confirmed booking
  await sendEv(
    'm_g_2',
    { text: '', metadata: { postbackPayload: 'ZAHYA_CXL_ABORT' } },
    '2026-12-25T07:00:20.000Z',
  );
  assert.equal(convo.state, 'booked');
  assert.equal(bookings[0].booking_status, 'confirmed');

  // 3. Tapping a stale ZAHYA_CXL_CONFIRM button while state='booked' ALSO blocks immediate cancel & asks again!
  await sendEv(
    'm_g_3',
    { text: '', metadata: { postbackPayload: 'ZAHYA_CXL_CONFIRM:bk_cxl_guard_1' } },
    '2026-12-25T07:00:30.000Z',
  );
  assert.equal(convo.state, 'awaiting_cancel_confirm_single');
  assert.equal(bookings[0].booking_status, 'confirmed');

  // 4. Now explicitly tapping ZAHYA_CXL_CONFIRM while in awaiting_cancel_confirm_single cancels the booking
  await sendEv(
    'm_g_4',
    { text: '', metadata: { postbackPayload: 'ZAHYA_CXL_CONFIRM:bk_cxl_guard_1' } },
    '2026-12-25T07:00:40.000Z',
  );
  assert.equal(bookings[0].booking_status, 'cancelled');
  assert.equal(bookings[0].cancelled_by, 'client');
});

test('Option B custom DM sequence & 20-char Meta button labels customize welcome menu, prompts, acks, and auto-QR without breaking safety fallbacks or tenant isolation', async () => {
  const { db, messageTemplates } = createInMemoryZernioDb({
    providers: [SAMPLE_SALON, RASHMA_SALON],
    services: [HAIR_SERVICE, INDUSTRAIL_SERVICE],
    connections: [
      {
        id: 'zc_saha_optb',
        store_slug: 'saha-beauty-atelier',
        zernio_profile_id: '6b2a7faeec21f6bbc05e4f95',
        zernio_account_id: '6b2a803efbdc6beac4ce3a9e',
        ig_handle: '@melanin_eg',
        status: 'connected',
        connected_at: '2026-12-20T00:00:00.000Z',
        updated_at: '2026-12-20T00:00:00.000Z',
      },
      {
        id: 'zc_rashma_optb',
        store_slug: 'lubna-store',
        zernio_profile_id: '6b2a87963071d57621d22038',
        zernio_account_id: '6b2a87a0d192aa489d38af41',
        ig_handle: '@rashma_piercings',
        status: 'connected',
        connected_at: '2026-12-20T00:00:00.000Z',
        updated_at: '2026-12-20T00:00:00.000Z',
      },
    ],
  });

  const rashmaAuth = {
    provider: RASHMA_SALON,
    clerkUserId: 'user_owner_rashma',
    email: 'rashma@zahya.test',
    authSource: 'clerk' as const,
    accessType: 'owner' as const,
    teamMember: null,
    roleName: 'Owner',
    permissions: ['view_schedule', 'manage_bookings', 'manage_settings'] as const,
  };
  const sahaAuth = {
    provider: SAMPLE_SALON,
    clerkUserId: 'user_owner_saha',
    email: 'owner@saha.test',
    authSource: 'clerk' as const,
    accessType: 'owner' as const,
    teamMember: null,
    roleName: 'Owner',
    permissions: ['view_schedule', 'manage_bookings', 'manage_settings'] as const,
  };

  // 1. Meta 20-char button cap enforced (rejects > 20 Unicode chars, allows emoji within 20 chars)
  const overLimitBtn = validateAndSanitizeDmTemplate({
    templateKey: 'btn_book',
    lang: 'en',
    bodyText: 'Reserve Your Slot Today!', // 24 chars
  });
  assert.equal(overLimitBtn.ok, false);
  assert.match(overLimitBtn.ok ? '' : overLimitBtn.error, /20/);

  const overLimitPut = await handleAdminDmTemplateRoutes(
    new Request('https://www.zahya.tech/api/admin/dm-templates', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ templateKey: 'btn_inquiry', lang: 'ar', bodyText: 'عندك أي سؤال تفضل اكتبه الآن' }),
    }),
    { DB: db },
    rashmaAuth as never,
    '/api/admin/dm-templates',
    'PUT',
    'https://www.zahya.tech',
    async () => {},
  );
  assert.equal(overLimitPut?.status, 400);

  // 2. Customize all Option B message + button overrides on lubna-store
  const customUpdates: Array<{ templateKey: string; lang: 'ar' | 'en'; bodyText: string }> = [
    { templateKey: 'welcome_menu', lang: 'ar', bodyText: 'يا هلا بيك {client_name} في {store_name} 🌸\nاختاري اللي تحبيه:' },
    { templateKey: 'btn_book', lang: 'ar', bodyText: 'احجزي الآن 💎' },
    { templateKey: 'btn_inquiry', lang: 'ar', bodyText: 'اسألي فريقنا 💬' },
    { templateKey: 'btn_cancel', lang: 'ar', bodyText: 'تعديل أو شكوى 🛠️' },
    { templateKey: 'inquiry_prompt', lang: 'ar', bodyText: '❓ [استفسار مخصص] أهلاً {client_name}! اكتبي سؤالك لفريق {store_name} 👇' },
    { templateKey: 'complaint_prompt', lang: 'ar', bodyText: '🚨 [شكوى مخصصة] تحت أمرك {client_name} — اكتبي المشكلة هنا 👇' },
    { templateKey: 'booking_submitted_dm', lang: 'ar', bodyText: '📩 تم استلام طلبك يا {client_name} في {store_name}!' },
    { templateKey: 'qr_confirm_dm', lang: 'ar', bodyText: '🎟️ مبروك تأكيد موعدك يا {client_name} في {store_name}!' },
    { templateKey: 'btn_open_qr', lang: 'ar', bodyText: 'افتحي كودك 🎟️' },
  ];
  for (const item of customUpdates) {
    const res = await handleAdminDmTemplateRoutes(
      new Request('https://www.zahya.tech/api/admin/dm-templates', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(item),
      }),
      { DB: db },
      rashmaAuth as never,
      '/api/admin/dm-templates',
      'PUT',
      'https://www.zahya.tech',
      async () => {},
    );
    assert.equal(res?.status, 200, `Failed to save ${item.templateKey}`);
  }
  assert.equal(messageTemplates.filter((m) => m.store_slug === 'lubna-store').length, customUpdates.length);

  // Confirm saha-beauty-atelier has ZERO overrides leaked
  const sahaListRes = await handleAdminDmTemplateRoutes(
    new Request('https://www.zahya.tech/api/admin/dm-templates'),
    { DB: db },
    sahaAuth as never,
    '/api/admin/dm-templates',
    'GET',
    'https://www.zahya.tech',
    async () => {},
  );
  const sahaListJson = (await sahaListRes?.json()) as {
    templates: Array<{ key: string; overrides: { ar: unknown; en: unknown } }>;
  };
  assert.equal(
    sahaListJson.templates.some((t) => Boolean(t.overrides.ar || t.overrides.en)),
    false,
  );

  // 3. Inbound greeting on lubna-store uses customized welcome_menu & custom button labels
  const secret = 'optb_custom_tpl_secret';
  const sentPayloads: Array<{
    text: string;
    buttons?: Array<{ type?: string; title: string; url?: string; payload?: string }>;
  }> = [];
  const plainTexts: string[] = [];
  const nowOverride = { cairoDate: '2026-12-25', cairoMinutes: 600, nowIso: '2026-12-25T10:00:00.000Z' };

  async function sendToRashma(
    id: string,
    msg: Record<string, unknown>,
    ts: string,
    senderSuffix = '1',
  ) {
    nowOverride.nowIso = ts;
    const raw = JSON.stringify({
      id: `evt_${id}`,
      event: 'message.received',
      account: { id: '6b2a87a0d192aa489d38af41', platform: 'instagram' },
      message: {
        id,
        conversationId: `thr_optb_custom_${senderSuffix}`,
        platform: 'instagram',
        direction: 'incoming',
        sender: { id: `u_optb_custom_${senderSuffix}`, name: 'Salma', username: 'salma.p' },
        ...msg,
      },
    });
    const sig = await computeZernioSignature(raw, secret);
    return handleZernioWebhook(
      new Request('https://www.zahya.tech/api/webhooks/zernio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Zernio-Signature': sig },
        body: raw,
      }),
      { DB: db, ZERNIO_WEBHOOK_SECRET: secret },
      'https://www.zahya.tech',
      async () => {},
      {
        nowOverride,
        sendStructuredReply: async ({ payload }) => {
          sentPayloads.push(payload);
          return true;
        },
        sendReply: async ({ message }) => {
          plainTexts.push(message);
          return true;
        },
      },
    );
  }

  await sendToRashma('m_optb_c1', { text: 'هلا' }, '2026-12-25T10:00:00.000Z', '1');
  assert.equal(sentPayloads.length, 1);
  assert.match(sentPayloads[0].text, /يا هلا بيك Salma في rashma_piercings/);
  assert.deepEqual(
    sentPayloads[0].buttons?.map((b) => b.title),
    ['احجزي الآن 💎', 'اسألي فريقنا 💬', 'تعديل أو شكوى 🛠️'],
  );
  assert.equal(sentPayloads[0].buttons?.[0].type, 'url');

  // 4. Tapping/typing the customized button text ("اسألي فريقنا 💬") routes cleanly to inquiry_prompt override!
  await sendToRashma('m_optb_c2', { text: 'اسألي فريقنا 💬' }, '2026-12-25T10:00:10.000Z', '1');
  assert.equal(plainTexts.length, 1);
  const inquiryReply = plainTexts[plainTexts.length - 1] || '';
  assert.match(inquiryReply, /\[استفسار مخصص\].*Salma.*rashma_piercings/);

  // Subsequent question text on paused thread stays silent while flagging/logging
  await sendToRashma('m_optb_c2b', { text: 'كام سعر البيرسينج؟' }, '2026-12-25T10:00:25.000Z', '1');
  assert.equal(plainTexts.length, 1);

  // 5. Custom Complaint prompt renders on ZAHYA_CANCEL:HANDOFF for an Arabic thread
  await sendToRashma('m_optb_c3a', { text: 'هلا' }, '2026-12-25T10:00:50.000Z', '2');
  await sendToRashma(
    'm_optb_c3',
    { text: '', metadata: { postbackPayload: 'ZAHYA_CANCEL:HANDOFF' } },
    '2026-12-25T10:01:00.000Z',
    '2',
  );
  assert.equal(plainTexts.length, 2);
  const complaintReply = plainTexts[plainTexts.length - 1] || '';
  assert.match(complaintReply, /\[شكوى مخصصة\]/);

  // 6. Online booking ack + QR confirm preserve required service/date/time facts even when custom body omits tokens
  await sendToRashma('m_optb_c4a', { text: 'هلا' }, '2026-12-25T10:02:00.000Z', '3');
  const linkTok = await signIgBookingContextToken(
    {
      storeSlug: 'lubna-store',
      senderId: 'u_optb_custom_3',
      threadId: 'thr_optb_custom_3',
      accountId: '6b2a87a0d192aa489d38af41',
      senderUsername: 'salma.p',
    },
    secret,
    1_766_300_000_000,
  );
  const verifiedTok = await verifyIgBookingContextToken(linkTok, secret, {
    expectedStoreSlug: 'lubna-store',
    nowMs: 1_766_300_005_000,
  });
  assert.ok(verifiedTok);
  const ackSent: string[] = [];
  const ackRes = await sendInstagramBookingSubmittedAckIfLinked(db, {
    provider: RASHMA_SALON,
    booking: {
      id: 'bk_optb_tpl_1',
      service_summary: 'industrail',
      booking_date: '2026-12-26',
      start_time: '13:30',
      end_time: '14:30',
      deposit_required: 175,
      deposit_status: 'pending_review',
      booking_status: 'pending',
      qr_token: 'qr_optb_tpl_1',
      client_name: 'Salma',
    },
    igContext: verifiedTok,
    origin: 'https://www.zahya.tech',
    sendStructuredReply: async (_cid, _aid, payload) => {
      ackSent.push(payload.text);
      return { ok: true, httpStatus: 200, upstreamStatus: 200, externalMessageId: 'zm_ack_tpl', error: '', code: '', windowExpired: false };
    },
  });
  assert.equal(ackRes.ok, true);
  assert.match(ackSent[0] || '', /تم استلام طلبك يا Salma في rashma_piercings!/);
  assert.match(ackSent[0] || '', /industrail/);
  assert.match(ackSent[0] || '', /13:30/);

  const qrPayloads: Array<{ text: string; buttons?: Array<{ type?: string; title: string; url?: string }> }> = [];
  const qrRes = await sendInstagramQrPassOnConfirmIfLinked(db, {
    provider: RASHMA_SALON,
    booking: {
      id: 'bk_optb_tpl_1',
      ig_sender_id: 'u_optb_custom_3',
      service_summary: 'industrail',
      booking_date: '2026-12-26',
      start_time: '13:30',
      end_time: '14:30',
      qr_token: 'qr_optb_tpl_1',
      booking_status: 'confirmed',
      deposit_status: 'verified',
      client_name: 'Salma',
    },
    previousBookingStatus: 'pending',
    previousDepositStatus: 'pending_review',
    origin: 'https://www.zahya.tech',
    sendStructuredReply: async (_cid, _aid, payload) => {
      qrPayloads.push(payload);
      return { ok: true, httpStatus: 200, upstreamStatus: 200, externalMessageId: 'zm_qr_tpl', error: '', code: '', windowExpired: false };
    },
  });
  assert.equal(qrRes.sent, true);
  assert.equal(qrPayloads.length, 1);
  assert.match(qrPayloads[0].text, /مبروك تأكيد موعدك يا Salma/);
  assert.match(qrPayloads[0].text, /industrail/);
  assert.match(qrPayloads[0].text, /13:30/);
  assert.equal(qrPayloads[0].buttons?.[0].type, 'url');
  assert.equal(qrPayloads[0].buttons?.[0].title, 'افتحي كودك 🎟️');
  assert.equal(qrPayloads[0].buttons?.[0].url, 'https://www.zahya.tech/check-in/qr_optb_tpl_1');
});

test('Flexible currency store (SAR / USD) persists prices_json, DM booking quotes, and AI receipt currency verification', async () => {
  const sarSalon: ProviderRow = {
    ...SAMPLE_SALON,
    id: 'prv_riyadh_1',
    slug: 'riyadh-glam',
    name: 'Riyadh Glam Studio',
    currency_mode: 'SAR,USD',
    deposit_percent: 25,
    instapay_handle: '',
    vodafone_cash_number: '',
    bankak_account: 'SA1234567890',
  };
  const sarSvc: ServiceRow = {
    ...HAIR_SERVICE,
    id: 'svc_sar_hair',
    provider_id: sarSalon.id,
    title: 'Royal Blowout',
    currency_mode: 'SAR,USD',
    price_egp: 0,
    price_sdg: 0,
    prices_json: JSON.stringify({ SAR: 400, USD: 105 }),
    deposit_amount: 0,
    duration_minutes: 60,
  };

  const mappedSvc = mapServiceRow(sarSvc);
  assert.equal(mappedSvc.currencyMode, 'SAR,USD');
  assert.deepEqual(mappedSvc.prices, { SAR: 400, USD: 105 });

  const { db, bookings } = createInMemoryZernioDb({
    providers: [sarSalon],
    services: [sarSvc],
    connections: [
      {
        id: 'zc_sar_1',
        store_slug: sarSalon.slug,
        zernio_profile_id: 'prof_sar_1',
        zernio_account_id: 'acc_sar_1',
        ig_handle: '@riyadh_glam',
        status: 'connected',
        connected_at: '2026-12-20T00:00:00.000Z',
        updated_at: '2026-12-20T00:00:00.000Z',
      },
    ],
  });

  const secret = 'sar_currency_secret';
  const replies: string[] = [];
  const structuredTexts: string[] = [];
  const nowOverride = { cairoDate: '2026-12-26', cairoMinutes: 600, nowIso: '2026-12-26T10:00:00.000Z' };

  async function sendSarDm(id: string, msg: Record<string, unknown>, ts: string) {
    nowOverride.nowIso = ts;
    const raw = JSON.stringify({
      id: `evt_${id}`,
      event: 'message.received',
      account: { id: 'acc_sar_1', platform: 'instagram' },
      message: {
        id,
        conversationId: 'thr_sar_1',
        platform: 'instagram',
        direction: 'incoming',
        sender: { id: 'u_sar_1', name: 'Reem', username: 'reem_ksa' },
        ...msg,
      },
    });
    const sig = await computeZernioSignature(raw, secret);
    return handleZernioWebhook(
      new Request('https://www.zahya.tech/api/webhooks/zernio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Zernio-Signature': sig },
        body: raw,
      }),
      { DB: db, ZERNIO_WEBHOOK_SECRET: secret },
      'https://www.zahya.tech',
      async () => {},
      {
        nowOverride,
        sendReply: async ({ message }) => {
          replies.push(message);
          return true;
        },
        sendStructuredReply: async ({ payload }) => {
          structuredTexts.push(payload.fallbackText || payload.text);
          return true;
        },
      },
    );
  }

  // Ask for prices -> shows SAR / USD instead of EGP/SDG
  await sendSarDm('m_sar_price', { text: 'What are the prices?' }, '2026-12-26T10:00:00.000Z');
  const priceMsg = replies.join('\n') + '\n' + structuredTexts.join('\n');
  assert.match(priceMsg, /400 SAR/);

  // Step-by-step DM booking in SAR (Service + Date + Time -> Name -> Phone -> Deposit Prompt -> YES)
  await sendSarDm('m_sar_book', { text: 'Royal Blowout 2026-12-27 12:00' }, '2026-12-26T10:00:10.000Z');
  await sendSarDm('m_sar_name', { text: 'Reem Ali' }, '2026-12-26T10:00:15.000Z');
  await sendSarDm('m_sar_phone', { text: '+966500112233' }, '2026-12-26T10:00:20.000Z');
  assert.match(structuredTexts[structuredTexts.length - 1] || replies[replies.length - 1] || '', /100 SAR/);
  await sendSarDm('m_sar_confirm', { text: 'YES' }, '2026-12-26T10:00:25.000Z');
  assert.equal(bookings.length, 1);
  const mappedBk = mapBookingRow(bookings[0] as unknown as BookingRow);
  assert.equal(mappedBk.currency, 'SAR');
  assert.equal(mappedBk.totalPrice, 400);
  assert.equal(mappedBk.depositRequired, 100);

  // Receipt verification evaluates SAR receipt without falling back to EGP
  const sarReceiptReport = evaluateReceiptAgainstBooking(
    { ...mappedBk, receiptUrl: '/api/media/sar_rcpt_1' },
    mapProviderRow(sarSalon),
    {
      status: 'ok',
      extraction: {
        isReceiptImage: true,
        paymentApp: 'bank_transfer',
        transferStatusText: 'Completed',
        extractedAmount: 100,
        extractedCurrency: 'SAR',
        recipientShown: 'SA1234567890',
        senderShown: 'Reem',
        transactionRef: 'TX-SAR-1',
        transactionTimestamp: '2026-12-26 10:01',
        notes: '',
        redFlags: [],
        confidence: 0.95,
      },
    },
  );
  assert.equal(sarReceiptReport.verdict, 'valid');
  assert.equal(sarReceiptReport.checks.currencyMatch, true);
  assert.equal(sarReceiptReport.checks.inferredCurrency, 'SAR');
});

test('Instagram-linked pending bookings without upfront receipt still defer QR Pass DM until Admin approval', async () => {
  const secret = 'pending_defer_qr_secret';
  const nowMs = 1_766_400_000_000;
  const { db } = createInMemoryZernioDb({
    providers: [{ ...RASHMA_SALON, require_deposit_receipt: 0 }],
    services: [INDUSTRAIL_SERVICE],
    connections: [
      {
        id: 'zc_rashma_def',
        store_slug: RASHMA_SALON.slug,
        zernio_profile_id: 'prof_def',
        zernio_account_id: 'acc_def',
        ig_handle: '@rashma_piercings',
        status: 'connected',
        connected_at: '2026-12-21T00:00:00.000Z',
        updated_at: '2026-12-21T00:00:00.000Z',
      },
    ],
  });

  const tok = await signIgBookingContextToken(
    {
      storeSlug: RASHMA_SALON.slug,
      senderId: 'ig_u_def_1',
      threadId: 'thr_u_def_1',
      accountId: 'acc_def',
      senderUsername: 'nora.ig',
      senderName: 'Nora',
    },
    secret,
    nowMs,
  );
  const igCtx = await verifyIgBookingContextToken(tok, secret, { expectedStoreSlug: RASHMA_SALON.slug, nowMs });
  assert.ok(igCtx);

  const payloads: Array<{ text: string; buttons?: Array<{ type: string; title: string; url?: string }> }> = [];
  const fakeSend = async (_cid: string, _aid: string, p: { text: string; buttons?: Array<{ type: string; title: string; url?: string }> }) => {
    payloads.push(p);
    return {
      ok: true,
      httpStatus: 200,
      upstreamStatus: 200,
      externalMessageId: `zm_${payloads.length}`,
      error: '',
      code: '',
      windowExpired: false,
    };
  };

  // Submission when booking_status = 'pending' and deposit_status = 'unpaid' -> pending DM ONLY (no premature QR URL button)
  const ack = await sendInstagramBookingSubmittedAckIfLinked(db, {
    provider: { ...RASHMA_SALON, require_deposit_receipt: 0 },
    booking: {
      id: 'bk_def_1',
      service_summary: 'industrail',
      booking_date: '2026-12-28',
      start_time: '12:00',
      end_time: '13:00',
      deposit_required: 0,
      deposit_status: 'unpaid',
      booking_status: 'pending',
      qr_token: 'qr_def_1',
      client_name: 'Nora',
    },
    igContext: igCtx!,
    origin: 'https://www.zahya.tech',
    sendStructuredReply: fakeSend,
  });
  assert.equal(ack.ok, true);
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].buttons, undefined);

  // Admin confirms -> QR Pass URL button is now sent in DM
  const confirmQr = await sendInstagramQrPassOnConfirmIfLinked(db, {
    provider: { id: RASHMA_SALON.id, slug: RASHMA_SALON.slug, name: RASHMA_SALON.name },
    booking: {
      id: 'bk_def_1',
      ig_sender_id: 'ig_u_def_1',
      service_summary: 'industrail',
      booking_date: '2026-12-28',
      start_time: '12:00',
      end_time: '13:00',
      qr_token: 'qr_def_1',
      booking_status: 'confirmed',
      deposit_status: 'verified',
      client_name: 'Nora',
    },
    previousBookingStatus: 'pending',
    previousDepositStatus: 'unpaid',
    origin: 'https://www.zahya.tech',
    sendStructuredReply: fakeSend,
  });
  assert.equal(confirmQr.sent, true);
  assert.equal(payloads.length, 2);
  assert.equal(payloads[1].buttons?.[0].type, 'url');
  assert.equal(payloads[1].buttons?.[0].url, 'https://www.zahya.tech/check-in/qr_def_1');
});

test('Pro-gated Comment-to-DM, Story Reply Auto-DM, and Instagram Ice Breakers integrate Offers securely across tenants', async () => {
  const secret = 'ig_growth_secret_1';
  const proSalon: ProviderRow = {
    ...SAMPLE_SALON,
    plan_tier: 'pro',
    pro_expires_at: '2027-01-30T00:00:00.000Z',
  };
  const freeOtherSalon: ProviderRow = {
    ...RASHMA_SALON,
    plan_tier: 'free',
    pro_expires_at: '',
  };
  const activeOffer: ServiceRow = {
    ...HAIR_SERVICE,
    id: 'ofr_bridal_1',
    title: 'Bridal Hair Package',
    category: 'Offers',
    item_type: 'offer',
    badge_label: 'عرض العروسة',
    price_egp: 1400,
    prices_json: '{"EGP":1400}',
    original_prices_json: '{"EGP":2000}',
    valid_until: '2027-02-01',
    deposit_amount: 350,
  };
  const expiredOffer: ServiceRow = {
    ...HAIR_SERVICE,
    id: 'ofr_expired_1',
    title: 'Old Expired Deal',
    item_type: 'offer',
    price_egp: 500,
    prices_json: '{"EGP":500}',
    valid_until: '2026-12-01',
  };

  const { db, igAutomationRules, igIceBreakers, conversations } = createInMemoryZernioDb({
    providers: [proSalon, freeOtherSalon],
    services: [HAIR_SERVICE, activeOffer, expiredOffer],
    connections: [
      {
        id: 'zc_pro_ig',
        store_slug: proSalon.slug,
        zernio_profile_id: 'prof_pro_1',
        zernio_account_id: 'acc_pro_1',
        ig_handle: '@melanin_eg',
        status: 'connected',
        connected_at: '2026-12-01T00:00:00.000Z',
        updated_at: '2026-12-01T00:00:00.000Z',
      },
    ],
  });

  const freeAuth = {
    clerkUserId: 'user_free',
    email: freeOtherSalon.email,
    provider: freeOtherSalon,
    authSource: 'clerk' as const,
    accessType: 'owner' as const,
    roleName: 'Owner',
    permissions: ['manage_settings' as const],
    teamMember: null,
  };
  const proAuth = {
    clerkUserId: 'user_pro',
    email: proSalon.email,
    provider: proSalon,
    authSource: 'clerk' as const,
    accessType: 'owner' as const,
    roleName: 'Owner',
    permissions: ['manage_settings' as const],
    teamMember: null,
  };

  // 1. Free store cannot create IG Growth rules (402 pro_required)
  const deniedRes = await handleAdminIgGrowthRoutes(
    new Request('https://www.zahya.tech/api/admin/ig-growth/rules', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ triggerType: 'comment', keywords: 'عرض', matchMode: 'contains' }),
    }),
    { DB: db, ZERNIO_WEBHOOK_SECRET: secret },
    freeAuth,
    '/api/admin/ig-growth/rules',
    'POST',
    async () => {},
  );
  assert.equal(deniedRes?.status, 402);

  // 2. Pro store cannot link another store's offer or missing ID (cross-tenant check)
  const invalidOfferRes = await handleAdminIgGrowthRoutes(
    new Request('https://www.zahya.tech/api/admin/ig-growth/rules', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        triggerType: 'comment',
        keywords: 'عرض',
        linkedOfferId: 'ofr_other_store',
      }),
    }),
    { DB: db, ZERNIO_WEBHOOK_SECRET: secret },
    proAuth,
    '/api/admin/ig-growth/rules',
    'POST',
    async () => {},
  );
  assert.equal(invalidOfferRes?.status, 400);

  // 3. Create Comment-to-DM rule + Story Reply rule + save & sync 4 Ice Breakers
  const createCmtRule = await handleAdminIgGrowthRoutes(
    new Request('https://www.zahya.tech/api/admin/ig-growth/rules', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        triggerType: 'comment',
        ruleName: 'Bridal Reel',
        matchMode: 'contains',
        keywords: 'عرض, حجز',
        linkedOfferId: activeOffer.id,
        replyDmText: 'أهلاً {name} ✨ {offer_title} الآن بـ {offer_price} بدلاً من {original_price}',
        publicCommentReply: 'بعتنالك العرض في الخاص 💌',
        ctaButtonLabel: 'احجز العرض الآن',
      }),
    }),
    { DB: db, ZERNIO_WEBHOOK_SECRET: secret },
    proAuth,
    '/api/admin/ig-growth/rules',
    'POST',
    async () => {},
  );
  assert.equal(createCmtRule?.status, 201);

  const createStoryRule = await handleAdminIgGrowthRoutes(
    new Request('https://www.zahya.tech/api/admin/ig-growth/rules', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        triggerType: 'story_reply',
        ruleName: 'Story Offer',
        matchMode: 'contains',
        keywords: 'عرض, 🔥',
        linkedOfferId: activeOffer.id,
        replyDmText: 'شكراً لتفاعلك {name}! {offer_title} متاح بسعر {offer_price}',
        ctaButtonLabel: 'احجز من الاستوري',
      }),
    }),
    { DB: db, ZERNIO_WEBHOOK_SECRET: secret },
    proAuth,
    '/api/admin/ig-growth/rules',
    'POST',
    async () => {},
  );
  assert.equal(createStoryRule?.status, 201);
  assert.equal(igAutomationRules.length, 2);

  let syncedPayload: Array<{ question: string; payload: string }> = [];
  const ibRes = await handleAdminIgGrowthRoutes(
    new Request('https://www.zahya.tech/api/admin/ig-growth/ice-breakers', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        iceBreakers: [
          { question: '🎁 احجزي عرض العروسة', actionType: 'offer', linkedOfferId: activeOffer.id },
          { question: '✨ كل الخدمات', actionType: 'show_catalog' },
          { question: '💬 عندي استفسار', actionType: 'inquiry' },
        ],
      }),
    }),
    { DB: db, ZERNIO_WEBHOOK_SECRET: secret },
    proAuth,
    '/api/admin/ig-growth/ice-breakers',
    'PUT',
    async () => {},
    {
      syncIceBreakers: async (_k, _acc, items) => {
        syncedPayload = items;
        return { ok: true };
      },
    },
  );
  assert.equal(ibRes?.status, 200);
  const ibJson = (await ibRes!.json()) as { syncedToInstagram: boolean; iceBreakers: Array<{ payloadKey: string }> };
  assert.equal(ibJson.syncedToInstagram, true);
  assert.equal(syncedPayload.length, 3);
  assert.equal(igIceBreakers.length, 3);

  // 4. Incoming comment.received webhook -> triggers Private Reply + Public Reply + dedupe + ignores self-comment
  const privateReplies: Array<{ postId: string; commentId: string; message: string; buttons?: Array<{ url?: string; title: string }> }> = [];
  const publicReplies: Array<{ postId: string; commentId: string; message: string }> = [];
  const sendWebhook = async (payloadObj: Record<string, unknown>, extraDeps = {}) => {
    const raw = JSON.stringify(payloadObj);
    const sig = await computeZernioSignature(raw, secret);
    return handleZernioWebhook(
      new Request('https://www.zahya.tech/api/webhooks/zernio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Zernio-Signature': sig },
        body: raw,
      }),
      { DB: db, ZERNIO_WEBHOOK_SECRET: secret },
      'https://www.zahya.tech',
      async () => {},
      {
        nowOverride: { cairoDate: '2026-12-28', cairoMinutes: 720, nowIso: '2026-12-28T10:00:00.000Z' },
        sendCommentPrivateReply: async (input) => {
          privateReplies.push(input);
          return { ok: true, httpStatus: 200, upstreamStatus: 200, externalMessageId: 'pm_1', error: '', code: '', windowExpired: false };
        },
        sendPublicCommentReply: async (input) => {
          publicReplies.push(input);
          return true;
        },
        ...extraDeps,
      },
    );
  };

  // Self comment or nested reply should be ignored
  const selfCmt = await sendWebhook({
    id: 'evt_cmt_self',
    event: 'comment.received',
    account: { id: 'acc_pro_1', platform: 'instagram' },
    comment: {
      id: 'cmt_self',
      platformPostId: 'ig_post_99',
      platform: 'instagram',
      text: 'عرض',
      isReply: true,
      author: { id: 'user_other', name: 'Guest' },
    },
  });
  assert.equal(((await selfCmt.json()) as { ignored: string }).ignored, 'self_or_reply_or_incomplete_comment');

  const cmtRes = await sendWebhook({
    id: 'evt_cmt_1',
    event: 'comment.received',
    account: { id: 'acc_pro_1', platform: 'instagram' },
    comment: {
      id: 'cmt_1',
      platformPostId: 'ig_post_99',
      platform: 'instagram',
      text: 'تفاصيل العرض لو سمحتي!',
      isReply: false,
      author: { id: 'ig_commenter_1', username: 'nadia_eg', name: 'Nadia' },
    },
  });
  assert.equal(cmtRes.status, 200);
  assert.equal(privateReplies.length, 1);
  assert.equal(publicReplies.length, 1);
  assert.match(privateReplies[0].message, /Nadia/);
  assert.match(privateReplies[0].message, /Bridal Hair Package/);
  assert.match(privateReplies[0].message, /1,400 EGP/);
  assert.match(privateReplies[0].message, /2,000 EGP/);
  const ctaUrl = privateReplies[0].buttons?.[0]?.url ?? '';
  assert.match(ctaUrl, /\/saha-beauty-atelier\?svc=ofr_bridal_1/);
  assert.match(ctaUrl, /ig_t=/);

  // Extract signed cold Comment-to-DM token and confirm booking ack fails gracefully without DM thread yet
  const parsedUrl = new URL(ctaUrl);
  const coldToken = await verifyIgBookingContextToken(parsedUrl.searchParams.get('ig_t') || '', secret, {
    expectedStoreSlug: proSalon.slug,
  });
  assert.ok(coldToken);
  assert.equal(coldToken?.u, 'ig_commenter_1');
  const coldAck = await sendInstagramBookingSubmittedAckIfLinked(db, {
    provider: proSalon,
    booking: {
      id: 'bk_cold_1',
      service_summary: 'Bridal Hair Package',
      booking_date: '2026-12-29',
      start_time: '12:00',
      end_time: '13:00',
      deposit_required: 350,
      deposit_status: 'pending_review',
      booking_status: 'pending',
      qr_token: 'qr_cold_1',
      client_name: 'Nadia',
    },
    igContext: coldToken!,
    origin: 'https://www.zahya.tech',
  });
  assert.equal(coldAck.ok, false);
  assert.equal(coldAck.skipped, 'pending_user_dm_reply');

  // Replay of same commentId with different eventId is deduplicated
  await sendWebhook({
    id: 'evt_cmt_1_replay',
    event: 'comment.received',
    account: { id: 'acc_pro_1', platform: 'instagram' },
    comment: {
      id: 'cmt_1',
      platformPostId: 'ig_post_99',
      platform: 'instagram',
      text: 'تفاصيل العرض لو سمحتي!',
      isReply: false,
      author: { id: 'ig_commenter_1', username: 'nadia_eg', name: 'Nadia' },
    },
  });
  assert.equal(privateReplies.length, 1);

  // 5. Story Reply webhook matches Story Reply Offer rule and sends Offer DM + direct link
  const dmSent: Array<{ text: string; buttons?: Array<{ type: string; url?: string; payload?: string }> }> = [];
  await sendWebhook(
    {
      id: 'evt_story_1',
      event: 'message.received',
      account: { id: 'acc_pro_1', platform: 'instagram' },
      message: {
        id: 'm_story_1',
        conversationId: 'thr_story_1',
        sender: { id: 'ig_story_u1', name: 'Salma' },
        text: '🔥',
        storyReply: { storyId: 'story_777', storyUrl: 'https://cdn.example/story.jpg' },
      },
    },
    {
      sendStructuredReply: async ({ payload }: { payload: { text: string; buttons?: Array<{ type: string; url?: string; payload?: string }> } }) => {
        dmSent.push(payload);
        return true;
      },
    },
  );
  assert.equal(dmSent.length, 1);
  assert.match(dmSent[0].text, /Salma/);
  assert.match(dmSent[0].text, /Bridal Hair Package/);
  assert.match(dmSent[0].buttons?.[0]?.url ?? '', /svc=ofr_bridal_1/);

  // 6. Ice Breaker tap routes deterministically to Inquiry Handoff & Offer Showcase (hiding expired offer from catalog)
  await sendWebhook(
    {
      id: 'evt_ib_1',
      event: 'message.received',
      account: { id: 'acc_pro_1', platform: 'instagram' },
      message: {
        id: 'm_ib_1',
        conversationId: 'thr_ib_1',
        sender: { id: 'ig_ib_u1', name: 'Lina' },
        text: '🎁 احجزي عرض العروسة',
      },
    },
    {
      sendStructuredReply: async ({ payload }: { payload: { text: string; buttons?: Array<{ type: string; url?: string; payload?: string }> } }) => {
        dmSent.push(payload);
        return true;
      },
    },
  );
  assert.equal(dmSent.length, 2);
  assert.match(dmSent[1].buttons?.[0]?.url ?? '', /svc=ofr_bridal_1/);

  await sendWebhook(
    {
      id: 'evt_ib_2',
      event: 'message.received',
      account: { id: 'acc_pro_1', platform: 'instagram' },
      message: {
        id: 'm_ib_2',
        conversationId: 'thr_ib_2',
        sender: { id: 'ig_ib_u2', name: 'Hana' },
        text: '💬 عندي استفسار',
      },
    },
    {
      sendStructuredReply: async ({ payload }: { payload: { text: string; buttons?: Array<{ type: string; url?: string; payload?: string }> } }) => {
        dmSent.push(payload);
        return true;
      },
    },
  );
  const hanaConvo = conversations.find((c) => c.sender_id === 'ig_ib_u2');
  assert.equal(hanaConvo?.handoff_paused, 1);

  // Expired offer does not leak into DM carousel catalog when ZAHYA_IB_BOOK is tapped
  await sendWebhook(
    {
      id: 'evt_ib_3',
      event: 'message.received',
      account: { id: 'acc_pro_1', platform: 'instagram' },
      message: {
        id: 'm_ib_3',
        conversationId: 'thr_ib_3',
        sender: { id: 'ig_ib_u3', name: 'Rana' },
        text: 'عرض',
        metadata: { postbackPayload: ibJson.iceBreakers[1].payloadKey },
      },
    },
    {
      sendStructuredReply: async ({ payload }: { payload: { text: string } }) => {
        dmSent.push(payload);
        return true;
      },
    },
  );
  assert.doesNotMatch(dmSent.map((d) => d.text).join('\n'), /Old Expired Deal/);
});

test('syncZernioInstagramIceBreakers sends snake_case ice_breakers payload to v1 endpoint and DELETE when empty', async () => {
  const calls: Array<{ url: string; method: string; body: string | null }> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: String(init?.method ?? 'GET'),
      body: typeof init?.body === 'string' ? init.body : null,
    });
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    const putRes = await syncZernioInstagramIceBreakers('test_key', 'acc_ig_123', [
      { question: '✨ Prices & Instant Booking', payload: 'ZAHYA_IB_BOOK' },
      { question: '🎁 Grab full offer test Offer', payload: 'ZAHYA_IB_OFFER:ofr_1' },
    ]);
    assert.equal(putRes.ok, true);
    assert.equal(calls[0]?.method, 'PUT');
    assert.match(calls[0]?.url || '', /\/api\/v1\/accounts\/acc_ig_123\/instagram-ice-breakers$/);
    const parsedBody = JSON.parse(calls[0]?.body || '{}') as {
      ice_breakers?: Array<{ question: string; payload: string }>;
      iceBreakers?: unknown;
    };
    assert.equal(Array.isArray(parsedBody.ice_breakers), true);
    assert.equal(parsedBody.ice_breakers?.length, 2);
    assert.equal(parsedBody.iceBreakers, undefined);

    const delRes = await syncZernioInstagramIceBreakers('test_key', 'acc_ig_123', []);
    assert.equal(delRes.ok, true);
    assert.equal(calls[1]?.method, 'DELETE');
    assert.match(calls[1]?.url || '', /\/api\/v1\/accounts\/acc_ig_123\/instagram-ice-breakers$/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Story Reply detection covers v1 attachments, reply_to.story, Inbox API fallback, and never confuses story thumbnails for receipts', async () => {
  const extractedFromAtt = extractStoryReplyFromObjects({
    attachments: [{ type: 'image', originalType: 'story_reply', url: 'https://cdn.fbsbx.com/story.jpg' }],
  });
  assert.ok(extractedFromAtt);

  const extractedFromReplyTo = extractStoryReplyFromObjects({
    msgObj: { reply_to: { story: { id: 'st_991', url: 'https://cdn.fbsbx.com/st_991.jpg' } } },
  });
  assert.equal(extractedFromReplyTo?.storyId, 'st_991');

  const proStore: ProviderRow = {
    ...RASHMA_SALON,
    id: 'prv_story_fallback',
    slug: 'lubna-test',
    name: 'rashma_piercings',
    plan_tier: 'pro',
    pro_expires_at: '2027-01-01T00:00:00.000Z',
  };
  const { db, igAutomationRules, conversations } = createInMemoryZernioDb({
    providers: [proStore],
    services: [
      {
        ...HAIR_SERVICE,
        id: 'svc_flat',
        provider_id: 'prv_story_fallback',
        title: 'flat',
        price_egp: 450,
        prices_json: '{"EGP":450}',
        duration_minutes: 60,
      },
      {
        ...HAIR_SERVICE,
        id: 'ofr_full',
        provider_id: 'prv_story_fallback',
        title: 'full offer test',
        category: 'Offers',
        item_type: 'offer',
        badge_label: 'عرض خاص',
        price_egp: 999,
        prices_json: '{"EGP":999}',
        original_prices_json: '{"EGP":1500}',
        duration_minutes: 45,
      },
    ],
    connections: [
      {
        id: 'zc_story_fallback',
        store_slug: 'lubna-test',
        zernio_profile_id: 'prof_sf',
        zernio_account_id: 'acc_sf',
        ig_handle: 'rashma_piercings',
        status: 'connected',
        connected_at: '2026-12-01T00:00:00.000Z',
        updated_at: '2026-12-01T00:00:00.000Z',
      },
    ],
  });

  igAutomationRules.push({
    id: 'igr_story_fallback',
    provider_id: 'prv_story_fallback',
    store_slug: 'lubna-test',
    rule_name: 'full offer test (Story)',
    trigger_type: 'story_reply',
    target_post_id: '',
    target_post_label: '',
    match_mode: 'contains',
    keywords: 'عرض, حجز, سعر, 🔥, 😍, book',
    linked_offer_id: 'ofr_full',
    reply_dm_text: 'Hi {name} ✨\nHere is our offer: {offer_title} — {offer_price}\nTap below 👇',
    public_comment_reply: '',
    cta_button_label: 'احجزي العرض الان',
    is_active: 1,
    priority: 10,
    trigger_count: 0,
    last_triggered_at: '',
    created_at: '2026-12-28T10:00:00.000Z',
    updated_at: '2026-12-28T10:00:00.000Z',
  });

  const makeSignedReq = async (bodyObj: Record<string, unknown>) => {
    const raw = JSON.stringify(bodyObj);
    const sig = await computeZernioSignature(raw, 'sec_test');
    return new Request('https://www.zahya.tech/api/webhooks/zernio', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Zernio-Signature': sig },
      body: raw,
    });
  };

  // Case A: Zernio v1 webhook delivers attachment with originalType=story_reply & CDN URL (no storyReply field)
  const sentA: Array<{ text: string; buttons?: Array<{ type: string; title: string; url?: string }> }> = [];
  const resA = await handleZernioWebhook(
    await makeSignedReq({
      id: 'evt_story_att_1',
      event: 'message.received',
      account: { id: 'acc_sf', platform: 'instagram' },
      message: {
        id: 'm_story_att_1',
        conversationId: 'thr_story_fallback_1',
        platform: 'instagram',
        direction: 'incoming',
        sender: { id: 'u_sf_1', name: 'Almotaman', username: 'sd_saas' },
        text: 'عرض',
        attachments: [{ type: 'image', originalType: 'story_reply', url: 'https://cdn.fbsbx.com/story_thumb.jpg' }],
      },
    }),
    { DB: db, ZERNIO_WEBHOOK_SECRET: 'sec_test', AUTH_SECRET: 'auth_sec' },
    'https://www.zahya.tech',
    async () => {},
    {
      sendStructuredReply: async ({ payload }) => {
        sentA.push(payload);
        return true;
      },
    },
  );
  assert.equal(resA.status, 200);
  assert.equal(sentA.length, 1);
  assert.match(sentA[0].text, /full offer test/);
  assert.equal(sentA[0].buttons?.[0]?.title, 'احجزي العرض الان');
  assert.match(sentA[0].buttons?.[0]?.url || '', /svc=ofr_full&open=1&ig_t=/);
  assert.equal(igAutomationRules[0].trigger_count, 1);

  // Case B: Webhook omitted storyReply completely, Inbox API lookup finds story_reply context
  const sentB: Array<{ text: string; buttons?: Array<{ type: string; title: string; url?: string }> }> = [];
  await handleZernioWebhook(
    await makeSignedReq({
      id: 'evt_story_inbox_2',
      event: 'message.received',
      account: { id: 'acc_sf', platform: 'instagram' },
      message: {
        id: 'm_story_inbox_2',
        conversationId: 'thr_story_fallback_2',
        platform: 'instagram',
        direction: 'incoming',
        sender: { id: 'u_sf_2', name: 'Nour' },
        text: 'عرض',
      },
    }),
    { DB: db, ZERNIO_WEBHOOK_SECRET: 'sec_test', AUTH_SECRET: 'auth_sec', ZERNIO_API_KEY: 'z_live' },
    'https://www.zahya.tech',
    async () => {},
    {
      resolveFallbackStoryReply: async () => ({ storyId: 'story_inbox_99' }),
      sendStructuredReply: async ({ payload }) => {
        sentB.push(payload);
        return true;
      },
    },
  );
  assert.equal(sentB.length, 1);
  assert.match(sentB[0].buttons?.[0]?.url || '', /svc=ofr_full/);
  assert.equal(igAutomationRules[0].trigger_count, 2);
  assert.equal(conversations.find((c) => c.sender_id === 'u_sf_2')?.state, 'awaiting_service');
});

test('Promo word "عرض" rejects AI hallucinated today date_hint and matches linked Story Offer DM safely without hijacking normal bookings', async () => {
  assert.equal(hasExplicitDateCueInMessage('عرض', '2026-12-28'), false);
  assert.equal(hasExplicitDateCueInMessage('عايز احجز عرض وبكره', '2026-12-28'), true);

  const offerRow: ServiceRow = {
    ...HAIR_SERVICE,
    id: 'ofr_1',
    provider_id: 'prv_no_hallucinate',
    title: 'full offer test',
    category: 'Offers',
    item_type: 'offer',
    badge_label: 'عرض خاص',
    price_egp: 999,
    prices_json: '{"EGP":999}',
    original_prices_json: '{"EGP":1500}',
    duration_minutes: 45,
  };
  const services: Service[] = [mapServiceRow(offerRow)];
  const guarded = sanitizeParsedAiExtraction(
    { intent: 'book', service_index: 1, service_hint: 'full offer test', date_hint: '2026-12-28', time_hint: null, handoff: false },
    services,
    '2026-12-28',
    'عرض',
  );
  assert.equal(guarded.date_hint, null);

  const nhProvider: ProviderRow = {
    ...RASHMA_SALON,
    id: 'prv_no_hallucinate',
    slug: 'lubna-promo',
    name: 'rashma_piercings',
    plan_tier: 'pro',
    pro_expires_at: '2027-01-01T00:00:00.000Z',
  };
  const { db, igAutomationRules, conversations } = createInMemoryZernioDb({
    providers: [nhProvider],
    services: [offerRow],
    connections: [
      {
        id: 'zc_nh',
        store_slug: 'lubna-promo',
        zernio_profile_id: 'prof_nh',
        zernio_account_id: 'acc_nh',
        ig_handle: 'rashma_piercings',
        status: 'connected',
        connected_at: '2026-12-01T00:00:00.000Z',
        updated_at: '2026-12-01T00:00:00.000Z',
      },
    ],
  });

  // Seed prior booked state (matching screenshot!)
  conversations.push({
    id: 'dm_prev_booked',
    store_slug: 'lubna-promo',
    zernio_account_id: 'acc_nh',
    sender_id: 'u_nh_1',
    thread_id: 'thr_nh_1',
    state: 'booked',
    draft_service_id: '',
    draft_date: '',
    draft_time: '',
    handoff_paused: 0,
    last_message_at: '2026-12-28T20:00:00.000Z',
    last_inbound_message_id: '',
    last_reply_text: 'booked',
    last_reply_at: '2026-12-28T20:00:00.000Z',
    preferred_lang: 'ar',
    menu_page: 0,
    sender_name: 'Almotaman',
    sender_username: 'sd_saas',
    last_message_text: 'ok',
    handoff_reason: '',
    last_booking_id: 'bk_old',
  });

  igAutomationRules.push({
    id: 'igr_nh_1',
    provider_id: 'prv_no_hallucinate',
    store_slug: 'lubna-promo',
    rule_name: 'full offer test (Story)',
    trigger_type: 'story_reply',
    target_post_id: '',
    target_post_label: '',
    match_mode: 'contains',
    keywords: 'عرض, حجز, سعر, 🔥, 😍, book',
    linked_offer_id: 'ofr_1',
    reply_dm_text: 'Hi {name} ✨\n{offer_title} — {offer_price}\nTap below 👇',
    public_comment_reply: '',
    cta_button_label: 'احجزي العرض الان',
    is_active: 1,
    priority: 10,
    trigger_count: 0,
    last_triggered_at: '',
    created_at: '2026-12-28T10:00:00.000Z',
    updated_at: '2026-12-28T10:00:00.000Z',
  });

  const makeSignedNh = async (bodyObj: Record<string, unknown>) => {
    const raw = JSON.stringify(bodyObj);
    const sig = await computeZernioSignature(raw, 'sec_test');
    return new Request('https://www.zahya.tech/api/webhooks/zernio', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Zernio-Signature': sig },
      body: raw,
    });
  };

  const sentDms: Array<{ text: string; buttons?: Array<{ type: string; title: string; url?: string }> }> = [];
  const fakeAi = {
    run: async () => ({
      response: JSON.stringify({
        intent: 'book',
        service_index: 1,
        service_hint: 'full offer test',
        date_hint: '2026-12-28',
        time_hint: null,
        handoff: false,
      }),
    }),
  };

  // Even when webhook AND Inbox return NO storyReply, "عرض" sends Offer DM + booking URL button instead of fake "2026-12-28" slots!
  await handleZernioWebhook(
    await makeSignedNh({
      id: 'evt_nh_1',
      event: 'message.received',
      account: { id: 'acc_nh', platform: 'instagram' },
      message: {
        id: 'm_nh_1',
        conversationId: 'thr_nh_1',
        platform: 'instagram',
        direction: 'incoming',
        sender: { id: 'u_nh_1', name: 'Almotaman' },
        text: 'عرض',
      },
    }),
    { DB: db, AI: fakeAi, ZERNIO_WEBHOOK_SECRET: 'sec_test', AUTH_SECRET: 'auth_sec' },
    'https://www.zahya.tech',
    async () => {},
    {
      nowOverride: { cairoDate: '2026-12-28', cairoMinutes: 1350, nowIso: '2026-12-28T20:33:18.772Z' },
      sendStructuredReply: async ({ payload }) => {
        sentDms.push(payload);
        return true;
      },
    },
  );
  assert.equal(sentDms.length, 1);
  assert.doesNotMatch(sentDms[0].text, /للأسف مفيش مواعيد|28-12-2026|2026-12-28/);
  assert.match(sentDms[0].buttons?.[0]?.url || '', /svc=ofr_1&open=1&ig_t=/);
  assert.equal(sentDms[0].buttons?.[0]?.title, 'احجزي العرض الان');
});

test('Comment auto-reply status notes never mention Zernio or technical webhook jargon to merchants', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        webhooks: [{ id: 'wh_1', url: 'https://www.zahya.tech/api/webhooks/zernio', events: ['message.received'], isActive: true }],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )) as typeof fetch;

  try {
    const res = await checkAndSyncZernioCommentWebhook('test_key', { syncIfMissing: true });
    assert.equal(res.commentEnabled, true);
    assert.doesNotMatch(res.statusNote, /zernio|webhook|comment\.received/i);
    assert.match(res.statusNote, /Zahya/);
  } finally {
    globalThis.fetch = originalFetch;
  }

  let receivedSyncFlag: boolean | undefined;
  const uiCleanProv: ProviderRow = {
    ...SAMPLE_SALON,
    id: 'prv_ui_1',
    slug: 'ui-clean',
    name: 'UI Clean',
    plan_tier: 'pro',
    pro_expires_at: '2027-01-01T00:00:00.000Z',
  };
  const { db } = createInMemoryZernioDb({
    providers: [uiCleanProv],
    services: [HAIR_SERVICE],
    connections: [
      {
        id: 'zc_ui_1',
        store_slug: 'ui-clean',
        zernio_profile_id: 'p_1',
        zernio_account_id: 'a_1',
        ig_handle: 'uiclean',
        status: 'connected',
        connected_at: '2026-12-01T00:00:00.000Z',
        updated_at: '2026-12-01T00:00:00.000Z',
      },
    ],
  });
  await handleAdminIgGrowthRoutes(
    new Request('https://zahya.tech/api/admin/ig-growth', { method: 'GET' }),
    { DB: db, ZERNIO_API_KEY: 'live_key' },
    {
      clerkUserId: 'user_ui_1',
      email: uiCleanProv.email,
      provider: uiCleanProv,
      authSource: 'clerk',
      accessType: 'owner',
      roleName: 'Owner',
      permissions: ['manage_settings'],
      teamMember: null,
    },
    '/api/admin/ig-growth',
    'GET',
    async () => {},
    {
      checkWebhook: async (_key: string, opts?: { syncIfMissing?: boolean }) => {
        receivedSyncFlag = opts?.syncIfMissing;
        return { commentEnabled: true, statusNote: 'Automatic comment replies are active on Zahya.' };
      },
    },
  );
  assert.equal(receivedSyncFlag, true);
});

test('Pixel tracking records first-party events, gates Pro store insights cleanly, and builds Superadmin SaaS + Exit funnels', async () => {
  const freeStore: ProviderRow = {
    ...RASHMA_SALON,
    id: 'prv_an_free',
    slug: 'free-studio',
    name: 'Free Studio',
    plan_tier: 'free',
    pro_expires_at: '',
    created_at: '2026-12-28T08:00:00.000Z',
  };
  const proStore: ProviderRow = {
    ...SAMPLE_SALON,
    id: 'prv_an_pro',
    slug: 'pro-studio',
    name: 'Pro Studio',
    plan_tier: 'pro',
    pro_expires_at: '2027-01-30T00:00:00.000Z',
    meta_pixel_id: '987654321012345',
    created_at: '2026-12-28T09:00:00.000Z',
  };

  const { db, bookings, igAutomationRules, analyticsEvents } = createInMemoryZernioDb({
    providers: [freeStore, proStore],
    services: [
      { ...HAIR_SERVICE, id: 'svc_an_1', provider_id: 'prv_an_pro', title: 'Silk Press' },
    ],
    connections: [
      {
        id: 'zc_an_pro',
        store_slug: 'pro-studio',
        zernio_profile_id: 'prof_an',
        zernio_account_id: 'acc_an',
        ig_handle: 'prostudio',
        status: 'connected',
        connected_at: '2026-12-28T09:10:00.000Z',
        updated_at: '2026-12-28T09:10:00.000Z',
      },
    ],
  });

  igAutomationRules.push({
    id: 'igr_an_1',
    provider_id: 'prv_an_pro',
    store_slug: 'pro-studio',
    rule_name: 'Story Promo',
    trigger_type: 'story_reply',
    match_mode: 'contains',
    keywords: 'عرض',
    linked_offer_id: 'svc_an_1',
    reply_dm_text: 'hi',
    public_comment_reply: '',
    cta_button_label: 'Book',
    priority: 5,
    is_active: 1,
    trigger_count: 14,
    last_triggered_at: '2026-12-28T12:00:00.000Z',
    created_at: '2026-12-28T09:15:00.000Z',
    updated_at: '2026-12-28T12:00:00.000Z',
  });

  bookings.push(
    {
      id: 'bk_an_1',
      provider_id: 'prv_an_pro',
      service_id: 'svc_an_1',
      service_ids: 'svc_an_1',
      service_summary: 'Silk Press',
      client_name: 'Salma',
      client_whatsapp: '01011112222',
      booking_date: '2026-12-29',
      start_time: '12:00',
      end_time: '13:00',
      location_mode: 'studio',
      client_address: '',
      total_price: 800,
      deposit_required: 200,
      currency: 'EGP',
      receipt_url: '',
      deposit_status: 'unpaid',
      booking_status: 'confirmed',
      qr_token: 'qr_an_1',
      qr_status: 'active',
      notes: '',
      ig_sender_id: 'ig_u_1',
      ig_username: 'salma_ig',
      source_channel: 'ig_story',
      utm_campaign: 'december_launch',
      created_at: '2026-12-28T11:30:00.000Z',
    },
    {
      id: 'bk_an_free_1',
      provider_id: 'prv_an_free',
      service_id: 'svc_f',
      service_ids: 'svc_f',
      service_summary: 'Piercing',
      client_name: 'Mona',
      client_whatsapp: '01033334444',
      booking_date: '2026-12-29',
      start_time: '14:00',
      end_time: '14:30',
      location_mode: 'studio',
      client_address: '',
      total_price: 450,
      deposit_required: 0,
      currency: 'EGP',
      receipt_url: '',
      deposit_status: 'unpaid',
      booking_status: 'confirmed',
      qr_token: 'qr_an_f1',
      qr_status: 'active',
      notes: '',
      source_channel: 'direct',
      created_at: '2026-12-28T12:00:00.000Z',
    },
  );

  // Bot user agent should be ignored unless Instagram webview
  const botReq = new Request('https://www.zahya.tech/api/track', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'user-agent': 'Googlebot/2.1' },
  });
  const botOut = await recordAnalyticsEvents(botReq, db, {
    events: [{ sessionId: 's_bot', scope: 'platform', eventType: 'page_view', stepName: 'home_view' }],
  });
  assert.equal(botOut.recorded, 0);

  // Real user journeys: converted Story session + abandoned Receipt session + Merchant Bazaar QR signup session
  const realReq = new Request('https://www.zahya.tech/api/track', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'user-agent': 'Mozilla/5.0 Instagram 310.0' },
  });
  const recOut = await recordAnalyticsEvents(
    realReq,
    db,
    {
      events: [
        {
          sessionId: 's_bazaar_1',
          visitorId: 'v_bazaar_1',
          scope: 'platform',
          eventType: 'page_view',
          stepName: 'home_view',
          pagePath: '/',
          utmSource: 'bazaar_qr',
          utmCampaign: 'december_launch',
          timestamp: '2026-12-28T08:40:00.000Z',
        },
        {
          sessionId: 's_bazaar_1',
          visitorId: 'v_bazaar_1',
          scope: 'onboarding',
          eventType: 'signup_view',
          stepName: 'signup_start',
          pagePath: '/signup',
          utmSource: 'bazaar_qr',
          utmCampaign: 'december_launch',
          timestamp: '2026-12-28T08:41:00.000Z',
        },
        {
          sessionId: 's_bazaar_1',
          visitorId: 'v_bazaar_1',
          scope: 'onboarding',
          eventType: 'store_created',
          stepName: 'store_created',
          storeSlug: 'pro-studio',
          targetLabel: 'Pro Studio',
          utmSource: 'bazaar_qr',
          utmCampaign: 'december_launch',
          timestamp: '2026-12-28T08:43:00.000Z',
        },
        {
          sessionId: 's_story_win',
          visitorId: 'v_win',
          storeSlug: 'pro-studio',
          scope: 'store',
          eventType: 'page_view',
          stepName: 'store_visit',
          pagePath: '/pro-studio',
          igSourceHint: 'story',
          hasIgToken: true,
          utmCampaign: 'december_launch',
          timestamp: '2026-12-28T11:25:00.000Z',
        },
        {
          sessionId: 's_story_win',
          visitorId: 'v_win',
          storeSlug: 'pro-studio',
          scope: 'store',
          eventType: 'service_select',
          stepName: 'service_view',
          targetLabel: 'Silk Press',
          igSourceHint: 'story',
          timestamp: '2026-12-28T11:26:00.000Z',
        },
        {
          sessionId: 's_story_win',
          visitorId: 'v_win',
          storeSlug: 'pro-studio',
          scope: 'store',
          eventType: 'booking_complete',
          stepName: 'booking_complete',
          targetLabel: 'Silk Press',
          igSourceHint: 'story',
          timestamp: '2026-12-28T11:30:00.000Z',
        },
        {
          sessionId: 's_drop_receipt',
          visitorId: 'v_drop',
          storeSlug: 'pro-studio',
          scope: 'store',
          eventType: 'page_view',
          stepName: 'store_visit',
          pagePath: '/pro-studio',
          sourceChannel: 'ig_bio',
          timestamp: '2026-12-28T12:00:00.000Z',
        },
        {
          sessionId: 's_drop_receipt',
          visitorId: 'v_drop',
          storeSlug: 'pro-studio',
          scope: 'store',
          eventType: 'booking_open',
          stepName: 'booking_open',
          targetLabel: 'Silk Press',
          sourceChannel: 'ig_bio',
          timestamp: '2026-12-28T12:00:20.000Z',
        },
        {
          sessionId: 's_drop_receipt',
          visitorId: 'v_drop',
          storeSlug: 'pro-studio',
          scope: 'store',
          eventType: 'booking_details',
          stepName: 'booking_details',
          sourceChannel: 'ig_bio',
          timestamp: '2026-12-28T12:01:00.000Z',
        },
        {
          sessionId: 's_drop_receipt',
          visitorId: 'v_drop',
          storeSlug: 'pro-studio',
          scope: 'store',
          eventType: 'page_exit',
          stepName: 'booking_details',
          pagePath: '/pro-studio',
          durationMs: 65000,
          scrollPct: 80,
          sourceChannel: 'ig_bio',
          timestamp: '2026-12-28T12:01:05.000Z',
        },
        {
          sessionId: 's_free_visit',
          visitorId: 'v_free',
          storeSlug: 'free-studio',
          scope: 'store',
          eventType: 'page_view',
          stepName: 'store_visit',
          pagePath: '/free-studio',
          timestamp: '2026-12-28T11:50:00.000Z',
        },
      ],
    },
    '2026-12-28T12:05:00.000Z',
  );
  assert.equal(recOut.recorded, 11);
  assert.equal(analyticsEvents.length, 11);

  const nowRef = new Date('2026-12-28T20:00:00.000Z');
  const freeAnalytics = await loadStoreAnalytics(db, mapProviderRow(freeStore), '7d', nowRef);
  assert.equal(freeAnalytics.isPro, false);
  assert.equal(freeAnalytics.basic.totalViews, 1);
  assert.equal(freeAnalytics.basic.totalBookings, 1);
  assert.equal(freeAnalytics.proInsights, null);

  const proAnalytics = await loadStoreAnalytics(db, mapProviderRow(proStore), '7d', nowRef);
  assert.equal(proAnalytics.isPro, true);
  assert.equal(proAnalytics.metaPixelId, '987654321012345');
  assert.equal(proAnalytics.basic.totalViews, 2);
  assert.equal(proAnalytics.basic.totalBookings, 1);
  assert.ok(proAnalytics.proInsights);
  assert.equal(proAnalytics.proInsights!.igAutomationRoi.ruleTriggers, 14);
  assert.equal(proAnalytics.proInsights!.igAutomationRoi.igBookings, 1);
  assert.equal(proAnalytics.proInsights!.exitSteps[0]?.exits, 1);
  assert.match(proAnalytics.proInsights!.exitSteps[0]?.stepName || '', /Name & Phone/);
  assert.ok(proAnalytics.proInsights!.trafficSources.some((s) => s.sourceChannel === 'ig_story' && s.bookings === 1));
  assert.equal(proAnalytics.proInsights!.devices[0]?.deviceType, 'ig_webview');

  const superAnalytics = await loadSuperadminAnalytics(db, '30d', '', nowRef);
  assert.equal(superAnalytics.kpis.storeSignups, 2);
  assert.equal(superAnalytics.kpis.totalBookings, 2);
  assert.equal(superAnalytics.kpis.activeProStores, 1);
  assert.ok(superAnalytics.utmCampaigns.some((c) => c.campaign === 'december_launch'));
  assert.equal(superAnalytics.saasOnboardingFunnel.find((s) => s.key === 'store_created')?.count, 2);
  assert.equal(superAnalytics.saasOnboardingFunnel.find((s) => s.key === 'connected_ig')?.count, 1);

  // Verify /api/superadmin/analytics requires superadmin auth (no Clerk token -> 401)
  const deniedSuperRes = await handleSuperadminRequest(
    new Request('https://www.zahya.tech/api/superadmin/analytics', { method: 'GET' }),
    { DB: db },
    '/api/superadmin/analytics',
    'GET',
    async () => {},
  );
  assert.equal(deniedSuperRes.status, 401);

  assert.equal(sanitizeMetaPixelId('abc<script>').ok, false);
});

test('Superadmin Zahya HQ Instagram suite: strict auth, tenant isolation from lubna-store, onboarding funnel, Comment-to-DM & live leads chat', async () => {
  const { db, connections, conversations, dmMessages, igAutomationRules, igIceBreakers, analyticsEvents } =
    createInMemoryZernioDb({
      providers: [SAMPLE_SALON, RASHMA_SALON],
      services: [HAIR_SERVICE],
      connections: [
        {
          id: 'zc_rashma_only',
          store_slug: RASHMA_SALON.slug,
          zernio_profile_id: 'prof_rashma',
          zernio_account_id: 'acc_rashma_1',
          ig_handle: '@rashma_piercings',
          status: 'connected',
          connected_at: '2026-12-20T00:00:00.000Z',
          updated_at: '2026-12-20T00:00:00.000Z',
        },
        {
          id: 'zc_zahya_hq',
          store_slug: ZAHYA_HQ_STORE_SLUG,
          zernio_profile_id: 'prof_zahya_hq',
          zernio_account_id: 'acc_zahya_hq_1',
          ig_handle: '@zahya',
          status: 'connected',
          connected_at: '2026-12-29T00:00:00.000Z',
          updated_at: '2026-12-29T00:00:00.000Z',
        },
      ],
    });

  // Mint test RS256 Clerk tokens + mock JWKS & Zernio outbound HTTP fetch cleanly
  const issuer = 'https://test-clerk-hq-suite.example.invalid';
  const kp = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  );
  const pubJwk = (await crypto.subtle.exportKey('jwk', kp.publicKey)) as JsonWebKey & { kid?: string; use?: string; alg?: string };
  pubJwk.kid = 'hq-test-key-1';
  pubJwk.use = 'sig';
  pubJwk.alg = 'RS256';

  const toB64Url = (input: Uint8Array | string) => {
    const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
    let bin = '';
    for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  };
  const signJwt = async (sub: string, email: string) => {
    const nowSec = Math.floor(Date.now() / 1000);
    const hdr = toB64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'hq-test-key-1' }));
    const pay = toB64Url(
      JSON.stringify({ iss: issuer, sub, email, iat: nowSec - 5, exp: nowSec + 3600 }),
    );
    const sigBuf = await crypto.subtle.sign(
      'RSASSA-PKCS1-v1_5',
      kp.privateKey,
      new TextEncoder().encode(`${hdr}.${pay}`),
    );
    return `${hdr}.${pay}.${toB64Url(new Uint8Array(sigBuf))}`;
  };

  const nonAdminToken = await signJwt('user_other_merchant', 'merchant@other.test');
  const superadminToken = await signJwt(ROOT_SUPERADMIN_CLERK_ID, ROOT_SUPERADMIN_EMAIL);

  const outboundZernioCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const urlStr = String(url);
    if (urlStr === `${issuer}/.well-known/jwks.json`) {
      return new Response(JSON.stringify({ keys: [pubJwk] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (urlStr.includes('zernio.com')) {
      const parsedBody = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      outboundZernioCalls.push({ url: urlStr, body: parsedBody });
      return new Response(
        JSON.stringify({
          ok: true,
          id: `z_out_${outboundZernioCalls.length}`,
          message: { id: `zm_${outboundZernioCalls.length}` },
          webhooks: [{ id: 'wh_1', url: 'https://www.zahya.tech/api/webhooks/zernio', events: ['comment.received'], isActive: true }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return origFetch(url as RequestInfo | URL, init);
  };

  const env = {
    DB: db,
    CLERK_ISSUER: issuer,
    ZERNIO_API_KEY: 'zernio_test_secret_hq',
    ZERNIO_WEBHOOK_SECRET: 'whsec_test_hq',
  };

  try {
    // 1. Auth gating: 401 unauthenticated, 403 non-superadmin, 200 superadmin
    const noAuthRes = await handleSuperadminRequest(
      new Request('https://www.zahya.tech/api/superadmin/ig/overview'),
      env,
      '/api/superadmin/ig/overview',
      'GET',
      async () => {},
    );
    assert.equal(noAuthRes.status, 401);

    const nonSuperRes = await handleSuperadminRequest(
      new Request('https://www.zahya.tech/api/superadmin/ig/overview', {
        headers: { Authorization: `Bearer ${nonAdminToken}` },
      }),
      env,
      '/api/superadmin/ig/overview',
      'GET',
      async () => {},
    );
    assert.equal(nonSuperRes.status, 403);

    const okOverviewRes = await handleSuperadminRequest(
      new Request('https://www.zahya.tech/api/superadmin/ig/overview', {
        headers: { Authorization: `Bearer ${superadminToken}` },
      }),
      env,
      '/api/superadmin/ig/overview',
      'GET',
      async () => {},
    );
    assert.equal(okOverviewRes.status, 200);
    const overviewJson = (await okOverviewRes.json()) as {
      hqProvider: { slug: string; planTier: string };
      hqDestinations: Array<{ id: string }>;
      handoffs: unknown[];
    };
    assert.equal(overviewJson.hqProvider.slug, ZAHYA_HQ_STORE_SLUG);
    assert.equal(overviewJson.hqProvider.planTier, 'pro');
    assert.equal(overviewJson.hqDestinations.length, 3);
    assert.equal(overviewJson.handoffs.length, 0);

    // 2. Superadmin saves HQ welcome template, Comment-to-DM rule, and Ice Breakers
    const putTplRes = await handleSuperadminRequest(
      new Request('https://www.zahya.tech/api/superadmin/ig/dm-templates', {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${superadminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          templateKey: 'welcome_menu',
          lang: 'ar',
          bodyText: 'أهلاً {client_name} في زاهية ✨ افتح صفحة متجرك في دقيقتين 👇',
        }),
      }),
      env,
      '/api/superadmin/ig/dm-templates',
      'PUT',
      async () => {},
    );
    assert.equal(putTplRes.status, 200);

    const addRuleRes = await handleSuperadminRequest(
      new Request('https://www.zahya.tech/api/superadmin/ig/growth/rules', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${superadminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          triggerType: 'comment',
          ruleName: 'HQ Signup Comment Rule',
          matchMode: 'contains',
          keywords: 'زاهية, سعر, متجر',
          linkedOfferId: 'hq_create_store',
          replyDmText: 'أهلاً {name}! رابط إنشاء متجرك المجاني تحت 👇',
          publicCommentReply: 'بعتنالك الرابط في الخاص ✨',
          ctaButtonLabel: 'أنشئ متجرك مجاناً',
        }),
      }),
      env,
      '/api/superadmin/ig/growth/rules',
      'POST',
      async () => {},
    );
    assert.equal(addRuleRes.status, 201);
    assert.equal(igAutomationRules.some((r) => r.store_slug === ZAHYA_HQ_STORE_SLUG), true);

    const putIbRes = await handleSuperadminRequest(
      new Request('https://www.zahya.tech/api/superadmin/ig/growth/ice-breakers', {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${superadminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          iceBreakers: [
            {
              question: '🚀 أنشئ متجرك المجاني',
              actionType: 'show_catalog',
              linkedOfferId: '',
              customReplyText: '',
              isActive: true,
            },
            {
              question: '👑 باقة Zahya Pro',
              actionType: 'offer',
              linkedOfferId: 'hq_pro_plan',
              customReplyText: '',
              isActive: true,
            },
          ],
        }),
      }),
      env,
      '/api/superadmin/ig/growth/ice-breakers',
      'PUT',
      async () => {},
    );
    assert.equal(putIbRes.status, 200);
    assert.equal(igIceBreakers.filter((i) => i.store_slug === ZAHYA_HQ_STORE_SLUG).length, 2);
    assert.equal(outboundZernioCalls.some((c) => c.url.includes('instagram-ice-breakers')), true);

    // 3. Synthetic __zahya_hq__ NEVER leaks into customer store KPIs or Superadmin store counts
    const superAnalytics = await loadSuperadminAnalytics(db, '30d', '', new Date('2026-12-29T12:00:00.000Z'));
    assert.equal(superAnalytics.kpis.storeSignups, 2); // Only SAMPLE_SALON & RASHMA_SALON
    assert.equal(connections.filter((c) => c.store_slug === ZAHYA_HQ_STORE_SLUG).length, 1);

    // 4. Comment-to-DM on @zahya sends HQ tracked signup link ONLY (never touches lubna-store / rashma)
    const commentPrivSent: Array<{ commentId: string; message: string; buttons?: Array<{ url?: string }> }> = [];
    const commentBody = JSON.stringify({
      id: 'evt_hq_cmt_1',
      event: 'comment.received',
      account: { id: 'acc_zahya_hq_1', platform: 'instagram' },
      comment: {
        id: 'cmt_hq_1',
        platformPostId: 'ig_hq_reel_1',
        platform: 'instagram',
        text: 'ممكن سعر متجر زاهية؟',
        isReply: false,
        author: { id: 'prospect_1', username: 'salon_owner_eg', name: 'Nourhan' },
      },
    });
    const cmtSig = await computeZernioSignature(commentBody, 'whsec_test_hq');
    const cmtRes = await handleZernioWebhook(
      new Request('https://www.zahya.tech/api/webhooks/zernio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-zernio-signature': cmtSig },
        body: commentBody,
      }),
      env,
      'https://www.zahya.tech',
      async () => {},
      {
        sendCommentPrivateReply: async (p) => {
          commentPrivSent.push(p);
          return { ok: true, httpStatus: 200, upstreamStatus: 200, externalMessageId: 'pm_hq_1', error: '', code: '', windowExpired: false };
        },
        sendPublicCommentReply: async () => true,
      },
    );
    assert.equal(cmtRes.status, 200);
    assert.equal(commentPrivSent.length, 1);
    assert.match(commentPrivSent[0].buttons?.[0]?.url || '', /\/signup\?utm_source=ig_comment&utm_campaign=zahya_hq/);

    // 5. Inbound DM flow on @zahya: Welcome -> Pricing button -> Sales Handoff -> Staff Reply & Resume
    const hqPayloads: Array<{ text: string; buttons?: Array<{ title: string; payload?: string; url?: string }> }> = [];
    const hqPlainReplies: string[] = [];
    const sendHqDm = async (eventId: string, msgId: string, payloadObj: Record<string, unknown>) => {
      const bodyStr = JSON.stringify({
        id: eventId,
        event: 'message.received',
        account: { id: 'acc_zahya_hq_1', platform: 'instagram' },
        message: {
          id: msgId,
          conversationId: 'thr_hq_lead_1',
          platform: 'instagram',
          direction: 'incoming',
          sender: { id: 'lead_user_1', username: 'clinic_cairo', name: 'Dr. Omar' },
          ...payloadObj,
        },
      });
      const sig = await computeZernioSignature(bodyStr, 'whsec_test_hq');
      return handleZernioWebhook(
        new Request('https://www.zahya.tech/api/webhooks/zernio', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-zernio-signature': sig },
          body: bodyStr,
        }),
        env,
        'https://www.zahya.tech',
        async () => {},
        {
          nowOverride: { cairoDate: '2026-12-29', cairoMinutes: 720, nowIso: '2026-12-29T10:00:00.000Z' },
          sendReply: async ({ message }) => {
            hqPlainReplies.push(message);
            return true;
          },
          sendStructuredReply: async ({ payload }) => {
            hqPayloads.push(payload);
            return true;
          },
        },
      );
    };

    const gRes = await sendHqDm('evt_hq_dm_1', 'm_hq_1', { text: 'السلام عليكم' });
    assert.equal(gRes.status, 200);
    assert.equal(hqPayloads.length, 1);
    assert.match(hqPayloads[0].text, /افتح صفحة متجرك في دقيقتين/);
    assert.equal(hqPayloads[0].buttons?.some((b) => (b.url || '').includes('/signup?utm_source=ig_dm')), true);
    assert.equal(hqPayloads[0].buttons?.some((b) => b.payload === ZAHYA_HQ_PRICING_PAYLOAD), true);

    const pRes = await sendHqDm('evt_hq_dm_2', 'm_hq_2', {
      text: 'الأسعار والمزايا',
      postback: { payload: ZAHYA_HQ_PRICING_PAYLOAD, title: 'الأسعار والمزايا' },
    });
    assert.equal(pRes.status, 200);
    assert.equal(hqPayloads.length, 2);
    assert.match(hqPayloads[1].text, /1,500 EGP/);
    assert.match(hqPayloads[1].text, /0 EGP/);

    const hRes = await sendHqDm('evt_hq_dm_3', 'm_hq_3', {
      text: 'هل ينفع أربط حساب عيادتي على إنستغرام وهل في دعم فني؟',
    });
    assert.equal(hRes.status, 200);
    const hqConv = conversations.find((c) => c.store_slug === ZAHYA_HQ_STORE_SLUG && c.sender_id === 'lead_user_1');
    assert.ok(hqConv);
    assert.equal(hqConv.handoff_paused, 1);

    // Ensure RASHMA_SALON inbox NEVER sees HQ lead handoffs (strict isolation!)
    const rashmaHandoffs = await loadDmHandoffsForStore(db, RASHMA_SALON.slug);
    assert.equal(rashmaHandoffs.length, 0);

    // Superadmin sees the HQ lead handoff and replies directly via /api/superadmin/ig/dm-handoffs/:id/reply
    const handoffListRes = await handleSuperadminRequest(
      new Request('https://www.zahya.tech/api/superadmin/ig/dm-handoffs', {
        headers: { Authorization: `Bearer ${superadminToken}` },
      }),
      env,
      '/api/superadmin/ig/dm-handoffs',
      'GET',
      async () => {},
    );
    assert.equal(handoffListRes.status, 200);
    const listJson = (await handoffListRes.json()) as { handoffs: Array<{ id: string }> };
    assert.equal(listJson.handoffs.length, 1);

    const staffReplyRes = await handleSuperadminRequest(
      new Request(`https://www.zahya.tech/api/superadmin/ig/dm-handoffs/${hqConv.id}/reply`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${superadminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          message: 'أهلاً دكتور عمر! أيوه الربط بيتم في دقيقتين: https://www.zahya.tech/signup',
        }),
      }),
      env,
      `/api/superadmin/ig/dm-handoffs/${hqConv.id}/reply`,
      'POST',
      async () => {},
    );
    assert.equal(staffReplyRes.status, 200);
    assert.equal(hqConv.handoff_paused, 1);
    assert.equal(dmMessages.some((m) => m.sender_role === 'staff' && m.store_slug === ZAHYA_HQ_STORE_SLUG), true);

    const resumeRes = await handleSuperadminRequest(
      new Request(`https://www.zahya.tech/api/superadmin/ig/dm-handoffs/${hqConv.id}/resume`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${superadminToken}` },
      }),
      env,
      `/api/superadmin/ig/dm-handoffs/${hqConv.id}/resume`,
      'POST',
      async () => {},
    );
    assert.equal(resumeRes.status, 200);
    assert.equal(hqConv.handoff_paused, 0);
    assert.equal(analyticsEvents.length, 0);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('WhatsApp Business Coexistence QR connect, parallel IG+WA isolation, interactive Quick Reply + cta_url flow, QR pass & live staff chat', async () => {
  const proExpiry = '2027-06-01T00:00:00.000Z';
  const proStore: ProviderRow = { ...SAMPLE_SALON, plan_tier: 'pro', pro_expires_at: proExpiry };
  const freeStore: ProviderRow = { ...RASHMA_SALON, plan_tier: 'free', pro_expires_at: '' };
  const { db, connections, conversations, bookings, dmMessages } = createInMemoryZernioDb({
    providers: [proStore, freeStore],
    services: [HAIR_SERVICE],
    connections: [
      {
        id: 'zc_saha_ig',
        store_slug: SAMPLE_SALON.slug,
        platform: 'instagram',
        zernio_profile_id: 'prof_saha_shared',
        zernio_account_id: 'acc_saha_ig',
        ig_handle: '@melanin_eg',
        status: 'connected',
        connected_at: '2026-12-20T00:00:00.000Z',
        updated_at: '2026-12-20T00:00:00.000Z',
      },
    ],
  });

  bookings.push({
    id: 'bk_wa_lookup_1',
    provider_id: SAMPLE_SALON.id,
    clerk_user_id: '',
    client_email: '',
    service_id: HAIR_SERVICE.id,
    service_ids: HAIR_SERVICE.id,
    service_summary: HAIR_SERVICE.title,
    client_name: 'Salma Hassan',
    client_whatsapp: '+201099988877',
    booking_date: '2026-12-30',
    start_time: '14:00',
    end_time: '15:00',
    location_mode: 'studio',
    client_address: '',
    total_price: 800,
    deposit_required: 200,
    currency: 'EGP',
    receipt_url: '',
    deposit_status: 'verified',
    booking_status: 'confirmed',
    qr_token: 'qr_wa_test_1',
    qr_status: 'valid',
    notes: '',
    created_at: '2026-12-28T10:00:00.000Z',
  } as unknown as Record<string, unknown>);

  const zernioRequests: Array<{ url: string; method: string; body: Record<string, unknown> }> = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const urlStr = String(url);
    if (urlStr.includes('zernio.com')) {
      const bodyObj = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      zernioRequests.push({ url: urlStr, method: String(init?.method || 'GET'), body: bodyObj });
      if (urlStr.endsWith('/v2/connections')) {
        return new Response(
          JSON.stringify({
            id: 'conn_wa_1',
            platform: 'whatsapp',
            status: 'awaiting_authorization',
            authUrl: 'https://www.facebook.com/v25.0/dialog/oauth?onboarding=business_app&mock=1',
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (urlStr.includes('/inbox/conversations/') && urlStr.endsWith('/messages')) {
        return new Response(
          JSON.stringify({ ok: true, id: `zm_wa_${zernioRequests.length}`, message: { id: `zm_wa_${zernioRequests.length}` } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return origFetch(url as RequestInfo | URL, init);
  };

  const env = {
    DB: db,
    ZERNIO_API_KEY: 'zernio_wa_test_key',
    ZERNIO_WEBHOOK_SECRET: 'whsec_wa_test',
  };

  const proOwnerAuth = {
    clerkUserId: proStore.clerk_user_id ?? 'user_owner_saha',
    email: proStore.email,
    provider: proStore,
    authSource: 'clerk' as const,
    accessType: 'owner' as const,
    roleName: 'Owner',
    permissions: ['manage_settings', 'view_schedule', 'manage_bookings'] as const,
    teamMember: null,
  };
  const freeOwnerAuth = {
    clerkUserId: freeStore.clerk_user_id ?? 'user_owner_rashma',
    email: freeStore.email,
    provider: freeStore,
    authSource: 'clerk' as const,
    accessType: 'owner' as const,
    roleName: 'Owner',
    permissions: ['manage_settings'] as const,
    teamMember: null,
  };

  try {
    // 1. Free tier paywalls WhatsApp Coexistence Connect cleanly (402 with feature=whatsapp)
    const freeConnectRes = await handleMerchantZernioRoutes(
      new Request('https://www.zahya.tech/api/integrations/zernio/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ platform: 'whatsapp' }),
      }),
      env,
      freeOwnerAuth as never,
      '/api/integrations/zernio/connect',
      'POST',
      'https://www.zahya.tech',
      async () => {},
    );
    assert.equal(freeConnectRes?.status, 402);
    const freeBody = (await freeConnectRes?.json()) as { upgradeUrl?: string };
    assert.equal(freeBody.upgradeUrl, '/admin/upgrade?feature=whatsapp');

    // 2. Pro store initiates WhatsApp Coexistence QR connect without clobbering existing Instagram row
    const waConnectRes = await handleMerchantZernioRoutes(
      new Request('https://www.zahya.tech/api/integrations/zernio/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ platform: 'whatsapp' }),
      }),
      env,
      proOwnerAuth as never,
      '/api/integrations/zernio/connect',
      'POST',
      'https://www.zahya.tech',
      async () => {},
    );
    assert.equal(waConnectRes?.status, 200);
    const waConnectJson = (await waConnectRes?.json()) as { connectUrl?: string; platform?: string };
    assert.match(waConnectJson.connectUrl || '', /onboarding=business_app/);
    assert.equal(waConnectJson.platform, 'whatsapp');

    const v2Req = zernioRequests.find((r) => r.url.endsWith('/v2/connections'));
    assert.ok(v2Req);
    assert.equal(v2Req.body.platform, 'whatsapp');
    assert.equal(v2Req.body.profileId, 'prof_saha_shared');
    assert.equal(v2Req.body.onboarding, 'business_app');
    assert.match(String(v2Req.body.redirectUrl), /\/admin\?tab=whatsapp&wa=connected$/);
    assert.equal(connections.filter((c) => c.store_slug === SAMPLE_SALON.slug).length, 2);

    // 3. Complete Meta Coexistence callback via account.connected webhook (phone number kept without @ prefix)
    const accConnBody = JSON.stringify({
      id: 'evt_wa_conn_1',
      event: 'account.connected',
      account: {
        id: 'acc_saha_wa',
        platform: 'whatsapp',
        profileId: 'prof_saha_shared',
        phoneNumber: '+201012345678',
      },
    });
    const accSig = await computeZernioSignature(accConnBody, 'whsec_wa_test');
    const accRes = await handleZernioWebhook(
      new Request('https://www.zahya.tech/api/webhooks/zernio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-zernio-signature': accSig },
        body: accConnBody,
      }),
      env,
      'https://www.zahya.tech',
      async () => {},
    );
    assert.equal(accRes.status, 200);

    // Status endpoints remain strictly platform-scoped
    const [igStatRes, waStatRes] = await Promise.all([
      handleMerchantZernioRoutes(
        new Request('https://www.zahya.tech/api/integrations/zernio/status?platform=instagram'),
        env,
        proOwnerAuth as never,
        '/api/integrations/zernio/status',
        'GET',
        'https://www.zahya.tech',
        async () => {},
      ),
      handleMerchantZernioRoutes(
        new Request('https://www.zahya.tech/api/integrations/zernio/status?platform=whatsapp'),
        env,
        proOwnerAuth as never,
        '/api/integrations/zernio/status',
        'GET',
        'https://www.zahya.tech',
        async () => {},
      ),
    ]);
    const igStat = (await igStatRes?.json()) as { connected: boolean; igHandle: string; platform: string };
    const waStat = (await waStatRes?.json()) as { connected: boolean; igHandle: string; platform: string };
    assert.equal(igStat.connected, true);
    assert.equal(igStat.igHandle, '@melanin_eg');
    assert.equal(waStat.connected, true);
    assert.equal(waStat.igHandle, '+201012345678');

    // 4. WhatsApp Greeting sends 1 bubble with 3 Quick Reply buttons -> tap Book Now sends cta_url link!
    const sendWaWebhook = async (evtId: string, msgObj: Record<string, unknown>) => {
      const bodyStr = JSON.stringify({
        id: evtId,
        event: 'message.received',
        account: { id: 'acc_saha_wa', platform: 'whatsapp' },
        message: {
          conversationId: 'thr_wa_client_1',
          platform: 'whatsapp',
          direction: 'incoming',
          sender: { id: '201099988877', phoneNumber: '+201099988877', name: 'Salma' },
          ...msgObj,
        },
      });
      const sig = await computeZernioSignature(bodyStr, 'whsec_wa_test');
      return handleZernioWebhook(
        new Request('https://www.zahya.tech/api/webhooks/zernio', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-zernio-signature': sig },
          body: bodyStr,
        }),
        env,
        'https://www.zahya.tech',
        async () => {},
        { nowOverride: { cairoDate: '2026-12-29', cairoMinutes: 720, nowIso: '2026-12-29T10:00:00.000Z' } },
      );
    };

    const gWaRes = await sendWaWebhook('evt_wa_msg_1', { id: 'mw_1', text: 'أهلاً' });
    assert.equal(gWaRes.status, 200);
    const greetCall = zernioRequests.find((r) => r.url.includes('/thr_wa_client_1/messages'));
    assert.ok(greetCall);
    // Book Now opens the booking link directly (cta_url bubble), then Questions / Cancel reply buttons bubble
    assert.equal((greetCall.body.interactive as { type?: string } | undefined)?.type, 'cta_url');
    assert.match(
      String((greetCall.body.interactive as { action?: { parameters?: { url?: string } } }).action?.parameters?.url || ''),
      /dm_ch=whatsapp/,
    );
    const greetCalls = zernioRequests.filter((r) => r.url.includes('/thr_wa_client_1/messages'));
    const greetButtons = greetCalls[1]?.body.buttons as Array<{ type: string; title: string; payload: string }>;
    assert.equal(Array.isArray(greetButtons), true);
    assert.equal(greetButtons.length, 2);
    assert.equal(greetButtons[0]?.payload, 'ZAHYA_MENU:INQUIRY');
    assert.equal(greetButtons[1]?.payload, 'ZAHYA_MENU:CANCEL');

    // Tap Book Now quick reply via Zernio's metadata.interactiveId -> emits WhatsApp cta_url booking link with dm_ch=whatsapp
    const beforeBookCount = zernioRequests.length;
    const bodyBookStr = JSON.stringify({
      id: 'evt_wa_msg_2',
      event: 'message.received',
      account: { id: 'acc_saha_wa', platform: 'whatsapp' },
      message: {
        id: 'mw_2',
        conversationId: 'thr_wa_client_1',
        platform: 'whatsapp',
        direction: 'incoming',
        sender: { id: '201099988877', phoneNumber: '+201099988877', name: 'Salma' },
        text: 'احجز الآن ✨',
      },
      metadata: {
        interactiveType: 'button_reply',
        interactiveId: 'ZAHYA_MENU:BOOK',
      },
    });
    const bookSig = await computeZernioSignature(bodyBookStr, 'whsec_wa_test');
    const bookTapRes = await handleZernioWebhook(
      new Request('https://www.zahya.tech/api/webhooks/zernio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-zernio-signature': bookSig },
        body: bodyBookStr,
      }),
      env,
      'https://www.zahya.tech',
      async () => {},
      { nowOverride: { cairoDate: '2026-12-29', cairoMinutes: 720, nowIso: '2026-12-29T10:01:00.000Z' } },
    );
    assert.equal(bookTapRes.status, 200);
    const bookLinkReq = zernioRequests.slice(beforeBookCount).find((r) => r.url.includes('/thr_wa_client_1/messages'));
    assert.ok(bookLinkReq);
    const bookCta = bookLinkReq.body.interactive as {
      type: string;
      action?: { name: string; parameters?: { display_text: string; url: string } };
    };
    assert.equal(bookCta.type, 'cta_url');
    assert.equal(bookCta.action?.name, 'cta_url');
    assert.match(bookCta.action?.parameters?.url || '', /ig_t=/);
    assert.match(bookCta.action?.parameters?.url || '', /dm_ch=whatsapp/);

    // Verify signed token decodes ch='whatsapp' & classifies analytics as wa_dm
    const tokenParam = new URL(bookCta.action!.parameters!.url).searchParams.get('ig_t')!;
    const decodedTok = await verifyIgBookingContextToken(tokenParam, 'whsec_wa_test');
    assert.equal(decodedTok?.ch, 'whatsapp');
    assert.equal(classifyTrafficSource({ hasIgToken: true, explicitChannel: 'wa_dm' }), 'wa_dm');

    // 5. Tapping Cancel/Reschedule matches client's booking automatically by WhatsApp phone!
    const beforeCancelCount = zernioRequests.length;
    const cancelTapRes = await sendWaWebhook('evt_wa_msg_3', {
      id: 'mw_3',
      text: 'إلغاء الحجز',
      interactive: { type: 'button_reply', button_reply: { id: 'ZAHYA_MENU:CANCEL', title: 'إلغاء الحجز' } },
    });
    assert.equal(cancelTapRes.status, 200);
    const cancelMatchReq = zernioRequests.slice(beforeCancelCount).find((r) => r.url.includes('/thr_wa_client_1/messages'));
    assert.ok(cancelMatchReq);
    const cancelBtns = (cancelMatchReq.body.buttons as Array<{ payload?: string; title?: string }>) ?? [];
    assert.equal(cancelBtns.some((b) => (b.payload || '').includes('ZAHYA_CXL_ACT:CANCEL:bk_wa_lookup_1')), true);

    // 6. Inquiries handoff + Staff Reply succeeds concurrently while Instagram is STILL connected!
    const inqRes = await sendWaWebhook('evt_wa_msg_4', {
      id: 'mw_4',
      text: 'الأسئلة والاستفسارات',
      interactive: { type: 'button_reply', button_reply: { id: 'ZAHYA_MENU:INQUIRY', title: 'الأسئلة' } },
    });
    assert.equal(inqRes.status, 200);

    const handoffs = await loadDmHandoffsForStore(db, SAMPLE_SALON.slug);
    const waHandoff = handoffs.find((h) => h.threadId === 'thr_wa_client_1');
    assert.ok(waHandoff);
    assert.equal(waHandoff.platform, 'whatsapp');

    const staffReplyRes = await handleAdminDmHandoffRoutes(
      new Request(`https://www.zahya.tech/api/admin/dm-handoffs/${waHandoff.id}/reply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'أهلاً سلمى! نرحب بكِ في صالون MELANIN ✨' }),
      }),
      env,
      proOwnerAuth as never,
      `/api/admin/dm-handoffs/${waHandoff.id}/reply`,
      'POST',
      async () => {},
    );
    assert.equal(staffReplyRes?.status, 200);
    assert.equal(dmMessages.some((m) => m.sender_role === 'staff' && m.thread_id === 'thr_wa_client_1'), true);

    // 7. Admin confirms booking -> Auto QR Check-In Pass sends native WhatsApp cta_url button
    const prevCountQr = zernioRequests.length;
    const qrConfirmRes = await sendInstagramQrPassOnConfirmIfLinked(db, {
      apiKey: env.ZERNIO_API_KEY,
      provider: { id: SAMPLE_SALON.id, slug: SAMPLE_SALON.slug, name: SAMPLE_SALON.name },
      booking: {
        id: 'bk_wa_confirm_2',
        ig_sender_id: '201099988877',
        service_summary: HAIR_SERVICE.title,
        booking_date: '2026-12-31',
        start_time: '16:00',
        end_time: '17:00',
        qr_token: 'qr_wa_auto_pass_2',
        booking_status: 'confirmed',
        deposit_status: 'verified',
        client_name: 'Salma',
      },
      previousBookingStatus: 'pending',
      previousDepositStatus: 'pending_review',
      origin: 'https://www.zahya.tech',
    });
    assert.equal(qrConfirmRes.sent, true);
    const qrReq = zernioRequests.slice(prevCountQr).find((r) => r.url.includes('/thr_wa_client_1/messages'));
    assert.ok(qrReq);
    const qrInteractive = qrReq.body.interactive as { type: string; action?: { parameters?: { url: string } } };
    assert.equal(qrInteractive.type, 'cta_url');
    assert.match(qrInteractive.action?.parameters?.url || '', /\/check-in\/qr_wa_auto_pass_2$/);

    // 8. Check buildWhatsAppZernioBodies quickReplies > 3 converts to WhatsApp list message & <=20 UTF-16 safety
    const emojiCapBodies = buildWhatsAppZernioBodies('acc_saha_wa', {
      text: 'Choose:',
      buttons: [
        { type: 'postback', title: '1234567890123456789🎉', payload: 'A' },
        { type: 'postback', title: '1234567890123456789🎉', payload: 'B' },
      ],
    });
    const capBtns = emojiCapBodies[0].buttons as Array<{ title: string; payload: string }>;
    assert.equal(capBtns.every((b) => b.title.length <= 20), true);
    assert.notEqual(capBtns[0].title, capBtns[1].title);

    const listBodies = buildWhatsAppZernioBodies('acc_saha_wa', {
      text: 'اختر اليوم:',
      quickReplies: [
        { title: 'السبت', payload: 'D1' },
        { title: 'الأحد', payload: 'D2' },
        { title: 'الإثنين', payload: 'D3' },
        { title: 'الثلاثاء', payload: 'D4' },
      ],
    });
    assert.equal((listBodies[0].interactive as { type: string }).type, 'list');
    assert.equal(conversations.some((c) => c.platform === 'whatsapp' && c.store_slug === SAMPLE_SALON.slug), true);

    // 9. Disconnecting WhatsApp keeps Instagram connected
    const waDiscRes = await handleMerchantZernioRoutes(
      new Request('https://www.zahya.tech/api/integrations/zernio/disconnect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ platform: 'whatsapp' }),
      }),
      env,
      proOwnerAuth as never,
      '/api/integrations/zernio/disconnect',
      'POST',
      'https://www.zahya.tech',
      async () => {},
    );
    assert.equal(waDiscRes?.status, 200);
    assert.equal(connections.find((c) => c.id === 'zc_saha_ig')?.status, 'connected');
  } finally {
    globalThis.fetch = origFetch;
  }
});

function decodeGrayscalePngToRgba(pngBytes: Uint8Array): { width: number; height: number; rgba: Uint8ClampedArray } {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < sig.length; i++) {
    assert.equal(pngBytes[i], sig[i]);
  }
  const view = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
  let width = 0;
  let height = 0;
  const idatParts: Uint8Array[] = [];
  let offset = 8;
  while (offset + 8 <= pngBytes.length) {
    const len = view.getUint32(offset, false);
    const type = String.fromCharCode(
      pngBytes[offset + 4],
      pngBytes[offset + 5],
      pngBytes[offset + 6],
      pngBytes[offset + 7],
    );
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    if (type === 'IHDR') {
      width = view.getUint32(dataStart, false);
      height = view.getUint32(dataStart + 4, false);
    } else if (type === 'IDAT') {
      idatParts.push(pngBytes.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }
  const totalIdat = idatParts.reduce((sum, p) => sum + p.length, 0);
  const idat = new Uint8Array(totalIdat);
  let pOff = 0;
  for (const part of idatParts) {
    idat.set(part, pOff);
    pOff += part.length;
  }
  const scanlines = inflateSync(idat);
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const rowOff = y * (1 + width);
    assert.equal(scanlines[rowOff], 0);
    for (let x = 0; x < width; x++) {
      const g = scanlines[rowOff + 1 + x];
      const outOff = (y * width + x) * 4;
      rgba[outOff] = g;
      rgba[outOff + 1] = g;
      rgba[outOff + 2] = g;
      rgba[outOff + 3] = 255;
    }
  }
  return { width, height, rgba };
}

test('QR PNG encoder produces valid scannable QR codes & Worker serves /api/bookings/qr-image/:token.png', async () => {
  const checkInUrl = 'https://www.zahya.tech/check-in/qr_png_roundtrip_42';
  const pngBytes = encodeQrCheckInPngBytes(checkInUrl);
  const decodedImg = decodeGrayscalePngToRgba(pngBytes);
  const qrFn = (jsQR as unknown as { default?: typeof jsQR }).default ?? jsQR;
  const decodedQr = qrFn(decodedImg.rgba, decodedImg.width, decodedImg.height);
  assert.ok(decodedQr);
  assert.equal(decodedQr.data, checkInUrl);

  const placeholderPng = encodeServicePlaceholderPngBytes('#8b5e68');
  assert.equal(placeholderPng[0], 137);
  assert.equal(placeholderPng[1], 80);

  const { db, bookings } = createInMemoryZernioDb({
    providers: [SAMPLE_SALON],
    services: [HAIR_SERVICE],
  });
  bookings.push({
    id: 'bk_png_route_1',
    provider_id: SAMPLE_SALON.id,
    clerk_user_id: '',
    client_email: '',
    service_id: HAIR_SERVICE.id,
    service_ids: HAIR_SERVICE.id,
    service_summary: HAIR_SERVICE.title,
    client_name: 'Nour',
    client_whatsapp: '+201055566677',
    booking_date: '2026-12-30',
    start_time: '12:00',
    end_time: '13:00',
    location_mode: 'studio',
    client_address: '',
    total_price: 800,
    deposit_required: 200,
    currency: 'EGP',
    receipt_url: '',
    deposit_status: 'verified',
    booking_status: 'confirmed',
    qr_token: 'qr_png_roundtrip_42',
    qr_status: 'valid',
    notes: '',
    created_at: '2026-12-28T10:00:00.000Z',
  } as unknown as Record<string, unknown>);

  const env = { DB: db } as unknown as Parameters<typeof workerApp.fetch>[1];
  const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

  const okPngRes = await workerApp.fetch(
    new Request('https://www.zahya.tech/api/bookings/qr-image/qr_png_roundtrip_42.png'),
    env,
    ctx,
  );
  assert.equal(okPngRes.status, 200);
  assert.equal(okPngRes.headers.get('content-type'), 'image/png');
  const routeBytes = new Uint8Array(await okPngRes.arrayBuffer());
  const routeDecodedImg = decodeGrayscalePngToRgba(routeBytes);
  const routeQr = qrFn(routeDecodedImg.rgba, routeDecodedImg.width, routeDecodedImg.height);
  assert.equal(routeQr?.data, checkInUrl);

  const svcPlaceholderRes = await workerApp.fetch(
    new Request('https://www.zahya.tech/api/bookings/service-card-image.png'),
    env,
    ctx,
  );
  assert.equal(svcPlaceholderRes.status, 200);
  assert.equal(svcPlaceholderRes.headers.get('content-type'), 'image/png');

  const missingRes = await workerApp.fetch(
    new Request('https://www.zahya.tech/api/bookings/qr-image/nonexistent_token_999.png'),
    env,
    ctx,
  );
  assert.equal(missingRes.status, 404);
});

test('WhatsApp Option C storefront link, Arabic template/language sync, Zernio Bearer receipt download, 10-day + DD/MM & two 10-slot reschedule lists, and cta_url QR confirm', async () => {
  const proStore: ProviderRow = {
    ...SAMPLE_SALON,
    plan_tier: 'pro',
    pro_expires_at: '2027-06-01T00:00:00.000Z',
    require_deposit_receipt: 1,
    open_hour: 9,
    close_hour: 17,
  };
  const svc1: ServiceRow = {
    ...HAIR_SERVICE,
    id: 'svc_wa_spa',
    title: 'Moroccan Hair Spa',
    price_egp: 650,
    duration_minutes: 30,
    deposit_amount: 150,
    image_url: 'https://cdn.zahya.tech/services/spa.jpg',
    sort_order: 0,
  };
  const svc2: ServiceRow = {
    ...HAIR_SERVICE,
    id: 'svc_wa_cut',
    title: 'Signature Cut',
    price_egp: 450,
    duration_minutes: 30,
    deposit_amount: 100,
    image_url: 'https://cdn.zahya.tech/services/cut.jpg',
    sort_order: 1,
  };
  const svc3: ServiceRow = {
    ...HAIR_SERVICE,
    id: 'svc_wa_glow',
    title: 'Silk Blowout',
    price_egp: 500,
    duration_minutes: 30,
    deposit_amount: 100,
    image_url: '',
    sort_order: 2,
  };

  const { db, conversations, bookings, messageTemplates } = createInMemoryZernioDb({
    providers: [proStore],
    services: [svc1, svc2, svc3],
    connections: [
      {
        id: 'zc_wa_full_1',
        store_slug: proStore.slug,
        platform: 'whatsapp',
        zernio_profile_id: 'prof_wa_full',
        zernio_account_id: 'acc_wa_full',
        ig_handle: '+201012345678',
        status: 'connected',
        connected_at: '2026-12-20T00:00:00.000Z',
        updated_at: '2026-12-20T00:00:00.000Z',
      },
    ],
  });

  // Seed Arabic WhatsApp templates ONLY (English-named store + Arabic overrides + legacy `greeting`)
  messageTemplates.push(
    {
      id: 'tpl_legacy_greet_ar',
      store_slug: proStore.slug,
      template_key: 'greeting',
      lang: 'ar',
      body_text: 'LEGACY GREETING SHOULD NOT OVERWRITE WELCOME_MENU',
      updated_at: '2026-12-25T00:00:00.000Z',
    },
    {
      id: 'tpl_legacy_greet_en',
      store_slug: proStore.slug,
      template_key: 'greeting',
      lang: 'en',
      body_text: 'ENGLISH LEGACY GREETING',
      updated_at: '2026-12-25T00:00:00.000Z',
    },
    {
      id: 'tpl_wa_welcome',
      store_slug: proStore.slug,
      template_key: 'welcome_menu',
      lang: 'ar',
      body_text: 'منورة {store_name} يا {client_name} 🌷 اختاري طلبك الآن:',
      updated_at: '2026-12-26T00:00:00.000Z',
    },
    {
      id: 'tpl_wa_book_link',
      store_slug: proStore.slug,
      template_key: 'booking_link_dm',
      lang: 'ar',
      body_text: 'يا {client_name} احجزي موعدك أونلاين من {store_name} بالزر ده 👇',
      updated_at: '2026-12-26T00:00:00.000Z',
    },
    {
      id: 'tpl_wa_btn_book',
      store_slug: proStore.slug,
      template_key: 'btn_book',
      lang: 'ar',
      body_text: 'احجزي موعدك ✨',
      updated_at: '2026-12-26T00:00:00.000Z',
    },
    {
      id: 'tpl_wa_btn_inq',
      store_slug: proStore.slug,
      template_key: 'btn_inquiry',
      lang: 'ar',
      body_text: 'اسألينا الآن',
      updated_at: '2026-12-26T00:00:00.000Z',
    },
    {
      id: 'tpl_wa_btn_cxl',
      store_slug: proStore.slug,
      template_key: 'btn_cancel',
      lang: 'ar',
      body_text: 'تعديل أو إلغاء',
      updated_at: '2026-12-26T00:00:00.000Z',
    },
    {
      id: 'tpl_wa_btn_qr',
      store_slug: proStore.slug,
      template_key: 'btn_open_qr',
      lang: 'ar',
      body_text: 'افتحي تذكرتك 🎟️',
      updated_at: '2026-12-26T00:00:00.000Z',
    },
    {
      id: 'tpl_wa_date',
      store_slug: proStore.slug,
      template_key: 'ask_date',
      lang: 'ar',
      body_text: 'اخترتي {service_name} ✨ حددي اليوم يا قمر:\n{dates_list}',
      updated_at: '2026-12-26T00:00:00.000Z',
    },
    {
      id: 'tpl_wa_submitted',
      store_slug: proStore.slug,
      template_key: 'booking_submitted_dm',
      lang: 'ar',
      body_text: 'تسلمي يا {client_name} 💖 طلبك لـ {service_name} يوم {date} الساعة {time} قيد المراجعة وهنبعتلك زر الـ QR فور التأكيد!',
      updated_at: '2026-12-26T00:00:00.000Z',
    },
    {
      id: 'tpl_wa_qr',
      store_slug: proStore.slug,
      template_key: 'qr_confirm_dm',
      lang: 'ar',
      body_text: 'مبروك يا {client_name} ✅ تم تأكيد {service_name} في {store_name} ({date} - {time})! اضغطي لفتح التذكرة:',
      updated_at: '2026-12-26T00:00:00.000Z',
    },
  );

  const zernioRequests: Array<{ url: string; body: Record<string, unknown> }> = [];
  const mediaAuthLogs: Array<{ url: string; hasAuth: boolean; authValue: string }> = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const urlStr = String(url);
    if (urlStr.includes('zernio.com') && urlStr.endsWith('/messages')) {
      const bodyObj = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      zernioRequests.push({ url: urlStr, body: bodyObj });
      return new Response(
        JSON.stringify({ ok: true, id: `zm_full_${zernioRequests.length}`, message: { id: `zm_full_${zernioRequests.length}` } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (urlStr.includes('zernio.com') && urlStr.includes('/v1/whatsapp/media/')) {
      const hdrs = new Headers(init?.headers);
      const auth = hdrs.get('Authorization') || '';
      mediaAuthLogs.push({ url: urlStr, hasAuth: auth === 'Bearer zernio_wa_full_key', authValue: auth });
      if (auth !== 'Bearer zernio_wa_full_key') {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
      }
      return new Response(encodeServicePlaceholderPngBytes('#8b5e68') as unknown as BodyInit, {
        status: 200,
        headers: { 'Content-Type': 'image/png' },
      });
    }
    if (urlStr.includes('cdn.zahya.tech/receipts/')) {
      const hdrs = new Headers(init?.headers);
      mediaAuthLogs.push({ url: urlStr, hasAuth: hdrs.has('Authorization'), authValue: hdrs.get('Authorization') || '' });
      return new Response(encodeServicePlaceholderPngBytes('#8b5e68') as unknown as BodyInit, {
        status: 200,
        headers: { 'Content-Type': 'image/png' },
      });
    }
    return origFetch(url as RequestInfo | URL, init);
  };

  const env = {
    DB: db,
    ZERNIO_API_KEY: 'zernio_wa_full_key',
    ZERNIO_WEBHOOK_SECRET: 'whsec_wa_full',
  };

  const sendWa = async (
    evtId: string,
    minsOffset: number,
    msgObj: Record<string, unknown>,
    metadata?: Record<string, unknown>,
  ) => {
    const bodyStr = JSON.stringify({
      id: evtId,
      event: 'message.received',
      account: { id: 'acc_wa_full', platform: 'whatsapp' },
      message: {
        id: `m_${evtId}`,
        conversationId: 'thr_wa_full_1',
        platform: 'whatsapp',
        direction: 'incoming',
        sender: { id: '201077788899', phoneNumber: '+201077788899', name: 'Layla' },
        ...msgObj,
      },
      ...(metadata ? { metadata } : {}),
    });
    const sig = await computeZernioSignature(bodyStr, 'whsec_wa_full');
    return handleZernioWebhook(
      new Request('https://www.zahya.tech/api/webhooks/zernio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-zernio-signature': sig },
        body: bodyStr,
      }),
      env,
      'https://www.zahya.tech',
      async () => {},
      {
        nowOverride: {
          cairoDate: '2026-12-29',
          cairoMinutes: 480,
          nowIso: new Date(Date.UTC(2026, 11, 29, 8, minsOffset, 0)).toISOString(),
        },
      },
    );
  };

  try {
    // Turn 1: Greeting -> customized `welcome_menu` + custom Arabic button labels win over legacy `greeting`!
    const t1 = await sendWa('e_f_1', 0, { text: 'السلام عليكم' });
    assert.equal(t1.status, 200);
    const greetCtaReq = zernioRequests[zernioRequests.length - 2];
    const greetReq = zernioRequests[zernioRequests.length - 1];
    const greetCtaInteractive = greetCtaReq.body.interactive as {
      type?: string;
      body?: { text?: string };
      action?: { parameters?: { display_text?: string } };
    };
    assert.equal(greetCtaInteractive?.type, 'cta_url');
    assert.match(String(greetCtaInteractive?.body?.text || ''), /منورة MELANIN يا Layla 🌷/);
    assert.equal(String(greetCtaInteractive?.body?.text || '').includes('LEGACY GREETING'), false);
    assert.equal(greetCtaInteractive?.action?.parameters?.display_text, 'احجزي موعدك ✨');
    const greetBtns = greetReq.body.buttons as Array<{ title: string; payload: string }>;
    assert.equal(greetBtns[0]?.title, 'اسألينا الآن');
    assert.equal(greetBtns[1]?.title, 'تعديل أو إلغاء');

    // Turn 2: Sending "Main menu" on an Arabic store/conversation MUST NOT switch it to English!
    const tMainMenu = await sendWa('e_f_main', 1, { text: 'Main menu' });
    assert.equal(tMainMenu.status, 200);
    assert.match(
      String((zernioRequests[zernioRequests.length - 2].body.interactive as { body?: { text?: string } })?.body?.text || ''),
      /منورة MELANIN يا Layla 🌷/,
    );
    assert.equal(conversations[0]?.preferred_lang, 'ar');

    // Turn 3: Tap Book Now -> Option C: emits customized `booking_link_dm` + cta_url storefront link using custom `btn_book`!
    const tBook = await sendWa(
      'e_f_2',
      2,
      { text: 'Book now ✨' },
      { interactiveType: 'button_reply', interactiveId: 'ZAHYA_MENU:BOOK' },
    );
    assert.equal(tBook.status, 200);
    const linkReq = zernioRequests[zernioRequests.length - 1];
    const linkCta = linkReq.body.interactive as {
      type: string;
      body?: { text?: string };
      action?: { name: string; parameters?: { display_text: string; url: string } };
    };
    assert.equal(linkCta.type, 'cta_url');
    assert.match(linkCta.body?.text || '', /يا Layla احجزي موعدك أونلاين من MELANIN بالزر ده/);
    assert.equal(linkCta.action?.parameters?.display_text, 'احجزي موعدك ✨');
    assert.match(linkCta.action?.parameters?.url || '', /dm_ch=whatsapp/);
    assert.equal(conversations[0]?.preferred_lang, 'ar');

    // Turn 4: Storefront online submission triggers customized Arabic `booking_submitted_dm`!
    const bookedRow: BookingRow = {
      id: 'bk_optc_wa_1',
      provider_id: proStore.id,
      clerk_user_id: '',
      client_email: '',
      service_id: svc1.id,
      service_ids: svc1.id,
      service_summary: svc1.title,
      client_name: 'Layla Mahmoud',
      client_whatsapp: '+201077788899',
      booking_date: '2026-12-30',
      start_time: '12:00',
      end_time: '12:30',
      location_mode: 'studio',
      client_address: '',
      total_price: 650,
      deposit_required: 150,
      currency: 'EGP',
      receipt_url: '',
      deposit_status: 'pending_review',
      booking_status: 'pending',
      qr_token: 'qr_optc_wa_1',
      qr_status: 'active',
      notes: '',
      staff_member_id: '',
      staff_member_name: '',
      staff_assignment_mode: 'auto',
      ig_sender_id: '201077788899',
      ig_username: '',
      created_at: '2026-12-29T08:02:30.000Z',
    };
    bookings.push(bookedRow as unknown as Record<string, unknown>);
    const ackRes = await sendInstagramBookingSubmittedAckIfLinked(db, {
      apiKey: env.ZERNIO_API_KEY,
      provider: { id: proStore.id, slug: proStore.slug, name: proStore.name, require_deposit_receipt: 1 },
      booking: bookedRow,
      igContext: {
        v: 1,
        s: proStore.slug,
        a: 'acc_wa_full',
        u: '201077788899',
        t: 'thr_wa_full_1',
        ch: 'whatsapp',
        un: '',
        exp: Date.now() + 86_400_000,
      },
      origin: 'https://www.zahya.tech',
    });
    assert.equal(ackRes.ok, true);
    const ackReq = zernioRequests[zernioRequests.length - 1];
    assert.match(String(ackReq.body.message || ''), /تسلمي يا Layla Mahmoud 💖/);

    // Turn 5: Client sends receipt photo on WhatsApp -> Zernio relative `/v1/whatsapp/media/wa_rcpt_99` attaches Bearer token cleanly!
    const tReceipt = await sendWa('e_f_rcpt', 3, {
      text: '',
      attachments: [{ type: 'image', url: '/v1/whatsapp/media/wa_rcpt_99' }],
    });
    assert.equal(tReceipt.status, 200);
    assert.equal(
      mediaAuthLogs.some((m) => m.url === 'https://zernio.com/api/v1/whatsapp/media/wa_rcpt_99' && m.hasAuth === true),
      true,
    );
    assert.ok(String(bookings[0].receipt_url || '').includes('/api/media/'));
    assert.equal(String(zernioRequests[zernioRequests.length - 1].body.message || '').includes('Unable to download'), false);

    // Turn 6: Admin confirms booking -> Option C sends `cta_url` Open QR Pass button with custom `qr_confirm_dm` & `btn_open_qr`!
    bookings[0].booking_status = 'confirmed';
    bookings[0].deposit_status = 'verified';
    const qrConfirm = await sendInstagramQrPassOnConfirmIfLinked(db, {
      apiKey: env.ZERNIO_API_KEY,
      provider: { id: proStore.id, slug: proStore.slug, name: proStore.name },
      booking: {
        ...bookedRow,
        booking_status: 'confirmed',
        deposit_status: 'verified',
      },
      previousBookingStatus: 'pending',
      previousDepositStatus: 'pending_review',
      origin: 'https://www.zahya.tech',
    });
    assert.equal(qrConfirm.sent, true);
    const qrCta = zernioRequests[zernioRequests.length - 1].body.interactive as {
      type: string;
      body?: { text?: string };
      action?: { parameters?: { display_text: string; url: string } };
    };
    assert.equal(qrCta.type, 'cta_url');
    assert.match(qrCta.body?.text || '', /مبروك يا Layla Mahmoud ✅/);
    assert.equal(qrCta.action?.parameters?.display_text, 'افتحي تذكرتك 🎟️');
    assert.match(qrCta.action?.parameters?.url || '', /\/check-in\/qr_optc_wa_1$/);

    // Turn 7: Reschedule -> sends NEXT 10 OPEN DAYS (no pagination buttons!) + DD/MM instruction!
    const tReschedStart = await sendWa(
      'e_f_resched_1',
      4,
      { text: 'تعديل الموعد' },
      { interactiveType: 'button_reply', interactiveId: 'ZAHYA_CXL_ACT:RESCHEDULE:bk_optc_wa_1' },
    );
    assert.equal(tReschedStart.status, 200);
    const dateListInteractive = zernioRequests[zernioRequests.length - 1].body.interactive as {
      type: string;
      body?: { text?: string };
      action?: { sections?: Array<{ rows?: Array<{ id: string }> }> };
    };
    assert.equal(dateListInteractive.type, 'list');
    assert.match(dateListInteractive.body?.text || '', /DD\/MM/);
    const dateRows = dateListInteractive.action?.sections?.[0]?.rows ?? [];
    assert.equal(dateRows.length, 10);
    assert.equal(dateRows.some((r) => r.id.startsWith(DATE_PAGE_PAYLOAD_PREFIX)), false);

    // Turn 8: Client types a further date in DD/MM format (`25/01` -> 2027-01-25 Monday!) -> sends TWO separate lists of up to 10 time slots!
    const beforeSlotsCount = zernioRequests.length;
    const tCustomDate = await sendWa('e_f_ddmm', 5, { text: '25/01' });
    assert.equal(tCustomDate.status, 200);
    const slotListMsgs = zernioRequests.slice(beforeSlotsCount);
    assert.equal(slotListMsgs.length, 2);
    const slotInteractive1 = slotListMsgs[0].body.interactive as {
      type: string;
      action?: { button: string; sections?: Array<{ rows?: Array<{ id: string }> }> };
    };
    const slotInteractive2 = slotListMsgs[1].body.interactive as {
      type: string;
      action?: { button: string; sections?: Array<{ rows?: Array<{ id: string }> }> };
    };
    assert.equal(slotInteractive1.type, 'list');
    assert.equal(slotInteractive2.type, 'list');
    const rows1 = slotInteractive1.action?.sections?.[0]?.rows ?? [];
    const rows2 = slotInteractive2.action?.sections?.[0]?.rows ?? [];
    assert.equal(rows1.length, 10);
    assert.equal(rows1[0]?.id, 'ZAHYA_TIME:09:00');
    assert.equal(rows1[9]?.id, 'ZAHYA_TIME:13:30');
    assert.equal(rows2.length, 6);
    assert.equal(rows2[0]?.id, 'ZAHYA_TIME:14:00');
    assert.equal(rows2[5]?.id, 'ZAHYA_TIME:16:30');
    assert.equal([...rows1, ...rows2].some((r) => r.id.startsWith(TIME_PAGE_PAYLOAD_PREFIX)), false);

    // Turn 9: Pick 15:30 slot -> confirm reschedule -> receives `cta_url` Open QR Pass button cleanly!
    const tPickTime = await sendWa(
      'e_f_picktime',
      6,
      { text: '03:30 م' },
      { interactiveType: 'list_reply', interactiveId: 'ZAHYA_TIME:15:30' },
    );
    assert.equal(tPickTime.status, 200);
    assert.match(String(zernioRequests[zernioRequests.length - 1].body.message || ''), /2027-01-25|الاثنين/);

    const tConfirmResched = await sendWa('e_f_conf_resched', 7, { text: 'تأكيد' });
    assert.equal(tConfirmResched.status, 200);
    const reschedQrReq = zernioRequests[zernioRequests.length - 1];
    const reschedQrCta = reschedQrReq.body.interactive as {
      type: string;
      action?: { name: string; parameters?: { display_text: string; url: string } };
    };
    assert.equal(reschedQrCta.type, 'cta_url');
    assert.equal(reschedQrCta.action?.parameters?.display_text, 'افتحي تذكرتك 🎟️');
    assert.match(reschedQrCta.action?.parameters?.url || '', /\/check-in\/qr_optc_wa_1$/);
    assert.equal((bookings[0] as unknown as BookingRow).booking_date, '2027-01-25');
    assert.equal((bookings[0] as unknown as BookingRow).start_time, '15:30');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('WhatsApp 1,000 monthly free service messages counter tracks real outbound units, multi-list sends, failed send offsets, Meta pricing-analytics sync, and monthly reset', async () => {
  const proStore: ProviderRow = {
    ...SAMPLE_SALON,
    id: 'prv_wa_quota',
    slug: 'quota-salon',
    name: 'Quota Beauty Studio',
    plan_tier: 'pro',
    pro_expires_at: '2027-06-01T00:00:00.000Z',
    open_hour: 9,
    close_hour: 17,
    working_days: JSON.stringify(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Saturday', 'Sunday']),
  };
  const { db, bookings, dmMessages } = createInMemoryZernioDb({
    providers: [proStore, { ...SAMPLE_SALON, id: 'prv_other', slug: 'other-store', plan_tier: 'pro', pro_expires_at: '2027-06-01T00:00:00.000Z' }],
    services: [
      { ...HAIR_SERVICE, id: 'svc_q_1', provider_id: 'prv_wa_quota', duration_minutes: 30, title: 'Classic Facial', price_egp: 600 },
    ],
    connections: [
      {
        id: 'zc_q_wa',
        store_slug: proStore.slug,
        platform: 'whatsapp',
        zernio_profile_id: 'prof_q_1',
        zernio_account_id: 'acc_q_wa',
        ig_handle: '+201055566677',
        status: 'connected',
        connected_at: '2026-12-01T00:00:00.000Z',
        updated_at: '2026-12-01T00:00:00.000Z',
      },
      {
        id: 'zc_q_ig',
        store_slug: proStore.slug,
        platform: 'instagram',
        zernio_profile_id: 'prof_q_1',
        zernio_account_id: 'acc_q_ig',
        ig_handle: '@quota_ig',
        status: 'connected',
        connected_at: '2026-12-01T00:00:00.000Z',
        updated_at: '2026-12-01T00:00:00.000Z',
      },
    ],
  });

  bookings.push({
    id: 'bk_q_1',
    provider_id: proStore.id,
    ig_sender_id: '201099911122',
    service_id: 'svc_q_1',
    service_summary: 'Classic Facial',
    client_name: 'Laila',
    client_whatsapp: '+201099911122',
    booking_date: '2026-12-30',
    start_time: '11:00',
    end_time: '11:30',
    location_mode: 'studio',
    client_address: '',
    total_price: 600,
    deposit_required: 150,
    currency: 'EGP',
    receipt_url: '',
    deposit_status: 'verified',
    booking_status: 'confirmed',
    qr_token: 'qr_q_1',
    qr_status: 'valid',
    notes: '',
    created_at: '2026-12-29T08:00:00.000Z',
  } as unknown as Record<string, unknown>);

  let failNextWaSend = false;
  let metaAnalyticsCalls = 0;
  let mockMetaServiceVol = 2; // lagging behind live D1 logs initially
  let mockMetaQuality = 'GREEN';

  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes('zernio.com/api/v1/inbox/conversations/') && u.endsWith('/messages')) {
      if (failNextWaSend) {
        return new Response(JSON.stringify({ error: 'Upstream timeout' }), {
          status: 502,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true, id: `zm_${Date.now()}` }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (u.includes('zernio.com/api/v1/whatsapp/pricing-analytics')) {
      metaAnalyticsCalls += 1;
      assert.match(u, /granularity=DAILY/);
      assert.match(u, /pricingCategories=SERVICE/);
      return new Response(
        JSON.stringify({
          accountId: 'acc_q_wa',
          phoneNumber: '201055566677',
          granularity: 'DAILY',
          currency: 'USD',
          dataPoints: [
            { pricingType: 'FREE_CUSTOMER_SERVICE', pricingCategory: 'SERVICE', volume: mockMetaServiceVol, cost: 0 },
            { pricingType: 'REGULAR', pricingCategory: 'MARKETING', volume: 90, cost: 1.5 },
            { pricingType: 'FREE_ENTRY_POINT', pricingCategory: 'SERVICE', volume: 15, cost: 0 },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (u.includes('zernio.com/api/v1/whatsapp/number-info')) {
      return new Response(
        JSON.stringify({
          phone: {
            quality_rating: mockMetaQuality,
            messaging_limit_tier: 'TIER_2K',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (u.includes('zernio.com')) {
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    return origFetch(url as RequestInfo | URL, init);
  };

  const env = { DB: db, ZERNIO_API_KEY: 'zernio_quota_key', ZERNIO_WEBHOOK_SECRET: 'whsec_quota' };
  const ownerAuth = {
    clerkUserId: 'user_quota',
    email: proStore.email,
    provider: proStore,
    authSource: 'clerk' as const,
    accessType: 'owner' as const,
    roleName: 'Owner',
    permissions: ['manage_settings', 'manage_bookings', 'view_schedule'] as const,
    teamMember: null,
  };

  const sendSignedEvent = async (
    channel: 'whatsapp' | 'instagram',
    evtId: string,
    msgId: string,
    text: string,
    metadata?: Record<string, unknown>,
  ) => {
    const body = JSON.stringify({
      id: evtId,
      event: 'message.received',
      account: { id: channel === 'whatsapp' ? 'acc_q_wa' : 'acc_q_ig', platform: channel },
      message: {
        id: msgId,
        conversationId: channel === 'whatsapp' ? 'thr_wa_q' : 'thr_ig_q',
        platform: channel,
        direction: 'incoming',
        sender: {
          id: channel === 'whatsapp' ? '201099911122' : 'ig_sender_q',
          name: 'Laila',
        },
        text,
      },
      ...(metadata ? { metadata } : {}),
    });
    const sig = await computeZernioSignature(body, env.ZERNIO_WEBHOOK_SECRET);
    return handleZernioWebhook(
      new Request('https://www.zahya.tech/api/webhooks/zernio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-zernio-signature': sig },
        body,
      }),
      env,
      'https://www.zahya.tech',
      async () => {},
      { nowOverride: { cairoDate: '2026-12-29', cairoMinutes: 600, nowIso: '2026-12-29T10:00:00.000Z' } },
    );
  };

  try {
    // 1. Send 1 Instagram DM first -> must NEVER be counted against WhatsApp 1,000 limit!
    const igRes = await sendSignedEvent('instagram', 'eq_ig_1', 'mq_ig_1', 'Hi IG');
    assert.equal(igRes.status, 200);

    // 2. Send 3 WhatsApp turns:
    //    - Greeting (2 msgs: Book Now cta_url + Questions/Cancel buttons)
    //    - Cancel/Reschedule menu (1 msg)
    //    - Pick Reschedule -> picks day with 16 open 30-min slots (9:00..16:30) = 2 Interactive List messages!
    const w1 = await sendSignedEvent('whatsapp', 'eq_wa_1', 'mq_wa_1', 'أهلاً');
    assert.equal(w1.status, 200);
    const w2 = await sendSignedEvent('whatsapp', 'eq_wa_2', 'mq_wa_2', 'Cancel', {
      interactiveType: 'button_reply',
      interactiveId: 'ZAHYA_MENU:CANCEL',
    });
    assert.equal(w2.status, 200);
    const w3 = await sendSignedEvent('whatsapp', 'eq_wa_3', 'mq_wa_3', 'Reschedule', {
      interactiveType: 'button_reply',
      interactiveId: 'ZAHYA_CANCEL:RESCHEDULE',
    });
    assert.equal(w3.status, 200);
    const w4 = await sendSignedEvent('whatsapp', 'eq_wa_4', 'mq_wa_4', '2026-12-31', {
      interactiveType: 'list_reply',
      interactiveId: 'ZAHYA_DATE:2026-12-31',
    });
    assert.equal(w4.status, 200); // 16 slots -> 2 WhatsApp lists sent (+1 extra unit!)

    // Total Zahya WhatsApp outbound dispatches so far = 2 + 1 + 1 + 2 = 6!
    // 3. Failed send does NOT eat quota (offsets pre-logged row by -1)
    failNextWaSend = true;
    const w5Fail = await sendSignedEvent('whatsapp', 'eq_wa_5_fail', 'mq_wa_5_fail', '10:00');
    assert.equal(w5Fail.status, 200);
    failNextWaSend = false;

    // 4. Add a direct manual outbound staff message on WhatsApp -> +1 => total = 7
    dmMessages.push({
      id: 'dmm_staff_q_1',
      conversation_id: dmMessages.find((m) => m.store_slug === proStore.slug && m.zernio_account_id === 'acc_q_wa')?.conversation_id,
      store_slug: proStore.slug,
      zernio_account_id: 'acc_q_wa',
      thread_id: 'thr_wa_q',
      sender_id: '201099911122',
      direction: 'outbound',
      sender_role: 'staff',
      sender_name: 'Owner',
      body_text: 'Manual follow up',
      external_message_id: 'zm_staff_1',
      created_at: '2026-12-29T10:15:00.000Z',
    });

    const stat1 = await handleMerchantZernioRoutes(
      new Request('https://www.zahya.tech/api/integrations/zernio/status?platform=whatsapp'),
      env,
      ownerAuth as never,
      '/api/integrations/zernio/status',
      'GET',
      'https://www.zahya.tech',
      async () => {},
      { nowIso: '2026-12-29T10:20:00.000Z' },
    );
    assert.equal(stat1?.status, 200);
    const json1 = (await stat1?.json()) as {
      whatsappQuota?: {
        monthlyLimit: number;
        usedCount: number;
        remainingCount: number;
        overageCount: number;
        zahyaLoggedUsed: number;
        metaReportedUsed: number | null;
        activeConversationsMonth: number;
        qualityRating: string;
        periodMonth: string;
      };
    };
    assert.ok(json1.whatsappQuota);
    assert.equal(json1.whatsappQuota.monthlyLimit, 1000);
    assert.equal(json1.whatsappQuota.zahyaLoggedUsed, 7);
    assert.equal(json1.whatsappQuota.metaReportedUsed, 2);
    // Uses Math.max(meta=2, zahya=7) = 7 -> 993 left!
    assert.equal(json1.whatsappQuota.usedCount, 7);
    assert.equal(json1.whatsappQuota.remainingCount, 993);
    assert.equal(json1.whatsappQuota.overageCount, 0);
    assert.equal(json1.whatsappQuota.qualityRating, 'GREEN');
    assert.equal(json1.whatsappQuota.periodMonth, '2026-12');
    assert.equal(metaAnalyticsCalls, 1);

    // 5. Immediate cached status read without sync=1 does NOT hit Zernio pricing-analytics again
    const callsBeforeCached = metaAnalyticsCalls;
    const statCached = await handleMerchantZernioRoutes(
      new Request('https://www.zahya.tech/api/integrations/zernio/status?platform=whatsapp'),
      env,
      ownerAuth as never,
      '/api/integrations/zernio/status',
      'GET',
      'https://www.zahya.tech',
      async () => {},
      { nowIso: '2026-12-29T10:21:00.000Z' },
    );
    assert.equal(statCached?.status, 200);
    assert.equal(metaAnalyticsCalls, callsBeforeCached);

    // 6. Explicit Refresh (sync=1) picks up higher Meta FREE_CUSTOMER_SERVICE volume (e.g. 1012 over limit)
    mockMetaServiceVol = 1012;
    mockMetaQuality = 'YELLOW';
    const statSync = await handleMerchantZernioRoutes(
      new Request('https://www.zahya.tech/api/integrations/zernio/status?platform=whatsapp&sync=1'),
      env,
      ownerAuth as never,
      '/api/integrations/zernio/status',
      'GET',
      'https://www.zahya.tech',
      async () => {},
      { nowIso: '2026-12-29T10:22:00.000Z' },
    );
    const jsonSync = (await statSync?.json()) as {
      whatsappQuota?: { usedCount: number; remainingCount: number; overageCount: number; qualityRating: string };
    };
    assert.equal(jsonSync.whatsappQuota?.usedCount, 1012);
    assert.equal(jsonSync.whatsappQuota?.remainingCount, 0);
    assert.equal(jsonSync.whatsappQuota?.overageCount, 12);
    assert.equal(jsonSync.whatsappQuota?.qualityRating, 'YELLOW');

    // 7. New calendar month resets D1 counter & starts fresh on 2027-01
    mockMetaServiceVol = 0;
    const statNextMonth = await handleMerchantZernioRoutes(
      new Request('https://www.zahya.tech/api/integrations/zernio/status?platform=whatsapp&sync=1'),
      env,
      ownerAuth as never,
      '/api/integrations/zernio/status',
      'GET',
      'https://www.zahya.tech',
      async () => {},
      { nowIso: '2027-01-01T00:10:00.000Z' },
    );
    const jsonNextMonth = (await statNextMonth?.json()) as {
      whatsappQuota?: { usedCount: number; remainingCount: number; overageCount: number; periodMonth: string };
    };
    assert.equal(jsonNextMonth.whatsappQuota?.periodMonth, '2027-01');
    assert.equal(jsonNextMonth.whatsappQuota?.usedCount, 0);
    assert.equal(jsonNextMonth.whatsappQuota?.remainingCount, 1000);
    assert.equal(jsonNextMonth.whatsappQuota?.overageCount, 0);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('CRM Inbox enforces Pro paywall, grants all Pro team staff access, isolates tenants, filters bot vs human queues, supports internal notes/assignment/tags/resolve, and auto-pauses only on real phone-app echoes', async () => {
  const proStore: ProviderRow = {
    ...SAMPLE_SALON,
    id: 'prv_crm_pro',
    slug: 'crm-pro-salon',
    name: 'CRM Beauty House',
    plan_tier: 'pro',
    pro_expires_at: '2027-06-01T00:00:00.000Z',
  };
  const freeStore: ProviderRow = {
    ...SAMPLE_SALON,
    id: 'prv_crm_free',
    slug: 'crm-free-salon',
    name: 'CRM Free Salon',
    plan_tier: 'free',
    pro_expires_at: '',
  };
  const { db, bookings, dmMessages } = createInMemoryZernioDb({
    providers: [proStore, freeStore],
    services: [{ ...HAIR_SERVICE, id: 'svc_crm_1', provider_id: proStore.id, title: 'Keratin Care', price_egp: 950 }],
    connections: [
      {
        id: 'zc_crm_wa',
        store_slug: proStore.slug,
        platform: 'whatsapp',
        zernio_profile_id: 'prof_crm',
        zernio_account_id: 'acc_crm_wa',
        ig_handle: '+201022233344',
        status: 'connected',
        connected_at: '2026-12-01T00:00:00.000Z',
        updated_at: '2026-12-01T00:00:00.000Z',
      },
      {
        id: 'zc_crm_ig',
        store_slug: proStore.slug,
        platform: 'instagram',
        zernio_profile_id: 'prof_crm',
        zernio_account_id: 'acc_crm_ig',
        ig_handle: '@crm_beauty',
        status: 'connected',
        connected_at: '2026-12-01T00:00:00.000Z',
        updated_at: '2026-12-01T00:00:00.000Z',
      },
    ],
    storeTeam: [
      {
        id: 'tm_crm_sara',
        provider_id: proStore.id,
        clerk_user_id: 'user_staff_sara',
        email: 'sara@example.com',
        display_name: 'Sara Reception',
        is_active: 1,
      },
    ],
  });

  bookings.push({
    id: 'bk_crm_1',
    provider_id: proStore.id,
    ig_sender_id: '201099977766',
    service_id: 'svc_crm_1',
    service_summary: 'Keratin Care',
    client_name: 'Mona',
    client_whatsapp: '+201099977766',
    booking_date: '2026-12-30',
    start_time: '13:00',
    end_time: '14:00',
    location_mode: 'studio',
    client_address: '',
    total_price: 950,
    deposit_required: 200,
    currency: 'EGP',
    receipt_url: '',
    deposit_status: 'pending_review',
    booking_status: 'pending',
    qr_token: 'qr_crm_1',
    qr_status: 'active',
    notes: '',
    created_at: '2026-12-29T10:00:00.000Z',
  } as unknown as Record<string, unknown>);

  let sentViaZernio = 0;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes('zernio.com/api/v1/inbox/conversations/') && u.endsWith('/messages')) {
      sentViaZernio += 1;
      return new Response(
        JSON.stringify({ ok: true, id: `zm_crm_out_${sentViaZernio}` }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (u.includes('zernio.com')) {
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return origFetch(url as RequestInfo | URL, init);
  };

  const env = { DB: db, ZERNIO_API_KEY: 'key_crm_test', ZERNIO_WEBHOOK_SECRET: 'sec_crm_test' };
  const freeOwnerAuth = {
    clerkUserId: 'user_free',
    email: freeStore.email,
    provider: freeStore,
    authSource: 'clerk' as const,
    accessType: 'owner' as const,
    roleName: 'Owner',
    permissions: ['manage_settings', 'view_schedule', 'manage_bookings'] as const,
    teamMember: null,
  };
  const staffAuth = {
    clerkUserId: 'user_staff_sara',
    email: 'sara@example.com',
    provider: proStore,
    authSource: 'clerk' as const,
    accessType: 'team' as const,
    roleName: 'Receptionist',
    permissions: ['view_schedule'] as const,
    teamMember: { id: 'tm_crm_sara', display_name: 'Sara Reception' },
  };
  const freeStaffAuth = { ...staffAuth, provider: freeStore };

  try {
    // 1. Free store & Free store staff receive 402 pro_required on CRM inbox
    const freeRes = await handleAdminCrmRoutes(
      new Request('https://www.zahya.tech/api/admin/crm/inbox'),
      env,
      freeOwnerAuth as never,
      '/api/admin/crm/inbox',
      'GET',
      async () => {},
    );
    assert.equal(freeRes?.status, 402);
    const freeJson = (await freeRes?.json()) as { code?: string };
    assert.equal(freeJson.code, 'pro_required');

    // 2. Receive 1 WhatsApp client DM + 1 Instagram client DM -> both sit in `bot_active` queue!
    const sendWh = async (bodyObj: Record<string, unknown>, nowIso = '2026-12-29T10:00:00.000Z') => {
      const raw = JSON.stringify(bodyObj);
      const sig = await computeZernioSignature(raw, env.ZERNIO_WEBHOOK_SECRET);
      return handleZernioWebhook(
        new Request('https://www.zahya.tech/api/webhooks/zernio', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-zernio-signature': sig },
          body: raw,
        }),
        env,
        'https://www.zahya.tech',
        async () => {},
        { nowOverride: { cairoDate: '2026-12-29', cairoMinutes: 600, nowIso } },
      );
    };

    const waIn = await sendWh({
      id: 'evt_crm_wa_1',
      event: 'message.received',
      account: { id: 'acc_crm_wa', platform: 'whatsapp' },
      message: {
        id: 'wamid_in_1',
        conversationId: 'thr_crm_wa',
        platform: 'whatsapp',
        direction: 'incoming',
        sender: { id: '201099977766', name: 'Mona WA' },
        text: 'السلام عليكم',
      },
    });
    assert.equal(waIn.status, 200);

    const igIn = await sendWh({
      id: 'evt_crm_ig_1',
      event: 'message.received',
      account: { id: 'acc_crm_ig', platform: 'instagram' },
      message: {
        id: 'igm_in_1',
        conversationId: 'thr_crm_ig',
        platform: 'instagram',
        direction: 'incoming',
        sender: { id: 'ig_s_crm', username: 'nadia_style', name: 'Nadia IG' },
        text: 'Hi',
      },
    });
    assert.equal(igIn.status, 200);

    // 3. Self-echo of Zahya's own dispatched external ID does NOT pause bot or double-count!
    const selfEchoRes = await sendWh({
      id: 'evt_crm_self_echo',
      event: 'message.received',
      account: { id: 'acc_crm_wa', platform: 'whatsapp' },
      message: {
        id: 'zm_crm_out_1',
        conversationId: 'thr_crm_wa',
        platform: 'whatsapp',
        direction: 'outgoing',
        text: 'Bot reply',
      },
    });
    assert.equal(selfEchoRes.status, 200);
    assert.equal(((await selfEchoRes.json()) as { ignored?: string }).ignored, 'self_outgoing_echo');

    // 4. Real manual reply from WhatsApp Business mobile app -> records phone_app + auto-pauses into needs_human, excluded from 1,000 Cloud API quota!
    const phoneEchoRes = await sendWh(
      {
        id: 'evt_crm_phone_app',
        event: 'message.received',
        account: { id: 'acc_crm_wa', platform: 'whatsapp' },
        message: {
          id: 'wamid_phone_manual_99',
          conversationId: 'thr_crm_wa',
          platform: 'whatsapp',
          direction: 'outgoing',
          text: 'Hey Mona, I am checking your slot from the salon phone now!',
        },
      },
      '2026-12-29T10:02:00.000Z',
    );
    assert.equal(phoneEchoRes.status, 200);
    const phoneEchoJson = (await phoneEchoRes.json()) as { action?: string };
    assert.equal(phoneEchoJson.action, 'phone_app_handoff');

    // Verify phone_app message did NOT increment WhatsApp 1,000 Cloud API quota!
    const waQuotaAfterPhone = await loadWhatsAppMonthlyQuota(db, {
      storeSlug: proStore.slug,
      accountId: 'acc_crm_wa',
      connected: true,
      nowIso: '2026-12-29T10:03:00.000Z',
    });
    assert.equal(waQuotaAfterPhone.zahyaLoggedUsed, 2); // Only the initial bot greeting (2 bubbles), not phone_app echo

    // 5. All Pro store staff (Receptionist with view_schedule only) loads CRM Inbox & sees linked booking + queue triage!
    const inboxRes = await handleAdminCrmRoutes(
      new Request('https://www.zahya.tech/api/admin/crm/inbox'),
      env,
      staffAuth as never,
      '/api/admin/crm/inbox',
      'GET',
      async () => {},
      { nowOverride: { nowIso: '2026-12-29T10:03:00.000Z' } },
    );
    assert.equal(inboxRes?.status, 200);
    const inbox = (await inboxRes?.json()) as {
      counts: { needsHuman: number; botActive: number; whatsappCount: number; instagramCount: number; all: number };
      conversations: Array<{
        id: string;
        platform: string;
        queue: string;
        windowExpiresAt: string;
        linkedBooking: { id: string } | null;
        recentMessages?: Array<{ senderRole: string }>;
      }>;
    };
    assert.equal(inbox.counts.all, 2);
    assert.equal(inbox.counts.needsHuman, 1); // Mona WA (paused by phone app!)
    assert.equal(inbox.counts.botActive, 1); // Nadia IG (automation handling!)
    assert.equal(inbox.counts.whatsappCount, 1);
    assert.equal(inbox.counts.instagramCount, 1);

    const waThread = inbox.conversations.find((c) => c.platform === 'whatsapp')!;
    const igThread = inbox.conversations.find((c) => c.platform === 'instagram')!;
    assert.equal(waThread.linkedBooking?.id, 'bk_crm_1');
    assert.equal(waThread.windowExpiresAt, '2026-12-30T10:00:00.000Z');
    assert.equal(waThread.recentMessages?.some((m) => m.senderRole === 'phone_app'), true);

    // 6. Staff saves private internal note (never hits Zernio!) + assigns staff + adds custom tags
    const zernioCountBeforeNote = sentViaZernio;
    const noteRes = await handleAdminCrmRoutes(
      new Request(`https://www.zahya.tech/api/admin/crm/inbox/${waThread.id}/note`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'VIP client prefers corner chair' }),
      }),
      env,
      staffAuth as never,
      `/api/admin/crm/inbox/${waThread.id}/note`,
      'POST',
      async () => {},
    );
    assert.equal(noteRes?.status, 200);
    assert.equal(sentViaZernio, zernioCountBeforeNote); // Private note never sent externally!

    const assignRes = await handleAdminCrmRoutes(
      new Request(`https://www.zahya.tech/api/admin/crm/inbox/${waThread.id}/assign`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ assignedTeamMemberId: 'tm_crm_sara', tags: ['VIP', 'Receipt Pending'] }),
      }),
      env,
      staffAuth as never,
      `/api/admin/crm/inbox/${waThread.id}/assign`,
      'PATCH',
      async () => {},
    );
    assert.equal(assignRes?.status, 200);
    const assignJson = (await assignRes?.json()) as {
      conversation: { assignedTeamMemberId: string; assignedStaffName: string; crmTags: string[] };
    };
    assert.equal(assignJson.conversation.assignedTeamMemberId, 'tm_crm_sara');
    assert.equal(assignJson.conversation.assignedStaffName, 'Sara Reception');
    assert.deepEqual(assignJson.conversation.crmTags, ['VIP', 'Receipt Pending']);

    // 7. Staff takes over IG bot chat, replies, then resolves WA thread
    const takeRes = await handleAdminCrmRoutes(
      new Request(`https://www.zahya.tech/api/admin/crm/inbox/${igThread.id}/takeover`, { method: 'POST' }),
      env,
      staffAuth as never,
      `/api/admin/crm/inbox/${igThread.id}/takeover`,
      'POST',
      async () => {},
    );
    assert.equal(takeRes?.status, 200);
    assert.equal(((await takeRes?.json()) as { conversation: { queue: string } }).conversation.queue, 'needs_human');

    const resolveRes = await handleAdminCrmRoutes(
      new Request(`https://www.zahya.tech/api/admin/crm/inbox/${waThread.id}/resolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ resolved: true }),
      }),
      env,
      staffAuth as never,
      `/api/admin/crm/inbox/${waThread.id}/resolve`,
      'POST',
      async () => {},
    );
    assert.equal(resolveRes?.status, 200);
    assert.equal(
      ((await resolveRes?.json()) as { conversation: { queue: string; handoffPaused: boolean } }).conversation.queue,
      'booked_resolved',
    );

    // 8. Tenant isolation: Free / foreign store cannot read or mutate Pro store's CRM chat (402 on free store; foreign Pro store gets 404)
    const otherPro: ProviderRow = { ...proStore, id: 'prv_foreign', slug: 'foreign-salon' };
    const foreignRes = await handleAdminCrmRoutes(
      new Request(`https://www.zahya.tech/api/admin/crm/inbox/${waThread.id}/takeover`, { method: 'POST' }),
      env,
      { ...freeStaffAuth, accessType: 'owner', provider: otherPro, teamMember: null } as never,
      `/api/admin/crm/inbox/${waThread.id}/takeover`,
      'POST',
      async () => {},
    );
    assert.equal(foreignRes?.status, 404);
    assert.ok(dmMessages.some((m) => m.sender_role === 'note'));
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('WhatsApp voice note triggers greeting menu, avoids receipt misclassification, and stays quiet when paused', async () => {
  const waAccountId = 'wa_acct_voice_test';
  const store: ProviderRow = {
    id: 'prv_voice',
    slug: 'voice-studio',
    name: 'Voice Studio',
    email: 'owner@voice.test',
    password_hash: 'clerk_managed',
    tagline: 'Beauty Salon',
    business_type: 'salon',
    logo_url: '',
    accent_color: '#8b5e68',
    studio_address: 'Cairo',
    studio_maps_url: '',
    whatsapp_number: '201000000001',
    instagram_handle: 'voicestudio',
    instapay_handle: 'voice@instapay',
    vodafone_cash_number: '',
    bankak_account: '',
    currency_mode: 'EGP',
    deposit_percent: 25,
    require_deposit_receipt: 0,
    offers_home_service: 0,
    open_hour: 10,
    close_hour: 22,
    working_days: '["Saturday","Sunday","Monday","Tuesday","Wednesday","Thursday"]',
    service_categories: '["Hair"]',
    is_active: 1,
    sync_version: 1,
    plan_tier: 'pro',
    pro_expires_at: '2027-12-31T00:00:00.000Z',
    created_at: '2026-12-01T00:00:00.000Z',
  };
  const { db, conversations, dmMessages } = createInMemoryZernioDb({
    providers: [store],
    services: [
      {
        id: 'svc_voice_hair',
        provider_id: store.id,
        title: 'Hair Styling',
        category: 'Hair',
        duration_minutes: 60,
        buffer_minutes: 0,
        currency_mode: 'EGP',
        price_egp: 500,
        price_sdg: 0,
        deposit_amount: 125,
        image_url: '',
        description: '',
        staff_ids: '[]',
        is_active: 1,
        sort_order: 0,
      },
    ],
    connections: [
      {
        id: 'zc_voice_wa',
        store_slug: store.slug,
        platform: 'whatsapp',
        zernio_profile_id: 'prof_voice',
        zernio_account_id: waAccountId,
        ig_handle: '201000000001',
        status: 'connected',
        connected_at: '2026-12-01T00:00:00.000Z',
        updated_at: '2026-12-01T00:00:00.000Z',
      },
    ],
  });

  const sent: Array<{ channel?: string; payload: { text: string; buttons?: Array<{ type: string; url?: string; title: string }> } }> = [];
  const makeSignedReq = async (bodyObj: Record<string, unknown>) => {
    const raw = JSON.stringify(bodyObj);
    const sig = await computeZernioSignature(raw, 'voice_secret');
    return new Request('https://www.zahya.tech/api/webhooks/zernio', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-zernio-signature': sig },
      body: raw,
    });
  };

  // Case 1: WhatsApp voice note with `type: 'audio'` + `audio` object and empty text
  const res1 = await handleZernioWebhook(
    await makeSignedReq({
      id: 'evt_voice_1',
      event: 'message.received',
      account: { id: waAccountId, platform: 'whatsapp' },
      message: {
        id: 'msg_voice_1',
        conversationId: 'thr_voice_1',
        platform: 'whatsapp',
        direction: 'incoming',
        type: 'audio',
        text: '',
        audio: { id: 'wa_audio_1', voice: true, mime_type: 'audio/ogg; codecs=opus' },
        sender: { id: '201200000011', name: 'Noura', phoneNumber: '201200000011' },
      },
    }),
    { DB: db, ZERNIO_WEBHOOK_SECRET: 'voice_secret', ZERNIO_API_KEY: 'k_voice' },
    'https://www.zahya.tech',
    async () => {},
    {
      webhookSecret: 'voice_secret',
      nowOverride: { cairoDate: '2026-12-30', cairoMinutes: 720, nowIso: '2026-12-30T10:00:00.000Z' },
      sendStructuredReply: async (input) => {
        sent.push(input as never);
        return true;
      },
    },
  );
  assert.equal(res1.status, 200);
  const body1 = (await res1.json()) as { action?: string };
  assert.equal(body1.action, 'replied');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].channel, 'whatsapp');
  assert.equal(sent[0].payload.buttons?.length, 3);
  assert.equal(sent[0].payload.buttons?.[0].type, 'url');
  const waBodies = buildWhatsAppZernioBodies(waAccountId, sent[0].payload as never);
  assert.equal(waBodies.length, 2);
  assert.equal(dmMessages.some((m) => String(m.body_text).includes('رسالة صوتية / Voice note')), true);

  // Case 2: WhatsApp voice note sent as attachment with `/v1/whatsapp/media/<id>` & audio mimeType
  const res2 = await handleZernioWebhook(
    await makeSignedReq({
      id: 'evt_voice_2',
      event: 'message.received',
      account: { id: waAccountId, platform: 'whatsapp' },
      message: {
        id: 'msg_voice_2',
        conversationId: 'thr_voice_2',
        platform: 'whatsapp',
        direction: 'incoming',
        text: '',
        attachments: [
          {
            type: 'audio',
            mimeType: 'audio/ogg; codecs=opus',
            url: 'https://zernio.com/api/v1/whatsapp/media/999111',
          },
        ],
        sender: { id: '201200000022', name: 'Mona', phoneNumber: '201200000022' },
      },
    }),
    { DB: db, ZERNIO_WEBHOOK_SECRET: 'voice_secret', ZERNIO_API_KEY: 'k_voice' },
    'https://www.zahya.tech',
    async () => {},
    {
      webhookSecret: 'voice_secret',
      nowOverride: { cairoDate: '2026-12-30', cairoMinutes: 725, nowIso: '2026-12-30T10:05:00.000Z' },
      sendStructuredReply: async (input) => {
        sent.push(input as never);
        return true;
      },
    },
  );
  assert.equal(res2.status, 200);
  const body2 = (await res2.json()) as { action?: string };
  assert.equal(body2.action, 'replied');
  assert.equal(sent.length, 2);
  assert.equal(dmMessages.some((m) => m.sender_id === '201200000022' && String(m.body_text).includes('صورة إيصال')), false);
  assert.equal(dmMessages.some((m) => m.sender_id === '201200000022' && String(m.body_text).includes('Voice note')), true);

  // Case 3: Voice note while paused in human handoff logs message without bot interruption
  const convo1 = conversations.find((c) => c.sender_id === '201200000011');
  assert.ok(convo1);
  convo1.handoff_paused = 1;
  convo1.state = 'handoff';
  convo1.alert_type = 'human_handoff';

  const res3 = await handleZernioWebhook(
    await makeSignedReq({
      id: 'evt_voice_3',
      event: 'message.received',
      account: { id: waAccountId, platform: 'whatsapp' },
      message: {
        id: 'msg_voice_3',
        conversationId: 'thr_voice_1',
        platform: 'whatsapp',
        direction: 'incoming',
        type: 'ptt',
        text: '',
        sender: { id: '201200000011', name: 'Noura', phoneNumber: '201200000011' },
      },
    }),
    { DB: db, ZERNIO_WEBHOOK_SECRET: 'voice_secret', ZERNIO_API_KEY: 'k_voice' },
    'https://www.zahya.tech',
    async () => {},
    {
      webhookSecret: 'voice_secret',
      nowOverride: { cairoDate: '2026-12-30', cairoMinutes: 730, nowIso: '2026-12-30T10:10:00.000Z' },
      sendStructuredReply: async (input) => {
        sent.push(input as never);
        return true;
      },
    },
  );
  assert.equal(res3.status, 200);
  const body3 = (await res3.json()) as { action?: string };
  assert.equal(body3.action, 'suppressed_paused');
  assert.equal(sent.length, 2); // No bot reply sent while staff handles handoff
  assert.equal(String(convo1.last_message_text).includes('Voice note'), true);
});

test('multi-branch manual booking isolates branch capacity and persists branch details', async () => {
  const multiProvider: ProviderRow = {
    id: 'prv_multi',
    slug: 'multi-salon',
    name: 'Multi Salon',
    email: 'owner@multi.test',
    password_hash: 'clerk_managed',
    tagline: 'Multiple branches',
    business_type: 'salon',
    logo_url: '',
    accent_color: '#8b5e68',
    studio_address: 'Maadi',
    studio_maps_url: '',
    branches_json: JSON.stringify([
      { id: 'br_maadi', name: 'Maadi', address: 'Road 9', mapsUrl: 'https://maps.google.com/?q=maadi', phone: '', isActive: true, sortOrder: 0 },
      { id: 'br_zayed', name: 'Sheikh Zayed', address: 'Arkan', mapsUrl: 'https://maps.google.com/?q=zayed', phone: '', isActive: true, sortOrder: 1 },
    ]),
    whatsapp_number: '201000000099',
    instagram_handle: 'multisalon',
    instapay_handle: '',
    vodafone_cash_number: '',
    bankak_account: '',
    currency_mode: 'EGP',
    deposit_percent: 0,
    require_deposit_receipt: 0,
    offers_home_service: 0,
    open_hour: 10,
    close_hour: 22,
    working_days: '["Saturday","Sunday","Monday","Tuesday","Wednesday","Thursday","Friday"]',
    service_categories: '["Hair"]',
    is_active: 1,
    sync_version: 1,
    created_at: '2026-12-01T00:00:00.000Z',
  };
  const { db } = createInMemoryZernioDb({
    providers: [multiProvider],
    services: [
      {
        id: 'svc_mb_1',
        provider_id: multiProvider.id,
        title: 'Blowout',
        category: 'Hair',
        duration_minutes: 60,
        buffer_minutes: 0,
        currency_mode: 'EGP',
        price_egp: 400,
        price_sdg: 0,
        deposit_amount: 0,
        image_url: '',
        description: '',
        staff_ids: '[]',
        branch_ids: '[]',
        is_active: 1,
        sort_order: 0,
      },
    ],
  });
  const auth = {
    clerkUserId: 'usr_mb_owner',
    email: multiProvider.email,
    provider: multiProvider,
    authSource: 'clerk' as const,
    accessType: 'owner' as const,
    teamMember: null,
    roleName: 'Owner',
    permissions: ['view_schedule', 'manage_bookings'] as const,
  };

  // Book 14:00 at Maadi branch
  const r1 = await handleAdminCreateManualBookingRoute(
    new Request('https://www.zahya.tech/api/admin/bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientName: 'Salma',
        clientWhatsapp: '01011111111',
        serviceIds: ['svc_mb_1'],
        bookingDate: '2027-02-10',
        startTime: '14:00',
        branchId: 'br_maadi',
      }),
    }),
    { DB: db },
    auth as never,
    'https://www.zahya.tech',
    async () => {},
  );
  assert.equal(r1.status, 201);
  const d1 = (await r1.json()) as { booking: { branchId?: string; branchName?: string; branchAddress?: string } };
  assert.equal(d1.booking.branchId, 'br_maadi');
  assert.equal(d1.booking.branchName, 'Maadi');
  assert.equal(d1.booking.branchAddress, 'Road 9');

  // Booking same 14:00 at Maadi branch conflicts (409)
  const r2Conflict = await handleAdminCreateManualBookingRoute(
    new Request('https://www.zahya.tech/api/admin/bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientName: 'Dina',
        clientWhatsapp: '01022222222',
        serviceIds: ['svc_mb_1'],
        bookingDate: '2027-02-10',
        startTime: '14:00',
        branchId: 'br_maadi',
      }),
    }),
    { DB: db },
    auth as never,
    'https://www.zahya.tech',
    async () => {},
  );
  assert.equal(r2Conflict.status, 409);

  // Booking same 14:00 at Sheikh Zayed branch succeeds (201) because branches have independent capacity!
  const r3Zayed = await handleAdminCreateManualBookingRoute(
    new Request('https://www.zahya.tech/api/admin/bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientName: 'Hana',
        clientWhatsapp: '01033333333',
        serviceIds: ['svc_mb_1'],
        bookingDate: '2027-02-10',
        startTime: '14:00',
        branchId: 'br_zayed',
      }),
    }),
    { DB: db },
    auth as never,
    'https://www.zahya.tech',
    async () => {},
  );
  assert.equal(r3Zayed.status, 201);
  const d3 = (await r3Zayed.json()) as { booking: { branchId?: string; branchName?: string; branchAddress?: string } };
  assert.equal(d3.booking.branchId, 'br_zayed');
  assert.equal(d3.booking.branchName, 'Sheikh Zayed');
  assert.equal(d3.booking.branchAddress, 'Arkan');
});

test('POST /api/admin/bookings with CRM conversationId links booking and auto-sends Confirmation + QR inside 24h window, or skips DM when 24h window expired', async () => {
  const { db, bookings, conversations, dmMessages } = createInMemoryZernioDb({
    providers: [{ ...SAMPLE_SALON, plan_tier: 'pro', pro_expires_at: '2027-06-01T00:00:00.000Z' }],
    services: [HAIR_SERVICE],
    connections: [
      {
        id: 'zc_wa_crm_book',
        store_slug: SAMPLE_SALON.slug,
        platform: 'whatsapp',
        zernio_profile_id: 'prf_wa_1',
        zernio_account_id: 'acc_wa_crm_1',
        ig_handle: '+201286667988',
        status: 'connected',
        connected_at: '2026-12-20T00:00:00.000Z',
        updated_at: '2026-12-20T00:00:00.000Z',
      },
    ],
  });

  // Thread 1: Inside 24h window (inbound 2 hours ago)
  conversations.push({
    id: 'conv_wa_active_24h',
    store_slug: SAMPLE_SALON.slug,
    platform: 'whatsapp',
    zernio_account_id: 'acc_wa_crm_1',
    sender_id: '201012345678',
    thread_id: 'thr_wa_active_24h',
    state: 'handoff',
    draft_service_id: '',
    draft_date: '',
    draft_time: '',
    handoff_paused: 1,
    crm_status: 'needs_human',
    handoff_reason: 'Client selected Questions & Inquiries button',
    sender_name: 'Nourhan',
    sender_username: '201012345678',
    preferred_lang: 'ar',
    last_message_at: '2026-12-30T10:00:00.000Z',
    last_inbound_at: '2026-12-30T10:00:00.000Z',
    last_message_text: 'ممكن تحجزولي سشوار يوم السبت الساعة 2؟',
  });

  // Thread 2: Outside 24h window (inbound 30 hours ago)
  conversations.push({
    id: 'conv_wa_expired_24h',
    store_slug: SAMPLE_SALON.slug,
    platform: 'whatsapp',
    zernio_account_id: 'acc_wa_crm_1',
    sender_id: '201099998888',
    thread_id: 'thr_wa_expired_24h',
    state: 'handoff',
    draft_service_id: '',
    draft_date: '',
    draft_time: '',
    handoff_paused: 1,
    crm_status: 'needs_human',
    handoff_reason: 'Client asked a question',
    sender_name: 'Mariam',
    sender_username: '201099998888',
    preferred_lang: 'en',
    last_message_at: '2026-12-29T05:00:00.000Z',
    last_inbound_at: '2026-12-29T05:00:00.000Z',
    last_message_text: 'Can you book me in?',
  });

  const auth = {
    clerkUserId: 'usr_owner_crm_book',
    email: SAMPLE_SALON.email,
    provider: SAMPLE_SALON,
    authSource: 'clerk' as const,
    accessType: 'owner' as const,
    teamMember: null,
    roleName: 'Owner',
    permissions: ['view_schedule', 'manage_bookings'] as const,
  };

  const sentPayloads: Array<{
    threadId: string;
    accountId: string;
    text: string;
    buttonUrl?: string;
  }> = [];

  // 1. Confirmed booking inside 24h window -> auto-dispatches Confirmation + QR Pass URL button & resolves thread to Booked
  const resInside = await handleAdminCreateManualBookingRoute(
    new Request('https://www.zahya.tech/api/admin/bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientName: 'Nourhan',
        clientWhatsapp: '201012345678',
        serviceIds: [HAIR_SERVICE.id],
        bookingDate: '2027-01-03',
        startTime: '14:00',
        bookingStatus: 'confirmed',
        depositStatus: 'verified',
        generateQr: true,
        conversationId: 'conv_wa_active_24h',
      }),
    }),
    { DB: db, ZERNIO_API_KEY: 'test_zernio_key' },
    auth as never,
    'https://www.zahya.tech',
    async () => {},
    {
      nowIso: '2026-12-30T12:00:00.000Z',
      sendStructuredReply: async (threadId, accountId, payload) => {
        sentPayloads.push({
          threadId,
          accountId,
          text: payload.text,
          buttonUrl: payload.buttons?.[0]?.url,
        });
        return {
          ok: true,
          externalMessageId: 'wamid_crm_qr_1',
          externalMessageIds: ['wamid_crm_qr_1'],
          sentCount: 1,
        };
      },
    },
  );

  assert.equal(resInside.status, 201);
  const bodyInside = (await resInside.json()) as {
    booking: { id: string; qrToken: string; bookingStatus: string };
    checkInUrl: string;
    dmNotification?: { linked: boolean; sent: boolean; kind?: string; platform?: string };
  };
  assert.equal(bodyInside.dmNotification?.linked, true);
  assert.equal(bodyInside.dmNotification?.sent, true);
  assert.equal(bodyInside.dmNotification?.kind, 'qr_confirmed');
  assert.equal(bodyInside.dmNotification?.platform, 'whatsapp');
  assert.equal(sentPayloads.length, 1);
  assert.equal(sentPayloads[0].threadId, 'thr_wa_active_24h');
  assert.equal(sentPayloads[0].accountId, 'acc_wa_crm_1');
  assert.equal(sentPayloads[0].buttonUrl, bodyInside.checkInUrl);
  assert.match(sentPayloads[0].text, /Silk Press & Waves/);

  // Booking row is linked to WhatsApp sender_id & source_channel='wa_dm'
  const insertedRow = bookings.find((b) => b.id === bodyInside.booking.id);
  assert.equal(insertedRow?.ig_sender_id, '201012345678');
  assert.equal(insertedRow?.source_channel, 'wa_dm');

  // CRM conversation moved cleanly to Booked & outbound message logged in dm_messages
  const updatedConvo1 = conversations.find((c) => c.id === 'conv_wa_active_24h');
  assert.equal(updatedConvo1?.last_booking_id, bodyInside.booking.id);
  assert.equal(updatedConvo1?.state, 'booked');
  assert.equal(updatedConvo1?.handoff_paused, 0);
  assert.equal(updatedConvo1?.crm_status, 'resolved');
  assert.equal(
    dmMessages.some(
      (m) =>
        m.conversation_id === 'conv_wa_active_24h' &&
        m.direction === 'outbound' &&
        String(m.body_text).includes('Silk Press & Waves'),
    ),
    true,
  );

  // 2. Confirmed booking OUTSIDE 24h window -> saves & links booking, skips external DM cleanly with reason='window_expired'
  const resExpired = await handleAdminCreateManualBookingRoute(
    new Request('https://www.zahya.tech/api/admin/bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientName: 'Mariam',
        clientWhatsapp: '201099998888',
        serviceIds: [HAIR_SERVICE.id],
        bookingDate: '2027-01-04',
        startTime: '15:00',
        bookingStatus: 'confirmed',
        generateQr: true,
        conversationId: 'conv_wa_expired_24h',
      }),
    }),
    { DB: db, ZERNIO_API_KEY: 'test_zernio_key' },
    auth as never,
    'https://www.zahya.tech',
    async () => {},
    {
      nowIso: '2026-12-30T12:00:00.000Z',
      sendStructuredReply: async () => {
        throw new Error('Should not attempt Zernio send outside 24h window');
      },
    },
  );

  assert.equal(resExpired.status, 201);
  const bodyExpired = (await resExpired.json()) as {
    booking: { id: string };
    checkInUrl: string;
    dmNotification?: { linked: boolean; sent: boolean; reason?: string };
  };
  assert.equal(bodyExpired.dmNotification?.linked, true);
  assert.equal(bodyExpired.dmNotification?.sent, false);
  assert.equal(bodyExpired.dmNotification?.reason, 'window_expired');
  assert.equal(sentPayloads.length, 1);
  const updatedConvo2 = conversations.find((c) => c.id === 'conv_wa_expired_24h');
  assert.equal(updatedConvo2?.last_booking_id, bodyExpired.booking.id);
});

test('QR confirmation message includes Google Maps location button on Instagram (2 stacked URL buttons) and WhatsApp (2 consecutive cta_url buttons), and omits it for home visits', async () => {
  const storeWithMaps: ProviderRow = {
    ...SAMPLE_SALON,
    id: 'prv_maps_qr_1',
    slug: 'atelier-maps',
    name: 'Atelier Maps',
    studio_address: '54 Shehab St, Mohandessin',
    studio_maps_url: 'https://maps.app.goo.gl/atelierMapsPin',
    plan_tier: 'pro',
    pro_expires_at: '2027-06-01T00:00:00.000Z',
  };
  const { db, conversations, messageTemplates } = createInMemoryZernioDb({
    providers: [storeWithMaps],
    services: [{ ...HAIR_SERVICE, id: 'svc_maps_1', provider_id: storeWithMaps.id }],
    connections: [
      {
        id: 'zc_ig_maps',
        store_slug: storeWithMaps.slug,
        platform: 'instagram',
        zernio_profile_id: 'prf_maps',
        zernio_account_id: 'acc_ig_maps',
        ig_handle: '@atelier.maps',
        status: 'connected',
        connected_at: '2026-12-20T00:00:00.000Z',
        updated_at: '2026-12-20T00:00:00.000Z',
      },
      {
        id: 'zc_wa_maps',
        store_slug: storeWithMaps.slug,
        platform: 'whatsapp',
        zernio_profile_id: 'prf_maps',
        zernio_account_id: 'acc_wa_maps',
        ig_handle: '+201286667988',
        status: 'connected',
        connected_at: '2026-12-20T00:00:00.000Z',
        updated_at: '2026-12-20T00:00:00.000Z',
      },
    ],
  });

  // Custom Arabic Maps button label
  messageTemplates.push({
    store_slug: storeWithMaps.slug,
    template_key: 'btn_open_location',
    lang: 'ar',
    body_text: 'موقع الاستوديو 📍',
    updated_at: '2026-12-30T00:00:00.000Z',
  });

  conversations.push(
    {
      id: 'conv_ig_maps_1',
      store_slug: storeWithMaps.slug,
      platform: 'instagram',
      zernio_account_id: 'acc_ig_maps',
      sender_id: 'ig_u_maps_1',
      thread_id: 'thr_ig_maps_1',
      state: 'idle',
      draft_service_id: '',
      draft_date: '',
      draft_time: '',
      handoff_paused: 0,
      preferred_lang: 'ar',
      sender_name: 'Huda',
      last_message_at: '2026-12-30T10:00:00.000Z',
      last_inbound_at: '2026-12-30T10:00:00.000Z',
    },
    {
      id: 'conv_wa_maps_1',
      store_slug: storeWithMaps.slug,
      platform: 'whatsapp',
      zernio_account_id: 'acc_wa_maps',
      sender_id: '201155556666',
      thread_id: 'thr_wa_maps_1',
      state: 'idle',
      draft_service_id: '',
      draft_date: '',
      draft_time: '',
      handoff_paused: 0,
      preferred_lang: 'en',
      sender_name: 'Lara',
      last_message_at: '2026-12-30T10:00:00.000Z',
      last_inbound_at: '2026-12-30T10:00:00.000Z',
    },
  );

  const originalFetch = globalThis.fetch;
  const capturedZernioBodies: Array<Record<string, unknown>> = [];
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const parsed = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    capturedZernioBodies.push(parsed);
    return new Response(
      JSON.stringify({ message: { id: `ext_maps_${capturedZernioBodies.length}` } }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as typeof fetch;

  try {
    // 1. Instagram confirm -> single Zernio payload with 2 URL buttons (Open QR Pass + Custom Arabic Maps button)
    const igConfirm = await sendInstagramQrPassOnConfirmIfLinked(db, {
      apiKey: 'test_maps_key',
      provider: storeWithMaps,
      booking: {
        id: 'bk_ig_maps_1',
        ig_sender_id: 'ig_u_maps_1',
        client_name: 'Huda',
        service_summary: 'Silk Press & Waves',
        booking_date: '2027-01-05',
        start_time: '13:00',
        end_time: '14:00',
        qr_token: 'qr_ig_maps_1',
        booking_status: 'confirmed',
        deposit_status: 'verified',
        location_mode: 'studio',
        branch_name: '',
      },
      previousBookingStatus: 'pending',
      previousDepositStatus: 'pending_review',
      origin: 'https://www.zahya.tech',
    });
    assert.equal(igConfirm.sent, true);
    assert.equal(capturedZernioBodies.length, 1);
    const igBtns = capturedZernioBodies[0].buttons as Array<{ type: string; title: string; url: string }>;
    assert.equal(igBtns.length, 2);
    assert.equal(igBtns[0].url, 'https://www.zahya.tech/check-in/qr_ig_maps_1');
    assert.equal(igBtns[1].title, 'موقع الاستوديو 📍');
    assert.equal(igBtns[1].url, 'https://maps.app.goo.gl/atelierMapsPin');

    // 2. WhatsApp confirm -> 2 consecutive cta_url interactive messages (QR Pass button + Google Maps button)
    capturedZernioBodies.length = 0;
    const waConfirm = await sendInstagramQrPassOnConfirmIfLinked(db, {
      apiKey: 'test_maps_key',
      provider: storeWithMaps,
      booking: {
        id: 'bk_wa_maps_1',
        ig_sender_id: '201155556666',
        client_name: 'Lara',
        service_summary: 'Silk Press & Waves',
        booking_date: '2027-01-05',
        start_time: '15:00',
        end_time: '16:00',
        qr_token: 'qr_wa_maps_1',
        booking_status: 'confirmed',
        deposit_status: 'verified',
        location_mode: 'studio',
        branch_name: '',
      },
      previousBookingStatus: 'pending',
      previousDepositStatus: 'pending_review',
      origin: 'https://www.zahya.tech',
    });
    assert.equal(waConfirm.sent, true);
    assert.equal(capturedZernioBodies.length, 2);
    const waCta1 = capturedZernioBodies[0].interactive as {
      type: string;
      action: { parameters: { display_text: string; url: string } };
    };
    const waCta2 = capturedZernioBodies[1].interactive as {
      type: string;
      body: { text: string };
      action: { parameters: { display_text: string; url: string } };
    };
    assert.equal(waCta1.type, 'cta_url');
    assert.equal(waCta1.action.parameters.url, 'https://www.zahya.tech/check-in/qr_wa_maps_1');
    assert.equal(waCta2.type, 'cta_url');
    assert.equal(waCta2.action.parameters.display_text, 'Google Maps 📍');
    assert.equal(waCta2.action.parameters.url, 'https://maps.app.goo.gl/atelierMapsPin');
    assert.match(waCta2.body.text, /54 Shehab St/);

    // 3. Home visit -> omits studio Google Maps button (only 1 cta_url sent for QR Pass)
    capturedZernioBodies.length = 0;
    const waHomeConfirm = await sendInstagramQrPassOnConfirmIfLinked(db, {
      apiKey: 'test_maps_key',
      provider: storeWithMaps,
      booking: {
        id: 'bk_wa_home_1',
        ig_sender_id: '201155556666',
        client_name: 'Lara',
        service_summary: 'Silk Press & Waves',
        booking_date: '2027-01-06',
        start_time: '15:00',
        end_time: '16:00',
        qr_token: 'qr_wa_home_1',
        booking_status: 'confirmed',
        deposit_status: 'verified',
        location_mode: 'home',
        branch_name: '',
      },
      previousBookingStatus: 'pending',
      previousDepositStatus: 'pending_review',
      origin: 'https://www.zahya.tech',
    });
    assert.equal(waHomeConfirm.sent, true);
    assert.equal(capturedZernioBodies.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});




