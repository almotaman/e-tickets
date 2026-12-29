import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cleanCurrencyCode,
  computeMultiServiceQuote,
  formatCurrency,
  formatCurrencyModeLabel,
  generateAvailableSlots,
  getServicePriceLines,
  normalizeCurrencyModeInput,
  normalizeServicePricesInput,
  parseCurrencyMode,
  resolveAvailableCurrencyLines,
  serializeCurrencyMode,
} from './pricing.ts';
import {
  buildIceBreakerPayload,
  computeOfferSavingsPercent,
  isOfferExpired,
  normalizeIgMatchText,
  renderIgRuleDmText,
  sanitizeIceBreakersList,
  selectBestIgRule,
  suggestOfferBundleDefaults,
} from './igGrowth.ts';
import {
  classifyTrafficSource,
  detectDeviceType,
  formatAnalyticsSourceLabel,
  sanitizeAnalyticsRange,
  sanitizeMetaPixelId,
} from './analytics.ts';
import { hasDisjointPortfolioCurrencies, parsePortfolioServiceIds, resolveBookablePortfolioServices } from './portfolioLinks.ts';
import { buildBookingWhatsAppMessage } from './whatsappMessage.ts';
import type { Booking, Provider, PublicStaffMember, Service } from './types.ts';
import { getEligibleStaffForServices, pickOptimalStaffMember } from './staffAllocation.ts';

const provider: Provider = {
  id: 'prov_1',
  slug: 'saha-demo',
  name: 'Saha Beauty Studio',
  tagline: 'Clean bridal & everyday glam.',
  businessType: 'salon',
  logoUrl: '',
  accentColor: '#8b5e68',
  studioAddress: 'Heliopolis, Cairo',
  studioMapsUrl: '',
  whatsappNumber: '01286667988',
  instagramHandle: 'sahabeauty',
  instapayHandle: 'sahastudio@instapay',
  vodafoneCashNumber: '01001234567',
  bankakAccount: '',
  currencyMode: 'BOTH',
  depositPercent: 25,
  offersHomeService: true,
  openHour: 10,
  closeHour: 14,
  workingDays: ['Saturday', 'Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday'],
  serviceCategories: ['Makeup', 'Hair'],
  isActive: true,
  createdAt: '2026-12-18T00:00:00.000Z',
};

const svcA: Service = {
  id: 'svc_a',
  providerId: 'prov_1',
  title: 'Soft Glam Makeup',
  category: 'Makeup',
  durationMinutes: 60,
  bufferMinutes: 30,
  currencyMode: 'EGP',
  priceEgp: 1600,
  priceSdg: 0,
  depositAmount: 400,
  imageUrl: '',
  description: '',
  isActive: true,
  sortOrder: 0,
  staffIds: [],
};

const svcB: Service = {
  id: 'svc_b',
  providerId: 'prov_1',
  title: 'Bridal Hair Styling',
  category: 'Hair',
  durationMinutes: 60,
  bufferMinutes: 0,
  currencyMode: 'BOTH',
  priceEgp: 1200,
  priceSdg: 45000,
  depositAmount: 0,
  imageUrl: '',
  description: '',
  isActive: true,
  sortOrder: 1,
  staffIds: [],
};

const svcSdgOnly: Service = {
  id: 'svc_sdg',
  providerId: 'prov_1',
  title: 'Traditional Dukkhan',
  category: 'Packages',
  durationMinutes: 60,
  bufferMinutes: 0,
  currencyMode: 'SDG',
  priceEgp: 0,
  priceSdg: 50000,
  depositAmount: 10000,
  imageUrl: '',
  description: '',
  isActive: true,
  sortOrder: 2,
  staffIds: [],
};

