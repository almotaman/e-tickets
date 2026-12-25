import assert from 'node:assert/strict';
import test from 'node:test';
import {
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
  DEFAULT_DM_INTENT_MODEL,
  buildDmDepositSummary,
  extractDmIntentWithAi,
  matchServicesByHint,
  resolveDateHintToYmd,
  resolveTimeHintToHHMM,
  sanitizeParsedAiExtraction,
  type DmAiParseMeta,
  type DmConversationRow,
} from './dmBookingBot.ts';
import {
  handleAdminProUpgradeRoutes,
  handleSuperadminProRoutes,
  loadAllProUpgradeRequests,
} from './proPlanWorker.ts';
import type { ProviderRow, ServiceRow } from './db.ts';
import {
  classifyZernioSendFailure,
  computeZernioSignature,
  handleAdminDmHandoffRoutes,
  handleAdminDmTemplateRoutes,
  handleMerchantZernioRoutes,
  handleZernioWebhook,
  loadDmHandoffsForStore,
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
}) {
  const providers = [...seed.providers];
  const services = [...seed.services];
  const connections: ZernioConnectionRow[] = [...(seed.connections ?? [])];
  const conversations: DmConversationRow[] = [];
  const webhookEvents = new Map<string, { event_id: string; event_type: string; received_at: string }>();
  const turnLeases = new Map<
    string,
    { lease_key: string; inbound_message_id: string; expires_at: string; pending_text?: string; pending_message_id?: string }
  >();
  const messageTemplates: Array<Record<string, unknown>> = [];
  const dmMessages: Array<Record<string, unknown>> = [];
  const bookings: Array<Record<string, unknown>> = [];
  const platformBillingSettings: Array<Record<string, unknown>> = [];
  const proUpgradeRequests: Array<Record<string, unknown>> = [];

  function findTable(name: string): Array<Record<string, unknown>> | null {
    if (name === 'providers') return providers as unknown as Array<Record<string, unknown>>;
    if (name === 'zernio_connections') return connections as unknown as Array<Record<string, unknown>>;
    if (name === 'dm_conversations') return conversations as unknown as Array<Record<string, unknown>>;
    if (name === 'dm_message_templates') return messageTemplates;
    if (name === 'dm_messages') return dmMessages;
    if (name === 'bookings') return bookings;
    if (name === 'platform_billing_settings') return platformBillingSettings;
    if (name === 'pro_upgrade_requests') return proUpgradeRequests;
    return null;
  }

  const db = {
    prepare(sql: string) {
      const norm = sql.replace(/\s+/g, ' ').trim();
      const makeRunner = (params: unknown[]) => ({
            async first<T>() {
              if (norm.includes('FROM zernio_connections WHERE store_slug = ?')) {
                const matching = connections
                  .filter((c) => c.store_slug === params[0])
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
                return (
                  connections.find((c) => {
                    if (c.zernio_profile_id !== params[0]) return false;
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
              if (norm.includes("FROM platform_billing_settings WHERE id = 'default'")) {
                return (platformBillingSettings[0] ?? null) as unknown as T;
              }
              if (norm.includes('FROM pro_upgrade_requests WHERE id = ?')) {
                return (proUpgradeRequests.find((r) => r.id === params[0]) ?? null) as unknown as T;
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
              if (norm.includes('FROM bookings WHERE id = ? AND provider_id = ?')) {
                return (bookings.find((b) => b.id === params[0] && b.provider_id === params[1]) ?? null) as unknown as T;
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
              if (norm.includes('FROM dm_conversations WHERE store_slug = ? AND handoff_paused = 1')) {
                return {
                  results: conversations.filter(
                    (c) => c.store_slug === params[0] && c.handoff_paused === 1,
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
  } as unknown as D1Database;

  return {
    db,
    providers,
    connections,
    conversations,
    bookings,
    webhookEvents,
    turnLeases,
    messageTemplates,
    dmMessages,
    platformBillingSettings,
    proUpgradeRequests,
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

  // 2. Time selection "2pm" -> asks confirmation with exact total & deposit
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
  assert.match(replies[1].message, /800 EGP/);

  // 3. Confirmation -> inserts real booking & replies with check-in pass URL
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
  assert.equal(replies.length, 3);
  assert.match(replies[2].message, /https:\/\/www\.zahya\.tech\/check-in\/qr_/);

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
  assert.equal(replies.length, 4);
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
  assert.equal(replies.length, 4);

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
  assert.match(replies[0].message, /2026-12-23/);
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
  assert.match(replies[1].message, /2026-12-24/);
  assert.match(replies[1].message, /200 EGP/);
  assert.match(replies[1].message, /saha@instapay/);
  assert.equal(replies[1].message.toLowerCase().includes('0 egp unpaid'), false);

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
  assert.equal(replies.length, 1);

  // 2. Choose service + date + time -> awaiting_confirm (deposits & handles shown)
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
  assert.equal(replies.length, 2);
  assert.match(replies[1].message, /200 EGP/);
  assert.match(replies[1].message, /Vodafone Cash: 01280249587/);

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
  assert.equal(replies.length, 2);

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
  assert.equal(replies.length, 3);
  assert.match(replies[2].message, /200 EGP/);
  assert.match(replies[2].message, /saha@instapay/);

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

  // 3. Step 1 Greeting "هلا" -> ONE numbered Arabic menu from rashma_piercings (zero stale dates, zero MELANIN)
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
  assert.match(replies[0].message, /rashma_piercings/);
  assert.match(replies[0].message, /1\. industrail/);
  assert.match(replies[0].message, /2\. flat/);
  assert.equal(replies[0].message.includes('MELANIN'), false);
  assert.equal(replies[0].message.includes('2026-12-22'), false);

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
  assert.equal(replies.length, 2);
  assert.match(replies[1].message, /industrail/);
  assert.match(replies[1].message, /الأربعاء · 23 ديسمبر/);
  assert.equal(replies[1].message.includes('2026-12-23'), false);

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
  assert.equal(replies.length, 3);
  assert.match(replies[2].message, /2026-12-23/);
  assert.match(replies[2].message, /10:00/);

  // 6. Step 4 Time "٢ العصر" -> Arabic pre-confirmation with exact deposit (20% of 700 = 140 EGP) + handle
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
  assert.equal(replies.length, 4);
  assert.match(replies[3].message, /14:00/);
  assert.match(replies[3].message, /140 EGP/);
  assert.match(replies[3].message, /rashma@instapay/);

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
  assert.equal(replies.length, 5);
  assert.match(replies[4].message, /https:\/\/www\.zahya\.tech\/check-in\/qr_/);
  assert.match(replies[4].message, /140 EGP/);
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
  assert.match(replies[1].message, /^أهلاً Huda في MELANIN!/);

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
  assert.match(replies[2].message, /^أهلاً Huda في rashma_piercings!/);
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

  // 1. Greeting sends ALL 26 services chunked into <=900-char outbound DMs
  await sendDm('m_chunk_1', 'هلا');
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

  // Page 1 shows 1..8 cleanly
  await sendPagedDm('m_p_1', 'هلا');
  assert.equal(replies.length, 1);
  assert.ok(replies[0].message.length <= 900);
  assert.match(replies[0].message, /1\. Service #1/);
  assert.match(replies[0].message, /8\. Service #8/);
  assert.equal(replies[0].message.includes('9. Service #9'), false);
  assert.match(replies[0].message, /التالي/);

  // "التالي" -> Page 2 shows 9..15
  await sendPagedDm('m_p_2', 'التالي');
  assert.equal(replies.length, 2);
  assert.ok(replies[1].message.length <= 900);
  assert.match(replies[1].message, /9\. Service #9/);
  assert.match(replies[1].message, /15\. Service #15/);

  // Pick "15" -> selects Service #15
  await sendPagedDm('m_p_3', '15');
  assert.equal(replies.length, 3);
  assert.match(replies[2].message, /Service #15/);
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

  // Complete a booking: pick service -> pick date/time -> yes
  await postDm('m_c_1', 'Silk Press & Waves', '2026-12-22T08:00:00.000Z');
  await postDm('m_c_2', 'Thursday', '2026-12-22T08:00:10.000Z');
  await postDm('m_c_3', '10:00', '2026-12-22T08:00:20.000Z');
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

  // 1. Greeting menu: clean 2-line format without (0 EGP, 60 د) or orphan parens
  await sendAr('m_z_1', 'هلا', '2026-12-22T08:00:00.000Z');
  const menuMsg = replies[0].message;
  assert.equal(/\b0\s*(EGP|SDG)\b/.test(menuMsg), false);
  assert.equal(menuMsg.includes('(0 EGP'), false);
  assert.equal(menuMsg.includes('60 د)'), false);
  assert.match(menuMsg, /1\. industrail piercing luxury package\n• 60 دقيقة/);
  assert.match(menuMsg, /2\. Lobe Pair\n• 700 EGP · 60 دقيقة/);

  // 2. Selecting "1" maps to D1 service #1 even though menu lines do not contain parens
  await sendAr('m_z_2', '1', '2026-12-22T08:00:10.000Z');
  assert.match(replies[1].message, /industrail piercing luxury package/);
  assert.equal(/\b0\s*(EGP|SDG)\b/.test(replies[1].message), false);

  // 3. Picking date & time leads to clean stacked confirm_booking lines (Arabic labels separate from LTR/numeric values)
  await sendAr('m_z_3', 'ودنسدي الساعة 14:00', '2026-12-22T08:00:20.000Z');
  const confirmMsg = replies[2].message;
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
  assert.equal(outbound.length, queries.length);
  for (const reply of outbound) {
    assert.match(reply.message, /industrail/);
    assert.match(reply.message, /700/);
    assert.match(reply.message, /helix/);
    assert.match(reply.message, /450/);
  }
  assert.equal(conversations.every((c) => c.handoff_paused === 0), true);

  // Even an unusual phrasing that falls through to AI returning intent:'question' must reply with prices, not handoff
  const fallbackRes = await postDm('unusual_q', 'could you tell me about pricing plz?', '2026-12-25T10:05:00.000Z');
  const fallbackJson = (await fallbackRes.json()) as { action?: string; handoffPaused?: boolean };
  assert.equal(fallbackJson.action, 'replied');
  assert.equal(fallbackJson.handoffPaused ?? false, false);
  assert.match(outbound[outbound.length - 1].message, /industrail/);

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
