import {
  formatDmBookingTimeLabel,
  formatDmOpenDatesBlock,
  formatDmPaymentHandlesBlock,
  formatDmServiceInlineSummary,
  formatDmServiceMenuItem,
  formatDmSlotsBlock,
  formatDmTotalPrice,
  formatDmWeekdayDateLabel,
  isValidDmTemplateKey,
  renderDmTemplateSafely,
  sliceSafeUnicode,
} from '../shared/dmTemplates.ts';
import {
  computeMultiServiceQuote,
  formatCurrency,
  generateAvailableSlots,
  isWorkingDayOpen,
  toHHMM,
} from '../shared/pricing.ts';
import { getEligibleStaffForServices, pickOptimalStaffMember } from '../shared/staffAllocation.ts';
import type { CurrencyCode, DmTemplateKey, DmTemplateLang, Provider, Service } from '../shared/types.ts';
import { mapProviderRow, mapServiceRow, type BookingRow, type ProviderRow, type ServiceRow } from './db.ts';
import { normalizeArabicDigits, type WorkersAiBinding } from './receiptVision.ts';
import { addDaysYmd, computeStaffWorkloads, loadPublicStaffForProvider } from './teamAdmin.ts';

export const DEFAULT_DM_INTENT_MODEL = '@cf/meta/llama-4-scout-17b-16e-instruct';
export const DEFAULT_DM_AI_TIMEOUT_MS = 2200;

export const MAX_DM_CHUNK_CHARS = 900;
const PAGED_MENU_ITEMS_PER_PAGE = 8;
const RAPID_DM_COOLDOWN_MS = 3500;

export type DmReplyLang = 'ar' | 'en';

export type DmIntent =
  | 'book'
  | 'availability'
  | 'confirm'
  | 'cancel'
  | 'restart'
  | 'question'
  | 'handoff'
  | 'other';

export interface DmEntityExtraction {
  intent: DmIntent;
  service_index?: number | null;
  service_hint: string | null;
  date_hint: string | null;
  time_hint: string | null;
  handoff: boolean;
}

export interface DmAiParseMeta {
  ai_model: string | null;
  ai_used: boolean;
  ai_parse_ms: number | null;
  ai_fallback_reason: string | null;
}

export interface DmAiParseOptions {
  aiModel?: string;
  aiTimeoutMs?: number;
}

export interface DmConversationRow {
  id: string;
  store_slug: string;
  zernio_account_id?: string;
  sender_id: string;
  thread_id: string;
  state: string;
  draft_service_id: string;
  draft_date: string;
  draft_time: string;
  handoff_paused: number;
  last_message_at: string;
  last_inbound_message_id?: string;
  last_reply_text?: string;
  last_reply_at?: string;
  preferred_lang?: string;
  menu_page?: number;
  sender_name?: string;
  sender_username?: string;
  last_message_text?: string;
  handoff_reason?: string;
  last_booking_id?: string;
}

export interface IncomingDmInput {
  storeSlug: string;
  accountId: string;
  threadId: string;
  senderId: string;
  messageId?: string;
  senderName: string;
  senderUsername: string;
  text: string;
  origin: string;
}

export interface DmMessageRecordInput {
  conversationId: string;
  storeSlug: string;
  accountId: string;
  threadId: string;
  senderId: string;
  direction: 'inbound' | 'outbound';
  senderRole: 'client' | 'bot' | 'staff';
  senderName: string;
  bodyText: string;
  externalMessageId?: string;
  createdAt: string;
}

