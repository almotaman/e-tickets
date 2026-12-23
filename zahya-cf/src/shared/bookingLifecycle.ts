export const CANCELLED_RETENTION_HOURS = 48;
export const CANCELLED_RETENTION_MS = CANCELLED_RETENTION_HOURS * 60 * 60 * 1000;

export interface CancellationReasonOption {
  id: string;
  en: string;
  ar: string;
}

export const CANCELLATION_REASON_CHIPS: ReadonlyArray<CancellationReasonOption> = [
  { id: 'schedule', en: 'Schedule changed', ar: 'تغير في مواعيدي' },
  { id: 'wrong_time', en: 'Need another time / date', ar: 'أحتاج موعداً آخر' },
  { id: 'wrong_service', en: 'Booked wrong service', ar: 'اخترت خدمة مختلفة' },
  { id: 'price_deposit', en: 'Price or deposit question', ar: 'استفسار عن السعر أو العربون' },
];

export function getCancelledCutoffIso(nowMs: number = Date.now()): string {
  return new Date(nowMs - CANCELLED_RETENTION_MS).toISOString();
}

export function getCancelledExpiresAtMs(cancelledAt?: string): number | null {
  if (!cancelledAt) return null;
  const parsed = Date.parse(cancelledAt);
  if (!Number.isFinite(parsed)) return null;
  return parsed + CANCELLED_RETENTION_MS;
}

export function isCancelledExpired(cancelledAt?: string, nowMs: number = Date.now()): boolean {
  const expiresAt = getCancelledExpiresAtMs(cancelledAt);
  if (expiresAt === null) return false;
  return nowMs >= expiresAt;
}

export function formatCancelledRemaining(cancelledAt?: string, nowMs: number = Date.now()): string {
  const expiresAt = getCancelledExpiresAtMs(cancelledAt);
  if (expiresAt === null) return '';
  const remainingMs = Math.max(0, expiresAt - nowMs);
  if (remainingMs <= 60_000) return 'Deleting soon';
  const totalHours = Math.ceil(remainingMs / (60 * 60 * 1000));
  if (totalHours >= 24) {
    const days = Math.floor(totalHours / 24);
    const hours = totalHours % 24;
    return hours > 0 ? `Deletes in ${days}d ${hours}h` : `Deletes in ${days}d`;
  }
  return `Deletes in ${totalHours}h`;
}

export function canClientCancelBookingStatus(status: string): boolean {
  return status === 'pending' || status === 'confirmed';
}
