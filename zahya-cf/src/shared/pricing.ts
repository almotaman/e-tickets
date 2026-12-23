import type { Booking, CurrencyCode, Provider, Service, TimeSlotOption } from './types.ts';

export const MAX_BOOKING_SERVICES = 10;

export function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function formatCurrency(amount: number, currency: CurrencyCode): string {
  const safe = Number.isFinite(amount) ? roundMoney(amount) : 0;
  return `${new Intl.NumberFormat('en').format(safe)} ${currency}`;
}

export function formatDurationLabel(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes));
  if (safe < 60) return `${safe}m`;
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

export function getServicePriceLines(
  provider: Pick<Provider, 'currencyMode'>,
  service: Pick<Service, 'currencyMode' | 'priceEgp' | 'priceSdg'>,
): Array<{ currency: CurrencyCode; amount: number }> {
  const svcMode = service.currencyMode || provider.currencyMode || 'EGP';
  const egp = Math.max(0, Number(service.priceEgp) || 0);
  const sdg = Math.max(0, Number(service.priceSdg) || 0);

  if (svcMode === 'BOTH') {
    if (provider.currencyMode === 'EGP') return [{ currency: 'EGP', amount: egp }];
    if (provider.currencyMode === 'SDG') return [{ currency: 'SDG', amount: sdg }];
    const out: Array<{ currency: CurrencyCode; amount: number }> = [];
    if (egp > 0 || sdg === 0) out.push({ currency: 'EGP', amount: egp });
    if (sdg > 0 || egp === 0) out.push({ currency: 'SDG', amount: sdg });
    return out;
  }

  if (svcMode === 'EGP') return [{ currency: 'EGP', amount: egp }];
  return [{ currency: 'SDG', amount: sdg }];
}

export function resolveDepositForService(
  provider: Pick<Provider, 'depositPercent' | 'currencyMode'>,
  service: Pick<Service, 'currencyMode' | 'priceEgp' | 'priceSdg' | 'depositAmount'>,
  priceInCurrency: number,
  currency: CurrencyCode,
): number {
  const safePrice = Math.max(0, Number.isFinite(priceInCurrency) ? priceInCurrency : 0);
  const configuredDeposit = Math.max(0, Number(service.depositAmount) || 0);

  let rawDeposit = 0;
  if (configuredDeposit > 0) {
    const lines = getServicePriceLines(provider, service);
    const baseLine = lines[0];
    if (baseLine && baseLine.currency !== currency && baseLine.amount > 0 && service.currencyMode === 'BOTH') {
      rawDeposit = (configuredDeposit / baseLine.amount) * safePrice;
    } else {
      rawDeposit = configuredDeposit;
    }
  } else {
    const pct = Math.max(0, Math.min(100, Number(provider.depositPercent) || 0));
    rawDeposit = safePrice * (pct / 100);
  }

  return roundMoney(Math.min(safePrice, Math.max(0, rawDeposit)));
}

export interface QuoteCurrencyLine {
  currency: CurrencyCode;
  totalPrice: number;
  depositRequired: number;
  balanceDue: number;
}

export function resolveAvailableCurrencyLines(
  provider: Pick<Provider, 'currencyMode' | 'depositPercent'>,
  selectedServices: Service[],
): QuoteCurrencyLine[] {
  if (selectedServices.length === 0) return [];
  const candidates: CurrencyCode[] = ['EGP', 'SDG'];
  const result: QuoteCurrencyLine[] = [];

  for (const currency of candidates) {
    let allSupport = true;
    let total = 0;
    let deposit = 0;
    for (const svc of selectedServices) {
      const line = getServicePriceLines(provider, svc).find((l) => l.currency === currency);
      if (!line) {
        allSupport = false;
        break;
      }
      total += line.amount;
      deposit += resolveDepositForService(provider, svc, line.amount, currency);
    }
    if (allSupport) {
      const roundedTotal = roundMoney(total);
      const roundedDeposit = roundMoney(Math.min(roundedTotal, deposit));
      result.push({
        currency,
        totalPrice: roundedTotal,
        depositRequired: roundedDeposit,
        balanceDue: roundMoney(Math.max(0, roundedTotal - roundedDeposit)),
      });
    }
  }

  return result;
}

