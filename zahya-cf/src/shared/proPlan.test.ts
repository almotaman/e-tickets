import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_PRO_BILLING_SETTINGS,
  PRO_PLAN_PRICE_EGP,
  computeNextProExpiryIso,
  hasPaymentMethodConfigured,
  isProviderProActive,
  isValidProPaymentMethod,
  normalizeProBillingSettings,
} from './proPlan.ts';

test('isProviderProActive enforces pro planTier and unexpired timestamp', () => {
  assert.equal(isProviderProActive(null, '2026-12-24T00:00:00.000Z'), false);
  assert.equal(isProviderProActive({ planTier: 'free' }, '2026-12-24T00:00:00.000Z'), false);
  assert.equal(isProviderProActive({ planTier: 'pro', proExpiresAt: '' }, '2026-12-24T00:00:00.000Z'), true);
  assert.equal(
    isProviderProActive({ planTier: 'pro', proExpiresAt: '2027-01-23T00:00:00.000Z' }, '2026-12-24T00:00:00.000Z'),
    true,
  );
  assert.equal(
    isProviderProActive({ planTier: 'pro', proExpiresAt: '2026-12-20T00:00:00.000Z' }, '2026-12-24T00:00:00.000Z'),
    false,
  );
});

test('computeNextProExpiryIso adds 30 days from now or extends active Pro expiry cleanly', () => {
  const fromFresh = computeNextProExpiryIso('', '2026-12-24T00:00:00.000Z', 30);
  assert.equal(fromFresh, '2027-01-23T00:00:00.000Z');

  const extended = computeNextProExpiryIso('2027-01-05T00:00:00.000Z', '2026-12-24T00:00:00.000Z', 30);
  assert.equal(extended, '2027-02-04T00:00:00.000Z');
});

test('normalizeProBillingSettings and payment method validators enforce clean values and 1500 EGP default', () => {
  assert.equal(isValidProPaymentMethod('instapay'), true);
  assert.equal(isValidProPaymentMethod('vodafone_cash'), true);
  assert.equal(isValidProPaymentMethod('bankak'), true);
  assert.equal(isValidProPaymentMethod('stripe'), false);

  const normalized = normalizeProBillingSettings({
    priceEgp: -50,
    instapayHandle: '  zahya@instapay  ',
    vodafoneCashNumber: '01280249587',
    bankakAccount: '',
  });
  assert.equal(normalized.priceEgp, PRO_PLAN_PRICE_EGP);
  assert.equal(normalized.instapayHandle, 'zahya@instapay');
  assert.equal(normalized.vodafoneCashNumber, '01280249587');
  assert.equal(hasPaymentMethodConfigured(normalized, 'instapay'), true);
  assert.equal(hasPaymentMethodConfigured(normalized, 'vodafone_cash'), true);
  assert.equal(hasPaymentMethodConfigured(normalized, 'bankak'), false);
  assert.equal(DEFAULT_PRO_BILLING_SETTINGS.priceEgp, 1500);
});