test('calculates multi-service quote in EGP and generates conflict-free slots', () => {
  const quote = computeMultiServiceQuote(provider, [svcA, svcB]);
  assert.equal(quote.currency, 'EGP');
  assert.equal(quote.totalPrice, 2800);
  // svcA deposit=400, svcB deposit=25% of 1200=300 => 700
  assert.equal(quote.depositRequired, 700);
  assert.equal(quote.totalDurationMinutes, 120);
  assert.equal(quote.combinedBufferMinutes, 30);

  // 2026-12-19 is Saturday (working day); booking from 11:00 to 12:00 with 30m buffer blocks 10:00..12:30
  const slots = generateAvailableSlots({
    bookingDate: '2026-12-19',
    openHour: 10,
    closeHour: 14,
    workingDays: provider.workingDays,
    durationMinutes: 60,
    bufferMinutes: 30,
    existingBookings: [
      { startTime: '11:00', endTime: '12:00', bookingStatus: 'confirmed' },
      { startTime: '12:30', endTime: '13:30', bookingStatus: 'completed' },
      { startTime: '13:00', endTime: '14:00', bookingStatus: 'cancelled' },
    ],
  });
  const byTime = Object.fromEntries(slots.map((s) => [s.startTime, s.available]));
  assert.equal(byTime['10:00'], false);
  assert.equal(byTime['11:00'], false);
  assert.equal(byTime['12:30'], true);
  assert.equal(byTime['13:00'], true);

  // Friday is closed
  assert.deepEqual(
    generateAvailableSlots({
      bookingDate: '2026-12-18',
      openHour: 10,
      closeHour: 14,
      workingDays: provider.workingDays,
      durationMinutes: 60,
      bufferMinutes: 0,
      existingBookings: [],
    }),
    [],
  );
});

test('formats bilingual WhatsApp message in EGP and resolves photo multi-service links safely', () => {
  const msg = buildBookingWhatsAppMessage(
    {
      clientName: 'Lina',
      bookingDate: '2026-12-19',
      startTime: '12:30',
      endTime: '13:30',
      totalPrice: 1600,
      depositRequired: 400,
      currency: 'EGP',
      bookingStatus: 'pending',
      depositStatus: 'unpaid',
      locationMode: 'studio',
      clientAddress: '',
    },
    'Soft Glam Makeup',
    provider,
    'providerToClient',
  );
  assert.match(msg, /400 EGP/);
  assert.doesNotMatch(msg, /SDG/);

  assert.deepEqual(parsePortfolioServiceIds({ serviceId: 'svc_a', serviceIds: 'svc_a,svc_b' }), ['svc_a', 'svc_b']);
  assert.equal(hasDisjointPortfolioCurrencies(provider, [svcA, svcSdgOnly]), true);
  const compatible = resolveBookablePortfolioServices(
    { serviceId: 'svc_a', serviceIds: 'svc_a,svc_sdg,svc_b' },
    [svcA, svcB, svcSdgOnly],
    provider,
  );
  assert.deepEqual(
    compatible.map((s) => s.id),
    ['svc_a', 'svc_b'],
  );
});

test('getEligibleStaffForServices intersects specialists across multi-service bookings', () => {
  const staff: PublicStaffMember[] = [
    { id: 'st_1', displayName: 'Nadia', roleName: 'Staff', specialty: 'Makeup', avatarUrl: '', sortOrder: 0 },
    { id: 'st_2', displayName: 'Mona', roleName: 'Staff', specialty: 'Hair', avatarUrl: '', sortOrder: 1 },
    { id: 'st_3', displayName: 'Heba', roleName: 'Senior', specialty: 'All', avatarUrl: '', sortOrder: 2 },
  ];

  // Unassigned staffIds -> all active staff eligible
  assert.equal(getEligibleStaffForServices(staff, [{ id: 's1', staffIds: [] }]).length, 3);

  // Single restricted service -> only matching IDs
  const restricted = getEligibleStaffForServices(staff, [{ id: 's1', staffIds: ['st_1', 'st_3'] }]);
  assert.deepEqual(restricted.map((m) => m.id), ['st_1', 'st_3']);

  // Multi-service intersection -> only specialists who perform all selected services
  const intersection = getEligibleStaffForServices(staff, [
    { id: 's1', staffIds: ['st_1', 'st_3'] },
    { id: 's2', staffIds: ['st_2', 'st_3'] },
  ]);
  assert.deepEqual(intersection.map((m) => m.id), ['st_3']);
});

