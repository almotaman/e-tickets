import { formatCurrency, getServicePriceForCurrency, roundMoney } from './pricing.ts';
import type {
  CurrencyCode,
  IgAutomationMatchMode,
  IgAutomationRule,
  IgAutomationTriggerType,
  IgIceBreakerActionType,
  IgIceBreakerItem,
  Provider,
  Service,
} from './types.ts';

export const MAX_IG_ICE_BREAKERS = 4;
export const MAX_ICE_BREAKER_QUESTION_LEN = 80;
export const MAX_IG_RULE_DM_LEN = 640;
export const MAX_IG_PUBLIC_COMMENT_LEN = 300;
export const MAX_IG_CTA_TITLE_LEN = 20;

export const IG_IB_PREFIX = 'ZAHYA_IB_';
export const IG_IB_MENU_PAYLOAD = 'ZAHYA_IB_MENU';
export const IG_IB_BOOK_PAYLOAD = 'ZAHYA_IB_BOOK';
export const IG_IB_INQUIRY_PAYLOAD = 'ZAHYA_IB_INQUIRY';
export const IG_IB_CANCEL_PAYLOAD = 'ZAHYA_IB_CANCEL';
export const IG_IB_OFFER_PREFIX = 'ZAHYA_IB_OFFER:';
export const IG_IB_CUSTOM_PREFIX = 'ZAHYA_IB_CUSTOM:';

function sliceUnicode(raw: string, maxChars: number): string {
  const chars = Array.from(String(raw ?? ''));
  return chars.length <= maxChars ? chars.join('') : chars.slice(0, maxChars).join('');
}

export function cleanIgSafeText(raw: unknown, maxLen: number, allowNewlines = true): string {
  if (typeof raw !== 'string') return '';
  let text = raw.replace(/<[^>]*>/g, '');
  text = allowNewlines
    ? text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/g, '')
    : text.replace(/[\r\n\t]+/g, ' ').replace(/[\u0000-\u001F\u007F-\u009F]/g, '');
  text = allowNewlines ? text.replace(/\n{3,}/g, '\n\n') : text.replace(/\s{2,}/g, ' ');
  return sliceUnicode(text.trim(), maxLen);
}

/**
 * Checks whether an offer has passed its YYYY-MM-DD validUntil expiry date.
 */
export function isOfferExpired(
  service: Pick<Service, 'itemType' | 'validUntil'>,
  todayYmd: string,
): boolean {
  if (service.itemType !== 'offer') return false;
  const until = (service.validUntil ?? '').trim();
  if (!until || !/^\d{4}-\d{2}-\d{2}$/.test(until)) return false;
  return until < todayYmd;
}

export function computeOfferSavingsPercent(offerPrice: number, originalPrice: number): number | null {
  if (!Number.isFinite(offerPrice) || !Number.isFinite(originalPrice)) return null;
  if (originalPrice <= 0 || offerPrice < 0 || offerPrice >= originalPrice) return null;
  const pct = Math.round(((originalPrice - offerPrice) / originalPrice) * 100);
  return pct > 0 && pct <= 99 ? pct : null;
}

export function getOfferOriginalPriceForCurrency(
  offer: Pick<Service, 'originalPrices'>,
  currency: CurrencyCode,
): number {
  if (!offer.originalPrices) return 0;
  const raw = Number(offer.originalPrices[currency]);
  return Number.isFinite(raw) && raw > 0 ? roundMoney(raw) : 0;
}

export function suggestOfferBundleDefaults(
  includedServices: Service[],
  currencyCodes: readonly CurrencyCode[],
): {
  durationMinutes: number;
  originalPrices: Record<string, number>;
  staffIds: string[];
} {
  if (includedServices.length === 0) {
    return { durationMinutes: 60, originalPrices: {}, staffIds: [] };
  }
  const durationMinutes = Math.max(
    15,
    Math.min(
      720,
      includedServices.reduce((sum, s) => sum + (Number(s.durationMinutes) || 60), 0),
    ),
  );
  const originalPrices: Record<string, number> = {};
  for (const code of currencyCodes) {
    const sum = includedServices.reduce((acc, s) => acc + getServicePriceForCurrency(s, code), 0);
    if (sum > 0) originalPrices[code] = roundMoney(sum);
  }
  const restrictedSets = includedServices
    .map((s) => s.staffIds ?? [])
    .filter((ids) => ids.length > 0);
  let staffIds: string[] = [];
  if (restrictedSets.length > 0) {
    staffIds = restrictedSets.reduce((acc, cur) => acc.filter((id) => cur.includes(id)));
  }
  return { durationMinutes, originalPrices, staffIds };
}

