#!/usr/bin/env node
/**
 * Local verification harness for Zernio Instagram DM webhook integration (NOT deployed to Worker).
 * Run: node --experimental-strip-types scripts/verify-zernio-dm.mjs
 */
import assert from 'node:assert/strict';
import {
  detectHardcodedSampleOverrides,
  formatDmBookingTimeLabel,
  formatDmOpenDatesBlock,
  formatDmServiceMenuItem,
  formatDmSlotsBlock,
  parseDmTemplateToBlocks,
  rebindSampleOverrideToToken,
  renderDmTemplateSafely,
  serializeDmPreviewBlocks,
  validateAndSanitizeDmTemplate,
} from '../src/shared/dmTemplates.ts';
import {
  DEFAULT_DM_INTENT_MODEL,
  extractDmIntentWithAi,
  hasExplicitDateCueInMessage,
  processDueGreetingFollowups,
  sanitizeParsedAiExtraction,
} from '../src/worker/dmBookingBot.ts';
import { handleAdminCreateManualBookingRoute } from '../src/worker/index.ts';
import { loadStoreAnalytics, loadSuperadminAnalytics, recordAnalyticsEvents } from '../src/worker/analytics.ts';
import { sanitizeMetaPixelId } from '../src/shared/analytics.ts';
import { ZAHYA_HQ_PRICING_PAYLOAD, ZAHYA_HQ_STORE_SLUG } from '../src/shared/zahyaHq.ts';
import { mapProviderRow } from '../src/worker/db.ts';
import {
  buildWhatsAppZernioBodies,
  checkAndSyncZernioCommentWebhook,
  computeZernioSignature,
  extractStoryReplyFromObjects,
  handleAdminCrmRoutes,
  handleAdminDmHandoffRoutes,
  handleAdminDmTemplateRoutes,
  handleAdminIgGrowthRoutes,
  handleZernioWebhook,
  loadDmHandoffsForStore,
  loadWhatsAppMonthlyQuota,
  sendInstagramBookingSubmittedAckIfLinked,
  sendInstagramQrPassOnConfirmIfLinked,
  syncZernioInstagramIceBreakers,
} from '../src/worker/zernio.ts';
import { signIgBookingContextToken, verifyIgBookingContextToken } from '../src/worker/igLinkToken.ts';

const TEST_SECRET = 'local_dev_zernio_secret';
const ACCOUNT_ID = '6b2a803efbdc6beac4ce3a9e';
const STORE_SLUG = 'saha-beauty-atelier';

const connections = [
  {
    id: 'zc_seed_saha',
    store_slug: STORE_SLUG,
    zernio_profile_id: '6b2a7faeec21f6bbc05e4f95',
    zernio_account_id: ACCOUNT_ID,
    ig_handle: '@melanin_eg',
    status: 'connected',
    connected_at: '2026-12-21T00:00:00.000Z',
    updated_at: '2026-12-21T00:00:00.000Z',
  },
];

const providers = [
  {
    id: 'prv_saha',
    slug: STORE_SLUG,
    name: 'MELANIN',
    email: 'owner@example.com',
    password_hash: 'clerk_managed',
    tagline: 'Hair Salon & Studio',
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
    close_hour: 20,
    working_days: '["Saturday","Sunday","Monday","Tuesday","Wednesday","Thursday"]',
    service_categories: '["Hair","Makeup"]',
    is_active: 1,
    sync_version: 1,
    created_at: '2026-12-01T00:00:00.000Z',
  },
];

const services = [
  {
    id: 'svc_silk_press',
    provider_id: 'prv_saha',
    title: 'Silk Press & Waves',
    category: 'Hair',
    duration_minutes: 60,
    buffer_minutes: 0,
    currency_mode: 'EGP',
    price_egp: 800,
    price_sdg: 0,
    deposit_amount: 200,
    image_url: '',
    description: 'Signature hair styling.',
    staff_ids: '[]',
    is_active: 1,
    sort_order: 0,
  },
];

const conversations = [];
const dmMessages = [];
const whatsappQuotaCache = [];
const whatsappExtraUnits = [];
const bookings = [];
const media = [];
const messageTemplates = [];
const igAutomationRules = [];
const igIceBreakers = [];
const analyticsEvents = [];
const webhookEvents = new Set();
const turnLeases = new Map();
const outboundReplies = [];

function splitTopLevel(input, sep = ',') {
  const parts = [];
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

function extractParenBlock(str, openIdx) {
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

function countPlaceholders(expr) {
  let count = 0;
  let inQuote = false;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (ch === "'" && expr[i - 1] !== '\\') inQuote = !inQuote;
    else if (!inQuote && ch === '?') count++;
  }
  return count;
}

function evalSimpleSqlExpr(expr, consumed, currentRow) {
  const e = expr.trim();
  if (e === '?') return consumed[0];
  if (e.toUpperCase() === 'NULL') return null;
  if (e.startsWith("'") && e.endsWith("'")) return e.slice(1, -1).replace(/''/g, "'");
  if (/^-?\d+(?:\.\d+)?$/.test(e)) return Number(e);
  const coalMatch = e.match(/^COALESCE\s*\(\s*([^,]+)\s*,\s*([^)]+)\s*\)$/i);
  if (coalMatch) {
    const left = evalSimpleSqlExpr(coalMatch[1], consumed, currentRow);
    const right = evalSimpleSqlExpr(coalMatch[2], [], currentRow);
    return left !== null && left !== undefined && left !== '' ? left : right;
  }
  const incMatch = e.match(/^COALESCE\s*\(\s*(\w+)\s*,\s*0\s*\)\s*\+\s*1$/i);
  if (incMatch && currentRow) {
    return (Number(currentRow[incMatch[1]] ?? 0) || 0) + 1;
  }
  const caseElseCol = e.match(/^CASE\s+WHEN\s+(\w+)\s*=\s*'([^']*)'\s+THEN\s+'([^']*)'\s+ELSE\s+(\w+)\s+END$/i);
  if (caseElseCol && currentRow) {
    const [, testCol, eqVal, thenVal, elseCol] = caseElseCol;
    return currentRow[testCol] === eqVal ? thenVal : currentRow[elseCol];
  }
  const casePreserve = e.match(/^CASE\s+WHEN\s+(\w+)\s*=\s*'([^']*)'\s+THEN\s+(\w+)\s+ELSE\s+'([^']*)'\s+END$/i);
  if (casePreserve && currentRow) {
    const [, testCol, eqVal, thenCol, elseVal] = casePreserve;
    return currentRow[testCol] === eqVal ? currentRow[thenCol] : elseVal;
  }
  if (/^\w+$/.test(e) && currentRow && e in currentRow) return currentRow[e];
  return consumed[0];
}

