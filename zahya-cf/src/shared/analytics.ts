export type AnalyticsRange = 'today' | '7d' | '30d' | 'all';

export const ALLOWED_ANALYTICS_RANGES: readonly AnalyticsRange[] = ['today', '7d', '30d', 'all'];

export type AnalyticsScope = 'platform' | 'store' | 'admin' | 'onboarding' | 'upgrade';

export const ALLOWED_ANALYTICS_SCOPES: readonly AnalyticsScope[] = [
  'platform',
  'store',
  'admin',
  'onboarding',
  'upgrade',
];

export type AnalyticsEventType =
  | 'page_view'
  | 'cta_click'
  | 'service_view'
  | 'service_select'
  | 'booking_open'
  | 'booking_datetime'
  | 'booking_details'
  | 'booking_receipt'
  | 'booking_submit'
  | 'booking_complete'
  | 'signup_view'
  | 'store_created'
  | 'upgrade_view'
  | 'upgrade_submit'
  | 'page_exit';

export const ALLOWED_ANALYTICS_EVENT_TYPES: readonly AnalyticsEventType[] = [
  'page_view',
  'cta_click',
  'service_view',
  'service_select',
  'booking_open',
  'booking_datetime',
  'booking_details',
  'booking_receipt',
  'booking_submit',
  'booking_complete',
  'signup_view',
  'store_created',
  'upgrade_view',
  'upgrade_submit',
  'page_exit',
];

export const FUNNEL_STAGE_ORDER = [
  'store_visit',
  'service_view',
  'booking_open',
  'booking_datetime',
  'booking_details',
  'booking_complete',
] as const;

export function sanitizeAnalyticsRange(raw: string | null | undefined): AnalyticsRange {
  const clean = (raw || '').trim().toLowerCase() as AnalyticsRange;
  return ALLOWED_ANALYTICS_RANGES.includes(clean) ? clean : '7d';
}

export function resolveAnalyticsRangeStartIso(range: AnalyticsRange, nowDate: Date = new Date()): string {
  if (range === 'all') return '1970-01-01T00:00:00.000Z';
  const copy = new Date(nowDate.getTime());
  if (range === 'today') {
    copy.setUTCHours(0, 0, 0, 0);
    return copy.toISOString();
  }
  const days = range === '30d' ? 30 : 7;
  copy.setUTCDate(copy.getUTCDate() - days);
  return copy.toISOString();
}

/**
 * Validates optional Facebook / Meta Pixel ID strictly as 10–20 ASCII digits (or empty string)
 * so untrusted strings can never be interpolated into script tags.
 */
export function sanitizeMetaPixelId(
  raw: unknown,
): { ok: true; value: string } | { ok: false; error: string } {
  const clean = String(raw ?? '').trim();
  if (!clean) return { ok: true, value: '' };
  if (!/^\d{10,20}$/.test(clean)) {
    return { ok: false, error: 'Meta Pixel ID must be a 10 to 20-digit number (for example: 123456789012345).' };
  }
  return { ok: true, value: clean };
}

export function extractReferrerHost(referrer: string | null | undefined): string {
  const raw = String(referrer ?? '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    return parsed.hostname.toLowerCase().replace(/^www\./, '').slice(0, 120);
  } catch {
    return raw.toLowerCase().replace(/^https?:\/\//, '').split('/')[0]?.slice(0, 120) || '';
  }
}

export function sanitizeUtmTag(raw: unknown, maxLen = 64): string {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_.-]/g, '_')
    .replace(/_+/g, '_')
    .slice(0, maxLen);
}

export function detectDeviceType(userAgent: string | null | undefined): 'ig_webview' | 'mobile' | 'desktop' {
  const ua = String(userAgent ?? '').toLowerCase();
  if (!ua) return 'desktop';
  if (ua.includes('instagram')) return 'ig_webview';
  if (/iphone|ipad|ipod|android|mobile|blackberry|opera mini|iemobile|wpdesktop/.test(ua)) return 'mobile';
  return 'desktop';
}

