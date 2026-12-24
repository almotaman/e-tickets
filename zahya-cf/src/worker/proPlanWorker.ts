import {
  DEFAULT_PRO_BILLING_SETTINGS,
  PRO_PLAN_PRICE_EGP,
  computeNextProExpiryIso,
  hasPaymentMethodConfigured,
  isProviderProActive,
  isValidProPaymentMethod,
  normalizeProBillingSettings,
} from '../shared/proPlan.ts';
import type {
  ProBillingSettings,
  ProPaymentMethod,
  ProUpgradeRequest,
  ProUpgradeStatus,
} from '../shared/types.ts';
import type { AuthedProviderResult } from './clerkAuth.ts';
import { hasStorePermission } from './clerkAuth.ts';
import { mapProviderRow, type ProviderRow } from './db.ts';
import { isValidImageUrlInput } from './media.ts';

export interface PlatformBillingSettingsRow {
  id: string;
  price_egp: number;
  instapay_handle: string;
  vodafone_cash_number: string;
  bankak_account: string;
  bankak_account_name: string;
  payment_notes: string;
  updated_by: string;
  updated_at: string;
}

export interface ProUpgradeRequestRow {
  id: string;
  provider_id: string;
  store_slug: string;
  store_name: string;
  owner_email: string;
  submitted_by_user_id: string;
  submitted_by_email: string;
  plan_tier: string;
  amount_egp: number;
  payment_method: string;
  sender_reference: string;
  receipt_url: string;
  notes: string;
  status: string;
  review_note: string;
  reviewed_by: string;
  reviewed_at: string;
  created_at: string;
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

function mapBillingRow(row: PlatformBillingSettingsRow | null): ProBillingSettings {
  if (!row) return { ...DEFAULT_PRO_BILLING_SETTINGS };
  return {
    priceEgp: Number(row.price_egp) || PRO_PLAN_PRICE_EGP,
    instapayHandle: row.instapay_handle || '',
    vodafoneCashNumber: row.vodafone_cash_number || '',
    bankakAccount: row.bankak_account || '',
    bankakAccountName: row.bankak_account_name || '',
    paymentNotes: row.payment_notes || '',
    updatedBy: row.updated_by || '',
    updatedAt: row.updated_at || '',
  };
}

function normalizeUpgradeStatus(raw: string): ProUpgradeStatus {
  if (raw === 'approved' || raw === 'rejected') return raw;
  return 'pending';
}

function normalizePaymentMethod(raw: string): ProPaymentMethod {
  return isValidProPaymentMethod(raw) ? raw : 'instapay';
}

export function mapProUpgradeRow(row: ProUpgradeRequestRow): ProUpgradeRequest {
  return {
    id: row.id,
    providerId: row.provider_id,
    storeSlug: row.store_slug,
    storeName: row.store_name,
    ownerEmail: row.owner_email || '',
    submittedByEmail: row.submitted_by_email || '',
    planTier: 'pro',
    amountEgp: Number(row.amount_egp) || PRO_PLAN_PRICE_EGP,
    paymentMethod: normalizePaymentMethod(row.payment_method),
    senderReference: row.sender_reference || '',
    receiptUrl: row.receipt_url || '',
    notes: row.notes || '',
    status: normalizeUpgradeStatus(row.status),
    reviewNote: row.review_note || '',
    reviewedBy: row.reviewed_by || '',
    reviewedAt: row.reviewed_at || '',
    createdAt: row.created_at || '',
  };
}

export async function loadProBillingSettings(db: D1Database): Promise<ProBillingSettings> {
  try {
    const row = await db
      .prepare("SELECT * FROM platform_billing_settings WHERE id = 'default' LIMIT 1")
      .first<PlatformBillingSettingsRow>();
    return mapBillingRow(row ?? null);
  } catch {
    return { ...DEFAULT_PRO_BILLING_SETTINGS };
  }
}

export async function loadProUpgradeRequestsForProvider(
  db: D1Database,
  providerId: string,
): Promise<ProUpgradeRequest[]> {
  try {
    const res = await db
      .prepare('SELECT * FROM pro_upgrade_requests WHERE provider_id = ? ORDER BY created_at DESC LIMIT 20')
      .bind(providerId)
      .all<ProUpgradeRequestRow>();
    return (res.results ?? []).map(mapProUpgradeRow);
  } catch {
    return [];
  }
}

export async function loadAllProUpgradeRequests(db: D1Database): Promise<ProUpgradeRequest[]> {
  try {
    const res = await db
      .prepare(
        "SELECT * FROM pro_upgrade_requests ORDER BY CASE WHEN status = 'pending' THEN 0 ELSE 1 END, created_at DESC LIMIT 100",
      )
      .all<ProUpgradeRequestRow>();
    return (res.results ?? []).map(mapProUpgradeRow);
  } catch {
    return [];
  }
}

export async function handleAdminProUpgradeRoutes(
  request: Request,
  db: D1Database,
  auth: AuthedProviderResult,
  providerRow: ProviderRow,
  path: string,
  method: string,
  bumpSyncVersion: (db: D1Database, providerId: string) => Promise<void>,
  nowOverride?: string,
): Promise<Response | null> {
  if (!path.startsWith('/api/admin/pro-upgrade')) return null;

  if (!auth.provider || auth.accessType === 'none') {
    return json({ error: 'Unauthorized' }, 401);
  }
  if (!hasStorePermission(auth, 'manage_settings')) {
    return json({ error: 'Missing permission to manage plan & billing.' }, 403);
  }

  const provider = mapProviderRow(providerRow);
  const nowIso = nowOverride ?? new Date().toISOString();

  if (path === '/api/admin/pro-upgrade' && method === 'GET') {
    const [paymentSettings, requests] = await Promise.all([
      loadProBillingSettings(db),
      loadProUpgradeRequestsForProvider(db, provider.id),
    ]);
    return json({
      planTier: provider.planTier || 'free',
      proExpiresAt: provider.proExpiresAt || '',
      isProActive: isProviderProActive(provider, nowIso),
      priceEgp: paymentSettings.priceEgp || PRO_PLAN_PRICE_EGP,
      paymentSettings,
      requests,
    });
  }

  if (path === '/api/admin/pro-upgrade/submit' && method === 'POST') {
    const body = await readBody(request);
    const paymentMethod = body.paymentMethod;
    if (!isValidProPaymentMethod(paymentMethod)) {
      return json({ error: 'Choose InstaPay, Vodafone Cash, or Bankak.' }, 400);
    }

    const receiptUrl = typeof body.receiptUrl === 'string' ? body.receiptUrl.trim() : '';
    if (!receiptUrl || !isValidImageUrlInput(receiptUrl)) {
      return json({ error: 'Upload a valid payment transfer screenshot before submitting.' }, 400);
    }

    const paymentSettings = await loadProBillingSettings(db);
    if (!hasPaymentMethodConfigured(paymentSettings, paymentMethod)) {
      return json(
        {
          error:
            'This payment method has not been configured yet by Zahya support. Choose an active transfer method.',
        },
        400,
      );
    }

    const senderReference =
      typeof body.senderReference === 'string'
        ? body.senderReference.replace(/[\u0000-\u001F\u007F-\u009F]/g, '').trim().slice(0, 120)
        : '';
    const notes =
      typeof body.notes === 'string'
        ? body.notes.replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/g, '').trim().slice(0, 400)
        : '';

    const amountEgp = paymentSettings.priceEgp || PRO_PLAN_PRICE_EGP;

    // Supersede any older pending receipt so Superadmin reviews only the latest screenshot
    await db
      .prepare(
        "UPDATE pro_upgrade_requests SET status = 'rejected', review_note = 'Replaced by newer receipt submission.' WHERE provider_id = ? AND status = 'pending'",
      )
      .bind(provider.id)
      .run()
      .catch(() => {});

    const id = `pro_${crypto.randomUUID().replace(/-/g, '')}`;
    await db
      .prepare(
        `INSERT INTO pro_upgrade_requests (
          id, provider_id, store_slug, store_name, owner_email, submitted_by_user_id, submitted_by_email,
          plan_tier, amount_egp, payment_method, sender_reference, receipt_url, notes, status,
          review_note, reviewed_by, reviewed_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pro', ?, ?, ?, ?, ?, 'pending', '', '', '', ?)`,
      )
      .bind(
        id,
        provider.id,
        provider.slug,
        provider.name,
        providerRow.email || '',
        auth.clerkUserId || '',
        auth.email || providerRow.email || '',
        amountEgp,
        paymentMethod,
        senderReference,
        receiptUrl,
        notes,
        nowIso,
      )
      .run();

    await bumpSyncVersion(db, provider.id);

    const created = await db
      .prepare('SELECT * FROM pro_upgrade_requests WHERE id = ? LIMIT 1')
      .bind(id)
      .first<ProUpgradeRequestRow>();

    return json(
      {
        ok: true,
        request: created ? mapProUpgradeRow(created) : null,
      },
      201,
    );
  }