export function normalizeIgMatchText(raw: string): string {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseKeywordList(raw: string): string[] {
  const parts = String(raw ?? '')
    .split(/[,،\n|]+/)
    .map((s) => cleanIgSafeText(s, 60, false))
    .filter(Boolean);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of parts) {
    const key = normalizeIgMatchText(p);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(p);
    if (out.length >= 25) break;
  }
  return out;
}

export function matchesIgAutomationRule(
  rule: Pick<IgAutomationRule, 'isActive' | 'targetPostId' | 'matchMode' | 'keywords'>,
  ctx: { text: string; targetPostIds?: string[] },
): boolean {
  if (!rule.isActive) return false;

  const expectedPostId = rule.targetPostId.trim();
  if (expectedPostId) {
    const candidates = (ctx.targetPostIds ?? []).map((id) => id.trim()).filter(Boolean);
    if (!candidates.includes(expectedPostId)) return false;
  }

  if (rule.matchMode === 'any') {
    return true;
  }

  const keywords = parseKeywordList(rule.keywords);
  if (keywords.length === 0) return false;

  const normText = normalizeIgMatchText(ctx.text);
  if (!normText) return false;

  for (const kw of keywords) {
    const normKw = normalizeIgMatchText(kw);
    if (!normKw) continue;
    if (rule.matchMode === 'exact') {
      if (normText === normKw) return true;
    } else if (normText.includes(normKw)) {
      return true;
    }
  }
  return false;
}

function scoreMatchedRule(rule: IgAutomationRule): number {
  const postScore = rule.targetPostId.trim() ? 1000 : 0;
  const matchScore = rule.matchMode === 'exact' ? 300 : rule.matchMode === 'contains' ? 200 : 100;
  return postScore + matchScore + Math.max(0, Math.min(99, Number(rule.priority) || 0));
}

export function selectBestIgRule(
  rules: IgAutomationRule[],
  ctx: { triggerType: IgAutomationTriggerType; text: string; targetPostIds?: string[] },
): IgAutomationRule | null {
  const matching = rules
    .filter((r) => r.triggerType === ctx.triggerType)
    .filter((r) => matchesIgAutomationRule(r, ctx));

  if (matching.length === 0) return null;

  matching.sort((a, b) => {
    const scoreDiff = scoreMatchedRule(b) - scoreMatchedRule(a);
    if (scoreDiff !== 0) return scoreDiff;
    return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
  });
  return matching[0];
}

export function resolveRuleOfferPriceInfo(
  provider: Pick<Provider, 'currencyMode'>,
  offer: Service | null | undefined,
): { priceLabel: string; originalLabel: string; savingsPct: number | null } {
  if (!offer) return { priceLabel: '', originalLabel: '', savingsPct: null };
  const primaryCurrency =
    provider.currencyMode
      .split(',')
      .map((c) => c.trim())
      .filter(Boolean)
      .map((c) => (c.toUpperCase() === 'BOTH' ? 'EGP' : c))[0] || 'EGP';
  const offerAmount = getServicePriceForCurrency(offer, primaryCurrency);
  const origAmount = getOfferOriginalPriceForCurrency(offer, primaryCurrency);
  const priceLabel = offerAmount > 0 ? formatCurrency(offerAmount, primaryCurrency) : '';
  const originalLabel =
    origAmount > offerAmount && offerAmount > 0 ? formatCurrency(origAmount, primaryCurrency) : '';
  const savingsPct = computeOfferSavingsPercent(offerAmount, origAmount);
  return { priceLabel, originalLabel, savingsPct };
}

