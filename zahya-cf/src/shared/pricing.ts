import type { Booking, CurrencyCode, CurrencyMode, Provider, Service, TimeSlotOption } from './types.ts';

export const MAX_BOOKING_SERVICES = 10;

export interface CurrencyCatalogItem {
  code: string;
  nameEn: string;
  nameAr: string;
}

export const WORLD_CURRENCIES: readonly CurrencyCatalogItem[] = [
  { code: 'EGP', nameEn: 'Egyptian Pound', nameAr: 'جنيه مصري' },
  { code: 'SDG', nameEn: 'Sudanese Pound', nameAr: 'جنيه سوداني' },
  { code: 'USD', nameEn: 'US Dollar', nameAr: 'دولار أمريكي' },
  { code: 'SAR', nameEn: 'Saudi Riyal', nameAr: 'ريال سعودي' },
  { code: 'AED', nameEn: 'UAE Dirham', nameAr: 'درهم إماراتي' },
  { code: 'EUR', nameEn: 'Euro', nameAr: 'يورو' },
  { code: 'GBP', nameEn: 'British Pound', nameAr: 'جنيه إسترليني' },
  { code: 'QAR', nameEn: 'Qatari Riyal', nameAr: 'ريال قطري' },
  { code: 'KWD', nameEn: 'Kuwaiti Dinar', nameAr: 'دينار كويتي' },
  { code: 'BHD', nameEn: 'Bahraini Dinar', nameAr: 'دينار بحريني' },
  { code: 'OMR', nameEn: 'Omani Rial', nameAr: 'ريال عُماني' },
  { code: 'JOD', nameEn: 'Jordanian Dinar', nameAr: 'دينار أردني' },
  { code: 'TRY', nameEn: 'Turkish Lira', nameAr: 'ليرة تركية' },
  { code: 'MAD', nameEn: 'Moroccan Dirham', nameAr: 'درهم مغربي' },
  { code: 'TND', nameEn: 'Tunisian Dinar', nameAr: 'دينار تونسي' },
  { code: 'LYD', nameEn: 'Libyan Dinar', nameAr: 'دينار ليبي' },
  { code: 'DZD', nameEn: 'Algerian Dinar', nameAr: 'دينار جزائري' },
  { code: 'LBP', nameEn: 'Lebanese Pound', nameAr: 'ليرة لبنانية' },
  { code: 'IQD', nameEn: 'Iraqi Dinar', nameAr: 'دينار عراقي' },
  { code: 'SSP', nameEn: 'South Sudanese Pound', nameAr: 'جنيه جنوب سوداني' },
  { code: 'ETB', nameEn: 'Ethiopian Birr', nameAr: 'بير إثيوبي' },
  { code: 'KES', nameEn: 'Kenyan Shilling', nameAr: 'شلن كيني' },
  { code: 'NGN', nameEn: 'Nigerian Naira', nameAr: 'نايرا نيجيري' },
  { code: 'ZAR', nameEn: 'South African Rand', nameAr: 'راند جنوب أفريقي' },
  { code: 'CAD', nameEn: 'Canadian Dollar', nameAr: 'دولار كندي' },
  { code: 'AUD', nameEn: 'Australian Dollar', nameAr: 'دولار أسترالي' },
  { code: 'CHF', nameEn: 'Swiss Franc', nameAr: 'فرنك سويسري' },
  { code: 'INR', nameEn: 'Indian Rupee', nameAr: 'روبية هندية' },
  { code: 'PKR', nameEn: 'Pakistani Rupee', nameAr: 'روبية باكستانية' },
  { code: 'MYR', nameEn: 'Malaysian Ringgit', nameAr: 'رينغيت ماليزي' },
  { code: 'IDR', nameEn: 'Indonesian Rupiah', nameAr: 'روبية إندونيسية' },
  { code: 'JPY', nameEn: 'Japanese Yen', nameAr: 'ين ياباني' },
  { code: 'CNY', nameEn: 'Chinese Yuan', nameAr: 'يوان صيني' },
] as const;