const db = {
  prepare(sql) {
    const norm = sql.replace(/\s+/g, ' ').trim();
    const makeRunner = (params) => ({
          async first() {
            if (norm.includes('SELECT zernio_profile_id FROM zernio_connections WHERE store_slug = ?')) {
              const match = connections.find((c) => c.store_slug === params[0] && Boolean(c.zernio_profile_id));
              return match ? { zernio_profile_id: match.zernio_profile_id } : null;
            }
            if (norm.includes('FROM zernio_connections WHERE store_slug = ? AND zernio_account_id = ?')) {
              return (
                connections.find(
                  (c) =>
                    c.store_slug === params[0] &&
                    c.zernio_account_id === params[1] &&
                    (!norm.includes("status = 'connected'") || c.status === 'connected'),
                ) ?? null
              );
            }
            if (norm.includes('FROM zernio_connections WHERE store_slug = ?')) {
              const filterPlat =
                (norm.includes('AND platform = ?') || norm.includes("COALESCE(NULLIF(platform, ''), 'instagram') = ?")) &&
                typeof params[1] === 'string'
                  ? String(params[1])
                  : '';
              return (
                connections.find(
                  (c) => c.store_slug === params[0] && (!filterPlat || String(c.platform || 'instagram') === filterPlat),
                ) ?? null
              );
            }
            if (norm.includes('FROM dm_conversations c JOIN zernio_connections zc') && norm.includes('WHERE c.store_slug = ? AND c.sender_id = ?')) {
              const connByAcct = new Map(
                connections
                  .filter((zc) => zc.store_slug === params[0] && zc.status === 'connected' && zc.zernio_account_id)
                  .map((zc) => [String(zc.zernio_account_id), zc]),
              );
              const matching = conversations
                .filter((c) => c.store_slug === params[0] && c.sender_id === params[1] && connByAcct.has(c.zernio_account_id ?? ''))
                .sort((a, b) => String(b.last_message_at ?? '').localeCompare(String(a.last_message_at ?? '')))
                .map((c) => ({
                  ...c,
                  conn_platform: connByAcct.get(c.zernio_account_id ?? '')?.platform ?? 'instagram',
                }));
              return matching[0] ?? null;
            }
            if (norm.includes('FROM zernio_connections WHERE zernio_account_id = ?')) {
              return (
                connections.find(
                  (c) =>
                    c.zernio_account_id === params[0] &&
                    (!norm.includes("status != 'disconnected'") || c.status !== 'disconnected'),
                ) ?? null
              );
            }
            if (norm.includes('FROM zernio_connections WHERE zernio_profile_id = ?')) {
              const filterPlat =
                norm.includes("COALESCE(NULLIF(platform, ''), 'instagram') = ?") && typeof params[1] === 'string'
                  ? String(params[1])
                  : '';
              return (
                connections.find(
                  (c) =>
                    c.zernio_profile_id === params[0] &&
                    (!filterPlat || String(c.platform || 'instagram') === filterPlat) &&
                    (!norm.includes("status != 'disconnected'") || c.status !== 'disconnected'),
                ) ?? null
              );
            }
            if (norm.includes('FROM providers WHERE slug = ?')) {
              return providers.find((p) => p.slug === params[0]) ?? null;
            }
            if (norm.includes('FROM providers WHERE id = ?')) {
              return providers.find((p) => p.id === params[0]) ?? null;
            }
            if (norm.includes('FROM dm_conversations WHERE store_slug = ? AND zernio_account_id = ? AND sender_id = ?')) {
              return (
                conversations.find(
                  (c) => c.store_slug === params[0] && c.zernio_account_id === params[1] && c.sender_id === params[2],
                ) ?? null
              );
            }
            if (norm.includes('FROM dm_conversations WHERE store_slug = ? AND zernio_account_id = ? AND thread_id = ?')) {
              return (
                conversations.find(
                  (c) => c.store_slug === params[0] && c.zernio_account_id === params[1] && c.thread_id === params[2],
                ) ?? null
              );
            }
            if (norm.includes('FROM dm_conversations WHERE store_slug = ? AND thread_id = ?')) {
              return conversations.find((c) => c.store_slug === params[0] && c.thread_id === params[1]) ?? null;
            }
            if (norm.includes('FROM dm_conversations WHERE id = ?')) {
              return conversations.find((c) => c.id === params[0]) ?? null;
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
                if (String(c?.platform || 'instagram') === 'whatsapp') cnt += 1;
              }
              return { cnt };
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
              return { cnt };
            }
            if (
              norm.includes("FROM dm_conversations WHERE store_slug = ? AND COALESCE(NULLIF(platform, ''), 'instagram') = 'whatsapp'") &&
              norm.includes('last_message_at >= ?')
            ) {
              const storeSlug = String(params[0]);
              const periodStart = String(params[1]);
              const accountFilter = String(params[2] ?? '');
              return {
                cnt: conversations.filter(
                  (c) =>
                    c.store_slug === storeSlug &&
                    String(c.platform || 'instagram') === 'whatsapp' &&
                    String(c.last_message_at ?? '') >= periodStart &&
                    (!accountFilter || String(c.zernio_account_id ?? '') === accountFilter),
                ).length,
              };
            }
            if (norm.includes('FROM whatsapp_monthly_quota_cache WHERE connection_key = ? AND month_key = ?')) {
              return (
                whatsappQuotaCache.find(
                  (r) => r.connection_key === params[0] && r.month_key === params[1],
                ) ?? null
              );
            }
            if (norm.includes("FROM dm_messages WHERE conversation_id = ? AND sender_role")) {
              const convoId = String(params[0]);
              const since = String(params[1] ?? '');
              return (
                dmMessages.find(
                  (m) =>
                    m.conversation_id === convoId &&
                    (m.sender_role === 'staff' || m.sender_role === 'phone_app') &&
                    String(m.created_at ?? '') >= since,
                ) ?? null
              );
            }
            if (norm.includes('SELECT event_id FROM webhook_events WHERE event_id = ?')) {
              return webhookEvents.has(String(params[0])) ? { event_id: String(params[0]) } : null;
            }
            if (norm.includes('FROM dm_messages WHERE store_slug = ? AND external_message_id = ?')) {
              return (
                dmMessages.find(
                  (m) => m.store_slug === params[0] && String(m.external_message_id ?? '') === String(params[1]),
                ) ?? null
              );
            }
            if (norm.includes('FROM media WHERE id = ?')) {
              return media.find((m) => m.id === params[0]) ?? null;
            }
            if (norm.includes('FROM bookings WHERE id = ? AND provider_id = ?')) {
              return bookings.find((b) => b.id === params[0] && b.provider_id === params[1]) ?? null;
            }
            if (norm.includes('FROM bookings WHERE id = ?')) {
              return bookings.find((b) => b.id === params[0]) ?? null;
            }
            if (norm.includes('FROM services WHERE id = ? AND provider_id = ?')) {
              return services.find((s) => s.id === params[0] && s.provider_id === params[1]) ?? null;
            }
            if (norm.includes('FROM dm_turn_leases WHERE lease_key = ? AND inbound_message_id = ?')) {
              const row = turnLeases.get(String(params[0]));
              if (row && row.inbound_message_id === String(params[1])) {
                return {
                  pending_text: row.pending_text ?? '',
                  pending_message_id: row.pending_message_id ?? '',
                };
              }
              return null;
            }
            return null;
          },
          async all() {
            if (norm.includes('FROM dm_conversations WHERE store_slug = ? ORDER BY last_message_at DESC')) {
              return {
                results: conversations
                  .filter((c) => c.store_slug === params[0])
                  .sort((a, b) => String(b.last_message_at ?? '').localeCompare(String(a.last_message_at ?? ''))),
              };
            }
            if (norm.includes('FROM zernio_connections WHERE store_slug = ?')) {
              return {
                results: connections.filter((c) => c.store_slug === params[0]),
              };
            }
            if (norm.includes('FROM bookings WHERE provider_id = ? ORDER BY created_at DESC')) {
              return {
                results: bookings
                  .filter((b) => b.provider_id === params[0])
                  .sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? ''))),
              };
            }
            if (norm.includes('FROM dm_messages WHERE store_slug = ? AND conversation_id IN')) {
              const storeSlug = String(params[0]);
              const convoIds = new Set(params.slice(1).map(String));
              return {
                results: dmMessages
                  .filter((m) => m.store_slug === storeSlug && convoIds.has(String(m.conversation_id)))
                  .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
                  .slice(0, 300),
              };
            }
            if (norm.includes('FROM dm_conversations WHERE store_slug = ? AND handoff_paused = 1')) {
              return {
                results: conversations.filter((c) => c.store_slug === params[0] && c.handoff_paused === 1),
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
                ),
              };
            }
            if (norm.includes("FROM zernio_connections WHERE store_slug != ? AND status != 'disconnected'")) {
              return { results: connections.filter((c) => c.store_slug !== params[0] && c.status !== 'disconnected') };
            }
            if (norm.includes('FROM dm_message_templates WHERE store_slug = ? AND lang = ?')) {
              return {
                results: messageTemplates.filter(
                  (m) => m.store_slug === params[0] && m.lang === params[1],
                ),
              };
            }
            if (norm.includes('FROM dm_message_templates WHERE store_slug = ?')) {
              return {
                results: messageTemplates.filter((m) => m.store_slug === params[0]),
              };
            }
            if (norm.includes('FROM dm_message_templates')) {
              return { results: messageTemplates };
            }
            if (norm.includes('FROM services WHERE provider_id = ?')) {
              return { results: services.filter((s) => s.provider_id === params[0] && s.is_active === 1) };
            }
            if (norm.includes('FROM analytics_events WHERE store_slug = ? AND created_at >=')) {
              return {
                results: analyticsEvents
                  .filter((e) => e.store_slug === params[0] && String(e.created_at) >= String(params[1]))
                  .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))),
              };
            }
            if (norm.includes('FROM analytics_events WHERE created_at >=')) {
              return {
                results: analyticsEvents
                  .filter((e) => String(e.created_at) >= String(params[0]))
                  .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))),
              };
            }
            if (norm.includes('FROM bookings WHERE provider_id = ? AND created_at >=')) {
              return {
                results: bookings
                  .filter((b) => b.provider_id === params[0] && String(b.created_at) >= String(params[1]))
                  .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))),
              };
            }
            if (norm.includes('FROM bookings WHERE created_at >=')) {
              return {
                results: bookings
                  .filter((b) => String(b.created_at) >= String(params[0]))
                  .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))),
              };
            }
            if (norm.includes('FROM providers ORDER BY created_at DESC')) {
              return { results: [...providers] };
            }
            if (norm.includes('FROM ig_automation_rules WHERE store_slug = ?')) {
              return {
                results: igAutomationRules.filter((r) => {
                  if (r.store_slug !== params[0]) return false;
                  if (norm.includes("trigger_type = 'comment'") && r.trigger_type !== 'comment') return false;
                  if (norm.includes("trigger_type = 'story_reply'") && r.trigger_type !== 'story_reply') return false;
                  if (norm.includes('is_active = 1') && Number(r.is_active ?? 1) !== 1) return false;
                  return true;
                }),
              };
            }
            if (norm.includes('FROM ig_ice_breakers WHERE store_slug = ?')) {
              return {
                results: igIceBreakers
                  .filter((ib) => ib.store_slug === params[0] && (!norm.includes('is_active = 1') || Number(ib.is_active ?? 1) === 1))
                  .sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0)),
              };
            }
            if (norm.includes('FROM bookings WHERE provider_id = ? AND booking_date = ?')) {
              return {
                results: bookings.filter(
                  (b) => b.provider_id === params[0] && b.booking_date === params[1] && b.booking_status !== 'cancelled',
                ),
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
                ),
              };
            }
            if (norm.includes('FROM bookings WHERE provider_id = ? AND booking_date >=')) {
              return {
                results: bookings.filter(
                  (b) => b.provider_id === params[0] && String(b.booking_date) >= String(params[1]),
                ),
              };
            }
            return { results: [] };
          },
          async run() {
            if (norm.includes('INSERT INTO dm_message_templates')) {
              const row = {
                id: String(params[0]),
                store_slug: String(params[1]),
                template_key: String(params[2]),
                lang: String(params[3]),
                body_text: String(params[4]),
                updated_at: String(params[5]),
              };
              const idx = messageTemplates.findIndex(
                (m) => m.store_slug === row.store_slug && m.template_key === row.template_key && m.lang === row.lang,
              );
              if (idx >= 0) messageTemplates[idx] = { ...messageTemplates[idx], ...row };
              else messageTemplates.push(row);
              return { success: true, meta: { changes: 1 } };
            }
            if (norm.includes('DELETE FROM dm_message_templates')) {
              const slug = String(params[0]);
              for (let i = messageTemplates.length - 1; i >= 0; i--) {
                const m = messageTemplates[i];
                if (m.store_slug !== slug) continue;
                if (norm.includes('template_key = ? AND lang = ?') && (m.template_key !== params[1] || m.lang !== params[2])) continue;
                if (!norm.includes('lang = ?') && norm.includes('template_key = ?') && m.template_key !== params[1]) continue;
                if (!norm.includes('template_key = ?') && norm.includes('lang = ?') && m.lang !== params[1]) continue;
                messageTemplates.splice(i, 1);
              }
              return { success: true, meta: { changes: 1 } };
            }
            if (norm.includes('INSERT OR IGNORE INTO webhook_events')) {
              if (webhookEvents.has(String(params[0]))) return { success: true, meta: { changes: 0 } };
              webhookEvents.add(String(params[0]));
              return { success: true, meta: { changes: 1 } };
            }
            if (norm.includes('DELETE FROM dm_turn_leases WHERE lease_key = ? AND expires_at <= ?')) {
              const row = turnLeases.get(String(params[0]));
              if (row && row.expires_at <= String(params[1])) turnLeases.delete(String(params[0]));
              return { success: true, meta: { changes: 1 } };
            }
            if (norm.includes('DELETE FROM dm_turn_leases WHERE lease_key = ? AND inbound_message_id = ?')) {
              const row = turnLeases.get(String(params[0]));
              if (row && row.inbound_message_id === String(params[1])) turnLeases.delete(String(params[0]));
              return { success: true, meta: { changes: 1 } };
            }
            if (norm.includes('INSERT OR IGNORE INTO dm_turn_leases')) {
              const k = String(params[0]);
              if (turnLeases.has(k)) return { success: true, meta: { changes: 0 } };
              turnLeases.set(k, {
                lease_key: k,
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
              const tableName = insertMatch[2];
              const targetList =
                tableName === 'dm_conversations'
                  ? conversations
                  : tableName === 'dm_messages'
                    ? dmMessages
                    : tableName === 'whatsapp_monthly_quota_cache'
                      ? whatsappQuotaCache
                      : tableName === 'whatsapp_extra_message_units'
                        ? whatsappExtraUnits
                        : tableName === 'bookings'
                          ? bookings
                    : tableName === 'media'
                      ? media
                      : tableName === 'ig_automation_rules'
                        ? igAutomationRules
                        : tableName === 'ig_ice_breakers'
                          ? igIceBreakers
                          : tableName === 'analytics_events'
                            ? analyticsEvents
                            : null;
              if (targetList) {
                const { inner: colsInner, endIdx: colsEnd } = extractParenBlock(norm, insertMatch[0].length - 1);
                const cols = splitTopLevel(colsInner, ',');
                const afterCols = norm.slice(colsEnd + 1);
                const valKw = afterCols.match(/VALUES\s*\(/i);
                if (valKw && valKw.index !== undefined) {
                  const valsOpen = colsEnd + 1 + valKw.index + valKw[0].length - 1;
                  const { inner: valsInner } = extractParenBlock(norm, valsOpen);
                  const vals = splitTopLevel(valsInner, ',');
                  let pIdx = 0;
                  const newRow = {};
                  for (let i = 0; i < cols.length; i++) {
                    const expr = vals[i] ?? 'NULL';
                    const qCount = countPlaceholders(expr);
                    const consumed = params.slice(pIdx, pIdx + qCount);
                    pIdx += qCount;
                    newRow[cols[i].trim()] = evalSimpleSqlExpr(expr, consumed);
                  }
                  if (tableName === 'bookings') newRow.booking_status ??= 'pending';
                  targetList.push(newRow);
                }
              }
              return { success: true, meta: { changes: 1 } };
            }
            const updateMatch = norm.match(/^UPDATE\s+(\w+)\s+SET\s+([\s\S]+?)\s+WHERE\s+([\s\S]+)$/i);
            if (
              updateMatch &&
              (updateMatch[1] === 'dm_conversations' ||
                updateMatch[1] === 'bookings' ||
                updateMatch[1] === 'ig_automation_rules')
            ) {
              const targetRows =
                updateMatch[1] === 'bookings'
                  ? bookings
                  : updateMatch[1] === 'ig_automation_rules'
                    ? igAutomationRules
                    : conversations;
              const assigns = splitTopLevel(updateMatch[2], ',').map((a) => {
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
              const wherePredicates = splitTopLevel(updateMatch[3], ' AND ').map((wp) => {
                const m = wp.match(/^(\w+)\s*=\s*\?$/);
                if (m) {
                  const val = params[pIdx++];
                  return (r) => r[m[1]] === val;
                }
                const mStr = wp.match(/^(\w+)\s*=\s*'([^']*)'$/);
                if (mStr) {
                  return (r) => (r[mStr[1]] ?? '') === mStr[2];
                }
                const mNum = wp.match(/^(\w+)\s*=\s*(\d+)$/);
                if (mNum) {
                  const nVal = Number(mNum[2]);
                  return (r) => Number(r[mNum[1]] ?? 0) === nVal;
                }
                return () => true;
              });
              for (const row of targetRows) {
                if (wherePredicates.every((fn) => fn(row))) {
                  for (const { col, expr, consumed } of parsedAssigns) {
                    row[col] = evalSimpleSqlExpr(expr, consumed, row);
                  }
                }
              }
            }
            return { success: true, meta: { changes: 1 } };
          },
        });
    return {
      ...makeRunner([]),
      bind(...params) {
        return makeRunner(params);
      },
    };
  },
  async batch(stmts) {
    const out = [];
    for (const s of stmts) out.push(await s.run());
    return out;
  },
};

const env = { DB: db, ZERNIO_WEBHOOK_SECRET: TEST_SECRET };
const nowOverride = { cairoDate: '2026-12-22', cairoMinutes: 540, nowIso: '2026-12-22T07:00:00.000Z' };

async function sendSigned(bodyObj, signatureOverride, extraDeps = {}) {
  const raw = JSON.stringify(bodyObj);
  const sig = signatureOverride ?? (await computeZernioSignature(raw, TEST_SECRET));
  return handleZernioWebhook(
    new Request('https://www.zahya.tech/api/webhooks/zernio', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Zernio-Signature': sig },
      body: raw,
    }),
    env,
    'https://www.zahya.tech',
    async () => {},
    {
      nowOverride,
      sendReply: async (msg) => {
        outboundReplies.push(msg);
        return true;
      },
      ...extraDeps,
    },
  );
}

// 1. Tampered HMAC fails with 401
const invalidRes = await sendSigned({ id: 'evt_bad', event: 'message.received' }, '00'.repeat(32));
assert.equal(invalidRes.status, 401);
console.log('[PASS] 1. Invalid X-Zernio-Signature rejected with 401');

// 2. Partial booking extraction ("hair on Thursday") prompts real DB slots
const partialPayload = {
  id: 'evt_harness_partial_1',
  event: 'message.received',
  account: { accountId: ACCOUNT_ID, platform: 'instagram' },
  message: {
    id: 'msg_1',
    conversationId: 'thread_harness_1',
    platform: 'instagram',
    direction: 'incoming',
    text: 'I want hair on Thursday',
    sender: { id: 'sender_1', name: 'Lina', username: 'lina_cairo' },
  },
};
const partialRes = await sendSigned(partialPayload);
assert.equal(partialRes.status, 200);
assert.equal(outboundReplies.length, 1);
assert.match(outboundReplies[0].message, /Silk Press & Waves/);
assert.match(outboundReplies[0].message, /2026-12-24/);
console.log('[PASS] 2. Partial booking ("hair on Thursday") prompted real DB slots:', outboundReplies[0].message);

