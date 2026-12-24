import {
  DM_TEMPLATE_KEYS,
  DM_TEMPLATE_SPECS,
  formatDmBookingTimeLabel,
  formatDmOpenDatesBlock,
  formatDmPaymentHandlesBlock,
  formatDmServiceMenuItem,
  formatDmSlotsBlock,
  formatDmTotalPrice,
  getTokenChipSpecs,
  isValidDmTemplateKey,
  isValidDmTemplateLang,
  validateAndSanitizeDmTemplate,
} from '../shared/dmTemplates.ts';
import { computeMultiServiceQuote, formatCurrency } from '../shared/pricing.ts';
import { PRO_PLAN_PRICE_EGP, isProviderProActive } from '../shared/proPlan.ts';
import type {
  DmHandoffThread,
  DmTemplateDescriptor,
  DmTemplatePreviewContext,
  DmTemplatesApiResponse,
  DmThreadMessage,
  InstagramConnectionStatus,
} from '../shared/types.ts';
import type { AuthedProviderResult } from './clerkAuth.ts';
import { hasStorePermission } from './clerkAuth.ts';
import { mapProviderRow, mapServiceRow, type ProviderRow, type ServiceRow } from './db.ts';
import {
  processIncomingDmBooking,
  recordDmMessage,
  splitTextToMaxChars,
  type DmBotOutcome,
  type DmConversationRow,
} from './dmBookingBot.ts';
import type { WorkersAiBinding } from './receiptVision.ts';

const ZERNIO_API_BASE = 'https://zernio.com/api/v1';
const TURN_LEASE_TTL_MS = 25_000;

export interface ZernioEnv {
  DB: D1Database;
  AI?: WorkersAiBinding;
  DM_INTENT_MODEL?: string;
  ZERNIO_API_KEY?: string;
  ZERNIO_WEBHOOK_SECRET?: string;
}

export interface ZernioConnectionRow {
  id: string;
  store_slug: string;
  zernio_profile_id: string;
  zernio_account_id: string | null;
  ig_handle: string;
  status: string;
  connected_at: string;
  updated_at: string;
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

function hexToBytes(hex: string): Uint8Array | null {
  const clean = hex.trim().replace(/^sha256=/i, '');
  if (!clean || clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) return null;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  let diff = a.length ^ b.length;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const ba = i < a.length ? a[i] : 0;
    const bb = i < b.length ? b[i] : 0;
    diff |= ba ^ bb;
  }
  return diff === 0;
}

export async function computeZernioSignature(rawBody: Uint8Array | string, secret: string): Promise<string> {
  const keyBytes = new TextEncoder().encode(secret);
  const bodyBytes = typeof rawBody === 'string' ? new TextEncoder().encode(rawBody) : rawBody;
  const keyBuffer = keyBytes.buffer.slice(keyBytes.byteOffset, keyBytes.byteOffset + keyBytes.byteLength) as ArrayBuffer;
  const bodyBuffer = bodyBytes.buffer.slice(bodyBytes.byteOffset, bodyBytes.byteOffset + bodyBytes.byteLength) as ArrayBuffer;
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyBuffer,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sigBuf = await crypto.subtle.sign('HMAC', cryptoKey, bodyBuffer);
  return bytesToHex(new Uint8Array(sigBuf));
}

export async function verifyZernioSignature(
  rawBody: Uint8Array,
  signatureHeader: string | null,
  secret: string,
): Promise<boolean> {
  const providedBytes = signatureHeader ? hexToBytes(signatureHeader) : null;
  if (!providedBytes) return false;
  const expectedHex = await computeZernioSignature(rawBody, secret);
  const expectedBytes = hexToBytes(expectedHex);
  if (!expectedBytes) return false;
  return timingSafeEqualBytes(providedBytes, expectedBytes);
}