export function computeMultiServiceQuote(
  provider: Pick<Provider, 'currencyMode' | 'depositPercent'>,
  selectedServices: Service[],
  preferredCurrency?: CurrencyCode,
) {
  if (selectedServices.length === 0) {
    throw new Error('Choose at least one active service.');
  }
  const lines = resolveAvailableCurrencyLines(provider, selectedServices);
  if (lines.length === 0) {
    throw new Error('Selected services use incompatible currencies and cannot be booked together.');
  }

  const picked = preferredCurrency
    ? lines.find((l) => l.currency === preferredCurrency)
    : lines[0];
  if (!picked) {
    throw new Error('Choose a currency offered for the selected services.');
  }

  const totalDurationMinutes = selectedServices.reduce(
    (sum, s) => sum + Math.max(15, Number(s.durationMinutes) || 60),
    0,
  );
  const combinedBufferMinutes = selectedServices.reduce(
    (maxBuf, s) => Math.max(maxBuf, Math.max(0, Number(s.bufferMinutes) || 0)),
    0,
  );

  return {
    currency: picked.currency,
    totalPrice: picked.totalPrice,
    depositRequired: picked.depositRequired,
    balanceDue: picked.balanceDue,
    totalDurationMinutes,
    combinedBufferMinutes,
    titlesSummary: selectedServices.map((s) => s.title).join(' + '),
  };
}

export function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

export function toHHMM(totalMins: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(totalMins)));
  const h = String(Math.floor(clamped / 60)).padStart(2, '0');
  const m = String(clamped % 60).padStart(2, '0');
  return `${h}:${m}`;
}

export function isWorkingDayOpen(workingDays: string[], ymd: string): boolean {
  if (!Array.isArray(workingDays) || workingDays.length === 0) return true;
  const [y, m, d] = ymd.split('-').map(Number);
  const dayNames = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const idx = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const full = dayNames[idx];
  const short = full.slice(0, 3);
  return workingDays.some((item) => {
    const clean = String(item).trim().toLowerCase();
    return clean === full || clean === short || clean === String(idx);
  });
}

export function generateAvailableSlots(input: {
  bookingDate: string;
  openHour: number;
  closeHour: number;
  workingDays: string[];
  durationMinutes: number;
  bufferMinutes: number;
  existingBookings: Array<
    Pick<Booking, 'startTime' | 'endTime' | 'bookingStatus'> & { staffMemberId?: string }
  >;
  eligibleStaffIds?: string[];
  requestedStaffId?: string;
  nowCairoDate?: string;
  nowCairoMinutes?: number;
}): TimeSlotOption[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.bookingDate)) return [];
  if (!isWorkingDayOpen(input.workingDays, input.bookingDate)) return [];

  const openMin = Math.max(0, Math.min(23, Number(input.openHour) || 10)) * 60;
  const closeMin = Math.max(openMin + 30, Math.min(24 * 60, (Number(input.closeHour) || 22) * 60));
  const duration = Math.max(15, Number(input.durationMinutes) || 60);
  const buffer = Math.max(0, Number(input.bufferMinutes) || 0);
  const staffPool = input.eligibleStaffIds ?? [];
  const hasMultiStaffPool = staffPool.length > 0;
  const preferredStaffId =
    input.requestedStaffId && input.requestedStaffId !== 'any' ? input.requestedStaffId : '';

  const activeBookings = input.existingBookings
    .filter((b) => b.bookingStatus !== 'cancelled' && b.bookingStatus !== 'completed')
    .map((b) => ({
      start: toMinutes(b.startTime),
      end: toMinutes(b.endTime) + buffer,
      staffMemberId: b.staffMemberId || '',
    }));

  const isToday = input.nowCairoDate === input.bookingDate;
  const cutoffMin = isToday ? (input.nowCairoMinutes ?? 0) + 15 : -1;

  const slots: TimeSlotOption[] = [];
  for (let start = openMin; start + duration <= closeMin; start += 30) {
    const end = start + duration;
    const bufferedEnd = end + buffer;
    const inPast = isToday && start < cutoffMin;

    let slotFree = false;
    if (!inPast) {
      const overlapping = activeBookings.filter((r) => start < r.end && bufferedEnd > r.start);
      if (!hasMultiStaffPool) {
        slotFree = overlapping.length === 0;
      } else if (preferredStaffId) {
        if (!staffPool.includes(preferredStaffId)) {
          slotFree = false;
        } else {
          const overlapsForStaff = overlapping.some(
            (b) => b.staffMemberId === preferredStaffId || (!b.staffMemberId && staffPool.length === 1),
          );
          slotFree = !overlapsForStaff;
        }
      } else {
        const busyStaffSet = new Set(
          overlapping.map((b) => b.staffMemberId).filter((id) => id && staffPool.includes(id)),
        );
        const unassignedCount = overlapping.filter((b) => !b.staffMemberId).length;
        const freeStaffCount = staffPool.filter((id) => !busyStaffSet.has(id)).length;
        slotFree = freeStaffCount - unassignedCount > 0;
      }
    }

    slots.push({
      startTime: toHHMM(start),
      endTime: toHHMM(end),
      available: slotFree,
    });
  }
  return slots;
}