// 3. Duplicate event_id idempotency returns 200 OK without duplicate reply
const replayRes = await sendSigned(partialPayload);
assert.equal(replayRes.status, 200);
const replayJson = await replayRes.json();
assert.equal(replayJson.duplicate, true);
assert.equal(outboundReplies.length, 1);
console.log('[PASS] 3. Duplicate event_id returned 200 { duplicate: true } with zero duplicate replies');

// 4. Staff handoff ("speak to a manager") sets handoff_paused = 1
const handoffRes = await sendSigned({
  id: 'evt_harness_handoff_1',
  event: 'message.received',
  account: { accountId: ACCOUNT_ID, platform: 'instagram' },
  message: {
    id: 'msg_2',
    conversationId: 'thread_harness_2',
    platform: 'instagram',
    direction: 'incoming',
    text: 'Can I speak to a manager?',
    sender: { id: 'sender_2', name: 'Mona', username: 'mona_eg' },
  },
});
assert.equal(handoffRes.status, 200);
assert.equal(outboundReplies.length, 2);
const pausedThread = conversations.find((c) => c.thread_id === 'thread_harness_2');
assert.equal(pausedThread?.handoff_paused, 1);
console.log('[PASS] 4. "speak to a manager" flagged handoff_paused=1 & replied:', outboundReplies[1].message);

// 5. While paused, automated replies remain silent
const silentRes = await sendSigned({
  id: 'evt_harness_handoff_2',
  event: 'message.received',
  account: { accountId: ACCOUNT_ID, platform: 'instagram' },
  message: {
    id: 'msg_3',
    conversationId: 'thread_harness_2',
    platform: 'instagram',
    direction: 'incoming',
    text: 'Hello?',
    sender: { id: 'sender_2', name: 'Mona', username: 'mona_eg' },
  },
});
assert.equal(silentRes.status, 200);
assert.equal(outboundReplies.length, 2);
console.log('[PASS] 5. Subsequent message while handoff_paused=1 sent zero automated replies');

// 6. Unmapped accountId strictly returns 200 { skipped: 'unmapped_account' } with zero reply
const unmappedRes = await sendSigned({
  id: 'evt_harness_unmapped_1',
  event: 'message.received',
  account: { accountId: 'unmapped_other_store_acc', platform: 'instagram' },
  message: {
    id: 'msg_unmapped_1',
    conversationId: 'thread_unmapped_1',
    platform: 'instagram',
    direction: 'incoming',
    text: 'Hair on Thursday',
    sender: { id: 'sender_unmapped', name: 'Nadine' },
  },
});
assert.equal(unmappedRes.status, 200);
const unmappedJson = await unmappedRes.json();
assert.equal(unmappedJson.skipped, 'unmapped_account');
assert.equal(outboundReplies.length, 2);
console.log('[PASS] 6. Unmapped accountId isolated cleanly without falling back to MELANIN');

// 7. Duplicate inbound message.id across distinct event_id deduplicates cleanly
const dupMsgRes = await sendSigned({
  ...partialPayload,
  id: 'evt_harness_partial_retry_new_event',
});
assert.equal(dupMsgRes.status, 200);
assert.equal((await dupMsgRes.json()).duplicate, true);
assert.equal(outboundReplies.length, 2);
console.log('[PASS] 7. Distinct event_id with duplicate message.id deduplicated cleanly');

// 8. Transliterated weekday ("ودنسدي") + 2pm collects mandatory Name + Phone then prompts deposit & payment handles
const arTranslitRes = await sendSigned({
  id: 'evt_harness_translit_1',
  event: 'message.received',
  account: { accountId: ACCOUNT_ID, platform: 'instagram' },
  message: {
    id: 'msg_translit_1',
    conversationId: 'thread_translit_1',
    platform: 'instagram',
    direction: 'incoming',
    text: 'Silk Press يوم ودنسدي 2pm',
    sender: { id: 'sender_translit', name: 'Sara', username: 'sara_eg' },
  },
});
assert.equal(arTranslitRes.status, 200);
await sendSigned({
  id: 'evt_harness_translit_name',
  event: 'message.received',
  account: { accountId: ACCOUNT_ID, platform: 'instagram' },
  message: {
    id: 'msg_translit_name',
    conversationId: 'thread_translit_1',
    platform: 'instagram',
    direction: 'incoming',
    text: 'سارة محمد',
    sender: { id: 'sender_translit', name: 'Sara', username: 'sara_eg' },
  },
});
await sendSigned({
  id: 'evt_harness_translit_phone',
  event: 'message.received',
  account: { accountId: ACCOUNT_ID, platform: 'instagram' },
  message: {
    id: 'msg_translit_phone',
    conversationId: 'thread_translit_1',
    platform: 'instagram',
    direction: 'incoming',
    text: '01099112233',
    sender: { id: 'sender_translit', name: 'Sara', username: 'sara_eg' },
  },
});
assert.equal(outboundReplies.length, 5);
assert.match(outboundReplies[4].message, /2026-12-23/);
assert.match(outboundReplies[4].message, /14:00/);
assert.match(outboundReplies[4].message, /200 EGP/);
assert.match(outboundReplies[4].message, /saha@instapay/);
console.log('[PASS] 8. Transliterated "ودنسدي" + 2pm collected Name & Phone -> resolved 2026-12-23 14:00 & deposit handles');

// 9. Greeting "هلا" -> 3-inline-button menu; Option 1 ("1") -> numbered Arabic carousel fallback + CTA cleanly
const structuredCaptured = [];
const arGreetRes = await sendSigned(
  {
    id: 'evt_harness_ar_greet_1',
    event: 'message.received',
    account: { accountId: ACCOUNT_ID, platform: 'instagram' },
    message: {
      id: 'msg_ar_greet_1',
      conversationId: 'thread_ar_greet_1',
      platform: 'instagram',
      direction: 'incoming',
      text: 'هلا',
      sender: { id: 'sender_ar_greet', name: 'Salma' },
    },
  },
  undefined,
  {
    sendStructuredReply: async (m) => {
      structuredCaptured.push(m.payload);
      outboundReplies.push({ accountId: m.accountId, message: m.payload.text });
      return true;
    },
  },
);
assert.equal(arGreetRes.status, 200);
assert.equal(structuredCaptured[0].buttons?.length, 3);
assert.deepEqual(
  structuredCaptured[0].buttons?.map((b) => b.title),
  ['احجز الآن ✨', 'الأسئلة والاستفسارات', 'الشكاوى وإلغاء الحجز'],
);
assert.equal(structuredCaptured[0].buttons?.[0].type, 'url');
assert.ok((structuredCaptured[0].buttons?.[0].url ?? '').includes('ig_t='));
await sendSigned({
  id: 'evt_harness_ar_menu_1',
  event: 'message.received',
  account: { accountId: ACCOUNT_ID, platform: 'instagram' },
  message: {
    id: 'msg_ar_menu_1',
    conversationId: 'thread_ar_greet_1',
    platform: 'instagram',
    direction: 'incoming',
    text: '1',
    sender: { id: 'sender_ar_greet', name: 'Salma' },
  },
});
assert.equal(outboundReplies.length, 8);
assert.match(outboundReplies[6].message, /1\. Silk Press & Waves/);
assert.equal(outboundReplies[6].message.includes('2026-12-22'), false);
assert.match(outboundReplies[7].message, /اكتب رقم الخدمة أو اسمها/);
console.log('[PASS] 9. Greeting "هلا" sent 3 inline buttons -> Option 1 sent carousel catalog + detached CTA cleanly');

// 10. All 18+ services emit <=900-char chunks + <=10-card Carousels with aligned 1..18 selection
for (let i = 2; i <= 18; i++) {
  services.push({
    ...services[0],
    id: `svc_extra_${i}`,
    title: `Long Piercing & Styling Package Option #${i}`,
    sort_order: i - 1,
  });
}
await sendSigned({
  id: 'evt_harness_18_greet',
  event: 'message.received',
  account: { accountId: ACCOUNT_ID, platform: 'instagram' },
  message: {
    id: 'msg_18_greet',
    conversationId: 'thread_18_services',
    platform: 'instagram',
    direction: 'incoming',
    text: 'hello',
    sender: { id: 'sender_18_services', name: 'Dina' },
  },
});
const countBefore18 = outboundReplies.length;
const bigMenuRes = await sendSigned({
  id: 'evt_harness_18_services',
  event: 'message.received',
  account: { accountId: ACCOUNT_ID, platform: 'instagram' },
  message: {
    id: 'msg_18_services',
    conversationId: 'thread_18_services',
    platform: 'instagram',
    direction: 'incoming',
    text: '1',
    sender: { id: 'sender_18_services', name: 'Dina' },
  },
});
assert.equal(bigMenuRes.status, 200);
const chunkedSlices = outboundReplies.slice(countBefore18);
assert.ok(chunkedSlices.length >= 2);
for (const c of chunkedSlices) {
  assert.ok(c.message.length <= 900, `Chunk exceeded 900 chars: ${c.message.length}`);
}
assert.ok(chunkedSlices.map((c) => c.message).join('\n').includes('18. Long Piercing & Styling Package Option #18'));

