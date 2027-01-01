import type { ProBillingSettings, ProPaymentMethod } from './types.ts';

export const PRO_PLAN_PRICE_EGP = 750;
export const PRO_PLAN_DURATION_DAYS = 30;
export const FREE_TRIAL_DAYS = 14;
export const PRO_PAYMENT_METHODS: readonly ProPaymentMethod[] = ['instapay', 'vodafone_cash', 'bankak'];

export const DEFAULT_PRO_BILLING_SETTINGS: ProBillingSettings = {
  priceEgp: PRO_PLAN_PRICE_EGP,
  instapayHandle: '',
  vodafoneCashNumber: '',
  bankakAccount: '',
  bankakAccountName: '',
  paymentNotes: '',
  updatedBy: '',
  updatedAt: '',
};

export function isValidProPaymentMethod(value: unknown): value is ProPaymentMethod {
  return value === 'instapay' || value === 'vodafone_cash' || value === 'bankak';
}

export function isProviderProActive(
  provider: { planTier?: 'free' | 'pro'; proExpiresAt?: string } | null | undefined,
  nowIso: string = new Date().toISOString(),
): boolean {
  if (!provider || provider.planTier !== 'pro') return false;
  const exp = (provider.proExpiresAt || '').trim();
  if (!exp) return true;
  const expMs = Date.parse(exp);
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(expMs)) return true;
  return expMs > (Number.isFinite(nowMs) ? nowMs : Date.now());
}

export function computeNextProExpiryIso(
  currentExpiryIso?: string,
  nowIso: string = new Date().toISOString(),
  durationDays: number = PRO_PLAN_DURATION_DAYS,
): string {
  const nowMs = Date.parse(nowIso);
  const safeNowMs = Number.isFinite(nowMs) ? nowMs : Date.now();
  const curMs = currentExpiryIso ? Date.parse(currentExpiryIso) : Number.NaN;
  const baseMs = Number.isFinite(curMs) && curMs > safeNowMs ? curMs : safeNowMs;
  const nextMs = baseMs + Math.max(1, Math.round(durationDays)) * 24 * 60 * 60 * 1000;
  return new Date(nextMs).toISOString();
}

function cleanText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/g, '').trim().slice(0, maxLen);
}

export function normalizeProBillingSettings(
  raw: unknown,
  fallback: ProBillingSettings = DEFAULT_PRO_BILLING_SETTINGS,
): ProBillingSettings {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const rawPrice = Number(input.priceEgp);
  const priceEgp =
    Number.isFinite(rawPrice) && rawPrice > 0 ? Math.min(100_000, Math.round(rawPrice)) : fallback.priceEgp || PRO_PLAN_PRICE_EGP;

  return {
    priceEgp,
    instapayHandle:
      input.instapayHandle !== undefined ? cleanText(input.instapayHandle, 100) : fallback.instapayHandle,
    vodafoneCashNumber:
      input.vodafoneCashNumber !== undefined
        ? cleanText(input.vodafoneCashNumber, 40)
        : fallback.vodafoneCashNumber,
    bankakAccount:
      input.bankakAccount !== undefined ? cleanText(input.bankakAccount, 80) : fallback.bankakAccount,
    bankakAccountName:
      input.bankakAccountName !== undefined
        ? cleanText(input.bankakAccountName, 80)
        : fallback.bankakAccountName,
    paymentNotes:
      input.paymentNotes !== undefined ? cleanText(input.paymentNotes, 350) : fallback.paymentNotes,
    updatedBy: fallback.updatedBy || '',
    updatedAt: fallback.updatedAt || '',
  };
}

export function hasPaymentMethodConfigured(
  settings: ProBillingSettings,
  method: ProPaymentMethod,
): boolean {
  if (method === 'instapay') return Boolean(settings.instapayHandle.trim());
  if (method === 'vodafone_cash') return Boolean(settings.vodafoneCashNumber.trim());
  return Boolean(settings.bankakAccount.trim());
}

export function proPaymentMethodLabel(method: ProPaymentMethod): string {
  if (method === 'instapay') return 'InstaPay';
  if (method === 'vodafone_cash') return 'Vodafone Cash';
  return 'Bankak';
}
