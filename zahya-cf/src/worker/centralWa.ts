import {
  CF_FREE_CRON_SUBREQUEST_LIMIT,
  CF_PAID_CRON_SUBREQUEST_LIMIT,
  CLERK_FREE_MRU_LIMIT,
  DEFAULT_CENTRAL_WA_FLOWS,
  DEFAULT_CENTRAL_WA_STEPS,
  SAMPLE_TEMPLATE_VARS_AR,
  SAMPLE_TEMPLATE_VARS_EN,
  ZERNIO_FREE_MONTHLY_OUTBOUND,
  ZERNIO_OVERAGE_PER_10K_USD,
  buildMetaTemplateComponents,
  countTemplateParamSlots,
  detectPhoneCountryCode,
  estimateMetaTemplateCostUsd,
  normalizeCentralWaFlows,
  normalizeCentralWaSteps,
  normalizeWhatsappE164,
} from '../shared/centralWa.ts';
import {
  filterBookingsForBranchAvailability,
  getActiveBranches,
  resolveBookingGoogleMapsInfo,
  resolveBranchSchedule,
} from '../shared/branches.ts';
import { formatDmBookingTimeLabel, formatDmWeekdayDateLabel, sliceSafeUnicode } from '../shared/dmTemplates.ts';
import { generateAvailableSlots, isWorkingDayOpen, toHHMM } from '../shared/pricing.ts';
import { isProviderProActive } from '../shared/proPlan.ts';
import type {
  AdminReviewsResponse,
  BookingReviewItem,
  CentralWaAutomationStep,
  CentralWaConfig,
  CentralWaDispatchLogItem,
  CentralWaLimitsSnapshot,
  CentralWaRemoteTemplate,
  CentralWaStepTrigger,
  CentralWaTemplateButton,
} from '../shared/types.ts';
import { cancelBookingRecord } from './bookingCleanup.ts';
import { mapProviderRow, mapServiceRow, type BookingRow, type ProviderRow, type ServiceRow } from './db.ts';

const ZERNIO_API_V1 = 'https://zernio.com/api/v1';
const CENTRAL_WA_PROFILE_EXTERNAL_ID = '__zahya_central_wa__';

interface CentralWaConfigRow {
  id: string;
  zernio_account_id: string;
  zernio_profile_id: string;
  phone_display: string;
  enabled: number;
  meta_daily_tier: number;
  cf_paid_plan: number;
  usd_to_egp: number;
  steps_json: string;
  flows_json: string;
  last_rate_limit: number;
  last_rate_remaining: number;
  last_rate_reset: string;
  last_cron_at: string;
  last_cron_subrequests: number;
  last_cron_sent: number;
  updated_at: string;
}

interface CentralWaSessionRow {
  phone: string;
  booking_id: string;
  provider_id: string;
  store_slug: string;
  flow_state: string;
  draft_date: string;
  review_id: string;
  preferred_lang: string;
  window_expires_at: string;
  updated_at: string;
}