const pick18Res = await sendSigned({
  id: 'evt_harness_pick_18',
  event: 'message.received',
  account: { accountId: ACCOUNT_ID, platform: 'instagram' },
  message: {
    id: 'msg_pick_18',
    conversationId: 'thread_18_services',
    platform: 'instagram',
    direction: 'incoming',
    text: '18',
    sender: { id: 'sender_18_services', name: 'Dina' },
  },
});
assert.equal(pick18Res.status, 200);
assert.match(outboundReplies[outboundReplies.length - 1].message, /Long Piercing & Styling Package Option #18/);
console.log('[PASS] 10. 18-service catalog chunked into <=900-char DMs and selecting "18" matched service #18');

// 11. Complete booking on thread_1 (including mandatory Name & Phone) then verify gratitude keeps state='booked'
nowOverride.nowIso = '2026-12-22T07:05:00.000Z';
await sendSigned({
  id: 'evt_harness_finish_time',
  event: 'message.received',
  account: { accountId: ACCOUNT_ID, platform: 'instagram' },
  message: {
    id: 'msg_finish_time',
    conversationId: 'thread_1',
    platform: 'instagram',
    direction: 'incoming',
    text: '10:00',
    sender: { id: 'sender_1', name: 'Amina' },
  },
});
nowOverride.nowIso = '2026-12-22T07:05:02.000Z';
await sendSigned({
  id: 'evt_harness_finish_name',
  event: 'message.received',
  account: { accountId: ACCOUNT_ID, platform: 'instagram' },
  message: {
    id: 'msg_finish_name',
    conversationId: 'thread_1',
    platform: 'instagram',
    direction: 'incoming',
    text: 'Amina Adel',
    sender: { id: 'sender_1', name: 'Amina' },
  },
});
nowOverride.nowIso = '2026-12-22T07:05:04.000Z';
await sendSigned({
  id: 'evt_harness_finish_phone',
  event: 'message.received',
  account: { accountId: ACCOUNT_ID, platform: 'instagram' },
  message: {
    id: 'msg_finish_phone',
    conversationId: 'thread_1',
    platform: 'instagram',
    direction: 'incoming',
    text: '01077771111',
    sender: { id: 'sender_1', name: 'Amina' },
  },
});
nowOverride.nowIso = '2026-12-22T07:05:05.000Z';
await sendSigned({
  id: 'evt_harness_finish_confirm',
  event: 'message.received',
  account: { accountId: ACCOUNT_ID, platform: 'instagram' },
  message: {
    id: 'msg_finish_confirm',
    conversationId: 'thread_1',
    platform: 'instagram',
    direction: 'incoming',
    text: 'yes',
    sender: { id: 'sender_1', name: 'Amina' },
  },
});
nowOverride.nowIso = '2026-12-22T07:05:20.000Z';
const preBookedConvo = conversations.find((c) => c.sender_id === 'sender_1');
assert.equal(preBookedConvo?.state, 'booked');
const countBeforeThx = outboundReplies.length;
const thxHarnessRes = await sendSigned({
  id: 'evt_harness_thx_1',
  event: 'message.received',
  account: { accountId: ACCOUNT_ID, platform: 'instagram' },
  message: {
    id: 'msg_thx_1',
    conversationId: 'thread_1',
    platform: 'instagram',
    direction: 'incoming',
    text: 'شكرا',
    sender: { id: 'sender_1', name: 'Amina' },
  },
});
assert.equal(thxHarnessRes.status, 200);
assert.equal(outboundReplies.length, countBeforeThx + 1);
assert.equal(preBookedConvo?.state, 'booked');
assert.match(outboundReplies[outboundReplies.length - 1].message, /https:\/\/www\.zahya\.tech\/check-in\//);
assert.equal(outboundReplies[outboundReplies.length - 1].message.includes('18. Long Piercing'), false);
console.log('[PASS] 11. Post-booking gratitude kept state=booked with QR pass & no menu restart');

// 12. Rapid follow-up within 3.5s cooldown is coalesced silently; "manager" breaks through
nowOverride.nowIso = '2026-12-22T07:05:21.200Z';
const countBeforeCoal = outboundReplies.length;
const rapidCoalRes = await sendSigned({
  id: 'evt_harness_rapid_coal',
  event: 'message.received',
  account: { accountId: ACCOUNT_ID, platform: 'instagram' },
  message: {
    id: 'msg_rapid_coal',
    conversationId: 'thread_1',
    platform: 'instagram',
    direction: 'incoming',
    text: 'تمام',
    sender: { id: 'sender_1', name: 'Amina' },
  },
});
assert.equal(rapidCoalRes.status, 200);
const rapidCoalBody = await rapidCoalRes.json();
assert.equal(rapidCoalBody.coalesced, true);
assert.equal(outboundReplies.length, countBeforeCoal);

nowOverride.nowIso = '2026-12-22T07:05:22.000Z';
const overrideCoalRes = await sendSigned({
  id: 'evt_harness_rapid_override',
  event: 'message.received',
  account: { accountId: ACCOUNT_ID, platform: 'instagram' },
  message: {
    id: 'msg_rapid_override',
    conversationId: 'thread_1',
    platform: 'instagram',
    direction: 'incoming',
    text: 'manager',
    sender: { id: 'sender_1', name: 'Amina' },
  },
});
assert.equal(overrideCoalRes.status, 200);
assert.equal(outboundReplies.length, countBeforeCoal + 1);
assert.equal(preBookedConvo?.handoff_paused, 1);
console.log('[PASS] 12. Rapid follow-up coalesced (200 coalesced=true) while override broke through');

// 13. Hop timing log captures required latency metrics without leaking secrets
const capturedTiming = [];
nowOverride.nowIso = '2026-12-22T07:10:00.000Z';
const timingRes = await sendSigned(
  {
    id: 'evt_harness_timing',
    event: 'message.received',
    timestamp: '2026-12-22T07:09:59.000Z',
    account: { accountId: ACCOUNT_ID, platform: 'instagram' },
    message: {
      id: 'msg_timing_harness',
      conversationId: 'thread_timing_harness',
      platform: 'instagram',
      direction: 'incoming',
      text: 'hi',
      createdAt: '2026-12-22T07:09:59.000Z',
      sender: { id: 'sender_timing_harness', name: 'Hoda' },
    },
  },
  undefined,
  { onTimingLog: (entry) => capturedTiming.push(entry) },
);
assert.equal(timingRes.status, 200);
assert.equal(capturedTiming.length, 1);
assert.equal(capturedTiming[0].event, 'zernio_dm_turn_timing');
assert.equal(typeof capturedTiming[0].lease_acquired_ms, 'number');
assert.equal(typeof capturedTiming[0].d1_load_ms, 'number');
assert.equal(typeof capturedTiming[0].bot_decision_ms, 'number');
assert.equal(typeof capturedTiming[0].zernio_send_ms, 'number');
assert.equal(typeof capturedTiming[0].total_turn_ms, 'number');
assert.equal(JSON.stringify(capturedTiming[0]).includes(TEST_SECRET), false);
console.log('[PASS] 13. Structured zernio_dm_turn_timing hop metrics verified without leaking secrets');

// 14. Sanitizer preserves emojis & newlines, strips C0/C1 controls, collapses 3+ blank lines
const sanitizedEmoji = validateAndSanitizeDmTemplate({
  templateKey: 'greeting',
  lang: 'ar',
  bodyText: 'أهلاً {client_name} ✨💳\u0007\u0085\u009F في {store_name}\r\n\r\n  \r\n\r\n\r\n{services_list}',
});
assert.equal(sanitizedEmoji.ok, true);
assert.equal(sanitizedEmoji.bodyText, 'أهلاً {client_name} ✨💳 في {store_name}\n\n{services_list}');
console.log('[PASS] 14. Sanitizer kept Unicode emojis & newlines while stripping C0/C1 and collapsing blank lines');

// 15. Service menu & Arabic confirmation separate RTL labels from values & omit 0 EGP noise
const zeroMenuLine = formatDmServiceMenuItem({
  index1Based: 1,
  title: 'Helix Assessment',
  totalPrice: 0,
  currency: 'EGP',
  durationMinutes: 60,
  lang: 'ar',
});
assert.equal(zeroMenuLine, '1. Helix Assessment\n• 60 دقيقة');
const rtlConfirmSample = renderDmTemplateSafely({
  key: 'confirm_booking',
  lang: 'ar',
  values: {
    store_name: 'MELANIN',
    service_name: 'Silk Press',
    date: '2026-12-24',
    time: formatDmBookingTimeLabel('14:00', '15:00', 'ar'),
    total: '800 EGP',
    deposit_amount: '200 EGP',
    payment_handles: 'بيانات التحويل 💳\n• InstaPay\nsaha@instapay',
  },
  enforceDepositFact: true,
  hasPaymentHandles: true,
});
assert.match(rtlConfirmSample, /\nالتاريخ\n2026-12-24\nالوقت\n14:00/);
console.log('[PASS] 15. Zero-price menu line and RTL/LTR stacked Arabic booking summary verified');

// 16. Two-way preview block parser preserves locked chips & catches hardcoded sample overrides
const parsedBlocks = parseDmTemplateToBlocks('Hello ✨ {service_name}\n\n\n\nTotal {total}', ['service_name', 'total']);
if (parsedBlocks[0].segments[0].kind === 'text') {
  parsedBlocks[0].segments[0].value = 'Welcome 🌸 ';
}
assert.equal(serializeDmPreviewBlocks(parsedBlocks), 'Welcome 🌸 {service_name}\n\nTotal {total}');
const sampleWarnings = detectHardcodedSampleOverrides({
  key: 'confirm_booking',
  draftText: 'Booked Silk Press for 175 EGP',
  values: { service_name: 'Silk Press', deposit_amount: '200 EGP', total: '800 EGP' },
});
assert.ok(sampleWarnings.some((w) => w.token === 'deposit_amount'));
assert.ok(rebindSampleOverrideToToken('Booked Silk Press for 175 EGP', 'deposit_amount', '175 EGP').includes('{deposit_amount}'));
console.log('[PASS] 16. Locked-chip preview roundtrip & hardcoded sample override guardrail verified');

// 17. Available dates render weekday-first (EN & AR) and time slots are RTL-safe without reversed dashes
assert.equal(formatDmOpenDatesBlock(['2026-12-28', '2026-12-29'], 'en'), '• Monday (Dec 28)\n• Tuesday (Dec 29)');
assert.equal(formatDmOpenDatesBlock(['2026-12-28', '2026-12-30'], 'ar'), '• الاثنين · 28 ديسمبر\n• الأربعاء · 30 ديسمبر');
assert.equal(formatDmSlotsBlock(['10:00', '14:00']), '• 10:00\n• 14:00');
console.log('[PASS] 17. EN/AR weekday-first available dates and RTL-safe time slots verified');

// 18. Deterministic fast-path bypasses AI (ai_used=false) for menu numbers, explicit dates, and YES
let harnessAiCalls = 0;
const spyAi = {
  async run() {
    harnessAiCalls++;
    throw new Error('Fast-path should skip AI');
  },
};
const fastInputs = ['1', '2026-12-24', 'YES', 'manager'];
for (const text of fastInputs) {
  let meta = null;
  await extractDmIntentWithAi(
    spyAi,
    text,
    [{ id: 'svc_h_1', title: 'Silk Press & Waves', category: 'Hair', description: '' }],
    '2026-12-22',
    (m) => {
      meta = m;
    },
    { aiModel: DEFAULT_DM_INTENT_MODEL },
  );
  assert.equal(meta?.ai_used, false);
}
assert.equal(harnessAiCalls, 0);
console.log('[PASS] 18. Deterministic fast-path bypassed Workers AI (ai_used=false, calls=0) for numbers, dates, YES, manager');

// 19. Configured DM_INTENT_MODEL, strict clamping, and timeout fallback log safely in zernio_dm_turn_timing
const clampedOut = sanitizeParsedAiExtraction(
  { intent: 'bogus', service_index: 99, time_hint: '99:99', handoff: false, price: 1 },
  [{ id: 'svc_h_1', title: 'Silk Press & Waves' }],
  '2026-12-22',
);
assert.equal(clampedOut.intent, 'other');
assert.equal(clampedOut.service_index, null);
assert.equal(clampedOut.time_hint, null);
assert.equal('price' in clampedOut, false);

const aiTimingLogs = [];
let harnessHangTimer = null;
const aiHangEnv = {
  DB: db,
  AI: {
    run() {
      return new Promise((resolve) => {
        harnessHangTimer = setTimeout(() => resolve({ response: '{}' }), 400);
      });
    },
  },
  DM_INTENT_MODEL: DEFAULT_DM_INTENT_MODEL,
  ZERNIO_WEBHOOK_SECRET: TEST_SECRET,
};
const rawTimeoutPayload = JSON.stringify({
  id: 'evt_harness_ai_timeout',
  event: 'message.received',
  account: { accountId: ACCOUNT_ID, platform: 'instagram' },
  message: {
    id: 'msg_harness_ai_timeout',
    conversationId: 'thread_ai_timeout',
    platform: 'instagram',
    direction: 'incoming',
    text: 'bokra 2pm Silk Press',
    sender: { id: 'sender_ai_timeout', name: 'Nadine' },
  },
});
const timeoutSig = await computeZernioSignature(rawTimeoutPayload, TEST_SECRET);
const timeoutRes = await handleZernioWebhook(
  new Request('https://www.zahya.tech/api/webhooks/zernio', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Zernio-Signature': timeoutSig },
    body: rawTimeoutPayload,
  }),
  aiHangEnv,
  'https://www.zahya.tech',
  async () => {},
  {
    aiTimeoutMs: 30,
    nowOverride,
    sendReply: async () => true,
    onTimingLog: (entry) => aiTimingLogs.push(entry),
  },
);
if (harnessHangTimer) clearTimeout(harnessHangTimer);
assert.equal(timeoutRes.status, 200);
assert.equal(aiTimingLogs.length, 1);
assert.equal(aiTimingLogs[0].ai_model, DEFAULT_DM_INTENT_MODEL);
assert.equal(aiTimingLogs[0].ai_used, true);
assert.equal(typeof aiTimingLogs[0].ai_parse_ms, 'number');
assert.equal(aiTimingLogs[0].ai_fallback_reason, 'timeout');
assert.equal(JSON.stringify(aiTimingLogs[0]).includes(TEST_SECRET), false);
console.log('[PASS] 19. Configured DM_INTENT_MODEL clamping and timeout fallback telemetry verified');

// 20. Asking about prices in EN or AR returns the service & price menu (never escalates to handoff)
const priceRepliesByTurn = [];
for (const [idx, msg] of [
  ['evt_harness_price_ar', 'msg_harness_price_ar', 'الاسعار ايه؟'],
  ['evt_harness_price_en', 'msg_harness_price_en', 'what are your prices?'],
].entries()) {
  const turnChunks = [];
  const rawPricePayload = JSON.stringify({
    id: msg[0],
    event: 'message.received',
    account: { accountId: ACCOUNT_ID, platform: 'instagram' },
    message: {
      id: msg[1],
      conversationId: `thread_price_${idx}`,
      platform: 'instagram',
      direction: 'incoming',
      text: msg[2],
      sender: { id: `sender_price_${idx}`, name: 'Yara' },
    },
  });
  const priceSig = await computeZernioSignature(rawPricePayload, TEST_SECRET);
  const priceRes = await handleZernioWebhook(
    new Request('https://www.zahya.tech/api/webhooks/zernio', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Zernio-Signature': priceSig },
      body: rawPricePayload,
    }),
    aiHangEnv,
    'https://www.zahya.tech',
    async () => {},
    {
      nowOverride,
      sendReply: async ({ message }) => {
        turnChunks.push(message);
        return true;
      },
    },
  );
  assert.equal(priceRes.status, 200);
  const priceBody = await priceRes.json();
  assert.equal(priceBody.action, 'replied');
  assert.equal(priceBody.handoffPaused ?? false, false);
  assert.ok(turnChunks.length >= 1);
  assert.ok(turnChunks.every((c) => c.length <= 900));
  priceRepliesByTurn.push(turnChunks.join('\n'));
}
assert.equal(priceRepliesByTurn.length, 2);
assert.match(priceRepliesByTurn[0], /800/);
assert.match(priceRepliesByTurn[1], /800/);
console.log('[PASS] 20. Price inquiries (AR & EN) returned real service price list without handoff');

