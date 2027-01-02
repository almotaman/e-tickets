import { resolveBookingGoogleMapsInfo } from '../shared/branches.ts';
import {
  DM_TEMPLATE_KEYS,
  DM_TEMPLATE_SPECS,
  buildGreetingDefaultTemplate,
  formatDmBookingTimeLabel,
  formatDmOpenDatesBlock,
  formatDmPaymentHandlesBlock,
  formatDmServiceMenuItem,
  formatDmServiceMeta,
  formatDmSlotsBlock,
  formatDmTotalPrice,
  formatDmWeekdayDateLabel,
  getDmTemplateMaxLength,
  getTokenChipSpecs,
  isValidDmTemplateKey,
  isValidDmTemplateLang,
  MAX_DYNAMIC_SERVICE_TOKENS,
  renderDmTemplateSafely,
  sliceSafeUnicode,
  validateAndSanitizeDmTemplate,
} from '../shared/dmTemplates.ts';
import {
  cleanIgSafeText,
  isOfferExpired,
  MAX_IG_PUBLIC_COMMENT_LEN,
  MAX_IG_RULE_DM_LEN,
  parseKeywordList,
  renderIgRuleDmText,
  sanitizeIceBreakersList,
  selectBestIgRule,
  validateMatchMode,
  validateTriggerType,
} from '../shared/igGrowth.ts';
import { computeMultiServiceQuote, formatCurrency, parseCurrencyMode } from '../shared/pricing.ts';
import {
  PRO_PLAN_PRICE_EGP,
  isProviderProActive,
} from '../shared/proPlan.ts';
import {
  buildZahyaHqDestinations,
  isZahyaHqSlug,
  resolveZahyaHqTargetUrl,
  ZAHYA_HQ_STORE_SLUG,
} from '../shared/zahyaHq.ts';
import {
  WHATSAPP_FREE_MONTHLY_LIMIT,
  type CrmCategoryTag,
  type CrmConversationItem,
  type CrmInboxQueue,
  type CrmInboxResponse,
  type CrmLinkedBookingSummary,
  type DmChannelPlatform,
  type DmHandoffThread,
  type DmTemplateActiveServiceSample,
  type DmTemplateDescriptor,
  type DmTemplatePreviewContext,
  type DmTemplatesApiResponse,
  type DmThreadMessage,
  type IgRecentPostSummary,
  type InstagramConnectionStatus,
  type Service,
  type WhatsAppQuotaSummary,
} from '../shared/types.ts';
import { buildZahyaHqProviderRow } from './zahyaHq.ts';
import { handleCentralWaInboundWebhook } from './centralWa.ts';
import type { AuthedProviderResult } from './clerkAuth.ts';
import { hasStorePermission } from './clerkAuth.ts';
import {
  mapBookingRow,
  mapIgAutomationRuleRow,
  mapIgIceBreakerRow,
  mapProviderRow,
  mapServiceRow,
  type BookingRow,
  type IgAutomationRuleRow,
  type IgIceBreakerRow,
  type ProviderRow,
  type ServiceRow,
} from './db.ts';
import {
  doesStorePreferArabicTemplates,
  loadDmTemplatesByLang,
  loadDmTemplatesForStoreLang,
  processDueGreetingFollowups,
  processIncomingDmBooking,
  recordDmMessage,
  splitTextToMaxChars,
  type DmBotOutcome,
  type DmConversationRow,
  type DmInteractiveButton,
  type DmStructuredReply,
} from './dmBookingBot.ts';
import {
  buildStorefrontIgBookingUrl,
  pickIgTokenSecrets,
  signIgBookingContextToken,
  type IgBookingTokenPayload,
} from './igLinkToken.ts';
import type { WorkersAiBinding } from './receiptVision.ts';

const ZERNIO_API_BASE = 'https://zernio.com/api/v1';
const ZERNIO_API_V2_BASE = 'https://zernio.com/api/v2';
const TURN_LEASE_TTL_MS = 25_000;

export interface ZernioEnv {
  DB: D1Database;
  AI?: WorkersAiBinding;
  DM_INTENT_MODEL?: string;
  AUTH_SECRET?: string;
  ZERNIO_API_KEY?: string;
  ZERNIO_WEBHOOK_SECRET?: string;
}

export interface ZernioConnectionRow {
  id: string;
  store_slug: string;
  platform?: string;
  zernio_profile_id: string;
  zernio_account_id: string | null;
  ig_handle: string;
  status: string;
  connected_at: string;
  updated_at: string;
}

export function normalizeZernioPlatform(raw?: unknown): DmChannelPlatform {
  return String(raw ?? '').trim().toLowerCase() === 'whatsapp' ? 'whatsapp' : 'instagram';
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
  baseUrl: string = ZERNIO_API_BASE,
): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}${path}`, {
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

async function resolveZernioAttachmentUrl(
  apiKey: string,
  params: {
    conversationId: string;
    platformMessageId: string;
    messageId: string;
    accountId: string;
    attachmentIndex: number;
  },
): Promise<string | null> {
  const candidates = [params.platformMessageId, params.messageId]
    .map((v) => v.trim())
    .filter((v, idx, arr) => Boolean(v) && arr.indexOf(v) === idx);

  const attachmentTimeout =
    typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(2200)
      : undefined;

  for (const msgKey of candidates) {
    try {
      const res = await zernioFetchJson(
        apiKey,
        `/inbox/conversations/${encodeURIComponent(params.conversationId)}/messages/${encodeURIComponent(msgKey)}/attachments/${params.attachmentIndex}?accountId=${encodeURIComponent(params.accountId)}&format=json`,
        { signal: attachmentTimeout },
      );
      if (res.ok && typeof res.data.url === 'string' && /^https?:\/\//i.test(res.data.url.trim())) {
        return res.data.url.trim();
      }
    } catch {
      // Try next candidate
    }
  }

  // Fallback: inspect recent messages on the thread in case messageId differs from platformMessageId
  try {
    const listTimeout =
      typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(2000)
        : undefined;
    const listRes = await zernioFetchJson(
      apiKey,
      `/inbox/conversations/${encodeURIComponent(params.conversationId)}/messages?accountId=${encodeURIComponent(params.accountId)}&limit=5`,
      { signal: listTimeout },
    );
    if (listRes.ok && Array.isArray(listRes.data.messages)) {
      const match = (listRes.data.messages as Array<Record<string, unknown>>).find((m) => {
        const mId = String(m.id ?? m._id ?? '').trim();
        const pId = String(m.platformMessageId ?? m.externalId ?? '').trim();
        return candidates.includes(mId) || candidates.includes(pId);
      });
      if (match && Array.isArray(match.attachments)) {
        const att = match.attachments[params.attachmentIndex] as Record<string, unknown> | undefined;
        const resolved = String(att?.url ?? '').trim();
        if (/^https?:\/\//i.test(resolved)) return resolved;
      }
    }
  } catch {
    // Ignore fallback errors
  }

  return null;
}

const WA_QUOTA_CACHE_TTL_MS = 5 * 60_000;

export interface ZernioSendResult {
  ok: boolean;
  httpStatus: number;
  upstreamStatus: number;
  externalMessageId: string;
  externalMessageIds?: string[];
  sentCount?: number;
  error: string;
  code: string;
  windowExpired: boolean;
}

async function recordDispatchedExternalIds(
  db: D1Database,
  accountId: string,
  extIds: Array<string | undefined | null>,
  nowIso: string,
): Promise<void> {
  const cleanAccount = accountId.trim();
  if (!cleanAccount) return;
  const seen = new Set<string>();
  for (const rawId of extIds) {
    const id = String(rawId ?? '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    await db
      .prepare('INSERT OR IGNORE INTO webhook_events (event_id, event_type, received_at) VALUES (?, ?, ?)')
      .bind(`sent_ext:${cleanAccount}:${id}`, 'outbound_sent', nowIso)
      .run()
      .catch(() => {});
  }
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
  channel: DmChannelPlatform = 'instagram',
): Pick<ZernioSendResult, 'httpStatus' | 'error' | 'code' | 'windowExpired'> {
  const platName = channel === 'whatsapp' ? 'WhatsApp' : 'Instagram';
  const detail = extractZernioErrorMessage(data);
  if (isInstagramWindowExpiredError(status, detail, data)) {
    return {
      httpStatus: 422,
      code: 'messaging_window_expired',
      windowExpired: true,
      error: `${platName}'s 24-hour messaging window has expired for this conversation. Wait for the client to send a new message or reply directly inside ${platName}.`,
    };
  }
  if (status === 404) {
    return {
      httpStatus: 404,
      code: 'thread_not_found',
      windowExpired: false,
      error: detail || `${platName} could not find this conversation thread anymore.`,
    };
  }
  if (status === 401 || status === 403) {
    return {
      httpStatus: 502,
      code: 'zernio_auth_error',
      windowExpired: false,
      error: detail
        ? `${platName} authorization error: ${detail}. Reconnect ${platName} in Settings if this continues.`
        : `${platName} authorization failed. Reconnect ${platName} in Settings.`,
    };
  }
  if (status === 429) {
    return {
      httpStatus: 429,
      code: 'rate_limited',
      windowExpired: false,
      error: `${platName} rate limit reached. Please wait a moment and try sending again.`,
    };
  }
  if (status >= 400 && status < 500) {
    return {
      httpStatus: 422,
      code: 'zernio_rejected',
      windowExpired: false,
      error: detail ? `${platName} rejected message: ${detail}` : `${platName} rejected this message (HTTP ${status}).`,
    };
  }
  return {
    httpStatus: 502,
    code: 'zernio_upstream_error',
    windowExpired: false,
    error: detail
      ? `${platName} messaging gateway error (${status}): ${detail}`
      : `${platName} messaging gateway failed (HTTP ${status || 502}).`,
  };
}