test('pickOptimalStaffMember balances daily load, respects buffers, breaks ties via 7-day load & gaps', () => {
  const staff = [
    { id: 'st_1', displayName: 'Nadia', sortOrder: 0 },
    { id: 'st_2', displayName: 'Mona', sortOrder: 1 },
    { id: 'st_3', displayName: 'Heba', sortOrder: 2 },
  ];

  // st_1 has 10:00-11:00 (+30m buffer = busy until 11:30). Asking for 11:00-12:00 excludes st_1.
  // Between free st_2 and st_3: st_2 already worked 120m earlier today; st_3 worked 0m today -> picks st_3.
  const pick1 = pickOptimalStaffMember({
    eligibleStaff: staff,
    startTime: '11:00',
    endTime: '12:00',
    bufferMinutes: 30,
    dayBookings: [
      { startTime: '08:00', endTime: '10:00', bookingStatus: 'confirmed', staffMemberId: 'st_2' },
      { startTime: '10:00', endTime: '11:00', bookingStatus: 'confirmed', staffMemberId: 'st_1' },
    ],
  });
  assert.equal(pick1?.id, 'st_3');

  // Same-day equal load (0m each): rolling 7-day stats breaks the tie to keep weekly fairness
  const pick2 = pickOptimalStaffMember({
    eligibleStaff: staff,
    startTime: '10:00',
    endTime: '11:00',
    bufferMinutes: 0,
    dayBookings: [],
    rollingStats: {
      st_1: { todayBookings: 0, todayMinutes: 0, weekBookings: 5, weekMinutes: 300 },
      st_2: { todayBookings: 0, todayMinutes: 0, weekBookings: 1, weekMinutes: 60 },
      st_3: { todayBookings: 0, todayMinutes: 0, weekBookings: 3, weekMinutes: 180 },
    },
  });
  assert.equal(pick2?.id, 'st_2');

  // Equal daily + weekly load: prefers compact adjacent gap (<= 60m) over fragmented dead gap
  const pick3 = pickOptimalStaffMember({
    eligibleStaff: [
      { id: 'st_1', displayName: 'Nadia', sortOrder: 0 },
      { id: 'st_2', displayName: 'Mona', sortOrder: 1 },
    ],
    startTime: '12:00',
    endTime: '13:00',
    bufferMinutes: 0,
    dayBookings: [
      { startTime: '09:00', endTime: '10:00', bookingStatus: 'confirmed', staffMemberId: 'st_1' }, // 120m gap
      { startTime: '11:00', endTime: '12:00', bookingStatus: 'confirmed', staffMemberId: 'st_2' }, // 0m gap (back-to-back)
    ],
  });
  assert.equal(pick3?.id, 'st_2');

  // All eligible staff overlapping -> returns null
  const exhausted = pickOptimalStaffMember({
    eligibleStaff: [{ id: 'st_1', displayName: 'Nadia', sortOrder: 0 }],
    startTime: '10:30',
    endTime: '11:30',
    bufferMinutes: 15,
    dayBookings: [{ startTime: '10:00', endTime: '11:00', bookingStatus: 'confirmed', staffMemberId: 'st_1' }],
  });
  assert.equal(exhausted, null);
});

test('generateAvailableSlots supports multi-staff parallel capacity and specific specialist filtering', () => {
  const existingBookings: Array<Pick<Booking, 'startTime' | 'endTime' | 'bookingStatus' | 'staffMemberId'>> = [
    { startTime: '11:00', endTime: '12:00', bookingStatus: 'confirmed', staffMemberId: 'st_1' },
  ];

  // With "any" across 2 staff, 11:00 stays open because st_2 is free
  const slotsAny = generateAvailableSlots({
    bookingDate: '2026-12-19',
    openHour: 10,
    closeHour: 13,
    workingDays: provider.workingDays,
    durationMinutes: 60,
    bufferMinutes: 0,
    existingBookings,
    eligibleStaffIds: ['st_1', 'st_2'],
    requestedStaffId: 'any',
  });
  assert.equal(Object.fromEntries(slotsAny.map((s) => [s.startTime, s.available]))['11:00'], true);

  // Choosing st_1 specifically closes 11:00
  const slotsSt1 = generateAvailableSlots({
    bookingDate: '2026-12-19',
    openHour: 10,
    closeHour: 13,
    workingDays: provider.workingDays,
    durationMinutes: 60,
    bufferMinutes: 0,
    existingBookings,
    eligibleStaffIds: ['st_1', 'st_2'],
    requestedStaffId: 'st_1',
  });
  assert.equal(Object.fromEntries(slotsSt1.map((s) => [s.startTime, s.available]))['11:00'], false);

  // Once st_2 also books 11:00, "any" closes 11:00
  const slotsFull = generateAvailableSlots({
    bookingDate: '2026-12-19',
    openHour: 10,
    closeHour: 13,
    workingDays: provider.workingDays,
    durationMinutes: 60,
    bufferMinutes: 0,
    existingBookings: [
      ...existingBookings,
      { startTime: '11:00', endTime: '12:00', bookingStatus: 'pending', staffMemberId: 'st_2' },
    ],
    eligibleStaffIds: ['st_1', 'st_2'],
    requestedStaffId: 'any',
  });
  assert.equal(Object.fromEntries(slotsFull.map((s) => [s.startTime, s.available]))['11:00'], false);
});