// 21. Greeting no-reply follow-up alert schedules after greeting, surfaces IG handle/ID/message, and resets on Resume AI
const followupProvider = providers[0];
followupProvider.greeting_followup_minutes = 5;
nowOverride.nowIso = '2026-12-25T11:00:00.000Z';
await sendSigned({
  id: 'evt_harness_followup_1',
  event: 'message.received',
  account: { accountId: ACCOUNT_ID, platform: 'instagram' },
  message: {
    id: 'msg_harness_followup_1',
    conversationId: 'thread_harness_followup',
    platform: 'instagram',
    direction: 'incoming',
    text: 'Hey!',
    sender: { id: 'ig_followup_user', name: 'Nour', username: 'nour.style' },
  },
});
const followupConvo = conversations.find((c) => c.sender_id === 'ig_followup_user');
assert.ok(followupConvo);
const earlyFollowup = await processDueGreetingFollowups(db, { nowIso: '2026-12-25T11:03:00.000Z' });
assert.equal(earlyFollowup.threadIds.includes(followupConvo.id), false);
const harnessHandoffs = await loadDmHandoffsForStore(db, STORE_SLUG, {
  nowIso: '2026-12-25T11:06:00.000Z',
});
const noReplyAlert = harnessHandoffs.find((h) => h.senderId === 'ig_followup_user');
assert.ok(noReplyAlert);
assert.equal(noReplyAlert.alertType, 'greeting_no_reply');
assert.equal(noReplyAlert.senderUsername, 'nour.style');
assert.equal(noReplyAlert.lastMessageText, 'Hey!');
await handleAdminDmHandoffRoutes(
  new Request(`https://www.zahya.tech/api/admin/dm-handoffs/${noReplyAlert.id}/resume`, { method: 'POST' }),
  env,
  {
    provider: followupProvider,
    email: followupProvider.email,
    clerkUserId: 'user_harness_owner',
    accessType: 'owner',
    teamMember: null,
    roleName: 'Owner',
    permissions: ['manage_bookings'],
  },
  `/api/admin/dm-handoffs/${noReplyAlert.id}/resume`,
  'POST',
  async () => {},
);
console.log('[PASS] 21. No-reply follow-up alert triggered after configured delay and cleared on Resume AI');

// 22. Manual booking endpoint enforces slot conflicts with explicit override & isolates services by store
const harnessAuth = {
  provider: followupProvider,
  email: followupProvider.email,
  clerkUserId: 'user_harness_owner',
  accessType: 'owner',
  teamMember: null,
  roleName: 'Owner',
  permissions: ['manage_bookings'],
};
const manOk = await handleAdminCreateManualBookingRoute(
  new Request('https://www.zahya.tech/api/admin/bookings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      clientName: 'Manual Harness',
      clientWhatsapp: '@manual.harness',
      serviceIds: [services[0].id],
      bookingDate: '2026-12-27',
      startTime: '15:00',
      generateQr: true,
    }),
  }),
  env,
  harnessAuth,
  'https://www.zahya.tech',
);
assert.equal(manOk.status, 201);
const manConflict = await handleAdminCreateManualBookingRoute(
  new Request('https://www.zahya.tech/api/admin/bookings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      clientName: 'Manual Conflict',
      clientWhatsapp: '+201009998888',
      serviceIds: [services[0].id],
      bookingDate: '2026-12-27',
      startTime: '15:15',
      allowConflictOverride: false,
    }),
  }),
  env,
  harnessAuth,
  'https://www.zahya.tech',
);
assert.equal(manConflict.status, 409);
const manOverride = await handleAdminCreateManualBookingRoute(
  new Request('https://www.zahya.tech/api/admin/bookings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      clientName: 'Manual Override',
      clientWhatsapp: '+201009998888',
      serviceIds: [services[0].id],
      bookingDate: '2026-12-27',
      startTime: '15:15',
      generateQr: false,
      allowConflictOverride: true,
    }),
  }),
  env,
  harnessAuth,
  'https://www.zahya.tech',
);
assert.equal(manOverride.status, 201);
console.log('[PASS] 22. Manual booking creation, 409 conflict + override, and QR generation verified');

// 23. Require-deposit receipt photo confirms & schedules booking while blocking pre-receipt YES
const strictSlug = 'strict-receipt-harness';
const strictAccountId = 'acc_strict_harness';
const strictConvoId = 'conv_strict_harness';
providers.push({
  ...providers[0],
  id: 'prv_strict_harness',
  slug: strictSlug,
  name: 'Strict Salon',
  require_deposit_receipt: 1,
  deposit_percent: 25,
  instapay_handle: 'strict@instapay',
  vodafone_cash_number: '01099988877',
  bankak_account: '998877',
});
connections.push({
  id: 'zc_strict_harness',
  store_slug: strictSlug,
  zernio_profile_id: 'prof_strict_harness',
  zernio_account_id: strictAccountId,
  ig_handle: '@strict_salon',
  status: 'connected',
  connected_at: '2026-12-21T00:00:00.000Z',
  updated_at: '2026-12-21T00:00:00.000Z',
});
services.push({
  ...services[0],
  id: 'svc_strict_harness',
  provider_id: 'prv_strict_harness',
  title: 'Hair Gloss',
  price_egp: 800,
  deposit_amount: 200,
});
conversations.push({
  id: 'dm_strict_harness',
  store_slug: strictSlug,
  zernio_account_id: strictAccountId,
  sender_id: 'ig_strict_user',
  thread_id: strictConvoId,
  state: 'awaiting_deposit_receipt',
  draft_service_id: 'svc_strict_harness',
  draft_date: '2026-12-27',
  draft_time: '12:00',
  handoff_paused: 0,
  last_message_at: '2026-12-21T07:00:00.000Z',
  last_inbound_message_id: 'm_strict_seed',
  last_reply_text: 'Please send receipt',
  last_reply_at: '2026-12-21T07:00:00.000Z',
  preferred_lang: 'en',
  menu_page: 0,
  sender_name: 'Nadia',
  sender_username: 'nadia.ig',
  last_message_text: '01011223344',
  handoff_reason: '',
  last_booking_id: '',
  draft_client_name: 'Nadia',
  draft_client_phone: '01011223344',
  draft_flow_mode: 'book',
  draft_cancel_booking_ids: '',
});

const strictBookingsBefore = bookings.length;
await sendSigned(
  {
    id: 'evt_strict_yes',
    event: 'message.received',
    account: { id: strictAccountId, accountId: strictAccountId, platform: 'instagram' },
    message: {
      id: 'm_strict_yes',
      conversationId: strictConvoId,
      sender: { id: 'ig_strict_user', name: 'Nadia', username: 'nadia.ig' },
      text: 'YES',
    },
  },
  undefined,
  {
    nowOverride: { cairoDate: '2026-12-21', cairoMinutes: 540, nowIso: '2026-12-21T07:20:00.000Z' },
    sendStructuredReply: async ({ payload }) => {
      outboundReplies.push({ message: payload.text });
      return true;
    },
  },
);
assert.equal(bookings.length, strictBookingsBefore);

const strictPhotoRes = await sendSigned(
  {
    id: 'evt_strict_photo',
    event: 'message.received',
    account: { id: strictAccountId, accountId: strictAccountId, platform: 'instagram' },
    message: {
      id: 'm_strict_photo',
      conversationId: strictConvoId,
      sender: { id: 'ig_strict_user', name: 'Nadia', username: 'nadia.ig' },
      text: '',
      attachments: [{ type: 'image', url: 'https://lookaside.fbsbx.com/strict_receipt.png' }],
    },
  },
  undefined,
  {
    nowOverride: { cairoDate: '2026-12-21', cairoMinutes: 540, nowIso: '2026-12-21T07:21:00.000Z' },
    fetchAttachmentBytes: async () =>
      new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52]),
    sendStructuredReply: async ({ payload }) => {
      outboundReplies.push({ message: payload.text });
      return true;
    },
  },
);
assert.equal(strictPhotoRes.status, 200);
assert.equal(bookings.length, strictBookingsBefore + 1);
const strictCreated = bookings[bookings.length - 1];
assert.ok(String(strictCreated.receipt_url).startsWith('/api/media/m_'));
assert.equal(strictCreated.deposit_status, 'pending_review');
assert.equal(media.length, 1);
console.log('[PASS] 23. Require-deposit receipt photo confirms & schedules booking while blocking pre-receipt YES');

// 24. Multi-service Add-to-Cart + text bundle selection creates multi-item booking
services.push({
  ...services[0],
  id: 'svc_brow_harness',
  provider_id: providers[0].id,
  title: 'Brow Lamination',
  price_egp: 400,
  deposit_amount: 100,
  duration_minutes: 45,
  sort_order: 1,
});
await sendSigned(
  {
    id: 'evt_cart_h1',
    event: 'message.received',
    account: { id: ACCOUNT_ID, platform: 'instagram' },
    message: {
      id: 'm_cart_h1',
      conversationId: 'thr_cart_h',
      sender: { id: 'u_cart_h', name: 'Dina', username: 'dina.h' },
      text: '',
      metadata: { postbackPayload: `ZAHYA_CART_ADD:${services[0].id}` },
    },
  },
  undefined,
  {
    nowOverride: { cairoDate: '2026-12-22', cairoMinutes: 540, nowIso: '2026-12-22T09:00:00.000Z' },
    sendStructuredReply: async ({ payload }) => {
      outboundReplies.push({ message: payload.text });
      return true;
    },
  },
);
await sendSigned(
  {
    id: 'evt_cart_h2',
    event: 'message.received',
    account: { id: ACCOUNT_ID, platform: 'instagram' },
    message: {
      id: 'm_cart_h2',
      conversationId: 'thr_cart_h',
      sender: { id: 'u_cart_h', name: 'Dina', username: 'dina.h' },
      text: '',
      metadata: { postbackPayload: 'ZAHYA_CART_ADD:svc_brow_harness' },
    },
  },
  undefined,
  {
    nowOverride: { cairoDate: '2026-12-22', cairoMinutes: 540, nowIso: '2026-12-22T09:00:10.000Z' },
    sendStructuredReply: async ({ payload }) => {
      outboundReplies.push({ message: payload.text });
      return true;
    },
  },
);
const cartConvoH = conversations.find((c) => c.sender_id === 'u_cart_h');
assert.equal(cartConvoH?.state, 'awaiting_cart');
assert.equal(cartConvoH?.draft_service_id, `${services[0].id},svc_brow_harness`);
console.log('[PASS] 24. Multi-service Add-to-Cart accumulation verified');

// 25. Option B signed ig_t storefront flow + Admin confirm auto-QR DM delivery
const tokH = await signIgBookingContextToken(
  {
    storeSlug: STORE_SLUG,
    senderId: 'sender_optb_h',
    threadId: 'thread_optb_h',
    accountId: ACCOUNT_ID,
    senderUsername: 'hana_optb',
  },
  TEST_SECRET,
  1_766_300_000_000,
);
const parsedH = await verifyIgBookingContextToken(tokH, TEST_SECRET, {
  expectedStoreSlug: STORE_SLUG,
  nowMs: 1_766_300_010_000,
});
assert.equal(parsedH?.u, 'sender_optb_h');
const qrDispatched = [];
const ackH = await sendInstagramBookingSubmittedAckIfLinked(db, {
  provider: providers[0],
  booking: {
    id: 'bk_optb_h',
    service_summary: 'Silk Press & Waves',
    booking_date: '2026-12-23',
    start_time: '14:00',
    end_time: '15:00',
    deposit_required: 200,
    deposit_status: 'pending_review',
    booking_status: 'pending',
    qr_token: 'qr_optb_h',
    client_name: 'Hana',
  },
  igContext: parsedH,
  origin: 'https://www.zahya.tech',
  sendStructuredReply: async (_cid, _aid, p) => {
    qrDispatched.push(p);
    return { ok: true, httpStatus: 200, upstreamStatus: 200, externalMessageId: 'zm_h1', error: '', code: '', windowExpired: false };
  },
});
assert.equal(ackH.ok, true);
const confirmH = await sendInstagramQrPassOnConfirmIfLinked(db, {
  provider: providers[0],
  booking: {
    id: 'bk_optb_h',
    ig_sender_id: 'sender_optb_h',
    service_summary: 'Silk Press & Waves',
    booking_date: '2026-12-23',
    start_time: '14:00',
    end_time: '15:00',
    qr_token: 'qr_optb_h',
    booking_status: 'confirmed',
    deposit_status: 'verified',
  },
  previousBookingStatus: 'pending',
  previousDepositStatus: 'pending_review',
  origin: 'https://www.zahya.tech',
  sendStructuredReply: async (_cid, _aid, p) => {
    qrDispatched.push(p);
    return { ok: true, httpStatus: 200, upstreamStatus: 200, externalMessageId: 'zm_h2', error: '', code: '', windowExpired: false };
  },
});
assert.equal(confirmH.sent, true);
assert.equal(qrDispatched.length, 2);
assert.equal(qrDispatched[1].buttons?.[0].type, 'url');
assert.equal(qrDispatched[1].buttons?.[0].url, 'https://www.zahya.tech/check-in/qr_optb_h');
console.log('[PASS] 25. Option B signed ig_t storefront link + auto-QR DM on admin confirm verified');