export async function sendZernioReplyDetailed(
  apiKey: string,
  conversationId: string,
  accountId: string,
  message: string,
  channel: DmChannelPlatform = 'instagram',
  opts?: { linkPreview?: boolean },
): Promise<ZernioSendResult> {
  const platName = channel === 'whatsapp' ? 'WhatsApp' : 'Instagram';
  const reqBody: Record<string, unknown> = { accountId, message };
  if (opts?.linkPreview === false) {
    reqBody.linkPreview = false;
  }
  let res: { ok: boolean; status: number; data: Record<string, unknown> };
  try {
    res = await zernioFetchJson(
      apiKey,
      `/inbox/conversations/${encodeURIComponent(conversationId)}/messages`,
      {
        method: 'POST',
        body: JSON.stringify(reqBody),
      },
    );
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Network failure';
    console.error(
      JSON.stringify({
        level: 'error',
        event: 'zernio_send_reply_network_error',
        channel,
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
      error: `Could not reach ${platName} messaging gateway. Please try again.`,
      code: 'zernio_network_error',
      windowExpired: false,
    };
  }

  if (!res.ok) {
    const classified = classifyZernioSendFailure(res.status, res.data, channel);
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
      sentCount: 0,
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
    ...(externalMessageId ? { externalMessageIds: [externalMessageId] } : {}),
    sentCount: 1,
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
  channel: DmChannelPlatform = 'instagram',
): Promise<boolean> {
  const res = await sendZernioReplyDetailed(apiKey, conversationId, accountId, message, channel);
  return res.ok;
}

function sliceSafeUtf16(value: string, maxUnits: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= maxUnits) return trimmed;
  let out = '';
  for (const ch of Array.from(trimmed)) {
    if (out.length + ch.length > maxUnits) break;
    out += ch;
  }
  return out.trim();
}

/**
 * Formats structured Zahya bot payloads for Zernio's WhatsApp Inbox API:
 * - Up to 3 reply buttons use top-level `buttons` (Zernio rejects `interactive.type: "button"`,
 *   converting top-level `buttons` to native WhatsApp Cloud API reply buttons).
 * - Link actions use `interactive: { type: "cta_url", ... }`.
 * - 4..10 quick options use `interactive: { type: "list", ... }`.
 */
function buildWhatsAppServiceListBodies(
  accountId: string,
  payload: DmStructuredReply,
): Array<Record<string, unknown>> {
  const elements = payload.template?.elements ?? [];
  if (elements.length === 0) return [];
  const isArabic = /[\u0600-\u06FF]/.test(payload.text || elements[0]?.title || '');
  const batches: Array<Array<(typeof elements)[number]>> = [];
  for (let i = 0; i < elements.length; i += 10) {
    batches.push(elements.slice(i, i + 10));
  }
  return batches.map((batch, bIdx) => ({
    accountId,
    interactive: {
      type: 'list',
      body: {
        text: sliceSafeUnicode(
          batches.length > 1
            ? `${(payload.text || (isArabic ? 'اختر الخدمة:' : 'Choose a service:')).trim()} (${bIdx + 1}/${batches.length})`
            : (payload.text || (isArabic ? 'اختر الخدمة:' : 'Choose a service:')).trim(),
          1024,
        ),
      },
      action: {
        button: isArabic ? 'اختر' : 'Choose',
        sections: [
          {
            title: isArabic ? 'الخدمات المتاحة' : 'Services',
            rows: batch.map((el, rIdx) => {
              const postbackBtn = el.buttons?.find((b) => b.type !== 'url');
              return {
                id: sliceSafeUtf16((postbackBtn?.payload || el.title || `svc_${bIdx}_${rIdx}`).trim(), 200),
                title: sliceSafeUtf16(el.title.trim() || `Service ${rIdx + 1}`, 24),
                ...(el.subtitle && el.subtitle.trim()
                  ? { description: sliceSafeUtf16(el.subtitle.trim(), 72) }
                  : {}),
              };
            }),
          },
        ],
      },
    },
  }));
}

export function buildWhatsAppZernioBodies(
  accountId: string,
  payload: DmStructuredReply,
  opts?: { includeCardType?: boolean; stripImages?: boolean },
): Array<Record<string, unknown>> {
  const includeCardType = opts?.includeCardType !== false;
  const stripImages = opts?.stripImages === true;

  const makeCtaUrlBody = (textBody: string, title: string, url: string): Record<string, unknown> => ({
    accountId,
    interactive: {
      type: 'cta_url',
      body: { text: sliceSafeUnicode(textBody.trim() || 'Open link:', 1024) },
      action: {
        name: 'cta_url',
        parameters: {
          display_text: sliceSafeUtf16(title.trim() || 'Open', 20),
          url,
        },
      },
    },
  });

  const makeReplyButtonsBody = (
    textBody: string,
    buttons: Array<{ title: string; payload?: string }>,
  ): Record<string, unknown> => {
    const usedTitles = new Set<string>();
    const cleanBtns = buttons.slice(0, 3).map((b, i) => {
      let title = sliceSafeUtf16(b.title.trim() || `Option ${i + 1}`, 20) || `Option ${i + 1}`;
      if (usedTitles.has(title)) {
        const suffix = ` ${i + 1}`;
        title = `${sliceSafeUtf16(title, Math.max(1, 20 - suffix.length))}${suffix}`;
      }
      usedTitles.add(title);
      return {
        type: 'postback',
        title,
        payload: sliceSafeUtf16((b.payload || b.title || `opt_${i + 1}`).trim(), 256),
      };
    });
    return {
      accountId,
      message: sliceSafeUnicode(textBody.trim() || 'Choose:', 1024),
      buttons: cleanBtns,
    };
  };

  if (!stripImages && payload.attachmentUrl && /^https:\/\//i.test(payload.attachmentUrl.trim())) {
    const imgUrl = payload.attachmentUrl.trim();
    const postbackBtns = (payload.buttons ?? []).filter((b) => b.type !== 'url');
    if (postbackBtns.length > 0) {
      return [
        {
          ...makeReplyButtonsBody(payload.text, postbackBtns),
          attachmentUrl: imgUrl,
          attachmentType: payload.attachmentType || 'image',
        },
      ];
    }
    return [
      {
        accountId,
        attachmentUrl: imgUrl,
        attachmentType: payload.attachmentType || 'image',
        ...(payload.text && payload.text.trim() ? { message: sliceSafeUnicode(payload.text.trim(), 1024) } : {}),
      },
    ];
  }

  if (payload.template && payload.template.type === 'generic' && payload.template.elements.length > 0) {
    const elements = payload.template.elements;
    if (elements.length === 1) {
      const firstEl = elements[0];
      const urlBtn = firstEl.buttons?.find((b) => b.type === 'url' && b.url);
      if (urlBtn?.url) {
        const bodyStr = [firstEl.title, firstEl.subtitle, payload.text].filter(Boolean).join('\n');
        return [makeCtaUrlBody(bodyStr, urlBtn.title, urlBtn.url)];
      }
      const postbackBtns = (firstEl.buttons ?? []).filter((b) => b.type !== 'url');
      if (postbackBtns.length > 0) {
        const cardText = [firstEl.title, firstEl.subtitle].filter((v) => v && v.trim()).join('\n');
        const headerImg =
          !stripImages && firstEl.imageUrl && /^https:\/\//i.test(firstEl.imageUrl.trim())
            ? firstEl.imageUrl.trim()
            : '';
        return [
          {
            ...makeReplyButtonsBody(cardText || payload.text || 'Service', postbackBtns),
            ...(headerImg ? { attachmentUrl: headerImg, attachmentType: 'image' } : {}),
          },
        ];
      }
    }

    const withImages = !stripImages && elements.every((el) => el.imageUrl && /^https:\/\//i.test(el.imageUrl.trim()));
    if (elements.length >= 2 && withImages) {
      const carouselBatches: Array<typeof elements> = [];
      let cursor = 0;
      while (cursor < elements.length) {
        const remaining = elements.length - cursor;
        if (remaining > 10) {
          const take = remaining === 11 ? 9 : 10;
          carouselBatches.push(elements.slice(cursor, cursor + take));
          cursor += take;
        } else {
          carouselBatches.push(elements.slice(cursor));
          break;
        }
      }

      const defaultPrompt = /[\u0600-\u06FF]/.test(payload.text || elements[0]?.title || '')
        ? 'اختر الخدمة التي تناسبك:'
        : 'Browse our services and pick one to book:';

      return carouselBatches.map((batch, bIdx) => ({
        accountId,
        interactive: {
          type: 'carousel',
          body: {
            text: sliceSafeUnicode(
              carouselBatches.length > 1
                ? `${(payload.text || defaultPrompt).trim()} (${bIdx + 1}/${carouselBatches.length})`
                : (payload.text || defaultPrompt).trim(),
              1024,
            ),
          },
          action: {
            cards: batch.map((el, idx) => {
              const cardBtns = el.buttons ?? [];
              const urlBtn = cardBtns.find((b) => b.type === 'url' && b.url);
              const postbackBtns = cardBtns.filter((b) => b.type !== 'url');
              const cardBodyText = sliceSafeUnicode(
                [el.title, el.subtitle].filter((v) => v && v.trim()).join('\n') || `Service ${idx + 1}`,
                160,
              );
              const headerObj = {
                type: 'image',
                image: { link: el.imageUrl!.trim() },
              };
              if (urlBtn?.url) {
                return {
                  card_index: idx,
                  ...(includeCardType ? { type: 'cta_url' } : {}),
                  header: headerObj,
                  body: { text: cardBodyText },
                  action: {
                    name: 'cta_url',
                    parameters: {
                      display_text: sliceSafeUtf16(urlBtn.title.trim() || 'Open', 20),
                      url: urlBtn.url,
                    },
                  },
                };
              }
              const replyBtns = (
                postbackBtns.length > 0 ? postbackBtns : [{ title: 'Select', payload: el.title }]
              ).slice(0, 2);
              return {
                card_index: idx,
                ...(includeCardType ? { type: 'quick_reply' } : {}),
                header: headerObj,
                body: { text: cardBodyText },
                action: {
                  buttons: replyBtns.map((b, bIdx2) => ({
                    type: 'quick_reply',
                    quick_reply: {
                      id: sliceSafeUtf16((b.payload || b.title || `card_${idx}_${bIdx2}`).trim(), 200),
                      title: sliceSafeUtf16(b.title.trim() || 'Select', 20),
                    },
                  })),
                },
              };
            }),
          },
        },
      }));
    }

    return buildWhatsAppServiceListBodies(accountId, payload);
  }

  if (payload.buttons && payload.buttons.length > 0) {
    const urlBtns = payload.buttons.filter((b) => b.type === 'url' && b.url);
    const postbackBtns = payload.buttons.filter((b) => b.type !== 'url');
    const isArabicBody = /[\u0600-\u06FF]/.test(payload.text);
    if (urlBtns.length > 0 && postbackBtns.length === 0) {
      return urlBtns.map((btn, idx) => {
        if (idx === 0) {
          return makeCtaUrlBody(payload.text, btn.title, btn.url!);
        }
        const followText =
          btn.waFollowBody?.trim() ||
          (isArabicBody
            ? '📍 موقع الموعد على خرائط Google:'
            : '📍 Studio location on Google Maps:');
        return makeCtaUrlBody(followText, btn.title, btn.url!);
      });
    }
    if (postbackBtns.length > 0 && urlBtns.length === 0) {
      return [makeReplyButtonsBody(payload.text, postbackBtns)];
    }
    if (urlBtns.length > 0 && postbackBtns.length > 0) {
      const followPrompt = isArabicBody ? 'أو اختر من هنا 👇' : 'Or choose an option 👇';
      return [
        ...urlBtns.map((btn, idx) =>
          makeCtaUrlBody(
            idx === 0
              ? payload.text
              : btn.waFollowBody?.trim() ||
                  (isArabicBody
                    ? '📍 موقع الموعد على خرائط Google:'
                    : '📍 Studio location on Google Maps:'),
            btn.title,
            btn.url!,
          ),
        ),
        makeReplyButtonsBody(followPrompt, postbackBtns),
      ];
    }
  }

  if (payload.quickReplies && payload.quickReplies.length > 0) {
    if (payload.quickReplies.length <= 3) {
      return [
        makeReplyButtonsBody(
          payload.text,
          payload.quickReplies.map((q) => ({ title: q.title, payload: q.payload })),
        ),
      ];
    }
    const isArabic = /[\u0600-\u06FF]/.test(payload.text);
    const listButton = payload.listButtonTitle?.trim()
      ? sliceSafeUtf16(payload.listButtonTitle.trim(), 20)
      : isArabic
        ? 'اختر'
        : 'Choose';
    return [
      {
        accountId,
        interactive: {
          type: 'list',
          body: { text: sliceSafeUnicode(payload.text.trim() || 'Choose:', 1024) },
          action: {
            button: listButton,
            sections: [
              {
                title: isArabic ? 'الخيارات' : 'Options',
                rows: payload.quickReplies.slice(0, 10).map((qr, i) => ({
                  id: sliceSafeUtf16(qr.payload || qr.title || `row_${i + 1}`, 200),
                  title: sliceSafeUtf16(qr.title.trim() || `Option ${i + 1}`, 24),
                  ...(qr.description && qr.description.trim()
                    ? { description: sliceSafeUtf16(qr.description.trim(), 72) }
                    : {}),
                })),
              },
            ],
          },
        },
      },
    ];
  }

  const plainBody = (payload.fallbackText || payload.text || '').trim();
  const chunks = splitTextToMaxChars(plainBody || 'Choose:', 900);
  return chunks.map((chunk) => ({ accountId, message: chunk }));
}

function buildSanitizedZernioBody(
  accountId: string,
  payload: DmStructuredReply,
  stripImages = false,
): Record<string, unknown> {
  if (payload.template && payload.template.type === 'generic' && payload.template.elements.length > 0) {
    const cleanElements = payload.template.elements.slice(0, 10).map((el) => {
      const cleanEl: Record<string, unknown> = {
        title: sliceSafeUnicode(el.title.trim() || 'Service', 80),
      };
      if (el.subtitle && el.subtitle.trim()) {
        cleanEl.subtitle = sliceSafeUnicode(el.subtitle.trim(), 80);
      }
      if (!stripImages && el.imageUrl && /^https:\/\//i.test(el.imageUrl.trim())) {
        cleanEl.imageUrl = el.imageUrl.trim();
      }
      if (el.buttons && el.buttons.length > 0) {
        cleanEl.buttons = el.buttons.slice(0, 3).map((b) => ({
          type: b.type === 'url' ? 'url' : 'postback',
          title: sliceSafeUnicode(b.title.trim() || 'Select', 20),
          ...(b.type === 'url' && b.url ? { url: b.url } : { payload: b.payload || b.title }),
        }));
      }
      return cleanEl;
    });
    return {
      accountId,
      template: {
        type: 'generic',
        elements: cleanElements,
      },
    };
  }

  if (payload.buttons && payload.buttons.length > 0) {
    return {
      accountId,
      message: sliceSafeUnicode(payload.text.trim() || 'Choose:', 640),
      buttons: payload.buttons.slice(0, 3).map((b) => ({
        type: b.type === 'url' ? 'url' : 'postback',
        title: sliceSafeUnicode(b.title.trim() || 'Select', 20),
        ...(b.type === 'url' && b.url ? { url: b.url } : { payload: b.payload || b.title }),
      })),
    };
  }

  if (payload.quickReplies && payload.quickReplies.length > 0) {
    return {
      accountId,
      message: sliceSafeUnicode(payload.text.trim() || 'Choose:', 900),
      quickReplies: payload.quickReplies.slice(0, 13).map((qr) => ({
        title: sliceSafeUnicode(qr.title.trim() || 'Option', 20),
        payload: qr.payload || qr.title,
      })),
    };
  }

  return {
    accountId,
    message: sliceSafeUnicode(payload.text, 900),
  };
}

export async function sendZernioStructuredMessage(
  apiKey: string,
  conversationId: string,
  accountId: string,
  payload: DmStructuredReply,
  opts?: { channel?: DmChannelPlatform },
): Promise<ZernioSendResult> {
  const channel: DmChannelPlatform = opts?.channel ?? 'instagram';
  const sendBody = async (bodyObj: Record<string, unknown>) =>
    zernioFetchJson(apiKey, `/inbox/conversations/${encodeURIComponent(conversationId)}/messages`, {
      method: 'POST',
      body: JSON.stringify(bodyObj),
    }).catch(() => ({ ok: false, status: 502, data: {} as Record<string, unknown> }));

  if (channel === 'whatsapp') {
    let totalSentCount = 0;
    const sentExtIds: string[] = [];
    const trySendWaBodies = async (
      bodies: Array<Record<string, unknown>>,
    ): Promise<{ lastOk: ZernioSendResult | null; failure: { status: number; data: Record<string, unknown> } | null }> => {
      let lastOk: ZernioSendResult | null = null;
      for (let idx = 0; idx < bodies.length; idx++) {
        const waBody = bodies[idx];
        const resWa = await sendBody(waBody);
        if (resWa.ok) {
          totalSentCount += 1;
          const extId = String(
            (resWa.data.message as Record<string, unknown> | undefined)?.id ?? resWa.data.id ?? '',
          ).trim();
          if (extId) sentExtIds.push(extId);
          lastOk = {
            ok: true,
            httpStatus: 200,
            upstreamStatus: resWa.status,
            externalMessageId: extId,
            externalMessageIds: [...sentExtIds],
            sentCount: totalSentCount,
            error: '',
            code: '',
            windowExpired: false,
          };
        } else {
          const interactiveObj = waBody.interactive as
            | {
                type?: string;
                body?: { text?: string };
                action?: { parameters?: { url?: string } };
              }
            | undefined;
          const followUrl =
            interactiveObj?.type === 'cta_url' ? (interactiveObj.action?.parameters?.url || '').trim() : '';
          if (idx > 0 && totalSentCount > 0 && followUrl && (resWa.status === 400 || resWa.status === 422)) {
            const followLabel = (interactiveObj?.body?.text || '').trim();
            const plainFollow = await sendZernioReplyDetailed(
              apiKey,
              conversationId,
              accountId,
              followLabel ? `${followLabel}\n${followUrl}` : followUrl,
              'whatsapp',
              { linkPreview: true },
            );
            if (plainFollow.ok) {
              totalSentCount += 1;
              if (plainFollow.externalMessageId) sentExtIds.push(plainFollow.externalMessageId);
              lastOk = {
                ok: true,
                httpStatus: 200,
                upstreamStatus: plainFollow.upstreamStatus,
                externalMessageId: sentExtIds[0] ?? plainFollow.externalMessageId,
                externalMessageIds: [...sentExtIds],
                sentCount: totalSentCount,
                error: '',
                code: '',
                windowExpired: false,
              };
              continue;
            }
          }
          return { lastOk: null, failure: { status: resWa.status, data: resWa.data } };
        }
      }
      return { lastOk, failure: null };
    };

    const waBodies = buildWhatsAppZernioBodies(accountId, payload);
    const attempt1 = await trySendWaBodies(waBodies);
    if (!attempt1.failure && attempt1.lastOk) {
      return { ...attempt1.lastOk, sentCount: totalSentCount, externalMessageIds: sentExtIds };
    }

    let firstFailure = attempt1.failure;
    if (firstFailure && (firstFailure.status === 400 || firstFailure.status === 422)) {
      if (payload.template && payload.template.type === 'generic' && payload.template.elements.length >= 2) {
        // Retry 1: omit card.type if Zernio/Meta rejects quick_reply card type field
        const attempt2 = await trySendWaBodies(
          buildWhatsAppZernioBodies(accountId, payload, { includeCardType: false }),
        );
        if (!attempt2.failure && attempt2.lastOk) {
          return { ...attempt2.lastOk, sentCount: totalSentCount, externalMessageIds: sentExtIds };
        }
        // Retry 2: convert multi-card carousel to native WhatsApp Interactive List so users still pick in-chat
        const listAttempt = await trySendWaBodies(buildWhatsAppServiceListBodies(accountId, payload));
        if (!listAttempt.failure && listAttempt.lastOk) {
          return { ...listAttempt.lastOk, sentCount: totalSentCount, externalMessageIds: sentExtIds };
        }
        firstFailure = listAttempt.failure ?? attempt2.failure ?? firstFailure;
      } else if (payload.attachmentUrl || payload.template) {
        // Retry without image header if media fetch fails cleanly (keeps reply buttons instead of dropping to plain text)
        const noImgBodies = buildWhatsAppZernioBodies(accountId, payload, { stripImages: true });
        if (noImgBodies.length > 0 && !(noImgBodies.length === 1 && noImgBodies[0].message === payload.fallbackText)) {
          const noImgAttempt = await trySendWaBodies(noImgBodies);
          if (!noImgAttempt.failure && noImgAttempt.lastOk) {
            return { ...noImgAttempt.lastOk, sentCount: totalSentCount, externalMessageIds: sentExtIds };
          }
        }
      }
    }

    const textFallbackWa = (payload.fallbackText || payload.text || '').trim();
    if (textFallbackWa && firstFailure && (firstFailure.status === 400 || firstFailure.status === 422)) {
      console.warn(
        JSON.stringify({
          level: 'warn',
          event: 'zernio_wa_interactive_fallback_to_text',
          accountId,
          conversationId,
          status: firstFailure.status,
          error: extractZernioErrorMessage(firstFailure.data) || null,
        }),
      );
      const chunks = splitTextToMaxChars(textFallbackWa, 900);
      let lastRes: ZernioSendResult = {
        ok: true,
        httpStatus: 200,
        upstreamStatus: 200,
        externalMessageId: '',
        externalMessageIds: sentExtIds,
        sentCount: totalSentCount,
        error: '',
        code: '',
        windowExpired: false,
      };
      for (const chunk of chunks) {
        lastRes = await sendZernioReplyDetailed(apiKey, conversationId, accountId, chunk, 'whatsapp', {
          linkPreview: false,
        });
        if (lastRes.ok) {
          totalSentCount += 1;
          if (lastRes.externalMessageId) sentExtIds.push(lastRes.externalMessageId);
        }
      }
      return { ...lastRes, sentCount: totalSentCount, externalMessageIds: sentExtIds };
    }
    const failStatus = firstFailure?.status ?? 502;
    const failData = firstFailure?.data ?? {};
    const classifiedWa = classifyZernioSendFailure(failStatus, failData, 'whatsapp');
    return {
      ok: false,
      httpStatus: classifiedWa.httpStatus,
      upstreamStatus: failStatus,
      externalMessageId: '',
      externalMessageIds: sentExtIds,
      sentCount: totalSentCount,
      error: classifiedWa.error,
      code: classifiedWa.code,
      windowExpired: classifiedWa.windowExpired,
    };
  }

  const firstBody = buildSanitizedZernioBody(accountId, payload, false);
  const res1 = await sendBody(firstBody);
  if (res1.ok) {
    const extId = String((res1.data.message as Record<string, unknown> | undefined)?.id ?? res1.data.id ?? '').trim();
    return {
      ok: true,
      httpStatus: 200,
      upstreamStatus: res1.status,
      externalMessageId: extId,
      ...(extId ? { externalMessageIds: [extId] } : {}),
      sentCount: 1,
      error: '',
      code: '',
      windowExpired: false,
    };
  }

  // Fallback 1: If a carousel had an unreachable image URL, retry cards cleanly without imageUrl
  if (payload.template && (res1.status === 400 || res1.status === 422)) {
    const noImgRes = await sendBody(buildSanitizedZernioBody(accountId, payload, true));
    if (noImgRes.ok) {
      return {
        ok: true,
        httpStatus: 200,
        upstreamStatus: noImgRes.status,
        externalMessageId: '',
        sentCount: 1,
        error: '',
        code: '',
        windowExpired: false,
      };
    }
  }

  // Fallback 1.5: If Messenger-style top-level `buttons` (button_template) returns 400/422 on an IG account,
  // retry once as a native 1-card `generic` template carrying those same up-to-3 buttons (confirmed working on IG).
  if (payload.buttons && payload.buttons.length > 0 && (res1.status === 400 || res1.status === 422)) {
    const cleanLines = payload.text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const cardTitle = sliceSafeUnicode(cleanLines[0] || 'Menu', 80);
    const cardSubtitle = cleanLines.length > 1 ? sliceSafeUnicode(cleanLines.slice(1).join(' '), 80) : undefined;
    const genericCardRes = await sendBody(
      buildSanitizedZernioBody(
        accountId,
        {
          text: payload.text,
          template: {
            type: 'generic',
            elements: [
              {
                title: cardTitle,
                ...(cardSubtitle ? { subtitle: cardSubtitle } : {}),
                buttons: payload.buttons.slice(0, 3),
              },
            ],
          },
        },
        true,
      ),
    );
    console.warn(
      JSON.stringify({
        level: genericCardRes.ok ? 'info' : 'warn',
        event: 'zernio_buttons_fallback_to_generic_card',
        accountId,
        conversationId,
        initialStatus: res1.status,
        fallbackOk: genericCardRes.ok,
        fallbackStatus: genericCardRes.status,
      }),
    );
    if (genericCardRes.ok) {
      return {
        ok: true,
        httpStatus: 200,
        upstreamStatus: genericCardRes.status,
        externalMessageId: String(
          (genericCardRes.data.message as Record<string, unknown> | undefined)?.id ?? genericCardRes.data.id ?? '',
        ).trim(),
        sentCount: 1,
        error: '',
        code: '',
        windowExpired: false,
      };
    }
  }

  // Fallback 2: If interactive cards/buttons/quickReplies are rejected (e.g. cold message requests),
  // seamlessly degrade to readable plain text so the client always receives a reply.
  const textFallbackBody = (payload.fallbackText || payload.text || '').trim();
  if (
    (payload.template || payload.buttons || payload.quickReplies) &&
    textFallbackBody &&
    (res1.status === 400 || res1.status === 422)
  ) {
    console.warn(
      JSON.stringify({
        level: 'warn',
        event: 'zernio_interactive_fallback_to_text',
        accountId,
        conversationId,
        status: res1.status,
        error: extractZernioErrorMessage(res1.data) || null,
      }),
    );
    const chunks = splitTextToMaxChars(textFallbackBody, 900);
    let fallbackSent = 0;
    let lastRes: ZernioSendResult = {
      ok: true,
      httpStatus: 200,
      upstreamStatus: 200,
      externalMessageId: '',
      sentCount: 0,
      error: '',
      code: '',
      windowExpired: false,
    };
    for (const chunk of chunks) {
      lastRes = await sendZernioReplyDetailed(apiKey, conversationId, accountId, chunk);
      if (lastRes.ok) fallbackSent += 1;
    }
    return { ...lastRes, sentCount: fallbackSent };
  }

  const classified = classifyZernioSendFailure(res1.status, res1.data);
  return {
    ok: false,
    httpStatus: classified.httpStatus,
    upstreamStatus: res1.status,
    externalMessageId: '',
    sentCount: 0,
    error: classified.error,
    code: classified.code,
    windowExpired: classified.windowExpired,
  };
}

export async function sendZernioCommentPrivateReply(
  apiKey: string,
  params: {
    postId: string;
    commentId: string;
    accountId: string;
    message: string;
    buttons?: DmInteractiveButton[];
    fallbackText?: string;
  },
): Promise<ZernioSendResult> {
  const cleanButtons = (params.buttons ?? []).slice(0, 3).map((b) => ({
    type: b.type === 'url' ? 'url' : 'postback',
    title: sliceSafeUnicode(b.title.trim() || 'Open', 20),
    ...(b.type === 'url' && b.url ? { url: b.url } : { payload: b.payload || b.title }),
  }));
  const endpoint = `/inbox/comments/${encodeURIComponent(params.postId)}/${encodeURIComponent(params.commentId)}/private-reply`;
  const sendBody = async (body: Record<string, unknown>) =>
    zernioFetchJson(apiKey, endpoint, {
      method: 'POST',
      body: JSON.stringify(body),
    }).catch(() => ({ ok: false, status: 502, data: {} as Record<string, unknown> }));

  const firstBody: Record<string, unknown> =
    cleanButtons.length > 0
      ? {
          accountId: params.accountId,
          message: sliceSafeUnicode(params.message, 640),
          buttons: cleanButtons,
        }
      : {
          accountId: params.accountId,
          message: sliceSafeUnicode(params.message, 900),
        };

  let res = await sendBody(firstBody);
  if (!res.ok && cleanButtons.length > 0 && (res.status === 400 || res.status === 422)) {
    res = await sendBody({
      accountId: params.accountId,
      message: sliceSafeUnicode((params.fallbackText || params.message).trim(), 900),
    });
  }

  if (!res.ok) {
    const classified = classifyZernioSendFailure(res.status, res.data);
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

  return {
    ok: true,
    httpStatus: 200,
    upstreamStatus: res.status,
    externalMessageId: String(res.data.messageId ?? res.data.id ?? '').trim(),
    error: '',
    code: '',
    windowExpired: false,
  };
}

export async function sendZernioPublicCommentReply(
  apiKey: string,
  params: { postId: string; commentId: string; accountId: string; message: string },
): Promise<boolean> {
  const cleanMsg = sliceSafeUnicode(params.message.trim(), MAX_IG_PUBLIC_COMMENT_LEN);
  if (!cleanMsg) return false;
  try {
    const res = await zernioFetchJson(
      apiKey,
      `/inbox/comments/${encodeURIComponent(params.postId)}`,
      {
        method: 'POST',
        body: JSON.stringify({
          accountId: params.accountId,
          commentId: params.commentId,
          message: cleanMsg,
        }),
      },
    );
    return res.ok;
  } catch {
    return false;
  }
}

export async function syncZernioInstagramIceBreakers(
  apiKey: string,
  accountId: string,
  iceBreakers: Array<{ question: string; payload: string }>,
): Promise<{ ok: boolean; error?: string }> {
  const cleanItems = iceBreakers
    .slice(0, 4)
    .map((item) => ({
      question: sliceSafeUnicode(item.question.trim(), 80),
      payload: item.payload.trim(),
    }))
    .filter((item) => item.question && item.payload);

  // Zernio v1 /accounts/{accountId}/instagram-ice-breakers validates snake_case `ice_breakers` (DELETE when cleared)
  const v1Res =
    cleanItems.length === 0
      ? await zernioFetchJson(
          apiKey,
          `/accounts/${encodeURIComponent(accountId)}/instagram-ice-breakers`,
          { method: 'DELETE' },
        ).catch(() => ({ ok: false, status: 0, data: {} as Record<string, unknown> }))
      : await zernioFetchJson(
          apiKey,
          `/accounts/${encodeURIComponent(accountId)}/instagram-ice-breakers`,
          {
            method: 'PUT',
            body: JSON.stringify({ ice_breakers: cleanItems }),
          },
        ).catch(() => ({ ok: false, status: 0, data: {} as Record<string, unknown> }));

  if (v1Res.ok) return { ok: true };

  if (v1Res.status === 404 || v1Res.status === 405 || v1Res.status === 0) {
    const v2Res = await zernioFetchJson(
      apiKey,
      `/accounts/${encodeURIComponent(accountId)}/messaging-profile`,
      {
        method: 'PATCH',
        body: JSON.stringify({ iceBreakers: cleanItems }),
      },
      ZERNIO_API_V2_BASE,
    ).catch(() => ({ ok: false, status: 0, data: {} as Record<string, unknown> }));
    if (v2Res.ok) return { ok: true };
    return {
      ok: false,
      error: extractZernioErrorMessage(v2Res.data) || `Instagram Ice Breakers sync failed (${v2Res.status || 'network'}).`,
    };
  }

  return {
    ok: false,
    error: extractZernioErrorMessage(v1Res.data) || `Instagram Ice Breakers sync failed (${v1Res.status}).`,
  };
}

export async function listZernioRecentInstagramPosts(
  apiKey: string,
  accountId: string,
): Promise<IgRecentPostSummary[]> {
  const emptyRes = { ok: false, status: 0, data: {} as Record<string, unknown> };
  const [commentsRes, postsRes] = await Promise.all([
    zernioFetchJson(
      apiKey,
      `/inbox/comments?accountId=${encodeURIComponent(accountId)}&limit=20`,
      { method: 'GET' },
    ).catch(() => emptyRes),
    zernioFetchJson(
      apiKey,
      `/posts?accountId=${encodeURIComponent(accountId)}&platform=instagram&limit=15`,
      { method: 'GET' },
    ).catch(() => emptyRes),
  ]);

  const byKey = new Map<string, IgRecentPostSummary>();
  const ingest = (raw: unknown) => {
    if (!raw || typeof raw !== 'object') return;
    const item = raw as Record<string, unknown>;
    const platPostId = String(item.platformPostId ?? item.mediaId ?? item.igMediaId ?? '').trim();
    const id = String(item.postId ?? item.id ?? item._id ?? platPostId).trim();
    const key = platPostId || id;
    if (!key) return;
    const existing = byKey.get(key);
    const caption = cleanIgSafeText(
      item.caption ?? item.content ?? item.text ?? item.title ?? existing?.caption ?? '',
      140,
      false,
    );
    const commentCount = Math.max(
      existing?.commentCount ?? 0,
      Number(item.commentCount ?? item.commentsCount ?? 0) || 0,
    );
    const mediaUrl = String(
      item.mediaUrl ??
        item.thumbnailUrl ??
        (Array.isArray(item.mediaItems) && item.mediaItems[0] && typeof item.mediaItems[0] === 'object'
          ? (item.mediaItems[0] as Record<string, unknown>).url
          : '') ??
        existing?.mediaUrl ??
        '',
    ).trim();
    const permalink = String(item.platformPostUrl ?? item.permalink ?? item.url ?? existing?.permalink ?? '').trim();
    const createdAt = String(item.createdAt ?? item.publishedAt ?? existing?.createdAt ?? '').trim();
    byKey.set(key, {
      id: id || platPostId,
      platformPostId: platPostId || id,
      caption,
      commentCount,
      permalink,
      mediaUrl,
      createdAt,
    });
  };

  const cArr = Array.isArray(commentsRes.data.posts)
    ? commentsRes.data.posts
    : Array.isArray(commentsRes.data.data)
      ? commentsRes.data.data
      : [];
  for (const row of cArr) ingest(row);

  const pArr = Array.isArray(postsRes.data.posts)
    ? postsRes.data.posts
    : Array.isArray(postsRes.data.data)
      ? postsRes.data.data
      : [];
  for (const row of pArr) ingest(row);

  return [...byKey.values()].slice(0, 20);
}

export async function checkAndSyncZernioCommentWebhook(
  apiKey: string,
  opts?: { syncIfMissing?: boolean },
): Promise<{ commentEnabled: boolean; statusNote: string }> {
  const emptyRes = { ok: false, status: 0, data: {} as Record<string, unknown> };
  const [whRes1, whRes2] = await Promise.all([
    zernioFetchJson(apiKey, '/webhooks/settings', { method: 'GET' }).catch(() => emptyRes),
    zernioFetchJson(apiKey, '/webhooks', { method: 'GET' }).catch(() => emptyRes),
  ]);
  const whData: Record<string, unknown> = whRes1.ok ? whRes1.data : whRes2.ok ? whRes2.data : {};
  const rawList = Array.isArray(whData.webhooks)
    ? whData.webhooks
    : Array.isArray(whData.data)
      ? whData.data
      : whData.url
        ? [whData]
        : [];
  const hooks = rawList.filter((w): w is Record<string, unknown> => Boolean(w && typeof w === 'object'));
  if (hooks.length === 0) {
    return {
      commentEnabled: false,
      statusNote: 'Automatic comment replies are not active yet. Click "Turn On Comment Replies" to enable them on Zahya.',
    };
  }
  const zahyaHook =
    hooks.find((h) => /\/api\/webhooks\/zernio/i.test(String(h.url ?? ''))) ?? hooks[0];
  const isEnabled = zahyaHook.isActive !== false && zahyaHook.enabled !== false;
  const rawEvents = Array.isArray(zahyaHook.events)
    ? zahyaHook.events.map((e) => String(e).trim())
    : [];
  if (isEnabled && rawEvents.includes('comment.received')) {
    return { commentEnabled: true, statusNote: 'Automatic comment replies are active on Zahya.' };
  }

  if (opts?.syncIfMissing) {
    const nextEvents = [...new Set([...rawEvents, 'message.received', 'comment.received'])];
    const hookId = String(zahyaHook.id ?? zahyaHook._id ?? '').trim();
    const updateBody = {
      ...(hookId ? { id: hookId, _id: hookId } : {}),
      ...(zahyaHook.name ? { name: zahyaHook.name } : {}),
      url: zahyaHook.url,
      events: nextEvents,
      isActive: true,
    };
    const put1 = await zernioFetchJson(apiKey, '/webhooks/settings', {
      method: 'PUT',
      body: JSON.stringify(updateBody),
    }).catch(() => emptyRes);
    if (put1.ok) {
      return { commentEnabled: true, statusNote: 'Automatic comment replies are now active on Zahya.' };
    }
    if (hookId) {
      const put2 = await zernioFetchJson(apiKey, `/webhooks/${encodeURIComponent(hookId)}`, {
        method: 'PUT',
        body: JSON.stringify(updateBody),
      }).catch(() => emptyRes);
      if (put2.ok) {
        return { commentEnabled: true, statusNote: 'Automatic comment replies are now active on Zahya.' };
      }
    }
    return {
      commentEnabled: false,
      statusNote: 'Could not enable automatic comment replies on Zahya yet. Please try again in a moment.',
    };
  }

  return {
    commentEnabled: false,
    statusNote: 'Automatic comment replies are not turned on yet.',
  };
}

export async function resolveZernioThreadIdForSender(
  apiKey: string,
  params: { accountId: string; senderId: string; senderUsername?: string; channel?: DmChannelPlatform },
): Promise<string> {
  const channel: DmChannelPlatform = params.channel ?? 'instagram';
  try {
    const res = await zernioFetchJson(
      apiKey,
      `/inbox/conversations?accountId=${encodeURIComponent(params.accountId)}&platform=${encodeURIComponent(channel)}&limit=40`,
      { method: 'GET' },
    );
    if (!res.ok) return '';
    const list = Array.isArray(res.data.conversations)
      ? res.data.conversations
      : Array.isArray(res.data.data)
        ? res.data.data
        : [];
    const targetUsername = (params.senderUsername ?? '').trim().replace(/^@+/, '').toLowerCase();
    for (const raw of list) {
      if (!raw || typeof raw !== 'object') continue;
      const conv = raw as Record<string, unknown>;
      const convId = String(conv.id ?? conv._id ?? '').trim();
      if (!convId) continue;
      const platConv = String(conv.platformConversationId ?? '').trim();
      const participants = Array.isArray(conv.participants) ? conv.participants : [];
      const sender = conv.sender && typeof conv.sender === 'object' ? [conv.sender] : [];
      const matched =
        (params.senderId && platConv.includes(params.senderId)) ||
        [...participants, ...sender].some((p) => {
          if (!p || typeof p !== 'object') return false;
          const rec = p as Record<string, unknown>;
          const pid = String(rec.id ?? rec._id ?? rec.phoneNumber ?? rec.phone ?? '').trim();
          const pun = String(rec.username ?? '').trim().replace(/^@+/, '').toLowerCase();
          return (params.senderId && pid === params.senderId) || (targetUsername && pun === targetUsername);
        });
      if (matched) return convId;
    }
  } catch {
    // Best-effort lookup only.
  }
  return '';
}

function normalizeHandle(raw: string, platform: DmChannelPlatform = 'instagram'): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (platform === 'whatsapp') {
    return trimmed.replace(/^@+/, '').slice(0, 64);
  }
  const cleanIg = trimmed.replace(/^@+/, '');
  return cleanIg ? `@${cleanIg.toLowerCase()}` : '';
}

function extractZernioAccountHandle(
  rec: Record<string, unknown>,
  platform: DmChannelPlatform,
  fallback = '',
): string {
  const raw =
    platform === 'whatsapp'
      ? rec.phoneNumber ?? rec.displayPhoneNumber ?? rec.phone ?? rec.username ?? rec.handle ?? rec.displayName ?? rec.name ?? fallback
      : rec.username ?? rec.handle ?? rec.displayName ?? fallback;
  return normalizeHandle(String(raw ?? ''), platform);
}

async function recordWhatsappExtraUnits(
  db: D1Database,
  entry: {
    storeSlug: string;
    accountId: string;
    conversationId: string;
    extraUnits: number;
    createdAt?: string;
  },
): Promise<void> {
  const units = Math.trunc(entry.extraUnits);
  if (!units) return;
  const id = `waeu_${crypto.randomUUID().replace(/-/g, '')}`;
  await db
    .prepare(
      `INSERT INTO whatsapp_extra_message_units (
        id, store_slug, zernio_account_id, conversation_id, extra_units, created_at
      ) VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      entry.storeSlug,
      entry.accountId,
      entry.conversationId,
      units,
      entry.createdAt || new Date().toISOString(),
    )
    .run()
    .catch(() => {});
}

export async function loadWhatsAppMonthlyQuota(
  db: D1Database,
  opts: {
    storeSlug: string;
    accountId?: string;
    connected?: boolean;
    apiKey?: string;
    syncRequested?: boolean;
    nowIso?: string;
  },
): Promise<WhatsAppQuotaSummary> {
  const nowParsed = opts.nowIso ? Date.parse(opts.nowIso) : NaN;
  const nowMs = Number.isFinite(nowParsed) ? nowParsed : Date.now();
  const d = new Date(nowMs);
  const year = d.getUTCFullYear();
  const monthZero = d.getUTCMonth();
  const periodMonth = `${year}-${String(monthZero + 1).padStart(2, '0')}`;
  const monthStartMs = Date.UTC(year, monthZero, 1, 0, 0, 0, 0);
  const periodStart = new Date(monthStartMs).toISOString();
  const resetsAt = new Date(Date.UTC(year, monthZero + 1, 1, 0, 0, 0, 0)).toISOString();
  const accountId = (opts.accountId ?? '').trim();

  const [baseRow, extraRow, convoRow, cachedRow] = await Promise.all([
    db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM dm_messages m
         JOIN dm_conversations c ON c.id = m.conversation_id
         WHERE m.store_slug = ?
           AND m.direction = 'outbound'
           AND m.sender_role IN ('bot', 'staff')
           AND m.created_at >= ?
           AND COALESCE(NULLIF(c.platform, ''), 'instagram') = 'whatsapp'
           AND (? = '' OR m.zernio_account_id = ?)`,
      )
      .bind(opts.storeSlug, periodStart, accountId, accountId)
      .first<{ cnt?: number }>()
      .catch(() => null),
    db
      .prepare(
        `SELECT COALESCE(SUM(extra_units), 0) AS cnt
         FROM whatsapp_extra_message_units
         WHERE store_slug = ?
           AND created_at >= ?
           AND (? = '' OR zernio_account_id = ?)`,
      )
      .bind(opts.storeSlug, periodStart, accountId, accountId)
      .first<{ cnt?: number }>()
      .catch(() => null),
    db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM dm_conversations
         WHERE store_slug = ?
           AND COALESCE(NULLIF(platform, ''), 'instagram') = 'whatsapp'
           AND last_message_at >= ?
           AND (? = '' OR zernio_account_id = ?)`,
      )
      .bind(opts.storeSlug, periodStart, accountId, accountId)
      .first<{ cnt?: number }>()
      .catch(() => null),
    accountId
      ? db
          .prepare(
            'SELECT * FROM whatsapp_monthly_quota_cache WHERE connection_key = ? AND month_key = ? LIMIT 1',
          )
          .bind(`${opts.storeSlug}:${accountId}`, periodMonth)
          .first<{
            meta_service_used?: number | null;
            meta_total_cost?: number;
            meta_currency?: string;
            messaging_limit_tier?: string;
            quality_rating?: string;
            synced_at?: string;
          }>()
          .catch(() => null)
      : Promise.resolve(null),
  ]);

  const zahyaLoggedUsed = Math.max(0, Number(baseRow?.cnt ?? 0) + Number(extraRow?.cnt ?? 0));
  const activeConversationsMonth = Math.max(0, Number(convoRow?.cnt ?? 0));

  let metaReportedUsed: number | null =
    cachedRow && typeof cachedRow.meta_service_used === 'number' && Number.isFinite(cachedRow.meta_service_used)
      ? Math.max(0, Math.round(cachedRow.meta_service_used))
      : null;
  let metaCost = Number(cachedRow?.meta_total_cost ?? 0) || 0;
  let metaCurrency = String(cachedRow?.meta_currency ?? '');
  let messagingLimitTier = String(cachedRow?.messaging_limit_tier ?? '');
  let qualityRating = String(cachedRow?.quality_rating ?? '');
  let syncedAt = String(cachedRow?.synced_at ?? '');

  const syncedMs = syncedAt ? Date.parse(syncedAt) : 0;
  const cacheStale = !syncedMs || !Number.isFinite(syncedMs) || nowMs - syncedMs > WA_QUOTA_CACHE_TTL_MS;
  const apiKey = (opts.apiKey ?? '').trim();

  if (accountId && apiKey && opts.connected && (opts.syncRequested || !cachedRow || cacheStale)) {
    const analyticsEndIso = new Date(Math.max(nowMs, monthStartMs + 60_000)).toISOString();
    const signal =
      typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(2500)
        : undefined;
    const [pricingRes, infoRes] = await Promise.all([
      zernioFetchJson(
        apiKey,
        `/whatsapp/pricing-analytics?accountId=${encodeURIComponent(accountId)}&start=${encodeURIComponent(periodStart)}&end=${encodeURIComponent(analyticsEndIso)}&granularity=DAILY&dimensions=PRICING_TYPE,PRICING_CATEGORY&metricTypes=COST,VOLUME&pricingCategories=SERVICE`,
        { signal },
      ).catch(() => ({ ok: false, status: 502, data: {} as Record<string, unknown> })),
      zernioFetchJson(apiKey, `/whatsapp/number-info?accountId=${encodeURIComponent(accountId)}`, {
        signal,
      }).catch(() => ({ ok: false, status: 502, data: {} as Record<string, unknown> })),
    ]);

    let updatedMeta = false;
    if (pricingRes.ok && Array.isArray(pricingRes.data.dataPoints)) {
      let volSum = 0;
      let costSum = 0;
      for (const rawDp of pricingRes.data.dataPoints) {
        if (!rawDp || typeof rawDp !== 'object') continue;
        const dp = rawDp as Record<string, unknown>;
        const pType = String(dp.pricingType ?? '').trim().toUpperCase();
        const pCat = String(dp.pricingCategory ?? '').trim().toUpperCase();
        if (pType === 'FREE_ENTRY_POINT') continue;
        if (pType === 'FREE_CUSTOMER_SERVICE' || pCat === 'SERVICE' || (!pType && !pCat)) {
          const v = Number(dp.volume ?? 0);
          const c = Number(dp.cost ?? 0);
          if (Number.isFinite(v) && v > 0) volSum += v;
          if (Number.isFinite(c) && c > 0) costSum += c;
        }
      }
      metaReportedUsed = Math.max(0, Math.round(volSum));
      metaCost = Math.round(costSum * 10000) / 10000;
      metaCurrency = String(pricingRes.data.currency ?? '').trim().toUpperCase();
      updatedMeta = true;
    }

    if (infoRes.ok && infoRes.data.phone && typeof infoRes.data.phone === 'object') {
      const phoneObj = infoRes.data.phone as Record<string, unknown>;
      const qr = String(phoneObj.quality_rating ?? '').trim().toUpperCase();
      const tier = String(phoneObj.messaging_limit_tier ?? '').trim().toUpperCase();
      if (qr) qualityRating = qr;
      if (tier) messagingLimitTier = tier;
      updatedMeta = true;
    }

    if (updatedMeta) {
      syncedAt = new Date(nowMs).toISOString();
      await db
        .prepare(
          `INSERT INTO whatsapp_monthly_quota_cache (
            connection_key, store_slug, zernio_account_id, month_key,
            meta_service_used, meta_total_cost, meta_currency,
            messaging_limit_tier, quality_rating, synced_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(connection_key) DO UPDATE SET
            store_slug = excluded.store_slug,
            zernio_account_id = excluded.zernio_account_id,
            month_key = excluded.month_key,
            meta_service_used = excluded.meta_service_used,
            meta_total_cost = excluded.meta_total_cost,
            meta_currency = excluded.meta_currency,
            messaging_limit_tier = excluded.messaging_limit_tier,
            quality_rating = excluded.quality_rating,
            synced_at = excluded.synced_at`,
        )
        .bind(
          `${opts.storeSlug}:${accountId}`,
          opts.storeSlug,
          accountId,
          periodMonth,
          metaReportedUsed,
          metaCost,
          metaCurrency,
          messagingLimitTier,
          qualityRating,
          syncedAt,
        )
        .run()
        .catch(() => {});
    }
  }

  const usedCount = metaReportedUsed !== null ? Math.max(metaReportedUsed, zahyaLoggedUsed) : zahyaLoggedUsed;
  const remainingCount = Math.max(0, WHATSAPP_FREE_MONTHLY_LIMIT - usedCount);
  const overageCount = Math.max(0, usedCount - WHATSAPP_FREE_MONTHLY_LIMIT);
  const source: WhatsAppQuotaSummary['source'] =
    metaReportedUsed !== null && zahyaLoggedUsed > 0
      ? 'meta_and_zahya'
      : metaReportedUsed !== null
        ? 'meta_analytics'
        : 'zahya_log';

  return {
    monthlyLimit: WHATSAPP_FREE_MONTHLY_LIMIT,
    usedCount,
    remainingCount,
    overageCount,
    zahyaLoggedUsed,
    metaReportedUsed,
    activeConversationsMonth,
    periodMonth,
    periodStart,
    resetsAt,
    syncedAt,
    source,
    qualityRating,
    messagingLimitTier,
    metaCost,
    metaCurrency,
  };
}

function mapConnectionStatus(
  row: ZernioConnectionRow | null,
  platform: DmChannelPlatform = 'instagram',
  whatsappQuota?: WhatsAppQuotaSummary,
): InstagramConnectionStatus {
  const effectivePlatform = row?.platform ? normalizeZernioPlatform(row.platform) : platform;
  if (!row || row.status === 'disconnected') {
    return {
      platform: effectivePlatform,
      connected: false,
      status: row?.status === 'disconnected' ? 'disconnected' : 'not_connected',
      igHandle: '',
      connectedAt: '',
      updatedAt: row?.updated_at ?? '',
      ...(whatsappQuota ? { whatsappQuota } : {}),
    };
  }
  const connected = row.status === 'connected' && Boolean(row.zernio_account_id);
  return {
    platform: effectivePlatform,
    connected,
    status: connected ? 'connected' : row.status === 'connecting' ? 'connecting' : 'not_connected',
    igHandle: row.ig_handle ? normalizeHandle(row.ig_handle, effectivePlatform) : '',
    connectedAt: row.connected_at || '',
    updatedAt: row.updated_at || '',
    ...(whatsappQuota ? { whatsappQuota } : {}),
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
  if (rawRole === 'staff' || rawRole === 'bot' || rawRole === 'client' || rawRole === 'phone_app' || rawRole === 'note') {
    return rawRole;
  }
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
      if (list.length >= 60) continue;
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
  const rowPlatform = normalizeZernioPlatform(row.platform);
  const recentMessages = messages && messages.length > 0 ? messages : buildFallbackMessagesForRow(row);
  return {
    id: row.id,
    storeSlug: row.store_slug,
    platform: rowPlatform,
    senderId: row.sender_id,
    threadId: row.thread_id,
    state: row.state,
    senderName:
      row.sender_name ||
      (row.sender_username
        ? rowPlatform === 'whatsapp'
          ? row.sender_username
          : `@${row.sender_username}`
        : rowPlatform === 'whatsapp'
          ? 'WhatsApp Client'
          : 'Instagram Client'),
    senderUsername: row.sender_username || '',
    lastMessageText: row.last_message_text || '',
    handoffReason: row.handoff_reason || '',
    alertType:
      row.alert_type === 'greeting_no_reply' || row.alert_type === 'human_handoff'
        ? row.alert_type
        : row.handoff_paused
          ? 'human_handoff'
          : '',
    greetingSentAt: row.greeting_sent_at || '',
    followupTriggeredAt: row.followup_triggered_at || '',
    draftServiceId: row.draft_service_id || '',
    draftDate: row.draft_date || '',
    draftTime: row.draft_time || '',
    handoffPaused: Boolean(row.handoff_paused),
    lastMessageAt: row.last_message_at,
    recentMessages,
  };
}

export type DmCategoryTag = CrmCategoryTag;

export type DmConversationFilter =
  | 'all'
  | 'paused'
  | 'questions'
  | 'complaints'
  | 'no_reply'
  | 'booked';

export function sanitizeExternalDmText(raw: string): string {
  return String(raw ?? '')
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '')
    .trim();
}

export function classifyDmCategoryTag(
  row: Pick<DmConversationRow, 'state' | 'handoff_paused' | 'handoff_reason' | 'alert_type' | 'draft_flow_mode'>,
): DmCategoryTag {
  const reason = (row.handoff_reason || '').toLowerCase();
  const state = (row.state || '').trim();
  if (/(complaint|شكوى|issue)/.test(reason)) return 'complaint';
  if (/(question|inquir|unanswerable|استفسار)/.test(reason)) return 'question';
  if (row.alert_type === 'greeting_no_reply') return 'no_reply';
  if (row.handoff_paused === 1 || state === 'handoff') return 'staff_handoff';
  if (state === 'booked') return 'booked';
  if (
    state.startsWith('awaiting_cancel') ||
    row.draft_flow_mode === 'cancel' ||
    row.draft_flow_mode === 'reschedule'
  ) {
    return 'cancel_reschedule';
  }
  return 'booking_flow';
}

function describeJourneyStage(stateRaw: string | undefined | null, draftFlowMode?: string): string {
  const state = (stateRaw || '').trim();
  if (state === 'awaiting_menu') return 'Viewing main menu';
  if (state === 'awaiting_service') return 'Browsing service list';
  if (state === 'awaiting_cart') return 'Selecting multiple services';
  if (state === 'awaiting_date') {
    return draftFlowMode === 'reschedule' ? 'Choosing new date to reschedule' : 'Picking appointment date';
  }
  if (state === 'awaiting_time') {
    return draftFlowMode === 'reschedule' ? 'Choosing new time to reschedule' : 'Picking appointment time';
  }
  if (state === 'awaiting_name') return 'Entering full name';
  if (state === 'awaiting_phone') return 'Entering phone/WhatsApp number';
  if (state === 'awaiting_confirm') {
    return draftFlowMode === 'reschedule' ? 'Confirming reschedule summary' : 'Confirming booking summary';
  }
  if (state === 'awaiting_deposit_receipt') return 'Waiting for deposit receipt photo';
  if (state === 'booked') return 'Booking completed / linked';
  if (state === 'awaiting_cancel_phone') return 'Cancel/reschedule: entering phone lookup';
  if (state === 'awaiting_cancel_action') return 'Cancel/reschedule: choosing cancel or reschedule';
  if (state === 'awaiting_cancel_choice') return 'Cancel/reschedule: choosing from multiple bookings';
  if (state === 'awaiting_cancel_confirm_single' || state === 'awaiting_cancel_confirm_multi') {
    return 'Confirming permanent booking cancellation';
  }
  if (state === 'handoff') return 'Paused with live staff (Questions/Complaints/Support)';
  return 'Started DM chat';
}

function formatNormalizedIgHandle(raw: string | undefined | null): string {
  const clean = (raw || '').trim().replace(/^@+/, '');
  return clean ? `@${clean}` : '';
}

export async function loadDmConversationsForStore(
  db: D1Database,
  provider: { id: string; slug: string },
  opts?: { filter?: DmConversationFilter; search?: string; limit?: number },
) {
  await processDueGreetingFollowups(db, { storeSlug: provider.slug }).catch(() => {});

  const [convoRes, svcRes] = await Promise.all([
    db
      .prepare(
        'SELECT * FROM dm_conversations WHERE store_slug = ? ORDER BY last_message_at DESC LIMIT 200',
      )
      .bind(provider.slug)
      .all<DmConversationRow>(),
    db
      .prepare('SELECT id, title FROM services WHERE provider_id = ?')
      .bind(provider.id)
      .all<Pick<ServiceRow, 'id' | 'title'>>(),
  ]);

  const serviceTitleById = new Map<string, string>();
  for (const s of svcRes.results ?? []) {
    serviceTitleById.set(s.id, s.title);
  }

  const filter: DmConversationFilter = opts?.filter ?? 'all';
  const searchNorm = (opts?.search ?? '').trim().toLowerCase().replace(/^@+/, '');
  const limit = Math.max(1, Math.min(50, Number(opts?.limit) || 20));

  const items: Array<{
    conversationId: string;
    clientName: string;
    igUsername: string;
    categoryTag: DmCategoryTag;
    journeyState: string;
    journeyStageLabel: string;
    draftServices: string[];
    draftDate: string;
    draftTime: string;
    draftFlowMode: string;
    handoffPaused: boolean;
    handoffReason: string;
    alertType: string;
    linkedBookingId: string;
    lastMessagePreview: string;
    lastMessageAt: string;
  }> = [];

  for (const row of convoRes.results ?? []) {
    const tag = classifyDmCategoryTag(row);
    if (filter === 'paused' && row.handoff_paused !== 1) continue;
    if (filter === 'questions' && tag !== 'question') continue;
    if (filter === 'complaints' && tag !== 'complaint') continue;
    if (filter === 'no_reply' && tag !== 'no_reply') continue;
    if (filter === 'booked' && row.state !== 'booked' && !row.last_booking_id) continue;

    const handle = formatNormalizedIgHandle(row.sender_username);
    const clientName =
      sanitizeExternalDmText(row.sender_name || '') || handle || 'Instagram Client';
    if (searchNorm) {
      const hay = `${clientName} ${handle} ${row.last_booking_id || ''} ${row.handoff_reason || ''} ${row.last_message_text || ''}`.toLowerCase();
      if (!hay.includes(searchNorm)) continue;
    }

    const draftServiceTitles = (row.draft_service_id || '')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean)
      .map((id) => serviceTitleById.get(id) ?? id);

    items.push({
      conversationId: row.id,
      clientName,
      igUsername: handle,
      categoryTag: tag,
      journeyState: row.state,
      journeyStageLabel: describeJourneyStage(row.state, row.draft_flow_mode),
      draftServices: draftServiceTitles,
      draftDate: row.draft_date || '',
      draftTime: row.draft_time || '',
      draftFlowMode: row.draft_flow_mode || 'book',
      handoffPaused: row.handoff_paused === 1,
      handoffReason: sanitizeExternalDmText(row.handoff_reason || ''),
      alertType: row.alert_type || '',
      linkedBookingId: row.last_booking_id || '',
      lastMessagePreview: sliceSafeUnicode(sanitizeExternalDmText(row.last_message_text || ''), 160),
      lastMessageAt: row.last_message_at || '',
    });

    if (items.length >= limit) break;
  }

  return items;
}

export async function loadSingleDmConversationDetail(
  db: D1Database,
  provider: { id: string; slug: string },
  query: {
    conversationId?: string;
    igUsername?: string;
    bookingId?: string;
    messageLimit?: number;
  },
) {
  let convo: DmConversationRow | null = null;
  const convoId = (query.conversationId ?? '').trim();
  const handleQuery = (query.igUsername ?? '').trim().replace(/^@+/, '').toLowerCase();
  const bookingId = (query.bookingId ?? '').trim();

  if (convoId) {
    convo = await db
      .prepare('SELECT * FROM dm_conversations WHERE id = ? AND store_slug = ? LIMIT 1')
      .bind(convoId, provider.slug)
      .first<DmConversationRow>();
  } else if (handleQuery) {
    const allRes = await db
      .prepare('SELECT * FROM dm_conversations WHERE store_slug = ? ORDER BY last_message_at DESC LIMIT 100')
      .bind(provider.slug)
      .all<DmConversationRow>();
    convo =
      (allRes.results ?? []).find(
        (c) => (c.sender_username || '').trim().replace(/^@+/, '').toLowerCase() === handleQuery,
      ) ?? null;
  } else if (bookingId) {
    const bk = await db
      .prepare('SELECT id, ig_sender_id, ig_username FROM bookings WHERE id = ? AND provider_id = ? LIMIT 1')
      .bind(bookingId, provider.id)
      .first<Pick<BookingRow, 'id' | 'ig_sender_id' | 'ig_username'>>();
    if (bk) {
      const allRes = await db
        .prepare('SELECT * FROM dm_conversations WHERE store_slug = ? ORDER BY last_message_at DESC LIMIT 100')
        .bind(provider.slug)
        .all<DmConversationRow>();
      const bkHandle = (bk.ig_username || '').trim().replace(/^@+/, '').toLowerCase();
      convo =
        (allRes.results ?? []).find(
          (c) =>
            c.last_booking_id === bk.id ||
            (Boolean(bk.ig_sender_id) && c.sender_id === bk.ig_sender_id) ||
            (Boolean(bkHandle) && (c.sender_username || '').trim().replace(/^@+/, '').toLowerCase() === bkHandle),
        ) ?? null;
    }
  }

  if (!convo) return null;

  const msgLimit = Math.max(1, Math.min(30, Number(query.messageLimit) || 20));
  const [msgRes, svcRes, bkRes] = await Promise.all([
    db
      .prepare(
        'SELECT * FROM dm_messages WHERE store_slug = ? AND conversation_id = ? ORDER BY created_at DESC LIMIT ?',
      )
      .bind(provider.slug, convo.id, msgLimit)
      .all<DmMessageDbRow>(),
    db
      .prepare('SELECT id, title FROM services WHERE provider_id = ?')
      .bind(provider.id)
      .all<Pick<ServiceRow, 'id' | 'title'>>(),
    db
      .prepare('SELECT * FROM bookings WHERE provider_id = ? ORDER BY created_at DESC LIMIT 100')
      .bind(provider.id)
      .all<BookingRow>(),
  ]);

  const serviceTitleById = new Map<string, string>();
  for (const s of svcRes.results ?? []) {
    serviceTitleById.set(s.id, s.title);
  }

  const rawMsgs = msgRes.results ?? [];
  const messages =
    rawMsgs.length > 0
      ? [...rawMsgs]
          .sort(
            (a, b) =>
              a.created_at.localeCompare(b.created_at) ||
              (a.direction === b.direction ? 0 : a.direction === 'inbound' ? -1 : 1),
          )
          .map((m) => {
            const dir: 'inbound' | 'outbound' = m.direction === 'outbound' ? 'outbound' : 'inbound';
            const role = normalizeMessageRole(m.sender_role, dir);
            return {
              id: m.id,
              direction: dir,
              senderRole: role,
              senderName: sanitizeExternalDmText(m.sender_name || (dir === 'inbound' ? 'Instagram Client' : 'Staff')),
              untrustedClientText: role === 'client',
              bodyText: sanitizeExternalDmText(m.body_text),
              createdAt: m.created_at,
            };
          })
      : buildFallbackMessagesForRow(convo).map((m) => ({
          ...m,
          senderName: sanitizeExternalDmText(m.senderName),
          untrustedClientText: m.senderRole === 'client',
          bodyText: sanitizeExternalDmText(m.bodyText),
        }));

  const normalizedHandle = (convo.sender_username || '').trim().replace(/^@+/, '').toLowerCase();
  const linkedBookings = (bkRes.results ?? [])
    .filter(
      (b) =>
        b.id === convo!.last_booking_id ||
        (Boolean(convo!.sender_id) && b.ig_sender_id === convo!.sender_id) ||
        (Boolean(normalizedHandle) &&
          (b.ig_username || '').trim().replace(/^@+/, '').toLowerCase() === normalizedHandle),
    )
    .slice(0, 10)
    .map(mapBookingRow);

  const handle = formatNormalizedIgHandle(convo.sender_username);
  return {
    conversation: {
      conversationId: convo.id,
      clientName: sanitizeExternalDmText(convo.sender_name || '') || handle || 'Instagram Client',
      igUsername: handle,
      categoryTag: classifyDmCategoryTag(convo),
      journeyState: convo.state,
      journeyStageLabel: describeJourneyStage(convo.state, convo.draft_flow_mode),
      draftServices: (convo.draft_service_id || '')
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean)
        .map((id) => serviceTitleById.get(id) ?? id),
      draftDate: convo.draft_date || '',
      draftTime: convo.draft_time || '',
      draftFlowMode: convo.draft_flow_mode || 'book',
      handoffPaused: convo.handoff_paused === 1,
      handoffReason: sanitizeExternalDmText(convo.handoff_reason || ''),
      alertType: convo.alert_type || '',
      lastBookingId: convo.last_booking_id || '',
      lastMessageAt: convo.last_message_at || '',
    },
    linkedBookings,
    messages,
  };
}

export async function sendStaffDmReplyForStore(
  env: ZernioEnv,
  provider: { id: string; slug: string; name: string },
  actor: {
    staffDisplayName: string;
    staffMemberId?: string | null;
    clerkUserId?: string | null;
    via: 'admin' | 'mcp';
  },
  input: {
    conversationId: string;
    message: string;
    expectedClient?: string;
  },
  bumpSyncVersion: (db: D1Database, providerId: string) => Promise<void>,
  deps: HandoffRouteDeps = {},
): Promise<
  | {
      ok: true;
      id: string;
      handoffPaused: boolean;
      sentAt: string;
      externalMessageId: string | null;
      message: DmThreadMessage;
      thread: DmHandoffThread;
    }
  | {
      ok: false;
      httpStatus: number;
      error: string;
      code?: string;
      windowExpired?: boolean;
      handoffPaused?: boolean;
    }
> {
  const cleanMsg = sanitizeExternalDmText(input.message);
  if (!cleanMsg) {
    return { ok: false, httpStatus: 400, error: 'Enter a DM reply message before sending.' };
  }
  if (cleanMsg.length > 900) {
    return { ok: false, httpStatus: 400, error: 'Instagram DM replies must be 900 characters or fewer.' };
  }

  const convo = await env.DB.prepare(
    'SELECT * FROM dm_conversations WHERE id = ? AND store_slug = ? LIMIT 1',
  )
    .bind(input.conversationId, provider.slug)
    .first<DmConversationRow>();
  if (!convo) {
    return { ok: false, httpStatus: 404, error: 'Conversation not found.' };
  }

  if (input.expectedClient !== undefined) {
    const cleanExpected = input.expectedClient.trim().replace(/^@+/, '').toLowerCase();
    const actualHandle = (convo.sender_username || '').trim().replace(/^@+/, '').toLowerCase();
    const actualName = (convo.sender_name || '').trim().toLowerCase();
    const matchesHandle = Boolean(actualHandle && cleanExpected === actualHandle);
    const matchesName = Boolean(
      actualName &&
        (actualName === cleanExpected || (cleanExpected.length >= 3 && actualName.includes(cleanExpected))),
    );
    const matchesFallback = Boolean(
      !actualHandle && !actualName && cleanExpected === 'instagram client',
    );
    if (!cleanExpected || (!matchesHandle && !matchesName && !matchesFallback)) {
      return {
        ok: false,
        httpStatus: 409,
        error: `Recipient check failed: expectedClient "${input.expectedClient}" does not match conversation ${convo.id}. Verify the customer handle/name with the store owner before sending.`,
        code: 'recipient_mismatch',
      };
    }
  }

  const convoPlatform = normalizeZernioPlatform(convo.platform);
  const platName = convoPlatform === 'whatsapp' ? 'WhatsApp' : 'Instagram';

  const threadId = (convo.thread_id || '').trim();
  if (!threadId) {
    return { ok: false, httpStatus: 400, error: `Cannot reply: this handoff conversation is missing a ${platName} thread ID.` };
  }

  let storeConn = await env.DB.prepare(
    'SELECT * FROM zernio_connections WHERE store_slug = ? AND platform = ? LIMIT 1',
  )
    .bind(provider.slug, convoPlatform)
    .first<ZernioConnectionRow>();
  if (!storeConn && convo.zernio_account_id) {
    storeConn = await env.DB.prepare(
      'SELECT * FROM zernio_connections WHERE store_slug = ? AND zernio_account_id = ? LIMIT 1',
    )
      .bind(provider.slug, convo.zernio_account_id)
      .first<ZernioConnectionRow>();
  }

  if (storeConn && storeConn.status === 'disconnected') {
    return {
      ok: false,
      httpStatus: 409,
      error: `${platName} is disconnected for this store. Reconnect ${platName} in Settings before sending messages.`,
    };
  }

  const convoAccountId = (convo.zernio_account_id || '').trim();
  const connAccountId = storeConn?.status === 'connected' ? (storeConn.zernio_account_id || '').trim() : '';
  if (convoAccountId && connAccountId && convoAccountId !== connAccountId) {
    return {
      ok: false,
      httpStatus: 409,
      error: `This chat belongs to an older ${platName} connection that is no longer active on this store.`,
    };
  }

  const accountId = convoAccountId || connAccountId;
  if (!accountId) {
    return {
      ok: false,
      httpStatus: 409,
      error: `No connected ${platName} account found for this handoff thread. Reconnect ${platName} in Settings.`,
    };
  }

  if (!deps.sendReplyDetailed && !env.ZERNIO_API_KEY) {
    return {
      ok: false,
      httpStatus: 503,
      error: `${platName} DM delivery is not configured (missing ZERNIO_API_KEY).`,
    };
  }

  const sendRes = deps.sendReplyDetailed
    ? await deps.sendReplyDetailed({
        apiKey: env.ZERNIO_API_KEY || '',
        conversationId: threadId,
        accountId,
        recipientId: (convo.sender_id || '').trim(),
        message: cleanMsg,
      })
    : await sendZernioReplyDetailed(env.ZERNIO_API_KEY!, threadId, accountId, cleanMsg, convoPlatform);

  if (!sendRes.ok) {
    console.error(
      JSON.stringify({
        level: 'error',
        event: 'zernio_dm_handoff_staff_reply_failed',
        via: actor.via,
        store_slug: provider.slug,
        zernio_account_id: accountId,
        conversation_id: convo.id,
        thread_id: threadId,
        actor_user_id: actor.clerkUserId ?? null,
        code: sendRes.code,
        http_status: sendRes.httpStatus,
        upstream_status: sendRes.upstreamStatus,
        window_expired: sendRes.windowExpired,
      }),
    );
    return {
      ok: false,
      httpStatus: sendRes.httpStatus || 502,
      error: sendRes.error || 'Could not send Instagram DM.',
      code: sendRes.code || 'zernio_send_failed',
      windowExpired: sendRes.windowExpired,
      handoffPaused: Boolean(convo.handoff_paused),
    };
  }

  const nowIso = deps.nowOverride?.nowIso ?? new Date().toISOString();
  await recordDispatchedExternalIds(
    env.DB,
    accountId,
    sendRes.externalMessageIds ?? [sendRes.externalMessageId],
    nowIso,
  );
  const messageId = await recordDmMessage(env.DB, {
    conversationId: convo.id,
    storeSlug: provider.slug,
    accountId,
    threadId,
    senderId: (convo.sender_id || '').trim(),
    direction: 'outbound',
    senderRole: 'staff',
    senderName: actor.staffDisplayName,
    bodyText: cleanMsg,
    externalMessageId: sendRes.externalMessageId,
    createdAt: nowIso,
  });
  if (convoPlatform === 'whatsapp' && (sendRes.sentCount ?? 1) > 1) {
    await recordWhatsappExtraUnits(env.DB, {
      storeSlug: provider.slug,
      accountId,
      conversationId: convo.id,
      extraUnits: (sendRes.sentCount ?? 1) - 1,
      createdAt: nowIso,
    });
  }

  await env.DB.prepare(
    `UPDATE dm_conversations
     SET handoff_paused = 1,
         crm_status = 'needs_human',
         unread_count = 0,
         last_staff_read_at = ?,
         state = CASE WHEN state = 'booked' THEN state ELSE 'handoff' END,
         last_reply_text = ?,
         last_reply_at = ?,
         last_message_at = ?
     WHERE id = ? AND store_slug = ?`,
  )
    .bind(nowIso, cleanMsg.slice(0, 1000), nowIso, nowIso, convo.id, provider.slug)
    .run();

  const outboundLog = {
    level: 'info',
    event: 'zernio_dm_handoff_staff_reply',
    via: actor.via,
    store_slug: provider.slug,
    zernio_account_id: accountId,
    conversation_id: convo.id,
    thread_id: threadId,
    sender_id: (convo.sender_id || '').trim(),
    actor_user_id: actor.clerkUserId ?? null,
    staff_member_id: actor.staffMemberId ?? null,
    message_length: cleanMsg.length,
    external_message_id: sendRes.externalMessageId || null,
    handoff_paused: 1,
    sent_at: nowIso,
  };
  console.info(JSON.stringify(outboundLog));
  deps.onOutboundLog?.(outboundLog);

  await bumpSyncVersion(env.DB, provider.id);

  const updatedConvo = await env.DB.prepare(
    'SELECT * FROM dm_conversations WHERE id = ? AND store_slug = ? LIMIT 1',
  )
    .bind(convo.id, provider.slug)
    .first<DmConversationRow>();
  const msgMap = await loadRecentMessagesByConvo(env.DB, provider.slug, [convo.id]);
  const savedMsg: DmThreadMessage = {
    id: messageId,
    direction: 'outbound',
    senderRole: 'staff',
    senderName: actor.staffDisplayName,
    bodyText: cleanMsg,
    createdAt: nowIso,
  };
  const thread = updatedConvo
    ? mapHandoffRow(updatedConvo, msgMap.get(convo.id))
    : mapHandoffRow(
        { ...convo, handoff_paused: 1, last_reply_text: cleanMsg, last_reply_at: nowIso, last_message_at: nowIso },
        [...(msgMap.get(convo.id) ?? []), savedMsg],
      );

  return {
    ok: true,
    id: convo.id,
    handoffPaused: true,
    sentAt: nowIso,
    externalMessageId: sendRes.externalMessageId || null,
    message: savedMsg,
    thread,
  };
}

export async function resumeDmAiForStore(
  db: D1Database,
  provider: { id: string; slug: string },
  conversationId: string,
  bumpSyncVersion: (db: D1Database, providerId: string) => Promise<void>,
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const convo = await db
    .prepare('SELECT * FROM dm_conversations WHERE id = ? AND store_slug = ? LIMIT 1')
    .bind(conversationId, provider.slug)
    .first<DmConversationRow>();
  if (!convo) {
    return { ok: false, error: 'Conversation not found.' };
  }
  await db
    .prepare(
      "UPDATE dm_conversations SET handoff_paused = 0, crm_status = '', unread_count = 0, handoff_reason = '', alert_type = '', followup_due_at = '', followup_triggered_at = '', state = CASE WHEN state = 'handoff' THEN 'collecting' ELSE state END WHERE id = ? AND store_slug = ?",
    )
    .bind(convo.id, provider.slug)
    .run();
  await bumpSyncVersion(db, provider.id);
  return { ok: true, id: convo.id };
}

export async function loadDmHandoffsForStore(
  db: D1Database,
  storeSlug: string,
  opts?: { sweepFollowups?: boolean; nowIso?: string },
): Promise<DmHandoffThread[]> {
  try {
    if (opts?.sweepFollowups !== false) {
      await processDueGreetingFollowups(db, { storeSlug, nowIso: opts?.nowIso }).catch(() => {});
    }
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
 * Ensures one Zernio account ID and one channel handle/phone belong exclusively to a single store.
 * Any older store row holding the same accountId or normalized (platform, handle) is cleanly disconnected.
 */
async function releaseOtherStoreHandleConflicts(
  env: ZernioEnv,
  keepStoreSlug: string,
  platform: DmChannelPlatform,
  accountId: string,
  handleRaw: string,
  nowIso: string,
): Promise<void> {
  const normalizedHandle = normalizeHandle(handleRaw, platform).toLowerCase();
  const allRowsRes = await env.DB.prepare(
    "SELECT * FROM zernio_connections WHERE store_slug != ? AND status != 'disconnected'",
  )
    .bind(keepStoreSlug)
    .all<ZernioConnectionRow>();

  for (const other of allRowsRes.results ?? []) {
    const otherPlatform = normalizeZernioPlatform(other.platform);
    const sameAccount = Boolean(accountId && other.zernio_account_id === accountId);
    const sameHandle = Boolean(
      otherPlatform === platform &&
        normalizedHandle &&
        other.ig_handle &&
        normalizeHandle(other.ig_handle, otherPlatform).toLowerCase() === normalizedHandle,
    );
    if (!sameAccount && !sameHandle) continue;

    console.warn(
      JSON.stringify({
        level: 'warn',
        event: 'zernio_supersede_duplicate_connection',
        supersededStore: other.store_slug,
        claimingStore: keepStoreSlug,
        platform,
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
  const rowPlatform = normalizeZernioPlatform(row.platform);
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

    const matchedAcc =
      listRaw.find((a): a is Record<string, unknown> => {
        if (!a || typeof a !== 'object') return false;
        const rec = a as Record<string, unknown>;
        if (String(rec.platform ?? '').trim().toLowerCase() !== rowPlatform) return false;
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
              String((a as Record<string, unknown>).platform ?? '').trim().toLowerCase() === rowPlatform,
          ),
      );
    if (!matchedAcc) return row;

    const accId = String(matchedAcc.id ?? matchedAcc._id ?? matchedAcc.accountId ?? '').trim();
    if (!accId) return row;
    const handle = extractZernioAccountHandle(matchedAcc, rowPlatform, hint?.username ?? '');
    const now = new Date().toISOString();
    const connectedAt = row.connected_at || now;

    await releaseOtherStoreHandleConflicts(env, row.store_slug, rowPlatform, accId, handle, now);

    await env.DB.prepare(
      `UPDATE zernio_connections SET
        zernio_account_id = ?, ig_handle = ?, status = 'connected', connected_at = ?, updated_at = ?
       WHERE id = ? AND store_slug = ?`,
    )
      .bind(accId, handle, connectedAt, now, row.id, row.store_slug)
      .run();

    return {
      ...row,
      platform: rowPlatform,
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
  options?: {
    redirectPath?: string;
    profileDescription?: string;
    skipProCheck?: boolean;
    nowIso?: string;
  },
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
  const reqUrl = new URL(request.url);

  if (path === '/api/integrations/zernio/status' && method === 'GET') {
    const platform = normalizeZernioPlatform(reqUrl.searchParams.get('platform'));
    const syncRequested = reqUrl.searchParams.get('sync') === '1';
    const hintProfileId = reqUrl.searchParams.get('profileId')?.trim() || '';
    const hintAccountId = reqUrl.searchParams.get('accountId')?.trim() || '';
    const hintUsername = reqUrl.searchParams.get('username')?.trim() || '';

    let row = await env.DB.prepare(
      "SELECT * FROM zernio_connections WHERE store_slug = ? AND COALESCE(NULLIF(platform, ''), 'instagram') = ? ORDER BY CASE WHEN status = 'connected' THEN 0 ELSE 1 END, updated_at DESC LIMIT 1",
    )
      .bind(storeSlug, platform)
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
            id, store_slug, platform, zernio_profile_id, zernio_account_id, ig_handle, status, connected_at, updated_at
          ) VALUES (?, ?, ?, ?, NULL, '', 'connecting', '', ?)`,
        )
          .bind(`zc_${crypto.randomUUID().replace(/-/g, '')}`, storeSlug, platform, hintProfileId, now)
          .run();
        row = await env.DB.prepare(
          "SELECT * FROM zernio_connections WHERE store_slug = ? AND COALESCE(NULLIF(platform, ''), 'instagram') = ? LIMIT 1",
        )
          .bind(storeSlug, platform)
          .first<ZernioConnectionRow>();
      }
    }
    if (row && (syncRequested || (row.zernio_profile_id && row.status === 'connecting'))) {
      row = await syncZernioAccountForProfile(env, { ...row, platform: row.platform || platform }, {
        accountId: hintAccountId || undefined,
        username: hintUsername || undefined,
      });
    }
    let whatsappQuota: WhatsAppQuotaSummary | undefined;
    if (platform === 'whatsapp') {
      whatsappQuota = await loadWhatsAppMonthlyQuota(env.DB, {
        storeSlug,
        accountId: row?.status === 'connected' ? (row.zernio_account_id ?? '') : '',
        connected: Boolean(row && row.status === 'connected' && row.zernio_account_id),
        apiKey: env.ZERNIO_API_KEY,
        syncRequested,
        nowIso: options?.nowIso,
      });
    }
    return json(mapConnectionStatus(row ?? null, platform, whatsappQuota));
  }

  if (path === '/api/integrations/zernio/connect' && method === 'POST') {
    const reqBody = await readJsonBodySafe(request);
    const platform = normalizeZernioPlatform(reqBody.platform ?? reqUrl.searchParams.get('platform'));
    const platName = platform === 'whatsapp' ? 'WhatsApp' : 'Instagram';

    const mappedProvider = mapProviderRow(provider);
    if (!options?.skipProCheck && !isProviderProActive({ planTier: mappedProvider.planTier, proExpiresAt: mappedProvider.proExpiresAt })) {
      return json(
        {
          error: `Zahya Pro (${PRO_PLAN_PRICE_EGP.toLocaleString('en-US')} EGP/month) is required to connect ${platName}. Submit your transfer receipt to unlock.`,
          code: 'pro_required',
          upgradeUrl: platform === 'whatsapp' ? '/admin/upgrade?feature=whatsapp' : '/admin/upgrade',
          priceEgp: PRO_PLAN_PRICE_EGP,
        },
        402,
      );
    }

    if (!env.ZERNIO_API_KEY) {
      return json({ error: `${platName} integration is not configured yet on this environment.` }, 503);
    }

    const existing = await env.DB.prepare(
      "SELECT * FROM zernio_connections WHERE store_slug = ? AND COALESCE(NULLIF(platform, ''), 'instagram') = ? LIMIT 1",
    )
      .bind(storeSlug, platform)
      .first<ZernioConnectionRow>();

    let profileId = existing?.zernio_profile_id || '';
    if (!profileId) {
      const siblingRow = await env.DB.prepare(
        "SELECT zernio_profile_id FROM zernio_connections WHERE store_slug = ? AND zernio_profile_id != '' LIMIT 1",
      )
        .bind(storeSlug)
        .first<{ zernio_profile_id?: string }>();
      profileId = (siblingRow?.zernio_profile_id ?? '').trim();
    }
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
          description: options?.profileDescription || `Zahya store (${storeSlug})`,
          externalId: storeSlug,
        }),
      });
      if (!created.ok) {
        return json({ error: `Could not initialize ${platName} connection profile.` }, 502);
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
          id, store_slug, platform, zernio_profile_id, zernio_account_id, ig_handle, status, connected_at, updated_at
        ) VALUES (?, ?, ?, ?, NULL, '', ?, '', ?)`,
      )
        .bind(`zc_${crypto.randomUUID().replace(/-/g, '')}`, storeSlug, platform, profileId, nextStatus, now)
        .run();
    }

    const cleanRedirectPath =
      options?.redirectPath ||
      (platform === 'whatsapp' ? '/admin?tab=whatsapp&wa=connected' : '/admin?tab=instagram&ig=connected');
    const redirectUrl = `${origin}${cleanRedirectPath.startsWith('/') ? cleanRedirectPath : `/${cleanRedirectPath}`}`;

    let connectRes: { ok: boolean; status: number; data: Record<string, unknown> };
    if (platform === 'whatsapp') {
      // Meta WhatsApp Coexistence QR onboarding (`onboarding: 'business_app'`) keeps the store's
      // existing mobile WhatsApp Business app & calls active concurrently with automated cloud replies.
      connectRes = await zernioFetchJson(
        env.ZERNIO_API_KEY,
        '/connections',
        {
          method: 'POST',
          body: JSON.stringify({
            platform: 'whatsapp',
            profileId,
            redirectUrl,
            onboarding: 'business_app',
          }),
        },
        ZERNIO_API_V2_BASE,
      );
      if (!connectRes.ok && (connectRes.status === 404 || connectRes.status === 405)) {
        connectRes = await zernioFetchJson(
          env.ZERNIO_API_KEY,
          `/connect/whatsapp?profileId=${encodeURIComponent(profileId)}&redirect_url=${encodeURIComponent(redirectUrl)}&onboarding=business_app`,
          { method: 'GET' },
        );
      }
    } else {
      connectRes = await zernioFetchJson(
        env.ZERNIO_API_KEY,
        `/connect/instagram?profileId=${encodeURIComponent(profileId)}&redirect_url=${encodeURIComponent(redirectUrl)}`,
        { method: 'GET' },
      );
    }

    const connectUrl = String(
      connectRes.data.authUrl ?? connectRes.data.connectUrl ?? connectRes.data.url ?? '',
    ).trim();
    if (!connectRes.ok || !connectUrl) {
      return json({ error: `Unable to obtain ${platName} authorization link right now.` }, 502);
    }

    await bumpSyncVersion(env.DB, provider.id);
    return json({ connectUrl, status: nextStatus, platform });
  }

  if (path === '/api/integrations/zernio/disconnect' && method === 'POST') {
    const reqBody = await readJsonBodySafe(request);
    const platform = normalizeZernioPlatform(reqBody.platform ?? reqUrl.searchParams.get('platform'));
    const existing = await env.DB.prepare(
      "SELECT * FROM zernio_connections WHERE store_slug = ? AND COALESCE(NULLIF(platform, ''), 'instagram') = ? LIMIT 1",
    )
      .bind(storeSlug, platform)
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

    return json({ disconnected: true, status: 'disconnected', platform });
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
    const staffSenderName =
      auth.teamMember?.display_name?.trim() || auth.provider.name || 'Staff';
    const result = await sendStaffDmReplyForStore(
      env,
      { id: auth.provider.id, slug: auth.provider.slug, name: auth.provider.name },
      {
        staffDisplayName: staffSenderName,
        staffMemberId: auth.teamMember?.id ?? null,
        clerkUserId: auth.clerkUserId ?? null,
        via: 'admin',
      },
      {
        conversationId: replyMatch[1],
        message: typeof body.message === 'string' ? body.message : '',
      },
      bumpSyncVersion,
      deps,
    );
    if (!result.ok) {
      return json(
        {
          error: result.error,
          ...(result.code ? { code: result.code } : {}),
          ...(result.windowExpired !== undefined ? { windowExpired: result.windowExpired } : {}),
          ...(result.handoffPaused !== undefined ? { handoffPaused: result.handoffPaused } : {}),
        },
        result.httpStatus,
      );
    }
    return json({
      ok: true,
      id: result.id,
      handoffPaused: result.handoffPaused,
      sentAt: result.sentAt,
      externalMessageId: result.externalMessageId,
      message: result.message,
      thread: result.thread,
    });
  }

  const resumeMatch = /^\/api\/admin\/dm-handoffs\/([A-Za-z0-9_-]{4,64})\/resume$/.exec(path);
  if (resumeMatch && method === 'POST') {
    const res = await resumeDmAiForStore(
      env.DB,
      { id: auth.provider.id, slug: auth.provider.slug },
      resumeMatch[1],
      bumpSyncVersion,
    );
    if (!res.ok) {
      return json({ error: res.error }, 404);
    }
    return json({ resumed: true, id: res.id });
  }

  return null;
}

function parseCrmTagsJson(raw: string | undefined | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) => sanitizeExternalDmText(String(item ?? '')).slice(0, 28))
      .filter((t, i, arr) => Boolean(t) && arr.indexOf(t) === i)
      .slice(0, 6);
  } catch {
    return [];
  }
}

function resolveCrmQueue(row: DmConversationRow): Exclude<CrmInboxQueue, 'all'> {
  if (row.crm_status === 'resolved') return 'booked_resolved';
  if (
    row.handoff_paused === 1 ||
    row.crm_status === 'needs_human' ||
    row.alert_type === 'greeting_no_reply' ||
    row.state === 'handoff'
  ) {
    return 'needs_human';
  }
  if (row.state === 'booked') return 'booked_resolved';
  return 'bot_active';
}

function computeLastInboundAt(
  row: DmConversationRow,
  messages: DmThreadMessage[] | undefined,
): { lastInboundAt: string; windowExpiresAt: string } {
  const fromMessages = messages
    ? [...messages].reverse().find((m) => m.direction === 'inbound')?.createdAt || ''
    : '';
  const rawLastIn = (row.last_inbound_at || fromMessages || row.last_message_at || '').trim();
  if (!rawLastIn) return { lastInboundAt: '', windowExpiresAt: '' };
  const ms = Date.parse(rawLastIn);
  if (!Number.isFinite(ms)) return { lastInboundAt: rawLastIn, windowExpiresAt: '' };
  return {
    lastInboundAt: new Date(ms).toISOString(),
    windowExpiresAt: new Date(ms + 24 * 60 * 60 * 1000).toISOString(),
  };
}

function buildLinkedBookingMap(
  bookings: BookingRow[],
): { byId: Map<string, CrmLinkedBookingSummary>; bySenderId: Map<string, CrmLinkedBookingSummary> } {
  const byId = new Map<string, CrmLinkedBookingSummary>();
  const bySenderId = new Map<string, CrmLinkedBookingSummary>();
  const sorted = [...bookings].sort((a, b) =>
    String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')),
  );
  for (const b of sorted) {
    const summary: CrmLinkedBookingSummary = {
      id: b.id,
      serviceSummary: b.service_summary,
      bookingDate: b.booking_date,
      startTime: b.start_time,
      endTime: b.end_time,
      bookingStatus: (b.booking_status || 'pending') as CrmLinkedBookingSummary['bookingStatus'],
      depositStatus: (b.deposit_status || 'unpaid') as CrmLinkedBookingSummary['depositStatus'],
      totalPrice: Number(b.total_price ?? 0) || 0,
      currency: b.currency || 'EGP',
      qrToken: b.qr_token || '',
      ...(b.branch_name ? { branchName: b.branch_name } : {}),
    };
    byId.set(b.id, summary);
    const sid = (b.ig_sender_id || '').trim();
    if (sid && !bySenderId.has(sid) && b.booking_status !== 'cancelled') {
      bySenderId.set(sid, summary);
    }
  }
  return { byId, bySenderId };
}

function mapCrmConversationRow(
  row: DmConversationRow,
  messages: DmThreadMessage[] | undefined,
  bookingMaps: { byId: Map<string, CrmLinkedBookingSummary>; bySenderId: Map<string, CrmLinkedBookingSummary> },
): CrmConversationItem {
  const base = mapHandoffRow(row, messages);
  const queue = resolveCrmQueue(row);
  const { lastInboundAt, windowExpiresAt } = computeLastInboundAt(row, base.recentMessages);
  const linkedBookingId = (row.last_booking_id || '').trim();
  const linkedBooking =
    (linkedBookingId ? bookingMaps.byId.get(linkedBookingId) : undefined) ??
    bookingMaps.bySenderId.get((row.sender_id || '').trim()) ??
    null;

  return {
    ...base,
    queue,
    categoryTag: classifyDmCategoryTag(row),
    journeyStageLabel: describeJourneyStage(row.state, row.draft_flow_mode),
    crmStatus: row.crm_status || '',
    crmTags: parseCrmTagsJson(row.crm_tags),
    assignedTeamMemberId: row.assigned_team_member_id || '',
    assignedStaffName: row.assigned_staff_name || '',
    unreadCount: Math.max(0, Number(row.unread_count ?? 0) || 0),
    lastInboundAt,
    windowExpiresAt,
    draftFlowMode: row.draft_flow_mode || 'book',
    linkedBookingId: linkedBooking?.id || linkedBookingId,
    linkedBooking,
  };
}

export async function loadCrmInboxForStore(
  env: ZernioEnv,
  provider: ProviderRow,
  opts?: {
    queue?: CrmInboxQueue;
    platform?: 'all' | DmChannelPlatform;
    assignee?: string;
    search?: string;
    nowIso?: string;
  },
): Promise<CrmInboxResponse> {
  await processDueGreetingFollowups(env.DB, { storeSlug: provider.slug, nowIso: opts?.nowIso }).catch(() => {});

  const [convoRes, connRes, bkRes] = await Promise.all([
    env.DB.prepare('SELECT * FROM dm_conversations WHERE store_slug = ? ORDER BY last_message_at DESC LIMIT 200')
      .bind(provider.slug)
      .all<DmConversationRow>(),
    env.DB.prepare('SELECT * FROM zernio_connections WHERE store_slug = ?')
      .bind(provider.slug)
      .all<ZernioConnectionRow>(),
    env.DB.prepare('SELECT * FROM bookings WHERE provider_id = ? ORDER BY created_at DESC LIMIT 250')
      .bind(provider.id)
      .all<BookingRow>(),
  ]);

  const rows = convoRes.results ?? [];
  const msgMap = await loadRecentMessagesByConvo(
    env.DB,
    provider.slug,
    rows.slice(0, 80).map((r) => r.id),
  );
  const bookingMaps = buildLinkedBookingMap(bkRes.results ?? []);

  const allItems = rows.map((row) => mapCrmConversationRow(row, msgMap.get(row.id), bookingMaps));

  const counts = {
    needsHuman: 0,
    botActive: 0,
    bookedResolved: 0,
    all: allItems.length,
    unreadTotal: 0,
    whatsappCount: 0,
    instagramCount: 0,
  };

  for (const item of allItems) {
    if (item.queue === 'needs_human') counts.needsHuman += 1;
    else if (item.queue === 'bot_active') counts.botActive += 1;
    else counts.bookedResolved += 1;
    counts.unreadTotal += item.unreadCount;
    if (item.platform === 'whatsapp') counts.whatsappCount += 1;
    else counts.instagramCount += 1;
  }

  const queueFilter = opts?.queue ?? 'all';
  const platformFilter = opts?.platform ?? 'all';
  const assigneeFilter = (opts?.assignee ?? '').trim();
  const searchNorm = (opts?.search ?? '').trim().toLowerCase().replace(/^@+/, '');

  const filtered = allItems.filter((item) => {
    if (queueFilter !== 'all' && item.queue !== queueFilter) return false;
    if (platformFilter !== 'all' && item.platform !== platformFilter) return false;
    if (assigneeFilter === '__unassigned__' && item.assignedTeamMemberId) return false;
    if (assigneeFilter && assigneeFilter !== '__unassigned__' && item.assignedTeamMemberId !== assigneeFilter) {
      return false;
    }
    if (searchNorm) {
      const hay = [
        item.senderName,
        item.senderUsername,
        item.senderId,
        item.lastMessageText,
        item.handoffReason,
        item.assignedStaffName,
        item.linkedBooking?.serviceSummary ?? '',
        item.linkedBooking?.id ?? '',
        ...item.crmTags,
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(searchNorm)) return false;
    }
    return true;
  });

  const conns = connRes.results ?? [];
  const pickConn = (plat: DmChannelPlatform): ZernioConnectionRow | null =>
    conns
      .filter((c) => normalizeZernioPlatform(c.platform) === plat)
      .sort((a, b) => (a.status === 'connected' ? 0 : 1) - (b.status === 'connected' ? 0 : 1))[0] ?? null;

  const igConn = pickConn('instagram');
  const waConn = pickConn('whatsapp');
  const waQuota = await loadWhatsAppMonthlyQuota(env.DB, {
    storeSlug: provider.slug,
    accountId: waConn?.status === 'connected' ? (waConn.zernio_account_id ?? '') : '',
    connected: Boolean(waConn && waConn.status === 'connected' && waConn.zernio_account_id),
    apiKey: env.ZERNIO_API_KEY,
    nowIso: opts?.nowIso,
  });

  const mappedProvider = mapProviderRow(provider);
  return {
    isPro: isProviderProActive({ planTier: mappedProvider.planTier, proExpiresAt: mappedProvider.proExpiresAt }),
    conversations: filtered,
    counts,
    connectedChannels: {
      instagram: mapConnectionStatus(igConn, 'instagram'),
      whatsapp: mapConnectionStatus(waConn, 'whatsapp', waQuota),
    },
  };
}

async function loadSingleCrmConversation(
  db: D1Database,
  provider: ProviderRow,
  conversationId: string,
): Promise<CrmConversationItem | null> {
  const row = await db
    .prepare('SELECT * FROM dm_conversations WHERE id = ? AND store_slug = ? LIMIT 1')
    .bind(conversationId, provider.slug)
    .first<DmConversationRow>();
  if (!row) return null;
  const [msgMap, bkRes] = await Promise.all([
    loadRecentMessagesByConvo(db, provider.slug, [row.id]),
    db
      .prepare('SELECT * FROM bookings WHERE provider_id = ? ORDER BY created_at DESC LIMIT 80')
      .bind(provider.id)
      .all<BookingRow>(),
  ]);
  const bookingMaps = buildLinkedBookingMap(bkRes.results ?? []);
  return mapCrmConversationRow(row, msgMap.get(row.id), bookingMaps);
}

export async function handleAdminCrmRoutes(
  request: Request,
  env: ZernioEnv,
  auth: AuthedProviderResult,
  path: string,
  method: string,
  bumpSyncVersion: (db: D1Database, providerId: string) => Promise<void>,
  deps: HandoffRouteDeps = {},
): Promise<Response | null> {
  if (!path.startsWith('/api/admin/crm')) return null;
  if (!auth.provider || auth.accessType === 'none') {
    return json({ error: 'Unauthorized' }, 401);
  }
  const isActiveStaffOrOwner =
    auth.accessType === 'owner' || (auth.accessType === 'team' && Boolean(auth.teamMember));
  if (!isActiveStaffOrOwner) {
    return json({ error: 'Missing permission to access store CRM inbox.' }, 403);
  }

  const mappedProvider = mapProviderRow(auth.provider);
  if (!isProviderProActive({ planTier: mappedProvider.planTier, proExpiresAt: mappedProvider.proExpiresAt })) {
    return json(
      {
        error: `Zahya Pro (${PRO_PLAN_PRICE_EGP.toLocaleString('en-US')} EGP/month) is required to unlock the CRM Inbox.`,
        code: 'pro_required',
        upgradeUrl: '/admin/upgrade?feature=crm',
        priceEgp: PRO_PLAN_PRICE_EGP,
      },
      402,
    );
  }

  const provider = auth.provider;
  const staffSenderName =
    auth.teamMember?.display_name?.trim() || auth.provider.name || auth.email || 'Staff';
  const reqUrl = new URL(request.url);

  if (path === '/api/admin/crm/inbox' && method === 'GET') {
    const rawQueue = reqUrl.searchParams.get('queue') || 'all';
    const queue: CrmInboxQueue =
      rawQueue === 'needs_human' || rawQueue === 'bot_active' || rawQueue === 'booked_resolved'
        ? rawQueue
        : 'all';
    const rawPlat = (reqUrl.searchParams.get('platform') || 'all').toLowerCase();
    const platform: 'all' | DmChannelPlatform =
      rawPlat === 'whatsapp' || rawPlat === 'instagram' ? rawPlat : 'all';
    const assignee = reqUrl.searchParams.get('assignee') || '';
    const search = reqUrl.searchParams.get('search') || '';
    const inbox = await loadCrmInboxForStore(env, provider, {
      queue,
      platform,
      assignee,
      search,
      nowIso: deps.nowOverride?.nowIso,
    });
    return json(inbox);
  }

  const replyMatch = /^\/api\/admin\/crm\/inbox\/([A-Za-z0-9_-]{4,64})\/reply$/.exec(path);
  if (replyMatch && method === 'POST') {
    const body = await readJsonBodySafe(request);
    const result = await sendStaffDmReplyForStore(
      env,
      { id: provider.id, slug: provider.slug, name: provider.name },
      {
        staffDisplayName: staffSenderName,
        staffMemberId: auth.teamMember?.id ?? null,
        clerkUserId: auth.clerkUserId ?? null,
        via: 'admin',
      },
      {
        conversationId: replyMatch[1],
        message: typeof body.message === 'string' ? body.message : '',
      },
      bumpSyncVersion,
      deps,
    );
    if (!result.ok) {
      return json(
        {
          error: result.error,
          ...(result.code ? { code: result.code } : {}),
          ...(result.windowExpired !== undefined ? { windowExpired: result.windowExpired } : {}),
          ...(result.handoffPaused !== undefined ? { handoffPaused: result.handoffPaused } : {}),
        },
        result.httpStatus,
      );
    }
    const conversation = await loadSingleCrmConversation(env.DB, provider, replyMatch[1]);
    return json({ ok: true, id: result.id, message: result.message, thread: result.thread, conversation });
  }

  const noteMatch = /^\/api\/admin\/crm\/inbox\/([A-Za-z0-9_-]{4,64})\/note$/.exec(path);
  if (noteMatch && method === 'POST') {
    const body = await readJsonBodySafe(request);
    const noteText = sanitizeExternalDmText(typeof body.note === 'string' ? body.note : typeof body.message === 'string' ? body.message : '');
    if (!noteText) return json({ error: 'Enter a private team note before saving.' }, 400);
    if (noteText.length > 800) return json({ error: 'Team notes must be 800 characters or fewer.' }, 400);

    const convo = await env.DB.prepare(
      'SELECT * FROM dm_conversations WHERE id = ? AND store_slug = ? LIMIT 1',
    )
      .bind(noteMatch[1], provider.slug)
      .first<DmConversationRow>();
    if (!convo) return json({ error: 'Conversation not found.' }, 404);

    const nowIso = deps.nowOverride?.nowIso ?? new Date().toISOString();
    const messageId = await recordDmMessage(env.DB, {
      conversationId: convo.id,
      storeSlug: provider.slug,
      accountId: convo.zernio_account_id ?? '',
      threadId: convo.thread_id,
      senderId: convo.sender_id,
      direction: 'outbound',
      senderRole: 'note',
      senderName: staffSenderName,
      bodyText: noteText,
      createdAt: nowIso,
    });
    await env.DB.prepare(
      'UPDATE dm_conversations SET unread_count = 0, last_staff_read_at = ? WHERE id = ? AND store_slug = ?',
    )
      .bind(nowIso, convo.id, provider.slug)
      .run()
      .catch(() => {});
    await bumpSyncVersion(env.DB, provider.id);

    const conversation = await loadSingleCrmConversation(env.DB, provider, convo.id);
    return json({ ok: true, messageId, conversation });
  }

  const takeoverMatch = /^\/api\/admin\/crm\/inbox\/([A-Za-z0-9_-]{4,64})\/takeover$/.exec(path);
  if (takeoverMatch && method === 'POST') {
    const convo = await env.DB.prepare(
      'SELECT * FROM dm_conversations WHERE id = ? AND store_slug = ? LIMIT 1',
    )
      .bind(takeoverMatch[1], provider.slug)
      .first<DmConversationRow>();
    if (!convo) return json({ error: 'Conversation not found.' }, 404);

    const nowIso = deps.nowOverride?.nowIso ?? new Date().toISOString();
    await env.DB.prepare(
      `UPDATE dm_conversations
       SET handoff_paused = 1,
           crm_status = 'needs_human',
           alert_type = 'human_handoff',
           handoff_reason = ?,
           unread_count = 0,
           last_staff_read_at = ?,
           state = CASE WHEN state = 'booked' THEN state ELSE 'handoff' END
       WHERE id = ? AND store_slug = ?`,
    )
      .bind(`Taken over by ${staffSenderName}`.slice(0, 120), nowIso, convo.id, provider.slug)
      .run();
    await bumpSyncVersion(env.DB, provider.id);
    const conversation = await loadSingleCrmConversation(env.DB, provider, convo.id);
    return json({ ok: true, conversation });
  }

  const resumeMatch = /^\/api\/admin\/crm\/inbox\/([A-Za-z0-9_-]{4,64})\/resume$/.exec(path);
  if (resumeMatch && method === 'POST') {
    const res = await resumeDmAiForStore(env.DB, { id: provider.id, slug: provider.slug }, resumeMatch[1], bumpSyncVersion);
    if (!res.ok) return json({ error: res.error }, 404);
    const conversation = await loadSingleCrmConversation(env.DB, provider, resumeMatch[1]);
    return json({ ok: true, resumed: true, conversation });
  }

  const resolveMatch = /^\/api\/admin\/crm\/inbox\/([A-Za-z0-9_-]{4,64})\/resolve$/.exec(path);
  if (resolveMatch && method === 'POST') {
    const body = await readJsonBodySafe(request);
    const reopen = body.resolved === false;
    const convo = await env.DB.prepare(
      'SELECT * FROM dm_conversations WHERE id = ? AND store_slug = ? LIMIT 1',
    )
      .bind(resolveMatch[1], provider.slug)
      .first<DmConversationRow>();
    if (!convo) return json({ error: 'Conversation not found.' }, 404);

    const nowIso = deps.nowOverride?.nowIso ?? new Date().toISOString();
    if (reopen) {
      await env.DB.prepare(
        `UPDATE dm_conversations
         SET crm_status = 'needs_human',
             handoff_paused = 1,
             alert_type = 'human_handoff',
             handoff_reason = ?,
             unread_count = 0,
             last_staff_read_at = ?
         WHERE id = ? AND store_slug = ?`,
      )
        .bind(`Reopened by ${staffSenderName}`.slice(0, 120), nowIso, convo.id, provider.slug)
        .run();
    } else {
      await env.DB.prepare(
        `UPDATE dm_conversations
         SET crm_status = 'resolved',
             handoff_paused = 0,
             alert_type = '',
             handoff_reason = '',
             followup_due_at = '',
             followup_triggered_at = '',
             unread_count = 0,
             last_staff_read_at = ?
         WHERE id = ? AND store_slug = ?`,
      )
        .bind(nowIso, convo.id, provider.slug)
        .run();
    }
    await bumpSyncVersion(env.DB, provider.id);
    const conversation = await loadSingleCrmConversation(env.DB, provider, convo.id);
    return json({ ok: true, conversation });
  }

  const readMatch = /^\/api\/admin\/crm\/inbox\/([A-Za-z0-9_-]{4,64})\/read$/.exec(path);
  if (readMatch && method === 'POST') {
    const nowIso = deps.nowOverride?.nowIso ?? new Date().toISOString();
    const upd = await env.DB.prepare(
      'UPDATE dm_conversations SET unread_count = 0, last_staff_read_at = ? WHERE id = ? AND store_slug = ?',
    )
      .bind(nowIso, readMatch[1], provider.slug)
      .run();
    if (Number(upd.meta?.changes ?? 0) === 0) {
      return json({ error: 'Conversation not found.' }, 404);
    }
    return json({ ok: true, id: readMatch[1] });
  }

  const assignMatch = /^\/api\/admin\/crm\/inbox\/([A-Za-z0-9_-]{4,64})\/assign$/.exec(path);
  if (assignMatch && method === 'PATCH') {
    const body = await readJsonBodySafe(request);
    const convo = await env.DB.prepare(
      'SELECT * FROM dm_conversations WHERE id = ? AND store_slug = ? LIMIT 1',
    )
      .bind(assignMatch[1], provider.slug)
      .first<DmConversationRow>();
    if (!convo) return json({ error: 'Conversation not found.' }, 404);

    let nextAssigneeId = convo.assigned_team_member_id || '';
    let nextAssigneeName = convo.assigned_staff_name || '';
    if ('assignedTeamMemberId' in body) {
      const reqStaffId = typeof body.assignedTeamMemberId === 'string' ? body.assignedTeamMemberId.trim() : '';
      if (!reqStaffId) {
        nextAssigneeId = '';
        nextAssigneeName = '';
      } else {
        const staffRow = await env.DB.prepare(
          'SELECT id, display_name FROM store_team WHERE id = ? AND provider_id = ? AND is_active = 1 LIMIT 1',
        )
          .bind(reqStaffId, provider.id)
          .first<{ id: string; display_name: string }>();
        if (!staffRow) {
          return json({ error: 'Selected team member was not found on this studio.' }, 404);
        }
        nextAssigneeId = staffRow.id;
        nextAssigneeName = staffRow.display_name || 'Staff';
      }
    }

    let nextTagsJson = convo.crm_tags || '[]';
    if (Array.isArray(body.tags)) {
      const cleanTags = body.tags
        .map((t) => sanitizeExternalDmText(String(t ?? '')).slice(0, 28))
        .filter((t, i, arr) => Boolean(t) && arr.indexOf(t) === i)
        .slice(0, 6);
      nextTagsJson = JSON.stringify(cleanTags);
    }

    await env.DB.prepare(
      'UPDATE dm_conversations SET assigned_team_member_id = ?, assigned_staff_name = ?, crm_tags = ? WHERE id = ? AND store_slug = ?',
    )
      .bind(nextAssigneeId, nextAssigneeName, nextTagsJson, convo.id, provider.slug)
      .run();
    await bumpSyncVersion(env.DB, provider.id);
    const conversation = await loadSingleCrmConversation(env.DB, provider, convo.id);
    return json({ ok: true, conversation });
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
  const sampleServices = isZahyaHqSlug(provider.slug)
    ? buildZahyaHqDestinations()
    : await (async () => {
        const svcRes = await db
          .prepare(
            `SELECT * FROM services WHERE provider_id = ? AND is_active = 1 ORDER BY sort_order ASC, created_at ASC LIMIT ${MAX_DYNAMIC_SERVICE_TOKENS}`,
          )
          .bind(provider.id)
          .all<ServiceRow>();
        return (svcRes.results ?? []).map(mapServiceRow);
      })();
  const activeServices: DmTemplateActiveServiceSample[] = sampleServices.map((s, idx) => {
    const q = computeMultiServiceQuote(provider, [s]);
    return {
      index: idx + 1,
      title: s.title,
      priceLabelEn: formatDmServiceMeta({
        totalPrice: q.totalPrice,
        currency: q.currency,
        durationMinutes: q.totalDurationMinutes,
        lang: 'en',
      }),
      priceLabelAr: formatDmServiceMeta({
        totalPrice: q.totalPrice,
        currency: q.currency,
        durationMinutes: q.totalDurationMinutes,
        lang: 'ar',
      }),
    };
  });
  const primarySvc = sampleServices[0];

  const primaryCurrency = parseCurrencyMode(provider.currencyMode, ['EGP'])[0] || 'EGP';
  let total = primaryCurrency === 'SDG' ? '25,000 SDG' : formatCurrency(800, primaryCurrency);
  let depositRequired = provider.depositPercent > 0;
  let depositAmountEn = provider.depositPercent > 0 ? formatCurrency(200, primaryCurrency) : 'No deposit needed (pay at visit)';
  let depositAmountAr = provider.depositPercent > 0 ? formatCurrency(200, primaryCurrency) : 'لا يوجد عربون (الدفع عند الحضور)';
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
    activeServices,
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

    const previewContext = await buildTemplatePreviewContext(env.DB, auth.provider, origin);
    const activeServiceCount = previewContext.activeServices?.length ?? 0;

    const templates: DmTemplateDescriptor[] = DM_TEMPLATE_KEYS.map((key) => {
      const spec = DM_TEMPLATE_SPECS[key];
      const enRow = rowMap.get(`${key}:en`);
      const arRow = rowMap.get(`${key}:ar`);
      const isGreeting = key === 'greeting';
      const serviceCount = isGreeting ? activeServiceCount : 0;
      return {
        key,
        labelEn: spec.labelEn,
        labelAr: spec.labelAr,
        descriptionEn: spec.descriptionEn,
        descriptionAr: spec.descriptionAr,
        maxLength: getDmTemplateMaxLength(key, serviceCount, spec.maxLength),
        ...(isGreeting ? { activeServiceCount } : {}),
        allowedTokens: getTokenChipSpecs(key, serviceCount),
        criticalTokens: [...spec.criticalTokens],
        defaults: isGreeting
          ? {
              en: buildGreetingDefaultTemplate(activeServiceCount, 'en'),
              ar: buildGreetingDefaultTemplate(activeServiceCount, 'ar'),
            }
          : { en: spec.defaults.en, ar: spec.defaults.ar },
        overrides: {
          en: enRow ? { bodyText: enRow.body_text, updatedAt: enRow.updated_at } : null,
          ar: arRow ? { bodyText: arRow.body_text, updatedAt: arRow.updated_at } : null,
        },
      };
    });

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
    const svcCountRes = await env.DB.prepare(
      'SELECT id FROM services WHERE provider_id = ? AND is_active = 1 LIMIT 201',
    )
      .bind(auth.provider.id)
      .all<{ id: string }>()
      .catch(() => ({ results: [] as { id: string }[] }));
    const activeServiceCount = (svcCountRes.results ?? []).length;

    const check = validateAndSanitizeDmTemplate({
      templateKey: body.templateKey,
      lang: body.lang,
      bodyText: body.bodyText,
      activeServiceCount,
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

export async function handleAdminIgGrowthRoutes(
  request: Request,
  env: ZernioEnv,
  auth: AuthedProviderResult,
  path: string,
  method: string,
  bumpSyncVersion: (db: D1Database, providerId: string) => Promise<void>,
  deps: {
    syncIceBreakers?: typeof syncZernioInstagramIceBreakers;
    listRecentPosts?: typeof listZernioRecentInstagramPosts;
    checkWebhook?: typeof checkAndSyncZernioCommentWebhook;
    virtualOffers?: Service[];
  } = {},
): Promise<Response | null> {
  if (!auth.provider || auth.accessType === 'none') {
    return json({ error: 'Unauthorized' }, 401);
  }
  if (!hasStorePermission(auth, 'manage_settings')) {
    return json({ error: 'Missing permission to manage Instagram automation.' }, 403);
  }

  const provider = auth.provider;
  const mappedProvider = mapProviderRow(provider);
  const storeSlug = provider.slug;
  const isProActive = isProviderProActive({
    planTier: mappedProvider.planTier,
    proExpiresAt: mappedProvider.proExpiresAt,
  });

  const getConnectedAccount = async () =>
    env.DB.prepare(
      "SELECT * FROM zernio_connections WHERE store_slug = ? AND status = 'connected' LIMIT 1",
    )
      .bind(storeSlug)
      .first<ZernioConnectionRow>()
      .catch(() => null);

  if (path === '/api/admin/ig-growth' && method === 'GET') {
    const [conn, rulesRes, ibRes] = await Promise.all([
      getConnectedAccount(),
      env.DB.prepare(
        'SELECT * FROM ig_automation_rules WHERE store_slug = ? ORDER BY trigger_type ASC, priority DESC, updated_at DESC',
      )
        .bind(storeSlug)
        .all<IgAutomationRuleRow>()
        .catch(() => ({ results: [] as IgAutomationRuleRow[] })),
      env.DB.prepare('SELECT * FROM ig_ice_breakers WHERE store_slug = ? ORDER BY sort_order ASC')
        .bind(storeSlug)
        .all<IgIceBreakerRow>()
        .catch(() => ({ results: [] as IgIceBreakerRow[] })),
    ]);

    let webhookCommentEnabled = false;
    let webhookStatusNote = '';
    if (isProActive && conn?.zernio_account_id && env.ZERNIO_API_KEY) {
      const checkFn = deps.checkWebhook ?? checkAndSyncZernioCommentWebhook;
      const whStatus = await checkFn(env.ZERNIO_API_KEY, { syncIfMissing: true });
      webhookCommentEnabled = whStatus.commentEnabled;
      webhookStatusNote = whStatus.statusNote;
    }

    return json({
      isProActive,
      isConnected: Boolean(conn?.zernio_account_id),
      igHandle: conn?.ig_handle || mappedProvider.instagramHandle || '',
      accountId: conn?.zernio_account_id || '',
      webhookCommentEnabled,
      webhookStatusNote,
      rules: (rulesRes.results ?? []).map(mapIgAutomationRuleRow),
      iceBreakers: (ibRes.results ?? []).map(mapIgIceBreakerRow),
    });
  }

  if (!isProActive) {
    return json(
      {
        error: `Zahya Pro (${PRO_PLAN_PRICE_EGP.toLocaleString('en-US')} EGP/month) is required for Instagram Comment-to-DM, Story Reply, and Ice Breakers.`,
        code: 'pro_required',
        upgradeUrl: '/admin/upgrade?feature=instagram',
        priceEgp: PRO_PLAN_PRICE_EGP,
      },
      402,
    );
  }

  if (path === '/api/admin/ig-growth/sync-webhook' && method === 'POST') {
    if (!env.ZERNIO_API_KEY) {
      return json({ commentEnabled: false, statusNote: 'Zernio API key not configured on this environment.' });
    }
    const checkFn = deps.checkWebhook ?? checkAndSyncZernioCommentWebhook;
    const result = await checkFn(env.ZERNIO_API_KEY, { syncIfMissing: true });
    return json(result);
  }

  if (path === '/api/admin/ig-growth/posts' && method === 'GET') {
    const conn = await getConnectedAccount();
    if (!conn?.zernio_account_id) {
      return json({ error: 'Connect Instagram first to load recent posts.' }, 400);
    }
    if (!env.ZERNIO_API_KEY) {
      return json({ posts: [] });
    }
    const listFn = deps.listRecentPosts ?? listZernioRecentInstagramPosts;
    const posts = await listFn(env.ZERNIO_API_KEY, conn.zernio_account_id);
    return json({ posts });
  }

  const verifyLinkedOfferOwned = async (rawId: unknown): Promise<string | null> => {
    const clean = cleanIgSafeText(rawId, 64, false);
    if (!clean) return '';
    if (deps.virtualOffers?.some((v) => v.id === clean)) {
      return clean;
    }
    const owned = await env.DB.prepare('SELECT id FROM services WHERE id = ? AND provider_id = ? LIMIT 1')
      .bind(clean, provider.id)
      .first<{ id: string }>()
      .catch(() => null);
    return owned ? owned.id : null;
  };

  if (path === '/api/admin/ig-growth/rules' && method === 'POST') {
    const body = await readJsonBodySafe(request);
    const triggerType = validateTriggerType(body.triggerType);
    const ruleName = cleanIgSafeText(body.ruleName, 80, false);
    const targetPostId = cleanIgSafeText(body.targetPostId, 120, false);
    const targetPostLabel = cleanIgSafeText(body.targetPostLabel, 140, false);
    const matchMode = validateMatchMode(body.matchMode);
    const keywords = parseKeywordList(String(body.keywords ?? '')).join(', ');
    if (matchMode !== 'any' && !keywords) {
      return json({ error: 'Enter at least one trigger keyword, or switch match mode to "Any".' }, 400);
    }
    const linkedOfferId = await verifyLinkedOfferOwned(body.linkedOfferId);
    if (linkedOfferId === null) {
      return json({ error: 'Selected offer/service does not belong to this store.' }, 400);
    }
    const replyDmText = cleanIgSafeText(body.replyDmText, MAX_IG_RULE_DM_LEN, true);
    const publicCommentReply =
      triggerType === 'comment'
        ? cleanIgSafeText(body.publicCommentReply, MAX_IG_PUBLIC_COMMENT_LEN, false)
        : '';
    const ctaButtonLabel = cleanIgSafeText(body.ctaButtonLabel, 20, false);
    const priority = Math.max(0, Math.min(99, Math.round(Number(body.priority) || 0)));
    const isActive = body.isActive === false ? 0 : 1;
    const nowIso = new Date().toISOString();
    const id = `igr_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;

    await env.DB.prepare(
      `INSERT INTO ig_automation_rules (
        id, provider_id, store_slug, trigger_type, rule_name, target_post_id, target_post_label,
        match_mode, keywords, linked_offer_id, reply_dm_text, public_comment_reply, cta_button_label,
        priority, is_active, trigger_count, last_triggered_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '', ?, ?)`,
    )
      .bind(
        id,
        provider.id,
        storeSlug,
        triggerType,
        ruleName,
        targetPostId,
        targetPostLabel,
        matchMode,
        keywords,
        linkedOfferId,
        replyDmText,
        publicCommentReply,
        ctaButtonLabel,
        priority,
        isActive,
        nowIso,
        nowIso,
      )
      .run();

    if (triggerType === 'comment' && env.ZERNIO_API_KEY) {
      const checkFn = deps.checkWebhook ?? checkAndSyncZernioCommentWebhook;
      await checkFn(env.ZERNIO_API_KEY, { syncIfMissing: true }).catch(() => {});
    }
    await bumpSyncVersion(env.DB, provider.id);

    const created = await env.DB.prepare('SELECT * FROM ig_automation_rules WHERE id = ? LIMIT 1')
      .bind(id)
      .first<IgAutomationRuleRow>();
    return json({ rule: created ? mapIgAutomationRuleRow(created) : null }, 201);
  }

  const ruleMatch = /^\/api\/admin\/ig-growth\/rules\/([A-Za-z0-9_-]{4,64})$/.exec(path);
  if (ruleMatch) {
    const existing = await env.DB.prepare(
      'SELECT * FROM ig_automation_rules WHERE id = ? AND store_slug = ? LIMIT 1',
    )
      .bind(ruleMatch[1], storeSlug)
      .first<IgAutomationRuleRow>();
    if (!existing) return json({ error: 'Automation rule not found.' }, 404);

    if (method === 'DELETE') {
      await env.DB.prepare('DELETE FROM ig_automation_rules WHERE id = ? AND store_slug = ?')
        .bind(existing.id, storeSlug)
        .run();
      await bumpSyncVersion(env.DB, provider.id);
      return json({ ok: true });
    }

    if (method === 'PATCH') {
      const body = await readJsonBodySafe(request);
      const triggerType =
        body.triggerType !== undefined
          ? validateTriggerType(body.triggerType)
          : validateTriggerType(existing.trigger_type);
      const ruleName =
        body.ruleName !== undefined ? cleanIgSafeText(body.ruleName, 80, false) : existing.rule_name;
      const targetPostId =
        body.targetPostId !== undefined ? cleanIgSafeText(body.targetPostId, 120, false) : existing.target_post_id;
      const targetPostLabel =
        body.targetPostLabel !== undefined
          ? cleanIgSafeText(body.targetPostLabel, 140, false)
          : existing.target_post_label;
      const matchMode =
        body.matchMode !== undefined ? validateMatchMode(body.matchMode) : validateMatchMode(existing.match_mode);
      const keywords =
        body.keywords !== undefined ? parseKeywordList(String(body.keywords ?? '')).join(', ') : existing.keywords;
      if (matchMode !== 'any' && !keywords) {
        return json({ error: 'Enter at least one trigger keyword, or switch match mode to "Any".' }, 400);
      }
      let linkedOfferId = existing.linked_offer_id;
      if (body.linkedOfferId !== undefined) {
        const checked = await verifyLinkedOfferOwned(body.linkedOfferId);
        if (checked === null) {
          return json({ error: 'Selected offer/service does not belong to this store.' }, 400);
        }
        linkedOfferId = checked;
      }
      const replyDmText =
        body.replyDmText !== undefined
          ? cleanIgSafeText(body.replyDmText, MAX_IG_RULE_DM_LEN, true)
          : existing.reply_dm_text;
      const publicCommentReply =
        triggerType === 'comment'
          ? body.publicCommentReply !== undefined
            ? cleanIgSafeText(body.publicCommentReply, MAX_IG_PUBLIC_COMMENT_LEN, false)
            : existing.public_comment_reply
          : '';
      const ctaButtonLabel =
        body.ctaButtonLabel !== undefined
          ? cleanIgSafeText(body.ctaButtonLabel, 20, false)
          : existing.cta_button_label;
      const priority =
        body.priority !== undefined
          ? Math.max(0, Math.min(99, Math.round(Number(body.priority) || 0)))
          : existing.priority;
      const isActive = body.isActive !== undefined ? (body.isActive ? 1 : 0) : existing.is_active;
      const updatedAt = new Date().toISOString();

      await env.DB.prepare(
        `UPDATE ig_automation_rules SET
          trigger_type = ?, rule_name = ?, target_post_id = ?, target_post_label = ?,
          match_mode = ?, keywords = ?, linked_offer_id = ?, reply_dm_text = ?,
          public_comment_reply = ?, cta_button_label = ?, priority = ?, is_active = ?, updated_at = ?
         WHERE id = ? AND store_slug = ?`,
      )
        .bind(
          triggerType,
          ruleName,
          targetPostId,
          targetPostLabel,
          matchMode,
          keywords,
          linkedOfferId,
          replyDmText,
          publicCommentReply,
          ctaButtonLabel,
          priority,
          isActive,
          updatedAt,
          existing.id,
          storeSlug,
        )
        .run();

      await bumpSyncVersion(env.DB, provider.id);
      const updated = await env.DB.prepare('SELECT * FROM ig_automation_rules WHERE id = ? LIMIT 1')
        .bind(existing.id)
        .first<IgAutomationRuleRow>();
      return json({ rule: updated ? mapIgAutomationRuleRow(updated) : null });
    }
  }

  if (path === '/api/admin/ig-growth/ice-breakers' && method === 'PUT') {
    const body = await readJsonBodySafe(request);
    const rawItems = Array.isArray(body.iceBreakers) ? body.iceBreakers : [];
    const sanitized = sanitizeIceBreakersList(
      rawItems.map((raw) => {
        const rec = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
        return {
          id: typeof rec.id === 'string' ? rec.id : undefined,
          question: String(rec.question ?? ''),
          actionType: rec.actionType as never,
          linkedOfferId: typeof rec.linkedOfferId === 'string' ? rec.linkedOfferId : '',
          customReplyText: typeof rec.customReplyText === 'string' ? rec.customReplyText : '',
          isActive: rec.isActive !== false,
        };
      }),
    );

    // Ensure any linked offer IDs belong strictly to this provider
    for (const item of sanitized) {
      if (item.linkedOfferId) {
        const checked = await verifyLinkedOfferOwned(item.linkedOfferId);
        if (checked === null) {
          return json({ error: `Offer/service "${item.linkedOfferId}" does not belong to this store.` }, 400);
        }
      }
    }

    const nowIso = new Date().toISOString();
    await env.DB.prepare('DELETE FROM ig_ice_breakers WHERE store_slug = ?').bind(storeSlug).run();
    for (const item of sanitized) {
      await env.DB.prepare(
        `INSERT INTO ig_ice_breakers (
          id, provider_id, store_slug, sort_order, question, action_type,
          linked_offer_id, custom_reply_text, payload_key, is_active, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(
          item.id,
          provider.id,
          storeSlug,
          item.sortOrder,
          item.question,
          item.actionType,
          item.linkedOfferId,
          item.customReplyText,
          item.payloadKey,
          item.isActive ? 1 : 0,
          nowIso,
        )
        .run();
    }

    const conn = await getConnectedAccount();
    let syncedToInstagram = false;
    let syncWarning = '';
    const activeForIg = sanitized.filter((i) => i.isActive).map((i) => ({
      question: i.question,
      payload: i.payloadKey,
    }));
    if (conn?.zernio_account_id && (deps.syncIceBreakers || env.ZERNIO_API_KEY)) {
      const syncFn = deps.syncIceBreakers ?? syncZernioInstagramIceBreakers;
      const syncRes = await syncFn(env.ZERNIO_API_KEY || 'test_key', conn.zernio_account_id, activeForIg);
      syncedToInstagram = syncRes.ok;
      if (!syncRes.ok) syncWarning = syncRes.error || 'Saved in Zahya, but Instagram sync returned an error.';
    } else if (!conn?.zernio_account_id) {
      syncWarning = 'Saved in Zahya. Connect Instagram above to push these buttons live to your DM screen.';
    }

    await bumpSyncVersion(env.DB, provider.id);
    const savedRes = await env.DB.prepare('SELECT * FROM ig_ice_breakers WHERE store_slug = ? ORDER BY sort_order ASC')
      .bind(storeSlug)
      .all<IgIceBreakerRow>();

    return json({
      iceBreakers: (savedRes.results ?? []).map(mapIgIceBreakerRow),
      syncedToInstagram,
      ...(syncWarning ? { syncWarning } : {}),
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

function preferArabicForStoreAndBooking(
  textSample: string,
  preferredLang?: string | null,
  storeArabicCustomHint = false,
): boolean {
  if (preferredLang === 'en') return false;
  if (preferredLang === 'ar') return true;
  return /[\u0600-\u06FF]/.test(textSample) || storeArabicCustomHint;
}

async function resolveQrLocationButton(
  db: D1Database,
  opts: {
    provider: Pick<ProviderRow, 'id' | 'slug' | 'name'> &
      Partial<Pick<ProviderRow, 'studio_address' | 'studio_maps_url' | 'branches_json'>>;
    booking: {
      location_mode?: string | null;
      branch_id?: string | null;
      branch_name?: string | null;
      branch_address?: string | null;
    };
    langKey: 'ar' | 'en';
    customBtnTitle?: string;
  },
): Promise<{ mapsUrl: string; button: DmInteractiveButton | null }> {
  let providerLoc = opts.provider;
  if (
    providerLoc.studio_maps_url === undefined &&
    providerLoc.branches_json === undefined
  ) {
    const row = await db
      .prepare(
        'SELECT studio_address, studio_maps_url, branches_json FROM providers WHERE id = ? LIMIT 1',
      )
      .bind(opts.provider.id)
      .first<Pick<ProviderRow, 'studio_address' | 'studio_maps_url' | 'branches_json'>>()
      .catch(() => null);
    if (row) {
      providerLoc = { ...providerLoc, ...row };
    }
  }
  const { mapsUrl, locationLabel } = resolveBookingGoogleMapsInfo(opts.booking, providerLoc);
  if (!mapsUrl) {
    return { mapsUrl: '', button: null };
  }
  const title = sliceSafeUnicode(
    opts.customBtnTitle?.trim() || DM_TEMPLATE_SPECS.btn_open_location.defaults[opts.langKey],
    20,
  );
  const waFollowBody =
    opts.langKey === 'ar'
      ? `📍 موقع الموعد${locationLabel ? ` — ${locationLabel}` : ''}:`
      : `📍 Studio location${locationLabel ? ` — ${locationLabel}` : ''}:`;
  return {
    mapsUrl,
    button: {
      type: 'url',
      title,
      url: mapsUrl,
      waFollowBody,
    },
  };
}

export async function sendInstagramBookingSubmittedAckIfLinked(
  db: D1Database,
  opts: {
    apiKey?: string;
    provider: Pick<ProviderRow, 'id' | 'slug' | 'name' | 'require_deposit_receipt'> &
      Partial<Pick<ProviderRow, 'studio_address' | 'studio_maps_url' | 'branches_json'>>;
    booking: Pick<
      BookingRow,
      | 'id'
      | 'service_summary'
      | 'booking_date'
      | 'start_time'
      | 'end_time'
      | 'deposit_required'
      | 'deposit_status'
      | 'booking_status'
      | 'qr_token'
      | 'client_name'
      | 'branch_name'
    > &
      Partial<Pick<BookingRow, 'location_mode' | 'branch_id' | 'branch_address'>>;
    igContext: IgBookingTokenPayload;
    origin: string;
    sendStructuredReply?: (
      conversationId: string,
      accountId: string,
      payload: DmStructuredReply,
    ) => Promise<Pick<ZernioSendResult, 'ok'> & Partial<ZernioSendResult>>;
  },
): Promise<{ ok: boolean; skipped?: string }> {
  const { igContext, provider, booking } = opts;
  const nowIso = new Date().toISOString();

  let convo = igContext.u
    ? await db
        .prepare(
          'SELECT * FROM dm_conversations WHERE store_slug = ? AND zernio_account_id = ? AND sender_id = ? LIMIT 1',
        )
        .bind(provider.slug, igContext.a, igContext.u)
        .first<DmConversationRow>()
    : null;

  if (!convo && igContext.t) {
    convo = await db
      .prepare(
        'SELECT * FROM dm_conversations WHERE store_slug = ? AND zernio_account_id = ? AND thread_id = ? LIMIT 1',
      )
      .bind(provider.slug, igContext.a, igContext.t)
      .first<DmConversationRow>();
  }

  let effectiveThreadId = igContext.t.trim() || (convo?.thread_id ?? '').trim();
  const channelPlatform: DmChannelPlatform =
    igContext.ch === 'whatsapp' || convo?.platform === 'whatsapp' ? 'whatsapp' : 'instagram';
  const apiKey = (opts.apiKey ?? '').trim();
  if (!effectiveThreadId && apiKey && !opts.sendStructuredReply) {
    effectiveThreadId = await resolveZernioThreadIdForSender(apiKey, {
      accountId: igContext.a,
      senderId: igContext.u,
      senderUsername: igContext.un || convo?.sender_username || '',
      channel: channelPlatform,
    });
  }

  let convoId = convo?.id ?? '';
  if (convo) {
    await db
      .prepare(
        `UPDATE dm_conversations SET
          thread_id = ?, state = 'booked', handoff_paused = 0, last_booking_id = ?,
          followup_due_at = '', alert_type = '',
          sender_name = CASE WHEN ? != '' THEN ? ELSE sender_name END,
          sender_username = CASE WHEN ? != '' THEN ? ELSE sender_username END,
          last_message_at = ?
         WHERE id = ? AND store_slug = ?`,
      )
      .bind(
        effectiveThreadId,
        booking.id,
        booking.client_name.slice(0, 80),
        booking.client_name.slice(0, 80),
        (igContext.un ?? '').slice(0, 64),
        (igContext.un ?? '').slice(0, 64),
        nowIso,
        convo.id,
        provider.slug,
      )
      .run()
      .catch(() => {});
  } else {
    convoId = `dm_${crypto.randomUUID().replace(/-/g, '')}`;
    await db
      .prepare(
        `INSERT INTO dm_conversations (
          id, store_slug, platform, zernio_account_id, sender_id, thread_id, state, draft_service_id, draft_date, draft_time,
          handoff_paused, last_message_at, last_inbound_message_id, last_reply_text, last_reply_at,
          preferred_lang, sender_name, sender_username, last_message_text, handoff_reason, last_booking_id
        ) VALUES (?, ?, ?, ?, ?, ?, 'booked', '', '', '', 0, ?, '', '', '', '', ?, ?, '', '', ?)`,
      )
      .bind(
        convoId,
        provider.slug,
        channelPlatform,
        igContext.a,
        igContext.u,
        effectiveThreadId,
        nowIso,
        booking.client_name.slice(0, 80),
        (igContext.un ?? '').slice(0, 64),
        booking.id,
      )
      .run()
      .catch(() => {});
  }

  if (!effectiveThreadId) {
    return { ok: false, skipped: 'pending_user_dm_reply' };
  }

  const templatesByLang = await loadDmTemplatesByLang(db, provider.slug);
  const storeArabicTemplateHint = doesStorePreferArabicTemplates(templatesByLang);
  const useArabic = preferArabicForStoreAndBooking(
    `${provider.name} ${booking.service_summary} ${booking.client_name}`,
    convo?.preferred_lang,
    storeArabicTemplateHint,
  );
  const langKey = useArabic ? 'ar' : 'en';
  const waitingReceiptReview =
    booking.deposit_status === 'pending_review' ||
    Boolean(provider.require_deposit_receipt && booking.deposit_required > 0);
  const waitingApproval = booking.booking_status !== 'confirmed' || waitingReceiptReview;
  const dateLabel = formatDmWeekdayDateLabel(booking.booking_date, langKey);
  const timeLabel = formatDmBookingTimeLabel(booking.start_time, booking.end_time, langKey);
  const cleanOrigin = opts.origin.trim().replace(/\/+$/, '');
  const passUrl = `${cleanOrigin}/check-in/${encodeURIComponent(booking.qr_token)}`;

  const storeTemplates = langKey === 'en' ? templatesByLang.en : templatesByLang.ar;
  const branchLine = (booking.branch_name || '').trim();
  const rawAckText = waitingReceiptReview
    ? renderDmTemplateSafely({
        key: 'booking_submitted_dm',
        lang: langKey,
        customBody: storeTemplates.booking_submitted_dm,
        values: {
          client_name: booking.client_name,
          store_name: provider.name,
          service_name: booking.service_summary,
          date: dateLabel,
          time: timeLabel,
        },
      })
    : waitingApproval
      ? storeTemplates.booking_submitted_dm?.trim()
        ? renderDmTemplateSafely({
            key: 'booking_submitted_dm',
            lang: langKey,
            customBody: storeTemplates.booking_submitted_dm,
            values: {
              client_name: booking.client_name,
              store_name: provider.name,
              service_name: booking.service_summary,
              date: dateLabel,
              time: timeLabel,
            },
          })
        : useArabic
          ? `📩 تم استلام طلب حجزك في ${provider.name} وهو قيد التأكيد!\n\n✨ ${booking.service_summary}\n📅 ${dateLabel}\n🕒 ${timeLabel}\n\nبمجرد تأكيد الحجز من الإدارة، هيتبعتلك كود الدخول (QR) هنا تلقائياً ✅`
          : `📩 Booking request received at ${provider.name}!\n\n✨ ${booking.service_summary}\n📅 ${dateLabel}\n🕒 ${timeLabel}\n\nOnce confirmed by our team, your QR Check-In Pass will be sent right here automatically ✅`
      : useArabic
        ? `🎉 تم تسجيل حجزك في ${provider.name} بنجاح!\n\n✨ ${booking.service_summary}\n📅 ${dateLabel}\n🕒 ${timeLabel}`
        : `🎉 Your booking at ${provider.name} is received!\n\n✨ ${booking.service_summary}\n📅 ${dateLabel}\n🕒 ${timeLabel}`;
  const ackText =
    branchLine && !rawAckText.includes(branchLine)
      ? rawAckText.includes(timeLabel)
        ? rawAckText.replace(timeLabel, `${timeLabel}\n📍 ${branchLine}`)
        : `${rawAckText}\n📍 ${branchLine}`
      : rawAckText;

  const qrBtnTitle = sliceSafeUnicode(
    storeTemplates.btn_open_qr?.trim() || DM_TEMPLATE_SPECS.btn_open_qr.defaults[langKey],
    20,
  );
  const locAction = !waitingApproval
    ? await resolveQrLocationButton(db, {
        provider,
        booking,
        langKey,
        customBtnTitle: storeTemplates.btn_open_location,
      })
    : { mapsUrl: '', button: null };
  const payload: DmStructuredReply = waitingApproval
    ? { text: sliceSafeUnicode(ackText, 900) }
    : {
        text: sliceSafeUnicode(ackText, 640),
        fallbackText: sliceSafeUnicode(
          `${ackText}\n\n🎟️ ${passUrl}${locAction.mapsUrl ? `\n📍 ${locAction.mapsUrl}` : ''}`,
          900,
        ),
        buttons: [
          {
            type: 'url',
            title: qrBtnTitle,
            url: passUrl,
          },
          ...(locAction.button ? [locAction.button] : []),
        ],
      };

  if (!apiKey && !opts.sendStructuredReply) {
    return { ok: false, skipped: 'missing_api_key' };
  }

  const sendResult = opts.sendStructuredReply
    ? await opts.sendStructuredReply(effectiveThreadId, igContext.a, payload)
    : await sendZernioStructuredMessage(apiKey, effectiveThreadId, igContext.a, payload, {
        channel: channelPlatform,
      });

  if (!sendResult.ok) {
    return { ok: false, skipped: sendResult.error || 'send_failed' };
  }

  if (convoId) {
    await db
      .prepare('UPDATE dm_conversations SET last_reply_text = ?, last_reply_at = ? WHERE id = ? AND store_slug = ?')
      .bind(ackText.slice(0, 1000), nowIso, convoId, provider.slug)
      .run()
      .catch(() => {});
    await recordDispatchedExternalIds(
      db,
      igContext.a,
      sendResult.externalMessageIds ?? [sendResult.externalMessageId],
      nowIso,
    );
    await recordDmMessage(db, {
      conversationId: convoId,
      storeSlug: provider.slug,
      accountId: igContext.a,
      threadId: effectiveThreadId,
      senderId: igContext.u,
      direction: 'outbound',
      senderRole: 'bot',
      senderName: 'Zahya AI',
      bodyText: ackText,
      externalMessageId: sendResult.externalMessageId,
      createdAt: nowIso,
    }).catch(() => {});
    if (channelPlatform === 'whatsapp' && (sendResult.sentCount ?? 1) > 1) {
      await recordWhatsappExtraUnits(db, {
        storeSlug: provider.slug,
        accountId: igContext.a,
        conversationId: convoId,
        extraUnits: (sendResult.sentCount ?? 1) - 1,
        createdAt: nowIso,
      });
    }
  }

  return { ok: true };
}

export async function sendInstagramQrPassOnConfirmIfLinked(
  db: D1Database,
  opts: {
    apiKey?: string;
    provider: Pick<ProviderRow, 'id' | 'slug' | 'name'> &
      Partial<Pick<ProviderRow, 'studio_address' | 'studio_maps_url' | 'branches_json'>>;
    booking: Pick<
      BookingRow,
      | 'id'
      | 'ig_sender_id'
      | 'service_summary'
      | 'booking_date'
      | 'start_time'
      | 'end_time'
      | 'qr_token'
      | 'booking_status'
      | 'deposit_status'
      | 'branch_name'
    > &
      Partial<Pick<BookingRow, 'location_mode' | 'branch_id' | 'branch_address'>> & {
        client_name?: string;
      };
    previousBookingStatus?: string;
    previousDepositStatus?: string;
    origin: string;
    sendStructuredReply?: (
      conversationId: string,
      accountId: string,
      payload: DmStructuredReply,
    ) => Promise<Pick<ZernioSendResult, 'ok'> & Partial<ZernioSendResult>>;
  },
): Promise<{ sent: boolean; reason?: string; checkInUrl?: string; threadId?: string }> {
  const { booking, provider } = opts;
  const igSenderId = (booking.ig_sender_id ?? '').trim();
  if (!igSenderId) {
    return { sent: false, reason: 'not_ig_linked' };
  }
  if (
    opts.previousBookingStatus === 'confirmed' &&
    opts.previousDepositStatus === 'verified'
  ) {
    return { sent: false, reason: 'already_confirmed' };
  }

  const convo = await db
    .prepare(
      `SELECT c.*, zc.platform AS conn_platform
       FROM dm_conversations c
       JOIN zernio_connections zc
         ON zc.store_slug = c.store_slug
        AND zc.zernio_account_id = c.zernio_account_id
        AND zc.status = 'connected'
       WHERE c.store_slug = ? AND c.sender_id = ?
       ORDER BY c.last_message_at DESC
       LIMIT 1`,
    )
    .bind(provider.slug, igSenderId)
    .first<DmConversationRow & { conn_platform?: string }>();

  const accountId = (convo?.zernio_account_id ?? '').trim();
  const threadId = (convo?.thread_id ?? '').trim();
  const channelPlatform = normalizeZernioPlatform(convo?.conn_platform || convo?.platform);
  if (!convo || !accountId || !threadId) {
    return { sent: false, reason: 'no_connected_ig_thread' };
  }

  const apiKey = (opts.apiKey ?? '').trim();
  if (!apiKey && !opts.sendStructuredReply) {
    return { sent: false, reason: 'missing_api_key' };
  }

  const templatesByLang = await loadDmTemplatesByLang(db, provider.slug);
  const storeArabicTemplateHint = doesStorePreferArabicTemplates(templatesByLang);
  const useArabic = preferArabicForStoreAndBooking(
    `${provider.name} ${booking.service_summary}`,
    convo.preferred_lang,
    storeArabicTemplateHint,
  );
  const langKey = useArabic ? 'ar' : 'en';
  const cleanOrigin = opts.origin.trim().replace(/\/+$/, '');
  const checkInUrl = `${cleanOrigin}/check-in/${encodeURIComponent(booking.qr_token)}`;
  const dateLabel = formatDmWeekdayDateLabel(booking.booking_date, langKey);
  const timeLabel = formatDmBookingTimeLabel(booking.start_time, booking.end_time, langKey);

  const storeTemplates = langKey === 'en' ? templatesByLang.en : templatesByLang.ar;
  const rawQrText = renderDmTemplateSafely({
    key: 'qr_confirm_dm',
    lang: langKey,
    customBody: storeTemplates.qr_confirm_dm,
    values: {
      client_name: booking.client_name || convo.sender_name || '',
      store_name: provider.name,
      service_name: booking.service_summary,
      date: dateLabel,
      time: timeLabel,
    },
  });
  const qrBranchLine = (booking.branch_name || '').trim();
  const qrText =
    qrBranchLine && !rawQrText.includes(qrBranchLine)
      ? rawQrText.includes(timeLabel)
        ? rawQrText.replace(timeLabel, `${timeLabel}\n📍 ${qrBranchLine}`)
        : `${rawQrText}\n📍 ${qrBranchLine}`
      : rawQrText;
  const qrBtnTitle = sliceSafeUnicode(
    storeTemplates.btn_open_qr?.trim() || DM_TEMPLATE_SPECS.btn_open_qr.defaults[langKey],
    20,
  );
  const locAction = await resolveQrLocationButton(db, {
    provider,
    booking,
    langKey,
    customBtnTitle: storeTemplates.btn_open_location,
  });

  const payload: DmStructuredReply = {
    text: sliceSafeUnicode(qrText, 640),
    fallbackText: sliceSafeUnicode(
      `${qrText}\n\n🎟️ ${checkInUrl}${locAction.mapsUrl ? `\n📍 ${locAction.mapsUrl}` : ''}`,
      900,
    ),
    buttons: [
      {
        type: 'url',
        title: qrBtnTitle,
        url: checkInUrl,
      },
      ...(locAction.button ? [locAction.button] : []),
    ],
  };

  const sendResult = opts.sendStructuredReply
    ? await opts.sendStructuredReply(threadId, accountId, payload)
    : await sendZernioStructuredMessage(apiKey, threadId, accountId, payload, {
        channel: channelPlatform,
      });

  if (!sendResult.ok) {
    console.warn(
      JSON.stringify({
        level: 'warn',
        event: 'ig_confirm_qr_send_failed',
        store_slug: provider.slug,
        booking_id: booking.id,
        account_id: accountId,
        error: sendResult.error || 'send_failed',
      }),
    );
    return { sent: false, reason: sendResult.error || 'send_failed' };
  }

  const nowIso = new Date().toISOString();
  await recordDispatchedExternalIds(
    db,
    accountId,
    sendResult.externalMessageIds ?? [sendResult.externalMessageId],
    nowIso,
  );
  await db
    .prepare(
      `UPDATE dm_conversations SET
        state = 'booked', handoff_paused = 0, crm_status = 'resolved', last_booking_id = ?,
        last_reply_text = ?, last_reply_at = ?, followup_due_at = '', alert_type = ''
       WHERE id = ? AND store_slug = ?`,
    )
    .bind(booking.id, qrText.slice(0, 1000), nowIso, convo.id, provider.slug)
    .run()
    .catch(() => {});

  await recordDmMessage(db, {
    conversationId: convo.id,
    storeSlug: provider.slug,
    accountId,
    threadId,
    senderId: igSenderId,
    direction: 'outbound',
    senderRole: 'bot',
    senderName: 'Zahya AI',
    bodyText: qrText,
    externalMessageId: sendResult.externalMessageId,
    createdAt: nowIso,
  }).catch(() => {});
  if (channelPlatform === 'whatsapp' && (sendResult.sentCount ?? 1) > 1) {
    await recordWhatsappExtraUnits(db, {
      storeSlug: provider.slug,
      accountId,
      conversationId: convo.id,
      extraUnits: (sendResult.sentCount ?? 1) - 1,
      createdAt: nowIso,
    });
  }

  return { sent: true, checkInUrl, threadId };
}

export interface CrmManualBookingNotifyResult {
  linked: boolean;
  sent: boolean;
  kind?: 'qr_confirmed' | 'pending_ack';
  reason?: string;
  platform?: DmChannelPlatform;
  checkInUrl?: string;
}

export async function sendCrmManualBookingNotification(
  db: D1Database,
  opts: {
    apiKey?: string;
    provider: Pick<ProviderRow, 'id' | 'slug' | 'name' | 'require_deposit_receipt'> &
      Partial<Pick<ProviderRow, 'studio_address' | 'studio_maps_url' | 'branches_json'>>;
    conversationId: string;
    booking: Pick<
      BookingRow,
      | 'id'
      | 'client_name'
      | 'service_summary'
      | 'booking_date'
      | 'start_time'
      | 'end_time'
      | 'qr_token'
      | 'booking_status'
      | 'deposit_status'
      | 'deposit_required'
      | 'branch_name'
    > &
      Partial<Pick<BookingRow, 'location_mode' | 'branch_id' | 'branch_address'>>;
    generateQr: boolean;
    origin: string;
    nowIso?: string;
    sendStructuredReply?: (
      conversationId: string,
      accountId: string,
      payload: DmStructuredReply,
    ) => Promise<Pick<ZernioSendResult, 'ok'> & Partial<ZernioSendResult>>;
  },
): Promise<CrmManualBookingNotifyResult> {
  const cleanConvoId = (opts.conversationId || '').trim();
  if (!cleanConvoId) {
    return { linked: false, sent: false, reason: 'missing_conversation_id' };
  }

  const convo = await db
    .prepare('SELECT * FROM dm_conversations WHERE id = ? AND store_slug = ? LIMIT 1')
    .bind(cleanConvoId, opts.provider.slug)
    .first<DmConversationRow>();

  if (!convo) {
    return { linked: false, sent: false, reason: 'conversation_not_found' };
  }

  const initialPlatform = normalizeZernioPlatform(convo.platform);
  const nowIso = (opts.nowIso || '').trim() || new Date().toISOString();

  // Always link the CRM conversation to the newly created booking and mark it booked/resolved
  // so it moves out of Needs Reply / Questions into Booked (or Pending if status === 'pending').
  await db
    .prepare(
      `UPDATE dm_conversations SET
        state = 'booked', handoff_paused = 0, crm_status = 'resolved', last_booking_id = ?,
        followup_due_at = '', alert_type = ''
       WHERE id = ? AND store_slug = ?`,
    )
    .bind(opts.booking.id, convo.id, opts.provider.slug)
    .run()
    .catch(() => {});

  // Verify the 24-hour inbound messaging window before attempting automated dispatch.
  let rawLastInbound = (convo.last_inbound_at || '').trim();
  if (!rawLastInbound) {
    const latestIn = await db
      .prepare(
        "SELECT created_at FROM dm_messages WHERE conversation_id = ? AND store_slug = ? AND direction = 'inbound' ORDER BY created_at DESC LIMIT 1",
      )
      .bind(convo.id, opts.provider.slug)
      .first<{ created_at?: string }>()
      .catch(() => null);
    rawLastInbound = (latestIn?.created_at || convo.last_message_at || '').trim();
  }

  const nowMs = Date.parse(nowIso);
  const lastInboundMs = rawLastInbound ? Date.parse(rawLastInbound) : Number.NaN;
  const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;
  if (
    !Number.isFinite(lastInboundMs) ||
    !Number.isFinite(nowMs) ||
    nowMs - lastInboundMs >= TWENTY_FOUR_HOURS_MS
  ) {
    return {
      linked: true,
      sent: false,
      reason: 'window_expired',
      platform: initialPlatform,
    };
  }

  const convoAccountId = (convo.zernio_account_id || '').trim();
  const conn = convoAccountId
    ? await db
        .prepare(
          "SELECT * FROM zernio_connections WHERE store_slug = ? AND zernio_account_id = ? AND status = 'connected' LIMIT 1",
        )
        .bind(opts.provider.slug, convoAccountId)
        .first<ZernioConnectionRow>()
    : await db
        .prepare(
          "SELECT * FROM zernio_connections WHERE store_slug = ? AND LOWER(COALESCE(platform, 'instagram')) = ? AND status = 'connected' LIMIT 1",
        )
        .bind(opts.provider.slug, initialPlatform)
        .first<ZernioConnectionRow>();

  const accountId = (conn?.zernio_account_id || convoAccountId).trim();
  const threadId = (convo.thread_id || '').trim();
  const channelPlatform = normalizeZernioPlatform(conn?.platform || convo.platform);
  if (!conn || !accountId || !threadId) {
    return {
      linked: true,
      sent: false,
      reason: 'channel_disconnected',
      platform: channelPlatform,
    };
  }

  const apiKey = (opts.apiKey || '').trim();
  if (!apiKey && !opts.sendStructuredReply) {
    return {
      linked: true,
      sent: false,
      reason: 'missing_api_key',
      platform: channelPlatform,
    };
  }

  const templatesByLang = await loadDmTemplatesByLang(db, opts.provider.slug);
  const storeArabicTemplateHint = doesStorePreferArabicTemplates(templatesByLang);
  const useArabic = preferArabicForStoreAndBooking(
    `${opts.provider.name} ${opts.booking.service_summary} ${opts.booking.client_name}`,
    convo.preferred_lang,
    storeArabicTemplateHint,
  );
  const langKey = useArabic ? 'ar' : 'en';
  const storeTemplates = langKey === 'en' ? templatesByLang.en : templatesByLang.ar;
  const cleanOrigin = opts.origin.trim().replace(/\/+$/, '');
  const hasActiveQr =
    opts.generateQr && Boolean(opts.booking.qr_token) && !opts.booking.qr_token.startsWith('noqr_');
  const checkInUrl = hasActiveQr
    ? `${cleanOrigin}/check-in/${encodeURIComponent(opts.booking.qr_token)}`
    : '';
  const dateLabel = formatDmWeekdayDateLabel(opts.booking.booking_date, langKey);
  const timeLabel = formatDmBookingTimeLabel(opts.booking.start_time, opts.booking.end_time, langKey);
  const branchLine = (opts.booking.branch_name || '').trim();
  const qrBtnTitle = sliceSafeUnicode(
    storeTemplates.btn_open_qr?.trim() || DM_TEMPLATE_SPECS.btn_open_qr.defaults[langKey],
    20,
  );

  const isConfirmed = opts.booking.booking_status === 'confirmed';
  const kind: 'qr_confirmed' | 'pending_ack' = isConfirmed ? 'qr_confirmed' : 'pending_ack';

  let messageText = '';
  let payload: DmStructuredReply;

  if (isConfirmed) {
    const locAction = await resolveQrLocationButton(db, {
      provider: opts.provider,
      booking: opts.booking,
      langKey,
      customBtnTitle: storeTemplates.btn_open_location,
    });
    const rawConfirmText = hasActiveQr
      ? renderDmTemplateSafely({
          key: 'qr_confirm_dm',
          lang: langKey,
          customBody: storeTemplates.qr_confirm_dm,
          values: {
            client_name: opts.booking.client_name || convo.sender_name || '',
            store_name: opts.provider.name,
            service_name: opts.booking.service_summary,
            date: dateLabel,
            time: timeLabel,
          },
        })
      : useArabic
        ? `✅ تم تأكيد حجزك في ${opts.provider.name}!\n\n✨ ${opts.booking.service_summary}\n📅 ${dateLabel}\n🕒 ${timeLabel}`
        : `✅ Your appointment is confirmed at ${opts.provider.name}!\n\n✨ ${opts.booking.service_summary}\n📅 ${dateLabel}\n🕒 ${timeLabel}`;

    messageText =
      branchLine && !rawConfirmText.includes(branchLine)
        ? rawConfirmText.includes(timeLabel)
          ? rawConfirmText.replace(timeLabel, `${timeLabel}\n📍 ${branchLine}`)
          : `${rawConfirmText}\n📍 ${branchLine}`
        : rawConfirmText;

    const confirmButtons: DmInteractiveButton[] = [
      ...(hasActiveQr
        ? [
            {
              type: 'url' as const,
              title: qrBtnTitle,
              url: checkInUrl,
            },
          ]
        : []),
      ...(locAction.button ? [locAction.button] : []),
    ];
    const fallbackLinks = [
      ...(hasActiveQr ? [`🎟️ ${checkInUrl}`] : []),
      ...(locAction.mapsUrl ? [`📍 ${locAction.mapsUrl}`] : []),
    ].join('\n');

    payload =
      confirmButtons.length > 0
        ? {
            text: sliceSafeUnicode(messageText, 640),
            fallbackText: sliceSafeUnicode(
              fallbackLinks ? `${messageText}\n\n${fallbackLinks}` : messageText,
              900,
            ),
            buttons: confirmButtons,
          }
        : { text: sliceSafeUnicode(messageText, 900) };
  } else {
    const rawPendingText = storeTemplates.booking_submitted_dm?.trim()
      ? renderDmTemplateSafely({
          key: 'booking_submitted_dm',
          lang: langKey,
          customBody: storeTemplates.booking_submitted_dm,
          values: {
            client_name: opts.booking.client_name || convo.sender_name || '',
            store_name: opts.provider.name,
            service_name: opts.booking.service_summary,
            date: dateLabel,
            time: timeLabel,
          },
        })
      : useArabic
        ? `📩 تم تسجيل طلب حجزك في ${opts.provider.name} وهو قيد التأكيد!\n\n✨ ${opts.booking.service_summary}\n📅 ${dateLabel}\n🕒 ${timeLabel}\n\nبمجرد تأكيد الحجز من الإدارة، هيتبعتلك كود الدخول (QR) هنا تلقائياً ✅`
        : `📩 Booking request recorded at ${opts.provider.name}!\n\n✨ ${opts.booking.service_summary}\n📅 ${dateLabel}\n🕒 ${timeLabel}\n\nOnce confirmed by our team, your QR Check-In Pass will be sent right here automatically ✅`;

    messageText =
      branchLine && !rawPendingText.includes(branchLine)
        ? rawPendingText.includes(timeLabel)
          ? rawPendingText.replace(timeLabel, `${timeLabel}\n📍 ${branchLine}`)
          : `${rawPendingText}\n📍 ${branchLine}`
        : rawPendingText;

    payload = { text: sliceSafeUnicode(messageText, 900) };
  }

  const sendResult = opts.sendStructuredReply
    ? await opts.sendStructuredReply(threadId, accountId, payload)
    : await sendZernioStructuredMessage(apiKey, threadId, accountId, payload, {
        channel: channelPlatform,
      });

  if (!sendResult.ok) {
    return {
      linked: true,
      sent: false,
      reason: sendResult.windowExpired ? 'window_expired' : sendResult.error || 'send_failed',
      platform: channelPlatform,
    };
  }

  await recordDispatchedExternalIds(
    db,
    accountId,
    sendResult.externalMessageIds ?? [sendResult.externalMessageId],
    nowIso,
  );
  await db
    .prepare(
      'UPDATE dm_conversations SET last_reply_text = ?, last_reply_at = ? WHERE id = ? AND store_slug = ?',
    )
    .bind(messageText.slice(0, 1000), nowIso, convo.id, opts.provider.slug)
    .run()
    .catch(() => {});

  await recordDmMessage(db, {
    conversationId: convo.id,
    storeSlug: opts.provider.slug,
    accountId,
    threadId,
    senderId: convo.sender_id,
    direction: 'outbound',
    senderRole: 'bot',
    senderName: 'Zahya AI',
    bodyText: messageText,
    externalMessageId: sendResult.externalMessageId,
    createdAt: nowIso,
  }).catch(() => {});

  if (channelPlatform === 'whatsapp' && (sendResult.sentCount ?? 1) > 1) {
    await recordWhatsappExtraUnits(db, {
      storeSlug: opts.provider.slug,
      accountId,
      conversationId: convo.id,
      extraUnits: (sendResult.sentCount ?? 1) - 1,
      createdAt: nowIso,
    });
  }

  return {
    linked: true,
    sent: true,
    kind,
    platform: channelPlatform,
    ...(checkInUrl ? { checkInUrl } : {}),
  };
}

export type ExtractedStoryReply = {
  storyId: string;
  storyUrl?: string;
  linkStickerUrl?: string;
};

function asRecordObj(val: unknown): Record<string, unknown> | null {
  return val && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>) : null;
}

export function detectInboundMediaKind(sources: {
  msgObj?: Record<string, unknown>;
  payload?: Record<string, unknown>;
  msgMeta?: Record<string, unknown>;
  attachments?: Array<Record<string, unknown> | null>;
}): 'voice' | 'media' | '' {
  const { msgObj, payload, msgMeta, attachments } = sources;
  const msgType = String(
    msgObj?.type ??
      msgObj?.messageType ??
      msgObj?.contentType ??
      payload?.messageType ??
      msgMeta?.type ??
      msgMeta?.messageType ??
      '',
  )
    .trim()
    .toLowerCase();

  const isVoiceType = (t: string) =>
    t === 'audio' || t === 'voice' || t === 'ptt' || t === 'voice_note';
  const isStoryType = (t: string) =>
    t === 'story_reply' || t === 'story_mention' || t === 'story';
  const isOtherMediaType = (t: string) =>
    t === 'video' ||
    t === 'document' ||
    t === 'file' ||
    t === 'sticker' ||
    t === 'location' ||
    t === 'contacts';

  if (
    isVoiceType(msgType) ||
    asRecordObj(msgObj?.audio) ||
    asRecordObj(msgObj?.voice) ||
    asRecordObj(msgObj?.ptt) ||
    asRecordObj(payload?.audio) ||
    asRecordObj(payload?.voice)
  ) {
    return 'voice';
  }

  let hasNonStoryAttachment = false;
  for (const att of attachments ?? []) {
    if (!att) continue;
    const aType = String(att.type ?? att.originalType ?? att.kind ?? '').trim().toLowerCase();
    const origType = String(att.originalType ?? '').trim().toLowerCase();
    if (isStoryType(aType) || isStoryType(origType)) continue;
    hasNonStoryAttachment = true;
    const mime = String(att.mimeType ?? att.mime_type ?? att.contentType ?? '').trim().toLowerCase();
    const fileRef = String(att.url ?? att.downloadUrl ?? att.filename ?? att.fileName ?? '').trim();
    if (
      isVoiceType(aType) ||
      isVoiceType(origType) ||
      mime.startsWith('audio/') ||
      att.voice === true ||
      att.isVoice === true ||
      /\.(ogg|opus|mp3|m4a|aac|wav|amr|caf)(?:\?|$)/i.test(fileRef)
    ) {
      return 'voice';
    }
  }

  if (
    isOtherMediaType(msgType) ||
    asRecordObj(msgObj?.video) ||
    asRecordObj(msgObj?.document) ||
    asRecordObj(msgObj?.sticker) ||
    hasNonStoryAttachment
  ) {
    return 'media';
  }

  return '';
}

export function extractStoryReplyFromObjects(sources: {
  msgObj?: Record<string, unknown>;
  payload?: Record<string, unknown>;
  msgMeta?: Record<string, unknown>;
  attachments?: Array<Record<string, unknown> | null>;
}): ExtractedStoryReply | undefined {
  const { msgObj, payload, msgMeta, attachments } = sources;
  const payloadData = asRecordObj(payload?.data);
  const msgPlatformSpec = asRecordObj(msgObj?.platformSpecific);
  const metaPlatformSpec = asRecordObj(msgMeta?.platformSpecific);
  const msgReplyTo = asRecordObj(msgObj?.replyTo) ?? asRecordObj(msgObj?.reply_to);
  const metaReplyTo = asRecordObj(msgMeta?.replyTo) ?? asRecordObj(msgMeta?.reply_to);
  const specReplyTo =
    asRecordObj(msgPlatformSpec?.replyTo) ??
    asRecordObj(msgPlatformSpec?.reply_to) ??
    asRecordObj(metaPlatformSpec?.replyTo) ??
    asRecordObj(metaPlatformSpec?.reply_to);

  const candidateObj =
    asRecordObj(msgObj?.storyReply) ??
    asRecordObj(msgObj?.story_reply) ??
    asRecordObj(payload?.storyReply) ??
    asRecordObj(payload?.story_reply) ??
    asRecordObj(payloadData?.storyReply) ??
    asRecordObj(msgMeta?.storyReply) ??
    asRecordObj(msgMeta?.story_reply) ??
    asRecordObj(msgMeta?.story) ??
    asRecordObj(msgObj?.story) ??
    asRecordObj(msgReplyTo?.story) ??
    asRecordObj(metaReplyTo?.story) ??
    asRecordObj(specReplyTo?.story);

  if (candidateObj) {
    const storyId = String(candidateObj.storyId ?? candidateObj.story_id ?? candidateObj.id ?? '').trim();
    const storyUrl = String(
      candidateObj.storyUrl ?? candidateObj.story_url ?? candidateObj.url ?? candidateObj.cdn_url ?? '',
    ).trim();
    const linkStickerUrl = String(
      candidateObj.linkStickerUrl ?? candidateObj.link_sticker_url ?? candidateObj.link ?? '',
    ).trim();
    return {
      storyId,
      ...(storyUrl ? { storyUrl } : {}),
      ...(linkStickerUrl ? { linkStickerUrl } : {}),
    };
  }

  if (Array.isArray(attachments)) {
    for (const att of attachments) {
      if (!att) continue;
      const aType = String(att.type ?? att.originalType ?? '').trim().toLowerCase();
      const origType = String(att.originalType ?? '').trim().toLowerCase();
      const attPayload = asRecordObj(att.payload);
      const attStoryId = String(
        att.storyId ?? att.story_id ?? attPayload?.storyId ?? attPayload?.story_id ?? '',
      ).trim();
      const attUrl = String(
        att.storyUrl ?? att.url ?? attPayload?.url ?? attPayload?.storyUrl ?? '',
      ).trim();
      const attLink = String(att.linkStickerUrl ?? attPayload?.linkStickerUrl ?? '').trim();
      if (
        aType === 'story_reply' ||
        aType === 'story_mention' ||
        aType === 'story' ||
        origType === 'story_reply' ||
        origType === 'story_mention' ||
        origType === 'story' ||
        Boolean(attStoryId) ||
        Boolean(attPayload?.story)
      ) {
        return {
          storyId: attStoryId,
          ...(attUrl ? { storyUrl: attUrl } : {}),
          ...(attLink ? { linkStickerUrl: attLink } : {}),
        };
      }
    }
  }

  if (
    msgMeta?.isStoryReply === true ||
    msgObj?.isStoryReply === true ||
    msgMeta?.replyType === 'story_reply' ||
    String(msgObj?.messageType ?? msgMeta?.messageType ?? '').trim().toLowerCase() === 'story_reply'
  ) {
    return { storyId: '' };
  }

  return undefined;
}

async function resolveZernioStoryReplyContext(
  apiKey: string,
  params: {
    conversationId: string;
    platformMessageId?: string;
    messageId?: string;
    accountId: string;
    text?: string;
  },
): Promise<ExtractedStoryReply | null> {
  if (!apiKey || !params.conversationId || !params.accountId) return null;
  try {
    const listRes = await zernioFetchJson(
      apiKey,
      `/inbox/conversations/${encodeURIComponent(params.conversationId)}/messages?accountId=${encodeURIComponent(params.accountId)}&limit=5`,
      { method: 'GET', signal: AbortSignal.timeout(2000) },
    );
    if (!listRes.ok) return null;
    const dataObj = asRecordObj(listRes.data);
    const nestedData = asRecordObj(dataObj?.data);
    const rawMessages = Array.isArray(dataObj?.messages)
      ? dataObj.messages
      : Array.isArray(nestedData?.messages)
        ? nestedData.messages
        : Array.isArray(listRes.data)
          ? listRes.data
          : [];
    const msgs = rawMessages
      .map((m) => asRecordObj(m))
      .filter((m): m is Record<string, unknown> => Boolean(m));
    const wantIds = [params.platformMessageId, params.messageId]
      .map((x) => (x || '').trim())
      .filter(Boolean);
    const wantText = (params.text || '').trim();

    let matchedMsg = msgs.find((m) => {
      const ids = [m.platformMessageId, m.messageId, m.id, m._id, m.mid]
        .map((x) => String(x ?? '').trim())
        .filter(Boolean);
      return wantIds.some((w) => ids.includes(w));
    });
    if (!matchedMsg && wantText) {
      matchedMsg = msgs.find((m) => {
        const dir = String(m.direction ?? '').trim().toLowerCase();
        if (dir === 'outgoing') return false;
        return String(m.text ?? m.body ?? '').trim() === wantText;
      });
    }
    if (!matchedMsg) return null;

    const meta = { ...(asRecordObj(matchedMsg.metadata) ?? {}) };
    const atts = Array.isArray(matchedMsg.attachments)
      ? matchedMsg.attachments.map((a) => asRecordObj(a))
      : [];
    return extractStoryReplyFromObjects({ msgObj: matchedMsg, msgMeta: meta, attachments: atts }) ?? null;
  } catch {
    return null;
  }
}

export interface WebhookDeps {
  sendReply?: (input: {
    conversationId: string;
    accountId: string;
    message: string;
    channel?: DmChannelPlatform;
  }) => Promise<boolean>;
  sendStructuredReply?: (input: {
    conversationId: string;
    accountId: string;
    payload: DmStructuredReply;
    channel?: DmChannelPlatform;
  }) => Promise<boolean>;
  sendCommentPrivateReply?: (input: {
    postId: string;
    commentId: string;
    accountId: string;
    message: string;
    buttons?: DmInteractiveButton[];
    fallbackText?: string;
  }) => Promise<ZernioSendResult>;
  sendPublicCommentReply?: (input: {
    postId: string;
    commentId: string;
    accountId: string;
    message: string;
  }) => Promise<boolean>;
  webhookSecret?: string;
  nowOverride?: { cairoDate: string; cairoMinutes: number; nowIso: string };
  onTimingLog?: (entry: Record<string, unknown>) => void;
  aiTimeoutMs?: number;
  fetchAttachmentBytes?: (url: string) => Promise<Uint8Array | null>;
  resolveFallbackStoryReply?: (params: {
    conversationId: string;
    accountId: string;
    storeSlug: string;
    platformMessageId: string;
    messageId: string;
    text: string;
  }) => Promise<ExtractedStoryReply | null>;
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

  const dataWrap =
    payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data)
      ? (payload.data as Record<string, unknown>)
      : {};
  const v2Object =
    dataWrap.object && typeof dataWrap.object === 'object' && !Array.isArray(dataWrap.object)
      ? (dataWrap.object as Record<string, unknown>)
      : dataWrap;
  const accountObj =
    (payload.account as Record<string, unknown> | undefined) ??
    (v2Object.account as Record<string, unknown> | undefined) ??
    {};
  const profilesArr = Array.isArray(payload.profiles) ? payload.profiles : [];
  const firstProfile =
    (profilesArr[0] as Record<string, unknown> | undefined) ??
    (payload.profile as Record<string, unknown> | undefined) ??
    {};

  const accountId = String(
    accountObj.accountId ??
      accountObj.id ??
      accountObj._id ??
      v2Object.accountId ??
      payload.accountId ??
      '',
  ).trim();
  const profileId = String(
    accountObj.profileId ?? firstProfile.id ?? firstProfile._id ?? v2Object.profileId ?? payload.profileId ?? '',
  ).trim();
  const externalSlug = String(firstProfile.externalId ?? '').trim();

  // 1. Handle account.connected (profileId/externalId onboarding handshake for Instagram & WhatsApp)
  if (eventType === 'account.connected') {
    const accountPlatform = normalizeZernioPlatform(
      accountObj.platform ?? v2Object.platform ?? payload.platform,
    );
    const handle = extractZernioAccountHandle(accountObj, accountPlatform);
    let existing = profileId
      ? await env.DB.prepare(
          "SELECT * FROM zernio_connections WHERE zernio_profile_id = ? AND COALESCE(NULLIF(platform, ''), 'instagram') = ? LIMIT 1",
        )
          .bind(profileId, accountPlatform)
          .first<ZernioConnectionRow>()
      : null;
    if (!existing && externalSlug) {
      existing = await env.DB.prepare(
        "SELECT * FROM zernio_connections WHERE store_slug = ? AND COALESCE(NULLIF(platform, ''), 'instagram') = ? LIMIT 1",
      )
        .bind(externalSlug, accountPlatform)
        .first<ZernioConnectionRow>();
      if (!existing) {
        const aliasTarget = await env.DB.prepare(
          `SELECT p.slug FROM provider_slug_aliases a
           JOIN providers p ON p.id = a.provider_id
           WHERE a.old_slug = ? LIMIT 1`,
        )
          .bind(externalSlug.toLowerCase())
          .first<{ slug: string }>()
          .catch(() => null);
        if (aliasTarget?.slug) {
          existing = await env.DB.prepare(
            "SELECT * FROM zernio_connections WHERE store_slug = ? AND COALESCE(NULLIF(platform, ''), 'instagram') = ? LIMIT 1",
          )
            .bind(aliasTarget.slug, accountPlatform)
            .first<ZernioConnectionRow>();
        }
      }
    }
    const resolvedSlug = existing?.store_slug || externalSlug;
    if (!resolvedSlug || !accountId) {
      console.warn(
        JSON.stringify({
          level: 'warn',
          event: 'zernio_account_connected_unmapped',
          platform: accountPlatform,
          accountId,
          profileId,
          externalSlug,
        }),
      );
      return json({ ok: true, ignored: 'missing_store_or_account' });
    }

    await releaseOtherStoreHandleConflicts(env, resolvedSlug, accountPlatform, accountId, handle, nowIso);

    if (existing) {
      await env.DB.prepare(
        `UPDATE zernio_connections SET
          platform = ?, zernio_profile_id = ?, zernio_account_id = ?, ig_handle = ?,
          status = 'connected', connected_at = ?, updated_at = ?
         WHERE id = ? AND store_slug = ?`,
      )
        .bind(
          accountPlatform,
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
          id, store_slug, platform, zernio_profile_id, zernio_account_id, ig_handle, status, connected_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'connected', ?, ?)
        ON CONFLICT(store_slug, platform) DO UPDATE SET
          zernio_profile_id = excluded.zernio_profile_id,
          zernio_account_id = excluded.zernio_account_id,
          ig_handle = CASE WHEN excluded.ig_handle != '' THEN excluded.ig_handle ELSE zernio_connections.ig_handle END,
          status = 'connected',
          updated_at = excluded.updated_at`,
      )
        .bind(
          `zc_${crypto.randomUUID().replace(/-/g, '')}`,
          resolvedSlug,
          accountPlatform,
          profileId,
          accountId,
          handle,
          nowIso,
          nowIso,
        )
        .run();
    }

    if (!isZahyaHqSlug(resolvedSlug)) {
      const prov = await env.DB.prepare('SELECT id FROM providers WHERE slug = ? LIMIT 1')
        .bind(resolvedSlug)
        .first<{ id: string }>();
      if (prov) await bumpSyncVersion(env.DB, prov.id);
    }
    return json({ ok: true, eventType, platform: accountPlatform, storeSlug: resolvedSlug, accountId });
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

  // Route inbound messages for Zahya's dedicated Central WhatsApp number before per-store lookup
  if (eventType === 'message.received' && accountId) {
    const msgObjCwa = (payload.message as Record<string, unknown> | undefined) ?? {};
    const dirCwa = String(msgObjCwa.direction ?? payload.direction ?? 'incoming').toLowerCase();
    const isIncomingCwa = dirCwa !== 'outgoing' && dirCwa !== 'outbound' && msgObjCwa.isEcho !== true;
    if (isIncomingCwa) {
      const senderCwa = (msgObjCwa.sender as Record<string, unknown> | undefined) ?? {};
      const senderPhoneCwa = String(
        senderCwa.phoneNumber ?? senderCwa.phone ?? senderCwa.id ?? payload.senderId ?? '',
      ).trim();
      const convoCwa = String(
        msgObjCwa.conversationId ??
          (payload.conversation as Record<string, unknown> | undefined)?.id ??
          payload.conversationId ??
          '',
      ).trim();
      const metaCwa = (msgObjCwa.metadata as Record<string, unknown> | undefined) ?? {};
      const textCwa = String(msgObjCwa.text ?? msgObjCwa.body ?? msgObjCwa.message ?? '').trim();
      const payloadIdCwa = String(
        metaCwa.buttonPayload ??
          metaCwa.interactiveId ??
          metaCwa.postbackPayload ??
          msgObjCwa.payload ??
          '',
      ).trim();
      const centralHandled = await handleCentralWaInboundWebhook(
        env.DB,
        env,
        origin,
        {
          accountId,
          conversationId: convoCwa,
          senderPhone: senderPhoneCwa,
          text: textCwa,
          payloadId: payloadIdCwa,
          nowIso: deps.nowOverride?.nowIso,
        },
        bumpSyncVersion,
      ).catch(() => ({ handled: false as const, action: '' }));
      if (centralHandled.handled) {
        return json({ ok: true, centralWa: true, action: centralHandled.action || '' });
      }
    }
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

  // 2.5 Handle comment.received (Instagram Comment-to-DM & optional Public Reply)
  if (eventType === 'comment.received') {
    const commentObj =
      payload.comment && typeof payload.comment === 'object' && !Array.isArray(payload.comment)
        ? (payload.comment as Record<string, unknown>)
        : v2Object;
    const commentPlatform = String(
      commentObj.platform ?? accountObj.platform ?? 'instagram',
    )
      .trim()
      .toLowerCase();
    if (commentPlatform && commentPlatform !== 'instagram') {
      return json({ ok: true, ignored: 'non_instagram_comment' });
    }

    const rawCommentId = String(
      commentObj.platformCommentId ?? commentObj.commentId ?? commentObj.id ?? commentObj._id ?? '',
    ).trim();
    const commentId = rawCommentId.includes(':') ? rawCommentId.split(':').pop()!.trim() : rawCommentId;
    const platformPostId = String(commentObj.platformPostId ?? '').trim();
    const zernioPostId = String(commentObj.postId ?? '').trim();
    const postIdForReply = platformPostId || zernioPostId;
    const commentText = String(commentObj.text ?? commentObj.body ?? '').trim();
    const isNestedReply = Boolean(commentObj.isReply);

    const authorObj =
      commentObj.author && typeof commentObj.author === 'object' && !Array.isArray(commentObj.author)
        ? (commentObj.author as Record<string, unknown>)
        : {};
    const authorId = String(authorObj.id ?? authorObj._id ?? '').trim();
    const authorUsername = String(authorObj.username ?? '').trim().replace(/^@+/, '');
    const authorName = String(authorObj.name ?? authorUsername).trim();
    const storeHandleClean = (conn.ig_handle || '').trim().replace(/^@+/, '').toLowerCase();

    if (
      !commentId ||
      !postIdForReply ||
      isNestedReply ||
      commentObj.isSelf === true ||
      (authorId && authorId === accountId) ||
      (storeHandleClean && authorUsername.toLowerCase() === storeHandleClean)
    ) {
      return json({ ok: true, ignored: 'self_or_reply_or_incomplete_comment' });
    }

    const cmtDedupeKey = `acct_cmt:${accountId}:${commentId}`;
    const cmtDedupe = await env.DB.prepare(
      'INSERT OR IGNORE INTO webhook_events (event_id, event_type, received_at) VALUES (?, ?, ?)',
    )
      .bind(cmtDedupeKey, 'comment.received.dedupe', nowIso)
      .run();
    if (Number(cmtDedupe.meta?.changes ?? 0) === 0) {
      return json({ ok: true, duplicate: true, commentId });
    }

    const isHqComment = isZahyaHqSlug(conn.store_slug);
    const provRow = isHqComment
      ? buildZahyaHqProviderRow()
      : await env.DB.prepare('SELECT * FROM providers WHERE slug = ? AND is_active = 1 LIMIT 1')
          .bind(conn.store_slug)
          .first<ProviderRow>();
    if (!provRow) {
      return json({ ok: true, skipped: 'inactive_store' });
    }
    const provider = mapProviderRow(provRow);
    if (!isHqComment && !isProviderProActive({ planTier: provider.planTier, proExpiresAt: provider.proExpiresAt })) {
      return json({ ok: true, skipped: 'pro_required' });
    }

    const rulesRes = await env.DB.prepare(
      "SELECT * FROM ig_automation_rules WHERE store_slug = ? AND trigger_type = 'comment' AND is_active = 1 ORDER BY priority DESC, updated_at DESC",
    )
      .bind(conn.store_slug)
      .all<IgAutomationRuleRow>()
      .catch(() => ({ results: [] as IgAutomationRuleRow[] }));
    const rules = (rulesRes.results ?? []).map(mapIgAutomationRuleRow);
    const matchedRule = selectBestIgRule(rules, {
      triggerType: 'comment',
      text: commentText,
      targetPostIds: [platformPostId, zernioPostId].filter(Boolean),
    });
    if (!matchedRule) {
      return json({ ok: true, skipped: 'no_matching_comment_rule' });
    }

    const nowCairoDate = deps.nowOverride?.cairoDate ?? new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString().slice(0, 10);
    let linkedOffer: ReturnType<typeof mapServiceRow> | null = null;
    if (matchedRule.linkedOfferId) {
      if (isHqComment) {
        linkedOffer = buildZahyaHqDestinations().find((d) => d.id === matchedRule.linkedOfferId) ?? null;
      } else {
        const offerRow = await env.DB.prepare(
          'SELECT * FROM services WHERE id = ? AND provider_id = ? AND is_active = 1 LIMIT 1',
        )
          .bind(matchedRule.linkedOfferId, provider.id)
          .first<ServiceRow>()
          .catch(() => null);
        if (offerRow) {
          const mapped = mapServiceRow(offerRow);
          if (!isOfferExpired(mapped, nowCairoDate)) {
            linkedOffer = mapped;
          }
        }
      }
    }

    const existingConvo = authorId
      ? await env.DB.prepare(
          'SELECT thread_id, preferred_lang FROM dm_conversations WHERE store_slug = ? AND zernio_account_id = ? AND sender_id = ? LIMIT 1',
        )
          .bind(conn.store_slug, accountId, authorId)
          .first<{ thread_id?: string; preferred_lang?: string }>()
          .catch(() => null)
      : null;

    const replyLang: 'ar' | 'en' =
      /[\u0600-\u06FF]/.test(commentText)
        ? 'ar'
        : existingConvo?.preferred_lang === 'ar'
          ? 'ar'
          : existingConvo?.preferred_lang === 'en'
            ? 'en'
            : /[\u0600-\u06FF]/.test(`${provider.name} ${matchedRule.replyDmText} ${linkedOffer?.title ?? ''}`)
              ? 'ar'
              : 'en';

    const dmText = renderIgRuleDmText({
      rule: matchedRule,
      provider,
      clientName: authorName || authorUsername,
      linkedOffer,
      lang: replyLang,
    });

    const igTokenSecret =
      pickIgTokenSecrets(deps.webhookSecret, env.ZERNIO_WEBHOOK_SECRET, env.AUTH_SECRET, env.ZERNIO_API_KEY)[0] ??
      '';
    const igToken =
      igTokenSecret && authorId
        ? await signIgBookingContextToken(
            {
              storeSlug: provider.slug,
              senderId: authorId,
              threadId: (existingConvo?.thread_id ?? '').trim(),
              accountId,
              senderUsername: authorUsername,
              senderName: authorName,
            },
            igTokenSecret,
          )
        : '';

    const bookingUrl = isHqComment
      ? resolveZahyaHqTargetUrl(origin, linkedOffer?.id || 'hq_create_store', 'ig_comment')
      : buildStorefrontIgBookingUrl(origin, provider.slug, {
          ...(linkedOffer ? { serviceId: linkedOffer.id } : {}),
          openDrawer: true,
          igToken: igToken || undefined,
        });
    const ctaTitle = sliceSafeUnicode(
      matchedRule.ctaButtonLabel.trim() ||
        (isHqComment
          ? replyLang === 'ar'
            ? '🚀 أنشئ صفحتك مجاناً'
            : '🚀 Create Free Page'
          : linkedOffer
            ? replyLang === 'ar'
              ? 'احجز العرض الآن'
              : 'Book Offer'
            : replyLang === 'ar'
              ? 'احجز الآن ✨'
              : 'Book Now ✨'),
      20,
    );
    const buttons: DmInteractiveButton[] = bookingUrl
      ? [{ type: 'url', title: ctaTitle, url: bookingUrl }]
      : [];
    const fallbackText = bookingUrl ? `${dmText}\n\n🔗 ${bookingUrl}` : dmText;

    let privateSentOk = false;
    if (deps.sendCommentPrivateReply) {
      const res = await deps.sendCommentPrivateReply({
        postId: postIdForReply,
        commentId,
        accountId,
        message: dmText,
        buttons,
        fallbackText,
      });
      privateSentOk = res.ok;
    } else if (env.ZERNIO_API_KEY) {
      const res = await sendZernioCommentPrivateReply(env.ZERNIO_API_KEY, {
        postId: postIdForReply,
        commentId,
        accountId,
        message: dmText,
        buttons,
        fallbackText,
      });
      privateSentOk = res.ok;
    }

    let publicReplyOk = false;
    if (matchedRule.publicCommentReply.trim()) {
      if (deps.sendPublicCommentReply) {
        publicReplyOk = await deps.sendPublicCommentReply({
          postId: postIdForReply,
          commentId,
          accountId,
          message: matchedRule.publicCommentReply,
        });
      } else if (env.ZERNIO_API_KEY) {
        publicReplyOk = await sendZernioPublicCommentReply(env.ZERNIO_API_KEY, {
          postId: postIdForReply,
          commentId,
          accountId,
          message: matchedRule.publicCommentReply,
        });
      }
    }

    await env.DB.prepare(
      'UPDATE ig_automation_rules SET trigger_count = COALESCE(trigger_count, 0) + 1, last_triggered_at = ? WHERE id = ? AND store_slug = ?',
    )
      .bind(nowIso, matchedRule.id, conn.store_slug)
      .run()
      .catch(() => {});

    await bumpSyncVersion(env.DB, provider.id);

    emitTurnTimingLog(deps, {
      store_slug: conn.store_slug,
      zernio_account_id: accountId,
      channel: 'instagram_comment',
      event_id: eventId,
      webhook_received_at: webhookReceivedAt,
      zernio_delivered_at: parseTimestampIso(payload.timestamp ?? payload.createdAt),
      zernio_relay_lag_ms: null,
      lease_acquired_ms: 0,
      d1_load_ms: 0,
      ai_model: null,
      ai_used: false,
      ai_parse_ms: null,
      ai_fallback_reason: null,
      bot_decision_ms: 0,
      zernio_send_ms: 0,
      total_turn_ms: Math.max(0, Date.now() - turnStartMs),
      action: privateSentOk ? 'comment_replied' : 'comment_matched',
      coalesced: false,
      skipped: false,
    });

    return json({
      ok: true,
      eventType: 'comment.received',
      storeSlug: conn.store_slug,
      ruleId: matchedRule.id,
      privateSentOk,
      publicReplyOk,
      dmText: fallbackText,
    });
  }

  // 3. Handle message.received (Instagram DM, Story Reply, & WhatsApp Business DM)
  if (eventType === 'message.received') {
    const msgObj =
      payload.message && typeof payload.message === 'object' && !Array.isArray(payload.message)
        ? (payload.message as Record<string, unknown>)
        : v2Object;
    const convoObj =
      (payload.conversation as Record<string, unknown> | undefined) ??
      (v2Object.conversation as Record<string, unknown> | undefined) ??
      {};
    const senderObj = (msgObj.sender as Record<string, unknown> | undefined) ?? {};

    const rawPlatform = String(
      msgObj.platform ?? accountObj.platform ?? conn.platform ?? 'instagram',
    )
      .trim()
      .toLowerCase();
    const direction = String(msgObj.direction ?? 'incoming').trim().toLowerCase();
    if (rawPlatform !== 'instagram' && rawPlatform !== 'whatsapp') {
      return json({ ok: true, ignored: 'non_incoming_dm' });
    }
    const platform: DmChannelPlatform = normalizeZernioPlatform(rawPlatform);

    if (direction === 'outgoing') {
      const threadId = String(
        msgObj.conversationId ?? convoObj.id ?? convoObj._id ?? payload.conversationId ?? '',
      ).trim();
      const outgoingMsgId = String(
        msgObj.messageId ?? msgObj.id ?? msgObj._id ?? msgObj.mid ?? msgObj.externalId ?? '',
      ).trim();
      const echoAttachments = Array.isArray(msgObj.attachments) ? msgObj.attachments : [];
      const echoMediaKind = detectInboundMediaKind({
        msgObj,
        payload,
        attachments: echoAttachments.map((a) =>
          a && typeof a === 'object' ? (a as Record<string, unknown>) : null,
        ),
      });
      const echoText =
        sanitizeExternalDmText(String(msgObj.text ?? msgObj.body ?? '')) ||
        (echoMediaKind === 'voice'
          ? '🎤 [Voice note]'
          : echoAttachments.length > 0 || echoMediaKind === 'media'
            ? '[Media / Attachment]'
            : '');
      if (!threadId || !echoText) {
        return json({ ok: true, ignored: 'non_incoming_dm' });
      }

      if (outgoingMsgId) {
        const selfMarker = await env.DB.prepare(
          'SELECT event_id FROM webhook_events WHERE event_id = ? LIMIT 1',
        )
          .bind(`sent_ext:${accountId}:${outgoingMsgId}`)
          .first<{ event_id: string }>()
          .catch(() => null);
        if (selfMarker) {
          return json({ ok: true, ignored: 'self_outgoing_echo' });
        }
        const existingDmExt = await env.DB.prepare(
          'SELECT id FROM dm_messages WHERE store_slug = ? AND external_message_id = ? LIMIT 1',
        )
          .bind(conn.store_slug, outgoingMsgId)
          .first<{ id: string }>()
          .catch(() => null);
        if (existingDmExt) {
          return json({ ok: true, ignored: 'self_outgoing_echo' });
        }

        const outDedupe = await env.DB.prepare(
          'INSERT OR IGNORE INTO webhook_events (event_id, event_type, received_at) VALUES (?, ?, ?)',
        )
          .bind(`acct_msg_out:${accountId}:${outgoingMsgId}`, 'message.outgoing.dedupe', nowIso)
          .run();
        if (Number(outDedupe.meta?.changes ?? 0) === 0) {
          return json({ ok: true, duplicate: true, messageId: outgoingMsgId });
        }
      }

      let convo = await env.DB.prepare(
        'SELECT * FROM dm_conversations WHERE store_slug = ? AND zernio_account_id = ? AND thread_id = ? LIMIT 1',
      )
        .bind(conn.store_slug, accountId, threadId)
        .first<DmConversationRow>();

      const recipientObj =
        msgObj.recipient && typeof msgObj.recipient === 'object'
          ? (msgObj.recipient as Record<string, unknown>)
          : {};
      const recipientId = String(
        recipientObj.id ??
          recipientObj.phoneNumber ??
          recipientObj.phone ??
          convoObj.participantId ??
          convoObj.contactId ??
          payload.recipientId ??
          '',
      ).trim();

      if (!convo && recipientId && recipientId !== accountId) {
        convo = await env.DB.prepare(
          'SELECT * FROM dm_conversations WHERE store_slug = ? AND zernio_account_id = ? AND sender_id = ? LIMIT 1',
        )
          .bind(conn.store_slug, accountId, recipientId)
          .first<DmConversationRow>();
      }

      // Secondary self-echo guard: if Zahya bot/staff just sent matching text on this thread within 20s, do not pause AI
      if (convo) {
        const lastReplyMs = convo.last_reply_at ? Date.parse(convo.last_reply_at) : 0;
        const nowMs = Date.parse(nowIso) || Date.now();
        if (
          lastReplyMs > 0 &&
          Math.abs(nowMs - lastReplyMs) <= 20_000 &&
          convo.last_reply_text &&
          (convo.last_reply_text.trim() === echoText.slice(0, 1000) ||
            echoText.startsWith(convo.last_reply_text.trim().slice(0, 120)))
        ) {
          return json({ ok: true, ignored: 'self_outgoing_echo' });
        }
      } else {
        const newConvoId = `dmc_${crypto.randomUUID().replace(/-/g, '')}`;
        const clientId = recipientId && recipientId !== accountId ? recipientId : threadId;
        const clientName = sanitizeExternalDmText(
          String(recipientObj.name ?? convoObj.participantName ?? ''),
        );
        const clientUsername = String(recipientObj.username ?? convoObj.username ?? '').trim();
        await env.DB.prepare(
          `INSERT INTO dm_conversations (
            id, store_slug, platform, zernio_account_id, sender_id, thread_id, state,
            draft_service_id, draft_date, draft_time, handoff_paused, last_message_at,
            last_inbound_message_id, last_reply_text, last_reply_at, preferred_lang, menu_page,
            sender_name, sender_username, last_message_text, handoff_reason, last_booking_id
          ) VALUES (?, ?, ?, ?, ?, ?, 'handoff', '', '', '', 1, ?, '', ?, ?, '', 0, ?, ?, '', ?, '')`,
        )
          .bind(
            newConvoId,
            conn.store_slug,
            platform,
            accountId,
            clientId,
            threadId,
            nowIso,
            echoText.slice(0, 1000),
            nowIso,
            clientName.slice(0, 80),
            clientUsername.slice(0, 64),
            platform === 'whatsapp'
              ? 'Staff replied directly from WhatsApp Business app'
              : 'Staff replied directly from Instagram app',
          )
          .run();
        convo = await env.DB.prepare('SELECT * FROM dm_conversations WHERE id = ? LIMIT 1')
          .bind(newConvoId)
          .first<DmConversationRow>();
      }

      if (convo) {
        const handoffReason =
          platform === 'whatsapp'
            ? 'Staff replied directly from WhatsApp Business app'
            : 'Staff replied directly from Instagram app';
        await recordDmMessage(env.DB, {
          conversationId: convo.id,
          storeSlug: conn.store_slug,
          accountId,
          threadId,
          senderId: convo.sender_id,
          direction: 'outbound',
          senderRole: 'phone_app',
          senderName: platform === 'whatsapp' ? 'WhatsApp Phone App' : 'Instagram App',
          bodyText: echoText,
          externalMessageId: outgoingMsgId,
          createdAt: nowIso,
        });
        await env.DB.prepare(
          `UPDATE dm_conversations
           SET handoff_paused = 1,
               crm_status = 'needs_human',
               alert_type = 'human_handoff',
               handoff_reason = ?,
               state = CASE WHEN state = 'booked' THEN state ELSE 'handoff' END,
               last_reply_text = ?,
               last_reply_at = ?,
               last_message_at = ?,
               unread_count = 0
           WHERE id = ? AND store_slug = ?`,
        )
          .bind(
            handoffReason,
            echoText.slice(0, 1000),
            nowIso,
            nowIso,
            convo.id,
            conn.store_slug,
          )
          .run();

        const provRow = await env.DB.prepare('SELECT id FROM providers WHERE slug = ? LIMIT 1')
          .bind(conn.store_slug)
          .first<{ id: string }>()
          .catch(() => null);
        if (provRow) await bumpSyncVersion(env.DB, provRow.id);
      }

      return json({
        ok: true,
        eventType,
        storeSlug: conn.store_slug,
        action: 'phone_app_handoff',
        platform,
        conversationId: convo?.id ?? '',
      });
    }

    const threadId = String(
      msgObj.conversationId ?? convoObj.id ?? convoObj._id ?? payload.conversationId ?? '',
    ).trim();
    const senderId = String(
      senderObj.id ?? senderObj.phoneNumber ?? senderObj.phone ?? payload.senderId ?? '',
    ).trim();
    const senderPhone = String(
      senderObj.phoneNumber ?? senderObj.phone ?? (platform === 'whatsapp' ? senderId : ''),
    ).trim();
    if (!threadId || (senderId && senderId === accountId)) {
      return json({ ok: true, ignored: 'missing_thread_or_self' });
    }

    const inboundMsgId = String(
      msgObj.messageId ?? msgObj.id ?? msgObj._id ?? msgObj.mid ?? msgObj.externalId ?? '',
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

    // Per Zernio WebhookPayloadMessage schema, `metadata` (postbackPayload, quickReplyPayload, postbackTitle)
    // lives at top-level `payload.metadata` (fallback to nested `msgObj.metadata` / `postback` for resilience).
    const nestedMeta =
      msgObj.metadata && typeof msgObj.metadata === 'object' && !Array.isArray(msgObj.metadata)
        ? (msgObj.metadata as Record<string, unknown>)
        : {};
    const topMeta =
      payload.metadata && typeof payload.metadata === 'object' && !Array.isArray(payload.metadata)
        ? (payload.metadata as Record<string, unknown>)
        : {};
    const msgMeta: Record<string, unknown> = { ...nestedMeta, ...topMeta };
    const rawPostback =
      msgObj.postback && typeof msgObj.postback === 'object'
        ? (msgObj.postback as Record<string, unknown>)
        : payload.postback && typeof payload.postback === 'object'
          ? (payload.postback as Record<string, unknown>)
          : {};
    const rawInteractive =
      msgObj.interactive && typeof msgObj.interactive === 'object' && !Array.isArray(msgObj.interactive)
        ? (msgObj.interactive as Record<string, unknown>)
        : payload.interactive && typeof payload.interactive === 'object' && !Array.isArray(payload.interactive)
          ? (payload.interactive as Record<string, unknown>)
          : {};
    const waBtnReply =
      rawInteractive.button_reply && typeof rawInteractive.button_reply === 'object'
        ? (rawInteractive.button_reply as Record<string, unknown>)
        : rawInteractive.buttonReply && typeof rawInteractive.buttonReply === 'object'
          ? (rawInteractive.buttonReply as Record<string, unknown>)
          : {};
    const waListReply =
      rawInteractive.list_reply && typeof rawInteractive.list_reply === 'object'
        ? (rawInteractive.list_reply as Record<string, unknown>)
        : rawInteractive.listReply && typeof rawInteractive.listReply === 'object'
          ? (rawInteractive.listReply as Record<string, unknown>)
          : {};
    const waQuickReply =
      rawInteractive.quick_reply && typeof rawInteractive.quick_reply === 'object'
        ? (rawInteractive.quick_reply as Record<string, unknown>)
        : rawInteractive.quickReply && typeof rawInteractive.quickReply === 'object'
          ? (rawInteractive.quickReply as Record<string, unknown>)
          : {};
    const postbackPayload = String(
      msgMeta.postbackPayload ??
        msgMeta.quickReplyPayload ??
        msgMeta.interactiveId ??
        msgMeta.interactiveReplyId ??
        msgMeta.buttonPayload ??
        msgMeta.buttonId ??
        msgMeta.payload ??
        rawPostback.payload ??
        waBtnReply.id ??
        waListReply.id ??
        waQuickReply.id ??
        waQuickReply.payload ??
        '',
    ).trim();
    const postbackTitle = String(
      msgMeta.postbackTitle ??
        msgMeta.interactiveTitle ??
        msgMeta.buttonTitle ??
        msgMeta.title ??
        rawPostback.title ??
        waBtnReply.title ??
        waListReply.title ??
        waQuickReply.title ??
        '',
    ).trim();
    const rawAttachments = Array.isArray(msgObj.attachments)
      ? msgObj.attachments
      : Array.isArray(payload.attachments)
        ? payload.attachments
        : [];
    const normalizedAttachments = rawAttachments.map((item) =>
      item && typeof item === 'object' ? (item as Record<string, unknown>) : null,
    );
    const normalizeInboundAttachmentUrl = (
      rawUrl: unknown,
      rawMediaId: unknown,
      isImageHint: boolean,
    ): string => {
      const candidate = String(rawUrl ?? '').trim();
      if (/^https?:\/\//i.test(candidate)) return candidate;
      if (candidate.startsWith('/api/v1/')) return `https://zernio.com${candidate}`;
      if (candidate.startsWith('/v1/')) return `https://zernio.com/api${candidate}`;
      const mediaIdStr = String(rawMediaId ?? '').trim();
      if (isImageHint && mediaIdStr && /^[A-Za-z0-9_.:-]+$/.test(mediaIdStr)) {
        return `https://zernio.com/api/v1/whatsapp/media/${encodeURIComponent(mediaIdStr)}`;
      }
      return '';
    };
    const preMediaKind = detectInboundMediaKind({
      msgObj,
      payload,
      msgMeta,
      attachments: normalizedAttachments,
    });
    const nonImageAttachmentTypes = new Set([
      'audio',
      'voice',
      'ptt',
      'voice_note',
      'video',
      'document',
      'sticker',
      'location',
      'contacts',
    ]);
    const imageAttachmentIndex = normalizedAttachments.findIndex((att) => {
      if (!att) return false;
      const aType = String(att.type ?? att.originalType ?? '').trim().toLowerCase();
      const origType = String(att.originalType ?? '').trim().toLowerCase();
      if (
        aType === 'story_reply' ||
        aType === 'story_mention' ||
        aType === 'story' ||
        origType === 'story_reply' ||
        origType === 'story_mention' ||
        origType === 'story'
      ) {
        return false;
      }
      if (nonImageAttachmentTypes.has(aType) || nonImageAttachmentTypes.has(origType)) {
        return false;
      }
      const mime = String(att.mimeType ?? att.mime_type ?? att.contentType ?? '').trim().toLowerCase();
      if (mime && !mime.startsWith('image/')) {
        return false;
      }
      const isExplicitImage = aType === 'image' || aType === 'photo' || mime.startsWith('image/');
      const url = normalizeInboundAttachmentUrl(
        att.url ?? att.downloadUrl,
        att.mediaId ?? att.id,
        isExplicitImage,
      );
      if (!url) return false;
      if (isExplicitImage) return true;
      if ((!aType || aType === 'file') && /\.(jpe?g|png|webp|gif|heic|heif|avif)(?:\?|$)/i.test(url)) return true;
      if (
        platform === 'whatsapp' &&
        /\/v1\/whatsapp\/media\//i.test(url) &&
        !aType &&
        !origType &&
        !mime &&
        preMediaKind !== 'voice'
      ) {
        return true;
      }
      return false;
    });
    const imageAttachment = imageAttachmentIndex >= 0 ? normalizedAttachments[imageAttachmentIndex] : null;
    const attachmentUrl = imageAttachment
      ? normalizeInboundAttachmentUrl(
          imageAttachment.url ?? imageAttachment.downloadUrl,
          imageAttachment.mediaId ?? imageAttachment.id,
          true,
        )
      : '';
    const attachmentType = imageAttachment
      ? String(imageAttachment.mimeType ?? imageAttachment.type ?? imageAttachment.originalType ?? 'image').trim()
      : '';
    const inboundMediaKind: 'voice' | 'media' | '' = attachmentUrl ? '' : preMediaKind;
    const platformMessageId = String(msgObj.platformMessageId ?? msgObj.mid ?? '').trim();
    const rawMsgText = String(msgObj.text ?? msgObj.body ?? '').trim();
    const storyReply = extractStoryReplyFromObjects({
      msgObj,
      payload,
      msgMeta,
      attachments: normalizedAttachments,
    });
    const text = rawMsgText || postbackTitle || postbackPayload;
    if (!text && !postbackPayload && !attachmentUrl && !storyReply && !inboundMediaKind) {
      return json({ ok: true, ignored: 'empty_text' });
    }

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

    const igTokenSecret =
      pickIgTokenSecrets(deps.webhookSecret, env.ZERNIO_WEBHOOK_SECRET, env.AUTH_SECRET, env.ZERNIO_API_KEY)[0] ??
      '';

    let zernioSendMs = 0;
    let mergedDuringTurn = false;
    try {
      let outcome: DmBotOutcome = await processIncomingDmBooking(
        env.DB,
        env.AI,
        {
          storeSlug: conn.store_slug,
          accountId,
          channel: platform,
          threadId,
          senderId,
          ...(senderPhone ? { senderPhone } : {}),
          messageId: inboundMsgId,
          senderName: String(senderObj.name ?? '').trim(),
          senderUsername: String(senderObj.username ?? '').trim(),
          text,
          postbackPayload,
          ...(storyReply ? { storyReply } : {}),
          ...(inboundMediaKind ? { mediaKind: inboundMediaKind } : {}),
          attachmentUrl: attachmentUrl || undefined,
          attachmentType: attachmentType || undefined,
          origin,
        },
        bumpSyncVersion,
        deps.nowOverride,
        {
          aiModel: env.DM_INTENT_MODEL,
          aiTimeoutMs: deps.aiTimeoutMs,
          igTokenSecret,
          zernioApiKey: env.ZERNIO_API_KEY,
          fetchAttachmentBytes: deps.fetchAttachmentBytes,
          resolveFallbackAttachmentUrl:
            env.ZERNIO_API_KEY && threadId && imageAttachmentIndex >= 0 && (platformMessageId || inboundMsgId)
              ? () =>
                  resolveZernioAttachmentUrl(env.ZERNIO_API_KEY!, {
                    conversationId: threadId,
                    platformMessageId,
                    messageId: inboundMsgId,
                    accountId,
                    attachmentIndex: imageAttachmentIndex,
                  })
              : undefined,
          resolveFallbackStoryReply:
            !storyReply && !postbackPayload && !attachmentUrl && threadId && (deps.resolveFallbackStoryReply || env.ZERNIO_API_KEY)
              ? () =>
                  deps.resolveFallbackStoryReply
                    ? deps.resolveFallbackStoryReply({
                        conversationId: threadId,
                        accountId,
                        storeSlug: conn.store_slug,
                        platformMessageId,
                        messageId: inboundMsgId,
                        text,
                      })
                    : resolveZernioStoryReplyContext(env.ZERNIO_API_KEY!, {
                        conversationId: threadId,
                        platformMessageId,
                        messageId: inboundMsgId,
                        accountId,
                        text,
                      })
              : undefined,
        },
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
            channel: platform,
            threadId,
            senderId,
            ...(senderPhone ? { senderPhone } : {}),
            messageId: leaseSnapshot?.pending_message_id || `${leaseToken}_merged`,
            senderName: String(senderObj.name ?? '').trim(),
            senderUsername: String(senderObj.username ?? '').trim(),
            text: pendingText,
            postbackPayload,
            ...(storyReply ? { storyReply } : {}),
            origin,
          },
          bumpSyncVersion,
          deps.nowOverride,
          { aiModel: env.DM_INTENT_MODEL, aiTimeoutMs: deps.aiTimeoutMs, igTokenSecret, zernioApiKey: env.ZERNIO_API_KEY },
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
        const sendStartMs = Date.now();
        let totalDispatchedMessages = 0;
        const dispatchedExtIds: string[] = [];
        const attemptedLiveSend = Boolean(deps.sendStructuredReply || deps.sendReply || env.ZERNIO_API_KEY);
        if (outcome.structuredReplies && outcome.structuredReplies.length > 0) {
          for (const sr of outcome.structuredReplies) {
            if (deps.sendStructuredReply) {
              const srOk = await deps.sendStructuredReply({
                conversationId: threadId,
                accountId,
                payload: sr,
                channel: platform,
              });
              if (srOk) {
                totalDispatchedMessages +=
                  platform === 'whatsapp' ? Math.max(1, buildWhatsAppZernioBodies(accountId, sr).length) : 1;
              }
            } else if (deps.sendReply) {
              const rOk = await deps.sendReply({
                conversationId: threadId,
                accountId,
                message: sr.text,
                channel: platform,
              });
              if (rOk) totalDispatchedMessages += 1;
            } else if (env.ZERNIO_API_KEY) {
              const srRes = await sendZernioStructuredMessage(env.ZERNIO_API_KEY, threadId, accountId, sr, {
                channel: platform,
              });
              totalDispatchedMessages += Math.max(0, srRes.sentCount ?? (srRes.ok ? 1 : 0));
              if (srRes.externalMessageIds) dispatchedExtIds.push(...srRes.externalMessageIds);
              else if (srRes.externalMessageId) dispatchedExtIds.push(srRes.externalMessageId);
            }
          }
        } else {
          const rawChunks =
            outcome.replyMessages && outcome.replyMessages.length > 0
              ? outcome.replyMessages
              : outcome.replyText
                ? [outcome.replyText]
                : [];
          const safeChunks = rawChunks.flatMap((chunk) => splitTextToMaxChars(chunk, 900));
          for (const chunk of safeChunks) {
            if (deps.sendReply) {
              const rOk = await deps.sendReply({
                conversationId: threadId,
                accountId,
                message: chunk,
                channel: platform,
              });
              if (rOk) totalDispatchedMessages += 1;
            } else if (env.ZERNIO_API_KEY) {
              const chunkRes = await sendZernioReplyDetailed(
                env.ZERNIO_API_KEY,
                threadId,
                accountId,
                chunk,
                platform,
              );
              if (chunkRes.ok) {
                totalDispatchedMessages += Math.max(1, chunkRes.sentCount ?? 1);
                if (chunkRes.externalMessageId) dispatchedExtIds.push(chunkRes.externalMessageId);
              }
            }
          }
        }
        if (dispatchedExtIds.length > 0) {
          await recordDispatchedExternalIds(env.DB, accountId, dispatchedExtIds, nowIso);
        }
        if (platform === 'whatsapp' && attemptedLiveSend) {
          const baseLoggedUnits = outcome.replyText?.trim() ? 1 : 0;
          const unitDelta = totalDispatchedMessages - baseLoggedUnits;
          if (unitDelta !== 0) {
            await recordWhatsappExtraUnits(env.DB, {
              storeSlug: conn.store_slug,
              accountId,
              conversationId: threadId || senderId,
              extraUnits: unitDelta,
              createdAt: nowIso,
            });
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
        has_story_reply: Boolean(storyReply),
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