export interface CentralWaSendHooks {
  nowIso?: string;
  sendTemplate?: (req: {
    accountId: string;
    to: string;
    template: Record<string, unknown>;
  }) => Promise<{ ok: boolean; externalMessageId?: string; error?: string }>;
  sendFreeReply?: (req: {
    accountId: string;
    to: string;
    conversationId?: string;
    text: string;
    buttons?: Array<{ type: 'postback' | 'url'; title: string; payload?: string; url?: string }>;
  }) => Promise<{ ok: boolean; externalMessageId?: string; error?: string }>;
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function mapCentralWaConfigRow(row: CentralWaConfigRow | null | undefined): CentralWaConfig {
  if (!row) {
    return {
      zernioAccountId: '',
      zernioProfileId: '',
      phoneDisplay: '',
      enabled: false,
      metaDailyTier: 250,
      cfPaidPlan: false,
      usdToEgp: 50,
      steps: DEFAULT_CENTRAL_WA_STEPS.map((s) => ({ ...s })),
      flows: { ...DEFAULT_CENTRAL_WA_FLOWS },
      lastRateLimit: 60,
      lastRateRemaining: 60,
      lastRateReset: '',
      lastCronAt: '',
      lastCronSubrequests: 0,
      lastCronSent: 0,
      updatedAt: '',
    };
  }
  return {
    zernioAccountId: row.zernio_account_id || '',
    zernioProfileId: row.zernio_profile_id || '',
    phoneDisplay: row.phone_display || '',
    enabled: Boolean(row.enabled),
    metaDailyTier: Math.max(250, Number(row.meta_daily_tier) || 250),
    cfPaidPlan: Boolean(row.cf_paid_plan),
    usdToEgp: Number(row.usd_to_egp) > 0 ? Number(row.usd_to_egp) : 50,
    steps: normalizeCentralWaSteps(safeParseJson(row.steps_json, DEFAULT_CENTRAL_WA_STEPS)),
    flows: normalizeCentralWaFlows(safeParseJson(row.flows_json, DEFAULT_CENTRAL_WA_FLOWS)),
    lastRateLimit: Number(row.last_rate_limit) || 60,
    lastRateRemaining: Number(row.last_rate_remaining) ?? 60,
    lastRateReset: row.last_rate_reset || '',
    lastCronAt: row.last_cron_at || '',
    lastCronSubrequests: Number(row.last_cron_subrequests) || 0,
    lastCronSent: Number(row.last_cron_sent) || 0,
    updatedAt: row.updated_at || '',
  };
}

export async function loadCentralWaConfig(db: D1Database): Promise<CentralWaConfig> {
  const row = await db
    .prepare("SELECT * FROM central_wa_config WHERE id = 'default' LIMIT 1")
    .first<CentralWaConfigRow>()
    .catch(() => null);
  return mapCentralWaConfigRow(row);
}

export async function saveCentralWaConfig(
  db: D1Database,
  patch: Partial<CentralWaConfig>,
): Promise<CentralWaConfig> {
  const current = await loadCentralWaConfig(db);
  const next: CentralWaConfig = {
    ...current,
    zernioAccountId:
      patch.zernioAccountId !== undefined ? patch.zernioAccountId.trim().slice(0, 120) : current.zernioAccountId,
    zernioProfileId:
      patch.zernioProfileId !== undefined ? patch.zernioProfileId.trim().slice(0, 120) : current.zernioProfileId,
    phoneDisplay:
      patch.phoneDisplay !== undefined ? patch.phoneDisplay.trim().slice(0, 48) : current.phoneDisplay,
    enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : current.enabled,
    metaDailyTier:
      patch.metaDailyTier !== undefined
        ? Math.max(250, Math.min(1_000_000, Math.round(Number(patch.metaDailyTier) || 250)))
        : current.metaDailyTier,
    cfPaidPlan: patch.cfPaidPlan !== undefined ? Boolean(patch.cfPaidPlan) : current.cfPaidPlan,
    usdToEgp:
      patch.usdToEgp !== undefined
        ? Math.max(1, Math.min(500, Number(patch.usdToEgp) || 50))
        : current.usdToEgp,
    steps: patch.steps !== undefined ? normalizeCentralWaSteps(patch.steps) : current.steps,
    flows: patch.flows !== undefined ? normalizeCentralWaFlows(patch.flows) : current.flows,
    lastRateLimit: patch.lastRateLimit ?? current.lastRateLimit,
    lastRateRemaining: patch.lastRateRemaining ?? current.lastRateRemaining,
    lastRateReset: patch.lastRateReset ?? current.lastRateReset,
    lastCronAt: patch.lastCronAt ?? current.lastCronAt,
    lastCronSubrequests: patch.lastCronSubrequests ?? current.lastCronSubrequests,
    lastCronSent: patch.lastCronSent ?? current.lastCronSent,
    updatedAt: new Date().toISOString(),
  };

  await db
    .prepare(
      `INSERT INTO central_wa_config (
        id, zernio_account_id, zernio_profile_id, phone_display, enabled,
        meta_daily_tier, cf_paid_plan, usd_to_egp, steps_json, flows_json,
        last_rate_limit, last_rate_remaining, last_rate_reset,
        last_cron_at, last_cron_subrequests, last_cron_sent, updated_at
      ) VALUES ('default', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        zernio_account_id = excluded.zernio_account_id,
        zernio_profile_id = excluded.zernio_profile_id,
        phone_display = excluded.phone_display,
        enabled = excluded.enabled,
        meta_daily_tier = excluded.meta_daily_tier,
        cf_paid_plan = excluded.cf_paid_plan,
        usd_to_egp = excluded.usd_to_egp,
        steps_json = excluded.steps_json,
        flows_json = excluded.flows_json,
        last_rate_limit = excluded.last_rate_limit,
        last_rate_remaining = excluded.last_rate_remaining,
        last_rate_reset = excluded.last_rate_reset,
        last_cron_at = excluded.last_cron_at,
        last_cron_subrequests = excluded.last_cron_subrequests,
        last_cron_sent = excluded.last_cron_sent,
        updated_at = excluded.updated_at`,
    )
    .bind(
      next.zernioAccountId,
      next.zernioProfileId,
      next.phoneDisplay,
      next.enabled ? 1 : 0,
      next.metaDailyTier,
      next.cfPaidPlan ? 1 : 0,
      next.usdToEgp,
      JSON.stringify(next.steps),
      JSON.stringify(next.flows),
      next.lastRateLimit,
      next.lastRateRemaining,
      next.lastRateReset,
      next.lastCronAt,
      next.lastCronSubrequests,
      next.lastCronSent,
      next.updatedAt,
    )
    .run();

  return next;
}

async function captureZernioRateHeaders(db: D1Database, res: Response): Promise<void> {
  const lim = Number(res.headers.get('RateLimit-Limit') ?? res.headers.get('X-RateLimit-Limit'));
  const rem = Number(res.headers.get('RateLimit-Remaining') ?? res.headers.get('X-RateLimit-Remaining'));
  const rst = String(res.headers.get('RateLimit-Reset') ?? res.headers.get('X-RateLimit-Reset') ?? '').trim();
  if (!Number.isFinite(lim) && !Number.isFinite(rem)) return;
  await db
    .prepare(
      `UPDATE central_wa_config SET
        last_rate_limit = ?, last_rate_remaining = ?, last_rate_reset = ?
       WHERE id = 'default'`,
    )
    .bind(
      Number.isFinite(lim) && lim > 0 ? lim : 60,
      Number.isFinite(rem) && rem >= 0 ? rem : 0,
      rst,
    )
    .run()
    .catch(() => {});
}

async function zernioV1Fetch(
  db: D1Database,
  apiKey: string,
  path: string,
  init: RequestInit = {},
): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  const res = await fetch(`${ZERNIO_API_V1}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
  });
  await captureZernioRateHeaders(db, res);
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, status: res.status, data };
}

function extractZernioErrText(data: Record<string, unknown>, fallback: string): string {
  const errField = data.error;
  if (typeof errField === 'string' && errField.trim()) return errField.trim();
  if (errField && typeof errField === 'object' && !Array.isArray(errField)) {
    const obj = errField as Record<string, unknown>;
    const msg = String(obj.error_user_msg ?? obj.message ?? '').trim();
    if (msg) return msg;
  }
  const msg = String(data.message ?? data.details ?? '').trim();
  return msg || fallback;
}

export async function ensureCentralWaZernioProfile(
  db: D1Database,
  apiKey: string,
  currentProfileId?: string,
): Promise<{ ok: boolean; profileId: string; error?: string }> {
  const cleanCurrent = (currentProfileId || '').trim();
  const listRes = await zernioV1Fetch(db, apiKey, '/profiles', { method: 'GET' }).catch(() => ({
    ok: false,
    status: 502,
    data: {} as Record<string, unknown>,
  }));
  if (listRes.ok) {
    const profiles = Array.isArray(listRes.data.profiles)
      ? listRes.data.profiles
      : Array.isArray(listRes.data.data)
        ? listRes.data.data
        : [];
    const byId = cleanCurrent
      ? profiles.find((p): p is Record<string, unknown> => {
          if (!p || typeof p !== 'object') return false;
          const rec = p as Record<string, unknown>;
          return String(rec.id ?? rec._id ?? '').trim() === cleanCurrent;
        })
      : undefined;
    if (byId) {
      return { ok: true, profileId: cleanCurrent };
    }
    const byExt = profiles.find((p): p is Record<string, unknown> => {
      if (!p || typeof p !== 'object') return false;
      const rec = p as Record<string, unknown>;
      return String(rec.externalId ?? '').trim() === CENTRAL_WA_PROFILE_EXTERNAL_ID;
    });
    if (byExt) {
      const foundId = String(byExt.id ?? byExt._id ?? '').trim();
      if (foundId) {
        await saveCentralWaConfig(db, { zernioProfileId: foundId });
        return { ok: true, profileId: foundId };
      }
    }
  }

  const created = await zernioV1Fetch(db, apiKey, '/profiles', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Zahya Central WhatsApp',
      description: 'Zahya Official Central WhatsApp Cloud API',
      externalId: CENTRAL_WA_PROFILE_EXTERNAL_ID,
    }),
  }).catch(() => ({ ok: false, status: 502, data: {} as Record<string, unknown> }));

  if (!created.ok) {
    return {
      ok: false,
      profileId: '',
      error: extractZernioErrText(created.data, `Could not create Zernio profile (HTTP ${created.status}).`),
    };
  }
  const pObj =
    created.data.profile && typeof created.data.profile === 'object'
      ? (created.data.profile as Record<string, unknown>)
      : created.data;
  const profileId = String(pObj.id ?? pObj._id ?? '').trim();
  if (!profileId) {
    return { ok: false, profileId: '', error: 'Zernio did not return a valid profile ID.' };
  }
  await saveCentralWaConfig(db, { zernioProfileId: profileId });
  return { ok: true, profileId };
}

export async function listZernioWhatsappAccounts(
  db: D1Database,
  apiKey: string,
): Promise<Array<{ id: string; displayName: string; phone: string; profileId: string }>> {
  if (!apiKey) return [];
  const res = await zernioV1Fetch(db, apiKey, '/accounts?limit=50', { method: 'GET' }).catch(() => ({
    ok: false,
    status: 502,
    data: {} as Record<string, unknown>,
  }));
  if (!res.ok) return [];
  const rawList = Array.isArray(res.data.accounts)
    ? res.data.accounts
    : Array.isArray(res.data.data)
      ? res.data.data
      : [];
  const out: Array<{ id: string; displayName: string; phone: string; profileId: string }> = [];
  for (const item of rawList) {
    const obj = item as Record<string, unknown>;
    const plat = String(obj.platform ?? obj.type ?? '').toLowerCase();
    if (plat !== 'whatsapp') continue;
    const id = String(obj._id ?? obj.id ?? obj.accountId ?? '').trim();
    if (!id) continue;
    const nestedProfile = obj.profile as Record<string, unknown> | undefined;
    out.push({
      id,
      displayName: String(obj.displayName ?? obj.username ?? obj.name ?? 'WhatsApp').trim(),
      phone: String(obj.phoneNumber ?? obj.username ?? obj.displayName ?? '').trim(),
      profileId: String(obj.profileId ?? nestedProfile?.id ?? nestedProfile?._id ?? '').trim(),
    });
  }
  return out;
}

export async function listCentralWaTemplatesFromZernio(
  db: D1Database,
  apiKey: string,
  accountId: string,
): Promise<{ ok: boolean; templates: CentralWaRemoteTemplate[]; error?: string }> {
  if (!apiKey) return { ok: false, templates: [], error: 'ZERNIO_API_KEY is not configured.' };
  if (!accountId) return { ok: false, templates: [], error: 'Connect or select a Zahya WhatsApp account first.' };
  const res = await zernioV1Fetch(
    db,
    apiKey,
    `/whatsapp/templates?accountId=${encodeURIComponent(accountId)}`,
    { method: 'GET' },
  ).catch(() => ({ ok: false, status: 502, data: {} as Record<string, unknown> }));

  if (!res.ok) {
    return {
      ok: false,
      templates: [],
      error: extractZernioErrText(res.data, `Zernio returned HTTP ${res.status}`),
    };
  }
  const list = Array.isArray(res.data.templates)
    ? res.data.templates
    : Array.isArray(res.data.data)
      ? res.data.data
      : [];
  const templates: CentralWaRemoteTemplate[] = list.map((item) => {
    const obj = item as Record<string, unknown>;
    const comps = Array.isArray(obj.components) ? (obj.components as Array<Record<string, unknown>>) : [];
    const bodyComp = comps.find((c) => String(c.type ?? '').toLowerCase() === 'body');
    const btnsComp = comps.find((c) => String(c.type ?? '').toLowerCase() === 'buttons');
    const rawBtns = Array.isArray(btnsComp?.buttons)
      ? (btnsComp.buttons as Array<Record<string, unknown>>)
      : [];
    const buttons: CentralWaTemplateButton[] = rawBtns
      .map((b): CentralWaTemplateButton | null => {
        const bType = String(b.type ?? '').toLowerCase();
        const text = String(b.text ?? '').trim();
        if (!text) return null;
        if (bType === 'url') {
          const url = typeof b.url === 'string' ? b.url.trim() : '';
          return { type: 'url', text, ...(url ? { url } : {}) };
        }
        if (bType === 'quick_reply') {
          return { type: 'quick_reply', text };
        }
        return null;
      })
      .filter((b): b is CentralWaTemplateButton => b !== null);
    return {
      id: String(obj.id ?? obj._id ?? `${obj.name}_${obj.language}`),
      name: String(obj.name ?? ''),
      status: String(obj.status ?? 'UNKNOWN').toUpperCase(),
      category: String(obj.category ?? 'UTILITY').toUpperCase(),
      language: String(obj.language ?? 'ar'),
      bodyText: String(bodyComp?.text ?? obj.body ?? ''),
      buttons,
    };
  });
  return { ok: true, templates };
}

export async function createCentralWaTemplateOnZernio(
  db: D1Database,
  apiKey: string,
  accountId: string,
  spec: {
    name: string;
    category: 'UTILITY' | 'MARKETING';
    language: 'ar' | 'en';
    components: Array<Record<string, unknown>>;
  },
): Promise<{ ok: boolean; status?: string; error?: string }> {
  if (!apiKey || !accountId) {
    return { ok: false, error: 'Missing Zernio API key or connected WhatsApp account.' };
  }
  const res = await zernioV1Fetch(db, apiKey, '/whatsapp/templates', {
    method: 'POST',
    headers: { 'Idempotency-Key': `tpl_${spec.name}_${spec.language}_${Date.now()}` },
    body: JSON.stringify({
      accountId,
      name: spec.name,
      category: spec.category,
      language: spec.language,
      components: spec.components,
    }),
  }).catch(() => ({ ok: false, status: 502, data: {} as Record<string, unknown> }));

  if (!res.ok) {
    return {
      ok: false,
      error: extractZernioErrText(res.data, `Meta template create failed (${res.status})`),
    };
  }
  const tplObj =
    res.data.template && typeof res.data.template === 'object'
      ? (res.data.template as Record<string, unknown>)
      : res.data;
  return { ok: true, status: String(tplObj.status ?? res.data.status ?? 'PENDING').toUpperCase() };
}

export async function patchCentralWaTemplateOnZernio(
  db: D1Database,
  apiKey: string,
  accountId: string,
  spec: {
    name: string;
    language: 'ar' | 'en';
    components: Array<Record<string, unknown>>;
  },
): Promise<{ ok: boolean; status?: string; error?: string }> {
  if (!apiKey || !accountId) {
    return { ok: false, error: 'Missing Zernio API key or connected WhatsApp account.' };
  }
  const res = await zernioV1Fetch(
    db,
    apiKey,
    `/whatsapp/templates/${encodeURIComponent(spec.name)}`,
    {
      method: 'PATCH',
      body: JSON.stringify({
        accountId,
        language: spec.language,
        components: spec.components,
      }),
    },
  ).catch(() => ({ ok: false, status: 502, data: {} as Record<string, unknown> }));

  if (!res.ok) {
    return {
      ok: false,
      error: extractZernioErrText(res.data, `Meta template edit failed (${res.status})`),
    };
  }
  const tplObj =
    res.data.template && typeof res.data.template === 'object'
      ? (res.data.template as Record<string, unknown>)
      : res.data;
  return { ok: true, status: String(tplObj.status ?? res.data.status ?? 'PENDING').toUpperCase() };
}

export async function deleteCentralWaTemplateOnZernio(
  db: D1Database,
  apiKey: string,
  accountId: string,
  name: string,
  language?: string,
): Promise<{ ok: boolean; error?: string }> {
  if (!apiKey || !accountId || !name) {
    return { ok: false, error: 'Missing accountId or template name.' };
  }
  const q = new URLSearchParams({ accountId });
  if (language) q.set('language', language);
  const res = await zernioV1Fetch(
    db,
    apiKey,
    `/whatsapp/templates/${encodeURIComponent(name)}?${q.toString()}`,
    { method: 'DELETE' },
  ).catch(() => ({ ok: false, status: 502, data: {} as Record<string, unknown> }));
  if (!res.ok) {
    return {
      ok: false,
      error: extractZernioErrText(res.data, `Meta template delete failed (${res.status})`),
    };
  }
  return { ok: true };
}

export async function upsertCentralWaStepTemplate(
  db: D1Database,
  apiKey: string,
  accountId: string,
  input: {
    name: string;
    category: 'UTILITY' | 'MARKETING';
    language: 'ar' | 'en';
    bodyText: string;
    buttons?: CentralWaTemplateButton[];
  },
  existingTemplates?: CentralWaRemoteTemplate[],
): Promise<{
  ok: boolean;
  templateName: string;
  status?: string;
  action?: 'created' | 'updated' | 'versioned';
  error?: string;
}> {
  const cleanName = input.name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '_');
  const safeName = /^[a-z]/.test(cleanName) ? cleanName : `zahya_${cleanName}`;
  const components = buildMetaTemplateComponents(input.bodyText, input.buttons, input.language);

  const remoteList =
    existingTemplates ??
    (await listCentralWaTemplatesFromZernio(db, apiKey, accountId)).templates;

  const sameLangMatch = remoteList.find(
    (t) =>
      t.name === safeName &&
      (t.language === input.language || t.language.startsWith(`${input.language}_`)),
  );

  if (!sameLangMatch) {
    const created = await createCentralWaTemplateOnZernio(db, apiKey, accountId, {
      name: safeName,
      category: input.category,
      language: input.language,
      components,
    });
    return {
      ok: created.ok,
      templateName: safeName,
      status: created.status,
      action: 'created',
      ...(created.error ? { error: created.error } : {}),
    };
  }

  // Template exists for this language -> try editing in-place via PATCH
  const patched = await patchCentralWaTemplateOnZernio(db, apiKey, accountId, {
    name: safeName,
    language: input.language,
    components,
  });
  if (patched.ok) {
    return {
      ok: true,
      templateName: safeName,
      status: patched.status,
      action: 'updated',
    };
  }

  // If Meta blocks PATCH (e.g. currently PENDING or edited within 24h), auto-create {baseName}_v{N}
  const baseName = safeName.replace(/_v\d+$/, '');
  const usedNames = new Set(remoteList.map((t) => t.name));
  let nextN = 2;
  while (usedNames.has(`${baseName}_v${nextN}`) && nextN < 50) {
    nextN++;
  }
  const versionedName = `${baseName}_v${nextN}`;
  const created = await createCentralWaTemplateOnZernio(db, apiKey, accountId, {
    name: versionedName,
    category: input.category,
    language: input.language,
    components,
  });
  return {
    ok: created.ok,
    templateName: created.ok ? versionedName : safeName,
    status: created.status,
    action: created.ok ? 'versioned' : undefined,
    ...(created.error ? { error: created.error } : {}),
  };
}

async function logCentralWaDispatch(
  db: D1Database,
  entry: {
    bookingId: string;
    providerId: string;
    storeSlug: string;
    recipientPhone: string;
    stepId: string;
    templateName: string;
    category: 'UTILITY' | 'MARKETING' | 'SERVICE_FREE';
    status: 'sent' | 'failed' | 'skipped';
    externalMessageId?: string;
    errorText?: string;
    createdAt: string;
  },
): Promise<void> {
  const cc = detectPhoneCountryCode(entry.recipientPhone);
  const cost = entry.status === 'sent' ? estimateMetaTemplateCostUsd(entry.recipientPhone, entry.category) : 0;
  await db
    .prepare(
      `INSERT INTO central_wa_dispatches (
        id, booking_id, provider_id, store_slug, recipient_phone, step_id,
        template_name, category, country_code, estimated_cost_usd, status,
        external_message_id, error_text, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      `cwd_${crypto.randomUUID().replace(/-/g, '')}`,
      entry.bookingId,
      entry.providerId,
      entry.storeSlug,
      entry.recipientPhone,
      entry.stepId,
      entry.templateName,
      entry.category,
      cc,
      cost,
      entry.status,
      entry.externalMessageId || '',
      (entry.errorText || '').slice(0, 300),
      entry.createdAt,
    )
    .run()
    .catch(() => {});
}

async function getTodayUniqueMetaRecipients(db: D1Database, nowIso: string): Promise<Set<string>> {
  const dayAgo = new Date(Date.parse(nowIso) - 24 * 60 * 60 * 1000).toISOString();
  const rows = await db
    .prepare(
      `SELECT DISTINCT recipient_phone FROM central_wa_dispatches
       WHERE status = 'sent' AND category != 'SERVICE_FREE' AND created_at >= ?`,
    )
    .bind(dayAgo)
    .all<{ recipient_phone: string }>()
    .catch(() => ({ results: [] as Array<{ recipient_phone: string }> }));
  return new Set((rows.results ?? []).map((r) => r.recipient_phone));
}

function buildTemplateParamsForStep(
  step: CentralWaAutomationStep,
  booking: BookingRow,
  provider: ProviderRow,
): string[] {
  const lang = step.templateLang;
  const dateLabel = formatDmWeekdayDateLabel(booking.booking_date, lang);
  const timeLabel = formatDmBookingTimeLabel(booking.start_time, booking.end_time, lang);
  const clientName = (booking.client_name || (lang === 'ar' ? 'عميلنا' : 'Guest')).slice(0, 60);
  const storeName = (provider.name || 'Zahya').slice(0, 60);
  const serviceName = (booking.service_summary || (lang === 'ar' ? 'موعدك' : 'Appointment')).slice(0, 80);
  const allBodyVals = [clientName, storeName, serviceName, dateLabel, timeLabel];

  const defaultStep = DEFAULT_CENTRAL_WA_STEPS.find((d) => d.trigger === step.trigger);
  const { maxBodyVar, hasDynamicUrlButton } = countTemplateParamSlots(
    step.bodyText || defaultStep?.bodyText || '',
    step.buttons ?? defaultStep?.buttons,
  );
  const fallbackCount = step.trigger === 'post_visit_review' ? 4 : 5;
  const bodyCount = maxBodyVar > 0 ? maxBodyVar : fallbackCount;
  const params: string[] = [];
  for (let i = 0; i < bodyCount; i++) {
    params.push(allBodyVals[i] ?? '-');
  }
  if (
    hasDynamicUrlButton &&
    booking.qr_token &&
    !booking.qr_token.startsWith('noqr_')
  ) {
    params.push(booking.qr_token);
  }
  return params;
}

function buildTemplateComponentsForStep(
  step: CentralWaAutomationStep,
  booking: BookingRow,
  provider: ProviderRow,
): Array<Record<string, unknown>> {
  const lang = step.templateLang;
  const dateLabel = formatDmWeekdayDateLabel(booking.booking_date, lang);
  const timeLabel = formatDmBookingTimeLabel(booking.start_time, booking.end_time, lang);
  const clientName = (booking.client_name || (lang === 'ar' ? 'عميلنا' : 'Guest')).slice(0, 60);
  const storeName = (provider.name || 'Zahya').slice(0, 60);
  const serviceName = (booking.service_summary || (lang === 'ar' ? 'موعدك' : 'Appointment')).slice(0, 80);

  if (step.trigger === 'post_visit_review') {
    return [
      {
        type: 'body',
        parameters: [
          { type: 'text', text: clientName },
          { type: 'text', text: storeName },
          { type: 'text', text: serviceName },
          { type: 'text', text: dateLabel },
        ],
      },
    ];
  }

  const components: Array<Record<string, unknown>> = [
    {
      type: 'body',
      parameters: [
        { type: 'text', text: clientName },
        { type: 'text', text: storeName },
        { type: 'text', text: serviceName },
        { type: 'text', text: dateLabel },
        { type: 'text', text: timeLabel },
      ],
    },
  ];

  if (step.trigger === 'booking_confirmed_qr' && booking.qr_token && !booking.qr_token.startsWith('noqr_')) {
    components.push({
      type: 'button',
      sub_type: 'url',
      index: '0',
      parameters: [{ type: 'text', text: booking.qr_token }],
    });
  }

  return components;
}

export async function dispatchCentralWaForBookingEvent(
  db: D1Database,
  env: { ZERNIO_API_KEY?: string },
  _origin: string,
  booking: BookingRow,
  provider: ProviderRow,
  trigger: CentralWaStepTrigger,
  hooks?: CentralWaSendHooks,
): Promise<{ sent: boolean; reason?: string; externalMessageId?: string }> {
  const config = await loadCentralWaConfig(db);
  if (!config.enabled || !config.zernioAccountId) {
    return { sent: false, reason: 'central_wa_disabled' };
  }
  const mappedProv = mapProviderRow(provider);
  if (!isProviderProActive(mappedProv)) {
    return { sent: false, reason: 'store_plan_inactive' };
  }
  const step = config.steps.find((s) => s.trigger === trigger && s.enabled);
  if (!step || !step.templateName) {
    return { sent: false, reason: 'step_disabled' };
  }

  const defaultCc = provider.currency_mode?.toUpperCase().includes('SDG') ? 'SD' : 'EG';
  const phoneE164 = normalizeWhatsappE164(booking.client_whatsapp, defaultCc);
  if (!phoneE164) {
    return { sent: false, reason: 'invalid_phone' };
  }

  const optedOut = await db
    .prepare('SELECT phone FROM central_wa_optouts WHERE phone = ? LIMIT 1')
    .bind(phoneE164)
    .first<{ phone: string }>()
    .catch(() => null);
  if (optedOut) {
    return { sent: false, reason: 'recipient_opted_out' };
  }

  const alreadySent = await db
    .prepare(
      "SELECT id FROM central_wa_dispatches WHERE booking_id = ? AND step_id = ? AND status = 'sent' LIMIT 1",
    )
    .bind(booking.id, step.id)
    .first<{ id: string }>()
    .catch(() => null);
  if (alreadySent) {
    return { sent: false, reason: 'already_dispatched' };
  }

  const nowIso = hooks?.nowIso || new Date().toISOString();
  const todayRecipients = await getTodayUniqueMetaRecipients(db, nowIso);
  if (!todayRecipients.has(phoneE164) && todayRecipients.size >= config.metaDailyTier) {
    await logCentralWaDispatch(db, {
      bookingId: booking.id,
      providerId: provider.id,
      storeSlug: provider.slug,
      recipientPhone: phoneE164,
      stepId: step.id,
      templateName: step.templateName,
      category: step.category,
      status: 'skipped',
      errorText: `Meta 24h tier limit reached (${config.metaDailyTier})`,
      createdAt: nowIso,
    });
    return { sent: false, reason: 'meta_daily_tier_reached' };
  }

  const templateParams = buildTemplateParamsForStep(step, booking, provider);
  const templatePayload = {
    name: step.templateName,
    language: step.templateLang,
    components: buildTemplateComponentsForStep(step, booking, provider),
    params: templateParams,
  };

  let sendRes: { ok: boolean; externalMessageId?: string; error?: string };
  if (hooks?.sendTemplate) {
    sendRes = await hooks.sendTemplate({
      accountId: config.zernioAccountId,
      to: phoneE164,
      template: templatePayload,
    });
  } else {
    const apiKey = (env.ZERNIO_API_KEY || '').trim();
    if (!apiKey) return { sent: false, reason: 'missing_api_key' };
    const r = await zernioV1Fetch(db, apiKey, '/inbox/conversations', {
      method: 'POST',
      headers: { 'Idempotency-Key': `cwa_${booking.id}_${step.id}` },
      body: JSON.stringify({
        accountId: config.zernioAccountId,
        participantId: phoneE164.replace(/^\+/, ''),
        templateName: step.templateName,
        templateLanguage: step.templateLang,
        ...(templateParams.length > 0 ? { templateParams } : {}),
      }),
    }).catch(() => ({ ok: false, status: 502, data: {} as Record<string, unknown> }));
    const extId = String(
      (r.data.message as Record<string, unknown> | undefined)?.id ??
        (r.data.data as Record<string, unknown> | undefined)?.id ??
        r.data.id ??
        '',
    ).trim();
    sendRes = {
      ok: r.ok,
      externalMessageId: extId,
      error: r.ok ? '' : extractZernioErrText(r.data, `HTTP ${r.status}`),
    };
  }

  await logCentralWaDispatch(db, {
    bookingId: booking.id,
    providerId: provider.id,
    storeSlug: provider.slug,
    recipientPhone: phoneE164,
    stepId: step.id,
    templateName: step.templateName,
    category: step.category,
    status: sendRes.ok ? 'sent' : 'failed',
    externalMessageId: sendRes.externalMessageId,
    errorText: sendRes.error,
    createdAt: nowIso,
  });

  if (sendRes.ok) {
    await db
      .prepare(
        `INSERT INTO central_wa_sessions (
          phone, booking_id, provider_id, store_slug, flow_state,
          draft_date, review_id, preferred_lang, window_expires_at, updated_at
        ) VALUES (?, ?, ?, ?, 'idle', '', '', ?, '', ?)
        ON CONFLICT(phone) DO UPDATE SET
          booking_id = excluded.booking_id,
          provider_id = excluded.provider_id,
          store_slug = excluded.store_slug,
          flow_state = 'idle',
          draft_date = '',
          preferred_lang = excluded.preferred_lang,
          updated_at = excluded.updated_at`,
      )
      .bind(phoneE164, booking.id, provider.id, provider.slug, step.templateLang, nowIso)
      .run()
      .catch(() => {});
  }

  return {
    sent: sendRes.ok,
    ...(sendRes.externalMessageId ? { externalMessageId: sendRes.externalMessageId } : {}),
    ...(!sendRes.ok ? { reason: sendRes.error || 'send_failed' } : {}),
  };
}

function bookingCairoEpochMs(bookingDate: string, hhmm: string): number {
  // Cairo is UTC+2 year-round (standard Egypt offset used across Zahya)
  const iso = `${bookingDate}T${hhmm.slice(0, 5)}:00+02:00`;
  return Date.parse(iso);
}

export async function processDueCentralWaAutomations(
  db: D1Database,
  env: { ZERNIO_API_KEY?: string },
  origin: string,
  hooks?: CentralWaSendHooks,
): Promise<{ checked: number; sent: number; subrequests: number; skippedReason?: string }> {
  const config = await loadCentralWaConfig(db);
  if (!config.enabled || !config.zernioAccountId) {
    return { checked: 0, sent: 0, subrequests: 0, skippedReason: 'central_wa_disabled' };
  }

  const nowIso = hooks?.nowIso || new Date().toISOString();
  const nowMs = Date.parse(nowIso);
  const maxBatch = config.cfPaidPlan ? 200 : 40;
  let subrequests = 0;
  let sent = 0;
  let checked = 0;

  const reminderStep = config.steps.find((s) => s.trigger === 'appointment_reminder' && s.enabled);
  const reviewStep = config.steps.find((s) => s.trigger === 'post_visit_review' && s.enabled);

  // 1. Due Appointment Reminders
  if (reminderStep && subrequests < maxBatch) {
    const windowEndMs = nowMs + Math.max(15, reminderStep.offsetMinutes) * 60_000;
    const minDate = new Date(nowMs - 24 * 3600_000).toISOString().slice(0, 10);
    const maxDate = new Date(windowEndMs + 24 * 3600_000).toISOString().slice(0, 10);

    const candRes = await db
      .prepare(
        `SELECT b.* FROM bookings b
         WHERE b.booking_status = 'confirmed'
           AND b.booking_date >= ? AND b.booking_date <= ?
           AND b.client_whatsapp != ''
         ORDER BY b.booking_date ASC, b.start_time ASC
         LIMIT 120`,
      )
      .bind(minDate, maxDate)
      .all<BookingRow>()
      .catch(() => ({ results: [] as BookingRow[] }));

    const provCache = new Map<string, ProviderRow | null>();
    for (const bk of candRes.results ?? []) {
      if (subrequests >= maxBatch) break;
      const startMs = bookingCairoEpochMs(bk.booking_date, bk.start_time);
      if (!Number.isFinite(startMs) || startMs <= nowMs || startMs > windowEndMs) continue;
      checked++;
      let prov = provCache.get(bk.provider_id);
      if (prov === undefined) {
        prov = await db
          .prepare('SELECT * FROM providers WHERE id = ? LIMIT 1')
          .bind(bk.provider_id)
          .first<ProviderRow>()
          .catch(() => null);
        provCache.set(bk.provider_id, prov);
      }
      if (!prov) continue;
      const res = await dispatchCentralWaForBookingEvent(
        db,
        env,
        origin,
        bk,
        prov,
        'appointment_reminder',
        hooks,
      );
      if (res.sent) {
        sent++;
        subrequests++;
      } else if (res.reason === 'send_failed') {
        subrequests++;
      }
    }
  }

  // 2. Due Post-Visit Review Requests
  if (reviewStep && subrequests < maxBatch) {
    const offsetMs = Math.max(0, reviewStep.offsetMinutes) * 60_000;
    const lookbackStartDate = new Date(nowMs - 72 * 3600_000).toISOString().slice(0, 10);
    const todayPlusOne = new Date(nowMs + 24 * 3600_000).toISOString().slice(0, 10);

    const candRes = await db
      .prepare(
        `SELECT b.* FROM bookings b
         WHERE b.booking_status IN ('completed', 'checked_in', 'confirmed')
           AND b.booking_date >= ? AND b.booking_date <= ?
           AND b.client_whatsapp != ''
         ORDER BY b.booking_date DESC, b.end_time DESC
         LIMIT 120`,
      )
      .bind(lookbackStartDate, todayPlusOne)
      .all<BookingRow>()
      .catch(() => ({ results: [] as BookingRow[] }));

    const provCache = new Map<string, ProviderRow | null>();
    for (const bk of candRes.results ?? []) {
      if (subrequests >= maxBatch) break;
      const endMs = bookingCairoEpochMs(bk.booking_date, bk.end_time || bk.start_time);
      if (!Number.isFinite(endMs)) continue;
      // Fire once appointment ended + offsetMinutes ago (and within 72h window)
      if (nowMs < endMs + offsetMs || nowMs - endMs > 72 * 3600_000) continue;
      checked++;
      let prov = provCache.get(bk.provider_id);
      if (prov === undefined) {
        prov = await db
          .prepare('SELECT * FROM providers WHERE id = ? LIMIT 1')
          .bind(bk.provider_id)
          .first<ProviderRow>()
          .catch(() => null);
        provCache.set(bk.provider_id, prov);
      }
      if (!prov) continue;
      const res = await dispatchCentralWaForBookingEvent(
        db,
        env,
        origin,
        bk,
        prov,
        'post_visit_review',
        hooks,
      );
      if (res.sent) {
        sent++;
        subrequests++;
      } else if (res.reason === 'send_failed') {
        subrequests++;
      }
    }
  }

  await db
    .prepare(
      `UPDATE central_wa_config SET
        last_cron_at = ?, last_cron_subrequests = ?, last_cron_sent = ?
       WHERE id = 'default'`,
    )
    .bind(nowIso, subrequests, sent)
    .run()
    .catch(() => {});

  return { checked, sent, subrequests };
}

async function sendCentralFreeReply(
  db: D1Database,
  env: { ZERNIO_API_KEY?: string },
  accountId: string,
  phoneE164: string,
  conversationId: string,
  text: string,
  buttons?: Array<{ type: 'postback' | 'url'; title: string; payload?: string; url?: string }>,
  meta?: { bookingId: string; providerId: string; storeSlug: string; nowIso: string },
  hooks?: CentralWaSendHooks,
): Promise<boolean> {
  let ok = false;
  let extId = '';
  if (hooks?.sendFreeReply) {
    const r = await hooks.sendFreeReply({ accountId, to: phoneE164, conversationId, text, buttons });
    ok = r.ok;
    extId = r.externalMessageId || '';
  } else {
    const apiKey = (env.ZERNIO_API_KEY || '').trim();
    if (!apiKey) return false;
    const postbacks = (buttons ?? []).filter((b) => b.type === 'postback').slice(0, 3);
    const bodyObj: Record<string, unknown> = conversationId
      ? {
          accountId,
          message: sliceSafeUnicode(text, 1000),
          ...(postbacks.length > 0
            ? {
                buttons: postbacks.map((b) => ({
                  type: 'postback',
                  title: sliceSafeUnicode(b.title, 20),
                  payload: b.payload || b.title,
                })),
              }
            : {}),
        }
      : {
          accountId,
          participantId: phoneE164.replace(/^\+/, ''),
          message: sliceSafeUnicode(text, 1000),
        };
    const url = conversationId
      ? `${ZERNIO_API_V1}/inbox/conversations/${encodeURIComponent(conversationId)}/messages`
      : `${ZERNIO_API_V1}/inbox/conversations`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(bodyObj),
    }).catch(() => null);
    if (res) {
      await captureZernioRateHeaders(db, res);
      ok = res.ok;
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      extId = String((data.message as Record<string, unknown> | undefined)?.id ?? data.id ?? '').trim();
    }
  }

  if (meta) {
    await logCentralWaDispatch(db, {
      bookingId: meta.bookingId,
      providerId: meta.providerId,
      storeSlug: meta.storeSlug,
      recipientPhone: phoneE164,
      stepId: 'free_24h_reply',
      templateName: 'free_24h_reply',
      category: 'SERVICE_FREE',
      status: ok ? 'sent' : 'failed',
      externalMessageId: extId,
      createdAt: meta.nowIso,
    });
  }
  return ok;
}