async function zernioFetchJson(
  apiKey: string,
  path: string,
  init: RequestInit = {},
): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  const res = await fetch(`${ZERNIO_API_BASE}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, status: res.status, data };
}

export interface ZernioSendResult {
  ok: boolean;
  httpStatus: number;
  upstreamStatus: number;
  externalMessageId: string;
  error: string;
  code: string;
  windowExpired: boolean;
}

export interface HandoffRouteDeps {
  sendReplyDetailed?: (input: {
    apiKey: string;
    conversationId: string;
    accountId: string;
    recipientId: string;
    message: string;
  }) => Promise<ZernioSendResult>;
  nowOverride?: { nowIso: string };
  onOutboundLog?: (entry: Record<string, unknown>) => void;
}

function extractZernioErrorMessage(data: Record<string, unknown>): string {
  const errObj =
    data.error && typeof data.error === 'object' && !Array.isArray(data.error)
      ? (data.error as Record<string, unknown>)
      : null;
  const candidates = [
    data.message,
    typeof data.error === 'string' ? data.error : null,
    errObj?.error_user_msg,
    errObj?.message,
    data.details,
    data.reason,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) return c.trim().slice(0, 260);
  }
  return '';
}

function isInstagramWindowExpiredError(status: number, rawMessage: string, data: Record<string, unknown>): boolean {
  const errObj =
    data.error && typeof data.error === 'object' && !Array.isArray(data.error)
      ? (data.error as Record<string, unknown>)
      : null;
  const code = Number(data.code ?? errObj?.code ?? 0);
  const subcode = Number(data.error_subcode ?? data.subcode ?? errObj?.error_subcode ?? 0);
  if (code === 10 || subcode === 2018278) return true;
  if (status !== 400 && status !== 403 && status !== 422) return false;
  return /outside\s*(?:the\s*)?allowed\s*window|24[\s-]?h(?:our)?\s*(?:messaging\s*)?window|window\s*(?:has\s*)?expired|standard\s*messaging\s*window|cannot\s+message\s+(?:this\s+)?user|messaging\s+window/i.test(
    rawMessage,
  );
}

export function classifyZernioSendFailure(
  status: number,
  data: Record<string, unknown>,
): Pick<ZernioSendResult, 'httpStatus' | 'error' | 'code' | 'windowExpired'> {
  const detail = extractZernioErrorMessage(data);
  if (isInstagramWindowExpiredError(status, detail, data)) {
    return {
      httpStatus: 422,
      code: 'messaging_window_expired',
      windowExpired: true,
      error:
        "Instagram's 24-hour messaging window has expired for this conversation. Wait for the client to send a new DM or reply directly inside Instagram.",
    };
  }
  if (status === 404) {
    return {
      httpStatus: 404,
      code: 'thread_not_found',
      windowExpired: false,
      error: detail || 'Instagram could not find this DM conversation thread anymore.',
    };
  }
  if (status === 401 || status === 403) {
    return {
      httpStatus: 502,
      code: 'zernio_auth_error',
      windowExpired: false,
      error: detail
        ? `Instagram authorization error: ${detail}. Reconnect Instagram in Settings if this continues.`
        : 'Instagram authorization failed. Reconnect Instagram in Settings.',
    };
  }
  if (status === 429) {
    return {
      httpStatus: 429,
      code: 'rate_limited',
      windowExpired: false,
      error: 'Instagram rate limit reached. Please wait a moment and try sending again.',
    };
  }
  if (status >= 400 && status < 500) {
    return {
      httpStatus: 422,
      code: 'zernio_rejected',
      windowExpired: false,
      error: detail ? `Instagram rejected DM: ${detail}` : `Instagram rejected this DM (HTTP ${status}).`,
    };
  }
  return {
    httpStatus: 502,
    code: 'zernio_upstream_error',
    windowExpired: false,
    error: detail
      ? `Instagram messaging gateway error (${status}): ${detail}`
      : `Instagram messaging gateway failed (HTTP ${status || 502}).`,
  };
}

export async function sendZernioReplyDetailed(
  apiKey: string,
  conversationId: string,
  accountId: string,
  message: string,
): Promise<ZernioSendResult> {
  let res: { ok: boolean; status: number; data: Record<string, unknown> };
  try {
    res = await zernioFetchJson(
      apiKey,
      `/inbox/conversations/${encodeURIComponent(conversationId)}/messages`,
      {
        method: 'POST',
        body: JSON.stringify({ accountId, message }),
      },
    );
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Network failure';
    console.error(
      JSON.stringify({
        level: 'error',
        event: 'zernio_send_reply_network_error',
        accountId,
        conversationId,
        error: errMsg,
      }),
    );
    return {
      ok: false,
      httpStatus: 502,
      upstreamStatus: 0,
      externalMessageId: '',
      error: 'Could not reach Instagram messaging gateway (Zernio). Please try again.',
      code: 'zernio_network_error',
      windowExpired: false,
    };
  }

  if (!res.ok) {
    const classified = classifyZernioSendFailure(res.status, res.data);
    console.error(
      JSON.stringify({
        level: 'error',
        event: 'zernio_send_reply_failed',
        status: res.status,
        code: classified.code,
        accountId,
        conversationId,
        length: message.length,
        error: extractZernioErrorMessage(res.data) || null,
      }),
    );
    return {
      ok: false,
      httpStatus: classified.httpStatus,
      upstreamStatus: res.status,
      externalMessageId: '',
      error: classified.error,
      code: classified.code,
      windowExpired: classified.windowExpired,
    };
  }

  const msgObj =
    res.data.message && typeof res.data.message === 'object' && !Array.isArray(res.data.message)
      ? (res.data.message as Record<string, unknown>)
      : res.data.data && typeof res.data.data === 'object' && !Array.isArray(res.data.data)
        ? (res.data.data as Record<string, unknown>)
        : null;
  const externalMessageId = String(
    msgObj?.id ?? msgObj?._id ?? res.data.id ?? res.data._id ?? res.data.messageId ?? '',
  ).trim();

  return {
    ok: true,
    httpStatus: 200,
    upstreamStatus: res.status,
    externalMessageId,
    error: '',
    code: '',
    windowExpired: false,
  };
}

export async function sendZernioReply(
  apiKey: string,
  conversationId: string,
  accountId: string,
  message: string,
): Promise<boolean> {
  const res = await sendZernioReplyDetailed(apiKey, conversationId, accountId, message);
  return res.ok;
}

function normalizeHandle(raw: string): string {
  const trimmed = raw.trim().replace(/^@+/, '');
  return trimmed ? `@${trimmed.toLowerCase()}` : '';
}

function mapConnectionStatus(row: ZernioConnectionRow | null): InstagramConnectionStatus {
  if (!row || row.status === 'disconnected') {
    return {
      connected: false,
      status: row?.status === 'disconnected' ? 'disconnected' : 'not_connected',
      igHandle: '',
      connectedAt: '',
      updatedAt: row?.updated_at ?? '',
    };
  }
  const connected = row.status === 'connected' && Boolean(row.zernio_account_id);
  return {
    connected,
    status: connected ? 'connected' : row.status === 'connecting' ? 'connecting' : 'not_connected',
    igHandle: row.ig_handle ? normalizeHandle(row.ig_handle) : '',
    connectedAt: row.connected_at || '',
    updatedAt: row.updated_at || '',
  };
}

interface DmMessageDbRow {
  id: string;
  conversation_id: string;
  store_slug: string;
  zernio_account_id: string;
  thread_id: string;
  sender_id: string;
  direction: string;
  sender_role: string;
  sender_name: string;
  body_text: string;
  external_message_id: string;
  created_at: string;
}

function normalizeMessageRole(rawRole: string, direction: string): DmThreadMessage['senderRole'] {
  if (rawRole === 'staff' || rawRole === 'bot' || rawRole === 'client') return rawRole;
  return direction === 'outbound' ? 'bot' : 'client';
}

function buildFallbackMessagesForRow(row: DmConversationRow): DmThreadMessage[] {
  const items: DmThreadMessage[] = [];
  const clientName = row.sender_name || (row.sender_username ? `@${row.sender_username}` : 'Instagram Client');
  if (row.last_message_text) {
    items.push({
      id: `${row.id}_last_in`,
      direction: 'inbound',
      senderRole: 'client',
      senderName: clientName,
      bodyText: row.last_message_text,
      createdAt: row.last_message_at || '',
    });
  }
  if (row.last_reply_text && row.last_reply_text !== row.last_message_text) {
    items.push({
      id: `${row.id}_last_out`,
      direction: 'outbound',
      senderRole: 'bot',
      senderName: 'Zahya AI',
      bodyText: row.last_reply_text,
      createdAt: row.last_reply_at || row.last_message_at || '',
    });
  }
  return items.sort(
    (a, b) =>
      a.createdAt.localeCompare(b.createdAt) ||
      (a.direction === b.direction ? 0 : a.direction === 'inbound' ? -1 : 1),
  );
}

async function loadRecentMessagesByConvo(
  db: D1Database,
  storeSlug: string,
  conversationIds: string[],
): Promise<Map<string, DmThreadMessage[]>> {
  const grouped = new Map<string, DmThreadMessage[]>();
  if (conversationIds.length === 0) return grouped;
  try {
    const placeholders = conversationIds.map(() => '?').join(', ');
    const res = await db
      .prepare(
        `SELECT * FROM dm_messages WHERE store_slug = ? AND conversation_id IN (${placeholders}) ORDER BY created_at DESC LIMIT 300`,
      )
      .bind(storeSlug, ...conversationIds)
      .all<DmMessageDbRow>();

    for (const r of res.results ?? []) {
      const list = grouped.get(r.conversation_id) ?? [];
      if (list.length >= 12) continue;
      const dir: 'inbound' | 'outbound' = r.direction === 'outbound' ? 'outbound' : 'inbound';
      list.push({
        id: r.id,
        direction: dir,
        senderRole: normalizeMessageRole(r.sender_role, dir),
        senderName: r.sender_name || (dir === 'inbound' ? 'Instagram Client' : 'Staff'),
        bodyText: r.body_text,
        createdAt: r.created_at,
      });
      grouped.set(r.conversation_id, list);
    }

    for (const [convoId, list] of grouped.entries()) {
      list.sort(
        (a, b) =>
          a.createdAt.localeCompare(b.createdAt) ||
          (a.direction === b.direction ? 0 : a.direction === 'inbound' ? -1 : 1),
      );
      grouped.set(convoId, list);
    }
  } catch {
    return new Map();
  }
  return grouped;
}

function mapHandoffRow(row: DmConversationRow, messages?: DmThreadMessage[]): DmHandoffThread {
  const recentMessages = messages && messages.length > 0 ? messages : buildFallbackMessagesForRow(row);
  return {
    id: row.id,
    storeSlug: row.store_slug,
    senderId: row.sender_id,
    threadId: row.thread_id,
    state: row.state,
    senderName: row.sender_name || (row.sender_username ? `@${row.sender_username}` : 'Instagram Client'),
    senderUsername: row.sender_username || '',
    lastMessageText: row.last_message_text || '',
    handoffReason: row.handoff_reason || '',
    draftServiceId: row.draft_service_id || '',
    draftDate: row.draft_date || '',
    draftTime: row.draft_time || '',
    handoffPaused: Boolean(row.handoff_paused),
    lastMessageAt: row.last_message_at,
    recentMessages,
  };
}

export async function loadDmHandoffsForStore(db: D1Database, storeSlug: string): Promise<DmHandoffThread[]> {
  try {
    const res = await db
      .prepare(
        'SELECT * FROM dm_conversations WHERE store_slug = ? AND handoff_paused = 1 ORDER BY last_message_at DESC LIMIT 50',
      )
      .bind(storeSlug)
      .all<DmConversationRow>();
    const rows = res.results ?? [];
    const msgMap = await loadRecentMessagesByConvo(
      db,
      storeSlug,
      rows.map((r) => r.id),
    );
    return rows.map((r) => mapHandoffRow(r, msgMap.get(r.id)));
  } catch {
    return [];
  }
}

/**
 * Ensures one Zernio account ID and one Instagram handle belong exclusively to a single store.
 * Any older store row holding the same accountId or normalized IG handle is cleanly disconnected.
 */
async function releaseOtherStoreHandleConflicts(
  env: ZernioEnv,
  keepStoreSlug: string,
  accountId: string,
  igHandle: string,
  nowIso: string,
): Promise<void> {
  const normalizedHandle = normalizeHandle(igHandle);
  const allRowsRes = await env.DB.prepare(
    "SELECT * FROM zernio_connections WHERE store_slug != ? AND status != 'disconnected'",
  )
    .bind(keepStoreSlug)
    .all<ZernioConnectionRow>();

  for (const other of allRowsRes.results ?? []) {
    const sameAccount = Boolean(accountId && other.zernio_account_id === accountId);
    const sameHandle = Boolean(
      normalizedHandle && other.ig_handle && normalizeHandle(other.ig_handle) === normalizedHandle,
    );
    if (!sameAccount && !sameHandle) continue;

    console.warn(
      JSON.stringify({
        level: 'warn',
        event: 'zernio_supersede_duplicate_connection',
        supersededStore: other.store_slug,
        claimingStore: keepStoreSlug,
        oldAccountId: other.zernio_account_id || '',
        newAccountId: accountId,
        igHandle: normalizedHandle,
      }),
    );

    await env.DB.prepare(
      "UPDATE zernio_connections SET status = 'disconnected', zernio_account_id = NULL, ig_handle = '', updated_at = ? WHERE id = ?",
    )
      .bind(nowIso, other.id)
      .run();

    // Also unlink superseded separate Zernio account on Zernio side so Zernio stops fan-out webhooks
    if (env.ZERNIO_API_KEY && other.zernio_account_id && other.zernio_account_id !== accountId) {
      await zernioFetchJson(
        env.ZERNIO_API_KEY,
        `/accounts/${encodeURIComponent(other.zernio_account_id)}`,
        { method: 'DELETE' },
      ).catch(() => {});
    }
  }
}

async function syncZernioAccountForProfile(
  env: ZernioEnv,
  row: ZernioConnectionRow,
  hint?: { accountId?: string; username?: string },
): Promise<ZernioConnectionRow> {
  if (!env.ZERNIO_API_KEY || !row.zernio_profile_id || row.status === 'disconnected') return row;
  try {
    const accountsRes = await zernioFetchJson(
      env.ZERNIO_API_KEY,
      `/accounts?profileId=${encodeURIComponent(row.zernio_profile_id)}`,
      { method: 'GET' },
    );
    let listRaw = Array.isArray(accountsRes.data.accounts)
      ? accountsRes.data.accounts
      : Array.isArray(accountsRes.data.data)
        ? accountsRes.data.data
        : [];

    if (listRaw.length === 0) {
      const allAccountsRes = await zernioFetchJson(env.ZERNIO_API_KEY, '/accounts', { method: 'GET' });
      const allRaw = Array.isArray(allAccountsRes.data.accounts)
        ? allAccountsRes.data.accounts
        : Array.isArray(allAccountsRes.data.data)
          ? allAccountsRes.data.data
          : [];
      listRaw = allRaw.filter((a): a is Record<string, unknown> => {
        if (!a || typeof a !== 'object') return false;
        const rec = a as Record<string, unknown>;
        const nestedProfile = rec.profile as Record<string, unknown> | undefined;
        const pid = String(rec.profileId ?? nestedProfile?.id ?? nestedProfile?._id ?? '').trim();
        return pid === row.zernio_profile_id;
      });
    }

    const igAcc =
      listRaw.find((a): a is Record<string, unknown> => {
        if (!a || typeof a !== 'object') return false;
        const rec = a as Record<string, unknown>;
        if (String(rec.platform ?? '').toLowerCase() !== 'instagram') return false;
        if (hint?.accountId) {
          const aid = String(rec.id ?? rec._id ?? rec.accountId ?? '').trim();
          return aid === hint.accountId;
        }
        return true;
      }) ??
      listRaw.find(
        (a): a is Record<string, unknown> =>
          Boolean(
            a &&
              typeof a === 'object' &&
              String((a as Record<string, unknown>).platform ?? '').toLowerCase() === 'instagram',
          ),
      );
    if (!igAcc) return row;

    const accId = String(igAcc.id ?? igAcc._id ?? igAcc.accountId ?? '').trim();
    if (!accId) return row;
    const handle = normalizeHandle(
      String(igAcc.username ?? igAcc.handle ?? igAcc.displayName ?? hint?.username ?? ''),
    );
    const now = new Date().toISOString();
    const connectedAt = row.connected_at || now;

    await releaseOtherStoreHandleConflicts(env, row.store_slug, accId, handle, now);

    await env.DB.prepare(
      `UPDATE zernio_connections SET
        zernio_account_id = ?, ig_handle = ?, status = 'connected', connected_at = ?, updated_at = ?
       WHERE id = ? AND store_slug = ?`,
    )
      .bind(accId, handle, connectedAt, now, row.id, row.store_slug)
      .run();

    return {
      ...row,
      zernio_account_id: accId,
      ig_handle: handle,
      status: 'connected',
      connected_at: connectedAt,
      updated_at: now,
    };
  } catch {
    return row;
  }
}

export async function handleMerchantZernioRoutes(
  request: Request,
  env: ZernioEnv,
  auth: AuthedProviderResult,
  path: string,
  method: string,
  origin: string,
  bumpSyncVersion: (db: D1Database, providerId: string) => Promise<void>,
): Promise<Response | null> {
  if (!path.startsWith('/api/integrations/zernio')) return null;
  const provider = auth.provider;
  if (!provider || auth.accessType === 'none') {
    return json({ error: 'Unauthorized' }, 401);
  }
  if (!hasStorePermission(auth, 'manage_settings')) {
    return json({ error: 'Missing permission to manage store integrations.' }, 403);
  }

  const storeSlug = provider.slug;

  if (path === '/api/integrations/zernio/status' && method === 'GET') {
    const reqUrl = new URL(request.url);
    const syncRequested = reqUrl.searchParams.get('sync') === '1';
    const hintProfileId = reqUrl.searchParams.get('profileId')?.trim() || '';
    const hintAccountId = reqUrl.searchParams.get('accountId')?.trim() || '';
    const hintUsername = reqUrl.searchParams.get('username')?.trim() || '';

    let row = await env.DB.prepare(
      "SELECT * FROM zernio_connections WHERE store_slug = ? ORDER BY CASE WHEN status = 'connected' THEN 0 ELSE 1 END, updated_at DESC LIMIT 1",
    )
      .bind(storeSlug)
      .first<ZernioConnectionRow>();
    if (!row && hintProfileId && env.ZERNIO_API_KEY) {
      // Only link hintProfileId if Zernio confirms externalId === storeSlug
      const listRes = await zernioFetchJson(env.ZERNIO_API_KEY, '/profiles', { method: 'GET' });
      const profiles = Array.isArray(listRes.data.profiles)
        ? listRes.data.profiles
        : Array.isArray(listRes.data.data)
          ? listRes.data.data
          : [];
      const verified = profiles.find(
        (p): p is Record<string, unknown> =>
          Boolean(
            p &&
              typeof p === 'object' &&
              String((p as Record<string, unknown>).id ?? (p as Record<string, unknown>)._id ?? '') === hintProfileId &&
              String((p as Record<string, unknown>).externalId ?? '') === storeSlug,
          ),
      );
      if (verified) {
        const now = new Date().toISOString();
        await env.DB.prepare(
          `INSERT INTO zernio_connections (
            id, store_slug, zernio_profile_id, zernio_account_id, ig_handle, status, connected_at, updated_at
          ) VALUES (?, ?, ?, NULL, '', 'connecting', '', ?)`,
        )
          .bind(`zc_${crypto.randomUUID().replace(/-/g, '')}`, storeSlug, hintProfileId, now)
          .run();
        row = await env.DB.prepare('SELECT * FROM zernio_connections WHERE store_slug = ? LIMIT 1')
          .bind(storeSlug)
          .first<ZernioConnectionRow>();
      }
    }
    if (row && (syncRequested || (row.zernio_profile_id && row.status === 'connecting'))) {
      row = await syncZernioAccountForProfile(env, row, {
        accountId: hintAccountId || undefined,
        username: hintUsername || undefined,
      });
    }
    return json(mapConnectionStatus(row ?? null));
  }

  if (path === '/api/integrations/zernio/connect' && method === 'POST') {
    const mappedProvider = mapProviderRow(provider);
    if (!isProviderProActive({ planTier: mappedProvider.planTier, proExpiresAt: mappedProvider.proExpiresAt })) {
      return json(
        {
          error: `Zahya Pro (${PRO_PLAN_PRICE_EGP.toLocaleString('en-US')} EGP/month) is required to connect Instagram. Submit your transfer receipt to unlock.`,
          code: 'pro_required',
          upgradeUrl: '/admin/upgrade',
          priceEgp: PRO_PLAN_PRICE_EGP,
        },
        402,
      );
    }

    if (!env.ZERNIO_API_KEY) {
      return json({ error: 'Instagram integration is not configured yet on this environment.' }, 503);
    }

    const existing = await env.DB.prepare('SELECT * FROM zernio_connections WHERE store_slug = ? LIMIT 1')
      .bind(storeSlug)
      .first<ZernioConnectionRow>();

    let profileId = existing?.zernio_profile_id || '';
    if (!profileId) {
      const listRes = await zernioFetchJson(env.ZERNIO_API_KEY, '/profiles', { method: 'GET' });
      const profiles = Array.isArray(listRes.data.profiles)
        ? listRes.data.profiles
        : Array.isArray(listRes.data.data)
          ? listRes.data.data
          : [];
      const found = profiles.find(
        (p): p is Record<string, unknown> =>
          Boolean(p && typeof p === 'object' && String((p as Record<string, unknown>).externalId ?? '') === storeSlug),
      );
      if (found) {
        profileId = String(found.id ?? found._id ?? '').trim();
      }
    }

    if (!profileId) {
      const created = await zernioFetchJson(env.ZERNIO_API_KEY, '/profiles', {
        method: 'POST',
        body: JSON.stringify({
          name: provider.name,
          description: `Zahya store (${storeSlug})`,
          externalId: storeSlug,
        }),
      });
      if (!created.ok) {
        return json({ error: 'Could not initialize Instagram connection profile.' }, 502);
      }
      const pObj = (created.data.profile as Record<string, unknown> | undefined) ?? created.data;
      profileId = String(pObj.id ?? pObj._id ?? '').trim();
      if (!profileId) {
        return json({ error: 'Invalid profile response from integration provider.' }, 502);
      }
    }

    const now = new Date().toISOString();
    const nextStatus = existing?.zernio_account_id && existing.status === 'connected' ? 'connected' : 'connecting';
    if (existing) {
      await env.DB.prepare(
        'UPDATE zernio_connections SET zernio_profile_id = ?, status = ?, updated_at = ? WHERE id = ? AND store_slug = ?',
      )
        .bind(profileId, nextStatus, now, existing.id, storeSlug)
        .run();
    } else {
      await env.DB.prepare(
        `INSERT INTO zernio_connections (
          id, store_slug, zernio_profile_id, zernio_account_id, ig_handle, status, connected_at, updated_at
        ) VALUES (?, ?, ?, NULL, '', ?, '', ?)`,
      )
        .bind(`zc_${crypto.randomUUID().replace(/-/g, '')}`, storeSlug, profileId, nextStatus, now)
        .run();
    }

    const redirectUrl = `${origin}/admin?tab=settings&ig=connected`;
    const connectRes = await zernioFetchJson(
      env.ZERNIO_API_KEY,
      `/connect/instagram?profileId=${encodeURIComponent(profileId)}&redirect_url=${encodeURIComponent(redirectUrl)}`,
      { method: 'GET' },
    );
    const connectUrl = String(
      connectRes.data.authUrl ?? connectRes.data.connectUrl ?? connectRes.data.url ?? '',
    ).trim();
    if (!connectRes.ok || !connectUrl) {
      return json({ error: 'Unable to obtain Instagram authorization link right now.' }, 502);
    }

    await bumpSyncVersion(env.DB, provider.id);
    return json({ connectUrl, status: nextStatus });
  }

  if (path === '/api/integrations/zernio/disconnect' && method === 'POST') {
    const existing = await env.DB.prepare('SELECT * FROM zernio_connections WHERE store_slug = ? LIMIT 1')
      .bind(storeSlug)
      .first<ZernioConnectionRow>();

    if (existing?.zernio_account_id && env.ZERNIO_API_KEY) {
      await zernioFetchJson(
        env.ZERNIO_API_KEY,
        `/accounts/${encodeURIComponent(existing.zernio_account_id)}`,
        { method: 'DELETE' },
      ).catch(() => {});
    }

    if (existing) {
      await env.DB.prepare(
        "UPDATE zernio_connections SET status = 'disconnected', zernio_account_id = NULL, ig_handle = '', updated_at = ? WHERE id = ? AND store_slug = ?",
      )
        .bind(new Date().toISOString(), existing.id, storeSlug)
        .run();
      await bumpSyncVersion(env.DB, provider.id);
    }

    return json({ disconnected: true, status: 'disconnected' });
  }

  return null;
}

export async function handleAdminDmHandoffRoutes(
  request: Request,
  env: ZernioEnv,
  auth: AuthedProviderResult,
  path: string,
  method: string,
  bumpSyncVersion: (db: D1Database, providerId: string) => Promise<void>,
  deps: HandoffRouteDeps = {},
): Promise<Response | null> {
  if (!auth.provider || auth.accessType === 'none') {
    return json({ error: 'Unauthorized' }, 401);
  }
  if (!hasStorePermission(auth, 'view_schedule') && !hasStorePermission(auth, 'manage_bookings')) {
    return json({ error: 'Missing permission to access store inbox handoffs.' }, 403);
  }

  if (path === '/api/admin/dm-handoffs' && method === 'GET') {
    const handoffs = await loadDmHandoffsForStore(env.DB, auth.provider.slug);
    return json({ handoffs });
  }

  const replyMatch = /^\/api\/admin\/dm-handoffs\/([A-Za-z0-9_-]{4,64})\/reply$/.exec(path);
  if (replyMatch && method === 'POST') {
    const body = await readJsonBodySafe(request);
    const rawMsg = typeof body.message === 'string' ? body.message : '';
    const cleanMsg = rawMsg.replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/g, '').trim();
    if (!cleanMsg) {
      return json({ error: 'Enter a DM reply message before sending.' }, 400);
    }
    if (cleanMsg.length > 900) {
      return json({ error: 'Instagram DM replies must be 900 characters or fewer.' }, 400);
    }

    const convo = await env.DB.prepare(
      'SELECT * FROM dm_conversations WHERE id = ? AND store_slug = ? LIMIT 1',
    )
      .bind(replyMatch[1], auth.provider.slug)
      .first<DmConversationRow>();
    if (!convo) {
      return json({ error: 'Conversation not found.' }, 404);
    }

    const threadId = (convo.thread_id || '').trim();
    if (!threadId) {
      return json({ error: 'Cannot reply: this handoff conversation is missing an Instagram thread ID.' }, 400);
    }

    const storeConn = await env.DB.prepare(
      'SELECT * FROM zernio_connections WHERE store_slug = ? LIMIT 1',
    )
      .bind(auth.provider.slug)
      .first<ZernioConnectionRow>();

    if (storeConn && storeConn.status === 'disconnected') {
      return json(
        { error: 'Instagram is disconnected for this store. Reconnect Instagram in Settings before sending DMs.' },
        409,
      );
    }

    const convoAccountId = (convo.zernio_account_id || '').trim();
    const connAccountId = storeConn?.status === 'connected' ? (storeConn.zernio_account_id || '').trim() : '';
    if (convoAccountId && connAccountId && convoAccountId !== connAccountId) {
      return json(
        {
          error:
            'This DM belongs to an older Instagram connection that is no longer active on this store.',
        },
        409,
      );
    }

    const accountId = convoAccountId || connAccountId;
    if (!accountId) {
      return json(
        { error: 'No connected Instagram account found for this handoff thread. Reconnect Instagram in Settings.' },
        409,
      );
    }

    if (!deps.sendReplyDetailed && !env.ZERNIO_API_KEY) {
      return json({ error: 'Instagram DM delivery is not configured (missing ZERNIO_API_KEY).' }, 503);
    }

    const sendRes = deps.sendReplyDetailed
      ? await deps.sendReplyDetailed({
          apiKey: env.ZERNIO_API_KEY || '',
          conversationId: threadId,
          accountId,
          recipientId: (convo.sender_id || '').trim(),
          message: cleanMsg,
        })
      : await sendZernioReplyDetailed(env.ZERNIO_API_KEY!, threadId, accountId, cleanMsg);

    if (!sendRes.ok) {
      console.error(
        JSON.stringify({
          level: 'error',
          event: 'zernio_dm_handoff_staff_reply_failed',
          store_slug: auth.provider.slug,
          zernio_account_id: accountId,
          conversation_id: convo.id,
          thread_id: threadId,
          code: sendRes.code,
          http_status: sendRes.httpStatus,
          upstream_status: sendRes.upstreamStatus,
          window_expired: sendRes.windowExpired,
        }),
      );
      return json(
        {
          error: sendRes.error || 'Could not send Instagram DM.',
          code: sendRes.code || 'zernio_send_failed',
          windowExpired: sendRes.windowExpired,
          handoffPaused: Boolean(convo.handoff_paused),
        },
        sendRes.httpStatus || 502,
      );
    }

    const nowIso = deps.nowOverride?.nowIso ?? new Date().toISOString();
    const staffSenderName =
      auth.teamMember?.display_name?.trim() || auth.provider.name || 'Staff';

    const messageId = await recordDmMessage(env.DB, {
      conversationId: convo.id,
      storeSlug: auth.provider.slug,
      accountId,
      threadId,
      senderId: (convo.sender_id || '').trim(),
      direction: 'outbound',
      senderRole: 'staff',
      senderName: staffSenderName,
      bodyText: cleanMsg,
      externalMessageId: sendRes.externalMessageId,
      createdAt: nowIso,
    });

    await env.DB.prepare(
      `UPDATE dm_conversations
       SET handoff_paused = 1,
           state = CASE WHEN state = 'booked' THEN state ELSE 'handoff' END,
           last_reply_text = ?,
           last_reply_at = ?,
           last_message_at = ?
       WHERE id = ? AND store_slug = ?`,
    )
      .bind(cleanMsg.slice(0, 1000), nowIso, nowIso, convo.id, auth.provider.slug)
      .run();

    const outboundLog = {
      level: 'info',
      event: 'zernio_dm_handoff_staff_reply',
      store_slug: auth.provider.slug,
      zernio_account_id: accountId,
      conversation_id: convo.id,
      thread_id: threadId,
      sender_id: (convo.sender_id || '').trim(),
      staff_member_id: auth.teamMember?.id ?? null,
      message_length: cleanMsg.length,
      external_message_id: sendRes.externalMessageId || null,
      handoff_paused: 1,
      sent_at: nowIso,
    };
    console.info(JSON.stringify(outboundLog));
    deps.onOutboundLog?.(outboundLog);

    await bumpSyncVersion(env.DB, auth.provider.id);

    const updatedConvo = await env.DB.prepare(
      'SELECT * FROM dm_conversations WHERE id = ? AND store_slug = ? LIMIT 1',
    )
      .bind(convo.id, auth.provider.slug)
      .first<DmConversationRow>();
    const msgMap = await loadRecentMessagesByConvo(env.DB, auth.provider.slug, [convo.id]);
    const savedMsg: DmThreadMessage = {
      id: messageId,
      direction: 'outbound',
      senderRole: 'staff',
      senderName: staffSenderName,
      bodyText: cleanMsg,
      createdAt: nowIso,
    };
    const thread = updatedConvo
      ? mapHandoffRow(updatedConvo, msgMap.get(convo.id))
      : mapHandoffRow({ ...convo, handoff_paused: 1, last_reply_text: cleanMsg, last_reply_at: nowIso, last_message_at: nowIso }, [
          ...(msgMap.get(convo.id) ?? []),
          savedMsg,
        ]);

    return json({
      ok: true,
      id: convo.id,
      handoffPaused: true,
      sentAt: nowIso,
      externalMessageId: sendRes.externalMessageId || null,
      message: savedMsg,
      thread,
    });
  }

  const resumeMatch = /^\/api\/admin\/dm-handoffs\/([A-Za-z0-9_-]{4,64})\/resume$/.exec(path);
  if (resumeMatch && method === 'POST') {
    const convo = await env.DB.prepare(
      'SELECT * FROM dm_conversations WHERE id = ? AND store_slug = ? LIMIT 1',
    )
      .bind(resumeMatch[1], auth.provider.slug)
      .first<DmConversationRow>();
    if (!convo) {
      return json({ error: 'Conversation not found.' }, 404);
    }
    await env.DB.prepare(
      "UPDATE dm_conversations SET handoff_paused = 0, handoff_reason = '', state = CASE WHEN state = 'handoff' THEN 'collecting' ELSE state END WHERE id = ? AND store_slug = ?",
    )
      .bind(convo.id, auth.provider.slug)
      .run();
    await bumpSyncVersion(env.DB, auth.provider.id);
    return json({ resumed: true, id: convo.id });
  }

  return null;
}

interface DmTemplateRow {
  id: string;
  store_slug: string;
  template_key: string;
  lang: string;
  body_text: string;
  updated_at: string;
}

async function readJsonBodySafe(request: Request): Promise<Record<string, unknown>> {
  const parsed = (await request.json().catch(() => null)) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  return parsed as Record<string, unknown>;
}

async function buildTemplatePreviewContext(
  db: D1Database,
  providerRow: ProviderRow,
  origin: string,
): Promise<DmTemplatePreviewContext> {
  const provider = mapProviderRow(providerRow);
  const svcRes = await db
    .prepare('SELECT * FROM services WHERE provider_id = ? AND is_active = 1 ORDER BY sort_order ASC, created_at ASC LIMIT 4')
    .bind(provider.id)
    .all<ServiceRow>();
  const sampleServices = (svcRes.results ?? []).map(mapServiceRow);
  const primarySvc = sampleServices[0];

  let total = provider.currencyMode === 'SDG' ? '25,000 SDG' : '800 EGP';
  let depositRequired = provider.depositPercent > 0;
  let depositAmountEn = provider.depositPercent > 0 ? '200 EGP' : 'No deposit needed (pay at visit)';
  let depositAmountAr = provider.depositPercent > 0 ? '200 EGP' : 'لا يوجد عربون (الدفع عند الحضور)';
  let serviceName = primarySvc?.title || 'Signature Session';

  if (primarySvc) {
    const q = computeMultiServiceQuote(provider, [primarySvc]);
    total = formatDmTotalPrice(q.totalPrice, q.currency, 'en');
    depositRequired = q.depositRequired > 0 || Boolean(provider.requireDepositReceipt && q.totalPrice > 0);
    if (q.depositRequired > 0) {
      depositAmountEn = formatCurrency(q.depositRequired, q.currency);
      depositAmountAr = formatCurrency(q.depositRequired, q.currency);
    } else if (provider.requireDepositReceipt && q.totalPrice > 0) {
      depositAmountEn = 'Transfer receipt required';
      depositAmountAr = 'مطلوب صورة إيصال التحويل';
    }
    serviceName = primarySvc.title;
  }

  const listEn = sampleServices.length
    ? sampleServices
        .map((s, idx) => {
          const q = computeMultiServiceQuote(provider, [s]);
          return formatDmServiceMenuItem({
            index1Based: idx + 1,
            title: s.title,
            totalPrice: q.totalPrice,
            currency: q.currency,
            durationMinutes: q.totalDurationMinutes,
            lang: 'en',
          });
        })
        .join('\n')
    : formatDmServiceMenuItem({
        index1Based: 1,
        title: 'Signature Session',
        totalPrice: 800,
        currency: 'EGP',
        durationMinutes: 60,
        lang: 'en',
      });
  const listAr = sampleServices.length
    ? sampleServices
        .map((s, idx) => {
          const q = computeMultiServiceQuote(provider, [s]);
          return formatDmServiceMenuItem({
            index1Based: idx + 1,
            title: s.title,
            totalPrice: q.totalPrice,
            currency: q.currency,
            durationMinutes: q.totalDurationMinutes,
            lang: 'ar',
          });
        })
        .join('\n')
    : formatDmServiceMenuItem({
        index1Based: 1,
        title: 'جلسة أساسية',
        totalPrice: 800,
        currency: 'EGP',
        durationMinutes: 60,
        lang: 'ar',
      });

  const handles = {
    instapayHandle: provider.instapayHandle,
    vodafoneCashNumber: provider.vodafoneCashNumber,
    bankakAccount: provider.bankakAccount,
  };

  return {
    clientName: 'Nora',
    storeName: provider.name,
    serviceName,
    servicesListEn: listEn,
    servicesListAr: listAr,
    datesListEn: formatDmOpenDatesBlock(['2026-12-23', '2026-12-24', '2026-12-26'], 'en'),
    datesListAr: formatDmOpenDatesBlock(['2026-12-23', '2026-12-24', '2026-12-26'], 'ar'),
    slotsList: formatDmSlotsBlock(['10:00', '10:30', '12:00', '14:00', '16:00']),
    date: '2026-12-24',
    time: formatDmBookingTimeLabel('14:00', '15:00', 'ar'),
    total,
    depositAmountEn,
    depositAmountAr,
    depositRequired,
    paymentHandlesEn: formatDmPaymentHandlesBlock(handles, 'en'),
    paymentHandlesAr: formatDmPaymentHandlesBlock(handles, 'ar'),
    checkInUrl: `${origin}/check-in/qr_sample_pass`,
  };
}

export async function handleAdminDmTemplateRoutes(
  request: Request,
  env: ZernioEnv,
  auth: AuthedProviderResult,
  path: string,
  method: string,
  origin: string,
  bumpSyncVersion: (db: D1Database, providerId: string) => Promise<void>,
): Promise<Response | null> {
  if (!path.startsWith('/api/admin/dm-templates')) return null;

  if (!auth.provider || auth.accessType === 'none') {
    return json({ error: 'Unauthorized' }, 401);
  }
  if (!hasStorePermission(auth, 'manage_settings')) {
    return json({ error: 'Missing permission to customize DM templates.' }, 403);
  }

  const storeSlug = auth.provider.slug;

  if (path === '/api/admin/dm-templates' && method === 'GET') {
    let rows: DmTemplateRow[] = [];
    try {
      const res = await env.DB.prepare(
        'SELECT * FROM dm_message_templates WHERE store_slug = ? ORDER BY template_key ASC, lang ASC',
      )
        .bind(storeSlug)
        .all<DmTemplateRow>();
      rows = res.results ?? [];
    } catch {
      rows = [];
    }

    const rowMap = new Map<string, DmTemplateRow>();
    for (const row of rows) {
      rowMap.set(`${row.template_key}:${row.lang}`, row);
    }

    const templates: DmTemplateDescriptor[] = DM_TEMPLATE_KEYS.map((key) => {
      const spec = DM_TEMPLATE_SPECS[key];
      const enRow = rowMap.get(`${key}:en`);
      const arRow = rowMap.get(`${key}:ar`);
      return {
        key,
        labelEn: spec.labelEn,
        labelAr: spec.labelAr,
        descriptionEn: spec.descriptionEn,
        descriptionAr: spec.descriptionAr,
        maxLength: spec.maxLength,
        allowedTokens: getTokenChipSpecs(key),
        criticalTokens: [...spec.criticalTokens],
        defaults: { en: spec.defaults.en, ar: spec.defaults.ar },
        overrides: {
          en: enRow ? { bodyText: enRow.body_text, updatedAt: enRow.updated_at } : null,
          ar: arRow ? { bodyText: arRow.body_text, updatedAt: arRow.updated_at } : null,
        },
      };
    });

    const previewContext = await buildTemplatePreviewContext(env.DB, auth.provider, origin);
    const payload: DmTemplatesApiResponse = {
      storeSlug,
      dmMenuMode: auth.provider.dm_menu_mode === 'paged' ? 'paged' : 'chunked',
      templates,
      previewContext,
    };
    return json(payload);
  }

  if (path === '/api/admin/dm-templates' && method === 'PUT') {
    const body = await readJsonBodySafe(request);
    const check = validateAndSanitizeDmTemplate({
      templateKey: body.templateKey,
      lang: body.lang,
      bodyText: body.bodyText,
    });
    if (!check.ok) {
      return json({ error: check.error }, 400);
    }

    const now = new Date().toISOString();
    const id = `dmt_${crypto.randomUUID().replace(/-/g, '')}`;
    await env.DB.prepare(
      `INSERT INTO dm_message_templates (id, store_slug, template_key, lang, body_text, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(store_slug, template_key, lang) DO UPDATE SET
         body_text = excluded.body_text,
         updated_at = excluded.updated_at`,
    )
      .bind(id, storeSlug, check.templateKey, check.lang, check.bodyText, now)
      .run();

    await bumpSyncVersion(env.DB, auth.provider.id);
    return json({
      saved: true,
      storeSlug,
      templateKey: check.templateKey,
      lang: check.lang,
      bodyText: check.bodyText,
      updatedAt: now,
    });
  }

  if (path === '/api/admin/dm-templates/reset' && method === 'POST') {
    const body = await readJsonBodySafe(request);
    const keyRaw = body.templateKey !== undefined && body.templateKey !== null ? String(body.templateKey).trim() : '';
    const langRaw = body.lang !== undefined && body.lang !== null ? String(body.lang).trim() : '';

    if (keyRaw && !isValidDmTemplateKey(keyRaw)) {
      return json({ error: `Invalid templateKey "${keyRaw}".` }, 400);
    }
    if (langRaw && !isValidDmTemplateLang(langRaw)) {
      return json({ error: `Invalid lang "${langRaw}". Allowed values: ar, en.` }, 400);
    }

    if (keyRaw && langRaw) {
      await env.DB.prepare(
        'DELETE FROM dm_message_templates WHERE store_slug = ? AND template_key = ? AND lang = ?',
      )
        .bind(storeSlug, keyRaw, langRaw)
        .run();
    } else if (keyRaw) {
      await env.DB.prepare('DELETE FROM dm_message_templates WHERE store_slug = ? AND template_key = ?')
        .bind(storeSlug, keyRaw)
        .run();
    } else if (langRaw) {
      await env.DB.prepare('DELETE FROM dm_message_templates WHERE store_slug = ? AND lang = ?')
        .bind(storeSlug, langRaw)
        .run();
    } else {
      await env.DB.prepare('DELETE FROM dm_message_templates WHERE store_slug = ?')
        .bind(storeSlug)
        .run();
    }

    await bumpSyncVersion(env.DB, auth.provider.id);
    return json({
      reset: true,
      storeSlug,
      templateKey: keyRaw || null,
      lang: langRaw || null,
    });
  }

  return null;
}

export async function auditZernioLiveState(env: ZernioEnv) {
  const [connsRes, convosRes] = await Promise.all([
    env.DB.prepare('SELECT * FROM zernio_connections ORDER BY store_slug ASC').all<ZernioConnectionRow>(),
    env.DB.prepare(
      'SELECT store_slug, zernio_account_id, COUNT(*) AS count FROM dm_conversations GROUP BY store_slug, zernio_account_id',
    ).all<{ store_slug: string; zernio_account_id: string; count: number }>(),
  ]);

  let zernioAccounts: Array<Record<string, unknown>> = [];
  let zernioWebhooks: Array<Record<string, unknown>> = [];
  if (env.ZERNIO_API_KEY) {
    const emptyRes = { ok: false, status: 0, data: {} as Record<string, unknown> };
    const [accRes, whRes1, whRes2] = await Promise.all([
      zernioFetchJson(env.ZERNIO_API_KEY, '/accounts', { method: 'GET' }).catch(() => emptyRes),
      zernioFetchJson(env.ZERNIO_API_KEY, '/webhooks/settings', { method: 'GET' }).catch(() => emptyRes),
      zernioFetchJson(env.ZERNIO_API_KEY, '/webhooks', { method: 'GET' }).catch(() => emptyRes),
    ]);
    const rawAcc = Array.isArray(accRes.data.accounts)
      ? accRes.data.accounts
      : Array.isArray(accRes.data.data)
        ? accRes.data.data
        : [];
    zernioAccounts = rawAcc.map((a: unknown) => {
      const rec = (a && typeof a === 'object' ? a : {}) as Record<string, unknown>;
      return {
        id: rec.id ?? rec._id ?? rec.accountId ?? '',
        platform: rec.platform ?? '',
        username: rec.username ?? rec.handle ?? '',
        profileId: rec.profileId ?? '',
        isActive: rec.isActive ?? true,
      };
    });
    const whData: Record<string, unknown> = whRes1.ok ? whRes1.data : whRes2.ok ? whRes2.data : {};
    const rawWh = Array.isArray(whData.webhooks)
      ? whData.webhooks
      : Array.isArray(whData.data)
        ? whData.data
        : whData.url
          ? [whData]
          : [];
    zernioWebhooks = rawWh.map((w: unknown) => {
      const rec = (w && typeof w === 'object' ? w : {}) as Record<string, unknown>;
      return {
        id: rec.id ?? rec._id ?? '',
        url: rec.url ?? '',
        events: rec.events ?? [],
        isActive: rec.isActive ?? rec.enabled ?? true,
      };
    });
  }

  return {
    connections: connsRes.results ?? [],
    conversationCounts: convosRes.results ?? [],
    zernioAccounts,
    zernioWebhooks,
  };
}

export async function disconnectZernioAccountByAdmin(env: ZernioEnv, accountId: string) {
  const cleanId = accountId.trim();
  if (!cleanId) return { ok: false, error: 'accountId is required.' };
  const now = new Date().toISOString();
  await env.DB.prepare(
    "UPDATE zernio_connections SET status = 'disconnected', zernio_account_id = NULL, ig_handle = '', updated_at = ? WHERE zernio_account_id = ?",
  )
    .bind(now, cleanId)
    .run();

  let zernioDeleted = false;
  if (env.ZERNIO_API_KEY) {
    const res = await zernioFetchJson(env.ZERNIO_API_KEY, `/accounts/${encodeURIComponent(cleanId)}`, {
      method: 'DELETE',
    }).catch(() => ({ ok: false, status: 0, data: {} }));
    zernioDeleted = res.ok;
  }
  return { ok: true, accountId: cleanId, zernioDeleted };
}

export interface WebhookDeps {
  sendReply?: (input: { conversationId: string; accountId: string; message: string }) => Promise<boolean>;
  nowOverride?: { cairoDate: string; cairoMinutes: number; nowIso: string };
  onTimingLog?: (entry: Record<string, unknown>) => void;
  aiTimeoutMs?: number;
}

function parseTimestampIso(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const ms = raw < 1e12 ? raw * 1000 : raw;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  const str = String(raw).trim();
  if (!str) return null;
  if (/^\d{10,13}$/.test(str)) {
    const n = Number(str);
    const ms = n < 1e12 ? n * 1000 : n;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  const parsedMs = Date.parse(str);
  return Number.isFinite(parsedMs) ? new Date(parsedMs).toISOString() : null;
}

function emitTurnTimingLog(
  deps: WebhookDeps,
  entry: Record<string, unknown>,
): void {
  console.info(JSON.stringify({ level: 'info', event: 'zernio_dm_turn_timing', ...entry }));
  deps.onTimingLog?.({ event: 'zernio_dm_turn_timing', ...entry });
}

export async function handleZernioWebhook(
  request: Request,
  env: ZernioEnv,
  origin: string,
  bumpSyncVersion: (db: D1Database, providerId: string) => Promise<void>,
  deps: WebhookDeps = {},
): Promise<Response> {
  const turnStartMs = Date.now();
  const webhookReceivedAt = deps.nowOverride?.nowIso ?? new Date().toISOString();
  const rawBytes = new Uint8Array(await request.arrayBuffer());

  if (env.ZERNIO_WEBHOOK_SECRET) {
    const sigHeader = request.headers.get('X-Zernio-Signature');
    const valid = await verifyZernioSignature(rawBytes, sigHeader, env.ZERNIO_WEBHOOK_SECRET);
    if (!valid) {
      return json({ error: 'Invalid Zernio webhook signature.' }, 401);
    }
  }

  let payload: Record<string, unknown>;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(rawBytes)) as unknown;
    payload =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
  } catch {
    return json({ error: 'Invalid JSON payload.' }, 400);
  }

  const eventId = String(
    request.headers.get('X-Zernio-Event-Id') ?? payload.id ?? payload.eventId ?? '',
  ).trim();
  const eventType = String(
    request.headers.get('X-Zernio-Event') ?? payload.event ?? payload.type ?? '',
  ).trim();
  const nowIso = deps.nowOverride?.nowIso ?? new Date().toISOString();

  if (eventId) {
    const dedupeRes = await env.DB.prepare(
      'INSERT OR IGNORE INTO webhook_events (event_id, event_type, received_at) VALUES (?, ?, ?)',
    )
      .bind(eventId, eventType, nowIso)
      .run();
    if (Number(dedupeRes.meta?.changes ?? 0) === 0) {
      return json({ ok: true, duplicate: true, eventId });
    }
  }

  const accountObj = (payload.account as Record<string, unknown> | undefined) ?? {};
  const profilesArr = Array.isArray(payload.profiles) ? payload.profiles : [];
  const firstProfile =
    (profilesArr[0] as Record<string, unknown> | undefined) ??
    (payload.profile as Record<string, unknown> | undefined) ??
    {};

  const accountId = String(
    accountObj.accountId ?? accountObj.id ?? accountObj._id ?? payload.accountId ?? '',
  ).trim();
  const profileId = String(
    accountObj.profileId ?? firstProfile.id ?? firstProfile._id ?? payload.profileId ?? '',
  ).trim();
  const externalSlug = String(firstProfile.externalId ?? '').trim();

  // 1. Handle account.connected (profileId/externalId onboarding handshake)
  if (eventType === 'account.connected') {
    const handle = normalizeHandle(
      String(accountObj.username ?? accountObj.handle ?? accountObj.displayName ?? ''),
    );
    let existing = profileId
      ? await env.DB.prepare('SELECT * FROM zernio_connections WHERE zernio_profile_id = ? LIMIT 1')
          .bind(profileId)
          .first<ZernioConnectionRow>()
      : null;
    if (!existing && externalSlug) {
      existing = await env.DB.prepare('SELECT * FROM zernio_connections WHERE store_slug = ? LIMIT 1')
        .bind(externalSlug)
        .first<ZernioConnectionRow>();
    }
    const resolvedSlug = existing?.store_slug || externalSlug;
    if (!resolvedSlug || !accountId) {
      console.warn(
        JSON.stringify({
          level: 'warn',
          event: 'zernio_account_connected_unmapped',
          accountId,
          profileId,
          externalSlug,
        }),
      );
      return json({ ok: true, ignored: 'missing_store_or_account' });
    }

    await releaseOtherStoreHandleConflicts(env, resolvedSlug, accountId, handle, nowIso);

    if (existing) {
      await env.DB.prepare(
        `UPDATE zernio_connections SET
          zernio_profile_id = ?, zernio_account_id = ?, ig_handle = ?,
          status = 'connected', connected_at = ?, updated_at = ?
         WHERE id = ? AND store_slug = ?`,
      )
        .bind(
          profileId || existing.zernio_profile_id,
          accountId,
          handle || existing.ig_handle,
          existing.connected_at || nowIso,
          nowIso,
          existing.id,
          existing.store_slug,
        )
        .run();
    } else {
      await env.DB.prepare(
        `INSERT INTO zernio_connections (
          id, store_slug, zernio_profile_id, zernio_account_id, ig_handle, status, connected_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'connected', ?, ?)
        ON CONFLICT(store_slug) DO UPDATE SET
          zernio_profile_id = excluded.zernio_profile_id,
          zernio_account_id = excluded.zernio_account_id,
          ig_handle = CASE WHEN excluded.ig_handle != '' THEN excluded.ig_handle ELSE zernio_connections.ig_handle END,
          status = 'connected',
          updated_at = excluded.updated_at`,
      )
        .bind(
          `zc_${crypto.randomUUID().replace(/-/g, '')}`,
          resolvedSlug,
          profileId,
          accountId,
          handle,
          nowIso,
          nowIso,
        )
        .run();
    }

    const prov = await env.DB.prepare('SELECT id FROM providers WHERE slug = ? LIMIT 1')
      .bind(resolvedSlug)
      .first<{ id: string }>();
    if (prov) await bumpSyncVersion(env.DB, prov.id);
    return json({ ok: true, eventType, storeSlug: resolvedSlug, accountId });
  }

  // Strictly require an exact connected zernio_account_id match (zero fallback to profileId or any default store)
  if (!accountId) {
    console.warn(
      JSON.stringify({
        level: 'warn',
        event: 'zernio_missing_account_id',
        eventType,
        profileId,
      }),
    );
    return json({ ok: true, skipped: 'unmapped_account' });
  }

  const conn = await env.DB.prepare(
    "SELECT * FROM zernio_connections WHERE zernio_account_id = ? AND status = 'connected' LIMIT 1",
  )
    .bind(accountId)
    .first<ZernioConnectionRow>();

  if (!conn) {
    console.warn(
      JSON.stringify({
        level: 'warn',
        event: 'zernio_unmapped_webhook',
        eventType,
        accountId,
        profileId,
      }),
    );
    return json({ ok: true, skipped: 'unmapped_account' });
  }

  // 2. Handle conversation.control_changed
  if (eventType === 'conversation.control_changed') {
    const convoObj = (payload.conversation as Record<string, unknown> | undefined) ?? {};
    const controlObj = (payload.control as Record<string, unknown> | undefined) ?? {};
    const senderObj = (payload.sender as Record<string, unknown> | undefined) ?? {};
    const threadId = String(convoObj.id ?? convoObj._id ?? payload.conversationId ?? payload.threadId ?? '').trim();
    const senderId = String(senderObj.id ?? payload.senderId ?? '').trim();
    if (!threadId && !senderId) return json({ ok: true, skipped: 'missing_thread_id' });

    const owner = String(controlObj.owner ?? payload.owner ?? '').trim().toLowerCase();
    const paused =
      typeof payload.paused === 'boolean'
        ? payload.paused
        : owner
          ? owner !== 'app' && owner !== 'bot' && owner !== 'zernio'
          : true;

    let existingConvo = senderId
      ? await env.DB.prepare(
          'SELECT * FROM dm_conversations WHERE store_slug = ? AND zernio_account_id = ? AND sender_id = ? LIMIT 1',
        )
          .bind(conn.store_slug, accountId, senderId)
          .first<DmConversationRow>()
      : null;
    if (!existingConvo && threadId) {
      existingConvo = await env.DB.prepare(
        'SELECT * FROM dm_conversations WHERE store_slug = ? AND zernio_account_id = ? AND thread_id = ? LIMIT 1',
      )
        .bind(conn.store_slug, accountId, threadId)
        .first<DmConversationRow>();
    }

    if (existingConvo) {
      await env.DB.prepare(
        `UPDATE dm_conversations SET
          handoff_paused = ?,
          state = CASE WHEN ? = 1 THEN 'handoff' WHEN state = 'handoff' THEN 'collecting' ELSE state END,
          handoff_reason = CASE WHEN ? = 1 AND handoff_reason = '' THEN 'Conversation control transferred externally' ELSE handoff_reason END,
          last_message_at = ?
         WHERE id = ? AND store_slug = ?`,
      )
        .bind(paused ? 1 : 0, paused ? 1 : 0, paused ? 1 : 0, nowIso, existingConvo.id, conn.store_slug)
        .run();
    } else {
      await env.DB.prepare(
        `INSERT INTO dm_conversations (
          id, store_slug, zernio_account_id, sender_id, thread_id, state, draft_service_id, draft_date, draft_time,
          handoff_paused, last_message_at, last_inbound_message_id, last_reply_text, last_reply_at,
          preferred_lang, sender_name, sender_username, last_message_text, handoff_reason, last_booking_id
        ) VALUES (?, ?, ?, ?, ?, ?, '', '', '', ?, ?, '', '', '', '', '', '', '', ?, '')`,
      )
        .bind(
          `dm_${crypto.randomUUID().replace(/-/g, '')}`,
          conn.store_slug,
          accountId,
          senderId,
          threadId,
          paused ? 'handoff' : 'collecting',
          paused ? 1 : 0,
          nowIso,
          paused ? 'Conversation control transferred externally' : '',
        )
        .run();
    }
    const prov = await env.DB.prepare('SELECT id FROM providers WHERE slug = ? LIMIT 1')
      .bind(conn.store_slug)
      .first<{ id: string }>();
    if (prov) await bumpSyncVersion(env.DB, prov.id);
    return json({ ok: true, eventType, threadId, handoffPaused: paused });
  }

  // 3. Handle message.received (Instagram DM)
  if (eventType === 'message.received') {
    const msgObj = (payload.message as Record<string, unknown> | undefined) ?? {};
    const convoObj = (payload.conversation as Record<string, unknown> | undefined) ?? {};
    const senderObj = (msgObj.sender as Record<string, unknown> | undefined) ?? {};

    const platform = String(msgObj.platform ?? accountObj.platform ?? 'instagram').trim().toLowerCase();
    const direction = String(msgObj.direction ?? 'incoming').trim().toLowerCase();
    if (platform !== 'instagram' || direction === 'outgoing') {
      return json({ ok: true, ignored: 'non_incoming_instagram' });
    }

    const threadId = String(
      msgObj.conversationId ?? convoObj.id ?? convoObj._id ?? payload.conversationId ?? '',
    ).trim();
    const senderId = String(senderObj.id ?? payload.senderId ?? '').trim();
    if (!threadId || (senderId && senderId === accountId)) {
      return json({ ok: true, ignored: 'missing_thread_or_self' });
    }

    const inboundMsgId = String(
      msgObj.id ?? msgObj._id ?? msgObj.mid ?? msgObj.externalId ?? '',
    ).trim();

    if (inboundMsgId) {
      const msgKey = `acct_msg:${accountId}:${inboundMsgId}`;
      const msgDedupe = await env.DB.prepare(
        'INSERT OR IGNORE INTO webhook_events (event_id, event_type, received_at) VALUES (?, ?, ?)',
      )
        .bind(msgKey, 'message.received.dedupe', nowIso)
        .run();
      if (Number(msgDedupe.meta?.changes ?? 0) === 0) {
        return json({ ok: true, duplicate: true, messageId: inboundMsgId });
      }
    }

    const text = String(msgObj.text ?? msgObj.body ?? '').trim();
    if (!text) return json({ ok: true, ignored: 'empty_text' });

    const zernioDeliveredAt =
      parseTimestampIso(payload.timestamp ?? payload.createdAt ?? payload.sentAt) ??
      parseTimestampIso(msgObj.createdAt ?? msgObj.timestamp);
    const receivedWallMs = Date.parse(webhookReceivedAt) || turnStartMs;
    const deliveredMs = zernioDeliveredAt ? Date.parse(zernioDeliveredAt) : Number.NaN;
    const zernioRelayLagMs =
      Number.isFinite(deliveredMs) && receivedWallMs >= deliveredMs ? receivedWallMs - deliveredMs : null;

    // Acquire atomic D1 turn lease on (zernio_account_id, senderId || threadId) & coalesce concurrent rapid bursts
    const leaseKey = `turn:${accountId}:${senderId || threadId}`;
    const leaseToken = inboundMsgId || eventId || crypto.randomUUID();
    const nowMs = Date.parse(nowIso) || Date.now();
    const leaseExpiresAt = new Date(nowMs + TURN_LEASE_TTL_MS).toISOString();

    const leaseStartMs = Date.now();
    await env.DB.prepare('DELETE FROM dm_turn_leases WHERE lease_key = ? AND expires_at <= ?')
      .bind(leaseKey, nowIso)
      .run()
      .catch(() => {});

    const leaseAcquire = await env.DB.prepare(
      `INSERT OR IGNORE INTO dm_turn_leases (
        lease_key, inbound_message_id, expires_at, pending_text, pending_message_id
      ) VALUES (?, ?, ?, '', '')`,
    )
      .bind(leaseKey, leaseToken, leaseExpiresAt)
      .run();
    const leaseAcquiredMs = Math.max(0, Date.now() - leaseStartMs);

    if (Number(leaseAcquire.meta?.changes ?? 0) === 0) {
      // Merge latest rapid inbound text into active turn lease so caller doesn't lose rapid follow-up details
      await env.DB.prepare(
        `UPDATE dm_turn_leases
         SET pending_text = CASE WHEN pending_text = '' THEN ? ELSE pending_text || char(10) || ? END,
             pending_message_id = ?
         WHERE lease_key = ? AND expires_at > ?`,
      )
        .bind(text.slice(0, 400), text.slice(0, 400), leaseToken, leaseKey, nowIso)
        .run()
        .catch(() => {});

      emitTurnTimingLog(deps, {
        store_slug: conn.store_slug,
        zernio_account_id: accountId,
        channel: platform,
        event_id: eventId,
        webhook_received_at: webhookReceivedAt,
        zernio_delivered_at: zernioDeliveredAt,
        zernio_relay_lag_ms: zernioRelayLagMs,
        lease_acquired_ms: leaseAcquiredMs,
        d1_load_ms: 0,
        ai_model: null,
        ai_used: false,
        ai_parse_ms: null,
        ai_fallback_reason: null,
        bot_decision_ms: 0,
        zernio_send_ms: 0,
        total_turn_ms: Math.max(0, Date.now() - turnStartMs),
        action: 'coalesced',
        coalesced: true,
        skipped: 'concurrent_turn_locked',
      });

      return json({
        ok: true,
        coalesced: true,
        skipped: 'concurrent_turn_locked',
        storeSlug: conn.store_slug,
      });
    }

    let zernioSendMs = 0;
    let mergedDuringTurn = false;
    try {
      let outcome: DmBotOutcome = await processIncomingDmBooking(
        env.DB,
        env.AI,
        {
          storeSlug: conn.store_slug,
          accountId,
          threadId,
          senderId,
          messageId: inboundMsgId,
          senderName: String(senderObj.name ?? '').trim(),
          senderUsername: String(senderObj.username ?? '').trim(),
          text,
          origin,
        },
        bumpSyncVersion,
        deps.nowOverride,
        { aiModel: env.DM_INTENT_MODEL, aiTimeoutMs: deps.aiTimeoutMs },
      );

      // Check if rapid follow-up text was merged into this lease while processing
      const leaseSnapshot = await env.DB.prepare(
        'SELECT pending_text, pending_message_id FROM dm_turn_leases WHERE lease_key = ? AND inbound_message_id = ? LIMIT 1',
      )
        .bind(leaseKey, leaseToken)
        .first<{ pending_text?: string; pending_message_id?: string }>()
        .catch(() => null);

      const pendingText = (leaseSnapshot?.pending_text ?? '').trim();
      if (pendingText && outcome.action !== 'booked' && outcome.action !== 'handoff_flagged') {
        mergedDuringTurn = true;
        await env.DB.prepare(
          "UPDATE dm_turn_leases SET pending_text = '', pending_message_id = '' WHERE lease_key = ? AND inbound_message_id = ?",
        )
          .bind(leaseKey, leaseToken)
          .run()
          .catch(() => {});

        const followupOutcome = await processIncomingDmBooking(
          env.DB,
          env.AI,
          {
            storeSlug: conn.store_slug,
            accountId,
            threadId,
            senderId,
            messageId: leaseSnapshot?.pending_message_id || `${leaseToken}_merged`,
            senderName: String(senderObj.name ?? '').trim(),
            senderUsername: String(senderObj.username ?? '').trim(),
            text: pendingText,
            origin,
          },
          bumpSyncVersion,
          deps.nowOverride,
          { aiModel: env.DM_INTENT_MODEL, aiTimeoutMs: deps.aiTimeoutMs },
        );
        if (followupOutcome.action !== 'coalesced' && followupOutcome.action !== 'skipped') {
          outcome = followupOutcome;
        }
      }

      if (
        outcome.action !== 'suppressed_paused' &&
        outcome.action !== 'skipped' &&
        outcome.action !== 'coalesced'
      ) {
        const rawChunks =
          outcome.replyMessages && outcome.replyMessages.length > 0
            ? outcome.replyMessages
            : outcome.replyText
              ? [outcome.replyText]
              : [];
        const safeChunks = rawChunks.flatMap((chunk) => splitTextToMaxChars(chunk, 900));
        const sendStartMs = Date.now();
        for (const chunk of safeChunks) {
          if (deps.sendReply) {
            await deps.sendReply({ conversationId: threadId, accountId, message: chunk });
          } else if (env.ZERNIO_API_KEY) {
            await sendZernioReply(env.ZERNIO_API_KEY, threadId, accountId, chunk);
          }
        }
        zernioSendMs = Math.max(0, Date.now() - sendStartMs);
      }

      emitTurnTimingLog(deps, {
        store_slug: conn.store_slug,
        zernio_account_id: accountId,
        channel: platform,
        event_id: eventId,
        webhook_received_at: webhookReceivedAt,
        zernio_delivered_at: zernioDeliveredAt,
        zernio_relay_lag_ms: zernioRelayLagMs,
        lease_acquired_ms: leaseAcquiredMs,
        d1_load_ms: outcome.timings?.d1_load_ms ?? 0,
        ai_model: outcome.timings?.ai_model ?? null,
        ai_used: Boolean(outcome.timings?.ai_used),
        ai_parse_ms: outcome.timings?.ai_parse_ms ?? null,
        ai_fallback_reason: outcome.timings?.ai_fallback_reason ?? null,
        bot_decision_ms: outcome.timings?.bot_decision_ms ?? 0,
        zernio_send_ms: zernioSendMs,
        total_turn_ms: Math.max(0, Date.now() - turnStartMs),
        action: outcome.action,
        coalesced: Boolean(outcome.coalesced || mergedDuringTurn),
        skipped: outcome.action === 'skipped' || outcome.action === 'suppressed_paused',
      });

      return json({
        ok: true,
        eventType,
        storeSlug: conn.store_slug,
        ...outcome,
        ...(mergedDuringTurn ? { coalesced: true } : {}),
      });
    } finally {
      await env.DB.prepare('DELETE FROM dm_turn_leases WHERE lease_key = ? AND inbound_message_id = ?')
        .bind(leaseKey, leaseToken)
        .run()
        .catch(() => {});
    }
  }

  return json({ ok: true, ignored: eventType || 'unknown_event' });
}