test('supports any custom or international currency code (USD, SAR, TRY, multi-currency)', () => {
  assert.equal(cleanCurrencyCode('usd'), 'USD');
  assert.equal(cleanCurrencyCode('  sar<script> '), 'SAR');
  assert.deepEqual(parseCurrencyMode('BOTH'), ['EGP', 'SDG']);
  assert.deepEqual(parseCurrencyMode('usd, SAR, aed'), ['USD', 'SAR', 'AED']);
  assert.equal(serializeCurrencyMode(['EGP', 'SDG']), 'BOTH');
  assert.equal(serializeCurrencyMode(['USD', 'SAR']), 'USD,SAR');
  assert.equal(normalizeCurrencyModeInput('try'), 'TRY');
  assert.equal(formatCurrencyModeLabel('USD,SAR,AED'), 'USD / SAR / AED');

  const normalized = normalizeServicePricesInput({
    prices: { USD: 50, sar: 187.5, EGP: 2500 },
  });
  assert.equal(normalized.priceEgp, 2500);
  assert.equal(normalized.priceSdg, 0);
  assert.deepEqual(normalized.prices, { USD: 50, SAR: 187.5, EGP: 2500 });

  const gulfProvider: Provider = {
    ...provider,
    id: 'prov_gulf',
    currencyMode: 'SAR,USD',
    depositPercent: 20,
  };
  const svc1: Service = {
    ...svcA,
    id: 'svc_gulf_1',
    providerId: 'prov_gulf',
    currencyMode: 'SAR,USD',
    priceEgp: 0,
    priceSdg: 0,
    prices: { SAR: 300, USD: 80 },
    depositAmount: 0,
  };
  const svc2: Service = {
    ...svcA,
    id: 'svc_gulf_2',
    providerId: 'prov_gulf',
    currencyMode: 'USD',
    priceEgp: 0,
    priceSdg: 0,
    prices: { USD: 40 },
    depositAmount: 10,
  };

  const singleLines = getServicePriceLines(gulfProvider, svc1);
  assert.deepEqual(singleLines, [
    { currency: 'SAR', amount: 300 },
    { currency: 'USD', amount: 80 },
  ]);

  const shared = resolveAvailableCurrencyLines(gulfProvider, [svc1, svc2]);
  assert.equal(shared.length, 1);
  assert.equal(shared[0].currency, 'USD');
  assert.equal(shared[0].totalPrice, 120);
  // svc1 deposit = 20% of 80 = 16, svc2 fixed deposit = 10 => 26 USD
  assert.equal(shared[0].depositRequired, 26);

  const qSar = computeMultiServiceQuote(gulfProvider, [svc1], 'SAR');
  assert.equal(qSar.currency, 'SAR');
  assert.equal(qSar.totalPrice, 300);
  assert.equal(formatCurrency(qSar.totalPrice, qSar.currency), '300 SAR');
  assert.equal(hasDisjointPortfolioCurrencies(gulfProvider, [svc1, svc2]), false);

  const svcTry: Service = {
    ...svcA,
    id: 'svc_try',
    providerId: 'prov_gulf',
    currencyMode: 'TRY',
    priceEgp: 0,
    priceSdg: 0,
    prices: { TRY: 1500 },
    depositAmount: 0,
  };
  assert.equal(hasDisjointPortfolioCurrencies(gulfProvider, [svc2, svcTry]), true);
});

