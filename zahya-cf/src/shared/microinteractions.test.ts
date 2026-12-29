import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeHoldProgress,
  computeRubberBandOffset,
  computeStepFillRatio,
  computeSwipeRevealState,
  evaluateBookingInputRequirements,
  evaluateStudioSignupRequirements,
} from './microinteractions.ts';

test('computeStepFillRatio clamps progress across step counts', () => {
  assert.equal(computeStepFillRatio(1, 0), 1);
  assert.equal(computeStepFillRatio(2, 0), 0);
  assert.equal(computeStepFillRatio(2, 1), 1);
  assert.equal(computeStepFillRatio(3, 0), 0);
  assert.equal(computeStepFillRatio(3, 1), 0.5);
  assert.equal(computeStepFillRatio(3, 2), 1);
  assert.equal(computeStepFillRatio(3, 99), 1);
  assert.equal(computeStepFillRatio(3, -2), 0);
});

test('computeRubberBandOffset applies symmetric damped asymptote', () => {
  assert.equal(computeRubberBandOffset(0), 0);
  const smallPos = computeRubberBandOffset(30, 26, 140);
  const largePos = computeRubberBandOffset(1000, 26, 140);
  assert.ok(smallPos > 0 && smallPos < 10);
  assert.ok(largePos > smallPos && largePos <= 26);
  assert.equal(computeRubberBandOffset(-50, 26, 140), -computeRubberBandOffset(50, 26, 140));
});

test('computeSwipeRevealState handles LTR and RTL progressive reveal thresholds', () => {
  // Wrong direction stays clamped at 0
  assert.deepEqual(computeSwipeRevealState(24, false, 88), {
    offsetPx: 0,
    revealProgress: 0,
    shouldSnapOpen: false,
    shouldTrigger: false,
  });

  // LTR mid-drag (50% open)
  const mid = computeSwipeRevealState(-44, false, 88);
  assert.equal(mid.offsetPx, -44);
  assert.equal(mid.revealProgress, 0.5);
  assert.equal(mid.shouldSnapOpen, false);
  assert.equal(mid.shouldTrigger, false);

  // LTR snap open (>= 65%)
  const snap = computeSwipeRevealState(-62, false, 88);
  assert.equal(snap.shouldSnapOpen, true);
  assert.equal(snap.shouldTrigger, false);

  // LTR full trigger (>= 155%) with rubber-band beyond action width
  const trig = computeSwipeRevealState(-150, false, 88);
  assert.equal(trig.revealProgress, 1);
  assert.equal(trig.shouldSnapOpen, true);
  assert.equal(trig.shouldTrigger, true);
  assert.ok(trig.offsetPx < -88 && trig.offsetPx > -125);

  // RTL swipe right
  const rtl = computeSwipeRevealState(66, true, 88);
  assert.equal(rtl.offsetPx, 66);
  assert.equal(rtl.shouldSnapOpen, true);
});

test('computeHoldProgress handles early release cancel and full 1.2s completion', () => {
  const start = computeHoldProgress(0, 1200);
  assert.equal(start.progress, 0);
  assert.equal(start.remainingSecondsLabel, '1.2s');
  assert.equal(start.completed, false);

  const partial = computeHoldProgress(600, 1200);
  assert.equal(partial.progress, 0.5);
  assert.equal(partial.remainingSecondsLabel, '0.6s');
  assert.equal(partial.completed, false);

  const done = computeHoldProgress(1200, 1200);
  assert.equal(done.progress, 1);
  assert.equal(done.remainingSecondsLabel, '0.0s');
  assert.equal(done.completed, true);
});

test('evaluateBookingInputRequirements updates live for name, whatsapp, home address, and receipt', () => {
  const empty = evaluateBookingInputRequirements({
    clientName: 'A',
    clientWhatsapp: '012',
    locationMode: 'home',
    clientAddress: '',
    receiptRequired: true,
    hasReceipt: false,
  });
  assert.equal(empty.length, 4);
  assert.equal(empty.every((i) => !i.met), true);

  const filled = evaluateBookingInputRequirements({
    clientName: 'Noura',
    clientWhatsapp: '0128 666 7988',
    locationMode: 'home',
    clientAddress: 'Zamalek St 14',
    receiptRequired: true,
    hasReceipt: true,
  });
  assert.equal(filled.every((i) => i.met), true);

  const studioNoReceipt = evaluateBookingInputRequirements({
    clientName: 'Noura',
    clientWhatsapp: '01286667988',
    locationMode: 'studio',
    clientAddress: '',
    receiptRequired: false,
    hasReceipt: false,
    lang: 'ar',
  });
  assert.equal(studioNoReceipt.length, 2);
  assert.equal(studioNoReceipt.every((i) => i.met), true);
});

test('evaluateStudioSignupRequirements validates studio name, whatsapp, and currency', () => {
  const items = evaluateStudioSignupRequirements({
    name: 'Atelier Noura',
    whatsappNumber: '0123456789',
    currencyMode: 'EGP',
  });
  assert.equal(items.length, 3);
  assert.equal(items.every((i) => i.met), true);
});