export function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function cleanCurrencyCode(value: unknown, fallback = ''): string {
  const stripped = String(value ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/[\u0000-\u001F\u007F-\u009F{}<>,'"`\\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!stripped) return fallback;
  const asciiOnly = /^[A-Za-z0-9 .\-]+$/.test(stripped);
  const normalized = (asciiOnly ? stripped.toUpperCase() : stripped).slice(0, 12).trim();
  if (!normalized) return fallback;
  return normalized;
}

export function parseCurrencyMode(
  value: unknown,
  fallback: readonly CurrencyCode[] = ['EGP'],
): CurrencyCode[] {
  const rawTokens: string[] = Array.isArray(value)
    ? value.map((v) => String(v ?? ''))
    : String(value ?? '').split(/[,/|+\n]+/);

  const seen = new Set<string>();
  const out: CurrencyCode[] = [];
  const pushCode = (code: string) => {
    const clean = cleanCurrencyCode(code);
    if (!clean) return;
    if (clean.toUpperCase() === 'BOTH') {
      pushCode('EGP');
      pushCode('SDG');
      return;
    }
    if (seen.has(clean)) return;
    seen.add(clean);
    out.push(clean);
  };

  for (const tok of rawTokens) {
    pushCode(tok);
    if (out.length >= 16) break;
  }

  if (out.length > 0) return out;
  const cleanFallback = fallback.map((c) => cleanCurrencyCode(c)).filter(Boolean);
  return cleanFallback.length > 0 ? cleanFallback : ['EGP'];
}

export function serializeCurrencyMode(
  codes: readonly unknown[],
  fallback: CurrencyMode = 'EGP',
): CurrencyMode {
  const parsed = parseCurrencyMode(Array.isArray(codes) ? [...codes] : String(codes ?? ''), []);
  if (parsed.length === 0) return fallback;
  if (parsed.length === 1) return parsed[0];
  if (parsed.length === 2 && parsed[0] === 'EGP' && parsed[1] === 'SDG') return 'BOTH';
  return parsed.join(',');
}

export function normalizeCurrencyModeInput(
  value: unknown,
  fallback: CurrencyMode = 'EGP',
): CurrencyMode {
  if (Array.isArray(value)) {
    return serializeCurrencyMode(value, fallback);
  }
  const raw = String(value ?? '').trim();
  if (!raw) return fallback;
  return serializeCurrencyMode(parseCurrencyMode(raw, []), fallback);
}

export function formatCurrencyModeLabel(mode: string): string {
  return parseCurrencyMode(mode, ['EGP']).join(' / ');
}

export function normalizeServicePricesInput(input: {
  prices?: unknown;
  priceEgp?: unknown;
  priceSdg?: unknown;
  existing?: Record<string, number>;
}): { prices: Record<string, number>; priceEgp: number; priceSdg: number } {
  const prices: Record<string, number> = {};
  if (input.existing && typeof input.existing === 'object') {
    for (const [rawKey, rawVal] of Object.entries(input.existing)) {
      const code = cleanCurrencyCode(rawKey);
      const num = Number(rawVal);
      if (code && Number.isFinite(num) && num >= 0) {
        prices[code] = roundMoney(num);
      }
    }
  }
  if (input.prices && typeof input.prices === 'object' && !Array.isArray(input.prices)) {
    for (const [rawKey, rawVal] of Object.entries(input.prices as Record<string, unknown>)) {
      const code = cleanCurrencyCode(rawKey);
      const num = Number(rawVal);
      if (code && Number.isFinite(num) && num >= 0) {
        prices[code] = roundMoney(num);
      }
    }
  }
  if (input.priceEgp !== undefined) {
    const egp = roundMoney(Math.max(0, Number(input.priceEgp) || 0));
    prices.EGP = egp;
  }
  if (input.priceSdg !== undefined) {
    const sdg = roundMoney(Math.max(0, Number(input.priceSdg) || 0));
    prices.SDG = sdg;
  }
  const priceEgp = roundMoney(Math.max(0, prices.EGP ?? 0));
  const priceSdg = roundMoney(Math.max(0, prices.SDG ?? 0));
  return { prices, priceEgp, priceSdg };
}

export function getServicePriceForCurrency(
  service: Pick<Service, 'priceEgp' | 'priceSdg' | 'prices'>,
  currency: CurrencyCode,
): number {
  const code = cleanCurrencyCode(currency);
  if (!code) return 0;
  if (service.prices && Object.prototype.hasOwnProperty.call(service.prices, code)) {
    return Math.max(0, Number(service.prices[code]) || 0);
  }
  if (code === 'EGP') return Math.max(0, Number(service.priceEgp) || 0);
  if (code === 'SDG') return Math.max(0, Number(service.priceSdg) || 0);
  return 0;
}

export function formatCurrency(amount: number, currency: CurrencyCode): string {
  const safe = Number.isFinite(amount) ? roundMoney(amount) : 0;
  const code = cleanCurrencyCode(currency, 'EGP');
  return `${new Intl.NumberFormat('en').format(safe)} ${code}`;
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
  service: Pick<Service, 'currencyMode' | 'priceEgp' | 'priceSdg' | 'prices'>,
): Array<{ currency: CurrencyCode; amount: number }> {
  const providerCurrencies = parseCurrencyMode(provider.currencyMode, ['EGP']);
  const rawSvcMode = (service.currencyMode || '').trim() || provider.currencyMode || 'EGP';
  const svcCurrencies = parseCurrencyMode(rawSvcMode, providerCurrencies);

  if (rawSvcMode.toUpperCase() === 'BOTH') {
    const overlap = svcCurrencies.filter((c) => providerCurrencies.includes(c));
    if (providerCurrencies.length === 1 && overlap.length === 1) {
      const code = overlap[0];
      return [{ currency: code, amount: getServicePriceForCurrency(service, code) }];
    }
    const targets = overlap.length > 0 ? overlap : svcCurrencies;
    const positive = targets
      .map((c) => ({ currency: c, amount: getServicePriceForCurrency(service, c) }))
      .filter((l) => l.amount > 0);
    if (positive.length > 0) return positive;
    return [{ currency: targets[0] || 'EGP', amount: getServicePriceForCurrency(service, targets[0] || 'EGP') }];
  }

  if (svcCurrencies.length > 1) {
    const lines = svcCurrencies.map((c) => ({
      currency: c,
      amount: getServicePriceForCurrency(service, c),
    }));
    const positive = lines.filter((l) => l.amount > 0);
    return positive.length > 0 ? positive : [lines[0]];
  }

  const singleCode = svcCurrencies[0] || providerCurrencies[0] || 'EGP';
  return [{ currency: singleCode, amount: getServicePriceForCurrency(service, singleCode) }];
}

export function resolveDepositForService(
  provider: Pick<Provider, 'depositPercent' | 'currencyMode'>,
  service: Pick<Service, 'currencyMode' | 'priceEgp' | 'priceSdg' | 'prices' | 'depositAmount'>,
  priceInCurrency: number,
  currency: CurrencyCode,
): number {
  const safePrice = Math.max(0, Number.isFinite(priceInCurrency) ? priceInCurrency : 0);
  const configuredDeposit = Math.max(0, Number(service.depositAmount) || 0);

  let rawDeposit = 0;
  if (configuredDeposit > 0) {
    const lines = getServicePriceLines(provider, service);
    const baseLine = lines[0];
    if (baseLine && baseLine.currency !== currency && baseLine.amount > 0 && lines.length > 1) {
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
  const candidateSet = new Set<CurrencyCode>(parseCurrencyMode(provider.currencyMode, []));
  for (const svc of selectedServices) {
    for (const line of getServicePriceLines(provider, svc)) {
      candidateSet.add(line.currency);
    }
  }
  const candidates = [...candidateSet];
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
