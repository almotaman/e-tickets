export interface InputRequirementItem {
  id: string;
  label: string;
  met: boolean;
}

export interface SwipeRevealState {
  offsetPx: number;
  revealProgress: number;
  shouldSnapOpen: boolean;
  shouldTrigger: boolean;
}

export interface HoldProgressState {
  progress: number;
  remainingSecondsLabel: string;
  completed: boolean;
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

/**
 * 02 Progress indicators: returns clamped 0..1 connector fill ratio
 * between step nodes (0 on first step, 1 on final step).
 */
export function computeStepFillRatio(totalSteps: number, activeIndex: number): number {
  if (!Number.isFinite(totalSteps) || totalSteps <= 1) return 1;
  const maxIdx = totalSteps - 1;
  const clamped = Math.max(0, Math.min(maxIdx, Number.isFinite(activeIndex) ? activeIndex : 0));
  return clamped / maxIdx;
}

/**
 * 05 Elastic overscroll: smooth hyperbolic-tangent rubber-band curve.
 * Responds softly near boundaries and asymptotes cleanly at maxOffsetPx.
 */
export function computeRubberBandOffset(
  rawDelta: number,
  maxOffsetPx = 26,
  resistance = 140,
): number {
  if (!Number.isFinite(rawDelta) || rawDelta === 0) return 0;
  const safeMax = Math.max(1, maxOffsetPx);
  const safeRes = Math.max(1, resistance);
  return Math.sign(rawDelta) * safeMax * Math.tanh(Math.abs(rawDelta) / safeRes);
}

/**
 * 06 Swipe actions: progressively maps horizontal drag distance into
 * row offset, 0..1 reveal progress, snap-open threshold, and full-trigger threshold.
 * Supports both LTR (swipe left -> dx < 0) and RTL (swipe right -> dx > 0).
 */
export function computeSwipeRevealState(
  dx: number,
  isRtl: boolean,
  actionWidthPx = 88,
): SwipeRevealState {
  const safeWidth = Math.max(48, actionWidthPx);
  const towardAction = isRtl ? dx : -dx;
  if (!Number.isFinite(towardAction) || towardAction <= 0) {
    return {
      offsetPx: 0,
      revealProgress: 0,
      shouldSnapOpen: false,
      shouldTrigger: false,
    };
  }
  const damped =
    towardAction <= safeWidth
      ? towardAction
      : safeWidth + computeRubberBandOffset(towardAction - safeWidth, 34, 90);
  return {
    offsetPx: isRtl ? damped : -damped,
    revealProgress: clamp01(towardAction / safeWidth),
    shouldSnapOpen: towardAction >= safeWidth * 0.65,
    shouldTrigger: towardAction >= safeWidth * 1.55,
  };
}

/**
 * 07 Hold to confirm: computes 0..1 progress, countdown label, and completion flag
 * for press-and-hold destructive confirmations (default 1.2s).
 */
export function computeHoldProgress(
  elapsedMs: number,
  durationMs = 1200,
): HoldProgressState {
  const safeDuration = Math.max(100, durationMs);
  const safeElapsed = Math.max(0, Number.isFinite(elapsedMs) ? elapsedMs : 0);
  const progress = clamp01(safeElapsed / safeDuration);
  const remainingSec = Math.max(0, (safeDuration - safeElapsed) / 1000);
  return {
    progress,
    remainingSecondsLabel: `${remainingSec.toFixed(1)}s`,
    completed: safeElapsed >= safeDuration,
  };
}

/**
 * 04 Input feedback: real-time booking Step 2 readiness checklist.
 */
export function evaluateBookingInputRequirements(input: {
  clientName: string;
  clientWhatsapp: string;
  locationMode: 'studio' | 'home';
  clientAddress: string;
  receiptRequired: boolean;
  hasReceipt: boolean;
  lang?: 'en' | 'ar';
}): InputRequirementItem[] {
  const isAr = input.lang === 'ar';
  const digits = input.clientWhatsapp.replace(/\D/g, '');
  const items: InputRequirementItem[] = [
    {
      id: 'name',
      label: isAr ? 'الاسم (حرفان+)' : 'Name (2+ chars)',
      met: input.clientName.trim().length >= 2,
    },
    {
      id: 'whatsapp',
      label: isAr ? 'رقم واتساب صحيح' : 'WhatsApp (8+ digits)',
      met: digits.length >= 8,
    },
  ];
  if (input.locationMode === 'home') {
    items.push({
      id: 'address',
      label: isAr ? 'عنوان الزيارة' : 'Home address',
      met: input.clientAddress.trim().length >= 4,
    });
  }
  if (input.receiptRequired) {
    items.push({
      id: 'receipt',
      label: isAr ? 'صورة الإيصال' : 'Deposit receipt',
      met: input.hasReceipt,
    });
  }
  return items;
}

/**
 * 04 Input feedback: real-time studio signup checklist.
 */
export function evaluateStudioSignupRequirements(input: {
  name: string;
  whatsappNumber: string;
  currencyMode: string;
}): InputRequirementItem[] {
  const digits = input.whatsappNumber.replace(/\D/g, '');
  return [
    { id: 'studio_name', label: 'Studio name', met: input.name.trim().length >= 2 },
    { id: 'studio_whatsapp', label: 'WhatsApp (8+ digits)', met: digits.length >= 8 },
    { id: 'studio_currency', label: 'Currency set', met: input.currencyMode.trim().length > 0 },
  ];
}