function renderFlowTokens(template: string, vars: Record<string, string>): string {
  return template.replace(/\{([a-z_]+)\}/g, (_, k: string) => vars[k] ?? '');
}

function addDaysCairoYmd(ymd: string, delta: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y || 2027, (m || 1) - 1, d || 1));
  dt.setUTCDate(dt.getUTCDate() + delta);
  return dt.toISOString().slice(0, 10);
}

export async function handleCentralWaInboundWebhook(
  db: D1Database,
  env: { ZERNIO_API_KEY?: string },
  origin: string,
  inbound: {
    accountId: string;
    conversationId: string;
    senderPhone: string;
    text: string;
    payloadId?: string;
    nowIso?: string;
  },
  bumpSyncVersion: (db: D1Database, providerId: string) => Promise<void>,
  hooks?: CentralWaSendHooks,
): Promise<{ handled: boolean; action?: string; replyText?: string }> {
  const config = await loadCentralWaConfig(db);
  if (!config.zernioAccountId || inbound.accountId !== config.zernioAccountId) {
    return { handled: false };
  }

  const nowIso = inbound.nowIso || hooks?.nowIso || new Date().toISOString();
  const phoneE164 = normalizeWhatsappE164(inbound.senderPhone);
  if (!phoneE164) return { handled: true, action: 'ignored_no_phone' };

  const rawText = (inbound.text || '').trim();
  const rawPayload = (inbound.payloadId || '').trim();
  const combinedLower = `${rawPayload} ${rawText}`.toLowerCase();

  // 1. STOP / Opt-out handling
  if (/^(?:stop|unsubscribe|إلغاء الإشعارات|ايقاف)$/i.test(rawText)) {
    await db
      .prepare('INSERT OR IGNORE INTO central_wa_optouts (phone, created_at) VALUES (?, ?)')
      .bind(phoneE164, nowIso)
      .run()
      .catch(() => {});
    const reply = 'تم إيقاف إشعارات زهية لهذا الرقم. You have been unsubscribed from Zahya reminders.';
    await sendCentralFreeReply(
      db,
      env,
      config.zernioAccountId,
      phoneE164,
      inbound.conversationId,
      reply,
      undefined,
      { bookingId: '', providerId: '', storeSlug: '', nowIso },
      hooks,
    );
    return { handled: true, action: 'opted_out', replyText: reply };
  }

  const session = await db
    .prepare('SELECT * FROM central_wa_sessions WHERE phone = ? LIMIT 1')
    .bind(phoneE164)
    .first<CentralWaSessionRow>()
    .catch(() => null);

  if (!session || !session.booking_id) {
    return { handled: true, action: 'no_active_session' };
  }

  const [booking, provider] = await Promise.all([
    db
      .prepare('SELECT * FROM bookings WHERE id = ? LIMIT 1')
      .bind(session.booking_id)
      .first<BookingRow>()
      .catch(() => null),
    db
      .prepare('SELECT * FROM providers WHERE id = ? LIMIT 1')
      .bind(session.provider_id)
      .first<ProviderRow>()
      .catch(() => null),
  ]);

  if (!booking || !provider) {
    return { handled: true, action: 'booking_or_store_missing' };
  }

  const lang: 'ar' | 'en' = session.preferred_lang === 'en' ? 'en' : 'ar';
  const metaLog = { bookingId: booking.id, providerId: provider.id, storeSlug: provider.slug, nowIso };
  const cleanOrigin = origin.replace(/\/+$/, '');
  const passUrl = `${cleanOrigin}/check-in/${encodeURIComponent(booking.qr_token)}`;
  const { mapsUrl } = resolveBookingGoogleMapsInfo(booking, provider);

  const updateSession = async (flowState: string, draftDate = session.draft_date, reviewId = session.review_id) => {
    const windowExpires = new Date(Date.parse(nowIso) + 24 * 3600_000).toISOString();
    await db
      .prepare(
        `UPDATE central_wa_sessions SET flow_state = ?, draft_date = ?, review_id = ?, window_expires_at = ?, updated_at = ? WHERE phone = ?`,
      )
      .bind(flowState, draftDate, reviewId, windowExpires, nowIso, phoneE164)
      .run()
      .catch(() => {});
  };

  // 2. Active Review Comment Capture (Free 24h window)
  if (session.flow_state === 'awaiting_review_comment' && session.review_id && rawText) {
    await db
      .prepare("UPDATE booking_reviews SET comment_text = ?, status = 'submitted', updated_at = ? WHERE id = ?")
      .bind(rawText.slice(0, 1000), nowIso, session.review_id)
      .run()
      .catch(() => {});
    await updateSession('idle', '', '');
    await bumpSyncVersion(db, provider.id);
    const thanks = renderFlowTokens(
      lang === 'ar' ? config.flows.reviewSavedThanksAr : config.flows.reviewSavedThanksEn,
      { store_name: provider.name },
    );
    await sendCentralFreeReply(db, env, config.zernioAccountId, phoneE164, inbound.conversationId, thanks, undefined, metaLog, hooks);
    return { handled: true, action: 'review_comment_saved', replyText: thanks };
  }

  // 3. Post-Visit Review Button Taps (Amazing / Fine / Feedback -> Free 24h Branched Follow-up!)
  const reviewStepCfg = config.steps.find((s) => s.trigger === 'post_visit_review');
  const matchesConfiguredBtn = (btnText: string | undefined) => {
    const clean = (btnText || '').trim().toLowerCase();
    return Boolean(clean && (rawText.toLowerCase() === clean || combinedLower.includes(clean)));
  };
  const isAmazing =
    combinedLower.includes('ممتاز') ||
    combinedLower.includes('amazing') ||
    rawPayload === 'REVIEW_AMAZING' ||
    matchesConfiguredBtn(reviewStepCfg?.buttons?.[0]?.text);
  const isFine =
    !isAmazing &&
    (combinedLower.includes('جيد') ||
      combinedLower.includes('fine') ||
      combinedLower.includes('okay') ||
      rawPayload === 'REVIEW_FINE' ||
      matchesConfiguredBtn(reviewStepCfg?.buttons?.[1]?.text));
  const isFeedback =
    !isAmazing &&
    !isFine &&
    (combinedLower.includes('ملاحظ') ||
      combinedLower.includes('تحسين') ||
      combinedLower.includes('feedback') ||
      rawPayload === 'REVIEW_FEEDBACK' ||
      matchesConfiguredBtn(reviewStepCfg?.buttons?.[2]?.text));

  if (isAmazing || isFine || isFeedback) {
    const bucket: 'amazing' | 'fine' | 'feedback' = isAmazing ? 'amazing' : isFine ? 'fine' : 'feedback';
    const score = isAmazing ? 5 : isFine ? 3 : 2;
    const reviewId = `rev_${crypto.randomUUID().replace(/-/g, '')}`;
    await db
      .prepare(
        `INSERT INTO booking_reviews (
          id, booking_id, provider_id, store_slug, client_name, client_phone,
          service_summary, rating_bucket, rating_score, comment_text, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', 'awaiting_comment', ?, ?)`,
      )
      .bind(
        reviewId,
        booking.id,
        provider.id,
        provider.slug,
        booking.client_name,
        phoneE164,
        booking.service_summary,
        bucket,
        score,
        nowIso,
        nowIso,
      )
      .run()
      .catch(() => {});
    await updateSession('awaiting_review_comment', '', reviewId);
    await bumpSyncVersion(db, provider.id);

    const tpl =
      bucket === 'amazing'
        ? lang === 'ar'
          ? config.flows.reviewAmazingFollowupAr
          : config.flows.reviewAmazingFollowupEn
        : bucket === 'fine'
          ? lang === 'ar'
            ? config.flows.reviewFineFollowupAr
            : config.flows.reviewFineFollowupEn
          : lang === 'ar'
            ? config.flows.reviewFeedbackFollowupAr
            : config.flows.reviewFeedbackFollowupEn;
    let followup = renderFlowTokens(tpl, { store_name: provider.name, client_name: booking.client_name });
    if (bucket === 'amazing' && mapsUrl) {
      followup += lang === 'ar' ? `\n\n⭐ رابط تقييم Google:\n${mapsUrl}` : `\n\n⭐ Leave a Google Review:\n${mapsUrl}`;
    }
    await sendCentralFreeReply(db, env, config.zernioAccountId, phoneE164, inbound.conversationId, followup, undefined, metaLog, hooks);
    return { handled: true, action: `review_${bucket}_prompted`, replyText: followup };
  }

  // 4. Reminder: Confirm Attendance
  const reminderStepCfg = config.steps.find((s) => s.trigger === 'appointment_reminder');
  if (
    combinedLower.includes('تأكيد الحضور') ||
    combinedLower.includes('confirm arrival') ||
    rawPayload === 'REMINDER_CONFIRM' ||
    matchesConfiguredBtn(reminderStepCfg?.buttons?.[0]?.text)
  ) {
    await updateSession('idle');
    let msg = renderFlowTokens(
      lang === 'ar' ? config.flows.confirmThanksAr : config.flows.confirmThanksEn,
      { store_name: provider.name, client_name: booking.client_name },
    );
    msg += `\n\n🎟️ ${passUrl}`;
    if (mapsUrl) msg += `\n📍 ${mapsUrl}`;
    await sendCentralFreeReply(db, env, config.zernioAccountId, phoneE164, inbound.conversationId, msg, undefined, metaLog, hooks);
    return { handled: true, action: 'reminder_confirmed', replyText: msg };
  }

  // Helper to prompt open reschedule dates inside the FREE 24h window
  const startFreeRescheduleDatePicker = async (): Promise<{ handled: true; action: string; replyText: string }> => {
    const mappedProvider = mapProviderRow(provider);
    const activeBranches = getActiveBranches(mappedProvider);
    const schedule = resolveBranchSchedule(
      mappedProvider,
      activeBranches.find((b) => b.id === booking.branch_id),
    );
    const todayYmd = nowIso.slice(0, 10);
    const openDates: string[] = [];
    for (let i = 1; i <= 21 && openDates.length < 3; i++) {
      const ymd = addDaysCairoYmd(todayYmd, i);
      if (ymd !== booking.booking_date && isWorkingDayOpen(schedule.workingDays, ymd)) {
        openDates.push(ymd);
      }
    }
    await updateSession('awaiting_reschedule_date', '');
    const rescueTag =
      provider.cancel_rescue_enabled !== 0 && (provider.cancel_rescue_incentive || '').trim()
        ? lang === 'ar'
          ? `\n🎁 عرضك المحفوظ: ${provider.cancel_rescue_incentive}`
          : `\n🎁 Your saved offer: ${provider.cancel_rescue_incentive}`
        : '';
    const prompt =
      lang === 'ar'
        ? `اختر اليوم الجديد لموعدك في ${provider.name}:${rescueTag}\n(أو اكتب تاريخ بصيغة YYYY-MM-DD)`
        : `Choose a new day for your ${provider.name} appointment:${rescueTag}\n(or type a date like YYYY-MM-DD)`;
    const dateBtns = openDates.map((d) => ({
      type: 'postback' as const,
      title: sliceSafeUnicode(formatDmWeekdayDateLabel(d, lang), 20),
      payload: `CWA_DATE:${d}`,
    }));
    await sendCentralFreeReply(db, env, config.zernioAccountId, phoneE164, inbound.conversationId, prompt, dateBtns, metaLog, hooks);
    void activeBranches;
    return { handled: true, action: 'reschedule_dates_sent', replyText: prompt };
  };

  // 5. Reminder: Cancel Button -> Trigger STORE OWNER'S Custom Cancel-Rescue Incentive inside FREE 24h Window!
  const isCancelTap =
    combinedLower.includes('إلغاء الحجز') ||
    combinedLower.includes('الغاء الحجز') ||
    combinedLower === 'cancel' ||
    rawPayload === 'REMINDER_CANCEL' ||
    matchesConfiguredBtn(reminderStepCfg?.buttons?.[2]?.text);

  const isConfirmCancelTap =
    rawPayload === 'CWA_CONFIRM_CANCEL' ||
    combinedLower.includes('تأكيد الإلغاء') ||
    combinedLower.includes('confirm cancel');

  const isRescueRescheduleTap =
    rawPayload === 'CWA_RESCUE_RESCHEDULE' ||
    combinedLower.includes('تعديل الموعد') ||
    combinedLower.includes('reschedule') ||
    combinedLower.includes('نقل الموعد') ||
    matchesConfiguredBtn(reminderStepCfg?.buttons?.[1]?.text);

  if (isRescueRescheduleTap) {
    return startFreeRescheduleDatePicker();
  }

  if (isCancelTap && !isConfirmCancelTap) {
    const rescueEnabled = provider.cancel_rescue_enabled !== 0;
    const incentiveText = (provider.cancel_rescue_incentive || '').trim();
    if (rescueEnabled && incentiveText) {
      await updateSession('awaiting_cancel_choice');
      const offerMsg = renderFlowTokens(
        lang === 'ar' ? config.flows.cancelRescueOfferAr : config.flows.cancelRescueOfferEn,
        { store_name: provider.name, incentive: incentiveText, client_name: booking.client_name },
      );
      await sendCentralFreeReply(
        db,
        env,
        config.zernioAccountId,
        phoneE164,
        inbound.conversationId,
        offerMsg,
        [
          {
            type: 'postback',
            title: lang === 'ar' ? 'نقل الموعد بالعرض 🎁' : 'Reschedule & Keep 🎁',
            payload: 'CWA_RESCUE_RESCHEDULE',
          },
          {
            type: 'postback',
            title: lang === 'ar' ? 'تأكيد الإلغاء ❌' : 'Confirm Cancel ❌',
            payload: 'CWA_CONFIRM_CANCEL',
          },
        ],
        metaLog,
        hooks,
      );
      return { handled: true, action: 'cancel_rescue_offered', replyText: offerMsg };
    }
    // No rescue incentive configured by this store -> cancel immediately
    await cancelBookingRecord(
      db,
      booking,
      'client',
      'Cancelled via Zahya WhatsApp reminder',
      bumpSyncVersion,
      Date.parse(nowIso) || Date.now(),
    );
    await updateSession('idle');
    const doneMsg = renderFlowTokens(
      lang === 'ar' ? config.flows.cancelConfirmedAr : config.flows.cancelConfirmedEn,
      { store_name: provider.name },
    );
    await sendCentralFreeReply(db, env, config.zernioAccountId, phoneE164, inbound.conversationId, doneMsg, undefined, metaLog, hooks);
    return { handled: true, action: 'booking_cancelled', replyText: doneMsg };
  }

  if (isConfirmCancelTap && session.flow_state === 'awaiting_cancel_choice') {
    await cancelBookingRecord(
      db,
      booking,
      'client',
      'Confirmed cancellation after rescue offer',
      bumpSyncVersion,
      Date.parse(nowIso) || Date.now(),
    );
    await updateSession('idle');
    const doneMsg = renderFlowTokens(
      lang === 'ar' ? config.flows.cancelConfirmedAr : config.flows.cancelConfirmedEn,
      { store_name: provider.name },
    );
    await sendCentralFreeReply(db, env, config.zernioAccountId, phoneE164, inbound.conversationId, doneMsg, undefined, metaLog, hooks);
    return { handled: true, action: 'booking_cancelled_after_offer', replyText: doneMsg };
  }

  // 6. Free 24h Reschedule: Date Selected -> Show Real Open Time Slots
  const dateMatch = rawPayload.startsWith('CWA_DATE:')
    ? rawPayload.slice('CWA_DATE:'.length).trim()
    : /^\d{4}-\d{2}-\d{2}$/.test(rawText)
      ? rawText
      : '';
  if (session.flow_state === 'awaiting_reschedule_date' && /^\d{4}-\d{2}-\d{2}$/.test(dateMatch)) {
    const mappedProvider = mapProviderRow(provider);
    const activeBranches = getActiveBranches(mappedProvider);
    const schedule = resolveBranchSchedule(
      mappedProvider,
      activeBranches.find((b) => b.id === booking.branch_id),
    );
    const [svcRes, dayBkRes] = await Promise.all([
      db.prepare('SELECT * FROM services WHERE provider_id = ? AND is_active = 1').bind(provider.id).all<ServiceRow>(),
      db
        .prepare(
          "SELECT id, start_time, end_time, booking_status, staff_member_id, branch_id FROM bookings WHERE provider_id = ? AND booking_date = ? AND booking_status != 'cancelled' AND id != ?",
        )
        .bind(provider.id, dateMatch, booking.id)
        .all<Pick<BookingRow, 'id' | 'start_time' | 'end_time' | 'booking_status' | 'staff_member_id' | 'branch_id'>>(),
    ]);
    const services = (svcRes.results ?? []).map(mapServiceRow);
    const bSvcIds = (booking.service_ids || booking.service_id || '').split(',').filter(Boolean);
    const matchedSvcs = services.filter((s) => bSvcIds.includes(s.id));
    const totalDuration = Math.max(30, matchedSvcs.reduce((sum, s) => sum + s.durationMinutes, 0) || 60);
    const buf = matchedSvcs.reduce((max, s) => Math.max(max, s.bufferMinutes), 0);
    const branchDayBks = filterBookingsForBranchAvailability(dayBkRes.results ?? [], booking.branch_id || '', activeBranches);
    const slots = generateAvailableSlots({
      bookingDate: dateMatch,
      openHour: schedule.openHour,
      closeHour: schedule.closeHour,
      workingDays: schedule.workingDays,
      durationMinutes: totalDuration,
      bufferMinutes: buf,
      existingBookings: branchDayBks.map((b) => ({
        startTime: b.start_time,
        endTime: b.end_time,
        bookingStatus: b.booking_status as 'confirmed' | 'pending' | 'checked_in' | 'completed' | 'cancelled',
      })),
    }).filter((s) => s.available);

    if (slots.length === 0) {
      const noSlotsMsg =
        lang === 'ar'
          ? 'لا توجد مواعيد متاحة في هذا اليوم. اختر يوماً آخر (YYYY-MM-DD):'
          : 'No open slots on that day. Please type another date (YYYY-MM-DD):';
      await sendCentralFreeReply(db, env, config.zernioAccountId, phoneE164, inbound.conversationId, noSlotsMsg, undefined, metaLog, hooks);
      return { handled: true, action: 'reschedule_no_slots', replyText: noSlotsMsg };
    }

    await updateSession('awaiting_reschedule_time', dateMatch);
    const timePrompt =
      lang === 'ar'
        ? `المواعيد المتاحة ليوم ${formatDmWeekdayDateLabel(dateMatch, 'ar')}:\n${slots.slice(0, 8).map((s) => `• ${s.startTime}`).join('\n')}\nاختر وقتاً أو اكتبه (مثل 14:00):`
        : `Available times for ${formatDmWeekdayDateLabel(dateMatch, 'en')}:\n${slots.slice(0, 8).map((s) => `• ${s.startTime}`).join('\n')}\nPick a time or type HH:MM:`;
    const timeBtns = slots.slice(0, 3).map((s) => ({
      type: 'postback' as const,
      title: s.startTime,
      payload: `CWA_TIME:${s.startTime}`,
    }));
    await sendCentralFreeReply(db, env, config.zernioAccountId, phoneE164, inbound.conversationId, timePrompt, timeBtns, metaLog, hooks);
    return { handled: true, action: 'reschedule_slots_sent', replyText: timePrompt };
  }

  // 7. Free 24h Reschedule: Time Selected -> Persist New Date/Time & Rescue Incentive Note!
  const timeMatch = rawPayload.startsWith('CWA_TIME:')
    ? rawPayload.slice('CWA_TIME:'.length).trim()
    : /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(rawText)
      ? rawText
      : '';
  if (session.flow_state === 'awaiting_reschedule_time' && session.draft_date && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(timeMatch)) {
    const [h, m] = timeMatch.split(':').map(Number);
    const [oh, om] = (booking.start_time || '12:00').split(':').map(Number);
    const [eh, em] = (booking.end_time || '13:00').split(':').map(Number);
    const origDur = Math.max(30, eh * 60 + em - (oh * 60 + om) || 60);
    const newEndTime = toHHMM(Math.min(24 * 60, h * 60 + m + origDur));
    const incentiveText = provider.cancel_rescue_enabled !== 0 ? (provider.cancel_rescue_incentive || '').trim() : '';
    const updatedNotes = incentiveText
      ? `${booking.notes ? `${booking.notes} | ` : ''}Reschedule Rescue Offer: ${incentiveText}`.slice(0, 500)
      : booking.notes;

    await db
      .prepare('UPDATE bookings SET booking_date = ?, start_time = ?, end_time = ?, notes = ? WHERE id = ? AND provider_id = ?')
      .bind(session.draft_date, timeMatch, newEndTime, updatedNotes, booking.id, provider.id)
      .run();
    await updateSession('idle', '');
    await bumpSyncVersion(db, provider.id);

    const savedMsg =
      lang === 'ar'
        ? `تم تعديل موعدك في ${provider.name} بنجاح ✅\n📅 ${formatDmWeekdayDateLabel(session.draft_date, 'ar')}\n🕒 ${timeMatch} – ${newEndTime}${incentiveText ? `\n🎁 العرض المطبق: ${incentiveText}` : ''}\n\n🎟️ ${passUrl}`
        : `Your booking at ${provider.name} has been rescheduled ✅\n📅 ${formatDmWeekdayDateLabel(session.draft_date, 'en')}\n🕒 ${timeMatch} – ${newEndTime}${incentiveText ? `\n🎁 Applied offer: ${incentiveText}` : ''}\n\n🎟️ ${passUrl}`;
    await sendCentralFreeReply(db, env, config.zernioAccountId, phoneE164, inbound.conversationId, savedMsg, undefined, metaLog, hooks);
    return { handled: true, action: 'reschedule_saved', replyText: savedMsg };
  }

  return { handled: true, action: 'ignored_unmatched' };
}

