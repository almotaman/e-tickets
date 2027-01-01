import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildMetaTemplateComponents,
  buildStoreWhatsAppGreetingSamples,
  countTemplateParamSlots,
  detectPhoneCountryCode,
  estimateMetaTemplateCostUsd,
  normalizeCentralWaSteps,
  normalizeWhatsappE164,
} from './centralWa.ts';

test('normalizeWhatsappE164 normalizes Egyptian, Arabic-Indic, Sudanese, and international numbers cleanly', () => {
  assert.equal(normalizeWhatsappE164('01012345678'), '+201012345678');
  assert.equal(normalizeWhatsappE164('201286667988'), '+201286667988');
  assert.equal(normalizeWhatsappE164('٠١٢٨٦٦٦٧٩٨٨'), '+201286667988');
  assert.equal(normalizeWhatsappE164('0912345678', 'SD'), '+249912345678');
  assert.equal(normalizeWhatsappE164('+966501234567'), '+966501234567');
  assert.equal(normalizeWhatsappE164('@instagram_handle'), '');
  assert.equal(normalizeWhatsappE164('ig:12345'), '');
});

test('estimateMetaTemplateCostUsd computes exact country rates for Utility, Marketing, and free 24h replies', () => {
  assert.equal(detectPhoneCountryCode('+201012345678'), 'EG');
  assert.equal(estimateMetaTemplateCostUsd('+201012345678', 'UTILITY'), 0.0036);
  assert.equal(estimateMetaTemplateCostUsd('+201012345678', 'MARKETING'), 0.0644);
  assert.equal(estimateMetaTemplateCostUsd('+201012345678', 'SERVICE_FREE'), 0);

  assert.equal(detectPhoneCountryCode('+249912345678'), 'SD');
  assert.equal(estimateMetaTemplateCostUsd('+249912345678', 'UTILITY'), 0.004);
  assert.equal(estimateMetaTemplateCostUsd('+249912345678', 'MARKETING'), 0.0225);

  assert.equal(estimateMetaTemplateCostUsd('+966501234567', 'UTILITY'), 0.0107);
  assert.equal(estimateMetaTemplateCostUsd('+971501234567', 'UTILITY'), 0.0157);
});

test('normalizeCentralWaSteps and buildStoreWhatsAppGreetingSamples return valid defaults', () => {
  const steps = normalizeCentralWaSteps([]);
  assert.equal(steps.length, 4);
  assert.equal(steps[0].trigger, 'booking_pending');
  assert.equal(steps[2].offsetMinutes, 24 * 60);

  const greetings = buildStoreWhatsAppGreetingSamples('Atelier Noura', 'https://www.zahya.tech/atelier-noura');
  assert.match(greetings.ar, /https:\/\/www\.zahya\.tech\/atelier-noura/);
  assert.match(greetings.en, /https:\/\/www\.zahya\.tech\/atelier-noura/);
});

test('buildMetaTemplateComponents emits lowercase Zernio v1 component/button types with auto examples and slot counts', () => {
  const buttons = [
    { type: 'url' as const, text: 'Open QR', url: 'https://www.zahya.tech/check-in/{{1}}' },
  ];
  const slots = countTemplateParamSlots('Hi {{1}} at {{2}} for {{3}} on {{4}} at {{5}}', buttons);
  assert.equal(slots.maxBodyVar, 5);
  assert.equal(slots.hasDynamicUrlButton, true);

  const comps = buildMetaTemplateComponents(
    'Hi {{1}} at {{2}} for {{3}} on {{4}} at {{5}}',
    buttons,
    'en',
  );
  assert.equal(comps.length, 2);
  assert.equal(comps[0].type, 'body');
  assert.deepEqual((comps[0].example as { body_text: string[][] }).body_text[0].length, 5);
  assert.equal(comps[1].type, 'buttons');
  const builtBtn = (comps[1].buttons as Array<Record<string, unknown>>)[0];
  assert.equal(builtBtn.type, 'url');
  assert.deepEqual(builtBtn.example, ['qr_sample123']);

  const qrButtons = [
    { type: 'quick_reply' as const, text: 'Yes' },
    { type: 'quick_reply' as const, text: 'Move' },
  ];
  const qrComps = buildMetaTemplateComponents('Reminder for {{1}}', qrButtons, 'en');
  const builtQr = (qrComps[1].buttons as Array<Record<string, unknown>>)[0];
  assert.equal(builtQr.type, 'quick_reply');
  assert.equal(builtQr.text, 'Yes');
});