test('Offers & Packages helpers compute savings, bundle totals, expiry, and IG Growth rules cleanly', () => {
  assert.equal(computeOfferSavingsPercent(1400, 2000), 30);
  assert.equal(computeOfferSavingsPercent(2000, 2000), null);
  assert.equal(computeOfferSavingsPercent(1400, 0), null);

  assert.equal(isOfferExpired({ itemType: 'offer', validUntil: '2026-12-20' }, '2026-12-28'), true);
  assert.equal(isOfferExpired({ itemType: 'offer', validUntil: '2026-12-28' }, '2026-12-28'), false);
  assert.equal(isOfferExpired({ itemType: 'service', validUntil: '2020-01-01' }, '2026-12-28'), false);

  const bundle = suggestOfferBundleDefaults([svcA, svcB], ['EGP', 'SDG']);
  assert.equal(bundle.durationMinutes, 120);
  assert.equal(bundle.originalPrices.EGP, 2800);
  assert.equal(bundle.originalPrices.SDG, 45000);

  assert.equal(normalizeIgMatchText('السعر إيه؟'), 'السعر ايه؟');
  const rule = selectBestIgRule(
    [
      {
        id: 'r_any',
        providerId: 'prov_1',
        storeSlug: 'saha-demo',
        triggerType: 'comment',
        ruleName: 'Fallback',
        targetPostId: '',
        targetPostLabel: '',
        matchMode: 'any',
        keywords: '',
        linkedOfferId: '',
        replyDmText: '',
        publicCommentReply: '',
        ctaButtonLabel: '',
        priority: 0,
        isActive: true,
        triggerCount: 0,
        lastTriggeredAt: '',
        createdAt: '2026-12-28T00:00:00.000Z',
        updatedAt: '2026-12-28T00:00:00.000Z',
      },
      {
        id: 'r_offer_kw',
        providerId: 'prov_1',
        storeSlug: 'saha-demo',
        triggerType: 'comment',
        ruleName: 'Bridal keyword',
        targetPostId: 'post_123',
        targetPostLabel: '',
        matchMode: 'contains',
        keywords: 'عرض, حجز',
        linkedOfferId: 'ofr_1',
        replyDmText: 'أهلاً {name} ✨ {offer_title} بـ {offer_price} بدلاً من {original_price}',
        publicCommentReply: 'في الخاص 💌',
        ctaButtonLabel: 'احجز العرض',
        priority: 1,
        isActive: true,
        triggerCount: 0,
        lastTriggeredAt: '',
        createdAt: '2026-12-28T00:00:00.000Z',
        updatedAt: '2026-12-28T00:00:00.000Z',
      },
    ],
    { triggerType: 'comment', text: 'ممكن تفاصيل العرض؟', targetPostIds: ['post_123'] },
  );
  assert.equal(rule?.id, 'r_offer_kw');

  const offer: Service = {
    ...svcA,
    id: 'ofr_1',
    title: 'Bridal Glow Pack',
    itemType: 'offer',
    priceEgp: 1400,
    prices: { EGP: 1400 },
    originalPrices: { EGP: 2000 },
  };
  const dmText = renderIgRuleDmText({
    rule: rule!,
    provider,
    clientName: 'مريم',
    linkedOffer: offer,
    lang: 'ar',
  });
  assert.match(dmText, /مريم/);
  assert.match(dmText, /Bridal Glow Pack/);
  assert.match(dmText, /1,400 EGP/);
  assert.match(dmText, /2,000 EGP/);

  const sanitizedIbs = sanitizeIceBreakersList([
    { question: '✨ احجز الآن', actionType: 'show_catalog' },
    { question: '🎁 عرض العروسة', actionType: 'offer', linkedOfferId: 'ofr_1' },
    { question: '💬 استفسار', actionType: 'inquiry' },
    { question: '❌ إلغاء', actionType: 'cancel' },
    { question: 'Fifth button should be dropped', actionType: 'open_menu' },
  ]);
  assert.equal(sanitizedIbs.length, 4);
  assert.equal(sanitizedIbs[1].payloadKey, buildIceBreakerPayload('offer', sanitizedIbs[1].id, 'ofr_1'));
});

test('analytics attribution, device detection, range normalization, and strict Meta Pixel validation', () => {
  assert.equal(classifyTrafficSource({ igSourceHint: 'story' }), 'ig_story');
  assert.equal(classifyTrafficSource({ igSourceHint: 'comment' }), 'ig_comment');
  assert.equal(classifyTrafficSource({ hasIgToken: true }), 'ig_dm');
  assert.equal(classifyTrafficSource({ referrerHost: 'l.instagram.com' }), 'ig_bio');
  assert.equal(classifyTrafficSource({ utmSource: 'bazaar_qr' }), 'bazaar_qr');
  assert.equal(classifyTrafficSource({ isInternalDirectoryReferrer: true }), 'directory');
  assert.equal(classifyTrafficSource({}), 'direct');
  assert.match(formatAnalyticsSourceLabel('ig_story', 'en'), /Story Reply/);

  assert.equal(detectDeviceType('Mozilla/5.0 Instagram 310.0'), 'ig_webview');
  assert.equal(detectDeviceType('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)'), 'mobile');
  assert.equal(detectDeviceType('Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), 'desktop');

  assert.equal(sanitizeAnalyticsRange('30d'), '30d');
  assert.equal(sanitizeAnalyticsRange('bogus'), '7d');

  assert.deepEqual(sanitizeMetaPixelId(' 123456789012345 '), { ok: true, value: '123456789012345' });
  assert.deepEqual(sanitizeMetaPixelId(''), { ok: true, value: '' });
  assert.equal(sanitizeMetaPixelId('<script>alert(1)</script>').ok, false);
  assert.equal(sanitizeMetaPixelId('12345').ok, false);
});