export async function recordDmMessage(db: D1Database, entry: DmMessageRecordInput): Promise<string> {
  const cleanBody = entry.bodyText.trim().slice(0, 1000);
  if (!cleanBody) return '';
  const id = `dmm_${crypto.randomUUID().replace(/-/g, '')}`;
  await db
    .prepare(
      `INSERT INTO dm_messages (
        id, conversation_id, store_slug, zernio_account_id, thread_id, sender_id,
        direction, sender_role, sender_name, body_text, external_message_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      entry.conversationId,
      entry.storeSlug,
      entry.accountId,
      entry.threadId,
      entry.senderId,
      entry.direction,
      entry.senderRole,
      entry.senderName.slice(0, 80),
      cleanBody,
      (entry.externalMessageId ?? '').slice(0, 128),
      entry.createdAt,
    )
    .run();
  return id;
}

export interface DmBotOutcome {
  action: 'replied' | 'booked' | 'handoff_flagged' | 'suppressed_paused' | 'coalesced' | 'skipped';
  replyText?: string;
  replyMessages?: string[];
  bookingId?: string;
  qrToken?: string;
  handoffPaused?: boolean;
  coalesced?: boolean;
  extraction?: DmEntityExtraction;
  timings?: {
    d1_load_ms: number;
    ai_parse_ms: number | null;
    bot_decision_ms: number;
    ai_model: string | null;
    ai_used: boolean;
    ai_fallback_reason: string | null;
  };
}

const WEEKDAY_SYNONYMS: ReadonlyArray<{ idx: number; en: string; ar: string; terms: string[] }> = [
  {
    idx: 0,
    en: 'Sun',
    ar: 'الأحد',
    terms: ['sunday', 'sun', 'el had', 'elhad', 'el a7ad', 'a7ad', 'الاحد', 'الأحد', 'احد', 'أحد', 'يوم الحد', 'صنداي', 'سانداي', 'صندي', 'سندي'],
  },
  {
    idx: 1,
    en: 'Monday',
    ar: 'الاثنين',
    terms: ['monday', 'mon', 'el etnen', 'eletnen', 'etnen', 'el etnin', 'etnin', 'الاثنين', 'الإثنين', 'الأثنين', 'الاتنين', 'اتنين', 'اثنين', 'منداي', 'مانداي', 'مونداي', 'موندي'],
  },
  {
    idx: 2,
    en: 'Tue',
    ar: 'الثلاثاء',
    terms: ['tuesday', 'tues', 'tue', 'el talat', 'eltalat', 'talat', 'el tlat', 'tlat', 'الثلاثاء', 'التلات', 'ثلاثاء', 'تلات', 'تيوزداي', 'تيوزدي', 'توزدي'],
  },
  {
    idx: 3,
    en: 'Wed',
    ar: 'الأربعاء',
    terms: [
      'wednesday',
      'weds',
      'wed',
      'el arb3a',
      'elarb3a',
      'arb3a',
      'arba3a',
      'el arba3a',
      'el arbaa',
      'arbaa',
      'الاربعاء',
      'الأربعاء',
      'الاربع',
      'الأربع',
      'اربعاء',
      'أربعاء',
      'اربع',
      'ودنسدي',
      'ودنزدي',
      'وينزداي',
      'وينزدي',
      'ويدنزداي',
      'ويدنزدي',
      'ونزدي',
    ],
  },
  {
    idx: 4,
    en: 'Thu',
    ar: 'الخميس',
    terms: ['thursday', 'thurs', 'thur', 'thu', 'el khamis', 'elkhamis', 'khamis', 'el 5amis', '5amis', 'الخميس', 'خميس', 'ثيرزداي', 'ثيرسدي', 'ثورزداي', 'ثرزدي'],
  },
  {
    idx: 5,
    en: 'Fri',
    ar: 'الجمعة',
    terms: ['friday', 'fri', 'el gom3a', 'elgom3a', 'gom3a', 'el gomaa', 'gomaa', 'jumaa', 'الجمعة', 'الجمعه', 'جمعة', 'جمعه', 'فرايداي', 'فرايدي'],
  },
  {
    idx: 6,
    en: 'Sat',
    ar: 'السبت',
    terms: ['saturday', 'sat', 'el sabt', 'elsabt', 'sabt', 'السبت', 'سبت', 'ساترداي', 'ساتردي', 'ستردي'],
  },
];

function parseCairoToday(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function parseCairoMinutes(): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Cairo',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const hh = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
  const mm = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
  return hh * 60 + mm;
}

function hasArabicScript(value: string): boolean {
  return /[\u0600-\u06FF]/.test(value);
}

function normalizeArabicText(input: string): string {
  return normalizeArabicDigits(input)
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .trim()
    .toLowerCase();
}

function detectReplyLanguage(
  text: string,
  convo: Pick<DmConversationRow, 'preferred_lang' | 'last_reply_text' | 'state'>,
  provider: Pick<Provider, 'name' | 'tagline'>,
  activeServices: Service[],
): DmReplyLang {
  if (hasArabicScript(text)) return 'ar';

  const cleanLower = text.trim().toLowerCase();
  // Explicit English switch / full English sentence
  if (
    /\b(hi|hello|hey|good morning|good evening|please|book|which|when|what|price|prices|pricing|how much|cost|rate|rates|fee|fees|menu|catalog|list|services|manager|human|english|thursday|wednesday|tomorrow|today|thanks|thank you|thank u|thx|perfect|great|awesome|cool|got it|change|cancel)\b/i.test(
      cleanLower,
    )
  ) {
    return 'en';
  }

  // Keep existing conversation language on short selections (e.g. "1", "2pm", "industrail", "YES")
  const prevLang: DmReplyLang | null =
    convo.preferred_lang === 'ar' || hasArabicScript(convo.last_reply_text || '')
      ? 'ar'
      : convo.preferred_lang === 'en'
        ? 'en'
        : null;
  if (prevLang && convo.state !== 'collecting') {
    return prevLang;
  }

  // Symbol/digit-only starter: check store profile language first
  if (!/[a-zA-Z]/.test(text)) {
    const storeSample = `${provider.name} ${provider.tagline} ${activeServices
      .slice(0, 4)
      .map((s) => s.title)
      .join(' ')}`;
    return hasArabicScript(storeSample) ? 'ar' : prevLang ?? 'en';
  }

  return 'en';
}

export function isPureGreeting(text: string): boolean {
  const norm = normalizeArabicText(text).replace(/[!.؟?✨❤️💕🌸🙏👋]+/g, ' ').trim();
  if (!norm) return false;
  return (
    /^(هلا+|اهلا+|اهلين|مرحبا+|السلام عليكم|سلام عليكم|سلام|ازيك|ازيكم|صباح الخير|مساء الخير|هاي+|هلو+)$/.test(
      norm,
    ) ||
    /^(hi+|hello+|hey+|helo|hola|good morning|good afternoon|good evening|gm|ge)$/.test(norm)
  );
}

const CLOSING_PHRASES = [
  'thank you so much',
  'thank you very much',
  'thank you a lot',
  'thank u so much',
  'thanks so much',
  'thanks very much',
  'thanks a lot',
  'thank you',
  'thank u',
  'got it',
  'sounds good',
  'no problem',
  'ok thanks',
  'okay thanks',
  'ok thank you',
  'alf shokr',
  'الله يعطيك العافيه',
  'الله يعطيكي العافيه',
  'يعطيك العافيه',
  'يعطيكي العافيه',
  'شكرا لك',
  'شكرا جزيلا',
  'شكرا جدا',
  'شكرا كتير',
  'شكرا كثير',
  'شكرا حبيبتي',
  'الف شكر',
  'تسلم ايدك',
  'تسلم ايديك',
  'ربنا يخليك',
  'بارك الله فيك',
  'تمام اوي',
  'حلو اوي',
];

const CLOSING_TOKENS = new Set([
  'thanks',
  'thx',
  'ty',
  'tysm',
  'perfect',
  'cool',
  'great',
  'awesome',
  'amazing',
  'alright',
  'ok',
  'okay',
  'cheers',
  'np',
  'merci',
  'shokran',
  'shukran',
  'shkran',
  'teslam',
  'teslami',
  'yislamo',
  'yeslamo',
  'tamam',
  'momtaz',
  'شكرا',
  'مرسي',
  'ميرسي',
  'تسلم',
  'تسلمي',
  'تسلميلي',
  'يسلمو',
  'تمام',
  'ممتاز',
  'حلو',
  'عاش',
  'متشكر',
  'متشكره',
  'ماشي',
  'اوكي',
]);

export function isGratitudeOrClosing(text: string): boolean {
  const norm = normalizeArabicText(text)
    .replace(/[!.؟?,،❤️✨💕🌸🙏👌👍😊🥰😍]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!norm) return false;
  let stripped = ` ${norm} `;
  let matchedPhrase = false;
  for (const phrase of CLOSING_PHRASES) {
    if (stripped.includes(` ${phrase} `)) {
      stripped = stripped.replaceAll(` ${phrase} `, ' ');
      matchedPhrase = true;
    }
  }
  const leftoverWords = stripped.trim().split(/\s+/).filter(Boolean);
  if (leftoverWords.length === 0) return matchedPhrase;
  if (leftoverWords.length > 5) return false;
  return leftoverWords.every((w) => CLOSING_TOKENS.has(w));
}

export function isExplicitChangeOrCancelRequest(text: string): boolean {
  const norm = normalizeArabicText(text);
  return (
    /\b(cancel|change|reschedule|modify)\b/.test(norm) ||
    /(الغاء|تعديل|تغيير)/.test(norm)
  );
}

export function isExplicitRestartMessage(text: string): boolean {
  const clean = text.trim().toLowerCase();
  return (
    clean === '/book' ||
    /\b(restart|start over|new booking|book again)\b/.test(clean) ||
    /(احجز تاني|حجز جديد|ابدأ حجز|ابدا حجز)/.test(clean)
  );
}

export function isNextMenuPageRequest(text: string): boolean {
  const clean = normalizeArabicText(text).replace(/[!.؟?]+/g, ' ').trim();
  return (
    /^(more|next|next page|show more|more services)$/.test(clean) ||
    /^(التالي|المزيد|باقي|باقي الخدمات|الخدمات الباقيه|كمل|عرض المزيد|صفحه تاليه|الصفحه التاليه)$/.test(clean)
  );
}

/**
 * Detects EN / AR / Franco-Arab inquiries about service prices, pricing lists, or offered services
 * so the DM bot replies directly with the store's real numbered service & price menu instead of handing off.
 */
export function isPriceOrMenuInquiry(text: string): boolean {
  const norm = normalizeArabicText(text)
    .replace(/(?:اهلا|مرحبا)\s+(?:بكم|بيكم)/g, ' ')
    .replace(/[!.؟?,،"'():-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!norm) return false;

  if (
    /\b(price|prices|pricing|price\s*list|rate|rates|fee|fees|cost|how\s+much|menu|catalog|catalogue|service\s*list|services\s*list)\b/i.test(
      norm,
    ) ||
    /\bwhat\s+(?:are\s+(?:the\s+|your\s+|ur\s+)?(?:prices|services|rates)|services\s+do\s+(?:you|u)\s+(?:have|offer))\b/i.test(
      norm,
    ) ||
    /^(?:services|list|offers|packages)\s*$/i.test(norm) ||
    /\b(bkm|bkam|bekam|bikam|as3ar|as3r|el\s*as3ar|se3r|se3rak|el\s*se3r)\b/i.test(norm)
  ) {
    return true;
  }

  if (
    /(الاسعار|اسعاركم|اسعارك|اسعار|قائمه الاسعار|قائمه الخدمات|التسعيره|تسعيره|التكلفه|المنيو|بكام|كم السعر|كم سعر|الخدمات المتاحه|ايه الخدمات|ايه اسعار|شو الاسعار|شنو الاسعار|عايز الاسعار|عايزه الاسعار|ابعت الاسعار|ارسل الاسعار)/.test(
      norm,
    )
  ) {
    return true;
  }

  return /(?:^|\s)(بكم|سعر|السعر|سعره|سعرها|تكلفه|ثمن|تمن|تمنها|خدمات|الخدمات|خدماتكم|خدماتك)(?=$|\s)/.test(
    norm,
  );
}

export function isGeneralCatalogPriceRequest(text: string): boolean {
  if (!isPriceOrMenuInquiry(text)) return false;
  const norm = normalizeArabicText(text)
    .replace(/[!.؟?,،"'():-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (
    /\b(prices|pricing|price\s*list|rates|fees|menu|catalog|catalogue|service\s*list|services\s*list|services|offers|packages|as3ar|el\s*as3ar)\b/i.test(
      norm,
    ) ||
    /(الاسعار|اسعاركم|اسعارك|اسعار|قائمه الاسعار|قائمه الخدمات|التسعيره|المنيو|الخدمات المتاحه|ايه الخدمات|الخدمات|خدماتكم|خدماتك)/.test(
      norm,
    )
  );
}

export function isObviousHandoffRequest(text: string): boolean {
  const clean = text.trim().toLowerCase();
  return (
    /\b(manager|human|staff|representative|agent|support|complaint|refund|owner|talk to someone|speak to (a )?(manager|person|human|staff)|real person)\b/.test(
      clean,
    ) || /(مدير|خدمة عملاء|موظف|بني آدم|حد يرد|شكوى|استرداد|شكوي)/.test(clean)
  );
}

export function isRejectionOrCancel(text: string): boolean {
  const clean = text.trim().toLowerCase();
  return (
    /^(no|nope|nah|cancel|stop|nevermind|never mind|wait|change)[!. ]*$/.test(clean) ||
    /\b(cancel booking|change (time|date|service)|not that)\b/.test(clean) ||
    /^(لا|لأ|الغاء|إلغاء|مش عايز|تغيير|تعديل)[!. ]*$/.test(clean) ||
    isExplicitChangeOrCancelRequest(clean)
  );
}

export function isAffirmativeConfirmation(text: string): boolean {
  const clean = text.trim().toLowerCase();
  if (isRejectionOrChangeSafe(clean)) return false;
  return (
    /^(yes|yep|yeah|ok|okay|sure|confirm|confirmed|book it|lock it|go ahead|sounds good|do it|yes please)[!. ]*$/.test(
      clean,
    ) ||
    /^(yes|ok|sure),?\s*(confirm|please|book it)[!. ]*$/.test(clean) ||
    /\b(yes confirm|confirm booking)\b/.test(clean) ||
    /^(تمام|أكيد|اكيد|ايوه|أيوه|نعم|موافق|احجز|تأكيد|تاكيد|اكيد تمام|تمام احجز|أكد الحجز|اكد الحجز)[!. ]*$/.test(
      clean,
    )
  );
}

function isRejectionOrChangeSafe(clean: string): boolean {
  return isRejectionOrCancel(clean) || clean.includes('?') || clean.includes('؟');
}

function isValidYmd(year: number, month: number, day: number): boolean {
  if (year < 2020 || year > 2099 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
}

function formatYmdParts(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function resolveDateHintToYmd(hint: string | null | undefined, nowCairoDate: string): string | null {
  if (!hint) return null;
  const clean = normalizeArabicDigits(hint).trim().toLowerCase();
  if (!clean) return null;

  // 1. YYYY-MM-DD or YYYY/MM/DD
  const ymdMatch = /(?:^|[^\d])(20\d{2})[-/](\d{1,2})[-/](\d{1,2})(?:$|[^\d])/.exec(clean);
  if (ymdMatch) {
    const y = Number(ymdMatch[1]);
    const m = Number(ymdMatch[2]);
    const d = Number(ymdMatch[3]);
    if (isValidYmd(y, m, d)) return formatYmdParts(y, m, d);
  }

  // 2. DD-MM-YYYY or DD/MM/YYYY
  const dmyFullMatch = /(?:^|[^\d])(\d{1,2})[-/](\d{1,2})[-/](20\d{2})(?:$|[^\d])/.exec(clean);
  if (dmyFullMatch) {
    const d = Number(dmyFullMatch[1]);
    const m = Number(dmyFullMatch[2]);
    const y = Number(dmyFullMatch[3]);
    if (isValidYmd(y, m, d)) return formatYmdParts(y, m, d);
  }

  // 3. DD-MM or DD/MM (not followed by -YYYY)
  const dmShortMatch = /(?:^|[^\d])(\d{1,2})[-/](\d{1,2})(?![-/]\d)(?:$|[^\d])/.exec(clean);
  if (dmShortMatch) {
    const d = Number(dmShortMatch[1]);
    const m = Number(dmShortMatch[2]);
    const baseYear = Number(nowCairoDate.slice(0, 4));
    if (isValidYmd(baseYear, m, d)) {
      const candidate = formatYmdParts(baseYear, m, d);
      if (candidate < nowCairoDate && Number(nowCairoDate.slice(5, 7)) >= 11 && m <= 2 && isValidYmd(baseYear + 1, m, d)) {
        return formatYmdParts(baseYear + 1, m, d);
      }
      return candidate;
    }
  }

  if (/\btoday\b|اليوم|النهارده|النهاردة|توداي|\bel\s*naharda\b|\bnaharda\b/.test(clean)) return nowCairoDate;
  if (/\bday after tomorrow\b|بعد بكرة|بعد بكره|بعد غد|\b(?:ba3d|baad|b3d)\s*(?:bokra|bukra)\b/.test(clean)) {
    return addDaysYmd(nowCairoDate, 2);
  }
  if (/\btomorrow\b|بكرة|بكره|غدا|غداً|تومورو|\b(?:bokra|bukra)\b/.test(clean)) {
    return addDaysYmd(nowCairoDate, 1);
  }

  let targetDayIdx: number | null = null;
  for (const entry of WEEKDAY_SYNONYMS) {
    if (
      entry.terms.some((term) => {
        if (/^[a-z0-9\s]+$/.test(term)) {
          return new RegExp(`\\b${term.replace(/\s+/g, '\\s+')}\\b`, 'i').test(clean);
        }
        return clean.includes(term);
      })
    ) {
      targetDayIdx = entry.idx;
      break;
    }
  }
  if (targetDayIdx === null) return null;

  const [y, m, d] = nowCairoDate.split('-').map(Number);
  const baseIdx = new Date(Date.UTC(y, (m || 1) - 1, d || 1)).getUTCDay();
  let delta = (targetDayIdx - baseIdx + 7) % 7;
  if (delta === 0 && /(\bnext\b|الجاي|الجاية|القادم|القادمة)/.test(clean)) delta = 7;
  return addDaysYmd(nowCairoDate, delta);
}

export function resolveTimeHintToHHMM(hint: string | null | undefined): string | null {
  if (!hint) return null;
  const normalized = normalizeArabicDigits(hint).trim().toLowerCase();
  // Strip explicit dates so DD-MM-YYYY / YYYY-MM-DD digits are never matched as times
  const clean = normalized
    .replace(/20\d{2}[-/]\d{1,2}[-/]\d{1,2}/g, ' ')
    .replace(/\d{1,2}[-/]\d{1,2}(?:[-/]20\d{2})?/g, ' ')
    .trim();
  if (!clean) return null;

  const amPmMatch =
    /(?:^|[^\d])(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.?|p\.m\.?|ص|م|صباحا|صباحاً|الصبح|مساء|مساءً|بالليل|بليل|ظهرا|ظهراً|الظهر|الضهر|عصرا|عصراً|العصر)(?=$|[\s.,!?،])/i.exec(
      clean,
    );
  if (amPmMatch) {
    let h = Number(amPmMatch[1]);
    const min = Number(amPmMatch[2] ?? '0');
    const mer = amPmMatch[3];
    if (min < 0 || min > 59 || h < 1 || h > 12) return null;
    const isPm =
      mer.startsWith('p') ||
      mer === 'م' ||
      mer.startsWith('مسا') ||
      mer.startsWith('ظهر') ||
      mer.startsWith('الظهر') ||
      mer.startsWith('الضهر') ||
      mer.startsWith('عصر') ||
      mer.startsWith('العصر') ||
      mer.includes('ليل');
    if (isPm && h < 12) h += 12;
    if (!isPm && h === 12) h = 0;
    return toHHMM(h * 60 + min);
  }

  const hhmmMatch = /\b([01]?\d|2[0-3]):([0-5]\d)\b/.exec(clean);
  if (hhmmMatch) {
    return `${String(Number(hhmmMatch[1])).padStart(2, '0')}:${hhmmMatch[2]}`;
  }

  const bareHour = /^(?:at\s+|الساعة\s+|الساعه\s+|el\s*sa3a\s+|sa3a\s+)?([01]?\d|2[0-3])$/.exec(clean);
  if (bareHour) {
    let h = Number(bareHour[1]);
    if (h >= 1 && h <= 8) h += 12;
    return `${String(h).padStart(2, '0')}:00`;
  }

  const inlinePrefixedHour = /(?:^|[^\d])(?:at|الساعة|الساعه|el\s*sa3a|sa3a)\s+([01]?\d|2[0-3])(?=$|[\s.,!?،])/.exec(clean);
  if (inlinePrefixedHour) {
    let h = Number(inlinePrefixedHour[1]);
    if (h >= 1 && h <= 8) h += 12;
    return `${String(h).padStart(2, '0')}:00`;
  }

  return null;
}

function editDistanceBounded(a: string, b: string, maxDist = 2): number {
  if (Math.abs(a.length - b.length) > maxDist) return maxDist + 1;
  const dp: number[] = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = i - 1;
    dp[0] = i;
    let rowMin = dp[0];
    for (let j = 1; j <= b.length; j++) {
      const temp = dp[j];
      if (a[i - 1] === b[j - 1]) {
        dp[j] = prev;
      } else {
        dp[j] = 1 + Math.min(prev, dp[j], dp[j - 1]);
      }
      prev = temp;
      if (dp[j] < rowMin) rowMin = dp[j];
    }
    if (rowMin > maxDist) return maxDist + 1;
  }
  return dp[b.length];
}

function parseNumericMenuSelection(text: string, maxItems: number): number | null {
  const norm = normalizeArabicDigits(text).trim();
  const match = /^(?:رقم\s*|option\s*|#)?(\d{1,3})(?:\s*[.)])?$/i.exec(norm);
  if (!match) return null;
  const idx = Number(match[1]);
  return idx >= 1 && idx <= maxItems ? idx : null;
}

const SERVICE_MATCH_STOPWORDS = new Set([
  'at',
  'on',
  'in',
  'to',
  'for',
  'the',
  'and',
  'or',
  'am',
  'pm',
  'yes',
  'no',
  'ok',
  'okay',
  'book',
  'slot',
  'time',
  'day',
  'من',
  'في',
  'على',
  'الي',
  'الى',
  'عن',
  'مع',
  'يوم',
  'الساعة',
  'الساعه',
  'عايز',
  'اريد',
  'احجز',
  'حجز',
  'نعم',
  'تمام',
  'تاكيد',
  'تأكيد',
]);

export function matchServicesByHint(hint: string | null | undefined, activeServices: Service[]): Service[] {
  if (!hint) return [];
  const clean = normalizeArabicText(hint);
  if (!clean) return [];
  const tokens = clean
    .split(/[\s,/&+]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !SERVICE_MATCH_STOPWORDS.has(t));
  if (tokens.length === 0) return [];

  const scored: Array<{ svc: Service; score: number }> = [];
  for (const svc of activeServices) {
    const title = normalizeArabicText(svc.title ?? '');
    const cat = normalizeArabicText(svc.category ?? '');
    const desc = normalizeArabicText(svc.description ?? '');
    const titleWords = title.split(/[\s/&,+]+/).filter((w) => w.length >= 2);
    let score = 0;

    if (title === clean) score += 100;
    else if (clean.length >= 4 && title.includes(clean)) score += 60;
    if (cat === clean || (clean.length >= 4 && cat.includes(clean))) score += 40;

    for (const tok of tokens) {
      if (titleWords.includes(tok)) {
        score += 30;
      } else if (tok.length >= 3 && title.includes(tok)) {
        score += 20;
      } else if (cat.split(/[\s/&,+]+/).includes(tok) || (tok.length >= 3 && cat.includes(tok))) {
        score += 15;
      } else if (tok.length >= 4 && desc.includes(tok)) {
        score += 5;
      } else if (tok.length >= 4) {
        // Resilient typo matching (e.g. "industrial" -> "industrail", "forward" -> "forword")
        const maxDist = tok.length >= 7 ? 2 : 1;
        const bestDist = titleWords.reduce(
          (best, w) => (w.length >= 3 ? Math.min(best, editDistanceBounded(tok, w, maxDist)) : best),
          maxDist + 1,
        );
        if (bestDist <= maxDist) {
          score += bestDist === 1 ? 18 : 12;
        }
      }
    }
    if (score > 0) scored.push({ svc, score });
  }

  scored.sort((a, b) => b.score - a.score || a.svc.sortOrder - b.svc.sortOrder);
  return scored.map((s) => s.svc);
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)?.[1] ?? trimmed;
  const start = fenced.indexOf('{');
  const end = fenced.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(fenced.slice(start, end + 1)) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function extractAiJsonObject(raw: unknown): Record<string, unknown> | null {
  if (typeof raw === 'string') return parseJsonObject(raw);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.response !== undefined) {
    if (typeof obj.response === 'string') return parseJsonObject(obj.response);
    if (obj.response && typeof obj.response === 'object' && !Array.isArray(obj.response)) {
      return obj.response as Record<string, unknown>;
    }
  }
  if (Array.isArray(obj.choices) && obj.choices.length > 0) {
    const first = obj.choices[0] as Record<string, unknown> | undefined;
    const msg = first?.message as Record<string, unknown> | undefined;
    const content = msg?.content;
    if (typeof content === 'string') return parseJsonObject(content);
    if (content && typeof content === 'object' && !Array.isArray(content)) {
      return content as Record<string, unknown>;
    }
  }
  if (typeof obj.intent === 'string') {
    return obj;
  }
  return null;
}

const ALLOWED_DM_INTENTS: readonly DmIntent[] = [
  'book',
  'availability',
  'confirm',
  'cancel',
  'restart',
  'question',
  'handoff',
  'other',
];

const EXPLICIT_NUMERIC_DATE_RE = /(?:^|[^\d])(?:20\d{2}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]20\d{2})(?:$|[^\d])/;

export function sanitizeParsedAiExtraction(
  parsed: Record<string, unknown>,
  activeServices: Service[],
  nowCairoDate: string,
): DmEntityExtraction {
  const intentRaw = String(parsed.intent ?? '').trim().toLowerCase() as DmIntent;
  const handoffFlag =
    parsed.handoff === true ||
    (typeof parsed.handoff === 'string' && /^(true|yes|1)$/i.test(parsed.handoff.trim()));
  const handoff = handoffFlag || intentRaw === 'handoff';
  const intent: DmIntent = handoff
    ? 'handoff'
    : ALLOWED_DM_INTENTS.includes(intentRaw)
      ? intentRaw
      : 'other';

  // Enforce strict bounds [1..activeServices.length] on AI service_index; reject out-of-range hallucinations
  let boundedIndex: number | null = null;
  if (typeof parsed.service_index === 'number' && Number.isFinite(parsed.service_index) && activeServices.length > 0) {
    const intIdx = Math.trunc(parsed.service_index);
    if (intIdx >= 1 && intIdx <= activeServices.length) {
      boundedIndex = intIdx;
    }
  }

  let serviceHint =
    typeof parsed.service_hint === 'string' && parsed.service_hint.trim()
      ? parsed.service_hint.trim().slice(0, 80)
      : null;
  // Strip any hallucinated currency amounts, URLs, or handles from service_hint
  if (serviceHint && /\b\d[\d,.]*\s*(?:EGP|SDG)\b|https?:\/\/|@instapay/i.test(serviceHint)) {
    serviceHint = null;
  }
  if (boundedIndex !== null) {
    serviceHint = activeServices[boundedIndex - 1]?.title ?? serviceHint;
  }

  const rawDateHint =
    typeof parsed.date_hint === 'string' && parsed.date_hint.trim()
      ? parsed.date_hint.trim().slice(0, 40)
      : null;
  const validDateHint = rawDateHint ? resolveDateHintToYmd(rawDateHint, nowCairoDate) : null;

  const rawTimeHint =
    typeof parsed.time_hint === 'string' && parsed.time_hint.trim()
      ? parsed.time_hint.trim().slice(0, 30)
      : null;
  const validTimeHint =
    rawTimeHint && resolveTimeHintToHHMM(rawTimeHint) !== null ? rawTimeHint : null;

  // Return strictly allowlisted fields ONLY (reject/ignore hallucinated prices, slots, or payment handles)
  return {
    intent,
    service_index: boundedIndex,
    service_hint: serviceHint,
    date_hint: validDateHint,
    time_hint: validTimeHint,
    handoff,
  };
}

function heuristicFallbackExtraction(text: string, activeServices: Service[], nowCairoDate: string): DmEntityExtraction {
  const clean = text.trim().toLowerCase();
  if (isObviousHandoffRequest(clean)) {
    return { intent: 'handoff', service_index: null, service_hint: null, date_hint: null, time_hint: null, handoff: true };
  }
  if (isExplicitRestartMessage(clean)) {
    return { intent: 'restart', service_index: null, service_hint: null, date_hint: null, time_hint: null, handoff: false };
  }
  if (isRejectionOrCancel(clean)) {
    return { intent: 'cancel', service_index: null, service_hint: null, date_hint: null, time_hint: null, handoff: false };
  }
  if (isAffirmativeConfirmation(clean)) {
    return { intent: 'confirm', service_index: null, service_hint: null, date_hint: null, time_hint: null, handoff: false };
  }
  if (isGratitudeOrClosing(clean)) {
    return { intent: 'other', service_index: null, service_hint: null, date_hint: null, time_hint: null, handoff: false };
  }

  const numericMenuIdx = parseNumericMenuSelection(text, activeServices.length);
  if (numericMenuIdx !== null) {
    return {
      intent: 'book',
      service_index: numericMenuIdx,
      service_hint: activeServices[numericMenuIdx - 1]?.title ?? null,
      date_hint: null,
      time_hint: null,
      handoff: false,
    };
  }

  let matchedServiceHint: string | null = null;
  let matchedIndex: number | null = null;
  const matches = matchServicesByHint(text, activeServices);
  if (matches.length > 0) {
    matchedServiceHint = matches.length === 1 ? matches[0].title : text.trim();
    if (matches.length === 1) {
      const idx0 = activeServices.findIndex((s) => s.id === matches[0].id);
      if (idx0 >= 0) matchedIndex = idx0 + 1;
    }
  }

  const parsedDate = resolveDateHintToYmd(text, nowCairoDate);
  const parsedTime = resolveTimeHintToHHMM(text);

  const priceInquiry = isPriceOrMenuInquiry(text);
  const isBookingIntent = Boolean(
    matchedServiceHint ||
      parsedDate ||
      parsedTime ||
      isPureGreeting(text) ||
      priceInquiry ||
      /\b(book|appointment|slot|available|services|menu|prices|bokra|sa3a|حجز|احجز|موعد|مواعيد)\b/i.test(
        clean,
      ),
  );
  return {
    intent: isBookingIntent ? 'book' : clean.includes('?') || clean.includes('؟') ? 'question' : 'other',
    service_index: matchedIndex,
    service_hint: matchedServiceHint,
    date_hint: parsedDate ? text.trim() : null,
    time_hint: parsedTime,
    handoff: false,
  };
}

function tryDeterministicFastPath(
  messageText: string,
  activeServices: Service[],
  nowCairoDate: string,
): DmEntityExtraction | null {
  if (isObviousHandoffRequest(messageText)) {
    return { intent: 'handoff', service_index: null, service_hint: null, date_hint: null, time_hint: null, handoff: true };
  }
  if (isExplicitRestartMessage(messageText)) {
    return { intent: 'restart', service_index: null, service_hint: null, date_hint: null, time_hint: null, handoff: false };
  }
  if (isRejectionOrCancel(messageText)) {
    return { intent: 'cancel', service_index: null, service_hint: null, date_hint: null, time_hint: null, handoff: false };
  }
  if (isAffirmativeConfirmation(messageText)) {
    return { intent: 'confirm', service_index: null, service_hint: null, date_hint: null, time_hint: null, handoff: false };
  }
  if (isGratitudeOrClosing(messageText)) {
    return { intent: 'other', service_index: null, service_hint: null, date_hint: null, time_hint: null, handoff: false };
  }
  if (isNextMenuPageRequest(messageText) || isPureGreeting(messageText)) {
    return { intent: 'book', service_index: null, service_hint: null, date_hint: null, time_hint: null, handoff: false };
  }
  if (isPriceOrMenuInquiry(messageText)) {
    const matches = matchServicesByHint(messageText, activeServices);
    const matchedSvc = matches.length === 1 ? matches[0] : null;
    const idx0 = matchedSvc ? activeServices.findIndex((s) => s.id === matchedSvc.id) : -1;
    return {
      intent: 'book',
      service_index: idx0 >= 0 ? idx0 + 1 : null,
      service_hint: matchedSvc ? matchedSvc.title : null,
      date_hint: resolveDateHintToYmd(messageText, nowCairoDate),
      time_hint: resolveTimeHintToHHMM(messageText),
      handoff: false,
    };
  }

  const menuIdx = parseNumericMenuSelection(messageText, activeServices.length);
  if (menuIdx !== null) {
    return {
      intent: 'book',
      service_index: menuIdx,
      service_hint: activeServices[menuIdx - 1]?.title ?? null,
      date_hint: null,
      time_hint: null,
      handoff: false,
    };
  }

  // Explicit numeric dates (YYYY-MM-DD / DD-MM-YYYY, including Arabic-Indic digits) skip AI cleanly unless open question
  const normDigits = normalizeArabicDigits(messageText).trim();
  if (EXPLICIT_NUMERIC_DATE_RE.test(normDigits) && !messageText.includes('?') && !messageText.includes('؟')) {
    const resolvedDate = resolveDateHintToYmd(normDigits, nowCairoDate);
    if (resolvedDate) {
      const resolvedTime = resolveTimeHintToHHMM(normDigits);
      const matches = matchServicesByHint(messageText, activeServices);
      const matchedSvc = matches.length === 1 ? matches[0] : null;
      const idx0 = matchedSvc ? activeServices.findIndex((s) => s.id === matchedSvc.id) : -1;
      return {
        intent: 'book',
        service_index: idx0 >= 0 ? idx0 + 1 : null,
        service_hint: matchedSvc ? matchedSvc.title : null,
        date_hint: resolvedDate,
        time_hint: resolvedTime,
        handoff: false,
      };
    }
  }

  // Pure standalone time (e.g. "10:00", "2pm", "٢ العصر") or single explicit date/weekday token without leftover prose
  const compactNorm = normDigits.toLowerCase().trim();
  const standaloneTime = resolveTimeHintToHHMM(compactNorm);
  if (
    standaloneTime &&
    /^(?:at\s+|الساعة\s+|الساعه\s+|el\s*sa3a\s+|sa3a\s+)?\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.?|p\.m\.?|ص|م|صباحا|صباحاً|الصبح|مساء|مساءً|بالليل|بليل|ظهرا|ظهراً|الظهر|الضهر|عصرا|عصراً|العصر)?$/i.test(
      compactNorm,
    )
  ) {
    return {
      intent: 'book',
      service_index: null,
      service_hint: null,
      date_hint: null,
      time_hint: standaloneTime,
      handoff: false,
    };
  }

  const standaloneDate = resolveDateHintToYmd(compactNorm, nowCairoDate);
  if (standaloneDate && compactNorm.split(/\s+/).length <= 2 && !compactNorm.includes('?') && !compactNorm.includes('؟')) {
    return {
      intent: 'book',
      service_index: null,
      service_hint: null,
      date_hint: standaloneDate,
      time_hint: null,
      handoff: false,
    };
  }

  return null;
}

/**
 * Uses Workers AI (env.AI) strictly for structured intent + entity extraction.
 * Deterministic fast-path runs first; Workers AI is bounded by timeout and strictly validated.
 * Never fabricates services, prices, slots, or payment handles.
 */
export async function extractDmIntentWithAi(
  ai: WorkersAiBinding | undefined,
  messageText: string,
  activeServices: Service[],
  nowCairoDate: string,
  onMeta?: (meta: DmAiParseMeta) => void,
  options?: DmAiParseOptions,
): Promise<DmEntityExtraction> {
  const report = (meta: DmAiParseMeta) => {
    onMeta?.(meta);
  };

  const fastPath = tryDeterministicFastPath(messageText, activeServices, nowCairoDate);
  if (fastPath) {
    report({
      ai_model: null,
      ai_used: false,
      ai_parse_ms: null,
      ai_fallback_reason: null,
    });
    return fastPath;
  }

  const configuredModel = (options?.aiModel || '').trim() || DEFAULT_DM_INTENT_MODEL;
  const timeoutMs = Math.max(20, options?.aiTimeoutMs ?? DEFAULT_DM_AI_TIMEOUT_MS);

  if (!ai) {
    report({
      ai_model: configuredModel,
      ai_used: false,
      ai_parse_ms: null,
      ai_fallback_reason: 'ai_unavailable',
    });
    return heuristicFallbackExtraction(messageText, activeServices, nowCairoDate);
  }

  const aiStart = Date.now();
  const numberedCatalog = activeServices
    .slice(0, 40)
    .map((s, idx) => `${idx + 1}. ${s.title}${s.category ? ` (${s.category})` : ''}`)
    .join('\n');

  const systemPrompt = [
    'Extract booking intent & entities from salon Instagram DMs (English, Egyptian Arabic, Franco-Arab). Return JSON ONLY.',
    'Do NOT generate replies, prices, available slots, or payment handles.',
    `If a service matches the catalog, set service_index to its 1-based number (1..${activeServices.length || 1}); otherwise null.`,
    'Any inquiry asking about prices, price list, cost, menu, or available services MUST return "intent":"book","handoff":false (NEVER "question" or "handoff").',
    'Few-shot examples:',
    'User: "bokra silk press 2pm" -> {"intent":"book","service_index":1,"service_hint":"Silk Press","date_hint":"tomorrow","time_hint":"2pm","handoff":false}',
    'User: "عايز اخرم ودني ودنسدي الساعة 3" -> {"intent":"book","service_index":1,"service_hint":"piercings","date_hint":"wednesday","time_hint":"3pm","handoff":false}',
    'User: "الاسعار ايه؟ / what are your prices?" -> {"intent":"book","service_index":null,"service_hint":null,"date_hint":null,"time_hint":null,"handoff":false}',
    'User: "el arb3a forword helix?" -> {"intent":"availability","service_index":4,"service_hint":"forword helix","date_hint":"wednesday","time_hint":null,"handoff":false}',
    'User: "شكرا تمام" -> {"intent":"other","service_index":null,"service_hint":null,"date_hint":null,"time_hint":null,"handoff":false}',
  ].join('\n');

  const userPrompt = [
    `Today in Cairo: ${nowCairoDate}`,
    `Catalog (${activeServices.length} active services):`,
    numberedCatalog || '(none)',
    `Client message: ${JSON.stringify(messageText.slice(0, 500))}`,
  ].join('\n');

  const payload: Record<string, unknown> = {
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    response_format: {
      type: 'json_schema',
      json_schema: {
        type: 'object',
        properties: {
          intent: {
            type: 'string',
            enum: ['book', 'availability', 'confirm', 'cancel', 'restart', 'question', 'handoff', 'other'],
          },
          service_index: { type: ['integer', 'null'] },
          service_hint: { type: ['string', 'null'] },
          date_hint: { type: ['string', 'null'] },
          time_hint: { type: ['string', 'null'] },
          handoff: { type: 'boolean' },
        },
        required: ['intent', 'service_index', 'service_hint', 'date_hint', 'time_hint', 'handoff'],
        additionalProperties: false,
      },
    },
    max_tokens: 180,
    temperature: 0,
  };

  let fallbackReason: string | null = null;
  let timerId: ReturnType<typeof setTimeout> | undefined;
  try {
    const raw = await Promise.race([
      ai.run(configuredModel, payload),
      new Promise<never>((_, reject) => {
        timerId = setTimeout(() => {
          reject(new Error('AI_PARSE_TIMEOUT'));
        }, timeoutMs);
      }),
    ]);

    const parsed = extractAiJsonObject(raw);
    const parseMs = Math.max(0, Date.now() - aiStart);
    if (parsed) {
      report({
        ai_model: configuredModel,
        ai_used: true,
        ai_parse_ms: parseMs,
        ai_fallback_reason: null,
      });
      return sanitizeParsedAiExtraction(parsed, activeServices, nowCairoDate);
    }
    fallbackReason = 'invalid_json';
  } catch (err) {
    fallbackReason = err instanceof Error && err.message === 'AI_PARSE_TIMEOUT' ? 'timeout' : 'error';
  } finally {
    if (timerId !== undefined) clearTimeout(timerId);
  }

  report({
    ai_model: configuredModel,
    ai_used: true,
    ai_parse_ms: Math.max(0, Date.now() - aiStart),
    ai_fallback_reason: fallbackReason ?? 'error',
  });
  return heuristicFallbackExtraction(messageText, activeServices, nowCairoDate);
}

function summarizeServiceOption(provider: Provider, svc: Service, lang: DmReplyLang = 'en'): string {
  const quote = computeMultiServiceQuote(provider, [svc]);
  return formatDmServiceInlineSummary({
    title: svc.title,
    totalPrice: quote.totalPrice,
    currency: quote.currency as CurrencyCode,
    durationMinutes: quote.totalDurationMinutes,
    lang,
  });
}

export function splitTextToMaxChars(text: string, maxChars = MAX_DM_CHUNK_CHARS): string[] {
  const clean = text.trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  const chunks: string[] = [];
  const lines = clean.split('\n');
  let cur = '';
  for (const rawLine of lines) {
    let line = rawLine;
    while (line.length > maxChars) {
      const piece = sliceSafeUnicode(line, maxChars);
      const breakIdx = piece.lastIndexOf(' ');
      const cutAt = breakIdx > Math.floor(maxChars * 0.6) ? breakIdx : piece.length;
      const part = piece.slice(0, cutAt).trimEnd();
      if (cur) {
        chunks.push(cur.trimEnd());
        cur = '';
      }
      if (part) chunks.push(part);
      line = line.slice(part.length).trimStart();
    }
    const candidate = cur ? `${cur}\n${line}` : line;
    if (candidate.length <= maxChars) {
      cur = candidate;
    } else {
      if (cur.trim()) chunks.push(cur.trimEnd());
      cur = line;
    }
  }
  if (cur.trim()) chunks.push(cur.trimEnd());
  return chunks.filter(Boolean);
}

function composeMenuChunk(header: string, lines: string[], footer: string): string {
  const top = header.trimEnd();
  const body = lines.join('\n');
  const combinedTop = top && body ? `${top}\n${body}` : top || body;
  const tail = footer.trim();
  if (!tail) return combinedTop.trim();
  return combinedTop ? `${combinedTop}\n\n${tail}`.trim() : tail;
}

export function buildServiceMenuMessages(opts: {
  provider: Provider;
  entries: Array<{ index1Based: number; service: Service }>;
  lang: DmReplyLang;
  customGreeting?: string | null;
  clientName: string;
  extraNotes?: string[];
  menuMode?: 'chunked' | 'paged';
  page?: number;
  maxChars?: number;
}): {
  messages: string[];
  currentPage: number;
  totalPages: number;
  hasMorePages: boolean;
} {
  const maxChars = Math.max(250, opts.maxChars ?? MAX_DM_CHUNK_CHARS);
  const mode = opts.menuMode ?? opts.provider.dmMenuMode ?? 'chunked';
  const lineLimit = Math.max(60, maxChars - 80);

  const itemLines = opts.entries.map((entry) => {
    const quote = computeMultiServiceQuote(opts.provider, [entry.service]);
    const raw = formatDmServiceMenuItem({
      index1Based: entry.index1Based,
      title: entry.service.title,
      totalPrice: quote.totalPrice,
      currency: quote.currency as CurrencyCode,
      durationMinutes: quote.totalDurationMinutes,
      lang: opts.lang,
    });
    return raw.length > lineLimit ? `${sliceSafeUnicode(raw, lineLimit - 1)}…` : raw;
  });

  if (itemLines.length === 0) {
    return { messages: [], currentPage: 0, totalPages: 1, hasMorePages: false };
  }

  const SENTINEL = 'ZAHYA_MENU_SERVICES_TOKEN_8472';
  const shell = renderDmTemplateSafely({
    key: 'greeting',
    lang: opts.lang,
    customBody: opts.customGreeting,
    values: {
      client_name: opts.clientName,
      store_name: opts.provider.name,
      services_list: SENTINEL,
    },
  });

  const markerIdx = shell.indexOf(SENTINEL);
  let header = markerIdx >= 0 ? shell.slice(0, markerIdx).trimEnd() : shell.trim();
  const rawAfter = markerIdx >= 0 ? shell.slice(markerIdx + SENTINEL.length).trim() : '';
  const extraTail = (opts.extraNotes ?? []).filter(Boolean).join('\n');
  let footer = [rawAfter, extraTail].filter(Boolean).join('\n').trim();

  // Ensure header alone never crowds out service items inside a chunk
  if (header.length > Math.floor(maxChars * 0.5)) {
    header = `${sliceSafeUnicode(header, Math.floor(maxChars * 0.5) - 1)}…`;
  }
  if (footer.length > Math.floor(maxChars * 0.45)) {
    footer = `${sliceSafeUnicode(footer, Math.floor(maxChars * 0.45) - 1)}…`;
  }

  const contHeader = opts.lang === 'ar' ? 'تابع الخدمات المتاحة:' : 'More services:';

  if (mode === 'paged') {
    const nextHint =
      opts.lang === 'ar'
        ? 'اكتب رقم الخدمة أو اسمها، أو اكتب "التالي" لعرض باقي الخدمات.'
        : 'Reply with a service number/name, or type "next" for more services.';
    const pages: string[][] = [];
    let curPage: string[] = [];

    for (const line of itemLines) {
      const pageHeader = pages.length === 0 ? header : contHeader;
      const pageFooter =
        pages.length === 0
          ? [footer, nextHint].filter(Boolean).join('\n')
          : [`(${pages.length + 1})`, nextHint].join('\n');
      const cand = composeMenuChunk(pageHeader, [...curPage, line], pageFooter);
      if (curPage.length > 0 && (curPage.length >= PAGED_MENU_ITEMS_PER_PAGE || cand.length > maxChars)) {
        pages.push(curPage);
        curPage = [line];
      } else {
        curPage.push(line);
      }
    }
    if (curPage.length > 0) pages.push(curPage);

    const totalPages = pages.length;
    const safePage = ((Math.trunc(opts.page ?? 0) % totalPages) + totalPages) % totalPages;
    const chosenLines = pages[safePage];
    const chosenHeader =
      totalPages > 1
        ? safePage === 0
          ? `${header}${header ? '\n' : ''}(${opts.lang === 'ar' ? `صفحة 1/${totalPages}` : `Page 1/${totalPages}`})`
          : `${opts.lang === 'ar' ? `تابع الخدمات (صفحة ${safePage + 1}/${totalPages}):` : `More services (Page ${safePage + 1}/${totalPages}):`}`
        : header;
    const chosenFooter = totalPages > 1 ? [footer, nextHint].filter(Boolean).join('\n') : footer;
    const pageBody = composeMenuChunk(chosenHeader, chosenLines, chosenFooter);
    const hardClamped = splitTextToMaxChars(pageBody, maxChars);
    return {
      messages: [hardClamped[0] ?? pageBody.slice(0, maxChars)],
      currentPage: safePage,
      totalPages,
      hasMorePages: totalPages > 1,
    };
  }

  // Default: 'chunked' mode — return all 1..N services cleanly split into <=900-char messages
  const singleText = composeMenuChunk(header, itemLines, footer);
  if (singleText.length <= maxChars) {
    return {
      messages: [singleText],
      currentPage: 0,
      totalPages: 1,
      hasMorePages: false,
    };
  }

  const groups: string[][] = [];
  let curGroup: string[] = [];

  for (const line of itemLines) {
    const grpHeader = groups.length === 0 ? header : contHeader;
    const cand = composeMenuChunk(grpHeader, [...curGroup, line], '');
    if (curGroup.length > 0 && cand.length > maxChars) {
      groups.push(curGroup);
      curGroup = [line];
    } else {
      curGroup.push(line);
    }
  }
  if (curGroup.length > 0) groups.push(curGroup);

  // Fit footer cleanly on the last group (shifting trailing service items into an extra chunk if needed)
  if (footer) {
    const lastIdx = groups.length - 1;
    const lastHeader = lastIdx === 0 ? header : contHeader;
    if (composeMenuChunk(lastHeader, groups[lastIdx], footer).length > maxChars) {
      const shifted: string[] = [];
      while (
        groups[lastIdx].length > 1 &&
        composeMenuChunk(lastHeader, groups[lastIdx], '').length > maxChars
      ) {
        const moved = groups[lastIdx].pop();
        if (moved) shifted.unshift(moved);
      }
      if (shifted.length > 0) {
        groups.push(shifted);
      } else {
        while (
          groups[lastIdx].length > 1 &&
          composeMenuChunk(lastHeader, groups[lastIdx], footer).length > maxChars
        ) {
          const moved = groups[lastIdx].pop();
          if (moved) shifted.unshift(moved);
        }
        if (shifted.length > 0) groups.push(shifted);
      }
    }
  }

  const rawMessages: string[] = [];
  for (let i = 0; i < groups.length; i++) {
    const isFirst = i === 0;
    const isLast = i === groups.length - 1;
    const h = isFirst ? header : contHeader;
    const f = isLast ? footer : '';
    const composed = composeMenuChunk(h, groups[i], f);
    if (composed.length <= maxChars) {
      rawMessages.push(composed);
    } else if (isLast && f) {
      const withoutFooter = composeMenuChunk(h, groups[i], '');
      rawMessages.push(...splitTextToMaxChars(withoutFooter, maxChars));
      rawMessages.push(...splitTextToMaxChars(f, maxChars));
    } else {
      rawMessages.push(...splitTextToMaxChars(composed, maxChars));
    }
  }

  const finalMessages = rawMessages.flatMap((m) => splitTextToMaxChars(m, maxChars));
  return {
    messages: finalMessages,
    currentPage: 0,
    totalPages: finalMessages.length,
    hasMorePages: false,
  };
}

function formatYmdWithWeekday(ymd: string, lang: DmReplyLang): string {
  return formatDmWeekdayDateLabel(ymd, lang, true);
}

function formatOpenDatesList(dates: string[], lang: DmReplyLang): string {
  return formatDmOpenDatesBlock(dates, lang);
}

function nextOpenWorkingDates(provider: Provider, nowCairoDate: string, count = 4): string[] {
  const dates: string[] = [];
  for (let i = 0; i < 14 && dates.length < count; i++) {
    const candidate = addDaysYmd(nowCairoDate, i);
    if (isWorkingDayOpen(provider.workingDays, candidate)) {
      dates.push(candidate);
    }
  }
  return dates;
}

function formatPaymentHandlesLine(
  provider: Pick<Provider, 'instapayHandle' | 'vodafoneCashNumber' | 'bankakAccount'>,
  lang: DmReplyLang,
): string {
  return formatDmPaymentHandlesBlock(
    {
      instapayHandle: provider.instapayHandle,
      vodafoneCashNumber: provider.vodafoneCashNumber,
      bankakAccount: provider.bankakAccount,
    },
    lang,
  );
}

function formatDepositTokenValue(
  provider: Pick<Provider, 'requireDepositReceipt'>,
  quote: { totalPrice: number; depositRequired: number; currency: CurrencyCode },
  lang: DmReplyLang,
): string {
  if (quote.depositRequired > 0) {
    return formatCurrency(quote.depositRequired, quote.currency);
  }
  if (provider.requireDepositReceipt && quote.totalPrice > 0) {
    return lang === 'ar' ? 'مطلوب صورة إيصال التحويل' : 'Transfer receipt required';
  }
  return lang === 'ar' ? 'لا يوجد عربون (الدفع عند الحضور)' : 'No deposit needed (pay at visit)';
}

async function loadDmTemplatesForStoreLang(
  db: D1Database,
  storeSlug: string,
  lang: DmTemplateLang,
): Promise<Partial<Record<DmTemplateKey, string>>> {
  try {
    const res = await db
      .prepare('SELECT template_key, body_text FROM dm_message_templates WHERE store_slug = ? AND lang = ?')
      .bind(storeSlug, lang)
      .all<{ template_key: string; body_text: string }>();
    const map: Partial<Record<DmTemplateKey, string>> = {};
    for (const row of res.results ?? []) {
      const k = String(row.template_key ?? '').trim();
      const txt = String(row.body_text ?? '').trim();
      if (txt && isValidDmTemplateKey(k)) {
        map[k] = txt;
      }
    }
    return map;
  } catch {
    return {};
  }
}

export function buildDmDepositSummary(
  provider: Pick<
    Provider,
    'instapayHandle' | 'vodafoneCashNumber' | 'bankakAccount' | 'requireDepositReceipt' | 'depositPercent'
  >,
  quote: { totalPrice: number; depositRequired: number; balanceDue: number; currency: CurrencyCode },
  mode: 'pre_confirm' | 'booked',
  lang: DmReplyLang = 'en',
): string {
  const formattedHandles = formatPaymentHandlesLine(provider, lang);

  if (quote.depositRequired > 0) {
    const depStr = formatCurrency(quote.depositRequired, quote.currency);
    const totalStr = formatCurrency(quote.totalPrice, quote.currency);
    const balStr = formatCurrency(quote.balanceDue, quote.currency);
    const handlesLine = formattedHandles
      ? `\n${formattedHandles}`
      : `\n${
          lang === 'ar'
            ? 'تحقق من رابط بطاقة الحجز أو ابعت لنا هنا لتفاصيل التحويل.'
            : 'Payment handles: check your pass link or message us here for transfer details.'
        }`;

    if (lang === 'ar') {
      if (mode === 'pre_confirm') {
        return `الإجمالي\n${totalStr}\nالعربون المطلوب\n${depStr}\nالمتبقي عند الحضور\n${balStr}${handlesLine}\nبعد التأكيد أبعت صورة إيصال التحويل لتثبيت الحجز + رابط الـ QR.`;
      }
      return `الحالة\nفي انتظار إيصال العربون\nالإجمالي\n${totalStr}\nالعربون المطلوب\n${depStr}\nالمتبقي\n${balStr}${handlesLine}\nابعت صورة إيصال التحويل هنا في الرسائل أو افتح رابط البطاقة لتأكيد موعدك.`;
    }

    if (mode === 'pre_confirm') {
      return `Total: ${totalStr} | Deposit due to confirm: ${depStr} (Remaining: ${balStr}).${handlesLine}`;
    }
    return `Status: Waiting for deposit receipt\nTotal: ${totalStr} · Deposit required: ${depStr} (Due at visit: ${balStr})${handlesLine}\nSend your transfer screenshot right here on DM to verify and lock your spot.`;
  }

  if (provider.requireDepositReceipt && quote.totalPrice > 0) {
    const totalStr = formatCurrency(quote.totalPrice, quote.currency);
    const handlesLine = formattedHandles ? `\n${formattedHandles}` : '';
    if (lang === 'ar') {
      if (mode === 'pre_confirm') {
        return `الإجمالي\n${totalStr}\n(يتطلب إرسال إيصال تحويل لتأكيد الموعد)${handlesLine}`;
      }
      return `الحالة\nفي انتظار مراجعة إيصال التحويل\nالإجمالي\n${totalStr}${handlesLine}\nابعت صورة إيصال التحويل هنا على DM لتثبيت الحجز.`;
    }
    if (mode === 'pre_confirm') {
      return `Total: ${totalStr} (Transfer receipt required to confirm).${handlesLine}`;
    }
    return `Status: Pending transfer receipt review\nTotal: ${totalStr}${handlesLine}\nReply here with your payment transfer screenshot to confirm your appointment.`;
  }

  if (quote.totalPrice > 0) {
    const totalStr = formatCurrency(quote.totalPrice, quote.currency);
    if (lang === 'ar') {
      return mode === 'pre_confirm'
        ? `الإجمالي\n${totalStr}\nلا يوجد عربون — الدفع عند الحضور`
        : `\nالإجمالي\n${totalStr}\nالدفع عند الحضور`;
    }
    return mode === 'pre_confirm'
      ? `Total: ${totalStr} (no deposit needed — pay at visit).`
      : `\nTotal: ${totalStr} (Pay at visit).`;
  }

  return '';
}

async function saveTurnReply(
  db: D1Database,
  convoId: string,
  fields: {
    state: string;
    draftServiceId: string;
    draftDate: string;
    draftTime: string;
    handoffPaused: number;
    lastMessageAt: string;
    senderName: string;
    senderUsername: string;
    lastMessageText: string;
    inboundMessageId: string;
    replyText: string;
    preferredLang: DmReplyLang;
    menuPage?: number;
    handoffReason?: string;
    lastBookingId?: string;
  },
): Promise<void> {
  await db
    .prepare(
      `UPDATE dm_conversations SET
        state = ?, draft_service_id = ?, draft_date = ?, draft_time = ?,
        handoff_paused = ?, last_message_at = ?, sender_name = ?, sender_username = ?,
        last_message_text = ?, last_inbound_message_id = ?, last_reply_text = ?, last_reply_at = ?,
        preferred_lang = ?, menu_page = ?, handoff_reason = ?, last_booking_id = COALESCE(?, last_booking_id)
       WHERE id = ?`,
    )
    .bind(
      fields.state,
      fields.draftServiceId,
      fields.draftDate,
      fields.draftTime,
      fields.handoffPaused,
      fields.lastMessageAt,
      fields.senderName,
      fields.senderUsername,
      fields.lastMessageText,
      fields.inboundMessageId,
      fields.replyText.slice(0, 1000),
      fields.lastMessageAt,
      fields.preferredLang,
      fields.menuPage ?? 0,
      fields.handoffReason ?? '',
      fields.lastBookingId ?? null,
      convoId,
    )
    .run();

  if (fields.replyText.trim()) {
    const convoMeta = await db
      .prepare('SELECT * FROM dm_conversations WHERE id = ? LIMIT 1')
      .bind(convoId)
      .first<DmConversationRow>()
      .catch(() => null);
    if (convoMeta) {
      await recordDmMessage(db, {
        conversationId: convoId,
        storeSlug: convoMeta.store_slug,
        accountId: convoMeta.zernio_account_id ?? '',
        threadId: convoMeta.thread_id,
        senderId: convoMeta.sender_id,
        direction: 'outbound',
        senderRole: 'bot',
        senderName: 'Zahya AI',
        bodyText: fields.replyText,
        createdAt: fields.lastMessageAt,
      }).catch(() => {});
    }
  }
}

export async function processIncomingDmBooking(
  db: D1Database,
  ai: WorkersAiBinding | undefined,
  input: IncomingDmInput,
  bumpSyncVersion: (db: D1Database, providerId: string) => Promise<void>,
  nowOverride?: { cairoDate: string; cairoMinutes: number; nowIso: string },
  aiOptions?: DmAiParseOptions,
): Promise<DmBotOutcome> {
  const botStartMs = Date.now();
  const timingState: {
    d1LoadMs: number;
    aiParseMs: number | null;
    aiModel: string | null;
    aiUsed: boolean;
    aiFallbackReason: string | null;
  } = {
    d1LoadMs: 0,
    aiParseMs: null,
    aiModel: null,
    aiUsed: false,
    aiFallbackReason: null,
  };
  const outcome = await processIncomingDmBookingCore(
    db,
    ai,
    input,
    bumpSyncVersion,
    nowOverride,
    timingState,
    aiOptions,
  );
  return {
    ...outcome,
    timings: outcome.timings ?? {
      d1_load_ms: timingState.d1LoadMs,
      ai_parse_ms: timingState.aiParseMs,
      bot_decision_ms: Math.max(0, Date.now() - botStartMs),
      ai_model: timingState.aiModel,
      ai_used: timingState.aiUsed,
      ai_fallback_reason: timingState.aiFallbackReason,
    },
  };
}

async function processIncomingDmBookingCore(
  db: D1Database,
  ai: WorkersAiBinding | undefined,
  input: IncomingDmInput,
  bumpSyncVersion: (db: D1Database, providerId: string) => Promise<void>,
  nowOverride: { cairoDate: string; cairoMinutes: number; nowIso: string } | undefined,
  timingState: {
    d1LoadMs: number;
    aiParseMs: number | null;
    aiModel: string | null;
    aiUsed: boolean;
    aiFallbackReason: string | null;
  },
  aiOptions?: DmAiParseOptions,
): Promise<DmBotOutcome> {
  const botStartMs = Date.now();
  const cleanText = input.text.trim();
  if (!cleanText) return { action: 'skipped' };

  const d1LoadStartMs = Date.now();
  const provRow = await db
    .prepare('SELECT * FROM providers WHERE slug = ? AND is_active = 1 LIMIT 1')
    .bind(input.storeSlug)
    .first<ProviderRow>();
  if (!provRow) return { action: 'skipped' };
  const provider = mapProviderRow(provRow);

  const nowIso = nowOverride?.nowIso ?? new Date().toISOString();
  const nowCairoDate = nowOverride?.cairoDate ?? parseCairoToday();
  const nowCairoMinutes = nowOverride?.cairoMinutes ?? parseCairoMinutes();
  const inboundMsgId = (input.messageId || '').trim().slice(0, 128);

  // Strictly scope conversation lookup to (store_slug, zernio_account_id, sender_id)
  let convo = input.senderId
    ? await db
        .prepare(
          'SELECT * FROM dm_conversations WHERE store_slug = ? AND zernio_account_id = ? AND sender_id = ? LIMIT 1',
        )
        .bind(provider.slug, input.accountId, input.senderId)
        .first<DmConversationRow>()
    : null;
  if (!convo) {
    convo = await db
      .prepare(
        'SELECT * FROM dm_conversations WHERE store_slug = ? AND zernio_account_id = ? AND thread_id = ? LIMIT 1',
      )
      .bind(provider.slug, input.accountId, input.threadId)
      .first<DmConversationRow>();
  }

  if (!convo) {
    const newId = `dm_${crypto.randomUUID().replace(/-/g, '')}`;
    await db
      .prepare(
        `INSERT INTO dm_conversations (
          id, store_slug, zernio_account_id, sender_id, thread_id, state,
          draft_service_id, draft_date, draft_time, handoff_paused, last_message_at,
          last_inbound_message_id, last_reply_text, last_reply_at, preferred_lang, menu_page,
          sender_name, sender_username, last_message_text, handoff_reason, last_booking_id
        ) VALUES (?, ?, ?, ?, ?, 'collecting', '', '', '', 0, ?, '', '', '', '', 0, ?, ?, ?, '', '')`,
      )
      .bind(
        newId,
        provider.slug,
        input.accountId,
        input.senderId,
        input.threadId,
        nowIso,
        input.senderName.slice(0, 80),
        input.senderUsername.slice(0, 64),
        cleanText.slice(0, 400),
      )
      .run();
    convo = await db
      .prepare('SELECT * FROM dm_conversations WHERE id = ? LIMIT 1')
      .bind(newId)
      .first<DmConversationRow>();
  } else if (convo.thread_id !== input.threadId || convo.zernio_account_id !== input.accountId) {
    await db
      .prepare('UPDATE dm_conversations SET thread_id = ?, zernio_account_id = ? WHERE id = ?')
      .bind(input.threadId, input.accountId, convo.id)
      .run();
  }

  if (!convo) return { action: 'skipped' };

  // Deduplicate exact inbound message retry at conversation turn level too
  if (inboundMsgId && convo.last_inbound_message_id === inboundMsgId) {
    return { action: 'skipped' };
  }

  const inboundSenderDisplay =
    input.senderName.slice(0, 80) ||
    convo.sender_name ||
    (convo.sender_username ? `@${convo.sender_username}` : 'Instagram Client');

  await recordDmMessage(db, {
    conversationId: convo.id,
    storeSlug: provider.slug,
    accountId: input.accountId,
    threadId: input.threadId,
    senderId: input.senderId,
    direction: 'inbound',
    senderRole: 'client',
    senderName: inboundSenderDisplay,
    bodyText: cleanText,
    externalMessageId: inboundMsgId,
    createdAt: nowIso,
  }).catch(() => {});

  const explicitRestart = isExplicitRestartMessage(cleanText);
  const explicitHandoff = isObviousHandoffRequest(cleanText);
  const explicitChangeOrCancel = isExplicitChangeOrCancelRequest(cleanText);

  if (convo.handoff_paused === 1 && !explicitRestart) {
    await db
      .prepare(
        'UPDATE dm_conversations SET last_message_at = ?, last_message_text = ?, last_inbound_message_id = ? WHERE id = ?',
      )
      .bind(nowIso, cleanText.slice(0, 400), inboundMsgId, convo.id)
      .run();
    return {
      action: 'suppressed_paused',
      handoffPaused: true,
      timings: {
        d1_load_ms: Math.max(0, Date.now() - d1LoadStartMs),
        ai_parse_ms: null,
        bot_decision_ms: Math.max(0, Date.now() - botStartMs),
        ai_model: null,
        ai_used: false,
        ai_fallback_reason: null,
      },
    };
  }

  const svcRes = await db
    .prepare('SELECT * FROM services WHERE provider_id = ? AND is_active = 1 ORDER BY sort_order ASC, created_at ASC')
    .bind(provider.id)
    .all<ServiceRow>();
  const activeServices = (svcRes.results ?? []).map(mapServiceRow);

  const lang = detectReplyLanguage(cleanText, convo, provider, activeServices);
  const pureGreeting = isPureGreeting(cleanText);
  const storeTemplates = await loadDmTemplatesForStoreLang(db, provider.slug, lang);
  const d1LoadMs = Math.max(0, Date.now() - d1LoadStartMs);
  timingState.d1LoadMs = d1LoadMs;

  const senderName = input.senderName.slice(0, 80) || convo.sender_name || '';
  const senderUsername = input.senderUsername.slice(0, 64) || convo.sender_username || '';

  // Rapid-DM cooldown coalescing (<=3.5s after our last reply): prevent stacked menus/duplicate prompts
  const nowMs = Date.parse(nowIso) || Date.now();
  const lastReplyMs = convo.last_reply_at ? Date.parse(convo.last_reply_at) : Number.NaN;
  const withinCooldown =
    Number.isFinite(lastReplyMs) && nowMs >= lastReplyMs && nowMs - lastReplyMs <= RAPID_DM_COOLDOWN_MS;
  const isBookedGratitude = convo.state === 'booked' && isGratitudeOrClosing(cleanText);
  const hasNewBookingEntity =
    convo.state !== 'booked'
      ? parseNumericMenuSelection(cleanText, activeServices.length) !== null ||
        (convo.state === 'awaiting_service' && isNextMenuPageRequest(cleanText)) ||
        (convo.state === 'awaiting_confirm' && isAffirmativeConfirmation(cleanText)) ||
        matchServicesByHint(cleanText, activeServices).length > 0 ||
        resolveDateHintToYmd(cleanText, nowCairoDate) !== null ||
        resolveTimeHintToHHMM(cleanText) !== null
      : matchServicesByHint(cleanText, activeServices).length > 0 ||
        resolveDateHintToYmd(cleanText, nowCairoDate) !== null;

  const isIdenticalRapidFollowup =
    Boolean(convo.last_message_text) &&
    normalizeArabicText(cleanText) === normalizeArabicText(convo.last_message_text || '');

  if (
    withinCooldown &&
    !explicitRestart &&
    !explicitHandoff &&
    !explicitChangeOrCancel &&
    (isIdenticalRapidFollowup || isBookedGratitude || !hasNewBookingEntity)
  ) {
    await db
      .prepare(
        'UPDATE dm_conversations SET last_message_at = ?, last_inbound_message_id = ? WHERE id = ?',
      )
      .bind(nowIso, inboundMsgId, convo.id)
      .run();
    return {
      action: 'coalesced',
      coalesced: true,
      timings: {
        d1_load_ms: d1LoadMs,
        ai_parse_ms: null,
        bot_decision_ms: Math.max(0, Date.now() - botStartMs),
        ai_model: null,
        ai_used: false,
        ai_fallback_reason: null,
      },
    };
  }

  // Upgrade 1: Post-booking gratitude/closing state — keep state='booked' and reply concisely without full-menu reset
  const wrapOutcome = (outcome: DmBotOutcome): DmBotOutcome => ({
    ...outcome,
    timings: {
      d1_load_ms: timingState.d1LoadMs,
      ai_parse_ms: timingState.aiParseMs,
      bot_decision_ms: Math.max(0, Date.now() - botStartMs),
      ai_model: timingState.aiModel,
      ai_used: timingState.aiUsed,
      ai_fallback_reason: timingState.aiFallbackReason,
    },
  });

  if (convo.state === 'booked' && !explicitRestart && !explicitHandoff) {
    const hasFreshBookingEntities =
      matchServicesByHint(cleanText, activeServices).length > 0 ||
      resolveDateHintToYmd(cleanText, nowCairoDate) !== null ||
      resolveTimeHintToHHMM(cleanText) !== null;

    if (isBookedGratitude && !hasFreshBookingEntities) {
      let bkRow: Pick<
        BookingRow,
        'service_summary' | 'booking_date' | 'start_time' | 'end_time' | 'qr_token' | 'booking_status'
      > | null = null;
      if (convo.last_booking_id) {
        bkRow = await db
          .prepare(
            'SELECT service_summary, booking_date, start_time, end_time, qr_token, booking_status FROM bookings WHERE id = ? AND provider_id = ? LIMIT 1',
          )
          .bind(convo.last_booking_id, provider.id)
          .first<
            Pick<
              BookingRow,
              'service_summary' | 'booking_date' | 'start_time' | 'end_time' | 'qr_token' | 'booking_status'
            >
          >()
          .catch(() => null);
      }

      const passUrl = bkRow?.qr_token
        ? `${input.origin}/check-in/${bkRow.qr_token}`
        : `${input.origin}/${provider.slug}`;
      const closingReply = renderDmTemplateSafely({
        key: 'closing_thanks',
        lang,
        customBody: storeTemplates.closing_thanks,
        values: {
          client_name: senderName,
          store_name: provider.name,
          service_name: bkRow?.service_summary || '',
          date: bkRow?.booking_date || '',
          time: bkRow ? formatDmBookingTimeLabel(bkRow.start_time, bkRow.end_time, lang) : '',
          check_in_url: passUrl,
        },
      });

      await saveTurnReply(db, convo.id, {
        state: 'booked',
        draftServiceId: '',
        draftDate: '',
        draftTime: '',
        handoffPaused: 0,
        lastMessageAt: nowIso,
        senderName,
        senderUsername,
        lastMessageText: cleanText.slice(0, 400),
        inboundMessageId: inboundMsgId,
        replyText: closingReply,
        preferredLang: lang,
        lastBookingId: convo.last_booking_id || undefined,
      });

      return wrapOutcome({
        action: 'replied',
        replyText: closingReply,
        replyMessages: [closingReply],
      });
    }

    // Handle explicit "cancel" / "إلغاء" directly on booked state with QR cancel link + stay booked
    if (
      (/\b(cancel)\b/i.test(cleanText) || /(الغاء|إلغاء)/.test(cleanText)) &&
      !hasFreshBookingEntities
    ) {
      let bkQr = '';
      if (convo.last_booking_id) {
        const bkRow = await db
          .prepare('SELECT qr_token FROM bookings WHERE id = ? AND provider_id = ? LIMIT 1')
          .bind(convo.last_booking_id, provider.id)
          .first<{ qr_token: string }>()
          .catch(() => null);
        bkQr = bkRow?.qr_token || '';
      }
      const passUrl = bkQr ? `${input.origin}/check-in/${bkQr}` : `${input.origin}/${provider.slug}`;
      const cancelGuide =
        lang === 'ar'
          ? `تقدر تلغي أو تراجع حجزك في ${provider.name} مباشرة من رابط البطاقة:\n${passUrl}\nأو اكتب "موظف" لو محتاج مساعدة فريقنا.`
          : `You can cancel or manage your booking at ${provider.name} directly via your pass link:\n${passUrl}\nOr reply "manager" to reach our team.`;
      await saveTurnReply(db, convo.id, {
        state: 'booked',
        draftServiceId: '',
        draftDate: '',
        draftTime: '',
        handoffPaused: 0,
        lastMessageAt: nowIso,
        senderName,
        senderUsername,
        lastMessageText: cleanText.slice(0, 400),
        inboundMessageId: inboundMsgId,
        replyText: cancelGuide,
        preferredLang: lang,
        lastBookingId: convo.last_booking_id || undefined,
      });
      return wrapOutcome({
        action: 'replied',
        replyText: cancelGuide,
        replyMessages: [cancelGuide],
      });
    }
  }

  // Clear finished or stale draft on restart, explicit new booking from booked, or pure greeting so stale dates never leak
  if (explicitRestart || convo.state === 'booked' || pureGreeting) {
    convo = {
      ...convo,
      state: 'collecting',
      draft_service_id: '',
      draft_date: '',
      draft_time: '',
      handoff_paused: 0,
      handoff_reason: '',
    };
  }

  const extraction = await extractDmIntentWithAi(
    ai,
    cleanText,
    activeServices,
    nowCairoDate,
    (meta) => {
      timingState.aiParseMs = meta.ai_parse_ms;
      timingState.aiModel = meta.ai_model;
      timingState.aiUsed = meta.ai_used;
      timingState.aiFallbackReason = meta.ai_fallback_reason;
    },
    aiOptions,
  );

  // Explicit restart
  if (explicitRestart) {
    const builtMenu = buildServiceMenuMessages({
      provider,
      entries: activeServices.map((service, idx) => ({ index1Based: idx + 1, service })),
      lang,
      customGreeting: storeTemplates.greeting,
      clientName: senderName,
      menuMode: provider.dmMenuMode ?? 'chunked',
      page: 0,
    });
    const joinedReply = builtMenu.messages.join('\n\n') || `Hi ${senderName || ''}!`.trim();
    await saveTurnReply(db, convo.id, {
      state: activeServices.length > 0 ? 'awaiting_service' : 'collecting',
      draftServiceId: '',
      draftDate: '',
      draftTime: '',
      handoffPaused: 0,
      lastMessageAt: nowIso,
      senderName,
      senderUsername,
      lastMessageText: cleanText.slice(0, 400),
      inboundMessageId: inboundMsgId,
      replyText: joinedReply,
      preferredLang: lang,
      menuPage: builtMenu.currentPage,
    });
    return {
      action: 'replied',
      extraction,
      replyText: joinedReply,
      replyMessages: builtMenu.messages,
    };
  }

  // Step 5: Staff / Human Handoff
  if (extraction.handoff || extraction.intent === 'handoff') {
    const replyText = renderDmTemplateSafely({
      key: 'handoff_reply',
      lang,
      customBody: storeTemplates.handoff_reply,
      values: {
        client_name: senderName,
        store_name: provider.name,
      },
    });
    await saveTurnReply(db, convo.id, {
      state: 'handoff',
      draftServiceId: convo.draft_service_id,
      draftDate: convo.draft_date,
      draftTime: convo.draft_time,
      handoffPaused: 1,
      lastMessageAt: nowIso,
      senderName,
      senderUsername,
      lastMessageText: cleanText.slice(0, 400),
      inboundMessageId: inboundMsgId,
      replyText,
      preferredLang: lang,
      handoffReason: cleanText.slice(0, 200),
    });
    await bumpSyncVersion(db, provider.id);
    return {
      action: 'handoff_flagged',
      handoffPaused: true,
      extraction,
      replyText,
    };
  }

  if (activeServices.length === 0) {
    const replyText =
      lang === 'ar'
        ? `أهلاً بك في ${provider.name}! يمكنك تصفح صفحتنا عبر: ${input.origin}/${provider.slug}`
        : `Thanks for messaging ${provider.name}! You can view our studio page at ${input.origin}/${provider.slug}.`;
    await saveTurnReply(db, convo.id, {
      state: 'collecting',
      draftServiceId: '',
      draftDate: '',
      draftTime: '',
      handoffPaused: 0,
      lastMessageAt: nowIso,
      senderName,
      senderUsername,
      lastMessageText: cleanText.slice(0, 400),
      inboundMessageId: inboundMsgId,
      replyText,
      preferredLang: lang,
    });
    return { action: 'replied', extraction, replyText };
  }

  // Explicit cancel/reject during active draft
  if (isRejectionOrCancel(cleanText) || extraction.intent === 'cancel') {
    const hadDraft = Boolean(convo.draft_service_id || convo.draft_date || convo.draft_time);
    const replyText =
      lang === 'ar'
        ? hadDraft
          ? `ولا يهمك — تم إلغاء مسودة الحجز في ${provider.name}. تقدر تختار خدمة أو يوم تاني في أي وقت!`
          : `تحت أمرك! كلمنا في أي وقت لو حابب تعرف الخدمات أو المواعيد المتاحة في ${provider.name}.`
        : hadDraft
          ? `No problem — I cleared that pending booking draft at ${provider.name}. Tell me if you want another service, day, or time!`
          : `Got it! Let me know whenever you want to check services or available times at ${provider.name}.`;
    await saveTurnReply(db, convo.id, {
      state: 'collecting',
      draftServiceId: '',
      draftDate: '',
      draftTime: '',
      handoffPaused: 0,
      lastMessageAt: nowIso,
      senderName,
      senderUsername,
      lastMessageText: cleanText.slice(0, 400),
      inboundMessageId: inboundMsgId,
      replyText,
      preferredLang: lang,
    });
    return { action: 'replied', extraction, replyText };
  }

  // Resolve Service (numbered reply in awaiting_service/collecting, hint match, or active draft)
  const prevServiceId = convo.draft_service_id || '';
  const prevDate = convo.draft_date || '';
  const prevTime = convo.draft_time || '';

  let selectedService: Service | null = prevServiceId
    ? activeServices.find((s) => s.id === prevServiceId) ?? null
    : null;
  let ambiguousServices: Service[] = [];
  let draftChangedThisTurn = false;

  const priceOrMenuInquiry = isPriceOrMenuInquiry(cleanText);
  const generalPriceCatalogInquiry = isGeneralCatalogPriceRequest(cleanText);

  const menuEntries = activeServices.map((service, idx) => ({ index1Based: idx + 1, service }));
  const isNextPageCmd =
    !selectedService && convo.state === 'awaiting_service' && isNextMenuPageRequest(cleanText);
  const numericPick =
    !selectedService && (convo.state === 'awaiting_service' || convo.state === 'collecting')
      ? parseNumericMenuSelection(cleanText, activeServices.length)
      : null;

  if (numericPick !== null) {
    selectedService = activeServices[numericPick - 1] ?? null;
    draftChangedThisTurn = Boolean(selectedService);
  } else if (!isNextPageCmd) {
    const candidateServiceHint =
      extraction.service_hint ??
      (!selectedService && !pureGreeting && !isAffirmativeConfirmation(cleanText) ? cleanText : null);
    if (candidateServiceHint) {
      const matches = matchServicesByHint(candidateServiceHint, activeServices);
      if (
        matches.length === 1 ||
        (matches.length > 1 &&
          normalizeArabicText(matches[0].title) === normalizeArabicText(candidateServiceHint))
      ) {
        if (!selectedService || selectedService.id !== matches[0].id) {
          draftChangedThisTurn = true;
        }
        selectedService = matches[0];
      } else if (
        extraction.service_index &&
        extraction.service_index >= 1 &&
        extraction.service_index <= activeServices.length
      ) {
        const indexedSvc = activeServices[extraction.service_index - 1] ?? null;
        if (indexedSvc && (matches.length === 0 || matches.some((m) => m.id === indexedSvc.id))) {
          if (!selectedService || selectedService.id !== indexedSvc.id) {
            draftChangedThisTurn = true;
          }
          selectedService = indexedSvc;
        }
      } else if (matches.length > 1 && extraction.service_hint) {
        ambiguousServices = matches;
        selectedService = null;
        draftChangedThisTurn = true;
      } else if (
        !priceOrMenuInquiry &&
        !extraction.date_hint &&
        !extraction.time_hint &&
        extraction.intent === 'question'
      ) {
        const replyText = renderDmTemplateSafely({
          key: 'handoff_reply',
          lang,
          customBody: storeTemplates.handoff_reply,
          values: {
            client_name: senderName,
            store_name: provider.name,
          },
        });
        await saveTurnReply(db, convo.id, {
          state: 'handoff',
          draftServiceId: prevServiceId,
          draftDate: prevDate,
          draftTime: prevTime,
          handoffPaused: 1,
          lastMessageAt: nowIso,
          senderName,
          senderUsername,
          lastMessageText: cleanText.slice(0, 400),
          inboundMessageId: inboundMsgId,
          replyText,
          preferredLang: lang,
          handoffReason: `Unmatched inquiry: ${cleanText.slice(0, 150)}`,
        });
        await bumpSyncVersion(db, provider.id);
        return { action: 'handoff_flagged', handoffPaused: true, extraction, replyText };
      }
    } else if (
      !selectedService &&
      extraction.service_index &&
      extraction.service_index >= 1 &&
      extraction.service_index <= activeServices.length
    ) {
      selectedService = activeServices[extraction.service_index - 1] ?? null;
      draftChangedThisTurn = Boolean(selectedService);
    }
  }

  // If the client asked for general prices / service menu while a prior service draft existed without
  // naming a specific service, show the full numbered service & price list instead of keeping an old draft.
  if (generalPriceCatalogInquiry && !extraction.service_index && !extraction.service_hint) {
    selectedService = null;
    ambiguousServices = [];
    draftChangedThisTurn = false;
  }

  // Resolve Date (extracted date_hint -> direct scan of message -> active draft)
  const resolvedNewDate =
    resolveDateHintToYmd(extraction.date_hint, nowCairoDate) ??
    resolveDateHintToYmd(cleanText, nowCairoDate);
  const selectedDate = resolvedNewDate ?? prevDate;
  if (resolvedNewDate && resolvedNewDate !== prevDate) {
    draftChangedThisTurn = true;
  }

  // Resolve Time (extracted time_hint -> direct scan when appropriate -> active draft)
  const directTimeFallback =
    convo.state === 'awaiting_time' || resolvedNewDate || extraction.service_hint || selectedService
      ? resolveTimeHintToHHMM(cleanText)
      : null;
  const resolvedNewTime = resolveTimeHintToHHMM(extraction.time_hint) ?? directTimeFallback;
  const selectedTime = draftChangedThisTurn && !resolvedNewTime ? '' : resolvedNewTime ?? prevTime;
  if (resolvedNewTime && resolvedNewTime !== prevTime) {
    draftChangedThisTurn = true;
  }

  // Guard: confirmation ("YES" / "تأكيد") when NOT in awaiting_confirm can NEVER book anything stale
  if ((isAffirmativeConfirmation(cleanText) || extraction.intent === 'confirm') && convo.state !== 'awaiting_confirm') {
    if (!selectedService) {
      const builtMenu = buildServiceMenuMessages({
        provider,
        entries: menuEntries,
        lang,
        customGreeting: storeTemplates.greeting,
        clientName: senderName,
        menuMode: provider.dmMenuMode ?? 'chunked',
        page: 0,
      });
      const joinedReply = builtMenu.messages.join('\n\n');
      await saveTurnReply(db, convo.id, {
        state: 'awaiting_service',
        draftServiceId: '',
        draftDate: selectedDate,
        draftTime: '',
        handoffPaused: 0,
        lastMessageAt: nowIso,
        senderName,
        senderUsername,
        lastMessageText: cleanText.slice(0, 400),
        inboundMessageId: inboundMsgId,
        replyText: joinedReply,
        preferredLang: lang,
        menuPage: builtMenu.currentPage,
      });
      return {
        action: 'replied',
        extraction,
        replyText: joinedReply,
        replyMessages: builtMenu.messages,
      };
    }
    if (!selectedDate) {
      const dates = formatOpenDatesList(nextOpenWorkingDates(provider, nowCairoDate, 4), lang);
      const missingMsg =
        lang === 'ar'
          ? `اخترنا خدمة\n${selectedService.title}\nتحب تحجز أي يوم؟ الأيام المتاحة قريباً\n${dates}`
          : `Got ${selectedService.title} — which day would you like? Next open days:\n${dates}`;
      await saveTurnReply(db, convo.id, {
        state: 'awaiting_date',
        draftServiceId: selectedService.id,
        draftDate: selectedDate,
        draftTime: '',
        handoffPaused: 0,
        lastMessageAt: nowIso,
        senderName,
        senderUsername,
        lastMessageText: cleanText.slice(0, 400),
        inboundMessageId: inboundMsgId,
        replyText: missingMsg,
        preferredLang: lang,
      });
      return { action: 'replied', extraction, replyText: missingMsg };
    }
  }

  // Unanswerable question with zero booking entities -> Step 5 Handoff cleanly
  if (
    !priceOrMenuInquiry &&
    extraction.intent === 'question' &&
    !selectedService &&
    ambiguousServices.length === 0 &&
    !selectedDate &&
    !selectedTime
  ) {
    const replyText = renderDmTemplateSafely({
      key: 'handoff_reply',
      lang,
      customBody: storeTemplates.handoff_reply,
      values: {
        client_name: senderName,
        store_name: provider.name,
      },
    });
    await saveTurnReply(db, convo.id, {
      state: 'handoff',
      draftServiceId: prevServiceId,
      draftDate: prevDate,
      draftTime: prevTime,
      handoffPaused: 1,
      lastMessageAt: nowIso,
      senderName,
      senderUsername,
      lastMessageText: cleanText.slice(0, 400),
      inboundMessageId: inboundMsgId,
      replyText,
      preferredLang: lang,
      handoffReason: cleanText.slice(0, 200),
    });
    await bumpSyncVersion(db, provider.id);
    return { action: 'handoff_flagged', handoffPaused: true, extraction, replyText };
  }

  // Step 1: Greeting / Missing Service -> Reply with full numbered catalog (1..N) chunked <=900 chars or paged
  if (!selectedService) {
    const globalIndexById = new Map(activeServices.map((s, idx) => [s.id, idx + 1]));
    const entriesToShow =
      ambiguousServices.length > 0
        ? ambiguousServices.map((service) => ({
            index1Based: globalIndexById.get(service.id) ?? 1,
            service,
          }))
        : menuEntries;
    const notes: string[] = [];
    if (selectedDate) {
      notes.push(
        lang === 'ar'
          ? `التاريخ المختار\n${formatYmdWithWeekday(selectedDate, lang)}`
          : `Selected date: ${selectedDate}`,
      );
    }

    const menuMode = provider.dmMenuMode ?? 'chunked';
    const requestedPage = menuMode === 'paged' && isNextPageCmd ? (convo.menu_page ?? 0) + 1 : 0;
    const builtMenu = buildServiceMenuMessages({
      provider,
      entries: entriesToShow,
      lang,
      customGreeting: storeTemplates.greeting,
      clientName: senderName,
      extraNotes: notes,
      menuMode,
      page: requestedPage,
    });
    const joinedReply = builtMenu.messages.join('\n\n');

    await saveTurnReply(db, convo.id, {
      state: 'awaiting_service',
      draftServiceId: '',
      draftDate: selectedDate,
      draftTime: '',
      handoffPaused: 0,
      lastMessageAt: nowIso,
      senderName,
      senderUsername,
      lastMessageText: cleanText.slice(0, 400),
      inboundMessageId: inboundMsgId,
      replyText: joinedReply,
      preferredLang: lang,
      menuPage: builtMenu.currentPage,
    });
    return {
      action: 'replied',
      extraction,
      replyText: joinedReply,
      replyMessages: builtMenu.messages,
    };
  }

  // Step 2: Prompt open dates if date is missing
  if (!selectedDate) {
    const nextDates = nextOpenWorkingDates(provider, nowCairoDate, 4);
    const dateLabels = formatOpenDatesList(nextDates, lang);
    const summary = summarizeServiceOption(provider, selectedService, lang);
    const selectedQuote = computeMultiServiceQuote(provider, [selectedService]);
    const replyText = renderDmTemplateSafely({
      key: 'ask_date',
      lang,
      customBody: storeTemplates.ask_date,
      values: {
        client_name: senderName,
        store_name: provider.name,
        service_name: summary,
        dates_list: dateLabels,
        total: formatDmTotalPrice(selectedQuote.totalPrice, selectedQuote.currency as CurrencyCode, lang),
      },
    });

    await saveTurnReply(db, convo.id, {
      state: 'awaiting_date',
      draftServiceId: selectedService.id,
      draftDate: '',
      draftTime: '',
      handoffPaused: 0,
      lastMessageAt: nowIso,
      senderName,
      senderUsername,
      lastMessageText: cleanText.slice(0, 400),
      inboundMessageId: inboundMsgId,
      replyText,
      preferredLang: lang,
    });
    return { action: 'replied', extraction, replyText };
  }

  if (selectedDate < nowCairoDate) {
    const nextDates = formatOpenDatesList(nextOpenWorkingDates(provider, nowCairoDate, 4), lang);
    const replyText =
      lang === 'ar'
        ? `من فضلك اختر تاريخ اليوم أو يوم قادم. الأيام المتاحة في\n${provider.name}\n${nextDates}`
        : `Please pick today or a future date. Upcoming open days at ${provider.name}:\n${nextDates}`;
    await saveTurnReply(db, convo.id, {
      state: 'awaiting_date',
      draftServiceId: selectedService.id,
      draftDate: '',
      draftTime: '',
      handoffPaused: 0,
      lastMessageAt: nowIso,
      senderName,
      senderUsername,
      lastMessageText: cleanText.slice(0, 400),
      inboundMessageId: inboundMsgId,
      replyText,
      preferredLang: lang,
    });
    return { action: 'replied', extraction, replyText };
  }

  // Step 3: Live D1 availability lookup & slots
  const quote = computeMultiServiceQuote(provider, [selectedService]);
  const [publicStaff, bookingsRes] = await Promise.all([
    loadPublicStaffForProvider(db, provider.id),
    db
      .prepare(
        "SELECT start_time, end_time, booking_status, staff_member_id FROM bookings WHERE provider_id = ? AND booking_date = ? AND booking_status != 'cancelled'",
      )
      .bind(provider.id, selectedDate)
      .all<Pick<BookingRow, 'start_time' | 'end_time' | 'booking_status' | 'staff_member_id'>>(),
  ]);
  const eligibleStaff = getEligibleStaffForServices(publicStaff, [selectedService]);
  const existingBookings = (bookingsRes.results ?? []).map((b) => ({
    startTime: b.start_time,
    endTime: b.end_time,
    bookingStatus: b.booking_status as 'pending' | 'confirmed' | 'checked_in' | 'completed' | 'cancelled',
    staffMemberId: b.staff_member_id || '',
  }));

  const slots = generateAvailableSlots({
    bookingDate: selectedDate,
    openHour: provider.openHour,
    closeHour: provider.closeHour,
    workingDays: provider.workingDays,
    durationMinutes: quote.totalDurationMinutes,
    bufferMinutes: quote.combinedBufferMinutes,
    existingBookings,
    eligibleStaffIds: eligibleStaff.map((s) => s.id),
    nowCairoDate,
    nowCairoMinutes,
  });
  const openSlots = slots.filter((s) => s.available);

  if (openSlots.length === 0) {
    const nextDates = formatOpenDatesList(nextOpenWorkingDates(provider, addDaysYmd(selectedDate, 1), 3), lang);
    const replyText =
      lang === 'ar'
        ? `للأسف مفيش مواعيد فاضية لخدمة\n${selectedService.title}\nيوم ${selectedDate}\nجرّب يوم تاني متاح\n${nextDates}`
        : `No slots are free for ${selectedService.title} on ${selectedDate}. Try another open day:\n${nextDates}`;
    await saveTurnReply(db, convo.id, {
      state: 'awaiting_date',
      draftServiceId: selectedService.id,
      draftDate: '',
      draftTime: '',
      handoffPaused: 0,
      lastMessageAt: nowIso,
      senderName,
      senderUsername,
      lastMessageText: cleanText.slice(0, 400),
      inboundMessageId: inboundMsgId,
      replyText,
      preferredLang: lang,
    });
    return { action: 'replied', extraction, replyText };
  }

  const chosenSlot = selectedTime ? openSlots.find((s) => s.startTime === selectedTime) : undefined;
  if (!selectedTime || !chosenSlot) {
    const displayedSlots =
      openSlots.length > 8
        ? [...openSlots.slice(0, 6), ...openSlots.slice(-2)]
        : openSlots;
    const timesList = formatDmSlotsBlock(displayedSlots.map((s) => s.startTime));
    const summary = summarizeServiceOption(provider, selectedService, lang);
    const totalStr = formatDmTotalPrice(quote.totalPrice, quote.currency as CurrencyCode, lang);
    const replyText = selectedTime
      ? lang === 'ar'
        ? `الساعة ${selectedTime} مش متاحة يوم\n${selectedDate}\nالمواعيد الفاضية لخدمة\n${selectedService.title}\n${timesList}\nتحب أي موعد؟`
        : `${selectedTime} isn't free on ${selectedDate}. Open times for ${selectedService.title}:\n${timesList}\nWhich time works best for you?`
      : renderDmTemplateSafely({
          key: 'ask_time',
          lang,
          customBody: storeTemplates.ask_time,
          values: {
            client_name: senderName,
            store_name: provider.name,
            service_name: summary,
            date: selectedDate,
            slots_list: timesList,
            total: totalStr,
          },
        });

    await saveTurnReply(db, convo.id, {
      state: 'awaiting_time',
      draftServiceId: selectedService.id,
      draftDate: selectedDate,
      draftTime: '',
      handoffPaused: 0,
      lastMessageAt: nowIso,
      senderName,
      senderUsername,
      lastMessageText: cleanText.slice(0, 400),
      inboundMessageId: inboundMsgId,
      replyText,
      preferredLang: lang,
    });
    return { action: 'replied', extraction, replyText };
  }

  // Step 4: Strict Active Draft Confirmation Lock
  const matchesActiveDraft =
    convo.state === 'awaiting_confirm' &&
    prevServiceId === selectedService.id &&
    prevDate === selectedDate &&
    prevTime === chosenSlot.startTime &&
    !draftChangedThisTurn;

  const isExplicitConfirm =
    isAffirmativeConfirmation(cleanText) ||
    (extraction.intent === 'confirm' && !isRejectionOrCancel(cleanText));

  const isConfirmedTurn = matchesActiveDraft && isExplicitConfirm;
  const paymentHandlesLine = formatPaymentHandlesLine(provider, lang);
  const totalFormatted = formatDmTotalPrice(quote.totalPrice, quote.currency as CurrencyCode, lang);
  const depositFormatted = formatDepositTokenValue(provider, quote, lang);
  const depositRequiredFlag =
    quote.depositRequired > 0 || Boolean(provider.requireDepositReceipt && quote.totalPrice > 0);
  const timeRange = formatDmBookingTimeLabel(chosenSlot.startTime, chosenSlot.endTime, lang);

  if (!isConfirmedTurn) {
    const replyText = renderDmTemplateSafely({
      key: 'confirm_booking',
      lang,
      customBody: storeTemplates.confirm_booking,
      values: {
        client_name: senderName,
        store_name: provider.name,
        service_name: selectedService.title,
        date: selectedDate,
        time: timeRange,
        total: totalFormatted,
        deposit_amount: depositFormatted,
        payment_handles: paymentHandlesLine,
      },
      enforceDepositFact: depositRequiredFlag,
      hasPaymentHandles: Boolean(paymentHandlesLine),
    });

    await saveTurnReply(db, convo.id, {
      state: 'awaiting_confirm',
      draftServiceId: selectedService.id,
      draftDate: selectedDate,
      draftTime: chosenSlot.startTime,
      handoffPaused: 0,
      lastMessageAt: nowIso,
      senderName,
      senderUsername,
      lastMessageText: cleanText.slice(0, 400),
      inboundMessageId: inboundMsgId,
      replyText,
      preferredLang: lang,
    });
    return { action: 'replied', extraction, replyText };
  }

  // Allocate optimal staff & insert booking into Zahya D1
  let assignedStaffId = '';
  let assignedStaffName = '';
  if (eligibleStaff.length > 0) {
    const weekMin = addDaysYmd(selectedDate, -3);
    const weekMax = addDaysYmd(selectedDate, 3);
    const weekRes = await db
      .prepare(
        "SELECT staff_member_id, booking_date, start_time, end_time, booking_status FROM bookings WHERE provider_id = ? AND booking_date >= ? AND booking_date <= ? AND booking_status != 'cancelled'",
      )
      .bind(provider.id, weekMin, weekMax)
      .all<Pick<BookingRow, 'staff_member_id' | 'booking_date' | 'start_time' | 'end_time' | 'booking_status'>>();
    const winner = pickOptimalStaffMember({
      eligibleStaff,
      startTime: chosenSlot.startTime,
      endTime: chosenSlot.endTime,
      bufferMinutes: quote.combinedBufferMinutes,
      dayBookings: existingBookings,
      rollingStats: computeStaffWorkloads(weekRes.results ?? [], selectedDate),
    });
    if (!winner) {
      const altTimes = openSlots.slice(0, 5).map((s) => s.startTime).join(', ');
      const replyText =
        lang === 'ar'
          ? `للأسف الساعة ${chosenSlot.startTime} اتأخدت لسه حالاً. المواعيد المتاحة يوم ${selectedDate}: ${altTimes}.`
          : `That ${chosenSlot.startTime} slot was just taken. Open times on ${selectedDate}: ${altTimes}.`;
      await saveTurnReply(db, convo.id, {
        state: 'awaiting_time',
        draftServiceId: selectedService.id,
        draftDate: selectedDate,
        draftTime: '',
        handoffPaused: 0,
        lastMessageAt: nowIso,
        senderName,
        senderUsername,
        lastMessageText: cleanText.slice(0, 400),
        inboundMessageId: inboundMsgId,
        replyText,
        preferredLang: lang,
      });
      return { action: 'replied', extraction, replyText };
    }
    assignedStaffId = winner.id;
    assignedStaffName = winner.displayName;
  }

  const bookingId = `bk_${crypto.randomUUID().replace(/-/g, '')}`;
  const qrToken = `qr_${crypto.randomUUID().replace(/-/g, '')}`;
  const clientName =
    input.senderName.trim() ||
    (input.senderUsername ? `@${input.senderUsername.replace(/^@+/, '')}` : 'Instagram Client');
  const igTag = input.senderUsername ? `ig:@${input.senderUsername.replace(/^@+/, '')}` : `ig:${input.senderId}`;
  const notes = `Booked via Instagram DM (${igTag})`;

  await db
    .prepare(
      `INSERT INTO bookings (
        id, provider_id, clerk_user_id, client_email, service_id, service_ids, service_summary,
        client_name, client_whatsapp, booking_date, start_time, end_time,
        location_mode, client_address, total_price, deposit_required, currency,
        receipt_url, deposit_status, booking_status, qr_token, qr_status, notes,
        staff_member_id, staff_member_name, staff_assignment_mode, created_at
      ) VALUES (?, ?, NULL, '', ?, ?, ?, ?, ?, ?, ?, ?, 'studio', '', ?, ?, ?, '', 'unpaid', 'pending', ?, 'active', ?, ?, ?, 'auto', ?)`,
    )
    .bind(
      bookingId,
      provider.id,
      selectedService.id,
      selectedService.id,
      quote.titlesSummary,
      clientName.slice(0, 80),
      igTag.slice(0, 64),
      selectedDate,
      chosenSlot.startTime,
      chosenSlot.endTime,
      quote.totalPrice,
      quote.depositRequired,
      quote.currency,
      qrToken,
      notes,
      assignedStaffId,
      assignedStaffName,
      nowIso,
    )
    .run();

  const passUrl = `${input.origin}/check-in/${qrToken}`;
  const specialistLine = assignedStaffName
    ? lang === 'ar'
      ? `الأخصائية\n${assignedStaffName}`
      : `Specialist: ${assignedStaffName}`
    : '';
  const bookedCore = renderDmTemplateSafely({
    key: 'booked_confirmation',
    lang,
    customBody: storeTemplates.booked_confirmation,
    values: {
      client_name: senderName,
      store_name: provider.name,
      service_name: selectedService.title,
      date: selectedDate,
      time: timeRange,
      total: totalFormatted,
      deposit_amount: depositFormatted,
      payment_handles: paymentHandlesLine,
      check_in_url: passUrl,
    },
    enforceDepositFact: depositRequiredFlag && !storeTemplates.deposit_instructions,
    hasPaymentHandles: Boolean(paymentHandlesLine),
  });

  const depositBlock = depositRequiredFlag
    ? renderDmTemplateSafely({
        key: 'deposit_instructions',
        lang,
        customBody: storeTemplates.deposit_instructions,
        values: {
          client_name: senderName,
          store_name: provider.name,
          service_name: selectedService.title,
          date: selectedDate,
          time: timeRange,
          total: totalFormatted,
          deposit_amount: depositFormatted,
          payment_handles: paymentHandlesLine,
          check_in_url: passUrl,
        },
        enforceDepositFact: true,
        hasPaymentHandles: Boolean(paymentHandlesLine),
      })
    : '';

  const replyParts = [bookedCore, specialistLine];
  if (depositBlock) {
    const hasCustomBookedDeposit = Boolean(
      storeTemplates.booked_confirmation?.includes('{deposit_amount}') && !storeTemplates.deposit_instructions,
    );
    if (!hasCustomBookedDeposit) {
      replyParts.push(depositBlock);
    }
  }
  const replyText = replyParts.filter(Boolean).join('\n');

  await saveTurnReply(db, convo.id, {
    state: 'booked',
    draftServiceId: '',
    draftDate: '',
    draftTime: '',
    handoffPaused: 0,
    lastMessageAt: nowIso,
    senderName,
    senderUsername,
    lastMessageText: cleanText.slice(0, 400),
    inboundMessageId: inboundMsgId,
    replyText,
    preferredLang: lang,
    lastBookingId: bookingId,
  });

  await bumpSyncVersion(db, provider.id);

  return {
    action: 'booked',
    bookingId,
    qrToken,
    extraction,
    replyText,
  };
}