  return null;
}

export async function handleSuperadminProRoutes(
  request: Request,
  db: D1Database,
  viewerEmail: string,
  path: string,
  method: string,
  bumpSyncVersion: (db: D1Database, providerId: string) => Promise<void>,
  nowOverride?: string,
): Promise<Response | null> {
  const nowIso = nowOverride ?? new Date().toISOString();

  if (path === '/api/superadmin/billing-settings' && (method === 'PUT' || method === 'PATCH')) {
    const body = await readBody(request);
    const current = await loadProBillingSettings(db);
    const next = normalizeProBillingSettings(body.settings ?? body, current);

    await db
      .prepare(
        `INSERT INTO platform_billing_settings (
          id, price_egp, instapay_handle, vodafone_cash_number, bankak_account, bankak_account_name,
          payment_notes, updated_by, updated_at
        ) VALUES ('default', ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          price_egp = excluded.price_egp,
          instapay_handle = excluded.instapay_handle,
          vodafone_cash_number = excluded.vodafone_cash_number,
          bankak_account = excluded.bankak_account,
          bankak_account_name = excluded.bankak_account_name,
          payment_notes = excluded.payment_notes,
          updated_by = excluded.updated_by,
          updated_at = excluded.updated_at`,
      )
      .bind(
        next.priceEgp,
        next.instapayHandle,
        next.vodafoneCashNumber,
        next.bankakAccount,
        next.bankakAccountName,
        next.paymentNotes,
        viewerEmail,
        nowIso,
      )
      .run();

    const saved = await loadProBillingSettings(db);
    return json({ billingSettings: saved });
  }

  const reviewMatch = /^\/api\/superadmin\/pro-upgrades\/([A-Za-z0-9_-]{4,64})\/review$/.exec(path);
  if (reviewMatch && method === 'POST') {
    const reqId = reviewMatch[1];
    const body = await readBody(request);
    const action = body.action === 'approve' ? 'approve' : body.action === 'reject' ? 'reject' : '';
    if (!action) {
      return json({ error: 'Action must be "approve" or "reject".' }, 400);
    }

    const reqRow = await db
      .prepare('SELECT * FROM pro_upgrade_requests WHERE id = ? LIMIT 1')
      .bind(reqId)
      .first<ProUpgradeRequestRow>();
    if (!reqRow) {
      return json({ error: 'Upgrade request not found.' }, 404);
    }

    const reviewNote =
      typeof body.reviewNote === 'string'
        ? body.reviewNote.replace(/[\u0000-\u001F\u007F-\u009F]/g, '').trim().slice(0, 300)
        : '';

    let nextExpiry = '';
    if (action === 'approve') {
      const storeRow = await db
        .prepare('SELECT * FROM providers WHERE id = ? LIMIT 1')
        .bind(reqRow.provider_id)
        .first<ProviderRow>();
      if (!storeRow) {
        return json({ error: 'Store associated with this receipt no longer exists.' }, 404);
      }
      nextExpiry = computeNextProExpiryIso(storeRow.pro_expires_at, nowIso);
      await db
        .prepare(
          "UPDATE providers SET plan_tier = 'pro', pro_expires_at = ?, sync_version = COALESCE(sync_version, 1) + 1 WHERE id = ?",
        )
        .bind(nextExpiry, storeRow.id)
        .run();
    }

    const nextStatus = action === 'approve' ? 'approved' : 'rejected';
    await db
      .prepare(
        `UPDATE pro_upgrade_requests
         SET status = ?, review_note = ?, reviewed_by = ?, reviewed_at = ?
         WHERE id = ?`,
      )
      .bind(nextStatus, reviewNote, viewerEmail, nowIso, reqRow.id)
      .run();

    await bumpSyncVersion(db, reqRow.provider_id);

    const updated = await db
      .prepare('SELECT * FROM pro_upgrade_requests WHERE id = ? LIMIT 1')
      .bind(reqRow.id)
      .first<ProUpgradeRequestRow>();

    return json({
      ok: true,
      request: updated ? mapProUpgradeRow(updated) : null,
      storePlanTier: action === 'approve' ? 'pro' : 'free',
      proExpiresAt: nextExpiry,
    });
  }

  return null;
}