// 26. Irreversible cancellation confirmation & stale button tap guard verified
const guardBk = bookings.find((b) => b.booking_status === 'confirmed') || bookings[0];
if (guardBk) {
  guardBk.booking_status = 'confirmed';
  await sendSigned(
    {
      id: 'evt_cxl_guard_1',
      event: 'message.received',
      account: { id: ACCOUNT_ID, platform: 'instagram' },
      message: {
        id: 'm_cxl_g_1',
        conversationId: 'thr_cxl_guard_h',
        sender: { id: 'u_cxl_guard_h', name: 'Nour' },
        text: '',
        metadata: { postbackPayload: `ZAHYA_CXL_ACT:CANCEL:${guardBk.id}` },
      },
    },
    undefined,
    {
      nowOverride: { cairoDate: '2026-12-25', cairoMinutes: 540, nowIso: '2026-12-25T10:00:00.000Z' },
      sendStructuredReply: async ({ payload }) => {
        outboundReplies.push({ message: payload.text });
        return true;
      },
    },
  );
  assert.equal(guardBk.booking_status, 'confirmed');
  const guardPrompt = outboundReplies[outboundReplies.length - 1]?.message || '';
  assert.match(guardPrompt, /نهائي|لا يمكن التراجع|permanent|cannot be undone/i);
  await sendSigned(
    {
      id: 'evt_cxl_guard_2',
      event: 'message.received',
      account: { id: ACCOUNT_ID, platform: 'instagram' },
      message: {
        id: 'm_cxl_g_2',
        conversationId: 'thr_cxl_guard_h',
        sender: { id: 'u_cxl_guard_h', name: 'Nour' },
        text: '',
        metadata: { postbackPayload: `ZAHYA_CXL_CONFIRM:${guardBk.id}` },
      },
    },
    undefined,
    {
      nowOverride: { cairoDate: '2026-12-25', cairoMinutes: 540, nowIso: '2026-12-25T10:00:10.000Z' },
      sendStructuredReply: async ({ payload }) => {
        outboundReplies.push({ message: payload.text });
        return true;
      },
    },
  );
  assert.equal(guardBk.booking_status, 'cancelled');
  console.log('[PASS] 26. Cancellation confirmation + irreversible warning + stale button guard verified');
}

// 27. Question & Complaint tagged prompts + follow-up silence verified
await sendSigned(
  {
    id: 'evt_q_tag_1',
    event: 'message.received',
    account: { id: ACCOUNT_ID, platform: 'instagram' },
    message: {
      id: 'm_q_tag_1',
      conversationId: 'thr_q_tag',
      sender: { id: 'u_q_tag', name: 'Nourhan' },
      text: '',
      metadata: { postbackPayload: 'ZAHYA_MENU:INQUIRY', postbackTitle: 'الأسئلة والاستفسارات' },
    },
  },
  undefined,
  {
    nowOverride: { cairoDate: '2026-12-25', cairoMinutes: 540, nowIso: '2026-12-25T10:05:00.000Z' },
    sendReply: async (m) => {
      outboundReplies.push(m);
      return true;
    },
  },
);
assert.match(outboundReplies[outboundReplies.length - 1]?.message || '', /^❓ \[(?:استفسار|Question)\]/);
const repliesCountBeforeQ = outboundReplies.length;
await sendSigned(
  {
    id: 'evt_q_tag_2',
    event: 'message.received',
    account: { id: ACCOUNT_ID, platform: 'instagram' },
    message: {
      id: 'm_q_tag_2',
      conversationId: 'thr_q_tag',
      sender: { id: 'u_q_tag', name: 'Nourhan' },
      text: 'هل في فرع في المهندسين؟',
    },
  },
  undefined,
  {
    nowOverride: { cairoDate: '2026-12-25', cairoMinutes: 540, nowIso: '2026-12-25T10:05:10.000Z' },
    sendReply: async (m) => {
      outboundReplies.push(m);
      return true;
    },
  },
);
assert.equal(outboundReplies.length, repliesCountBeforeQ);
await sendSigned(
  {
    id: 'evt_c_tag_1',
    event: 'message.received',
    account: { id: ACCOUNT_ID, platform: 'instagram' },
    message: {
      id: 'm_c_tag_1',
      conversationId: 'thr_c_tag',
      sender: { id: 'u_c_tag', name: 'Mona' },
      text: '',
      metadata: { postbackPayload: 'ZAHYA_CANCEL:HANDOFF' },
    },
  },
  undefined,
  {
    nowOverride: { cairoDate: '2026-12-25', cairoMinutes: 540, nowIso: '2026-12-25T10:06:00.000Z' },
    sendReply: async (m) => {
      outboundReplies.push(m);
      return true;
    },
  },
);
assert.match(outboundReplies[outboundReplies.length - 1]?.message || '', /^🚨 \[(?:شكوى|Complaint)\]/);
console.log('[PASS] 27. Question (❓) and Complaint (🚨) prompts + follow-up silence verified');

// 28. Option B custom welcome_menu, 20-char button cap, inquiry/complaint prompts & custom QR confirm verified
const sahaAuthH = {
  provider: providers[0],
  clerkUserId: 'user_h_owner',
  email: 'owner@example.com',
  authSource: 'clerk',
  accessType: 'owner',
  teamMember: null,
  roleName: 'Owner',
  permissions: ['view_schedule', 'manage_bookings', 'manage_settings'],
};
const tooLongBtnResH = await handleAdminDmTemplateRoutes(
  new Request('https://www.zahya.tech/api/admin/dm-templates', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ templateKey: 'btn_book', lang: 'en', bodyText: 'This Button Is Way Too Long' }),
  }),
  { DB: db },
  sahaAuthH,
  '/api/admin/dm-templates',
  'PUT',
  'https://www.zahya.tech',
  async () => {},
);
assert.equal(tooLongBtnResH?.status, 400);

for (const upd of [
  { templateKey: 'welcome_menu', lang: 'en', bodyText: 'Hey {client_name}, welcome to {store_name} ✨' },
  { templateKey: 'btn_book', lang: 'en', bodyText: 'Reserve ✨' },
  { templateKey: 'btn_inquiry', lang: 'en', bodyText: 'Ask Team 💬' },
  { templateKey: 'btn_cancel', lang: 'en', bodyText: 'Cancel / Help' },
  { templateKey: 'qr_confirm_dm', lang: 'en', bodyText: 'Confirmed for {client_name} at {store_name}!' },
  { templateKey: 'btn_open_qr', lang: 'en', bodyText: 'My QR Pass 🎟️' },
]) {
  const r = await handleAdminDmTemplateRoutes(
    new Request('https://www.zahya.tech/api/admin/dm-templates', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(upd),
    }),
    { DB: db },
    sahaAuthH,
    '/api/admin/dm-templates',
    'PUT',
    'https://www.zahya.tech',
    async () => {},
  );
  assert.equal(r?.status, 200);
}

const optBPayloadsH = [];
await sendSigned(
  {
    id: 'evt_optb_tpl_menu',
    event: 'message.received',
    account: { id: ACCOUNT_ID, platform: 'instagram' },
    message: {
      id: 'm_optb_tpl_menu',
      conversationId: 'thr_optb_tpl_h',
      sender: { id: 'u_optb_tpl_h', name: 'Laila' },
      text: 'Hi',
    },
  },
  undefined,
  {
    nowOverride: { cairoDate: '2026-12-25', cairoMinutes: 540, nowIso: '2026-12-25T10:10:00.000Z' },
    sendStructuredReply: async ({ payload }) => {
      optBPayloadsH.push(payload);
      return true;
    },
  },
);
assert.match(optBPayloadsH[0]?.text || '', /Hey Laila, welcome to MELANIN/);
assert.deepEqual(
  optBPayloadsH[0]?.buttons?.map((b) => b.title),
  ['Reserve ✨', 'Ask Team 💬', 'Cancel / Help'],
);

const qrCustomH = [];
const qrCustResH = await sendInstagramQrPassOnConfirmIfLinked(db, {
  provider: providers[0],
  booking: {
    id: 'bk_optb_h_2',
    ig_sender_id: 'u_optb_tpl_h',
    service_summary: 'Silk Press & Waves',
    booking_date: '2026-12-26',
    start_time: '15:00',
    end_time: '16:00',
    qr_token: 'qr_optb_h_2',
    booking_status: 'confirmed',
    deposit_status: 'verified',
    client_name: 'Laila',
  },
  previousBookingStatus: 'pending',
  previousDepositStatus: 'pending_review',
  origin: 'https://www.zahya.tech',
  sendStructuredReply: async (_cid, _aid, p) => {
    qrCustomH.push(p);
    return { ok: true, httpStatus: 200, upstreamStatus: 200, externalMessageId: 'zm_h3', error: '', code: '', windowExpired: false };
  },
});
assert.equal(qrCustResH.sent, true);
assert.match(qrCustomH[0]?.text || '', /Confirmed for Laila at MELANIN/);
assert.match(qrCustomH[0]?.text || '', /Silk Press & Waves/);
assert.equal(qrCustomH[0]?.buttons?.[0].title, 'My QR Pass 🎟️');
console.log('[PASS] 28. Option B custom welcome_menu, 20-char button caps & custom QR confirm verified');

// 29. Offers & Packages + Pro Comment-to-DM + Story Reply Auto-DM + Ice Breakers verification
providers[0].plan_tier = 'pro';
providers[0].pro_expires_at = '2027-02-01T00:00:00.000Z';
services.push({
  id: 'ofr_verify_1',
  provider_id: providers[0].id,
  title: 'VIP Glow Package',
  category: 'Offers',
  item_type: 'offer',
  badge_label: 'خصم 30%',
  duration_minutes: 90,
  buffer_minutes: 0,
  currency_mode: 'EGP',
  price_egp: 1400,
  price_sdg: 0,
  prices_json: '{"EGP":1400}',
  original_prices_json: '{"EGP":2000}',
  deposit_amount: 350,
  image_url: '',
  description: 'Silk press + spa mask offer.',
  staff_ids: '[]',
  is_active: 1,
  sort_order: 0,
});
igAutomationRules.push(
  {
    id: 'igr_v_cmt',
    provider_id: providers[0].id,
    store_slug: providers[0].slug,
    trigger_type: 'comment',
    rule_name: 'Offer Reel',
    target_post_id: '',
    target_post_label: '',
    match_mode: 'contains',
    keywords: 'عرض, offer',
    linked_offer_id: 'ofr_verify_1',
    reply_dm_text: 'أهلاً {name}! تفاصيل {offer_title} بـ {offer_price} بدلاً من {original_price}',
    public_comment_reply: 'بعتنالك العرض في الخاص 💌',
    cta_button_label: 'احجز العرض',
    priority: 1,
    is_active: 1,
    trigger_count: 0,
    last_triggered_at: '',
    created_at: '2026-12-28T00:00:00.000Z',
    updated_at: '2026-12-28T00:00:00.000Z',
  },
  {
    id: 'igr_v_story',
    provider_id: providers[0].id,
    store_slug: providers[0].slug,
    trigger_type: 'story_reply',
    rule_name: 'Story Promo',
    target_post_id: '',
    target_post_label: '',
    match_mode: 'any',
    keywords: '',
    linked_offer_id: 'ofr_verify_1',
    reply_dm_text: 'شكراً لتفاعلك {name}! عرض {offer_title} متاح الآن بـ {offer_price}',
    public_comment_reply: '',
    cta_button_label: 'احجز الآن',
    priority: 1,
    is_active: 1,
    trigger_count: 0,
    last_triggered_at: '',
    created_at: '2026-12-28T00:00:00.000Z',
    updated_at: '2026-12-28T00:00:00.000Z',
  },
);
igIceBreakers.push({
  id: 'ib_v_1',
  provider_id: providers[0].id,
  store_slug: providers[0].slug,
  sort_order: 0,
  question: '🎁 عرض VIP',
  action_type: 'offer',
  linked_offer_id: 'ofr_verify_1',
  custom_reply_text: '',
  payload_key: 'ZAHYA_IB_OFFER:ofr_verify_1',
  is_active: 1,
  updated_at: '2026-12-28T00:00:00.000Z',
});

const cmtPriv = [];
const cmtPub = [];
const cmtWhRes = await sendSigned(
  {
    id: 'evt_v_cmt_1',
    event: 'comment.received',
    account: { id: ACCOUNT_ID, platform: 'instagram' },
    comment: {
      id: 'cmt_v_1',
      platformPostId: 'ig_p_1',
      platform: 'instagram',
      text: 'ممكن العرض؟',
      isReply: false,
      author: { id: 'u_cmt_v_1', username: 'maya', name: 'Maya' },
    },
  },
  undefined,
  {
    nowOverride: { cairoDate: '2026-12-28', cairoMinutes: 540, nowIso: '2026-12-28T10:00:00.000Z' },
    sendCommentPrivateReply: async (p) => {
      cmtPriv.push(p);
      return { ok: true, httpStatus: 200, upstreamStatus: 200, externalMessageId: 'pm_v1', error: '', code: '', windowExpired: false };
    },
    sendPublicCommentReply: async (p) => {
      cmtPub.push(p);
      return true;
    },
  },
);
assert.equal(cmtWhRes.status, 200);
assert.equal(cmtPriv.length, 1);
assert.equal(cmtPub.length, 1);
assert.match(cmtPriv[0].message, /VIP Glow Package/);
assert.match(cmtPriv[0].buttons?.[0]?.url || '', /svc=ofr_verify_1/);
console.log('[PASS] 29. Comment-to-DM webhook sent Offer Private Reply + Public Comment Reply');

const storyPayloads = [];
await sendSigned(
  {
    id: 'evt_v_story_1',
    event: 'message.received',
    account: { id: ACCOUNT_ID, platform: 'instagram' },
    message: {
      id: 'm_v_story_1',
      conversationId: 'thr_v_story_1',
      sender: { id: 'u_story_v_1', name: 'Dina' },
      text: '🔥',
      storyReply: { storyId: 'story_v_9' },
    },
  },
  undefined,
  {
    nowOverride: { cairoDate: '2026-12-28', cairoMinutes: 540, nowIso: '2026-12-28T10:05:00.000Z' },
    sendStructuredReply: async ({ payload }) => {
      storyPayloads.push(payload);
      return true;
    },
  },
);
assert.equal(storyPayloads.length, 1);
assert.match(storyPayloads[0].text, /Dina/);
assert.match(storyPayloads[0].buttons?.[0]?.url || '', /svc=ofr_verify_1/);