export async function loadCentralWaLimitsSnapshot(db: D1Database): Promise<CentralWaLimitsSnapshot> {
  const config = await loadCentralWaConfig(db);
  const nowIso = new Date().toISOString();
  const dayAgo = new Date(Date.now() - 24 * 3600_000).toISOString();
  const monthStart = `${nowIso.slice(0, 7)}-01T00:00:00.000Z`;
  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 3600_000).toISOString();

  const [todayRes, d30Res, monthAggRes, storeAggRes, storesCountRes] = await Promise.all([
    db
      .prepare(
        "SELECT COUNT(DISTINCT recipient_phone) AS cnt FROM central_wa_dispatches WHERE status = 'sent' AND category != 'SERVICE_FREE' AND created_at >= ?",
      )
      .bind(dayAgo)
      .first<{ cnt: number }>()
      .catch(() => ({ cnt: 0 })),
    db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM central_wa_dispatches WHERE status = 'sent' AND category != 'SERVICE_FREE' AND created_at >= ?",
      )
      .bind(thirtyDaysAgo)
      .first<{ cnt: number }>()
      .catch(() => ({ cnt: 0 })),
    db
      .prepare(
        `SELECT
          SUM(CASE WHEN category = 'UTILITY' THEN 1 ELSE 0 END) AS util_cnt,
          SUM(CASE WHEN category = 'MARKETING' THEN 1 ELSE 0 END) AS mkt_cnt,
          SUM(CASE WHEN category = 'SERVICE_FREE' THEN 1 ELSE 0 END) AS free_cnt,
          SUM(estimated_cost_usd) AS total_usd
         FROM central_wa_dispatches
         WHERE status = 'sent' AND created_at >= ?`,
      )
      .bind(monthStart)
      .first<{ util_cnt: number; mkt_cnt: number; free_cnt: number; total_usd: number }>()
      .catch(() => ({ util_cnt: 0, mkt_cnt: 0, free_cnt: 0, total_usd: 0 })),
    db
      .prepare(
        `SELECT d.store_slug, COALESCE(p.name, d.store_slug) AS store_name,
                COUNT(*) AS sent_count, SUM(d.estimated_cost_usd) AS total_usd
         FROM central_wa_dispatches d
         LEFT JOIN providers p ON p.slug = d.store_slug
         WHERE d.status = 'sent' AND d.created_at >= ? AND d.store_slug != ''
         GROUP BY d.store_slug
         ORDER BY sent_count DESC
         LIMIT 25`,
      )
      .bind(monthStart)
      .all<{ store_slug: string; store_name: string; sent_count: number; total_usd: number }>()
      .catch(() => ({ results: [] as Array<{ store_slug: string; store_name: string; sent_count: number; total_usd: number }> })),
    db
      .prepare('SELECT COUNT(*) AS cnt FROM providers')
      .first<{ cnt: number }>()
      .catch(() => ({ cnt: 0 })),
  ]);

  const utilCnt = Number(monthAggRes?.util_cnt) || 0;
  const mktCnt = Number(monthAggRes?.mkt_cnt) || 0;
  const freeCnt = Number(monthAggRes?.free_cnt) || 0;
  const monthTotalOutbound = utilCnt + mktCnt + freeCnt;
  const monthEstimatedUsd = Number(monthAggRes?.total_usd) || 0;
  const overageMsgs = Math.max(0, monthTotalOutbound - ZERNIO_FREE_MONTHLY_OUTBOUND);
  const projectedOverageUsd = Math.ceil(overageMsgs / 10_000) * ZERNIO_OVERAGE_PER_10K_USD;

  return {
    meta: {
      todayUniqueRecipients: Number(todayRes?.cnt) || 0,
      dailyTier: config.metaDailyTier,
      rolling30dDelivered: Number(d30Res?.cnt) || 0,
      monthUtilityCount: utilCnt,
      monthMarketingCount: mktCnt,
      monthFreeRepliesCount: freeCnt,
      monthEstimatedUsd: Number(monthEstimatedUsd.toFixed(4)),
      monthEstimatedEgp: Math.round(monthEstimatedUsd * config.usdToEgp),
    },
    zernio: {
      monthTotalOutbound,
      freeMonthlyLimit: ZERNIO_FREE_MONTHLY_OUTBOUND,
      projectedOverageUsd,
      rateLimit: config.lastRateLimit,
      rateRemaining: config.lastRateRemaining,
      rateReset: config.lastRateReset,
    },
    cloudflare: {
      paidPlan: config.cfPaidPlan,
      cronSubrequestLimit: config.cfPaidPlan ? CF_PAID_CRON_SUBREQUEST_LIMIT : CF_FREE_CRON_SUBREQUEST_LIMIT,
      lastCronAt: config.lastCronAt,
      lastCronSubrequests: config.lastCronSubrequests,
      lastCronSent: config.lastCronSent,
    },
    clerk: {
      storeAccountsCount: Number(storesCountRes?.cnt) || 0,
      freeMruLimit: CLERK_FREE_MRU_LIMIT,
    },
    storeUsage: (storeAggRes.results ?? []).map((r) => {
      const usd = Number(r.total_usd) || 0;
      return {
        storeSlug: r.store_slug,
        storeName: r.store_name || r.store_slug,
        sentCount: Number(r.sent_count) || 0,
        estimatedUsd: Number(usd.toFixed(4)),
        estimatedEgp: Math.round(usd * config.usdToEgp),
      };
    }),
  };
}