export function buildDefaultIgRuleDmText(opts: {
  triggerType: IgAutomationTriggerType;
  lang: 'ar' | 'en';
  storeName: string;
  offer?: Service | null;
  priceLabel?: string;
  originalLabel?: string;
}): string {
  const { offer, storeName, lang } = opts;
  if (offer) {
    const badge = offer.badgeLabel?.trim() ? ` (${offer.badgeLabel.trim()})` : '';
    const pricePart = opts.priceLabel
      ? opts.originalLabel
        ? `${opts.priceLabel} (بدلاً من ${opts.originalLabel})`
        : opts.priceLabel
      : '';
    const pricePartEn = opts.priceLabel
      ? opts.originalLabel
        ? `${opts.priceLabel} (was ${opts.originalLabel})`
        : opts.priceLabel
      : '';
    if (lang === 'ar') {
      return [
        `أهلاً {name} ✨`,
        `تفاصيل العرض في ${storeName}: ${offer.title}${badge}`,
        pricePart ? `💰 السعر: ${pricePart}` : '',
        offer.description?.trim() ? `📝 ${sliceUnicode(offer.description.trim(), 160)}` : '',
        'اضغط على الزر بالأسفل لحجز العرض وتأكيد الموعد الآن 👇',
      ]
        .filter(Boolean)
        .join('\n');
    }
    return [
      `Hi {name} ✨`,
      `Here is our offer at ${storeName}: ${offer.title}${badge}`,
      pricePartEn ? `💰 Price: ${pricePartEn}` : '',
      offer.description?.trim() ? `📝 ${sliceUnicode(offer.description.trim(), 160)}` : '',
      'Tap the button below to lock in this offer and book your slot 👇',
    ]
      .filter(Boolean)
      .join('\n');
  }

  if (lang === 'ar') {
    return `أهلاً {name} ✨\nيسعدنا تواصلك مع ${storeName}! اضغط على الزر بالأسفل لاختيار الموعد المناسب وحجزك فوراً 👇`;
  }
  return `Hi {name} ✨\nThanks for reaching out to ${storeName}! Tap the button below to pick your service & open time slot 👇`;
}