export function classifyTrafficSource(params: {
  explicitChannel?: string;
  utmSource?: string;
  utmMedium?: string;
  referrerHost?: string;
  hasIgToken?: boolean;
  igSourceHint?: string;
  isInternalDirectoryReferrer?: boolean;
}): string {
  const exp = sanitizeUtmTag(params.explicitChannel, 40);
  const utmSrc = sanitizeUtmTag(params.utmSource, 40);
  const utmMed = sanitizeUtmTag(params.utmMedium, 40);
  const igHint = sanitizeUtmTag(params.igSourceHint, 24);
  const ref = (params.referrerHost || '').toLowerCase().trim();

  if (igHint === 'story' || utmSrc === 'ig_story' || exp === 'ig_story') return 'ig_story';
  if (igHint === 'comment' || utmSrc === 'ig_comment' || exp === 'ig_comment') return 'ig_comment';
  if (
    exp === 'wa_dm' ||
    utmSrc === 'wa_dm' ||
    utmSrc === 'whatsapp_dm' ||
    exp === 'whatsapp' ||
    utmSrc === 'whatsapp' ||
    utmSrc === 'wa' ||
    ref.includes('whatsapp.com') ||
    ref === 'wa.me'
  ) {
    return exp === 'wa_dm' || utmSrc === 'wa_dm' || utmSrc === 'whatsapp_dm' ? 'wa_dm' : 'whatsapp';
  }
  if (params.hasIgToken || utmSrc === 'ig_dm' || utmSrc === 'instagram_dm' || exp === 'ig_dm') return 'ig_dm';
  if (
    exp === 'ig_bio' ||
    utmSrc === 'instagram' ||
    utmSrc === 'ig' ||
    utmSrc === 'ig_bio' ||
    ref === 'l.instagram.com' ||
    ref.endsWith('instagram.com')
  ) {
    return 'ig_bio';
  }
  if (exp === 'facebook' || utmSrc === 'facebook' || utmSrc === 'fb' || ref.includes('facebook.com') || ref.includes('fb.com')) {
    return 'facebook';
  }
  if (exp === 'tiktok' || utmSrc === 'tiktok' || ref.includes('tiktok.com')) {
    return 'tiktok';
  }
  if (exp === 'google' || utmSrc === 'google' || ref.includes('google.')) {
    return 'google';
  }
  if (utmSrc) {
    return utmSrc;
  }
  if (utmMed && utmMed !== 'none') {
    return utmMed;
  }
  if (exp && exp !== 'direct') {
    return exp;
  }
  if (params.isInternalDirectoryReferrer) {
    return 'directory';
  }
  if (ref && !ref.endsWith('zahya.tech')) {
    return `ref_${sanitizeUtmTag(ref.split('.')[0] || ref, 24)}`;
  }
  return 'direct';
}

const SOURCE_LABELS: Record<string, { en: string; ar: string }> = {
  ig_story: { en: 'Instagram Story Reply', ar: 'رد على ستوري إنستغرام' },
  ig_comment: { en: 'Instagram Comment-to-DM', ar: 'تعليق إنستغرام (Comment-to-DM)' },
  ig_dm: { en: 'Instagram DM Bot', ar: 'رسائل إنستغرام الآلية (DM)' },
  wa_dm: { en: 'WhatsApp Business Bot', ar: 'رسائل واتساب الآلية' },
  ig_bio: { en: 'Instagram Bio / Link', ar: 'بايو / رابط إنستغرام' },
  directory: { en: 'Zahya Directory', ar: 'دليل زاهية' },
  whatsapp: { en: 'WhatsApp Share', ar: 'واتساب' },
  facebook: { en: 'Facebook / Ads', ar: 'فيسبوك / إعلانات' },
  tiktok: { en: 'TikTok', ar: 'تيك توك' },
  google: { en: 'Google Search', ar: 'بحث جوجل' },
  bazaar_qr: { en: 'Bazaar / Flyer QR', ar: 'باركود البازار / فلاير' },
  direct: { en: 'Direct Link / QR', ar: 'رابط مباشر / QR' },
};

export function formatAnalyticsSourceLabel(channel: string, lang: 'en' | 'ar' = 'en'): string {
  const key = (channel || 'direct').toLowerCase().trim();
  const known = SOURCE_LABELS[key];
  if (known) return known[lang];
  if (key.startsWith('ref_')) return `${lang === 'ar' ? 'إحالة: ' : 'Referral: '}${key.slice(4)}`;
  return key.replace(/_/g, ' ');
}

export function formatAnalyticsStepLabel(step: string, lang: 'en' | 'ar' = 'en'): string {
  const map: Record<string, { en: string; ar: string }> = {
    store_visit: { en: 'Storefront Visit', ar: 'زيارة صفحة المتجر' },
    service_view: { en: 'Viewed Service / Offer', ar: 'معاينة خدمة أو عرض' },
    service_select: { en: 'Added Service / Offer', ar: 'اختيار خدمة أو عرض' },
    booking_open: { en: 'Opened Booking Drawer', ar: 'فتح نافذة الحجز' },
    booking_datetime: { en: 'Picked Date & Time', ar: 'اختيار اليوم والوقت' },
    booking_details: { en: 'Entered Name & Phone', ar: 'إدخال الاسم والرقم' },
    booking_receipt: { en: 'Deposit Receipt Step', ar: 'خطوة إيصال العربون' },
    booking_submit: { en: 'Submitted Booking Form', ar: 'إرسال طلب الحجز' },
    booking_complete: { en: 'Booking Completed', ar: 'اكتمال الحجز' },
    home_view: { en: 'Homepage Visit', ar: 'زيارة الصفحة الرئيسية' },
    signup_start: { en: 'Signup Page Visit', ar: 'دخول صفحة إنشاء متجر' },
    store_created: { en: 'Store Created', ar: 'تم إنشاء المتجر' },
    upgrade_view: { en: 'Pro Upgrade Page Visit', ar: 'زيارة صفحة الترقية لـ Pro' },
    upgrade_submit: { en: 'Pro Receipt Submitted', ar: 'إرسال إيصال ترقية Pro' },
  };
  return map[step]?.[lang] ?? (step || (lang === 'ar' ? 'صفحة عامة' : 'Page browse'));
}