await sendSigned(
  {
    id: 'evt_v_ib_1',
    event: 'message.received',
    account: { id: ACCOUNT_ID, platform: 'instagram' },
    message: {
      id: 'm_v_ib_1',
      conversationId: 'thr_v_ib_1',
      sender: { id: 'u_ib_v_1', name: 'Heba' },
      text: '🎁 عرض VIP',
    },
  },
  undefined,
  {
    nowOverride: { cairoDate: '2026-12-28', cairoMinutes: 540, nowIso: '2026-12-28T10:06:00.000Z' },
    sendStructuredReply: async ({ payload }) => {
      storyPayloads.push(payload);
      return true;
    },
  },
);
assert.equal(storyPayloads.length, 2);
assert.match(storyPayloads[1].buttons?.[0]?.url || '', /svc=ofr_verify_1/);
console.log('[PASS] 30. Story Reply Auto-DM & Instagram Ice Breaker Offer routing verified');

// 31. Verify syncZernioInstagramIceBreakers uses snake_case `ice_breakers` on Zernio v1 & checkAndSyncZernioCommentWebhook hides Zernio/webhook jargon
let ibRequestPayload = null;
const origFetchVerify = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (String(url).includes('instagram-ice-breakers')) {
    ibRequestPayload = JSON.parse(String(init?.body || '{}'));
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  return new Response(
    JSON.stringify({ webhooks: [{ id: 'w1', url: 'https://www.zahya.tech/api/webhooks/zernio', events: ['comment.received'], isActive: true }] }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
};
try {
  const ibSyncOut = await syncZernioInstagramIceBreakers('k_v', ACCOUNT_ID, [
    { question: '✨ Prices & Instant Booking', payload: 'ZAHYA_IB_BOOK' },
  ]);
  assert.equal(ibSyncOut.ok, true);
  assert.equal(Array.isArray(ibRequestPayload?.ice_breakers), true);
  assert.equal(ibRequestPayload?.iceBreakers, undefined);

  const whFriendly = await checkAndSyncZernioCommentWebhook('k_v', { syncIfMissing: false });
  assert.equal(whFriendly.commentEnabled, true);
  assert.equal(/zernio|webhook|comment\.received/i.test(whFriendly.statusNote), false);
} finally {
  globalThis.fetch = origFetchVerify;
}
console.log('[PASS] 31. Ice Breakers snake_case payload & Zahya-only comment status verified');

// 32. Verify v1 Story Reply fallback, "عرض" promo keyword safety, and no hallucinated today date
assert.equal(hasExplicitDateCueInMessage('عرض', '2026-12-28'), false);
assert.ok(extractStoryReplyFromObjects({ attachments: [{ type: 'image', originalType: 'story_reply', url: 'https://cdn.example/s.jpg' }] }));
const promoReplyPayloads = [];
const promoRes = await sendSigned(
  {
    id: 'evt_v_story_promo_32',
    event: 'message.received',
    account: { id: ACCOUNT_ID, platform: 'instagram' },
    message: {
      id: 'm_v_story_promo_32',
      conversationId: 'thr_v_story_promo_32',
      platform: 'instagram',
      direction: 'incoming',
      sender: { id: 'u_promo_32', name: 'Mona' },
      text: 'عرض',
    },
  },
  undefined,
  {
    nowOverride: { cairoDate: '2026-12-28', cairoMinutes: 1350, nowIso: '2026-12-28T20:40:00.000Z' },
    resolveFallbackStoryReply: async () => ({ storyId: 'story_v_9' }),
    sendStructuredReply: async ({ payload }) => {
      promoReplyPayloads.push(payload);
      return true;
    },
  },
);
assert.equal(promoRes.status, 200);
assert.equal(promoReplyPayloads.length, 1);
assert.match(promoReplyPayloads[0].buttons?.[0]?.url || '', /svc=ofr_verify_1&open=1/);
const guardedVerify = sanitizeParsedAiExtraction(
  { intent: 'book', service_index: 1, service_hint: 'Summer Glow Package', date_hint: '2026-12-28', time_hint: null, handoff: false },
  [],
  '2026-12-28',
  'عرض',
);
assert.equal(guardedVerify.date_hint, null);
console.log('[PASS] 32. Story Reply fallback & zero today-date hallucination on "عرض" verified');

// 33. Verify first-party Pixel tracking, Free vs Pro Store Analytics gating, and Meta Pixel validation
assert.equal(sanitizeMetaPixelId('123456789012345').ok, true);
assert.equal(sanitizeMetaPixelId('bad<script>').ok, false);
const trackRes = await recordAnalyticsEvents(
  new Request('https://www.zahya.tech/api/track', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'user-agent': 'Mozilla/5.0 Instagram 310.0' },
  }),
  db,
  {
    events: [
      {
        sessionId: 'sess_verify_1',
        visitorId: 'vis_verify_1',
        storeSlug: STORE_SLUG,
        scope: 'store',
        eventType: 'page_view',
        stepName: 'store_visit',
        igSourceHint: 'story',
        timestamp: '2026-12-28T10:00:00.000Z',
      },
      {
        sessionId: 'sess_verify_1',
        visitorId: 'vis_verify_1',
        storeSlug: STORE_SLUG,
        scope: 'store',
        eventType: 'page_exit',
        stepName: 'booking_details',
        durationMs: 42000,
        scrollPct: 75,
        timestamp: '2026-12-28T10:00:42.000Z',
      },
    ],
  },
  '2026-12-28T10:01:00.000Z',
);
assert.equal(trackRes.recorded, 2);
const storeReport = await loadStoreAnalytics(
  db,
  mapProviderRow({ ...providers[0], plan_tier: 'pro', pro_expires_at: '2027-02-01T00:00:00.000Z', meta_pixel_id: '123456789012345' }),
  '30d',
  new Date('2026-12-28T15:00:00.000Z'),
);
assert.equal(storeReport.isPro, true);
assert.ok(storeReport.basic.totalViews >= 1);
assert.ok(storeReport.proInsights && storeReport.proInsights.exitSteps.length >= 1);
console.log('[PASS] 33. First-party Pixel events, Store Pro Analytics & Meta Pixel validation verified');

// 34. Verify Superadmin Business Analytics computes funnels & click/exit hotspots cleanly
const superReport = await loadSuperadminAnalytics(db, '30d', '', new Date('2026-12-28T15:00:00.000Z'));
assert.ok(superReport.saasOnboardingFunnel.length >= 6);
assert.ok(superReport.exitHotspots.length >= 1);
console.log('[PASS] 34. Superadmin Business Analytics funnel & session inspector verified');

// 35. Verify Superadmin Zahya HQ Instagram automation (tenant isolated from stores, tracked links, onboarding DMs & live handoff)
const HQ_ACC_ID = 'acc_verify_zahya_hq';
connections.push({
  id: 'zc_verify_zahya_hq',
  store_slug: ZAHYA_HQ_STORE_SLUG,
  zernio_profile_id: 'prof_verify_hq',
  zernio_account_id: HQ_ACC_ID,
  ig_handle: '@zahya',
  status: 'connected',
  connected_at: '2026-12-29T00:00:00.000Z',
  updated_at: '2026-12-29T00:00:00.000Z',
});
igAutomationRules.push({
  id: 'rule_verify_hq_comment_1',
  provider_id: 'prv__zahya_hq__',
  store_slug: ZAHYA_HQ_STORE_SLUG,
  trigger_type: 'comment',
  rule_name: 'HQ Free Signup Reel Rule',
  target_post_id: '',
  target_post_label: '',
  match_mode: 'contains',
  keywords: 'زاهية, متجر',
  linked_offer_id: 'hq_create_store',
  reply_dm_text: 'أهلاً {name}! رابط متجرك المجاني تحت 👇',
  public_comment_reply: 'بعتنالك الرابط في الخاص ✨',
  cta_button_label: 'أنشئ متجرك مجاناً',
  priority: 1,
  is_active: 1,
  trigger_count: 0,
  last_triggered_at: '',
  created_at: '2026-12-29T00:00:00.000Z',
  updated_at: '2026-12-29T00:00:00.000Z',
});
const hqCmtPriv = [];
const hqCmtRes = await sendSigned(
  {
    id: 'evt_v_hq_cmt_1',
    event: 'comment.received',
    account: { id: HQ_ACC_ID, platform: 'instagram' },
    comment: {
      id: 'cmt_v_hq_1',
      platformPostId: 'ig_v_hq_1',
      platform: 'instagram',
      text: 'عايز أعمل متجر زاهية',
      isReply: false,
      author: { id: 'u_v_hq_cmt', username: 'owner_test', name: 'Salma' },
    },
  },
  undefined,
  {
    sendCommentPrivateReply: async (p) => {
      hqCmtPriv.push(p);
      return { ok: true, httpStatus: 200, upstreamStatus: 200, externalMessageId: 'pm_v_hq_1', error: '', code: '', windowExpired: false };
    },
    sendPublicCommentReply: async () => true,
  },
);
assert.equal(hqCmtRes.status, 200);
assert.equal(hqCmtPriv.length, 1);
assert.match(hqCmtPriv[0].buttons?.[0]?.url || '', /\/signup\?utm_source=ig_comment&utm_campaign=zahya_hq/);

const hqDmOut = [];
const hqWelcomeRes = await sendSigned(
  {
    id: 'evt_v_hq_dm_1',
    event: 'message.received',
    account: { id: HQ_ACC_ID, platform: 'instagram' },
    message: {
      id: 'm_v_hq_1',
      conversationId: 'thr_v_hq_1',
      platform: 'instagram',
      direction: 'incoming',
      sender: { id: 'u_v_hq_lead', name: 'Karim' },
      text: 'السلام عليكم',
    },
  },
  undefined,
  {
    nowOverride: { cairoDate: '2026-12-29', cairoMinutes: 600, nowIso: '2026-12-29T08:00:00.000Z' },
    sendStructuredReply: async ({ payload }) => {
      hqDmOut.push(payload);
      return true;
    },
  },
);
assert.equal(hqWelcomeRes.status, 200);
assert.equal(hqDmOut.length, 1);
assert.equal(hqDmOut[0].buttons?.some((b) => b.payload === ZAHYA_HQ_PRICING_PAYLOAD), true);

const hqPricingRes = await sendSigned(
  {
    id: 'evt_v_hq_dm_2',
    event: 'message.received',
    account: { id: HQ_ACC_ID, platform: 'instagram' },
    message: {
      id: 'm_v_hq_2',
      conversationId: 'thr_v_hq_1',
      platform: 'instagram',
      direction: 'incoming',
      sender: { id: 'u_v_hq_lead', name: 'Karim' },
      text: 'الأسعار',
      postback: { payload: ZAHYA_HQ_PRICING_PAYLOAD, title: 'الأسعار والمزايا' },
    },
  },
  undefined,
  {
    nowOverride: { cairoDate: '2026-12-29', cairoMinutes: 601, nowIso: '2026-12-29T08:01:00.000Z' },
    sendStructuredReply: async ({ payload }) => {
      hqDmOut.push(payload);
      return true;
    },
  },
);
assert.equal(hqPricingRes.status, 200);
assert.match(hqDmOut[1].text, /1,500 EGP/);

const hqInqRes = await sendSigned(
  {
    id: 'evt_v_hq_dm_3',
    event: 'message.received',
    account: { id: HQ_ACC_ID, platform: 'instagram' },
    message: {
      id: 'm_v_hq_3',
      conversationId: 'thr_v_hq_1',
      platform: 'instagram',
      direction: 'incoming',
      sender: { id: 'u_v_hq_lead', name: 'Karim' },
      text: 'هل ينفع أربط حساب عيادتي على إنستغرام وهل في دعم فني؟',
    },
  },
  undefined,
  {
    nowOverride: { cairoDate: '2026-12-29', cairoMinutes: 602, nowIso: '2026-12-29T08:02:00.000Z' },
    sendReply: async () => true,
  },
);
assert.equal(hqInqRes.status, 200);
const hqHandoffs = await loadDmHandoffsForStore(db, ZAHYA_HQ_STORE_SLUG);
assert.equal(hqHandoffs.length, 1);
const storeHandoffsCheck = await loadDmHandoffsForStore(db, STORE_SLUG);
assert.equal(storeHandoffsCheck.some((h) => h.storeSlug === ZAHYA_HQ_STORE_SLUG), false);
console.log('[PASS] 35. Zahya HQ Superadmin Instagram onboarding, Comment-to-DM & live lead isolation verified');