export async function loadAdminReviews(db: D1Database, providerId: string): Promise<AdminReviewsResponse> {
  const res = await db
    .prepare('SELECT * FROM booking_reviews WHERE provider_id = ? ORDER BY created_at DESC LIMIT 100')
    .bind(providerId)
    .all<{
      id: string;
      booking_id: string;
      provider_id: string;
      store_slug: string;
      client_name: string;
      client_phone: string;
      service_summary: string;
      rating_bucket: string;
      rating_score: number;
      comment_text: string;
      status: string;
      created_at: string;
      updated_at: string;
    }>()
    .catch(() => ({ results: [] }));

  const reviews: BookingReviewItem[] = (res.results ?? []).map((r) => ({
    id: r.id,
    bookingId: r.booking_id,
    providerId: r.provider_id,
    storeSlug: r.store_slug,
    clientName: r.client_name,
    clientPhone: r.client_phone,
    serviceSummary: r.service_summary,
    ratingBucket:
      r.rating_bucket === 'fine' || r.rating_bucket === 'feedback' ? r.rating_bucket : 'amazing',
    ratingScore: Number(r.rating_score) || 5,
    commentText: r.comment_text || '',
    status: r.status === 'submitted' ? 'submitted' : 'awaiting_comment',
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));

  const total = reviews.length;
  const amazingCount = reviews.filter((r) => r.ratingBucket === 'amazing').length;
  const fineCount = reviews.filter((r) => r.ratingBucket === 'fine').length;
  const feedbackCount = reviews.filter((r) => r.ratingBucket === 'feedback').length;
  const averageScore =
    total > 0 ? Number((reviews.reduce((s, r) => s + r.ratingScore, 0) / total).toFixed(1)) : 0;

  return {
    reviews,
    summary: { total, averageScore, amazingCount, fineCount, feedbackCount },
  };
}

export async function handleSuperadminCentralWaRoutes(
  request: Request,
  env: { DB: D1Database; ZERNIO_API_KEY?: string },
  path: string,
  method: string,
): Promise<Response | null> {
  if (!path.startsWith('/api/superadmin/central-wa')) return null;
  const apiKey = (env.ZERNIO_API_KEY || '').trim();
  const origin = new URL(request.url).origin;

  if (path === '/api/superadmin/central-wa' && method === 'GET') {
    const [config, limits, dispatchesRes, waAccounts] = await Promise.all([
      loadCentralWaConfig(env.DB),
      loadCentralWaLimitsSnapshot(env.DB),
      env.DB.prepare('SELECT * FROM central_wa_dispatches ORDER BY created_at DESC LIMIT 30')
        .all<{
          id: string;
          booking_id: string;
          store_slug: string;
          recipient_phone: string;
          step_id: string;
          template_name: string;
          category: string;
          country_code: string;
          estimated_cost_usd: number;
          status: string;
          error_text: string;
          created_at: string;
        }>()
        .catch(() => ({ results: [] })),
      listZernioWhatsappAccounts(env.DB, apiKey),
    ]);

    const recentDispatches: CentralWaDispatchLogItem[] = (dispatchesRes.results ?? []).map((r) => ({
      id: r.id,
      bookingId: r.booking_id,
      storeSlug: r.store_slug,
      recipientPhone: r.recipient_phone,
      stepId: r.step_id,
      templateName: r.template_name,
      category: r.category,
      countryCode: r.country_code,
      estimatedCostUsd: Number(r.estimated_cost_usd) || 0,
      status: r.status,
      errorText: r.error_text || '',
      createdAt: r.created_at,
    }));

    return json({ config, limits, recentDispatches, availableAccounts: waAccounts });
  }

  if (path === '/api/superadmin/central-wa/config' && method === 'PUT') {
    const body = (await request.json().catch(() => ({}))) as Partial<CentralWaConfig>;
    const saved = await saveCentralWaConfig(env.DB, body);
    return json({ config: saved });
  }

  if (path === '/api/superadmin/central-wa/connect' && method === 'POST') {
    if (!apiKey) return json({ error: 'ZERNIO_API_KEY is not configured on the Worker.' }, 400);
    const body = (await request.json().catch(() => ({}))) as { onboarding?: string };
    const onboarding: 'api' | 'business_app' =
      body.onboarding === 'business_app' ? 'business_app' : 'api';
    const config = await loadCentralWaConfig(env.DB);
    const profileRes = await ensureCentralWaZernioProfile(env.DB, apiKey, config.zernioProfileId);
    if (!profileRes.ok || !profileRes.profileId) {
      return json({ error: profileRes.error || 'Could not initialize Zahya WhatsApp profile.' }, 502);
    }
    const redirectUrl = `${origin}/superadmin?tab=whatsapp&wa=connected`;
    const qs = new URLSearchParams({
      profileId: profileRes.profileId,
      redirect_url: redirectUrl,
      signup: 'hosted',
      onboarding,
      brandName: 'Zahya',
    });
    const r = await zernioV1Fetch(
      env.DB,
      apiKey,
      `/connect/whatsapp?${qs.toString()}`,
      { method: 'GET' },
    ).catch(() => ({ ok: false, status: 502, data: {} as Record<string, unknown> }));

    if (r.ok && r.data.account && typeof r.data.account === 'object') {
      const acc = r.data.account as Record<string, unknown>;
      const accId = String(acc._id ?? acc.id ?? acc.accountId ?? '').trim();
      const phone = String(acc.phoneNumber ?? acc.username ?? acc.displayName ?? '').trim();
      if (accId) {
        const saved = await saveCentralWaConfig(env.DB, {
          zernioProfileId: profileRes.profileId,
          zernioAccountId: accId,
          phoneDisplay: phone || config.phoneDisplay,
          enabled: true,
        });
        return json({ alreadyConnected: true, config: saved });
      }
    }

    const authUrl = String(r.data.authUrl ?? r.data.connectUrl ?? r.data.url ?? '').trim();
    if (!r.ok || !authUrl) {
      return json(
        { error: extractZernioErrText(r.data, `Could not start WhatsApp connection (HTTP ${r.status}).`) },
        502,
      );
    }
    return json({ authUrl, profileId: profileRes.profileId });
  }

  if (path === '/api/superadmin/central-wa/sync-connection' && method === 'POST') {
    if (!apiKey) return json({ error: 'ZERNIO_API_KEY is not configured on the Worker.' }, 400);
    const body = (await request.json().catch(() => ({}))) as {
      accountId?: string;
      profileId?: string;
      username?: string;
    };
    const config = await loadCentralWaConfig(env.DB);
    const waAccounts = await listZernioWhatsappAccounts(env.DB, apiKey);
    const targetAccId = (body.accountId || '').trim();
    const targetProfileId = (body.profileId || config.zernioProfileId || '').trim();
    const matched =
      (targetAccId ? waAccounts.find((a) => a.id === targetAccId) : undefined) ??
      (targetProfileId ? waAccounts.find((a) => a.profileId === targetProfileId) : undefined) ??
      (waAccounts.length === 1 ? waAccounts[0] : undefined);

    const nextAccId = matched?.id || targetAccId || config.zernioAccountId;
    const nextProfileId = matched?.profileId || targetProfileId || config.zernioProfileId;
    const nextPhone = matched?.phone || (body.username || '').trim() || config.phoneDisplay;
    const saved = await saveCentralWaConfig(env.DB, {
      ...(nextAccId ? { zernioAccountId: nextAccId } : {}),
      ...(nextProfileId ? { zernioProfileId: nextProfileId } : {}),
      ...(nextPhone ? { phoneDisplay: nextPhone } : {}),
      ...(nextAccId && !config.zernioAccountId ? { enabled: true } : {}),
    });
    return json({ ok: true, config: saved, availableAccounts: waAccounts });
  }

  if (path === '/api/superadmin/central-wa/disconnect' && method === 'POST') {
    const body = (await request.json().catch(() => ({}))) as { unlinkRemote?: boolean };
    const config = await loadCentralWaConfig(env.DB);
    if (body.unlinkRemote && config.zernioAccountId && apiKey) {
      await zernioV1Fetch(
        env.DB,
        apiKey,
        `/accounts/${encodeURIComponent(config.zernioAccountId)}`,
        { method: 'DELETE' },
      ).catch(() => {});
    }
    const saved = await saveCentralWaConfig(env.DB, {
      zernioAccountId: '',
      phoneDisplay: '',
      enabled: false,
    });
    return json({ ok: true, config: saved });
  }

  if (path === '/api/superadmin/central-wa/templates' && method === 'GET') {
    const config = await loadCentralWaConfig(env.DB);
    const res = await listCentralWaTemplatesFromZernio(env.DB, apiKey, config.zernioAccountId);
    if (!res.ok) return json({ error: res.error, templates: [] }, 400);
    return json({ templates: res.templates });
  }

  if (path === '/api/superadmin/central-wa/templates' && method === 'DELETE') {
    const config = await loadCentralWaConfig(env.DB);
    if (!config.zernioAccountId) return json({ error: 'No WhatsApp account connected.' }, 400);
    const q = new URL(request.url).searchParams;
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const name = String(q.get('name') ?? body.name ?? '').trim();
    const language = String(q.get('language') ?? body.language ?? '').trim();
    if (!name) return json({ error: 'Template name is required.' }, 400);
    const del = await deleteCentralWaTemplateOnZernio(
      env.DB,
      apiKey,
      config.zernioAccountId,
      name,
      language || undefined,
    );
    if (!del.ok) return json({ error: del.error }, 400);
    return json({ ok: true });
  }

  if (path === '/api/superadmin/central-wa/templates' && method === 'POST') {
    const config = await loadCentralWaConfig(env.DB);
    if (!config.zernioAccountId) {
      return json({ error: 'Connect your Zahya WhatsApp number first.' }, 400);
    }
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;

    if (body.mode === 'seed_defaults') {
      const existing = (await listCentralWaTemplatesFromZernio(env.DB, apiKey, config.zernioAccountId)).templates;
      const results: Array<{
        stepId: string;
        name: string;
        ok: boolean;
        status?: string;
        action?: string;
        error?: string;
      }> = [];
      const updatedSteps = config.steps.map((s) => ({ ...s }));
      for (let i = 0; i < updatedSteps.length; i++) {
        const step = updatedSteps[i];
        const fallback = DEFAULT_CENTRAL_WA_STEPS.find((d) => d.trigger === step.trigger);
        const bodyText = (step.bodyText || fallback?.bodyText || '').trim();
        const buttons = step.buttons ?? fallback?.buttons ?? [];
        const res = await upsertCentralWaStepTemplate(
          env.DB,
          apiKey,
          config.zernioAccountId,
          {
            name: step.templateName,
            category: step.category,
            language: step.templateLang,
            bodyText,
            buttons,
          },
          existing,
        );
        if (res.ok && res.templateName !== step.templateName) {
          updatedSteps[i] = { ...step, templateName: res.templateName };
        }
        results.push({
          stepId: step.id,
          name: res.templateName,
          ok: res.ok,
          status: res.status,
          action: res.action,
          ...(res.error ? { error: res.error } : {}),
        });
      }
      const saved = await saveCentralWaConfig(env.DB, { steps: updatedSteps });
      return json({ results, config: saved });
    }

    if (body.mode === 'upsert_step') {
      const stepId = String(body.stepId ?? '').trim();
      const idx = config.steps.findIndex((s) => s.id === stepId);
      if (idx < 0) return json({ error: 'Automation step not found.' }, 404);
      const currentStep = config.steps[idx];
      const nextLang: 'ar' | 'en' = body.templateLang === 'en' ? 'en' : body.templateLang === 'ar' ? 'ar' : currentStep.templateLang;
      const nextBody =
        typeof body.bodyText === 'string' && body.bodyText.trim()
          ? body.bodyText.trim().slice(0, 1024)
          : currentStep.bodyText || '';
      const nextButtons: CentralWaTemplateButton[] = Array.isArray(body.buttons)
        ? (body.buttons as CentralWaTemplateButton[])
        : currentStep.buttons ?? [];
      const requestedName =
        typeof body.templateName === 'string' && body.templateName.trim()
          ? body.templateName
          : currentStep.templateName;

      if (!nextBody) return json({ error: 'Message text cannot be empty.' }, 400);

      const res = await upsertCentralWaStepTemplate(env.DB, apiKey, config.zernioAccountId, {
        name: requestedName,
        category: currentStep.category,
        language: nextLang,
        bodyText: nextBody,
        buttons: nextButtons,
      });
      if (!res.ok) {
        return json({ error: res.error || 'Could not submit template to Meta.' }, 400);
      }
      const updatedSteps = config.steps.map((s, i) =>
        i === idx
          ? {
              ...s,
              templateName: res.templateName,
              templateLang: nextLang,
              bodyText: nextBody,
              buttons: nextButtons,
              ...(body.offsetMinutes !== undefined ? { offsetMinutes: Number(body.offsetMinutes) } : {}),
              ...(body.enabled !== undefined ? { enabled: Boolean(body.enabled) } : {}),
            }
          : s,
      );
      const saved = await saveCentralWaConfig(env.DB, { steps: updatedSteps });
      return json({
        ok: true,
        templateName: res.templateName,
        status: res.status || 'PENDING',
        action: res.action,
        config: saved,
      });
    }

    const rawName = String(body.name ?? '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, '_');
    const name = /^[a-z]/.test(rawName) ? rawName : rawName ? `tpl_${rawName}` : '';
    const bodyText = String(body.bodyText ?? '').trim();
    const language = body.language === 'en' ? 'en' : 'ar';
    const category = body.category === 'MARKETING' ? 'MARKETING' : 'UTILITY';
    if (!name || !bodyText) {
      return json({ error: 'Template name and body text are required.' }, 400);
    }
    const buttons = Array.isArray(body.buttons) ? (body.buttons as CentralWaTemplateButton[]) : undefined;
    const components = buildMetaTemplateComponents(bodyText, buttons, language);
    const created = await createCentralWaTemplateOnZernio(env.DB, apiKey, config.zernioAccountId, {
      name,
      category,
      language,
      components,
    });
    if (!created.ok) return json({ error: created.error }, 400);
    return json({ ok: true, name, status: created.status }, 201);
  }

  if (path === '/api/superadmin/central-wa/run-cron' && method === 'POST') {
    const result = await processDueCentralWaAutomations(env.DB, env, origin);
    return json({ ok: true, ...result });
  }

  if (path === '/api/superadmin/central-wa/test-send' && method === 'POST') {
    const config = await loadCentralWaConfig(env.DB);
    if (!config.zernioAccountId) return json({ error: 'No Zahya WhatsApp account connected.' }, 400);
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const to = normalizeWhatsappE164(String(body.phone ?? ''));
    const templateName = String(body.templateName ?? '').trim();
    const language: 'ar' | 'en' = body.language === 'en' ? 'en' : 'ar';
    if (!to || !templateName) return json({ error: 'Valid phone number and template name are required.' }, 400);

    // Auto-populate realistic sample variables so test send never fails with INVALID_TEMPLATE_PARAMS
    const matchedStep = config.steps.find((s) => s.templateName === templateName);
    let bodyForSlots = matchedStep?.bodyText || '';
    let btnsForSlots = matchedStep?.buttons;
    if (!bodyForSlots) {
      const remote = (await listCentralWaTemplatesFromZernio(env.DB, apiKey, config.zernioAccountId)).templates.find(
        (t) => t.name === templateName,
      );
      bodyForSlots = remote?.bodyText || '';
      btnsForSlots = remote?.buttons;
    }
    const { maxBodyVar, hasDynamicUrlButton } = countTemplateParamSlots(bodyForSlots, btnsForSlots);
    const samples = language === 'en' ? SAMPLE_TEMPLATE_VARS_EN : SAMPLE_TEMPLATE_VARS_AR;
    const templateParams: string[] = [];
    for (let i = 0; i < maxBodyVar; i++) {
      templateParams.push(samples[i] ?? `Test ${i + 1}`);
    }
    if (hasDynamicUrlButton) {
      templateParams.push('qr_test_demo');
    }

    const r = await zernioV1Fetch(env.DB, apiKey, '/inbox/conversations', {
      method: 'POST',
      headers: { 'Idempotency-Key': `test_${Date.now()}` },
      body: JSON.stringify({
        accountId: config.zernioAccountId,
        participantId: to.replace(/^\+/, ''),
        templateName,
        templateLanguage: language,
        ...(templateParams.length > 0 ? { templateParams } : {}),
      }),
    }).catch(() => ({ ok: false, status: 502, data: {} as Record<string, unknown> }));
    if (!r.ok) {
      return json({ error: extractZernioErrText(r.data, `Send failed (HTTP ${r.status})`) }, 400);
    }
    await logCentralWaDispatch(env.DB, {
      bookingId: 'test',
      providerId: '',
      storeSlug: '__zahya_test__',
      recipientPhone: to,
      stepId: 'test_send',
      templateName,
      category: 'UTILITY',
      status: 'sent',
      createdAt: new Date().toISOString(),
    });
    return json({ ok: true });
  }

  return null;
}
