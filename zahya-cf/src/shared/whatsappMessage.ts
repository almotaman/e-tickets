import { formatCurrency, parseCurrencyMode } from './pricing.ts';
import type { Booking, CurrencyCode, Provider } from './types.ts';

export function normalizeWhatsappDigits(value: string): string {
  let digits = value.replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.startsWith('2490')) digits = `249${digits.slice(4)}`;
  if (digits.startsWith('2001')) digits = `20${digits.slice(3)}`;
  if (digits.startsWith('0')) {
    if (digits.startsWith('09')) return `249${digits.slice(1)}`;
    if (digits.startsWith('01')) return `20${digits.slice(1)}`;
  }
  return digits;
}

export function bookingWhatsAppUrl(phoneNumber: string, message: string): string {
  const clean = normalizeWhatsappDigits(phoneNumber);
  return clean
    ? `https://wa.me/${clean}?text=${encodeURIComponent(message)}`
    : `https://wa.me/?text=${encodeURIComponent(message)}`;
}

export function buildBookingWhatsAppMessage(
  booking: Pick<
    Booking,
    | 'clientName'
    | 'bookingDate'
    | 'startTime'
    | 'endTime'
    | 'totalPrice'
    | 'depositRequired'
    | 'currency'
    | 'bookingStatus'
    | 'depositStatus'
    | 'locationMode'
    | 'clientAddress'
    | 'branchName'
    | 'branchAddress'
  >,
  serviceTitle: string,
  provider: Pick<
    Provider,
    'name' | 'studioAddress' | 'instapayHandle' | 'vodafoneCashNumber' | 'bankakAccount' | 'currencyMode'
  >,
  direction: 'clientToProvider' | 'providerToClient' = 'providerToClient',
): string {
  const currency: CurrencyCode =
    booking.currency || parseCurrencyMode(provider.currencyMode, ['EGP'])[0] || 'EGP';
  const dateTime = `${booking.bookingDate} (${booking.startTime}–${booking.endTime})`;

  if (booking.bookingStatus === 'cancelled') {
    if (direction === 'clientToProvider') {
      return [
        `أهلاً ${provider.name}، ألغيت حجزي لـ ${serviceTitle} يوم ${dateTime}. ممكن نتواصل لتعديل الموعد أو إعادة التفعيل؟`,
        '',
        `Hi ${provider.name}, my booking for ${serviceTitle} on ${dateTime} was cancelled. Can we reschedule or reactivate it?`,
      ].join('\n');
    }
    return [
      `أهلاً ${booking.clientName}! شفنا إنك ألغيت حجز ${serviceTitle} يوم ${dateTime} في ${provider.name}.`,
      'لو حابب نرجّع الحجز أو نغير الموعد لوقت يناسبك، ابعتلنا هنا وهنفعلهولك فوراً!',
      '',
      `Hi ${booking.clientName}! We noticed your booking for ${serviceTitle} on ${dateTime} at ${provider.name} was cancelled.`,
      'Reply here if you would like us to reactivate it or move it to a better time!',
    ].join('\n');
  }

  if (booking.bookingStatus === 'confirmed') {
    const studioLocText = booking.branchName
      ? booking.branchAddress
        ? `${booking.branchName} — ${booking.branchAddress}`
        : booking.branchName
      : provider.studioAddress;
    const arLocation =
      booking.locationMode === 'home'
        ? `في موقعك${booking.clientAddress ? ` (${booking.clientAddress})` : ''}`
        : `في ${direction === 'clientToProvider' ? 'الفرع' : 'فرعنا'}${studioLocText ? ` (${studioLocText})` : ''}`;
    const enLocation =
      booking.locationMode === 'home'
        ? `at your location${booking.clientAddress ? ` (${booking.clientAddress})` : ''}`
        : `at ${direction === 'clientToProvider' ? 'your studio' : 'our studio'}${studioLocText ? ` (${studioLocText})` : ''}`;
    const balance = formatCurrency(Math.max(0, booking.totalPrice - booking.depositRequired), currency);

    if (direction === 'clientToProvider') {
      return [
        `أهلاً ${provider.name}! شكراً على تأكيد حجزي لـ ${serviceTitle} يوم ${dateTime} ${arLocation}.`,
        `المتبقي عند الحضور: ${balance}.`,
        '',
        `Hi ${provider.name}! Thanks for confirming ${serviceTitle} on ${dateTime} ${enLocation}. Balance due: ${balance}.`,
      ].join('\n');
    }

    return [
      `أهلاً ${booking.clientName}! 🎉 تم تأكيد حجزك في ${provider.name}`,
      `الخدمة: ${serviceTitle}`,
      `الموعد: ${dateTime}`,
      `المكان: ${arLocation}`,
      `المتبقي عند الحضور: ${balance}`,
      '',
      `Hi ${booking.clientName}! 🎉 Your booking at ${provider.name} is confirmed for ${serviceTitle} on ${dateTime} ${enLocation}. Balance due: ${balance}.`,
    ].join('\n');
  }

  if (booking.depositStatus === 'pending_review') {
    if (direction === 'clientToProvider') {
      return [
        `أهلاً ${provider.name}! طلبت حجز لـ ${serviceTitle} يوم ${dateTime} ورفعت صورة الإيصال.`,
        'يا ريت تأكدولي الموعد أول ما تراجعوه.',
        '',
        `Hi ${provider.name}! I booked ${serviceTitle} for ${dateTime} and attached the receipt photo. Please let me know once confirmed.`,
      ].join('\n');
    }
    return [
      `أهلاً ${booking.clientName}! وصلنا طلب حجزك وإيصال الدفع لـ ${serviceTitle} يوم ${dateTime}.`,
      'بنراجع الإيصال دلوقتي وهنأكدلك الحجز قريب!',
      '',
      `Hi ${booking.clientName}! We got your booking & receipt for ${serviceTitle} on ${dateTime}. Checking it now!`,
    ].join('\n');
  }

  const methods = [
    provider.instapayHandle.trim() ? `• InstaPay: ${provider.instapayHandle.trim()}` : '',
    provider.vodafoneCashNumber.trim() ? `• Vodafone Cash: ${provider.vodafoneCashNumber.trim()}` : '',
    provider.bankakAccount.trim() ? `• Bankak: ${provider.bankakAccount.trim()}` : '',
  ].filter(Boolean);
  const paymentBlock = methods.length ? `\n\nتقدر تحول هنا / Pay using:\n${methods.join('\n')}` : '';
  const depText = formatCurrency(booking.depositRequired, currency);

  if (direction === 'clientToProvider') {
    return [
      `أهلاً ${provider.name}! طلبت حجز لـ ${serviceTitle} يوم ${dateTime}.`,
      `العربون المطلوب لتثبيت الموعد: ${depText}.${paymentBlock}`,
      '',
      `Hi ${provider.name}! I booked ${serviceTitle} on ${dateTime}. Deposit needed: ${depText}.`,
    ].join('\n');
  }

  return [
    `أهلاً ${booking.clientName}! وصلنا طلب حجزك لـ ${serviceTitle} يوم ${dateTime}.`,
    `لتأكيد الموعد، حول العربون: ${depText} وابعتلنا صورة الإيصال.${paymentBlock}`,
    '',
    `Hi ${booking.clientName}! We got your booking request for ${serviceTitle} on ${dateTime}. Please send ${depText} deposit and share the receipt photo to lock your spot.`,
  ].join('\n');
}
