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
  sanitizeParsedAiExtraction,
} from '../src/worker/dmBookingBot.ts';
import { computeZernioSignature, handleZernioWebhook } from '../src/worker/zernio.ts';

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
const bookings = [];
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
  if (/^\w+$/.test(e) && currentRow && e in currentRow) return currentRow[e];
  return consumed[0];
}

const db = {
  prepare(sql) {
    const norm = sql.replace(/\s+/g, ' ').trim();
    return {
      bind(...params) {
        return {
          async first() {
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
              return (
                connections.find(
                  (c) =>
                    c.zernio_profile_id === params[0] &&
                    (!norm.includes("status != 'disconnected'") || c.status !== 'disconnected'),
                ) ?? null
              );
            }
            if (norm.includes('FROM providers WHERE slug = ?')) {
              return providers.find((p) => p.slug === params[0]) ?? null;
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
            if (norm.includes('FROM bookings WHERE id = ? AND provider_id = ?')) {
              return bookings.find((b) => b.id === params[0] && b.provider_id === params[1]) ?? null;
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
            if (norm.includes("FROM zernio_connections WHERE store_slug != ? AND status != 'disconnected'")) {
              return { results: connections.filter((c) => c.store_slug !== params[0] && c.status !== 'disconnected') };
            }
            if (norm.includes('FROM dm_message_templates')) {
              return { results: [] };
            }
            if (norm.includes('FROM services WHERE provider_id = ?')) {
              return { results: services.filter((s) => s.provider_id === params[0] && s.is_active === 1) };
            }
            if (norm.includes('FROM bookings WHERE provider_id = ? AND booking_date = ?')) {
              return {
                results: bookings.filter(
                  (b) => b.provider_id === params[0] && b.booking_date === params[1] && b.booking_status !== 'cancelled',
                ),
              };
            }
            return { results: [] };
          },
          async run() {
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
                tableName === 'dm_conversations' ? conversations : tableName === 'bookings' ? bookings : null;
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
            if (updateMatch && updateMatch[1] === 'dm_conversations') {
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
                return () => true;
              });
              for (const row of conversations) {
                if (wherePredicates.every((fn) => fn(row))) {
                  for (const { col, expr, consumed } of parsedAssigns) {
                    row[col] = evalSimpleSqlExpr(expr, consumed, row);
                  }
                }
              }
            }
            return { success: true, meta: { changes: 1 } };
          },
        };
      },
    };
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

// 8. Transliterated weekday ("ودنسدي") + 2pm prompts exact deposit & payment handles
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
assert.equal(outboundReplies.length, 3);
assert.match(outboundReplies[2].message, /2026-12-23/);
assert.match(outboundReplies[2].message, /14:00/);
assert.match(outboundReplies[2].message, /200 EGP/);
assert.match(outboundReplies[2].message, /saha@instapay/);
console.log('[PASS] 8. Transliterated "ودنسدي" + 2pm resolved 2026-12-23 14:00 & included deposit handles');

// 9. Greeting "هلا" produces single numbered Arabic menu without leaking dates or other store
const arGreetRes = await sendSigned({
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
});
assert.equal(arGreetRes.status, 200);
assert.equal(outboundReplies.length, 4);
assert.match(outboundReplies[3].message, /1\. Silk Press & Waves/);
assert.equal(outboundReplies[3].message.includes('2026-12-22'), false);
console.log('[PASS] 9. Greeting "هلا" sent single numbered Arabic menu cleanly');

// 10. All 18+ services emit <=900-char chunks with aligned 1..18 selection
for (let i = 2; i <= 18; i++) {
  services.push({
    ...services[0],
    id: `svc_extra_${i}`,
    title: `Long Piercing & Styling Package Option #${i}`,
    sort_order: i - 1,
  });
}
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
    text: 'hello',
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

// 11. Complete booking on thread_1 then verify gratitude keeps state='booked' without restarting service menu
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
