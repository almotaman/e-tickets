import { PRO_PLAN_PRICE_EGP } from './proPlan.ts';
import type { Service } from './types.ts';

export const ZAHYA_HQ_STORE_SLUG = '__zahya_hq__';
export const ZAHYA_HQ_PROVIDER_ID = 'prv__zahya_hq__';
export const ZAHYA_HQ_PRICING_PAYLOAD = 'ZAHYA_HQ:PRICING';

export function isZahyaHqSlug(slug: string | null | undefined): boolean {
  return (slug || '').trim() === ZAHYA_HQ_STORE_SLUG;
}

export function buildZahyaHqDestinations(): Service[] {
  return [
    {
      id: 'hq_create_store',
      providerId: ZAHYA_HQ_PROVIDER_ID,
      title: 'إنشاء صفحة حجز مجانية (Free Store)',
      category: 'Onboarding',
      itemType: 'offer',
      badgeLabel: 'مجاني 100%',
      durationMinutes: 2,
      bufferMinutes: 0,
      currencyMode: 'EGP',
      priceEgp: 0,
      priceSdg: 0,
      prices: { EGP: 0 },
      originalPrices: {},
      includedServiceIds: [],
      validUntil: '',
      depositAmount: 0,
      imageUrl: '',
      description: 'صفحة حجز كاملة باسم متجرك + جدول مواعيد + تأكيد بالـ QR في دقيقتين.',
      staffIds: [],
      isActive: true,
      sortOrder: 0,
    },
    {
      id: 'hq_pro_plan',
      providerId: ZAHYA_HQ_PROVIDER_ID,
      title: 'باقة Zahya Pro — أتمتة إنستغرام',
      category: 'Pro Plan',
      itemType: 'offer',
      badgeLabel: 'الأكثر طلباً',
      durationMinutes: 5,
      bufferMinutes: 0,
      currencyMode: 'EGP',
      priceEgp: PRO_PLAN_PRICE_EGP,
      priceSdg: 0,
      prices: { EGP: PRO_PLAN_PRICE_EGP },
      originalPrices: { EGP: 2500 },
      includedServiceIds: [],
      validUntil: '',
      depositAmount: 0,
      imageUrl: '',
      description: 'رد تلقائي على التعليقات والستوري، أزرار البداية، تحويل الحجوزات في الخاص، وتحليلات Pixel كاملة.',
      staffIds: [],
      isActive: true,
      sortOrder: 1,
    },
    {
      id: 'hq_browse_directory',
      providerId: ZAHYA_HQ_PROVIDER_ID,
      title: 'تصفح متاجر زاهية لايف (Live Demo)',
      category: 'Demo',
      itemType: 'service',
      badgeLabel: '',
      durationMinutes: 3,
      bufferMinutes: 0,
      currencyMode: 'EGP',
      priceEgp: 0,
      priceSdg: 0,
      prices: { EGP: 0 },
      originalPrices: {},
      includedServiceIds: [],
      validUntil: '',
      depositAmount: 0,
      imageUrl: '',
      description: 'شوف تجربة العميل الحقيقية على صفحات المتاجر المشتركة في زاهية.',
      staffIds: [],
      isActive: true,
      sortOrder: 2,
    },
  ];
}

export function resolveZahyaHqTargetUrl(
  origin: string,
  targetId: string | null | undefined,
  utmSource: string = 'ig_dm',
): string {
  const cleanOrigin = (origin || 'https://www.zahya.tech').replace(/\/+$/, '');
  const src = encodeURIComponent(utmSource || 'ig_dm');
  if (targetId === 'hq_pro_plan') {
    return `${cleanOrigin}/admin/upgrade?utm_source=${src}&utm_campaign=zahya_hq`;
  }
  if (targetId === 'hq_browse_directory') {
    return `${cleanOrigin}/?utm_source=${src}&utm_campaign=zahya_hq`;
  }
  return `${cleanOrigin}/signup?utm_source=${src}&utm_campaign=zahya_hq`;
}

export function buildZahyaHqWelcomeText(clientName: string, lang: 'ar' | 'en', customBody?: string): string {
  const cleanCustom = (customBody || '').trim();
  if (cleanCustom) {
    return cleanCustom
      .replace(/\{client_name\}|\{name\}/g, clientName || (lang === 'ar' ? 'أهلاً بك' : 'there'))
      .replace(/\{store_name\}/g, 'Zahya')
      .trim();
  }
  if (lang === 'ar') {
    const hi = clientName ? `أهلاً ${clientName}` : 'أهلاً بك';
    return `${hi} في **زاهية (Zahya)** ✨\nنجهزلك صفحة حجز احترافية + رد تلقائي ذكي على إنستغرام لمتجرك في دقيقتين.\n\nاختار خطوتك الآن 👇`;
  }
  const hi = clientName ? `Hi ${clientName}` : 'Hi there';
  return `${hi} — welcome to **Zahya** ✨\nLaunch your booking page + automated Instagram DMs, Story replies & Comment-to-DM in 2 minutes.\n\nChoose an option below 👇`;
}

export function buildZahyaHqPricingText(clientName: string, lang: 'ar' | 'en'): string {
  const priceStr = PRO_PLAN_PRICE_EGP.toLocaleString('en-US');
  if (lang === 'ar') {
    const hi = clientName ? `${clientName}، ` : '';
    return (
      `${hi}دي باقات زاهية لأصحاب البيزنس والصالونات ✨\n\n` +
      `🎁 الباقة المجانية (0 EGP):\n` +
      `• صفحة حجز باسم متجرك + جدول مواعيد\n` +
      `• تأكيد الحجوزات برمز QR + تحصيل إيصالات العربون\n` +
      `• تحليلات أساسية لمتجرك\n\n` +
      `👑 باقة Zahya Pro (${priceStr} EGP / شهر):\n` +
      `• رد تلقائي على رسائل إنستغرام + ستوري + تعليقات الريلز\n` +
      `• أزرار بداية المحادثة + ربط مباشر بالحجز والدفع\n` +
      `• تحليلات Pixel كاملة + Meta Pixel\n\n` +
      `ابدأ صفحتك المجانية الآن من الزر تحت 👇`
    );
  }
  const hi = clientName ? `Hey ${clientName}, ` : '';
  return (
    `${hi}here are Zahya plans for studios & businesses ✨\n\n` +
    `🎁 Free Plan (0 EGP/mo):\n` +
    `• Custom booking page, calendar, services & offers\n` +
    `• QR check-in passes & deposit receipt collection\n` +
    `• Basic store analytics\n\n` +
    `👑 Zahya Pro (${priceStr} EGP/mo):\n` +
    `• Instagram Comment-to-DM, Story Reply Auto-DM & Ice Breakers\n` +
    `• Automated DM booking funnel + receipt sync\n` +
    `• Full Pixel drop-off analytics & Meta Pixel\n\n` +
    `Create your free page in 2 minutes below 👇`
  );
}