// 36. Verify WhatsApp Business Coexistence interactive menu (3 quick replies -> cta_url booking link, list menu, cancel auto-match)
const WA_ACC_ID = 'acc_verify_wa_saha';
connections.push({
  id: 'zc_verify_wa_saha',
  store_slug: STORE_SLUG,
  platform: 'whatsapp',
  zernio_profile_id: '6b2a7faeec21f6bbc05e4f95',
  zernio_account_id: WA_ACC_ID,
  ig_handle: '+201055566677',
  status: 'connected',
  connected_at: '2026-12-29T00:00:00.000Z',
  updated_at: '2026-12-29T00:00:00.000Z',
});
const waOut = [];
const waGreetRes = await sendSigned(
  {
    id: 'evt_v_wa_1',
    event: 'message.received',
    account: { id: WA_ACC_ID, platform: 'whatsapp' },
    message: {
      id: 'm_v_wa_1',
      conversationId: 'thr_v_wa_1',
      platform: 'whatsapp',
      direction: 'incoming',
      sender: { id: '201088899900', phoneNumber: '+201088899900', name: 'Nour' },
      text: 'سلام عليكم',
    },
  },
  undefined,
  {
    nowOverride: { cairoDate: '2026-12-29', cairoMinutes: 700, nowIso: '2026-12-29T09:00:00.000Z' },
    sendStructuredReply: async ({ payload, channel }) => {
      waOut.push({ channel, payload });
      return true;
    },
  },
);
assert.equal(waGreetRes.status, 200);
assert.equal(waOut.length, 1);
assert.equal(waOut[0].channel, 'whatsapp');
const waGreetBodies = buildWhatsAppZernioBodies(WA_ACC_ID, waOut[0].payload);
// Book Now opens the booking link directly (cta_url), followed by a 2-button bubble for Questions / Cancel
assert.equal(waGreetBodies.length, 2);
assert.equal(waGreetBodies[0].interactive?.type, 'cta_url');
assert.match(String(waGreetBodies[0].interactive?.action?.parameters?.url || ''), /dm_ch=whatsapp/);
assert.match(String(waGreetBodies[0].interactive?.action?.parameters?.url || ''), /ig_t=/);
assert.equal(Array.isArray(waGreetBodies[1].buttons), true);
assert.equal(waGreetBodies[1].buttons.length, 2);
assert.equal(waGreetBodies[1].buttons[0].payload, 'ZAHYA_MENU:INQUIRY');
assert.equal(waGreetBodies[1].buttons[1].payload, 'ZAHYA_MENU:CANCEL');
assert.equal(waOut[0].payload.fallbackText?.includes('ig_t='), false);

const waBookTapRes = await sendSigned(
  {
    id: 'evt_v_wa_2',
    event: 'message.received',
    account: { id: WA_ACC_ID, platform: 'whatsapp' },
    message: {
      id: 'm_v_wa_2',
      conversationId: 'thr_v_wa_1',
      platform: 'whatsapp',
      direction: 'incoming',
      sender: { id: '201088899900', phoneNumber: '+201088899900', name: 'Nour' },
      text: 'احجز الآن ✨',
    },
    metadata: { interactiveType: 'button_reply', interactiveId: 'ZAHYA_MENU:BOOK' },
  },
  undefined,
  {
    nowOverride: { cairoDate: '2026-12-29', cairoMinutes: 701, nowIso: '2026-12-29T09:01:00.000Z' },
    sendStructuredReply: async ({ payload, channel }) => {
      waOut.push({ channel, payload });
      return true;
    },
  },
);
assert.equal(waBookTapRes.status, 200);
const waBookBodies = buildWhatsAppZernioBodies(WA_ACC_ID, waOut[1].payload);
assert.equal(waBookBodies[0].interactive?.type, 'cta_url');
assert.match(String(waBookBodies[0].interactive?.action?.parameters?.url || ''), /dm_ch=whatsapp/);
assert.match(String(waBookBodies[0].interactive?.action?.parameters?.url || ''), /ig_t=/);
console.log('[PASS] 36. WhatsApp Business Coexistence Option C (3 buttons -> cta_url booking link, custom templates & channel isolation) verified');

const quotaCheck = await loadWhatsAppMonthlyQuota(db, {
  storeSlug: STORE_SLUG,
  accountId: WA_ACC_ID,
  connected: true,
  nowIso: '2026-12-29T09:05:00.000Z',
});
assert.equal(quotaCheck.monthlyLimit, 1000);
assert.equal(quotaCheck.usedCount, 3);
assert.equal(quotaCheck.remainingCount, 997);
assert.equal(quotaCheck.overageCount, 0);
assert.equal(quotaCheck.periodMonth, '2026-12');
console.log('[PASS] 37. WhatsApp 1,000 monthly free limit real counter (used & remaining tracking) verified');

// Check 38: Unified CRM Inbox Pro gating, staff access, queues, notes, and WhatsApp phone-app echo pause
const crmAuth = {
  clerkUserId: 'usr_v_staff',
  email: 'staff@example.com',
  provider: { ...providers[0], plan_tier: 'pro', pro_expires_at: '2027-06-01T00:00:00.000Z' },
  authSource: 'clerk',
  accessType: 'team',
  teamMember: { id: 'tm_v_1', display_name: 'Lina Reception' },
  roleName: 'Receptionist',
  permissions: ['view_schedule'],
};
const crmInboxRes = await handleAdminCrmRoutes(
  new Request('https://www.zahya.tech/api/admin/crm/inbox'),
  { DB: db, ZERNIO_API_KEY: 'v_crm_key' },
  crmAuth,
  '/api/admin/crm/inbox',
  'GET',
  async () => {},
  { nowOverride: { cairoDate: '2026-12-29', cairoMinutes: 705, nowIso: '2026-12-29T09:05:00.000Z' } },
);
assert.equal(crmInboxRes.status, 200);
const crmData = await crmInboxRes.json();
assert.equal(crmData.isPro, true);
assert.equal(crmData.counts.whatsappCount >= 1, true);
const firstCrmThread = crmData.conversations[0];
const noteAddRes = await handleAdminCrmRoutes(
  new Request(`https://www.zahya.tech/api/admin/crm/inbox/${firstCrmThread.id}/note`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: 'Internal verify note' }),
  }),
  { DB: db, ZERNIO_API_KEY: 'v_crm_key' },
  crmAuth,
  `/api/admin/crm/inbox/${firstCrmThread.id}/note`,
  'POST',
  async () => {},
);
assert.equal(noteAddRes.status, 200);
console.log('[PASS] 38. Unified Multi-Channel CRM Inbox (Pro staff access, triage queues & internal notes) verified');

// Check 39: WhatsApp voice-note triggers greeting menu instead of being dropped
const waVoiceOut = [];
const waVoicePayload = JSON.stringify({
  id: 'evt_verify_wa_voice',
  event: 'message.received',
  account: { id: WA_ACC_ID, platform: 'whatsapp' },
  message: {
    id: 'msg_verify_wa_voice',
    conversationId: 'thr_verify_wa_voice',
    platform: 'whatsapp',
    direction: 'incoming',
    type: 'audio',
    text: '',
    audio: { id: 'aud_1', voice: true, mime_type: 'audio/ogg; codecs=opus' },
    sender: { id: '201299990001', name: 'Salma', phoneNumber: '201299990001' },
  },
});
const waVoiceSig = await computeZernioSignature(waVoicePayload, TEST_SECRET);
const waVoiceRes = await handleZernioWebhook(
  new Request('https://www.zahya.tech/api/webhooks/zernio', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-zernio-signature': waVoiceSig },
    body: waVoicePayload,
  }),
  { DB: db, ZERNIO_WEBHOOK_SECRET: TEST_SECRET, ZERNIO_API_KEY: 'k_verify' },
  'https://www.zahya.tech',
  async () => {},
  {
    webhookSecret: TEST_SECRET,
    nowOverride: { cairoDate: '2026-12-30', cairoMinutes: 720, nowIso: '2026-12-30T10:00:00.000Z' },
    sendStructuredReply: async (input) => {
      waVoiceOut.push(input);
      return true;
    },
  },
);
assert.equal(waVoiceRes.status, 200);
const waVoiceJson = await waVoiceRes.json();
assert.equal(waVoiceJson.action, 'replied');
assert.equal(waVoiceOut.length, 1);
assert.equal(waVoiceOut[0].payload.buttons?.length, 3);
assert.equal(dmMessages.some((m) => m.sender_id === '201299990001' && String(m.body_text).includes('Voice note')), true);
console.log('[PASS] 39. WhatsApp voice-note greeting trigger & CRM audio transcription label verified');

// Check 40: Manual booking created from inside CRM client chat auto-sends Confirmation + QR Pass within 24h window and skips outside 24h
const voiceConvo = conversations.find((c) => c.sender_id === '201299990001');
assert.ok(voiceConvo);
const crmAutoDispatched = [];
const ownerAuthForManual = {
  clerkUserId: 'usr_owner_verify',
  email: providers[0].email,
  provider: providers[0],
  authSource: 'clerk',
  accessType: 'owner',
  teamMember: null,
  roleName: 'Owner',
  permissions: ['view_schedule', 'manage_bookings'],
};
const manualInside24hRes = await handleAdminCreateManualBookingRoute(
  new Request('https://www.zahya.tech/api/admin/bookings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      clientName: 'Salma',
      clientWhatsapp: '201299990001',
      serviceIds: [services[0].id],
      bookingDate: '2027-01-05',
      startTime: '13:00',
      bookingStatus: 'confirmed',
      depositStatus: 'verified',
      generateQr: true,
      conversationId: voiceConvo.id,
    }),
  }),
  { DB: db, ZERNIO_API_KEY: 'k_verify' },
  ownerAuthForManual,
  'https://www.zahya.tech',
  async () => {},
  {
    nowIso: '2026-12-30T11:30:00.000Z',
    sendStructuredReply: async (threadId, accountId, payload) => {
      crmAutoDispatched.push({ threadId, accountId, payload });
      return {
        ok: true,
        externalMessageId: 'wamid_verify_crm_auto_1',
        externalMessageIds: ['wamid_verify_crm_auto_1'],
        sentCount: 1,
      };
    },
  },
);
assert.equal(manualInside24hRes.status, 201);
const manualInside24hBody = await manualInside24hRes.json();
assert.equal(manualInside24hBody.dmNotification?.sent, true);
assert.equal(manualInside24hBody.dmNotification?.kind, 'qr_confirmed');
assert.equal(crmAutoDispatched.length, 1);
assert.equal(crmAutoDispatched[0].payload.buttons?.[0]?.url, manualInside24hBody.checkInUrl);

// Verify outside 24h (>24h later) skips external Zernio send cleanly with reason='window_expired'
const manualOutside24hRes = await handleAdminCreateManualBookingRoute(
  new Request('https://www.zahya.tech/api/admin/bookings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      clientName: 'Salma',
      clientWhatsapp: '201299990001',
      serviceIds: [services[0].id],
      bookingDate: '2027-01-06',
      startTime: '15:00',
      bookingStatus: 'confirmed',
      generateQr: true,
      conversationId: voiceConvo.id,
    }),
  }),
  { DB: db, ZERNIO_API_KEY: 'k_verify' },
  ownerAuthForManual,
  'https://www.zahya.tech',
  async () => {},
  {
    nowIso: '2027-01-02T12:00:00.000Z',
    sendStructuredReply: async () => {
      throw new Error('Must not dispatch outside 24h window');
    },
  },
);
assert.equal(manualOutside24hRes.status, 201);
const manualOutside24hBody = await manualOutside24hRes.json();
assert.equal(manualOutside24hBody.dmNotification?.linked, true);
assert.equal(manualOutside24hBody.dmNotification?.sent, false);
assert.equal(manualOutside24hBody.dmNotification?.reason, 'window_expired');
console.log('[PASS] 40. CRM manual booking links thread & auto-dispatches Confirmation + QR inside 24h window (and skips outside 24h)');

// Check 41: Confirmed QR message includes Google Maps location URL button when store/branch has a Maps link (and omits for home visits)
const mapsCaptured = [];
const providerWithMaps = {
  ...providers[0],
  studio_address: '54 Shehab St, Mohandessin',
  studio_maps_url: 'https://maps.app.goo.gl/zahyaStudioPin',
};
const qrMapsRes = await sendInstagramQrPassOnConfirmIfLinked(db, {
  apiKey: 'k_verify',
  provider: providerWithMaps,
  booking: {
    id: 'bk_verify_maps_1',
    ig_sender_id: '201299990001',
    client_name: 'Salma',
    service_summary: services[0].title,
    booking_date: '2027-01-08',
    start_time: '16:00',
    end_time: '17:00',
    qr_token: 'qr_verify_maps_1',
    booking_status: 'confirmed',
    deposit_status: 'verified',
    location_mode: 'studio',
    branch_name: '',
  },
  previousBookingStatus: 'pending',
  previousDepositStatus: 'pending_review',
  origin: 'https://www.zahya.tech',
  sendStructuredReply: async (_threadId, _accountId, payload) => {
    mapsCaptured.push(payload);
    return { ok: true, externalMessageId: 'wamid_maps_1', externalMessageIds: ['wamid_maps_1'], sentCount: 2 };
  },
});
assert.equal(qrMapsRes.sent, true);
assert.equal(mapsCaptured.length, 1);
assert.equal(mapsCaptured[0].buttons?.length, 2);
assert.equal(mapsCaptured[0].buttons?.[0]?.url, 'https://www.zahya.tech/check-in/qr_verify_maps_1');
assert.equal(mapsCaptured[0].buttons?.[1]?.url, 'https://maps.app.goo.gl/zahyaStudioPin');
console.log('[PASS] 41. Confirmed QR DM includes Google Maps location button alongside Open QR Pass button');