export function renderIgRuleDmText(opts: {
  rule: Pick<IgAutomationRule, 'triggerType' | 'replyDmText'>;
  provider: Pick<Provider, 'name' | 'currencyMode'>;
  clientName?: string;
  linkedOffer?: Service | null;
  lang: 'ar' | 'en';
}): string {
  const { priceLabel, originalLabel } = resolveRuleOfferPriceInfo(opts.provider, opts.linkedOffer);
  const rawTemplate = cleanIgSafeText(opts.rule.replyDmText, MAX_IG_RULE_DM_LEN, true);
  const base =
    rawTemplate ||
    buildDefaultIgRuleDmText({
      triggerType: opts.rule.triggerType,
      lang: opts.lang,
      storeName: opts.provider.name,
      offer: opts.linkedOffer,
      priceLabel,
      originalLabel,
    });

  const safeClient = cleanIgSafeText(opts.clientName || '', 40, false);
  const offerTitle = cleanIgSafeText(opts.linkedOffer?.title || '', 100, false);

  const rendered = base
    .replace(/\{name\}/gi, safeClient || (opts.lang === 'ar' ? '' : 'there'))
    .replace(/\{store_name\}/gi, opts.provider.name)
    .replace(/\{offer_title\}/gi, offerTitle)
    .replace(/\{offer_price\}/gi, priceLabel)
    .replace(/\{original_price\}/gi, originalLabel)
    .replace(/ +/g, ' ')
    .replace(/ +\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return sliceUnicode(rendered, MAX_IG_RULE_DM_LEN);
}

export interface IgRulePreset {
  id: string;
  labelEn: string;
  labelAr: string;
  dmTextAr: string;
  dmTextEn: string;
  publicReplyAr: string;
  ctaLabelAr: string;
  ctaLabelEn: string;
}

export const IG_RULE_PRESETS: readonly IgRulePreset[] = [
  {
    id: 'flash_offer',
    labelEn: 'Offer + Instant Book',
    labelAr: 'عرض خاص + حجز فوري',
    dmTextAr:
      'أهلاً {name} 🎁\nوصلك تفاصيل عرض {offer_title} في {store_name}!\n💰 السعر: {offer_price}\nاحجز موعدك الآن من الزر بالأسفل 👇',
    dmTextEn:
      'Hi {name} 🎁\nHere is our {offer_title} offer at {store_name}!\n💰 Price: {offer_price}\nTap below to grab your slot 👇',
    publicReplyAr: 'بعتنالك تفاصيل العرض ورابط الحجز في الخاص 💌',
    ctaLabelAr: 'احجز العرض الآن',
    ctaLabelEn: 'Book Offer',
  },
  {
    id: 'price_menu',
    labelEn: 'Prices & Booking Link',
    labelAr: 'الأسعار ورابط الحجز',
    dmTextAr:
      'أهلاً {name} ✨\nيسعدنا تواصلك مع {store_name}! تقدر تشوف كل الأسعار والمواعيد المتاحة وتحجز في ثواني من هنا 👇',
    dmTextEn:
      'Hi {name} ✨\nWelcome to {store_name}! View all live prices, open slots, and book in seconds below 👇',
    publicReplyAr: 'بعتنالك الأسعار ورابط الحجز في الخاص ✨',
    ctaLabelAr: 'احجز الآن',
    ctaLabelEn: 'Book Now',
  },
  {
    id: 'story_vip',
    labelEn: 'Story Offer VIP',
    labelAr: 'عرض الاستوري VIP',
    dmTextAr:
      'شكراً لتفاعلك مع الاستوري {name} 💖\nعرض {offer_title} متاح دلوقتي في {store_name} بسعر {offer_price} — احجز قبل انتهاء العرض 👇',
    dmTextEn:
      'Thanks for replying to our Story {name} 💖\n{offer_title} is live at {store_name} for {offer_price} — book before it ends 👇',
    publicReplyAr: '',
    ctaLabelAr: 'احجز العرض الآن',
    ctaLabelEn: 'Claim Offer',
  },
];

export function buildIceBreakerPayload(
  actionType: IgIceBreakerActionType,
  id: string,
  linkedOfferId = '',
): string {
  if (actionType === 'open_menu') return IG_IB_MENU_PAYLOAD;
  if (actionType === 'show_catalog') return IG_IB_BOOK_PAYLOAD;
  if (actionType === 'inquiry') return IG_IB_INQUIRY_PAYLOAD;
  if (actionType === 'cancel') return IG_IB_CANCEL_PAYLOAD;
  if (actionType === 'offer') {
    const target = linkedOfferId.trim() || id.trim();
    return `${IG_IB_OFFER_PREFIX}${target}`;
  }
  return `${IG_IB_CUSTOM_PREFIX}${id.trim()}`;
}

export function sanitizeIceBreakersList(
  items: Array<{
    id?: string;
    question: string;
    actionType?: IgIceBreakerActionType;
    linkedOfferId?: string;
    customReplyText?: string;
    isActive?: boolean;
  }>,
): IgIceBreakerItem[] {
  const out: IgIceBreakerItem[] = [];
  for (let i = 0; i < items.length && out.length < MAX_IG_ICE_BREAKERS; i += 1) {
    const raw = items[i];
    const question = cleanIgSafeText(raw.question, MAX_ICE_BREAKER_QUESTION_LEN, false);
    if (!question) continue;
    const id =
      typeof raw.id === 'string' && /^[A-Za-z0-9_-]{4,64}$/.test(raw.id.trim())
        ? raw.id.trim()
        : `ib_${i + 1}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const validActions: readonly IgIceBreakerActionType[] = [
      'open_menu',
      'show_catalog',
      'offer',
      'inquiry',
      'cancel',
      'custom_reply',
    ];
    const actionType: IgIceBreakerActionType = validActions.includes(raw.actionType as IgIceBreakerActionType)
      ? (raw.actionType as IgIceBreakerActionType)
      : 'open_menu';
    const linkedOfferId = cleanIgSafeText(raw.linkedOfferId || '', 64, false);
    const customReplyText = cleanIgSafeText(raw.customReplyText || '', 600, true);
    out.push({
      id,
      sortOrder: out.length,
      question,
      actionType,
      linkedOfferId,
      customReplyText,
      payloadKey: buildIceBreakerPayload(actionType, id, linkedOfferId),
      isActive: raw.isActive !== false,
    });
  }
  return out;
}

export function validateMatchMode(raw: unknown): IgAutomationMatchMode {
  if (raw === 'any' || raw === 'exact' || raw === 'contains') return raw;
  return 'contains';
}

export function validateTriggerType(raw: unknown): IgAutomationTriggerType {
  return raw === 'story_reply' ? 'story_reply' : 'comment';
}
