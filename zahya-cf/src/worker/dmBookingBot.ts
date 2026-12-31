import { resolveBookingGoogleMapsInfo } from '../shared/branches.ts';
import {
  buildDynamicServiceTokenValues,
  DM_TEMPLATE_SPECS,
  formatDmBookingTimeLabel,
  formatDmOpenDatesBlock,
  formatDmPaymentHandlesBlock,
  formatDmServiceInlineSummary,
  formatDmServiceMenuItem,
  formatDmSlotsBlock,
  formatDmTotalPrice,
  formatDmWeekdayDateLabel,
  isValidDmTemplateKey,
  MAX_DYNAMIC_SERVICE_TOKENS,
  parseDynamicServiceToken,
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
import {
  buildDefaultIgRuleDmText,
  computeOfferSavingsPercent,
  getOfferOriginalPriceForCurrency,
  IG_IB_BOOK_PAYLOAD,
  IG_IB_CANCEL_PAYLOAD,
  IG_IB_CUSTOM_PREFIX,
  IG_IB_INQUIRY_PAYLOAD,
  IG_IB_MENU_PAYLOAD,
  IG_IB_OFFER_PREFIX,
  IG_IB_PREFIX,
  isOfferExpired,
  normalizeIgMatchText,
  parseKeywordList,
  renderIgRuleDmText,
  selectBestIgRule,
} from '../shared/igGrowth.ts';
import { isProviderProActive } from '../shared/proPlan.ts';
import {
  buildZahyaHqDestinations,
  buildZahyaHqPricingText,
  buildZahyaHqWelcomeText,
  isZahyaHqSlug,
  resolveZahyaHqTargetUrl,
  ZAHYA_HQ_PRICING_PAYLOAD,
} from '../shared/zahyaHq.ts';
import type {
  CurrencyCode,
  DmChannelPlatform,
  DmTemplateKey,
  DmTemplateLang,
  Provider,
  Service,
} from '../shared/types.ts';
import { buildZahyaHqProviderRow } from './zahyaHq.ts';
import { cancelBookingRecord } from './bookingCleanup.ts';
import {
  mapIgAutomationRuleRow,
  mapIgIceBreakerRow,
  mapProviderRow,
  mapServiceRow,
  type BookingRow,
  type IgAutomationRuleRow,
  type IgIceBreakerRow,
  type ProviderRow,
  type ServiceRow,
} from './db.ts';
import { detectImageMime } from './media.ts';
import { buildStorefrontIgBookingUrl, signIgBookingContextToken } from './igLinkToken.ts';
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
  igTokenSecret?: string;
  zernioApiKey?: string;
  fetchAttachmentBytes?: (url: string) => Promise<Uint8Array | null>;
  resolveFallbackAttachmentUrl?: () => Promise<string | null>;
  resolveFallbackStoryReply?: () => Promise<IncomingDmInput['storyReply'] | null>;
}

export interface DmConversationRow {
  id: string;
  store_slug: string;
  platform?: string;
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
  greeting_sent_at?: string;
  followup_due_at?: string;
  followup_triggered_at?: string;
  alert_type?: string;
  draft_client_name?: string;
  draft_client_phone?: string;
  draft_flow_mode?: string;
  draft_cancel_booking_ids?: string;
  crm_status?: string;
  assigned_team_member_id?: string;
  assigned_staff_name?: string;
  crm_tags?: string;
  unread_count?: number;
  last_inbound_at?: string;
  last_staff_read_at?: string;
}

export interface DmInteractiveButton {
  type: 'postback' | 'url';
  title: string;
  payload?: string;
  url?: string;
  waFollowBody?: string;
}

export interface DmQuickReplyChip {
  title: string;
  payload: string;
  description?: string;
}

export interface DmGenericElement {
  title: string;
  subtitle?: string;
  imageUrl?: string;
  buttons?: DmInteractiveButton[];
}

export interface DmStructuredReply {
  text: string;
  fallbackText?: string;
  buttons?: DmInteractiveButton[];
  quickReplies?: DmQuickReplyChip[];
  listButtonTitle?: string;
  attachmentUrl?: string;
  attachmentType?: 'image';
  template?: {
    type: 'generic';
    elements: DmGenericElement[];
  };
}

export interface IncomingDmInput {
  storeSlug: string;
  accountId: string;
  channel?: DmChannelPlatform;
  threadId: string;
  senderId: string;
  senderPhone?: string;
  messageId?: string;
  senderName: string;
  senderUsername: string;
  text: string;
  postbackPayload?: string;
  storyReply?: {
    storyId: string;
    storyUrl?: string;
    linkStickerUrl?: string;
  };
  attachmentUrl?: string;
  attachmentType?: string;
  mediaKind?: 'voice' | 'media';
  origin: string;
}

export interface DmMessageRecordInput {
  conversationId: string;
  storeSlug: string;
  accountId: string;
  threadId: string;
  senderId: string;
  direction: 'inbound' | 'outbound';
  senderRole: 'client' | 'bot' | 'staff' | 'phone_app' | 'note';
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
  structuredReplies?: DmStructuredReply[];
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
  storeArabicCustomHint = false,
  senderNameHint = '',
): DmReplyLang {
  if (hasArabicScript(text)) return 'ar';

  const cleanLower = text.trim().toLowerCase();
  const prevLang: DmReplyLang | null =
    convo.preferred_lang === 'ar' || hasArabicScript(convo.last_reply_text || '')
      ? 'ar'
      : convo.preferred_lang === 'en'
        ? 'en'
        : null;

  // Avoid flipping Arabic stores/conversations to English when tapping "Main menu"
  if ((cleanLower === 'main menu' || cleanLower === 'menu') && (storeArabicCustomHint || prevLang === 'ar')) {
    return 'ar';
  }

  // Explicit English switch / full English sentence
  if (
    /\b(hi|hello|hey|good morning|good evening|please|book|which|when|what|price|prices|pricing|how much|cost|rate|rates|fee|fees|menu|catalog|list|services|manager|human|english|thursday|wednesday|tomorrow|today|thanks|thank you|thank u|thx|perfect|great|awesome|cool|got it|change|cancel)\b/i.test(
      cleanLower,
    )
  ) {
    return 'en';
  }

  // Keep existing conversation language on short selections (e.g. "1", "2pm", "industrail", "YES")
  if (prevLang && convo.state !== 'collecting') {
    return prevLang;
  }

  // Symbol/digit-only starter: check sender name (when empty text like voice note), store profile & template language
  if (!/[a-zA-Z]/.test(text)) {
    if (!cleanLower && !prevLang && senderNameHint && hasArabicScript(senderNameHint)) {
      return 'ar';
    }
    const storeSample = `${provider.name} ${provider.tagline} ${activeServices
      .slice(0, 4)
      .map((s) => s.title)
      .join(' ')}`;
    return hasArabicScript(storeSample) || storeArabicCustomHint ? 'ar' : prevLang ?? 'en';
  }

  return storeArabicCustomHint && !prevLang ? 'ar' : 'en';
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
  const norm = normalizeArabicText(text).replace(/[!.؟?]+/g, ' ').trim();
  return (
    clean === '/book' ||
    /\b(restart|start over|new booking|book again|main menu)\b/.test(clean) ||
    /(احجز تاني|حجز جديد|ابدا حجز|ابدا من جديد|القائمه الرئيسية|القائمه|البدايه)/.test(norm)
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
  const norm = normalizeArabicText(text);
  if (
    /\b(manager|human|staff|representative|agent|support|complaint|refund|owner|talk to someone|speak to (a )?(manager|person|human|staff)|real person)\b/.test(
      clean,
    ) ||
    /(مدير|خدمة عملاء|موظف|بني آدم|حد يرد|شكوى|استرداد|شكوي)/.test(clean)
  ) {
    return true;
  }
  if (isPriceOrMenuInquiry(clean)) return false;
  return (
    /\b(i have a question|have a question|want to ask|ask a question)\b/.test(clean) ||
    /(داير اسال|دايره اسال|عايز اسال|عايزه اسال|ممكن اسال|اقدر اسال|ابغي اسال|ابغى اسال|اريد اسال|عندي سوال|عندي استفسار|ممكن استفسار)/.test(
      norm,
    )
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

export function parseDraftServiceIds(raw: string | null | undefined, activeServices: Service[]): Service[] {
  if (!raw) return [];
  const parts = raw
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  const out: Service[] = [];
  const seen = new Set<string>();
  for (const id of parts) {
    if (seen.has(id)) continue;
    const found = activeServices.find((s) => s.id === id);
    if (found) {
      seen.add(id);
      out.push(found);
    }
  }
  return out;
}

export function serializeServiceIds(services: Service[]): string {
  return services.map((s) => s.id).join(',');
}

function mergeUniqueServices(base: Service[], additions: Service[]): Service[] {
  const out: Service[] = [];
  const seen = new Set<string>();
  for (const s of [...base, ...additions]) {
    if (!seen.has(s.id)) {
      seen.add(s.id);
      out.push(s);
    }
  }
  return out;
}

export function matchMultiServiceBundle(rawText: string | null | undefined, activeServices: Service[]): Service[] {
  if (!rawText || activeServices.length < 2) return [];
  const cleanRaw = rawText.trim();
  if (!cleanRaw) return [];

  // Exact match to a single service title (e.g. "Silk Press & Waves") must remain a single service
  const normFull = normalizeArabicText(cleanRaw);
  if (activeServices.some((s) => normalizeArabicText(s.title) === normFull)) {
    return [];
  }

  // Split on explicit bundle separators (+, comma, Arabic comma, &, /, |, " و ", " and ")
  const hasPlusOrCommaOrAnd =
    /[+,،&/|]|\s+و\s+|\s+and\s+/i.test(cleanRaw) ||
    /(?:^|[\s\d٠-٩])و(?=[\s\d٠-٩])/i.test(cleanRaw);
  if (!hasPlusOrCommaOrAnd) return [];

  const segments = cleanRaw
    .split(/[+,،&/|]+|\s+و\s+|\s+and\s+/i)
    .map((s) => s.trim())
    .filter(Boolean);
  if (segments.length < 2) return [];

  const picked: Service[] = [];
  const seen = new Set<string>();
  for (const seg of segments) {
    let matched: Service | null = null;
    const pureDigits = normalizeArabicDigits(seg).trim();
    if (/^\d{1,3}$/.test(pureDigits)) {
      const idx = Number.parseInt(pureDigits, 10);
      if (idx >= 1 && idx <= activeServices.length) {
        matched = activeServices[idx - 1];
      }
    }
    if (!matched) {
      const segNorm = normalizeArabicText(seg);
      const exactTitle = activeServices.find((s) => normalizeArabicText(s.title) === segNorm);
      if (exactTitle) {
        matched = exactTitle;
      } else {
        const candidates = matchServicesByHint(seg, activeServices);
        if (candidates.length > 0) {
          matched = candidates[0];
        }
      }
    }
    if (matched && !seen.has(matched.id)) {
      seen.add(matched.id);
      picked.push(matched);
    }
  }

  return picked.length >= 2 ? picked : [];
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

/**
 * Prevents small Workers AI models from inventing "today" or arbitrary dates when the
 * user's message contains no date, weekday, month, or relative-day expression at all.
 */
export function hasExplicitDateCueInMessage(text: string, nowCairoDate: string): boolean {
  if (!text) return false;
  if (resolveDateHintToYmd(text, nowCairoDate) !== null) return true;
  const clean = normalizeArabicText(normalizeArabicDigits(text)).toLowerCase();
  if (!clean) return false;
  if (/\d{1,2}\s*[-/]\s*\d{1,2}/.test(clean)) return true;
  if (
    /(?:^|[\s،,!.؟?])(?:today|tdy|tonight|tomorrow|tomorow|tommorow|tmrw|tmr|tmmrw|tmmw|yesterday|next\s+week|this\s+week|weekend|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|wensday|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|bokra|bukra|naharda|nharda|ba3d|b3d|baad|arb3a|arba3|khamis|khamees|gom3a|goma|sabt|etnein|etnen|talat|tlat|january|february|march|april|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)(?=$|[\s،,!.؟?])/.test(
      clean,
    ) ||
    /(?:^|[\s،,!.؟?])(?:\d{1,2}\s+may|may\s+\d{1,2})(?=$|[\s،,!.؟?])/.test(clean)
  ) {
    return true;
  }
  return /(?:النهارده|النهاردة|اليوم|بكرة|بكره|غدا|غداً|توداي|تومورو|الاسبوع|بتاريخ|الجاي|الجاية|القادم|القادمة|الاحد|الاثنين|الاتنين|الثلاثاء|التلات|الاربعاء|الاربع|الخميس|الجمعة|السبت|ودنس|توزد|ماندي|ثورز|فراي|ساتر|صاند|يناير|فبراير|مارس|ابريل|مايو|يونيو|يوليو|اغسطس|سبتمبر|اكتوبر|نوفمبر|ديسمبر|(?:^|\s)يوم\s*\d{1,2}(?=$|\s))/.test(
    clean,
  );
}

export function sanitizeParsedAiExtraction(
  parsed: Record<string, unknown>,
  activeServices: Service[],
  nowCairoDate: string,
  sourceMessageText?: string,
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
  if (serviceHint && /\b\d[\d,.]*\s*(?:EGP|SDG|USD|SAR|AED|EUR|GBP|QAR|KWD|BHD|OMR|JOD|TRY)\b|https?:\/\/|@instapay/i.test(serviceHint)) {
    serviceHint = null;
  }
  if (boundedIndex !== null) {
    serviceHint = activeServices[boundedIndex - 1]?.title ?? serviceHint;
  }

  const rawDateHint =
    typeof parsed.date_hint === 'string' && parsed.date_hint.trim()
      ? parsed.date_hint.trim().slice(0, 40)
      : null;
  let validDateHint = rawDateHint ? resolveDateHintToYmd(rawDateHint, nowCairoDate) : null;
  if (validDateHint && sourceMessageText && !hasExplicitDateCueInMessage(sourceMessageText, nowCairoDate)) {
    validDateHint = null;
  }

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

  const multiBundle = matchMultiServiceBundle(messageText, activeServices);
  if (multiBundle.length >= 2) {
    return {
      intent: 'book',
      service_index: null,
      service_hint: multiBundle.map((s) => s.title).join(' + '),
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
    'Set date_hint to null unless the user explicitly mentions a day, weekday, or date (NEVER default to Today).',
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
      return sanitizeParsedAiExtraction(parsed, activeServices, nowCairoDate, messageText);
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

function summarizeServicesOption(provider: Provider, services: Service[], lang: DmReplyLang = 'en'): string {
  if (services.length <= 1 && services[0]) {
    return summarizeServiceOption(provider, services[0], lang);
  }
  const quote = computeMultiServiceQuote(provider, services);
  const titleSummary = services.map((s) => s.title).join(' + ');
  return formatDmServiceInlineSummary({
    title: titleSummary,
    totalPrice: quote.totalPrice,
    currency: quote.currency as CurrencyCode,
    durationMinutes: quote.totalDurationMinutes,
    lang,
  });
}

function formatCartItemsBlock(provider: Provider, services: Service[], lang: DmReplyLang): string {
  return services
    .map((svc) => `• ${summarizeServiceOption(provider, svc, lang)}`)
    .join('\n');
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
  const lineLimit = Math.max(80, maxChars - 80);

  type MenuEntry = (typeof opts.entries)[number];
  const entryByIndex = new Map<number, MenuEntry>();
  for (const entry of opts.entries) {
    entryByIndex.set(entry.index1Based, entry);
  }

  const defaultBlockForEntry = (entry: MenuEntry): string => {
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
  };

  if (opts.entries.length === 0) {
    return { messages: [], currentPage: 0, totalPages: 1, hasMorePages: false };
  }

  const defaultCta =
    opts.lang === 'ar'
      ? 'اكتب رقم الخدمة أو اسمها للحجز.'
      : 'Reply with the service number or name to book.';
  const rawGreeting = opts.customGreeting && opts.customGreeting.trim() ? opts.customGreeting.trim() : '';
  const hasServicesBlob = !rawGreeting || rawGreeting.includes('{services_list}');
  const hasIndexedServiceTokens =
    Boolean(rawGreeting) && /\{service_[1-9]\d{0,2}(?:_price)?\}/i.test(rawGreeting);

  let header = '';
  let rawCtaAfter = '';
  let itemBlocks: string[] = [];

  if (!hasServicesBlob && hasIndexedServiceTokens) {
    // Merchant customized per-service layout using {service_1}, {service_1_price}, etc.
    const dynamicMap: Record<string, string> = {};
    for (const entry of opts.entries) {
      const svcQuote = computeMultiServiceQuote(opts.provider, [entry.service]);
      const vals = buildDynamicServiceTokenValues(
        [
          {
            title: entry.service.title,
            totalPrice: svcQuote.totalPrice,
            currency: svcQuote.currency as CurrencyCode,
            durationMinutes: svcQuote.totalDurationMinutes,
          },
        ],
        opts.lang,
      );
      dynamicMap[`service_${entry.index1Based}`] = vals.service_1 ?? entry.service.title;
      dynamicMap[`service_${entry.index1Based}_price`] = vals.service_1_price ?? '';
    }

    const substituteLine = (line: string): string =>
      line
        .replace(/\{client_name\}/gi, opts.clientName)
        .replace(/\{store_name\}/gi, opts.provider.name)
        .replace(/\{service_([1-9]\d{0,2})(_price)?\}/gi, (_m, idxStr: string, priceSuffix?: string) => {
          const k = `service_${idxStr}${priceSuffix ? '_price' : ''}`;
          return dynamicMap[k] ?? '';
        })
        .replace(/ {2,}/g, ' ')
        .trimEnd();

    const lines = rawGreeting.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    let firstSvcLine = -1;
    let lastSvcLine = -1;
    for (let i = 0; i < lines.length; i++) {
      if (parseDynamicServiceTokenFromLine(lines[i])) {
        if (firstSvcLine === -1) firstSvcLine = i;
        lastSvcLine = i;
      }
    }

    header = lines
      .slice(0, firstSvcLine)
      .map(substituteLine)
      .filter((l, idx, arr) => l.trim() || (idx > 0 && idx < arr.length - 1))
      .join('\n')
      .trim();
    rawCtaAfter = lines
      .slice(lastSvcLine + 1)
      .map(substituteLine)
      .join('\n')
      .trim();

    const includedIndices = new Set<number>();
    let currentIdx: number | null = null;
    let currentLines: string[] = [];
    const flushCurrentBlock = () => {
      if (currentIdx !== null && entryByIndex.has(currentIdx)) {
        const joined = currentLines.join('\n').trim();
        if (joined) {
          itemBlocks.push(joined.length > lineLimit ? `${sliceSafeUnicode(joined, lineLimit - 1)}…` : joined);
          includedIndices.add(currentIdx);
        }
      }
      currentIdx = null;
      currentLines = [];
    };

    for (let i = firstSvcLine; i <= lastSvcLine; i++) {
      const lineTokIdx = parseDynamicServiceTokenFromLine(lines[i]);
      if (lineTokIdx !== null) {
        if (!entryByIndex.has(lineTokIdx)) {
          flushCurrentBlock();
          continue;
        }
        if (currentIdx !== null && lineTokIdx !== currentIdx) {
          flushCurrentBlock();
        }
        currentIdx = lineTokIdx;
        const renderedLine = substituteLine(lines[i]).trim();
        if (renderedLine) currentLines.push(renderedLine);
      } else if (currentIdx !== null) {
        const renderedCont = substituteLine(lines[i]).trim();
        if (renderedCont) {
          currentLines.push(renderedCont);
        } else {
          flushCurrentBlock();
        }
      }
    }
    flushCurrentBlock();

    // Never hide newly added active services omitted from a custom {service_i} greeting
    for (const entry of opts.entries) {
      if (!includedIndices.has(entry.index1Based)) {
        itemBlocks.push(defaultBlockForEntry(entry));
      }
    }
  } else {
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
    header = markerIdx >= 0 ? shell.slice(0, markerIdx).trimEnd() : shell.trim();
    rawCtaAfter = markerIdx >= 0 ? shell.slice(markerIdx + SENTINEL.length).trim() : '';
    itemBlocks = opts.entries.map(defaultBlockForEntry);
  }

  const extraTail = (opts.extraNotes ?? []).filter(Boolean).join('\n').trim();
  const baseCta = rawCtaAfter || defaultCta;
  let ctaMessage = [extraTail, baseCta].filter(Boolean).join('\n').trim();

  // Keep header compact so service entries pack efficiently
  if (header.length > Math.floor(maxChars * 0.45)) {
    header = `${sliceSafeUnicode(header, Math.floor(maxChars * 0.45) - 1)}…`;
  }
  if (ctaMessage.length > maxChars) {
    ctaMessage = `${sliceSafeUnicode(ctaMessage, maxChars - 1)}…`;
  }

  const contHeader = opts.lang === 'ar' ? 'تابع الخدمات المتاحة:' : 'More services:';
  const packWholeEntries = (
    firstChunkHeader: string,
    nextChunkHeader: string,
    items: string[],
    perGroupMaxItems?: number,
  ): string[][] => {
    const groups: string[][] = [];
    let curGroup: string[] = [];
    for (const entry of items) {
      const h = groups.length === 0 ? firstChunkHeader : nextChunkHeader;
      const cand = composeMenuChunk(h, [...curGroup, entry], '');
      const hitCountLimit = perGroupMaxItems !== undefined && curGroup.length >= perGroupMaxItems;
      if (curGroup.length > 0 && (hitCountLimit || cand.length > maxChars)) {
        groups.push(curGroup);
        curGroup = [entry];
      } else {
        curGroup.push(entry);
      }
    }
    if (curGroup.length > 0) groups.push(curGroup);
    return groups;
  };

  if (mode === 'paged') {
    const nextHint =
      opts.lang === 'ar'
        ? 'اكتب رقم الخدمة أو اسمها، أو اكتب "التالي" لعرض باقي الخدمات.'
        : 'Reply with a service number/name, or type "next" for more services.';
    const pages = packWholeEntries(header, contHeader, itemBlocks, PAGED_MENU_ITEMS_PER_PAGE);
    const totalPages = pages.length;
    const safePage = ((Math.trunc(opts.page ?? 0) % totalPages) + totalPages) % totalPages;
    const chosenHeader =
      totalPages > 1
        ? safePage === 0
          ? `${header}${header ? '\n' : ''}(${opts.lang === 'ar' ? `صفحة 1/${totalPages}` : `Page 1/${totalPages}`})`
          : `${opts.lang === 'ar' ? `تابع الخدمات (صفحة ${safePage + 1}/${totalPages}):` : `More services (Page ${safePage + 1}/${totalPages}):`}`
        : header;
    const listBody = composeMenuChunk(chosenHeader, pages[safePage], '');
    const pageCta = totalPages > 1 ? [extraTail, nextHint].filter(Boolean).join('\n').trim() : ctaMessage;
    const msgs = pageCta ? [listBody, pageCta] : [listBody];
    return {
      messages: msgs.filter(Boolean),
      currentPage: safePage,
      totalPages,
      hasMorePages: totalPages > 1,
    };
  }

  // Default: 'chunked' mode — pack complete service entries under <=900 chars,
  // then send the call-to-action prompt as a separate final message.
  const groups = packWholeEntries(header, contHeader, itemBlocks);
  const messages = groups.map((grp, i) => composeMenuChunk(i === 0 ? header : contHeader, grp, ''));
  if (ctaMessage) {
    messages.push(ctaMessage);
  }
  return {
    messages: messages.filter(Boolean),
    currentPage: 0,
    totalPages: Math.max(1, messages.length),
    hasMorePages: false,
  };
}

function parseDynamicServiceTokenFromLine(line: string): number | null {
  const m = /\{([a-z0-9_]+)\}/gi;
  let match: RegExpExecArray | null;
  while ((match = m.exec(line)) !== null) {
    const dyn = parseDynamicServiceToken(match[1] ?? '');
    if (dyn) return dyn.index;
  }
  return null;
}

function formatYmdWithWeekday(ymd: string, lang: DmReplyLang): string {
  return formatDmWeekdayDateLabel(ymd, lang, true);
}

function formatOpenDatesList(dates: string[], lang: DmReplyLang): string {
  return formatDmOpenDatesBlock(dates, lang);
}

function nextOpenWorkingDates(
  provider: Provider,
  nowCairoDate: string,
  count = 30,
  maxScanDays = 90,
): string[] {
  const dates: string[] = [];
  for (let i = 0; i < maxScanDays && dates.length < count; i++) {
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

export type DmTemplatesByLangMap = {
  ar: Partial<Record<DmTemplateKey, string>>;
  en: Partial<Record<DmTemplateKey, string>>;
};

export async function loadDmTemplatesByLang(
  db: D1Database,
  storeSlug: string,
): Promise<DmTemplatesByLangMap> {
  const out: DmTemplatesByLangMap = { ar: {}, en: {} };
  try {
    const res = await db
      .prepare('SELECT template_key, lang, body_text FROM dm_message_templates WHERE store_slug = ?')
      .bind(storeSlug)
      .all<{ template_key: string; lang: string; body_text: string }>();
    for (const row of res.results ?? []) {
      const k = String(row.template_key ?? '').trim();
      const l = String(row.lang ?? '').trim();
      const txt = String(row.body_text ?? '').trim();
      if (!txt || !isValidDmTemplateKey(k)) continue;
      if (l === 'en') out.en[k] = txt;
      else if (l === 'ar') out.ar[k] = txt;
    }
    return out;
  } catch {
    return out;
  }
}

export function doesStorePreferArabicTemplates(byLang: DmTemplatesByLangMap): boolean {
  const optionKeys: readonly DmTemplateKey[] = [
    'welcome_menu',
    'booking_link_dm',
    'btn_book',
    'btn_inquiry',
    'btn_cancel',
    'btn_open_qr',
    'btn_open_location',
    'inquiry_prompt',
    'complaint_prompt',
    'booking_submitted_dm',
    'qr_confirm_dm',
    'closing_thanks',
  ];
  const arOptCount = optionKeys.filter((k) => Boolean(byLang.ar[k]?.trim())).length;
  const enOptCount = optionKeys.filter((k) => Boolean(byLang.en[k]?.trim())).length;
  if (arOptCount > enOptCount) return true;
  if (enOptCount > arOptCount) return false;
  return Object.keys(byLang.ar).length > Object.keys(byLang.en).length;
}

export async function loadDmTemplatesForStoreLang(
  db: D1Database,
  storeSlug: string,
  lang: DmTemplateLang,
): Promise<Partial<Record<DmTemplateKey, string>>> {
  const all = await loadDmTemplatesByLang(db, storeSlug);
  return lang === 'en' ? all.en : all.ar;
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

export const MENU_PAYLOAD_BOOK = 'ZAHYA_MENU:BOOK';
export const MENU_PAYLOAD_INQUIRY = 'ZAHYA_MENU:INQUIRY';
export const MENU_PAYLOAD_CANCEL = 'ZAHYA_MENU:CANCEL';
export const MENU_PAYLOAD_HOME = 'ZAHYA_MENU:HOME';
export const SVC_PAYLOAD_PREFIX = 'ZAHYA_SVC:';
export const CART_ADD_PAYLOAD_PREFIX = 'ZAHYA_CART_ADD:';
export const CART_CHECKOUT_PAYLOAD = 'ZAHYA_CART:CHECKOUT';
export const CART_BROWSE_PAYLOAD = 'ZAHYA_CART:BROWSE';
export const CART_CLEAR_PAYLOAD = 'ZAHYA_CART:CLEAR';
export const DATE_PAYLOAD_PREFIX = 'ZAHYA_DATE:';
export const DATE_PAGE_PAYLOAD_PREFIX = 'ZAHYA_DATE_PAGE:';
export const TIME_PAYLOAD_PREFIX = 'ZAHYA_TIME:';
export const TIME_PAGE_PAYLOAD_PREFIX = 'ZAHYA_TIME_PAGE:';
export const NAME_PAYLOAD_PREFIX = 'ZAHYA_NAME:';
export const PHONE_PAYLOAD_PREFIX = 'ZAHYA_PHONE:';
export const CONFIRM_PAYLOAD_YES = 'ZAHYA_CONFIRM:YES';
export const CONFIRM_PAYLOAD_NO = 'ZAHYA_CONFIRM:NO';
export const CANCEL_HANDOFF_PAYLOAD = 'ZAHYA_CANCEL:HANDOFF';
export const CANCEL_ACT_PREFIX = 'ZAHYA_CXL_ACT:';
export const CANCEL_PICK_PREFIX = 'ZAHYA_CXL_PICK:';
export const CANCEL_CONFIRM_SINGLE_PREFIX = 'ZAHYA_CXL_CONFIRM:';
export const CANCEL_ABORT_PAYLOAD = 'ZAHYA_CXL_ABORT';
export const CANCEL_CONFIRM_MULTI_PAYLOAD = 'ZAHYA_CXL_CONFIRM_MULTI';

const ACTIVE_BOOKING_STATUSES = new Set(['pending', 'confirmed', 'checked_in']);
const MAX_CAROUSEL_ELEMENTS = 10;

function sanitizeButtonTitle(value: string): string {
  const collapsed = value.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  return sliceSafeUnicode(collapsed, 20);
}

function storePrefersArabic(
  provider: Pick<Provider, 'name' | 'tagline'>,
  activeServices: Service[],
  storeArabicCustomHint = false,
): boolean {
  if (storeArabicCustomHint) return true;
  const sample = `${provider.name} ${provider.tagline} ${activeServices
    .slice(0, 5)
    .map((s) => s.title)
    .join(' ')}`;
  return hasArabicScript(sample);
}

function extractGreetingIntroLine(customGreeting: string | null | undefined, provider: Provider, clientName: string, lang: DmReplyLang): string {
  if (customGreeting && customGreeting.trim()) {
    const clean = customGreeting
      .replace(/\r\n/g, '\n')
      .split('\n')
      .filter((line) => !/\{(?:services_list|service_[1-9]\d{0,2}(?:_price)?)\}/i.test(line))
      .map((line) =>
        line
          .replace(/\{client_name\}/gi, clientName || '')
          .replace(/\{store_name\}/gi, provider.name)
          .replace(/\s+/g, ' ')
          .trim(),
      )
      .filter(Boolean);
    if (clean.length > 0) {
      return clean.slice(0, 2).join('\n');
    }
  }
  const hiName = clientName ? ` ${clientName}` : '';
  return lang === 'ar'
    ? `👋 أهلاً${hiName} بك في ${provider.name}! ✨\nاختر ما تحتاجه من القائمة التالية:`
    : `👋 Welcome${hiName ? ` ${clientName}` : ''} to ${provider.name}! ✨\nHow can we help you today?`;
}

export function buildGreetingMenuStructuredReply(opts: {
  provider: Provider;
  activeServices: Service[];
  senderName: string;
  lang: DmReplyLang;
  customWelcomeMenu?: string | null;
  customGreeting?: string | null;
  customButtonLabels?: { book?: string; inquiry?: string; cancel?: string };
  bookingUrl?: string;
  channel?: DmChannelPlatform;
}): {
  structuredReply: DmStructuredReply;
  fallbackText: string;
} {
  const useArabicButtons = opts.lang === 'ar' || storePrefersArabic(opts.provider, opts.activeServices);
  const btnLang: DmTemplateLang = useArabicButtons ? 'ar' : 'en';
  const bookingUrl = (opts.bookingUrl || '').trim();
  const bookTitle = sanitizeButtonTitle(
    opts.customButtonLabels?.book?.trim() ||
      (bookingUrl
        ? DM_TEMPLATE_SPECS.btn_book.defaults[btnLang]
        : useArabicButtons
          ? 'عرض الاسعار و الحجز'
          : 'Prices & Booking'),
  );
  const inquiryTitle = sanitizeButtonTitle(
    opts.customButtonLabels?.inquiry?.trim() || DM_TEMPLATE_SPECS.btn_inquiry.defaults[btnLang],
  );
  const cancelTitle = sanitizeButtonTitle(
    opts.customButtonLabels?.cancel?.trim() || DM_TEMPLATE_SPECS.btn_cancel.defaults[btnLang],
  );

  // Book Now always opens the booking link directly (no extra step).
  // WhatsApp cannot mix a cta_url button with reply buttons in one bubble, so the WhatsApp sender
  // splits this into a cta_url bubble (Book Now) followed by a 2-button bubble (Questions / Cancel).
  const useDirectUrlButton = Boolean(bookingUrl);
  const bookBtn: DmInteractiveButton = useDirectUrlButton
    ? { type: 'url', title: bookTitle, url: bookingUrl }
    : { type: 'postback', title: bookTitle, payload: MENU_PAYLOAD_BOOK };
  const buttons: DmInteractiveButton[] = [
    bookBtn,
    { type: 'postback', title: inquiryTitle, payload: MENU_PAYLOAD_INQUIRY },
    { type: 'postback', title: cancelTitle, payload: MENU_PAYLOAD_CANCEL },
  ];

  let intro: string;
  if (opts.customWelcomeMenu?.trim()) {
    intro = renderDmTemplateSafely({
      key: 'welcome_menu',
      lang: opts.lang,
      customBody: opts.customWelcomeMenu,
      values: { client_name: opts.senderName, store_name: opts.provider.name },
    });
  } else if (opts.channel !== 'whatsapp' && opts.customGreeting?.trim()) {
    intro = extractGreetingIntroLine(opts.customGreeting, opts.provider, opts.senderName, opts.lang);
  } else if (bookingUrl || opts.channel === 'whatsapp') {
    intro = renderDmTemplateSafely({
      key: 'welcome_menu',
      lang: opts.lang,
      values: { client_name: opts.senderName, store_name: opts.provider.name },
    });
  } else {
    intro = extractGreetingIntroLine(undefined, opts.provider, opts.senderName, opts.lang);
  }

  const promptBody = sliceSafeUnicode(intro, 600);
  const fallbackText = sliceSafeUnicode(
    useDirectUrlButton && bookingUrl && opts.channel !== 'whatsapp'
      ? `${intro}\n\n🔗 ${buttons[0].title}:\n${bookingUrl}\n\n2️⃣ ${buttons[1].title}\n3️⃣ ${buttons[2].title}`
      : `${intro}\n\n1️⃣ ${buttons[0].title}\n2️⃣ ${buttons[1].title}\n3️⃣ ${buttons[2].title}`,
    900,
  );

  return {
    structuredReply: {
      text: promptBody,
      fallbackText,
      buttons,
    },
    fallbackText,
  };
}

function resolveAbsoluteHttpsImageUrl(rawUrl: string | undefined, origin: string): string | undefined {
  const clean = (rawUrl || '').trim();
  if (!clean) return undefined;
  if (clean.startsWith('https://')) return clean;
  if (clean.startsWith('/')) {
    const cleanOrigin = origin.replace(/\/+$/, '');
    if (cleanOrigin.startsWith('https://') || cleanOrigin.startsWith('http://')) {
      return `${cleanOrigin}${clean}`;
    }
  }
  return undefined;
}

function packCarouselBatches<T>(items: T[], maxBatchSize = MAX_CAROUSEL_ELEMENTS): T[][] {
  if (items.length <= maxBatchSize) return items.length > 0 ? [items] : [];
  const batches: T[][] = [];
  for (let i = 0; i < items.length; i += maxBatchSize) {
    batches.push(items.slice(i, i + maxBatchSize));
  }
  if (batches.length >= 2 && batches[batches.length - 1].length === 1 && batches[batches.length - 2].length >= 2) {
    const moved = batches[batches.length - 2].pop()!;
    batches[batches.length - 1].unshift(moved);
  }
  return batches;
}

export function buildServiceCarouselMessages(opts: {
  provider: Provider;
  entries: Array<{ index1Based: number; service: Service }>;
  origin: string;
  lang: DmReplyLang;
  customGreeting?: string | null;
  clientName: string;
  extraNotes?: string[];
  menuMode?: 'chunked' | 'paged';
  page?: number;
  igBookingToken?: string;
  channel?: DmChannelPlatform;
}): {
  structuredReplies: DmStructuredReply[];
  replyMessages: string[];
  joinedFallbackText: string;
  currentPage: number;
  totalPages: number;
  hasMorePages: boolean;
} {
  if (opts.entries.length === 0) {
    return {
      structuredReplies: [],
      replyMessages: [],
      joinedFallbackText: '',
      currentPage: 0,
      totalPages: 1,
      hasMorePages: false,
    };
  }

  const isWhatsApp = opts.channel === 'whatsapp';
  const mode = isWhatsApp ? 'chunked' : opts.menuMode ?? opts.provider.dmMenuMode ?? 'chunked';
  const useArabicButtons =
    opts.lang === 'ar' || storePrefersArabic(opts.provider, opts.entries.map((e) => e.service));
  const fallbackStoreImgUrl =
    resolveAbsoluteHttpsImageUrl(opts.provider.logoUrl, opts.origin) ||
    `${opts.origin.replace(/\/+$/, '')}/api/bookings/service-card-image.png`;
  const buildElements = (slice: Array<{ index1Based: number; service: Service }>): DmGenericElement[] =>
    slice.map((entry) => {
      const quote = computeMultiServiceQuote(opts.provider, [entry.service]);
      const durLabel =
        opts.lang === 'ar' ? `${quote.totalDurationMinutes} د` : `${quote.totalDurationMinutes}m`;
      const subtitleParts: string[] = [];
      if (quote.totalPrice > 0) {
        const origAmt =
          entry.service.itemType === 'offer'
            ? getOfferOriginalPriceForCurrency(entry.service, quote.currency as CurrencyCode)
            : 0;
        const pct = computeOfferSavingsPercent(quote.totalPrice, origAmt);
        const pricePart = formatCurrency(quote.totalPrice, quote.currency as CurrencyCode);
        subtitleParts.push(pct ? `${pricePart} (-${pct}%)` : pricePart);
      }
      subtitleParts.push(durLabel);
      if (quote.totalPrice <= 0 && entry.service.category) {
        subtitleParts.push(entry.service.category);
      }

      const cardUrl = isWhatsApp
        ? ''
        : buildStorefrontIgBookingUrl(opts.origin, opts.provider.slug, {
            serviceId: entry.service.id,
            openDrawer: true,
            igToken: opts.igBookingToken || undefined,
          });

      const titleBadge =
        entry.service.itemType === 'offer'
          ? entry.service.badgeLabel?.trim()
            ? `🎁 ${entry.service.badgeLabel.trim()} · ${entry.service.title}`
            : `🎁 ${entry.service.title}`
          : entry.service.title;

      const resolvedImg = resolveAbsoluteHttpsImageUrl(entry.service.imageUrl, opts.origin);
      return {
        title: sliceSafeUnicode(titleBadge, 80),
        subtitle: sliceSafeUnicode(subtitleParts.join(' · '), 80),
        imageUrl: isWhatsApp ? resolvedImg || fallbackStoreImgUrl : resolvedImg,
        buttons: cardUrl
          ? [
              {
                type: 'url',
                title: sanitizeButtonTitle(useArabicButtons ? 'احجز الآن ✨' : 'Book now ✨'),
                url: cardUrl,
              },
            ]
          : [
              {
                type: 'postback',
                title: sanitizeButtonTitle(
                  isWhatsApp
                    ? useArabicButtons
                      ? 'اختر الخدمة ✨'
                      : 'Select ✨'
                    : useArabicButtons
                      ? 'احجز الآن · Book'
                      : 'Book now',
                ),
                payload: `${SVC_PAYLOAD_PREFIX}${entry.service.id}`,
              },
            ],
      };
    });

  if (isWhatsApp) {
    const batches = packCarouselBatches(opts.entries, MAX_CAROUSEL_ELEMENTS);
    const structuredReplies: DmStructuredReply[] = [];
    const replyMessages: string[] = [];
    const waIntro = opts.lang === 'ar'
      ? `✨ خدمات وعروض ${opts.provider.name}:\nاسحب بين الكروت واضغط «اختر الخدمة ✨» للحجز، أو اكتب رقم أو اسم الخدمة:`
      : `✨ ${opts.provider.name} Services & Offers:\nSwipe cards and tap "Select ✨" to pick your day & time, or type a service name/number:`;

    batches.forEach((grp, idx) => {
      const grpText = grp
        .map((e) => {
          const q = computeMultiServiceQuote(opts.provider, [e.service]);
          return formatDmServiceMenuItem({
            index1Based: e.index1Based,
            title: e.service.title,
            totalPrice: q.totalPrice,
            currency: q.currency as CurrencyCode,
            durationMinutes: q.totalDurationMinutes,
            lang: opts.lang,
          });
        })
        .join('\n');
      const bubblePrompt =
        idx === 0
          ? sliceSafeUnicode(waIntro, 600)
          : opts.lang === 'ar'
            ? `تابع الخدمات المتاحة في ${opts.provider.name} 👇`
            : `More services at ${opts.provider.name} 👇`;
      const fallbackText = sliceSafeUnicode(
        `${idx === 0 ? `${waIntro}\n\n` : ''}${grpText}`,
        MAX_DM_CHUNK_CHARS,
      );
      structuredReplies.push({
        text: bubblePrompt,
        fallbackText,
        template: { type: 'generic', elements: buildElements(grp) },
      });
      replyMessages.push(fallbackText);
    });

    return {
      structuredReplies,
      replyMessages,
      joinedFallbackText: replyMessages.join('\n\n'),
      currentPage: 0,
      totalPages: Math.max(1, structuredReplies.length),
      hasMorePages: false,
    };
  }

  if (mode === 'paged') {
    const pagedText = buildServiceMenuMessages({
      provider: opts.provider,
      entries: opts.entries,
      lang: opts.lang,
      customGreeting: opts.customGreeting,
      clientName: opts.clientName,
      extraNotes: opts.extraNotes,
      menuMode: 'paged',
      page: opts.page ?? 0,
    });
    const totalPages = Math.max(1, Math.ceil(opts.entries.length / PAGED_MENU_ITEMS_PER_PAGE));
    const safePage = pagedText.currentPage;
    const startIdx = safePage * PAGED_MENU_ITEMS_PER_PAGE;
    const pageSlice = opts.entries.slice(startIdx, startIdx + PAGED_MENU_ITEMS_PER_PAGE);
    const listText = pagedText.messages[0] || pageSlice.map((e) => `${e.index1Based}. ${e.service.title}`).join('\n');
    const ctaText = pagedText.messages.slice(1).join('\n\n').trim();

    const structuredReplies: DmStructuredReply[] = [
      {
        text: sliceSafeUnicode(listText, MAX_DM_CHUNK_CHARS),
        template: {
          type: 'generic',
          elements: buildElements(pageSlice),
        },
      },
    ];
    const replyMessages = [listText];
    if (ctaText) {
      structuredReplies.push({ text: sliceSafeUnicode(ctaText, MAX_DM_CHUNK_CHARS) });
      replyMessages.push(ctaText);
    }
    return {
      structuredReplies,
      replyMessages,
      joinedFallbackText: replyMessages.join('\n\n'),
      currentPage: safePage,
      totalPages,
      hasMorePages: totalPages > 1,
    };
  }

  // Default: 'chunked' mode — pack complete service entries into <=10-card Carousels AND <=900-char text fallbacks,
  // followed by ONE detached CTA message cleanly separated at the end.
  const fullTextMenu = buildServiceMenuMessages({
    provider: opts.provider,
    entries: opts.entries,
    lang: opts.lang,
    customGreeting: opts.customGreeting,
    clientName: opts.clientName,
    extraNotes: opts.extraNotes,
    menuMode: 'chunked',
    page: 0,
  });
  const ctaText =
    fullTextMenu.messages.length > 1
      ? fullTextMenu.messages[fullTextMenu.messages.length - 1]
      : opts.lang === 'ar'
        ? 'اضغط «احجز الآن · Book» للحجز مباشرة أو «➕ أضف للسلة» لاختيار أكثر من خدمة (أو اكتبها مثل: flat + rook):'
        : 'Tap "Book now", tap "➕ Add to cart" for multiple services, or reply with service name(s) (e.g. flat + rook):';

  const structuredReplies: DmStructuredReply[] = [];
  const replyMessages: string[] = [];

  let batch: Array<{ index1Based: number; service: Service }> = [];
  let batchFallbackText = '';

  const measureBatchText = (candidate: Array<{ index1Based: number; service: Service }>, isFirst: boolean): string => {
    const built = buildServiceMenuMessages({
      provider: opts.provider,
      entries: candidate,
      lang: opts.lang,
      customGreeting: isFirst ? opts.customGreeting : undefined,
      clientName: opts.clientName,
      extraNotes: isFirst ? opts.extraNotes : undefined,
      menuMode: 'chunked',
      page: 0,
    });
    // Strip the trailing CTA element because ONE detached CTA is appended at the very end
    const withoutCta = built.messages.length > 1 ? built.messages.slice(0, -1) : built.messages;
    if (withoutCta.length !== 1) return '';
    return withoutCta[0];
  };

  for (const entry of opts.entries) {
    const nextBatch = [...batch, entry];
    const isFirstGroup = structuredReplies.length === 0;
    const measured = nextBatch.length <= MAX_CAROUSEL_ELEMENTS ? measureBatchText(nextBatch, isFirstGroup) : '';
    if (batch.length > 0 && (!measured || measured.length > MAX_DM_CHUNK_CHARS)) {
      const finalizedText =
        batchFallbackText || batch.map((e) => `${e.index1Based}. ${e.service.title}`).join('\n');
      structuredReplies.push({
        text: sliceSafeUnicode(finalizedText, MAX_DM_CHUNK_CHARS),
        template: { type: 'generic', elements: buildElements(batch) },
      });
      replyMessages.push(finalizedText);
      batch = [entry];
      batchFallbackText = measureBatchText([entry], false);
    } else {
      batch = nextBatch;
      batchFallbackText = measured;
    }
  }

  if (batch.length > 0) {
    const finalizedText =
      batchFallbackText || batch.map((e) => `${e.index1Based}. ${e.service.title}`).join('\n');
    structuredReplies.push({
      text: sliceSafeUnicode(finalizedText, MAX_DM_CHUNK_CHARS),
      template: { type: 'generic', elements: buildElements(batch) },
    });
    replyMessages.push(finalizedText);
  }

  if (ctaText) {
    const finalCta = sliceSafeUnicode(ctaText, MAX_DM_CHUNK_CHARS);
    structuredReplies.push({ text: finalCta });
    replyMessages.push(finalCta);
  }

  return {
    structuredReplies,
    replyMessages,
    joinedFallbackText: replyMessages.join('\n\n'),
    currentPage: 0,
    totalPages: Math.max(1, structuredReplies.length),
    hasMorePages: false,
  };
}

function computePaginatedWindow<T>(items: T[], requestedPage = 0): {
  items: T[];
  page: number;
  totalPages: number;
  hasPrev: boolean;
  hasNext: boolean;
} {
  if (items.length <= 10) {
    return { items, page: 0, totalPages: 1, hasPrev: false, hasNext: false };
  }
  const pageSlices: Array<{ start: number; end: number }> = [];
  let cursor = 0;
  while (cursor < items.length) {
    const isFirst = pageSlices.length === 0;
    const maxItems = isFirst ? 9 : 8; // reserve slots for Prev/Next within WhatsApp 10-row limit
    const remainingAfter = items.length - (cursor + maxItems);
    const take = remainingAfter <= 1 ? Math.min(items.length - cursor, isFirst ? 10 : 9) : maxItems;
    pageSlices.push({ start: cursor, end: Math.min(items.length, cursor + take) });
    cursor += take;
  }
  const safePage = Math.max(0, Math.min(Math.trunc(requestedPage) || 0, pageSlices.length - 1));
  const slice = pageSlices[safePage];
  return {
    items: items.slice(slice.start, slice.end),
    page: safePage,
    totalPages: pageSlices.length,
    hasPrev: safePage > 0,
    hasNext: safePage < pageSlices.length - 1,
  };
}

function buildWhatsAppDateQuickReplies(dates: string[], lang: DmReplyLang): DmQuickReplyChip[] {
  return dates.slice(0, 10).map((ymd) => ({
    title: sanitizeButtonTitle(formatDmWeekdayDateLabel(ymd, lang, true)),
    payload: `${DATE_PAYLOAD_PREFIX}${ymd}`,
  }));
}

function buildDateQuickReplies(dates: string[], lang: DmReplyLang, page = 0): DmQuickReplyChip[] {
  const win = computePaginatedWindow(dates, page);
  const chips: DmQuickReplyChip[] = win.items.map((ymd) => ({
    title: sanitizeButtonTitle(formatDmWeekdayDateLabel(ymd, lang, true)),
    payload: `${DATE_PAYLOAD_PREFIX}${ymd}`,
  }));
  if (win.hasPrev) {
    chips.unshift({
      title: sanitizeButtonTitle(lang === 'ar' ? '⏮️ أيام سابقة' : '⏮️ Prev days'),
      payload: `${DATE_PAGE_PAYLOAD_PREFIX}${win.page - 1}`,
    });
  }
  if (win.hasNext) {
    chips.push({
      title: sanitizeButtonTitle(lang === 'ar' ? '⏭️ أيام تالية' : '⏭️ Next days'),
      payload: `${DATE_PAGE_PAYLOAD_PREFIX}${win.page + 1}`,
    });
  }
  return chips;
}

function formatShortSlotChipLabel(hhmm: string, lang: DmReplyLang): string {
  const parts = hhmm.split(':');
  const hh = Number(parts[0] ?? 0);
  const mm = Number(parts[1] ?? 0);
  if (!Number.isFinite(hh) || !Number.isFinite(mm)) return sanitizeButtonTitle(hhmm);
  const period = hh >= 12 ? (lang === 'ar' ? 'م' : 'PM') : lang === 'ar' ? 'ص' : 'AM';
  const h12 = hh % 12 === 0 ? 12 : hh % 12;
  return sanitizeButtonTitle(`${h12}:${String(mm).padStart(2, '0')} ${period}`);
}

function formatSlotChipSlice(slots: Array<{ startTime: string }>, lang: DmReplyLang): DmQuickReplyChip[] {
  return slots.slice(0, 10).map((s) => ({
    title: formatShortSlotChipLabel(s.startTime, lang),
    payload: `${TIME_PAYLOAD_PREFIX}${s.startTime}`,
  }));
}

function buildSlotQuickReplies(
  slots: Array<{ startTime: string }>,
  lang: DmReplyLang,
  page = 0,
): DmQuickReplyChip[] {
  const win = computePaginatedWindow(slots, page);
  const chips: DmQuickReplyChip[] = win.items.map((s) => ({
    title: formatShortSlotChipLabel(s.startTime, lang),
    payload: `${TIME_PAYLOAD_PREFIX}${s.startTime}`,
  }));
  if (win.hasPrev) {
    chips.unshift({
      title: sanitizeButtonTitle(lang === 'ar' ? '⏮️ مواعيد سابقة' : '⏮️ Prev times'),
      payload: `${TIME_PAGE_PAYLOAD_PREFIX}${win.page - 1}`,
    });
  }
  if (win.hasNext) {
    chips.push({
      title: sanitizeButtonTitle(lang === 'ar' ? '⏭️ مواعيد تالية' : '⏭️ More times'),
      payload: `${TIME_PAGE_PAYLOAD_PREFIX}${win.page + 1}`,
    });
  }
  return chips;
}

export function normalizeInstagramPhoneInput(raw: string): { valid: boolean; display: string; digits: string } {
  const converted = normalizeArabicDigits(raw).trim();
  if (!converted) return { valid: false, display: '', digits: '' };
  if (/[a-zA-Z\u0600-\u06FF]{3,}/.test(converted)) {
    return { valid: false, display: '', digits: '' };
  }
  const hasPlus = converted.startsWith('+');
  const digits = converted.replace(/[^\d]/g, '');
  if (digits.length < 8 || digits.length > 15) {
    return { valid: false, display: '', digits: '' };
  }
  return {
    valid: true,
    display: hasPlus ? `+${digits}` : digits,
    digits,
  };
}

function buildWhatsAppPhoneQuickReply(
  channel: DmChannelPlatform,
  senderPhoneHint: string,
): DmQuickReplyChip[] | undefined {
  if (channel !== 'whatsapp' || !senderPhoneHint) return undefined;
  const parsed = normalizeInstagramPhoneInput(senderPhoneHint);
  if (!parsed.valid) return undefined;
  return [
    {
      title: sanitizeButtonTitle(`📱 ${parsed.display}`),
      payload: `${PHONE_PAYLOAD_PREFIX}${parsed.display}`,
    },
  ];
}

function sanitizeClientNameInput(raw: string): { valid: boolean; name: string } {
  const collapsed = raw.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (collapsed.length < 2 || collapsed.length > 80) return { valid: false, name: '' };
  if (/^\d+$/.test(collapsed.replace(/[\s+()-]/g, ''))) return { valid: false, name: '' };
  if (!/[a-zA-Z\u0600-\u06FF]/.test(collapsed)) return { valid: false, name: '' };
  return { valid: true, name: collapsed };
}

function phoneDigitsMatch(aRaw: string, bRaw: string): boolean {
  const a = normalizeArabicDigits(aRaw).replace(/[^\d]/g, '');
  const b = normalizeArabicDigits(bRaw).replace(/[^\d]/g, '');
  if (a.length < 7 || b.length < 7) return false;
  if (a === b) return true;
  const tailLen = Math.min(9, a.length, b.length);
  return a.slice(-tailLen) === b.slice(-tailLen);
}

function bookingMatchesIgIdentity(
  row: BookingRow,
  senderId: string,
  senderUsername: string,
): boolean {
  const cleanUser = senderUsername.replace(/^@+/, '').trim().toLowerCase();
  if (senderId && row.ig_sender_id && row.ig_sender_id.trim() === senderId) return true;
  if (cleanUser && row.ig_username && row.ig_username.replace(/^@+/, '').trim().toLowerCase() === cleanUser) {
    return true;
  }
  const wa = (row.client_whatsapp || '').trim();
  const waLower = wa.toLowerCase();
  if (senderId && wa === `ig:${senderId}`) return true;
  if (cleanUser && (waLower === `ig:@${cleanUser}` || waLower === `@${cleanUser}` || waLower === `ig:${cleanUser}`)) {
    return true;
  }
  const notesLower = (row.notes || '').toLowerCase();
  if (senderId && notesLower.includes(`ig:${senderId.toLowerCase()}`)) return true;
  if (cleanUser && notesLower.includes(`ig:@${cleanUser}`)) return true;
  return false;
}

async function findActiveBookingsForIgUser(
  db: D1Database,
  providerId: string,
  senderId: string,
  senderUsername: string,
  nowCairoDate: string,
  senderPhone?: string,
): Promise<BookingRow[]> {
  const minDate = addDaysYmd(nowCairoDate, -1);
  const cleanPhone = (senderPhone || '').trim();
  const res = await db
    .prepare(
      `SELECT * FROM bookings
       WHERE provider_id = ? AND booking_date >= ?
       ORDER BY booking_date ASC, start_time ASC
       LIMIT 200`,
    )
    .bind(providerId, minDate)
    .all<BookingRow>();
  return (res.results ?? [])
    .filter(
      (b) =>
        ACTIVE_BOOKING_STATUSES.has(b.booking_status) &&
        (bookingMatchesIgIdentity(b, senderId, senderUsername) ||
          Boolean(cleanPhone && phoneDigitsMatch(b.client_whatsapp, cleanPhone))),
    )
    .slice(0, 10);
}

async function findActiveBookingsByPhone(
  db: D1Database,
  providerId: string,
  phoneDigits: string,
  nowCairoDate: string,
): Promise<BookingRow[]> {
  const minDate = addDaysYmd(nowCairoDate, -1);
  const res = await db
    .prepare(
      `SELECT * FROM bookings
       WHERE provider_id = ? AND booking_date >= ?
       ORDER BY booking_date ASC, start_time ASC
       LIMIT 200`,
    )
    .bind(providerId, minDate)
    .all<BookingRow>();
  return (res.results ?? [])
    .filter((b) => ACTIVE_BOOKING_STATUSES.has(b.booking_status) && phoneDigitsMatch(b.client_whatsapp, phoneDigits))
    .slice(0, 10);
}

function formatSingleBookingSummaryLine(row: BookingRow, lang: DmReplyLang, idx1Based?: number): string {
  const dateLabel = formatDmWeekdayDateLabel(row.booking_date, lang, true);
  const timeLabel = formatDmBookingTimeLabel(row.start_time, row.end_time, lang);
  const prefix = idx1Based !== undefined ? `${idx1Based}. ` : '';
  const branchSuffix = row.branch_name?.trim() ? `\n📍 ${row.branch_name.trim()}` : '';
  return `${prefix}${row.service_summary}\n${dateLabel}\n${timeLabel}${branchSuffix}`;
}

function parseMultiCancelSelection(text: string, totalCount: number): { mode: 'all' | 'indices'; indices: number[] } | null {
  const norm = normalizeArabicDigits(normalizeArabicText(text)).trim();
  if (!norm) return null;
  if (/^(الكل|كلهم|كله|all|both)$/.test(norm)) {
    return {
      mode: 'all',
      indices: Array.from({ length: totalCount }, (_, i) => i),
    };
  }
  const nums = Array.from(norm.matchAll(/\b([1-9]\d?)\b/g))
    .map((m) => Number(m[1]))
    .filter((n) => Number.isInteger(n) && n >= 1 && n <= totalCount);
  const unique = Array.from(new Set(nums));
  if (unique.length === 0) return null;
  return {
    mode: 'indices',
    indices: unique.map((n) => n - 1),
  };
}

function matchMenuOptionText(text: string): 'BOOK' | 'INQUIRY' | 'CANCEL' | null {
  const norm = normalizeArabicText(normalizeArabicDigits(text))
    .replace(/[!.؟?,،"'():·-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!norm) return null;
  if (
    norm === '1' ||
    norm.includes('عرض الاسعار و الحجز') ||
    norm.includes('الاسعار والحجز') ||
    norm.includes('احجز الان') ||
    norm === 'prices booking' ||
    norm === 'book now'
  ) {
    return 'BOOK';
  }
  if (
    norm === '2' ||
    norm.includes('الاسئله والاستفسارات') ||
    norm.includes('الاسيله والاستفسارات') ||
    norm.includes('الاسيله و الاستفسارات') ||
    norm === 'questions help'
  ) {
    return 'INQUIRY';
  }
  if (
    norm === '3' ||
    norm.includes('الشكاوي والغاء الحجز') ||
    norm.includes('الشكاوي و الغاء الحجز') ||
    norm === 'cancel complaints'
  ) {
    return 'CANCEL';
  }
  return null;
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
    greetingSentAt?: string;
    followupDueAt?: string;
    followupTriggeredAt?: string;
    alertType?: string;
    draftClientName?: string;
    draftClientPhone?: string;
    draftFlowMode?: string;
    draftCancelBookingIds?: string;
  },
): Promise<void> {
  const effectiveAlertType =
    fields.alertType !== undefined
      ? fields.alertType
      : fields.handoffPaused === 1
        ? 'human_handoff'
        : '';
  const effectiveFollowupDueAt =
    (fields.state === 'awaiting_menu' || fields.state === 'awaiting_service') && fields.handoffPaused === 0
      ? (fields.followupDueAt ?? '')
      : '';
  const effectiveCrmStatus =
    fields.handoffPaused === 1 || effectiveAlertType === 'greeting_no_reply'
      ? 'needs_human'
      : fields.state === 'booked'
        ? 'resolved'
        : '';

  await db
    .prepare(
      `UPDATE dm_conversations SET
        state = ?, draft_service_id = ?, draft_date = ?, draft_time = ?,
        handoff_paused = ?, last_message_at = ?, sender_name = ?, sender_username = ?,
        last_message_text = ?, last_inbound_message_id = ?, last_reply_text = ?, last_reply_at = ?,
        preferred_lang = ?, menu_page = ?, handoff_reason = ?, last_booking_id = COALESCE(?, last_booking_id),
        greeting_sent_at = ?, followup_due_at = ?, followup_triggered_at = ?, alert_type = ?,
        draft_client_name = ?, draft_client_phone = ?, draft_flow_mode = ?, draft_cancel_booking_ids = ?,
        last_inbound_at = ?, crm_status = ?, unread_count = COALESCE(unread_count, 0) + 1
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
      fields.greetingSentAt ?? '',
      effectiveFollowupDueAt,
      fields.followupTriggeredAt ?? '',
      effectiveAlertType,
      fields.draftClientName ?? '',
      fields.draftClientPhone ?? '',
      fields.draftFlowMode ?? 'book',
      fields.draftCancelBookingIds ?? '',
      fields.lastMessageAt,
      effectiveCrmStatus,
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

const MAX_DM_RECEIPT_BYTES = 900_000;

function isSafeExternalAttachmentUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '::1' ||
      host === '[::1]' ||
      host === '0.0.0.0' ||
      host.startsWith('127.') ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      host.endsWith('.local') ||
      host.endsWith('.internal')
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function looksLikeHtmlOrJsonPayload(bytes: Uint8Array, contentType: string): boolean {
  const ct = contentType.toLowerCase();
  if (ct.includes('text/html') || ct.includes('application/xhtml') || ct.includes('application/json') || ct.includes('text/plain')) {
    return true;
  }
  let i = 0;
  while (i < bytes.length && i < 32 && (bytes[i] === 0x20 || bytes[i] === 0x09 || bytes[i] === 0x0a || bytes[i] === 0x0d)) {
    i++;
  }
  if (i >= bytes.length) return false;
  // '<' (HTML/XML) or '{' (JSON error response)
  if (bytes[i] === 0x3c || bytes[i] === 0x7b) return true;
  return false;
}

function bytesHeadHex(bytes: Uint8Array, maxLen = 12): string {
  const len = Math.min(bytes.length, maxLen);
  let out = '';
  for (let i = 0; i < len; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function safeHostForLog(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return 'invalid_url';
  }
}

function buildAttachmentFetchHeaders(targetUrl: string, zernioApiKey?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.9,*/*;q=0.5',
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  };
  const key = (zernioApiKey || '').trim();
  if (key) {
    try {
      const parsed = new URL(targetUrl);
      const host = parsed.hostname.toLowerCase();
      if (host === 'zernio.com' || host.endsWith('.zernio.com')) {
        headers.Authorization = `Bearer ${key}`;
      }
    } catch {
      // ignore invalid URL
    }
  }
  return headers;
}

async function fetchValidatedImageCandidate(
  targetUrl: string,
  fetchHook?: (url: string) => Promise<Uint8Array | null>,
  zernioApiKey?: string,
): Promise<
  | { ok: true; bytes: Uint8Array; mime: string; sourceUrl: string }
  | { ok: false; kind: 'invalid_url' | 'cdn_html_or_http' | 'invalid_image_bytes' | 'download_failed'; status?: number; contentType?: string; byteLength?: number; headHex?: string }
> {
  let bytes: Uint8Array | null = null;
  let httpStatus = 200;
  let contentType = '';

  try {
    if (fetchHook) {
      bytes = await fetchHook(targetUrl);
    } else {
      if (!isSafeExternalAttachmentUrl(targetUrl)) {
        return { ok: false, kind: 'invalid_url' };
      }
      const signal =
        typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? AbortSignal.timeout(6000)
          : undefined;
      const res = await fetch(targetUrl, {
        headers: buildAttachmentFetchHeaders(targetUrl, zernioApiKey),
        signal,
      });
      httpStatus = res.status;
      contentType = (res.headers.get('content-type') || '').trim();
      if (!res.ok) {
        return { ok: false, kind: 'cdn_html_or_http', status: httpStatus, contentType };
      }
      bytes = new Uint8Array(await res.arrayBuffer());
    }
  } catch {
    return { ok: false, kind: 'download_failed' };
  }

  if (!bytes || bytes.byteLength === 0) {
    return { ok: false, kind: 'download_failed', status: httpStatus, contentType, byteLength: 0 };
  }

  if (looksLikeHtmlOrJsonPayload(bytes, contentType)) {
    return {
      ok: false,
      kind: 'cdn_html_or_http',
      status: httpStatus,
      contentType,
      byteLength: bytes.byteLength,
      headHex: bytesHeadHex(bytes),
    };
  }

  const ctBase = contentType.split(';')[0].trim().toLowerCase();
  const mime =
    detectImageMime(bytes) ??
    (ctBase.startsWith('image/') && bytes.byteLength >= 12 ? ctBase : null);
  if (!mime) {
    return {
      ok: false,
      kind: 'invalid_image_bytes',
      status: httpStatus,
      contentType,
      byteLength: bytes.byteLength,
      headHex: bytesHeadHex(bytes),
    };
  }

  return { ok: true, bytes, mime, sourceUrl: targetUrl };
}

async function processDmReceiptAttachment(params: {
  db: D1Database;
  ai: WorkersAiBinding | undefined;
  provider: Provider;
  channel?: DmChannelPlatform;
  attachmentUrl: string;
  nowIso: string;
  lang: DmReplyLang;
  totalPrice: number;
  depositRequired: number;
  currency: CurrencyCode;
  serviceSummary: string;
  clientName: string;
  clientWhatsapp: string;
  bookingDate: string;
  startTime: string;
  endTime: string;
  aiOptions?: DmAiParseOptions;
}): Promise<{ ok: true; mediaUrl: string; mime: string } | { ok: false; reason: string; replyText: string }> {
  let attempt = await fetchValidatedImageCandidate(
    params.attachmentUrl,
    params.aiOptions?.fetchAttachmentBytes,
    params.aiOptions?.zernioApiKey,
  );

  if (!attempt.ok && params.aiOptions?.resolveFallbackAttachmentUrl) {
    const refreshedUrl = await params.aiOptions.resolveFallbackAttachmentUrl().catch(() => null);
    if (refreshedUrl && refreshedUrl !== params.attachmentUrl) {
      attempt = await fetchValidatedImageCandidate(
        refreshedUrl,
        params.aiOptions?.fetchAttachmentBytes,
        params.aiOptions?.zernioApiKey,
      );
    }
  }

  if (!attempt.ok) {
    console.warn(
      JSON.stringify({
        level: 'warn',
        event: 'dm_receipt_fetch_rejected',
        store_slug: params.provider.slug,
        kind: attempt.kind,
        urlHost: safeHostForLog(params.attachmentUrl),
        status: attempt.status ?? null,
        contentType: attempt.contentType || null,
        byteLength: attempt.byteLength ?? null,
        headHex: attempt.headHex ?? null,
      }),
    );

    if (attempt.kind === 'invalid_url') {
      return {
        ok: false,
        reason: 'invalid_url',
        replyText:
          params.lang === 'ar'
            ? 'رابط الصورة المرفقة غير صالح. من فضلك أرسل صورة واضحة (JPG أو PNG).'
            : 'The attached image link is invalid. Please send a clear JPG or PNG photo.',
      };
    }

    if (attempt.kind === 'download_failed' || attempt.kind === 'cdn_html_or_http') {
      const platAr = params.channel === 'whatsapp' ? 'واتساب' : 'إنستغرام';
      const platEn = params.channel === 'whatsapp' ? 'WhatsApp' : 'Instagram';
      return {
        ok: false,
        reason: 'download_failed',
        replyText:
          params.lang === 'ar'
            ? `تعذر تحميل الصورة من ${platAr} حالياً. من فضلك جرب إرسال الصورة مرة أخرى.`
            : `Unable to download your image from ${platEn} right now. Please try sending the photo again.`,
      };
    }

    return {
      ok: false,
      reason: 'invalid_image_bytes',
      replyText:
        params.lang === 'ar'
          ? 'الملف المرفق مش صورة صالحة. من فضلك ابعت صورة واضحة لإيصال التحويل (JPG أو PNG).'
          : 'The attached file is not a valid image. Please send a clear JPG or PNG transfer receipt photo.',
    };
  }

  const { bytes, mime, sourceUrl } = attempt;

  // Store any uploaded valid photo permanently in D1 `media` for staff verification (or fallback to external URL if >900KB D1 param limit)
  if (bytes.byteLength <= MAX_DM_RECEIPT_BYTES) {
    const mediaId = `m_${crypto.randomUUID().replace(/-/g, '')}`;
    try {
      await params.db
        .prepare(
          'INSERT INTO media (id, provider_id, mime_type, data, size_bytes, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .bind(mediaId, params.provider.id, mime, bytes, bytes.byteLength, params.nowIso)
        .run();
      return { ok: true, mediaUrl: `/api/media/${mediaId}`, mime };
    } catch (err) {
      console.warn(
        JSON.stringify({
          level: 'warn',
          event: 'dm_media_insert_failed',
          store_slug: params.provider.slug,
          byteLength: bytes.byteLength,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
      if (isSafeExternalAttachmentUrl(sourceUrl)) {
        return { ok: true, mediaUrl: sourceUrl, mime };
      }
      return {
        ok: false,
        reason: 'too_large',
        replyText:
          params.lang === 'ar'
            ? 'حجم الصورة كبير جداً للحفظ. من فضلك أرسل لقطة شاشة (Screenshot) أصغر.'
            : 'The image file is too large to save. Please send a smaller screenshot.',
      };
    }
  }

  if (isSafeExternalAttachmentUrl(sourceUrl)) {
    return { ok: true, mediaUrl: sourceUrl, mime };
  }

  return {
    ok: false,
    reason: 'too_large',
    replyText:
      params.lang === 'ar'
        ? 'حجم الصورة كبير جداً. من فضلك أرسل لقطة شاشة (Screenshot) أصغر لإيصال الدفع.'
        : 'The image file is too large. Please send a smaller screenshot of your receipt.',
  };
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
  const rawCleanText = input.text.trim();
  const cleanPayload = (input.postbackPayload || '').trim();
  const cleanAttachmentUrl = (input.attachmentUrl || '').trim();
  const hasImageAttachment =
    Boolean(cleanAttachmentUrl) &&
    !/^audio\//i.test(input.attachmentType || '') &&
    input.mediaKind !== 'voice';
  const isVoicePlaceholderText =
    !cleanPayload &&
    !hasImageAttachment &&
    /^\[?\s*(?:🎤\s*)?(?:audio|voice(?:\s*(?:note|message))?|ptt)\s*\]?$/i.test(rawCleanText);
  const isVoiceNote =
    input.mediaKind === 'voice' ||
    (!hasImageAttachment && /^audio\//i.test(input.attachmentType || '')) ||
    isVoicePlaceholderText;
  const hasNonImageMedia = isVoiceNote || input.mediaKind === 'media';
  const cleanText = isVoicePlaceholderText ? '' : rawCleanText;
  if (!cleanText && !cleanPayload && !hasImageAttachment && !hasNonImageMedia) {
    return { action: 'skipped' };
  }

  const effectiveInboundDisplay =
    cleanText ||
    cleanPayload ||
    (hasImageAttachment
      ? '📷 [صورة إيصال / Receipt photo]'
      : isVoiceNote
        ? '🎤 [رسالة صوتية / Voice note]'
        : '📎 [مرفق / Media]');

  const d1LoadStartMs = Date.now();
  const isHqStore = isZahyaHqSlug(input.storeSlug);
  const provRow = isHqStore
    ? buildZahyaHqProviderRow()
    : await db
        .prepare('SELECT * FROM providers WHERE slug = ? AND is_active = 1 LIMIT 1')
        .bind(input.storeSlug)
        .first<ProviderRow>();
  if (!provRow) return { action: 'skipped' };
  const provider = mapProviderRow(provRow);

  const nowIso = nowOverride?.nowIso ?? new Date().toISOString();
  const nowCairoDate = nowOverride?.cairoDate ?? parseCairoToday();
  const nowCairoMinutes = nowOverride?.cairoMinutes ?? parseCairoMinutes();
  const nowMs = Date.parse(nowIso) || Date.now();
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
    const initialChannel: DmChannelPlatform = input.channel === 'whatsapp' ? 'whatsapp' : 'instagram';
    await db
      .prepare(
        `INSERT INTO dm_conversations (
          id, store_slug, platform, zernio_account_id, sender_id, thread_id, state,
          draft_service_id, draft_date, draft_time, handoff_paused, last_message_at,
          last_inbound_message_id, last_reply_text, last_reply_at, preferred_lang, menu_page,
          sender_name, sender_username, last_message_text, handoff_reason, last_booking_id
        ) VALUES (?, ?, ?, ?, ?, ?, 'collecting', '', '', '', 0, ?, '', '', '', '', 0, ?, ?, ?, '', '')`,
      )
      .bind(
        newId,
        provider.slug,
        initialChannel,
        input.accountId,
        input.senderId,
        input.threadId,
        nowIso,
        input.senderName.slice(0, 80),
        input.senderUsername.slice(0, 64),
        effectiveInboundDisplay.slice(0, 400),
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

  const effectiveChannel: DmChannelPlatform =
    input.channel === 'whatsapp' || convo.platform === 'whatsapp' ? 'whatsapp' : 'instagram';
  const senderPhoneHint =
    (input.senderPhone || '').trim() || (effectiveChannel === 'whatsapp' ? input.senderId.trim() : '');

  // Deduplicate exact inbound message retry at conversation turn level too
  if (inboundMsgId && convo.last_inbound_message_id === inboundMsgId) {
    return { action: 'skipped' };
  }

  const inboundSenderDisplay =
    input.senderName.slice(0, 80) ||
    convo.sender_name ||
    (convo.sender_username
      ? effectiveChannel === 'whatsapp'
        ? convo.sender_username
        : `@${convo.sender_username}`
      : effectiveChannel === 'whatsapp'
        ? 'WhatsApp Client'
        : 'Instagram Client');

  await recordDmMessage(db, {
    conversationId: convo.id,
    storeSlug: provider.slug,
    accountId: input.accountId,
    threadId: input.threadId,
    senderId: input.senderId,
    direction: 'inbound',
    senderRole: 'client',
    senderName: inboundSenderDisplay,
    bodyText: effectiveInboundDisplay,
    externalMessageId: inboundMsgId,
    createdAt: nowIso,
  }).catch(() => {});

  const explicitRestart = isExplicitRestartMessage(cleanText) || cleanPayload === MENU_PAYLOAD_HOME;
  const explicitHandoff = isObviousHandoffRequest(cleanText) || cleanPayload === CANCEL_HANDOFF_PAYLOAD;
  const explicitChangeOrCancel = isExplicitChangeOrCancelRequest(cleanText);
  const isWakeFromAutoAlert =
    convo.handoff_paused === 1 &&
    !explicitRestart &&
    convo.alert_type === 'greeting_no_reply' &&
    (!cleanPayload || cleanPayload.startsWith('ZAHYA_MENU:')) &&
    (isPureGreeting(cleanText) || cleanPayload.startsWith('ZAHYA_MENU:') || hasNonImageMedia);

  let shouldStayPaused = convo.handoff_paused === 1 && !explicitRestart;
  if (shouldStayPaused && isWakeFromAutoAlert) {
    const staffRepliedAfterAlert = await db
      .prepare(
        "SELECT id FROM dm_messages WHERE conversation_id = ? AND sender_role IN ('staff', 'phone_app') AND created_at >= ? LIMIT 1",
      )
      .bind(convo.id, convo.followup_triggered_at || '1970-01-01T00:00:00.000Z')
      .first<{ id: string }>()
      .catch(() => null);
    if (!staffRepliedAfterAlert) {
      shouldStayPaused = false;
    }
  }

  if (shouldStayPaused) {
    await db
      .prepare(
        'UPDATE dm_conversations SET last_message_at = ?, last_message_text = ?, last_inbound_message_id = ?, last_inbound_at = ?, crm_status = ?, unread_count = COALESCE(unread_count, 0) + 1 WHERE id = ?',
      )
      .bind(nowIso, effectiveInboundDisplay.slice(0, 400), inboundMsgId, nowIso, 'needs_human', convo.id)
      .run();
    await bumpSyncVersion(db, provider.id);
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

  const activeServices: Service[] = isHqStore
    ? buildZahyaHqDestinations()
    : await (async () => {
        const svcRes = await db
          .prepare('SELECT * FROM services WHERE provider_id = ? AND is_active = 1 ORDER BY sort_order ASC, created_at ASC')
          .bind(provider.id)
          .all<ServiceRow>();
        const rawActive = (svcRes.results ?? [])
          .map(mapServiceRow)
          .filter((s) => !isOfferExpired(s, nowCairoDate));
        return [
          ...rawActive.filter((s) => s.itemType === 'offer'),
          ...rawActive.filter((s) => s.itemType !== 'offer'),
        ];
      })();

  const templatesByLang = await loadDmTemplatesByLang(db, provider.slug);
  const storeArabicTemplateHint = doesStorePreferArabicTemplates(templatesByLang);
  const lang = detectReplyLanguage(
    cleanPayload.startsWith('ZAHYA_') ? '' : cleanText,
    convo,
    provider,
    activeServices,
    storeArabicTemplateHint,
    input.senderName || convo.sender_name || '',
  );
  const pureGreeting = !cleanPayload && !hasImageAttachment && !hasNonImageMedia && isPureGreeting(cleanText);
  const storeTemplates = lang === 'en' ? templatesByLang.en : templatesByLang.ar;
  const d1LoadMs = Math.max(0, Date.now() - d1LoadStartMs);
  timingState.d1LoadMs = d1LoadMs;

  const senderName = input.senderName.slice(0, 80) || convo.sender_name || '';
  const senderUsername = input.senderUsername.slice(0, 64) || convo.sender_username || '';
  const useArabicButtons = lang === 'ar' || storePrefersArabic(provider, activeServices, storeArabicTemplateHint);
  const buttonLang: DmTemplateLang = useArabicButtons ? 'ar' : 'en';
  const buttonTemplates = buttonLang === 'en' ? templatesByLang.en : templatesByLang.ar;

  // Also match customized (or default) button labels if a messaging gateway sends plain-text button clicks
  let customMenuShortcut: 'BOOK' | 'INQUIRY' | 'CANCEL' | null = null;
  if (convo.state === 'awaiting_menu' && cleanText) {
    const cleanNorm = normalizeArabicText(cleanText).trim();
    const cmp = (v?: string) => (v ? normalizeArabicText(v).trim() : '');
    const bookDefault = DM_TEMPLATE_SPECS.btn_book.defaults[buttonLang];
    const inqDefault = DM_TEMPLATE_SPECS.btn_inquiry.defaults[buttonLang];
    const cxlDefault = DM_TEMPLATE_SPECS.btn_cancel.defaults[buttonLang];
    if (cleanNorm && cmp(buttonTemplates.btn_book || bookDefault) === cleanNorm) customMenuShortcut = 'BOOK';
    else if (cleanNorm && cmp(buttonTemplates.btn_inquiry || inqDefault) === cleanNorm) customMenuShortcut = 'INQUIRY';
    else if (cleanNorm && cmp(buttonTemplates.btn_cancel || cxlDefault) === cleanNorm) customMenuShortcut = 'CANCEL';
  }

  // Rapid-DM cooldown coalescing (<=3.5s after our last reply): prevent stacked menus/duplicate prompts
  const lastReplyMs = convo.last_reply_at ? Date.parse(convo.last_reply_at) : Number.NaN;
  const withinCooldown =
    Number.isFinite(lastReplyMs) && nowMs >= lastReplyMs && nowMs - lastReplyMs <= RAPID_DM_COOLDOWN_MS;
  const isBookedGratitude = convo.state === 'booked' && isGratitudeOrClosing(cleanText);
  const menuTextShortcut =
    convo.state === 'awaiting_menu' ? (matchMenuOptionText(cleanText) ?? customMenuShortcut) : null;
  const awaitingDirectUserInputState =
    convo.state === 'awaiting_name' ||
    convo.state === 'awaiting_phone' ||
    convo.state === 'awaiting_cancel_phone' ||
    convo.state === 'awaiting_cancel_choice' ||
    convo.state === 'awaiting_cancel_action' ||
    convo.state === 'awaiting_cancel_confirm_single' ||
    convo.state === 'awaiting_cancel_confirm_multi' ||
    (convo.state === 'awaiting_deposit_receipt' && hasImageAttachment) ||
    ((convo.state === 'awaiting_service' || convo.state === 'awaiting_cart') &&
      parseNumericMenuSelection(cleanText, activeServices.length) !== null) ||
    menuTextShortcut !== null;
  const hasNewBookingEntity =
    convo.state !== 'booked'
      ? parseNumericMenuSelection(cleanText, activeServices.length) !== null ||
        matchMultiServiceBundle(cleanText, activeServices).length >= 2 ||
        (convo.state === 'awaiting_service' && isNextMenuPageRequest(cleanText)) ||
        ((convo.state === 'awaiting_confirm' || convo.state === 'awaiting_cart') &&
          isAffirmativeConfirmation(cleanText)) ||
        matchServicesByHint(cleanText, activeServices).length > 0 ||
        resolveDateHintToYmd(cleanText, nowCairoDate) !== null ||
        resolveTimeHintToHHMM(cleanText) !== null
      : matchMultiServiceBundle(cleanText, activeServices).length >= 2 ||
        matchServicesByHint(cleanText, activeServices).length > 0 ||
        resolveDateHintToYmd(cleanText, nowCairoDate) !== null;

  const isIdenticalRapidFollowup =
    Boolean(convo.last_message_text) &&
    normalizeArabicText(effectiveInboundDisplay) === normalizeArabicText(convo.last_message_text || '');

  if (
    !cleanPayload &&
    !hasImageAttachment &&
    withinCooldown &&
    !explicitRestart &&
    !explicitHandoff &&
    !explicitChangeOrCancel &&
    !awaitingDirectUserInputState &&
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

  const igBookingToken = aiOptions?.igTokenSecret
    ? await signIgBookingContextToken(
        {
          storeSlug: provider.slug,
          senderId: input.senderId,
          threadId: input.threadId,
          accountId: input.accountId,
          channel: effectiveChannel,
          senderUsername: input.senderUsername || convo.sender_username || '',
          senderName: input.senderName || convo.sender_name || '',
        },
        aiOptions.igTokenSecret,
        nowMs,
      )
    : '';
  const storefrontBookingUrl = isHqStore
    ? resolveZahyaHqTargetUrl(input.origin, 'hq_create_store', effectiveChannel === 'whatsapp' ? 'wa_dm' : 'ig_dm')
    : buildStorefrontIgBookingUrl(input.origin, provider.slug, {
        openDrawer: true,
        igToken: igBookingToken || undefined,
        channel: effectiveChannel,
      });

  const buildMainMenuButton = (): DmInteractiveButton => ({
    type: 'postback',
    title: sanitizeButtonTitle(useArabicButtons ? 'رجوع للقائمة' : 'Main menu'),
    payload: MENU_PAYLOAD_HOME,
  });

  const buildBookNowButton = (): DmInteractiveButton =>
    storefrontBookingUrl
      ? {
          type: 'url',
          title: sanitizeButtonTitle(
            buttonTemplates.btn_book || DM_TEMPLATE_SPECS.btn_book.defaults[buttonLang],
          ),
          url: storefrontBookingUrl,
        }
      : {
          type: 'postback',
          title: sanitizeButtonTitle(
            buttonTemplates.btn_book || (useArabicButtons ? 'عرض الاسعار و الحجز' : 'Prices & Booking'),
          ),
          payload: MENU_PAYLOAD_BOOK,
        };

  const buildComplaintHandoffButton = (): DmInteractiveButton => ({
    type: 'postback',
    title: sanitizeButtonTitle(useArabicButtons ? 'تقديم شكوى / موظف' : 'Complaint / Staff'),
    payload: CANCEL_HANDOFF_PAYLOAD,
  });

  const sendGreetingMenuResponse = async (): Promise<DmBotOutcome> => {
    const built = buildGreetingMenuStructuredReply({
      provider,
      activeServices,
      senderName,
      lang,
      customWelcomeMenu: storeTemplates.welcome_menu,
      customGreeting: storeTemplates.greeting,
      customButtonLabels: {
        book: buttonTemplates.btn_book,
        inquiry: buttonTemplates.btn_inquiry,
        cancel: buttonTemplates.btn_cancel,
      },
      bookingUrl: storefrontBookingUrl,
      channel: effectiveChannel,
    });
    await saveTurnReply(db, convo!.id, {
      state: 'awaiting_menu',
      draftServiceId: '',
      draftDate: '',
      draftTime: '',
      handoffPaused: 0,
      lastMessageAt: nowIso,
      senderName,
      senderUsername,
      lastMessageText: effectiveInboundDisplay.slice(0, 400),
      inboundMessageId: inboundMsgId,
      replyText: built.fallbackText,
      preferredLang: lang,
      menuPage: 0,
      greetingSentAt: nowIso,
      followupDueAt: computeFollowupDueAt(nowIso, provider.greetingFollowupMinutes),
      draftClientName: '',
      draftClientPhone: '',
      draftFlowMode: 'book',
      draftCancelBookingIds: '',
    });
    return wrapOutcome({
      action: 'replied',
      replyText: built.fallbackText,
      replyMessages: [built.fallbackText],
      structuredReplies: [built.structuredReply],
    });
  };

  const sendHandoffResponse = async (
    reasonText: string,
    opts?: { preserveDraft?: boolean; kind?: 'inquiry' | 'complaint' },
  ): Promise<DmBotOutcome> => {
    const replyText =
      opts?.kind === 'inquiry'
        ? renderDmTemplateSafely({
            key: 'inquiry_prompt',
            lang,
            customBody: storeTemplates.inquiry_prompt,
            values: {
              client_name: senderName,
              store_name: provider.name,
            },
          })
        : opts?.kind === 'complaint'
          ? renderDmTemplateSafely({
              key: 'complaint_prompt',
              lang,
              customBody: storeTemplates.complaint_prompt,
              values: {
                client_name: senderName,
                store_name: provider.name,
              },
            })
          : renderDmTemplateSafely({
              key: 'handoff_reply',
              lang,
              customBody: storeTemplates.handoff_reply,
              values: {
                client_name: senderName,
                store_name: provider.name,
              },
            });
    await saveTurnReply(db, convo!.id, {
      state: 'handoff',
      draftServiceId: opts?.preserveDraft ? convo!.draft_service_id : '',
      draftDate: opts?.preserveDraft ? convo!.draft_date : '',
      draftTime: opts?.preserveDraft ? convo!.draft_time : '',
      handoffPaused: 1,
      lastMessageAt: nowIso,
      senderName,
      senderUsername,
      lastMessageText: effectiveInboundDisplay.slice(0, 400),
      inboundMessageId: inboundMsgId,
      replyText,
      preferredLang: lang,
      handoffReason: reasonText.slice(0, 200),
      draftClientName: opts?.preserveDraft ? convo!.draft_client_name || '' : '',
      draftClientPhone: opts?.preserveDraft ? convo!.draft_client_phone || '' : '',
      draftFlowMode: opts?.preserveDraft ? convo!.draft_flow_mode || 'book' : 'book',
      draftCancelBookingIds: opts?.preserveDraft ? convo!.draft_cancel_booking_ids || '' : '',
    });
    await bumpSyncVersion(db, provider.id);
    return wrapOutcome({
      action: 'handoff_flagged',
      handoffPaused: true,
      replyText,
      replyMessages: [replyText],
    });
  };

  const sendServiceCatalogCarousels = async (
    extraNotes?: string[],
    overrideDate = '',
    preserveCartIds = '',
  ): Promise<DmBotOutcome> => {
    if (activeServices.length === 0) {
      const replyText =
        lang === 'ar'
          ? `أهلاً بك في ${provider.name}! يمكنك تصفح صفحتنا عبر: ${input.origin}/${provider.slug}`
          : `Thanks for messaging ${provider.name}! You can view our studio page at ${input.origin}/${provider.slug}.`;
      await saveTurnReply(db, convo!.id, {
        state: 'collecting',
        draftServiceId: '',
        draftDate: '',
        draftTime: '',
        handoffPaused: 0,
        lastMessageAt: nowIso,
        senderName,
        senderUsername,
        lastMessageText: effectiveInboundDisplay.slice(0, 400),
        inboundMessageId: inboundMsgId,
        replyText,
        preferredLang: lang,
      });
      return wrapOutcome({ action: 'replied', replyText, replyMessages: [replyText] });
    }

    const menuMode = provider.dmMenuMode ?? 'chunked';
    const menuEntries = activeServices.map((service, idx) => ({ index1Based: idx + 1, service }));
    const carousels = buildServiceCarouselMessages({
      provider,
      entries: menuEntries,
      origin: input.origin,
      lang,
      customGreeting: storeTemplates.greeting,
      clientName: senderName,
      extraNotes,
      menuMode,
      page: 0,
      igBookingToken,
      channel: effectiveChannel,
    });

    await saveTurnReply(db, convo!.id, {
      state: preserveCartIds ? 'awaiting_cart' : 'awaiting_service',
      draftServiceId: preserveCartIds,
      draftDate: overrideDate,
      draftTime: '',
      handoffPaused: 0,
      lastMessageAt: nowIso,
      senderName,
      senderUsername,
      lastMessageText: effectiveInboundDisplay.slice(0, 400),
      inboundMessageId: inboundMsgId,
      replyText: carousels.joinedFallbackText,
      preferredLang: lang,
      menuPage: carousels.currentPage,
      greetingSentAt: nowIso,
      followupDueAt: computeFollowupDueAt(nowIso, provider.greetingFollowupMinutes),
      draftClientName: '',
      draftClientPhone: '',
      draftFlowMode: 'book',
      draftCancelBookingIds: '',
    });

    return wrapOutcome({
      action: 'replied',
      replyText: carousels.joinedFallbackText,
      replyMessages: carousels.replyMessages,
      structuredReplies: carousels.structuredReplies,
    });
  };

  const promptDateSelectionForServices = async (
    targetServices: Service[],
    flowMode: 'book' | 'reschedule',
    rescheduleBookingId: string,
    clientNameKeep: string,
    clientPhoneKeep: string,
    leadNotice?: string,
    datePageRequested = 0,
  ): Promise<DmBotOutcome> => {
    const isWa = effectiveChannel === 'whatsapp';
    const nextDates = isWa
      ? nextOpenWorkingDates(provider, nowCairoDate, 10, 90)
      : nextOpenWorkingDates(provider, nowCairoDate, 30, 90);
    const dateWin = isWa
      ? { items: nextDates, page: 0, totalPages: 1, hasPrev: false, hasNext: false }
      : computePaginatedWindow(nextDates, datePageRequested);
    const dateLabels = formatOpenDatesList(dateWin.items, lang);
    const pageSuffix = isWa
      ? lang === 'ar'
        ? '\n\n📅 إذا أردت يوماً أبعد من القائمة، اكتب التاريخ بصيغة DD/MM (مثال: 25/01).'
        : '\n\n📅 Need a date beyond these 10 days? Reply with DD/MM (e.g. 25/01).'
      : dateWin.totalPages > 1
        ? lang === 'ar'
          ? `\n(صفحة ${dateWin.page + 1}/${dateWin.totalPages} — ${nextDates.length} يوم متاح)`
          : `\n(Page ${dateWin.page + 1}/${dateWin.totalPages} · ${nextDates.length} open days)`
        : '';
    const summary = summarizeServicesOption(provider, targetServices, lang);
    const selectedQuote = computeMultiServiceQuote(provider, targetServices);
    const coreText = renderDmTemplateSafely({
      key: 'ask_date',
      lang,
      customBody: storeTemplates.ask_date,
      values: {
        client_name: clientNameKeep || senderName,
        store_name: provider.name,
        service_name: summary,
        dates_list: `${dateLabels}${pageSuffix}`,
        total: formatDmTotalPrice(selectedQuote.totalPrice, selectedQuote.currency as CurrencyCode, lang),
      },
    });
    const replyText = leadNotice ? `${leadNotice}\n\n${coreText}` : coreText;
    const quickReplies = isWa
      ? buildWhatsAppDateQuickReplies(nextDates, lang)
      : buildDateQuickReplies(nextDates, lang, dateWin.page);

    await saveTurnReply(db, convo!.id, {
      state: 'awaiting_date',
      draftServiceId: serializeServiceIds(targetServices),
      draftDate: '',
      draftTime: '',
      handoffPaused: 0,
      lastMessageAt: nowIso,
      senderName,
      senderUsername,
      lastMessageText: effectiveInboundDisplay.slice(0, 400),
      inboundMessageId: inboundMsgId,
      replyText,
      preferredLang: lang,
      menuPage: dateWin.page,
      draftClientName: clientNameKeep,
      draftClientPhone: clientPhoneKeep,
      draftFlowMode: flowMode,
      draftCancelBookingIds: rescheduleBookingId,
    });

    return wrapOutcome({
      action: 'replied',
      replyText,
      replyMessages: [replyText],
      structuredReplies: [{ text: replyText, quickReplies }],
    });
  };

  const sendCartSummaryResponse = async (
    cartServices: Service[],
    overrideDate: string,
    addedService?: Service,
  ): Promise<DmBotOutcome> => {
    const cartQuote = computeMultiServiceQuote(provider, cartServices);
    const itemsBlock = formatCartItemsBlock(provider, cartServices, lang);
    const totalLine = formatDmTotalPrice(cartQuote.totalPrice, cartQuote.currency as CurrencyCode, lang);
    const durStr =
      lang === 'ar'
        ? `${cartQuote.totalDurationMinutes} دقيقة`
        : `${cartQuote.totalDurationMinutes}m`;
    const countLabel =
      lang === 'ar'
        ? `${cartServices.length} ${cartServices.length === 1 ? 'خدمة' : 'خدمات'}`
        : `${cartServices.length} ${cartServices.length === 1 ? 'service' : 'services'}`;

    const headerLine = addedService
      ? lang === 'ar'
        ? `تمت إضافة «${addedService.title}» للسلة 🛒 (${countLabel}):`
        : `Added "${addedService.title}" to cart 🛒 (${countLabel}):`
      : lang === 'ar'
        ? `الخدمات المختارة في السلة 🛒 (${countLabel}):`
        : `Services in your cart 🛒 (${countLabel}):`;

    const bodyLines = [
      headerLine,
      itemsBlock,
      lang === 'ar'
        ? `الإجمالي: ${totalLine ? `${totalLine} · ` : ''}${durStr}`
        : `Total: ${totalLine ? `${totalLine} · ` : ''}${durStr}`,
      '',
      lang === 'ar'
        ? 'تقدر تضغط "➕ أضف للسلة" على خدمة تانية من الكروت فوق، أو اكتب اسم/رقم الخدمة، أو اختار الموعد الآن:'
        : 'Tap "➕ Add to cart" on another service above, type its name/number, or continue to pick a date:',
    ];
    const replyText = sliceSafeUnicode(bodyLines.join('\n'), 620);
    const cartButtons: DmInteractiveButton[] = [
      {
        type: 'postback',
        title: sanitizeButtonTitle(useArabicButtons ? 'اختيار الموعد 🗓️' : 'Pick date 🗓️'),
        payload: CART_CHECKOUT_PAYLOAD,
      },
      {
        type: 'postback',
        title: sanitizeButtonTitle(useArabicButtons ? '➕ عرض الخدمات' : '➕ Add more'),
        payload: CART_BROWSE_PAYLOAD,
      },
      {
        type: 'postback',
        title: sanitizeButtonTitle(useArabicButtons ? '🗑️ مسح السلة' : 'Clear cart'),
        payload: CART_CLEAR_PAYLOAD,
      },
    ];

    await saveTurnReply(db, convo!.id, {
      state: 'awaiting_cart',
      draftServiceId: serializeServiceIds(cartServices),
      draftDate: overrideDate,
      draftTime: '',
      handoffPaused: 0,
      lastMessageAt: nowIso,
      senderName,
      senderUsername,
      lastMessageText: effectiveInboundDisplay.slice(0, 400),
      inboundMessageId: inboundMsgId,
      replyText,
      preferredLang: lang,
      draftClientName: '',
      draftClientPhone: '',
      draftFlowMode: 'book',
      draftCancelBookingIds: '',
    });

    return wrapOutcome({
      action: 'replied',
      replyText,
      replyMessages: [replyText],
      structuredReplies: [{ text: replyText, buttons: cartButtons }],
    });
  };

  const presentMatchedBookingsForCancelOrReschedule = async (
    matches: BookingRow[],
    source: 'ig' | 'wa' | 'phone',
  ): Promise<DmBotOutcome> => {
    if (matches.length === 0) {
      const replyText =
        source === 'ig'
          ? lang === 'ar'
            ? `لم نجد حجوزات نشطة مسجلة بحساب إنستغرام الخاص بك في ${provider.name}.\nمن فضلك ابعت رقم الموبايل أو الواتساب المسجل به الحجز للبحث عنه:`
            : `We couldn't find active bookings linked to your Instagram account at ${provider.name}.\nPlease reply with the mobile/WhatsApp number used for your booking:`
          : source === 'wa'
            ? lang === 'ar'
              ? `لم نجد حجوزات نشطة مرتبطة برقم واتساب الخاص بك في ${provider.name}.\nمن فضلك ابعت رقم الموبايل أو الواتساب المسجل به الحجز للبحث عنه:`
              : `We couldn't find active bookings linked to your WhatsApp number at ${provider.name}.\nPlease reply with the phone number used for your booking:`
            : lang === 'ar'
              ? `لم نجد حجوزات نشطة مسجلة بهذا الرقم في ${provider.name}.\nتأكد من الرقم وأعد إرساله، أو تواصل مع أحد موظفينا:`
              : `No active bookings were found under that phone number at ${provider.name}.\nPlease double-check the number and try again, or talk to our team:`;
      const buttons: DmInteractiveButton[] = [buildComplaintHandoffButton(), buildMainMenuButton()];

      await saveTurnReply(db, convo!.id, {
        state: 'awaiting_cancel_phone',
        draftServiceId: '',
        draftDate: '',
        draftTime: '',
        handoffPaused: 0,
        lastMessageAt: nowIso,
        senderName,
        senderUsername,
        lastMessageText: effectiveInboundDisplay.slice(0, 400),
        inboundMessageId: inboundMsgId,
        replyText,
        preferredLang: lang,
        draftClientName: '',
        draftClientPhone: '',
        draftFlowMode: 'cancel',
        draftCancelBookingIds: '',
      });
      return wrapOutcome({
        action: 'replied',
        replyText,
        replyMessages: [replyText],
        structuredReplies: [{ text: sliceSafeUnicode(replyText, 640), buttons }],
      });
    }

    if (matches.length === 1) {
      const bk = matches[0];
      const summary = formatSingleBookingSummaryLine(bk, lang);
      const replyText =
        lang === 'ar'
          ? `لقينا الحجز النشط التالي لك في ${provider.name}:\n\n${summary}\n\nاختر الإجراء المطلوب:`
          : `Found your active booking at ${provider.name}:\n\n${summary}\n\nChoose an action below:`;
      const buttons: DmInteractiveButton[] = [
        {
          type: 'postback',
          title: sanitizeButtonTitle(useArabicButtons ? 'إلغاء الحجز' : 'Cancel booking'),
          payload: `${CANCEL_ACT_PREFIX}CANCEL:${bk.id}`,
        },
        {
          type: 'postback',
          title: sanitizeButtonTitle(useArabicButtons ? 'تعديل الموعد' : 'Reschedule'),
          payload: `${CANCEL_ACT_PREFIX}RESCHEDULE:${bk.id}`,
        },
        buildComplaintHandoffButton(),
      ];

      await saveTurnReply(db, convo!.id, {
        state: 'awaiting_cancel_action',
        draftServiceId: '',
        draftDate: '',
        draftTime: '',
        handoffPaused: 0,
        lastMessageAt: nowIso,
        senderName,
        senderUsername,
        lastMessageText: effectiveInboundDisplay.slice(0, 400),
        inboundMessageId: inboundMsgId,
        replyText,
        preferredLang: lang,
        draftClientName: '',
        draftClientPhone: '',
        draftFlowMode: 'cancel',
        draftCancelBookingIds: bk.id,
      });
      return wrapOutcome({
        action: 'replied',
        replyText,
        replyMessages: [replyText],
        structuredReplies: [{ text: sliceSafeUnicode(replyText, 640), buttons }],
      });
    }

    const capped = matches.slice(0, 8);
    const listLines = capped.map((bk, idx) => formatSingleBookingSummaryLine(bk, lang, idx + 1)).join('\n\n');
    const replyText =
      lang === 'ar'
        ? `لقينا ${capped.length} حجوزات نشطة في ${provider.name}:\n\n${listLines}\n\nاكتب رقم الحجز للتعديل أو الإلغاء (مثال: 1)، أو اكتب عدة أرقام (1, 2) أو "الكل" لإلغائها:`
        : `Found ${capped.length} active bookings at ${provider.name}:\n\n${listLines}\n\nReply with a booking number (e.g. 1) to cancel/reschedule, multiple numbers (1, 2), or "all":`;
    const buttons: DmInteractiveButton[] = [
      {
        type: 'postback',
        title: sanitizeButtonTitle(useArabicButtons ? 'إلغاء الكل' : 'Cancel all'),
        payload: `${CANCEL_ACT_PREFIX}CANCEL_ALL`,
      },
      buildComplaintHandoffButton(),
      buildMainMenuButton(),
    ];

    await saveTurnReply(db, convo!.id, {
      state: 'awaiting_cancel_choice',
      draftServiceId: '',
      draftDate: '',
      draftTime: '',
      handoffPaused: 0,
      lastMessageAt: nowIso,
      senderName,
      senderUsername,
      lastMessageText: effectiveInboundDisplay.slice(0, 400),
      inboundMessageId: inboundMsgId,
      replyText,
      preferredLang: lang,
      draftClientName: '',
      draftClientPhone: '',
      draftFlowMode: 'cancel',
      draftCancelBookingIds: capped.map((m) => m.id).join(','),
    });
    return wrapOutcome({
      action: 'replied',
      replyText,
      replyMessages: [replyText],
      structuredReplies: [
        replyText.length <= 640
          ? { text: replyText, buttons }
          : {
              text: replyText,
              quickReplies: buttons.map((b) => ({
                title: b.title,
                payload: b.payload || MENU_PAYLOAD_HOME,
              })),
            },
      ],
    });
  };

  const promptSingleCancelConfirmation = async (bookingId: string): Promise<DmBotOutcome> => {
    const existing = await db
      .prepare('SELECT * FROM bookings WHERE id = ? AND provider_id = ? LIMIT 1')
      .bind(bookingId, provider.id)
      .first<BookingRow>();
    if (!existing) {
      const missingMsg =
        lang === 'ar'
          ? `لم يتم العثور على هذا الحجز في ${provider.name}.`
          : `That booking could not be found at ${provider.name}.`;
      const buttons: DmInteractiveButton[] = [buildBookNowButton(), buildMainMenuButton()];
      await saveTurnReply(db, convo!.id, {
        state: 'collecting',
        draftServiceId: '',
        draftDate: '',
        draftTime: '',
        handoffPaused: 0,
        lastMessageAt: nowIso,
        senderName,
        senderUsername,
        lastMessageText: effectiveInboundDisplay.slice(0, 400),
        inboundMessageId: inboundMsgId,
        replyText: missingMsg,
        preferredLang: lang,
        draftClientName: '',
        draftClientPhone: '',
        draftFlowMode: 'book',
        draftCancelBookingIds: '',
      });
      return wrapOutcome({
        action: 'replied',
        replyText: missingMsg,
        replyMessages: [missingMsg],
        structuredReplies: [{ text: sliceSafeUnicode(missingMsg, 640), buttons }],
      });
    }
    if (!ACTIVE_BOOKING_STATUSES.has(existing.booking_status)) {
      const serviceLabel = existing.service_summary || (lang === 'ar' ? 'الحجز' : 'appointment');
      const inactiveMsg =
        lang === 'ar'
          ? `هذا الحجز (${serviceLabel} — ${existing.booking_date}) ملغي بالفعل أو منتهي.`
          : `This booking (${serviceLabel} on ${existing.booking_date}) is already cancelled or completed.`;
      const buttons: DmInteractiveButton[] = [buildBookNowButton(), buildMainMenuButton()];
      await saveTurnReply(db, convo!.id, {
        state: 'collecting',
        draftServiceId: '',
        draftDate: '',
        draftTime: '',
        handoffPaused: 0,
        lastMessageAt: nowIso,
        senderName,
        senderUsername,
        lastMessageText: effectiveInboundDisplay.slice(0, 400),
        inboundMessageId: inboundMsgId,
        replyText: inactiveMsg,
        preferredLang: lang,
        draftClientName: '',
        draftClientPhone: '',
        draftFlowMode: 'book',
        draftCancelBookingIds: '',
      });
      return wrapOutcome({
        action: 'replied',
        replyText: inactiveMsg,
        replyMessages: [inactiveMsg],
        structuredReplies: [{ text: sliceSafeUnicode(inactiveMsg, 640), buttons }],
      });
    }

    const summary = formatSingleBookingSummaryLine(existing, lang);
    const confirmText =
      lang === 'ar'
        ? `⚠️ هل أنت متأكد من إلغاء هذا الحجز؟\n\n${summary}\n\nتنبيه: الإلغاء نهائي ولا يمكن التراجع عنه بعد التأكيد.`
        : `⚠️ Are you sure you want to cancel this booking?\n\n${summary}\n\nWarning: This action is permanent and cannot be undone once confirmed.`;
    const buttons: DmInteractiveButton[] = [
      {
        type: 'postback',
        title: sanitizeButtonTitle(useArabicButtons ? 'تأكيد الإلغاء ⚠️' : 'Confirm cancel ⚠️'),
        payload: `${CANCEL_CONFIRM_SINGLE_PREFIX}${existing.id}`,
      },
      {
        type: 'postback',
        title: sanitizeButtonTitle(useArabicButtons ? 'إبقاء الحجز' : 'Keep booking'),
        payload: CANCEL_ABORT_PAYLOAD,
      },
      buildMainMenuButton(),
    ];
    await saveTurnReply(db, convo!.id, {
      state: 'awaiting_cancel_confirm_single',
      draftServiceId: '',
      draftDate: '',
      draftTime: '',
      handoffPaused: 0,
      lastMessageAt: nowIso,
      senderName,
      senderUsername,
      lastMessageText: effectiveInboundDisplay.slice(0, 400),
      inboundMessageId: inboundMsgId,
      replyText: confirmText,
      preferredLang: lang,
      draftClientName: '',
      draftClientPhone: '',
      draftFlowMode: 'cancel',
      draftCancelBookingIds: existing.id,
    });
    return wrapOutcome({
      action: 'replied',
      replyText: confirmText,
      replyMessages: [confirmText],
      structuredReplies: [{ text: sliceSafeUnicode(confirmText, 640), buttons }],
    });
  };

  const abortCancellationKeepBooking = async (): Promise<DmBotOutcome> => {
    const replyText =
      lang === 'ar'
        ? 'تم الإبقاء على حجزك كما هو 👍 يمكنك تعديله أو إدارته في أي وقت.'
        : 'Your booking has been kept as scheduled 👍 You can manage or reschedule it anytime.';
    await saveTurnReply(db, convo!.id, {
      state: 'booked',
      draftServiceId: '',
      draftDate: '',
      draftTime: '',
      handoffPaused: 0,
      lastMessageAt: nowIso,
      senderName,
      senderUsername,
      lastMessageText: effectiveInboundDisplay.slice(0, 400),
      inboundMessageId: inboundMsgId,
      replyText,
      preferredLang: lang,
      draftClientName: '',
      draftClientPhone: '',
      draftFlowMode: 'book',
      draftCancelBookingIds: '',
    });
    return wrapOutcome({
      action: 'replied',
      replyText,
      replyMessages: [replyText],
      structuredReplies: [{ text: sliceSafeUnicode(replyText, 640), buttons: [buildMainMenuButton()] }],
    });
  };

  const executeSingleBookingCancel = async (bookingId: string): Promise<DmBotOutcome> => {
    const existing = await db
      .prepare('SELECT * FROM bookings WHERE id = ? AND provider_id = ? LIMIT 1')
      .bind(bookingId, provider.id)
      .first<BookingRow>();
    if (!existing) {
      const missingMsg =
        lang === 'ar'
          ? `لم يتم العثور على هذا الحجز في ${provider.name}.`
          : `That booking could not be found at ${provider.name}.`;
      return wrapOutcome({ action: 'replied', replyText: missingMsg, replyMessages: [missingMsg] });
    }
    const cancelRes = await cancelBookingRecord(
      db,
      existing,
      'client',
      effectiveChannel === 'whatsapp' ? 'Cancelled via WhatsApp' : 'Cancelled via Instagram DM',
      bumpSyncVersion,
      nowMs,
    );
    const serviceLabel = existing.service_summary || (lang === 'ar' ? 'الحجز' : 'appointment');
    const replyText = cancelRes.ok
      ? cancelRes.alreadyCancelled
        ? lang === 'ar'
          ? `الحجز (${serviceLabel} — ${existing.booking_date}) ملغي بالفعل.`
          : `Your booking (${serviceLabel} on ${existing.booking_date}) is already cancelled.`
        : lang === 'ar'
          ? `تم إلغاء حجزك بنجاح ✅\n${serviceLabel}\n${formatDmWeekdayDateLabel(existing.booking_date, 'ar', true)}\n${formatDmBookingTimeLabel(existing.start_time, existing.end_time, 'ar')}\nتقدر تحجز موعد جديد في أي وقت.`
          : `Your booking has been cancelled ✅\n${serviceLabel} on ${formatDmWeekdayDateLabel(existing.booking_date, 'en', true)} (${formatDmBookingTimeLabel(existing.start_time, existing.end_time, 'en')}). You can book again anytime.`
      : lang === 'ar'
        ? 'تعذر إلغاء هذا الحجز حالياً. تواصل مع فريقنا للمساعدة.'
        : 'Could not cancel this booking right now. Please contact our team.';

    const buttons: DmInteractiveButton[] = [buildBookNowButton(), buildMainMenuButton()];
    await saveTurnReply(db, convo!.id, {
      state: 'collecting',
      draftServiceId: '',
      draftDate: '',
      draftTime: '',
      handoffPaused: 0,
      lastMessageAt: nowIso,
      senderName,
      senderUsername,
      lastMessageText: effectiveInboundDisplay.slice(0, 400),
      inboundMessageId: inboundMsgId,
      replyText,
      preferredLang: lang,
      draftClientName: '',
      draftClientPhone: '',
      draftFlowMode: 'book',
      draftCancelBookingIds: '',
    });
    return wrapOutcome({
      action: 'replied',
      replyText,
      replyMessages: [replyText],
      structuredReplies: [{ text: sliceSafeUnicode(replyText, 640), buttons }],
    });
  };

  const executeMultiBookingCancel = async (bookingIds: string[]): Promise<DmBotOutcome> => {
    let cancelledCount = 0;
    const cancelledLines: string[] = [];
    for (const rawId of bookingIds) {
      const id = rawId.trim();
      if (!id) continue;
      const existing = await db
        .prepare('SELECT * FROM bookings WHERE id = ? AND provider_id = ? LIMIT 1')
        .bind(id, provider.id)
        .first<BookingRow>();
      if (!existing) continue;
      const res = await cancelBookingRecord(
        db,
        existing,
        'client',
        effectiveChannel === 'whatsapp' ? 'Cancelled via WhatsApp' : 'Cancelled via Instagram DM',
        bumpSyncVersion,
        nowMs,
      );
      if (res.ok && !res.alreadyCancelled) {
        cancelledCount += 1;
        cancelledLines.push(`• ${existing.service_summary} (${existing.booking_date})`);
      }
    }

    const replyText =
      cancelledCount > 0
        ? lang === 'ar'
          ? `تم إلغاء ${cancelledCount} حجز بنجاح ✅\n${cancelledLines.join('\n')}\nتقدر تحجز موعد جديد في أي وقت.`
          : `Cancelled ${cancelledCount} booking(s) ✅\n${cancelledLines.join('\n')}\nYou can book again anytime.`
        : lang === 'ar'
          ? 'لم يتم إلغاء أي حجز نشط — ربما تم إلغاؤها مسبقاً.'
          : 'No active bookings needed cancellation.';

    const buttons: DmInteractiveButton[] = [buildBookNowButton(), buildMainMenuButton()];
    await saveTurnReply(db, convo!.id, {
      state: 'collecting',
      draftServiceId: '',
      draftDate: '',
      draftTime: '',
      handoffPaused: 0,
      lastMessageAt: nowIso,
      senderName,
      senderUsername,
      lastMessageText: effectiveInboundDisplay.slice(0, 400),
      inboundMessageId: inboundMsgId,
      replyText,
      preferredLang: lang,
      draftClientName: '',
      draftClientPhone: '',
      draftFlowMode: 'book',
      draftCancelBookingIds: '',
    });
    return wrapOutcome({
      action: 'replied',
      replyText,
      replyMessages: [replyText],
      structuredReplies: [{ text: sliceSafeUnicode(replyText, 640), buttons }],
    });
  };

  const beginRescheduleBooking = async (bookingId: string): Promise<DmBotOutcome> => {
    const existing = await db
      .prepare('SELECT * FROM bookings WHERE id = ? AND provider_id = ? LIMIT 1')
      .bind(bookingId, provider.id)
      .first<BookingRow>();
    if (!existing || !ACTIVE_BOOKING_STATUSES.has(existing.booking_status)) {
      const msg =
        lang === 'ar'
          ? 'تعذر العثور على حجز نشط لتعديل موعده.'
          : 'Could not find an active booking to reschedule.';
      await saveTurnReply(db, convo!.id, {
        state: 'collecting',
        draftServiceId: '',
        draftDate: '',
        draftTime: '',
        handoffPaused: 0,
        lastMessageAt: nowIso,
        senderName,
        senderUsername,
        lastMessageText: effectiveInboundDisplay.slice(0, 400),
        inboundMessageId: inboundMsgId,
        replyText: msg,
        preferredLang: lang,
      });
      return wrapOutcome({ action: 'replied', replyText: msg, replyMessages: [msg] });
    }

    const existingMulti = parseDraftServiceIds(existing.service_ids, activeServices);
    const matchedSvc =
      existingMulti[0] ??
      activeServices.find((s) => s.id === existing.service_id) ??
      matchServicesByHint(existing.service_summary, activeServices)[0] ??
      activeServices[0];
    const rescheduleServices = existingMulti.length > 0 ? existingMulti : matchedSvc ? [matchedSvc] : [];

    if (rescheduleServices.length === 0) {
      return sendHandoffResponse(`Reschedule without matching active service: ${existing.id}`);
    }

    const leadNotice =
      lang === 'ar'
        ? `تعديل موعد حجزك (${existing.service_summary}) — الموعد الحالي: ${existing.booking_date} ${existing.start_time}`
        : `Rescheduling your ${existing.service_summary} booking (currently ${existing.booking_date} at ${existing.start_time}):`;

    return promptDateSelectionForServices(
      rescheduleServices,
      'reschedule',
      existing.id,
      existing.client_name,
      existing.client_whatsapp,
      leadNotice,
    );
  };

  const sendPromoOfferOrBookingDm = async (opts: {
    messageText: string;
    linkedOffer?: Service | null;
    ctaLabel?: string;
    nextState?: 'awaiting_service' | 'awaiting_menu';
  }): Promise<DmBotOutcome> => {
    const cleanMsg = sliceSafeUnicode(opts.messageText.trim(), 640);
    const offer = opts.linkedOffer ?? null;
    const bookUrl = isHqStore
      ? resolveZahyaHqTargetUrl(
          input.origin,
          offer?.id || 'hq_create_store',
          input.storyReply ? 'ig_story' : effectiveChannel === 'whatsapp' ? 'wa_dm' : 'ig_dm',
        )
      : buildStorefrontIgBookingUrl(input.origin, provider.slug, {
          ...(offer ? { serviceId: offer.id } : {}),
          openDrawer: true,
          igToken: igBookingToken || undefined,
          channel: effectiveChannel,
        });
    const ctaTitle = sanitizeButtonTitle(
      opts.ctaLabel?.trim() ||
        (isHqStore
          ? useArabicButtons
            ? '🚀 أنشئ صفحتك مجاناً'
            : '🚀 Create Free Page'
          : offer
            ? useArabicButtons
              ? 'احجز العرض الآن'
              : 'Book Offer Now'
            : useArabicButtons
              ? 'احجز الآن ✨'
              : 'Book Now ✨'),
    );
    const buttons: DmInteractiveButton[] = [];
    if (bookUrl) {
      buttons.push({ type: 'url', title: ctaTitle, url: bookUrl });
    }
    buttons.push({
      type: 'postback',
      title: sanitizeButtonTitle(
        isHqStore
          ? useArabicButtons
            ? '👑 الأسعار والمزايا'
            : '👑 Plans & Pricing'
          : useArabicButtons
            ? 'كل الخدمات والأسعار'
            : 'All services',
      ),
      payload: isHqStore ? ZAHYA_HQ_PRICING_PAYLOAD : MENU_PAYLOAD_BOOK,
    });
    const fallbackText = bookUrl ? sliceSafeUnicode(`${cleanMsg}\n\n🔗 ${bookUrl}`, 900) : cleanMsg;

    await saveTurnReply(db, convo!.id, {
      state: opts.nextState ?? (offer ? 'awaiting_service' : 'awaiting_menu'),
      draftServiceId: offer ? offer.id : '',
      draftDate: '',
      draftTime: '',
      handoffPaused: 0,
      lastMessageAt: nowIso,
      senderName,
      senderUsername,
      lastMessageText: effectiveInboundDisplay.slice(0, 400),
      inboundMessageId: inboundMsgId,
      replyText: fallbackText,
      preferredLang: lang,
      menuPage: 0,
      greetingSentAt: nowIso,
      followupDueAt: computeFollowupDueAt(nowIso, provider.greetingFollowupMinutes),
      draftClientName: '',
      draftClientPhone: '',
      draftFlowMode: 'book',
      draftCancelBookingIds: '',
    });
    return wrapOutcome({
      action: 'replied',
      replyText: fallbackText,
      replyMessages: [fallbackText],
      structuredReplies: [
        {
          text: cleanMsg,
          fallbackText,
          ...(buttons.length > 0 ? { buttons: buttons.slice(0, 3) } : {}),
        },
      ],
    });
  };

  // 1. Story Reply Auto-DM Rule (Pro feature: replies to IG Stories trigger custom/offer DM + direct book link)
  if (isProviderProActive(provider) && !cleanPayload && (!hasImageAttachment || Boolean(input.storyReply))) {
    const canTryStoryFallback = !explicitHandoff && !explicitChangeOrCancel && !pureGreeting;
    if (input.storyReply || canTryStoryFallback) {
      const storyRulesRes = await db
        .prepare(
          "SELECT * FROM ig_automation_rules WHERE store_slug = ? AND trigger_type = 'story_reply' AND is_active = 1 ORDER BY priority DESC, updated_at DESC",
        )
        .bind(provider.slug)
        .all<IgAutomationRuleRow>()
        .catch(() => ({ results: [] as IgAutomationRuleRow[] }));
      const storyRules = (storyRulesRes.results ?? []).map(mapIgAutomationRuleRow);

      if (storyRules.length > 0) {
        let effectiveStoryReply = input.storyReply;
        if (!effectiveStoryReply && canTryStoryFallback && aiOptions?.resolveFallbackStoryReply) {
          effectiveStoryReply = (await aiOptions.resolveFallbackStoryReply().catch(() => null)) ?? undefined;
        }

        let matchedStoryRule = effectiveStoryReply
          ? selectBestIgRule(storyRules, {
              triggerType: 'story_reply',
              text: cleanText,
              targetPostIds: effectiveStoryReply.storyId ? [effectiveStoryReply.storyId] : [],
            })
          : null;

        // Defense-in-depth: if Zernio v1 omitted storyReply metadata on both webhook and Inbox API,
        // still match explicit promo/offer keywords (e.g. "عرض", "🔥") linked to an Offer/Service when
        // the user is not mid-booking and sent no date/time or general price-menu query.
        const isMidFlowPrompt =
          convo.state === 'awaiting_date' ||
          convo.state === 'awaiting_time' ||
          convo.state === 'awaiting_name' ||
          convo.state === 'awaiting_phone' ||
          convo.state === 'awaiting_confirm' ||
          convo.state === 'awaiting_deposit_receipt' ||
          convo.state === 'awaiting_cancel_choice' ||
          convo.state === 'awaiting_cancel_confirm_single' ||
          convo.state === 'awaiting_cancel_confirm_multi';
        if (
          !matchedStoryRule &&
          !effectiveStoryReply &&
          canTryStoryFallback &&
          !isMidFlowPrompt &&
          cleanText &&
          !isGeneralCatalogPriceRequest(cleanText) &&
          !isPriceOrMenuInquiry(cleanText) &&
          !isAffirmativeConfirmation(cleanText) &&
          !isRejectionOrCancel(cleanText) &&
          !hasExplicitDateCueInMessage(cleanText, nowCairoDate) &&
          resolveTimeHintToHHMM(cleanText) === null &&
          parseNumericMenuSelection(cleanText, activeServices.length) === null
        ) {
          const genericDmWords = new Set(['book', 'booking', 'price', 'prices', 'حجز', 'احجز', 'سعر', 'السعر', 'الاسعار']);
          const normInbound = normalizeIgMatchText(cleanText);
          const candidatePromoRules = storyRules.filter((rule) => {
            if (rule.matchMode === 'any' || !rule.linkedOfferId) return false;
            const linked = activeServices.find((s) => s.id === rule.linkedOfferId);
            if (!linked) return false;
            const kws = parseKeywordList(rule.keywords)
              .map((k) => normalizeIgMatchText(k))
              .filter((k) => Boolean(k) && !genericDmWords.has(k));
            if (kws.length === 0) return false;
            if (rule.matchMode === 'exact') {
              return kws.some((k) => normInbound === k);
            }
            return kws.some((k) => normInbound === k || (k.length >= 2 && normInbound.includes(k)));
          });
          if (candidatePromoRules.length > 0) {
            matchedStoryRule = selectBestIgRule(candidatePromoRules, {
              triggerType: 'story_reply',
              text: cleanText,
              targetPostIds: [],
            });
          }
        }

        if (matchedStoryRule) {
          const linkedOffer = matchedStoryRule.linkedOfferId
            ? activeServices.find((s) => s.id === matchedStoryRule.linkedOfferId) ?? null
            : null;
          const renderedDm = renderIgRuleDmText({
            rule: matchedStoryRule,
            provider,
            clientName: senderName,
            linkedOffer,
            lang,
          });
          await db
            .prepare(
              'UPDATE ig_automation_rules SET trigger_count = COALESCE(trigger_count, 0) + 1, last_triggered_at = ? WHERE id = ? AND store_slug = ?',
            )
            .bind(nowIso, matchedStoryRule.id, provider.slug)
            .run()
            .catch(() => {});
          return sendPromoOfferOrBookingDm({
            messageText: renderedDm,
            linkedOffer,
            ctaLabel: matchedStoryRule.ctaButtonLabel,
            nextState: linkedOffer ? 'awaiting_service' : 'awaiting_menu',
          });
        }
      }
    }
  }

  // 2. Instagram Ice Breaker Tap Routing (postback payload ZAHYA_IB_* or exact saved question match)
  let matchedIbPayload = cleanPayload.startsWith(IG_IB_PREFIX) ? cleanPayload : '';
  let cachedIceBreakers: ReturnType<typeof mapIgIceBreakerRow>[] | null = null;
  const loadIceBreakersOnce = async () => {
    if (cachedIceBreakers) return cachedIceBreakers;
    const ibRes = await db
      .prepare('SELECT * FROM ig_ice_breakers WHERE store_slug = ? AND is_active = 1 ORDER BY sort_order ASC')
      .bind(provider.slug)
      .all<IgIceBreakerRow>()
      .catch(() => ({ results: [] as IgIceBreakerRow[] }));
    cachedIceBreakers = (ibRes.results ?? []).map(mapIgIceBreakerRow);
    return cachedIceBreakers;
  };
  if (!matchedIbPayload && !cleanPayload && cleanText && isProviderProActive(provider)) {
    const savedIbs = await loadIceBreakersOnce();
    const normInput = normalizeIgMatchText(cleanText);
    const matchedIb = savedIbs.find((ib) => normalizeIgMatchText(ib.question) === normInput);
    if (matchedIb) {
      matchedIbPayload = matchedIb.payloadKey;
    }
  }
  if (matchedIbPayload) {
    if (matchedIbPayload === IG_IB_MENU_PAYLOAD) {
      if (isHqStore) {
        const hqWelcome = buildZahyaHqWelcomeText(senderName, lang, storeTemplates.welcome_menu);
        const hqButtons: DmInteractiveButton[] = [
          {
            type: 'url',
            title: sanitizeButtonTitle(useArabicButtons ? '🚀 أنشئ صفحتك مجاناً' : '🚀 Create Free Page'),
            url: resolveZahyaHqTargetUrl(input.origin, 'hq_create_store', 'ig_dm'),
          },
          {
            type: 'postback',
            title: sanitizeButtonTitle(useArabicButtons ? '👑 الأسعار والمزايا' : '👑 Plans & Pricing'),
            payload: ZAHYA_HQ_PRICING_PAYLOAD,
          },
          {
            type: 'postback',
            title: sanitizeButtonTitle(useArabicButtons ? '💬 التحدث مع الفريق' : '💬 Talk to Team'),
            payload: MENU_PAYLOAD_INQUIRY,
          },
        ];
        await saveTurnReply(db, convo.id, {
          state: 'awaiting_menu',
          draftServiceId: '',
          draftDate: '',
          draftTime: '',
          handoffPaused: 0,
          lastMessageAt: nowIso,
          senderName,
          senderUsername,
          lastMessageText: effectiveInboundDisplay.slice(0, 400),
          inboundMessageId: inboundMsgId,
          replyText: hqWelcome,
          preferredLang: lang,
        });
        return wrapOutcome({
          action: 'replied',
          replyText: hqWelcome,
          replyMessages: [hqWelcome],
          structuredReplies: [{ text: sliceSafeUnicode(hqWelcome, 640), buttons: hqButtons }],
        });
      }
      return sendGreetingMenuResponse();
    }
    if (matchedIbPayload === IG_IB_BOOK_PAYLOAD) {
      if (isHqStore) {
        const createDest = activeServices.find((s) => s.id === 'hq_create_store') ?? activeServices[0];
        return sendPromoOfferOrBookingDm({
          messageText: buildZahyaHqWelcomeText(senderName, lang, storeTemplates.welcome_menu),
          linkedOffer: createDest,
          nextState: 'awaiting_menu',
        });
      }
      return sendServiceCatalogCarousels();
    }
    if (matchedIbPayload === IG_IB_INQUIRY_PAYLOAD) {
      return sendHandoffResponse('Client tapped Instagram Ice Breaker (Inquiry)', { kind: 'inquiry' });
    }
    if (matchedIbPayload === IG_IB_CANCEL_PAYLOAD) {
      if (isHqStore) {
        return sendHandoffResponse('Client tapped Support / Inquiries Ice Breaker', { kind: 'inquiry' });
      }
      const matches = await findActiveBookingsForIgUser(
        db,
        provider.id,
        input.senderId,
        senderUsername,
        nowCairoDate,
        senderPhoneHint,
      );
      return presentMatchedBookingsForCancelOrReschedule(
        matches,
        effectiveChannel === 'whatsapp' ? 'wa' : 'ig',
      );
    }
    if (matchedIbPayload.startsWith(IG_IB_OFFER_PREFIX)) {
      const targetOfferId = matchedIbPayload.slice(IG_IB_OFFER_PREFIX.length).trim();
      const linkedOffer = activeServices.find((s) => s.id === targetOfferId) ?? null;
      if (!linkedOffer) {
        return sendServiceCatalogCarousels();
      }
      const offerDm = buildDefaultIgRuleDmText({
        triggerType: 'story_reply',
        lang,
        storeName: provider.name,
        offer: linkedOffer,
      });
      return sendPromoOfferOrBookingDm({
        messageText: renderIgRuleDmText({
          rule: { triggerType: 'story_reply', replyDmText: offerDm },
          provider,
          clientName: senderName,
          linkedOffer,
          lang,
        }),
        linkedOffer,
        nextState: 'awaiting_service',
      });
    }
    if (matchedIbPayload.startsWith(IG_IB_CUSTOM_PREFIX)) {
      const targetIbId = matchedIbPayload.slice(IG_IB_CUSTOM_PREFIX.length).trim();
      const savedIbs = await loadIceBreakersOnce();
      const ibItem = savedIbs.find((x) => x.id === targetIbId || x.payloadKey === matchedIbPayload);
      if (ibItem) {
        const linkedOffer = ibItem.linkedOfferId
          ? activeServices.find((s) => s.id === ibItem.linkedOfferId) ?? null
          : null;
        const msg = renderIgRuleDmText({
          rule: { triggerType: 'story_reply', replyDmText: ibItem.customReplyText },
          provider,
          clientName: senderName,
          linkedOffer,
          lang,
        });
        return sendPromoOfferOrBookingDm({
          messageText: msg,
          linkedOffer,
          nextState: linkedOffer ? 'awaiting_service' : 'awaiting_menu',
        });
      }
      return sendGreetingMenuResponse();
    }
  }

  // Zahya HQ Platform Account (Marketing, Onboarding, SaaS Pricing & Lead Handoff Chat)
  if (isHqStore) {
    const sendHqMenuReply = async (textBody: string, buttons: DmInteractiveButton[]): Promise<DmBotOutcome> => {
      await saveTurnReply(db, convo!.id, {
        state: 'awaiting_menu',
        draftServiceId: '',
        draftDate: '',
        draftTime: '',
        handoffPaused: 0,
        lastMessageAt: nowIso,
        senderName,
        senderUsername,
        lastMessageText: effectiveInboundDisplay.slice(0, 400),
        inboundMessageId: inboundMsgId,
        replyText: textBody,
        preferredLang: lang,
      });
      return wrapOutcome({
        action: 'replied',
        replyText: textBody,
        replyMessages: [textBody],
        structuredReplies: [{ text: sliceSafeUnicode(textBody, 640), buttons }],
      });
    };

    if (
      cleanPayload === MENU_PAYLOAD_INQUIRY ||
      cleanPayload === MENU_PAYLOAD_CANCEL ||
      cleanPayload === CANCEL_HANDOFF_PAYLOAD ||
      explicitHandoff
    ) {
      return sendHandoffResponse(cleanText || 'Zahya HQ sales / onboarding inquiry', { kind: 'inquiry' });
    }

    const asksPricingOrFeatures =
      cleanPayload === ZAHYA_HQ_PRICING_PAYLOAD ||
      cleanPayload === MENU_PAYLOAD_BOOK ||
      /\b(price|pricing|cost|pro|plan|plans|package|packages|features|demo|how much|how it works)\b/i.test(cleanText) ||
      /(سعر|اسعار|الاسعار|بكم|باقه|باقات|مزايا|تفاصيل|اشتراك|ايه النظام|بتعملوا ايه)/.test(normalizeArabicText(cleanText));

    if (asksPricingOrFeatures) {
      const pricingMsg = buildZahyaHqPricingText(senderName, lang);
      return sendHqMenuReply(pricingMsg, [
        {
          type: 'url',
          title: sanitizeButtonTitle(useArabicButtons ? '🚀 أنشئ صفحتك مجاناً' : '🚀 Create Free Page'),
          url: resolveZahyaHqTargetUrl(input.origin, 'hq_create_store', 'ig_dm'),
        },
        {
          type: 'postback',
          title: sanitizeButtonTitle(useArabicButtons ? '💬 التحدث مع الفريق' : '💬 Talk to Team'),
          payload: MENU_PAYLOAD_INQUIRY,
        },
      ]);
    }

    if (convo.state === 'awaiting_menu' && cleanText && !pureGreeting && !explicitRestart) {
      return sendHandoffResponse(cleanText, { kind: 'inquiry' });
    }

    const hqWelcome = buildZahyaHqWelcomeText(senderName, lang, storeTemplates.welcome_menu);
    return sendHqMenuReply(hqWelcome, [
      {
        type: 'url',
        title: sanitizeButtonTitle(useArabicButtons ? '🚀 أنشئ صفحتك مجاناً' : '🚀 Create Free Page'),
        url: resolveZahyaHqTargetUrl(input.origin, 'hq_create_store', 'ig_dm'),
      },
      {
        type: 'postback',
        title: sanitizeButtonTitle(useArabicButtons ? '👑 الأسعار والمزايا' : '👑 Plans & Pricing'),
        payload: ZAHYA_HQ_PRICING_PAYLOAD,
      },
      {
        type: 'postback',
        title: sanitizeButtonTitle(useArabicButtons ? '💬 التحدث مع الفريق' : '💬 Talk to Team'),
        payload: MENU_PAYLOAD_INQUIRY,
      },
    ]);
  }

  // Explicit Restart / Home Menu Button -> 3 Inline Buttons
  if (explicitRestart) {
    return sendGreetingMenuResponse();
  }

  // Handle Inline Main Menu Selections (postback OR numeric/title shortcut in awaiting_menu)
  const menuChoice =
    cleanPayload === MENU_PAYLOAD_BOOK
      ? 'BOOK'
      : cleanPayload === MENU_PAYLOAD_INQUIRY
        ? 'INQUIRY'
        : cleanPayload === MENU_PAYLOAD_CANCEL
          ? 'CANCEL'
          : menuTextShortcut;

  if (menuChoice === 'BOOK') {
    if (effectiveChannel === 'whatsapp' && storefrontBookingUrl) {
      const linkMsg = renderDmTemplateSafely({
        key: 'booking_link_dm',
        lang,
        customBody: storeTemplates.booking_link_dm,
        values: {
          client_name: senderName,
          store_name: provider.name,
        },
      });
      await saveTurnReply(db, convo!.id, {
        state: 'awaiting_service',
        draftServiceId: '',
        draftDate: '',
        draftTime: '',
        handoffPaused: 0,
        lastMessageAt: nowIso,
        senderName,
        senderUsername,
        lastMessageText: effectiveInboundDisplay.slice(0, 400),
        inboundMessageId: inboundMsgId,
        replyText: `${linkMsg}\n\n🔗 ${storefrontBookingUrl}`,
        preferredLang: lang,
        menuPage: 0,
        draftClientName: '',
        draftClientPhone: '',
        draftFlowMode: 'book',
        draftCancelBookingIds: '',
      });
      return wrapOutcome({
        action: 'replied',
        replyText: `${linkMsg}\n\n🔗 ${storefrontBookingUrl}`,
        replyMessages: [`${linkMsg}\n\n🔗 ${storefrontBookingUrl}`],
        structuredReplies: [
          {
            text: sliceSafeUnicode(linkMsg, 640),
            fallbackText: sliceSafeUnicode(`${linkMsg}\n\n🔗 ${storefrontBookingUrl}`, 900),
            buttons: [buildBookNowButton()],
          },
        ],
      });
    }
    return sendServiceCatalogCarousels();
  }
  if (menuChoice === 'INQUIRY') {
    return sendHandoffResponse('Client selected Questions & Inquiries button', { kind: 'inquiry' });
  }
  if (menuChoice === 'CANCEL') {
    const matches = await findActiveBookingsForIgUser(
      db,
      provider.id,
      input.senderId,
      senderUsername,
      nowCairoDate,
      senderPhoneHint,
    );
    return presentMatchedBookingsForCancelOrReschedule(
      matches,
      effectiveChannel === 'whatsapp' ? 'wa' : 'ig',
    );
  }

  // Handle Cancellation / Reschedule Postback Payloads directly
  if (cleanPayload === CANCEL_HANDOFF_PAYLOAD) {
    return sendHandoffResponse('Client requested complaint/staff assistance', { kind: 'complaint' });
  }
  if (cleanPayload === `${CANCEL_ACT_PREFIX}CANCEL_ALL`) {
    const candidateIds = (convo.draft_cancel_booking_ids || '').split(',').filter(Boolean);
    if (candidateIds.length > 0) {
      const replyText =
        lang === 'ar'
          ? `⚠️ هل أنت متأكد من إلغاء جميع الحجوزات المحددة (${candidateIds.length})؟\n\nتنبيه: الإلغاء نهائي ولا يمكن التراجع عنه بعد التأكيد.`
          : `⚠️ Are you sure you want to cancel all ${candidateIds.length} selected bookings?\n\nWarning: This action is permanent and cannot be undone once confirmed.`;
      const buttons: DmInteractiveButton[] = [
        {
          type: 'postback',
          title: sanitizeButtonTitle(useArabicButtons ? 'تأكيد إلغاء الكل' : 'Confirm cancel all'),
          payload: CANCEL_CONFIRM_MULTI_PAYLOAD,
        },
        {
          type: 'postback',
          title: sanitizeButtonTitle(useArabicButtons ? 'إبقاء الحجوزات' : 'Keep bookings'),
          payload: CANCEL_ABORT_PAYLOAD,
        },
        buildMainMenuButton(),
      ];
      await saveTurnReply(db, convo.id, {
        state: 'awaiting_cancel_confirm_multi',
        draftServiceId: '',
        draftDate: '',
        draftTime: '',
        handoffPaused: 0,
        lastMessageAt: nowIso,
        senderName,
        senderUsername,
        lastMessageText: effectiveInboundDisplay.slice(0, 400),
        inboundMessageId: inboundMsgId,
        replyText,
        preferredLang: lang,
        draftFlowMode: 'cancel',
        draftCancelBookingIds: candidateIds.join(','),
      });
      return wrapOutcome({
        action: 'replied',
        replyText,
        replyMessages: [replyText],
        structuredReplies: [{ text: replyText, buttons }],
      });
    }
  }
  if (cleanPayload === CANCEL_ABORT_PAYLOAD) {
    return abortCancellationKeepBooking();
  }
  if (cleanPayload === CANCEL_CONFIRM_MULTI_PAYLOAD) {
    const candidateIds = (convo.draft_cancel_booking_ids || '').split(',').filter(Boolean);
    if (convo.state === 'awaiting_cancel_confirm_multi' && candidateIds.length > 0) {
      return executeMultiBookingCancel(candidateIds);
    }
    const matches = await findActiveBookingsForIgUser(
      db,
      provider.id,
      input.senderId,
      senderUsername,
      nowCairoDate,
      senderPhoneHint,
    );
    return presentMatchedBookingsForCancelOrReschedule(
      matches,
      effectiveChannel === 'whatsapp' ? 'wa' : 'ig',
    );
  }
  if (cleanPayload.startsWith(CANCEL_CONFIRM_SINGLE_PREFIX)) {
    const targetId = cleanPayload.slice(CANCEL_CONFIRM_SINGLE_PREFIX.length).trim();
    const expectedTargetId = (convo.draft_cancel_booking_ids || '').split(',')[0] || '';
    if (convo.state === 'awaiting_cancel_confirm_single' && expectedTargetId === targetId) {
      return executeSingleBookingCancel(targetId);
    }
    return promptSingleCancelConfirmation(targetId);
  }
  if (cleanPayload.startsWith(`${CANCEL_ACT_PREFIX}CANCEL:`)) {
    const targetId = cleanPayload.slice(`${CANCEL_ACT_PREFIX}CANCEL:`.length).trim();
    return promptSingleCancelConfirmation(targetId);
  }
  if (cleanPayload.startsWith(`${CANCEL_ACT_PREFIX}RESCHEDULE:`)) {
    const targetId = cleanPayload.slice(`${CANCEL_ACT_PREFIX}RESCHEDULE:`.length).trim();
    return beginRescheduleBooking(targetId);
  }
  if (cleanPayload.startsWith(CANCEL_PICK_PREFIX)) {
    const pickedId = cleanPayload.slice(CANCEL_PICK_PREFIX.length).trim();
    const row = await db
      .prepare('SELECT * FROM bookings WHERE id = ? AND provider_id = ? LIMIT 1')
      .bind(pickedId, provider.id)
      .first<BookingRow>();
    if (row && ACTIVE_BOOKING_STATUSES.has(row.booking_status)) {
      return presentMatchedBookingsForCancelOrReschedule(
        [row],
        effectiveChannel === 'whatsapp' ? 'wa' : 'ig',
      );
    }
  }

  // Handle Active Cancellation / Reschedule Conversation States
  if (
    convo.state === 'awaiting_cancel_phone' ||
    convo.state === 'awaiting_cancel_action' ||
    convo.state === 'awaiting_cancel_choice' ||
    convo.state === 'awaiting_cancel_confirm_single' ||
    convo.state === 'awaiting_cancel_confirm_multi'
  ) {
    if (explicitHandoff) {
      return sendHandoffResponse(cleanText || 'Complaint / staff during cancellation');
    }
    if (convo.state === 'awaiting_cancel_phone') {
      const parsedPhone = normalizeInstagramPhoneInput(cleanText);
      if (!parsedPhone.valid) {
        const retryMsg =
          lang === 'ar'
            ? 'من فضلك ابعت رقم موبايل صحيح مكون من 8 إلى 15 رقم (أو اضغط تحدث مع موظف):'
            : 'Please send a valid mobile number (8–15 digits), or tap Complaint / Staff below:';
        await saveTurnReply(db, convo.id, {
          state: 'awaiting_cancel_phone',
          draftServiceId: '',
          draftDate: '',
          draftTime: '',
          handoffPaused: 0,
          lastMessageAt: nowIso,
          senderName,
          senderUsername,
          lastMessageText: effectiveInboundDisplay.slice(0, 400),
          inboundMessageId: inboundMsgId,
          replyText: retryMsg,
          preferredLang: lang,
          draftFlowMode: 'cancel',
          draftCancelBookingIds: '',
        });
        return wrapOutcome({
          action: 'replied',
          replyText: retryMsg,
          replyMessages: [retryMsg],
          structuredReplies: [
            { text: retryMsg, buttons: [buildComplaintHandoffButton(), buildMainMenuButton()] },
          ],
        });
      }
      const phoneMatches = await findActiveBookingsByPhone(
        db,
        provider.id,
        parsedPhone.digits,
        nowCairoDate,
      );
      return presentMatchedBookingsForCancelOrReschedule(phoneMatches, 'phone');
    }

    if (convo.state === 'awaiting_cancel_action') {
      const targetId = (convo.draft_cancel_booking_ids || '').split(',')[0] || '';
      const norm = normalizeArabicText(cleanText);
      if (/\b(reschedule|change|modify)\b/.test(norm) || /(تعديل|تغيير|تاجيل|تأجيل)/.test(norm)) {
        return beginRescheduleBooking(targetId);
      }
      if (/\b(cancel|delete)\b/.test(norm) || /(الغاء|الغي|احذف)/.test(norm)) {
        return promptSingleCancelConfirmation(targetId);
      }
      if (/\b(keep|no|back)\b/.test(norm) || /(لا|تراجع|ابقاء|خلي)/.test(norm)) {
        return abortCancellationKeepBooking();
      }
      const existing = targetId
        ? await db
            .prepare('SELECT * FROM bookings WHERE id = ? AND provider_id = ? LIMIT 1')
            .bind(targetId, provider.id)
            .first<BookingRow>()
        : null;
      if (existing && ACTIVE_BOOKING_STATUSES.has(existing.booking_status)) {
        return presentMatchedBookingsForCancelOrReschedule([existing], 'ig');
      }
      return sendGreetingMenuResponse();
    }

    if (convo.state === 'awaiting_cancel_confirm_single') {
      const targetId = (convo.draft_cancel_booking_ids || '').split(',')[0] || '';
      const norm = normalizeArabicText(cleanText);
      if (
        isAffirmativeConfirmation(cleanText) ||
        /\b(confirm|cancel)\b/.test(norm) ||
        /(تاكيد|اكيد|الغاء|الغي)/.test(norm)
      ) {
        return executeSingleBookingCancel(targetId);
      }
      if (
        /\b(no|keep|abort|back)\b/.test(norm) ||
        /(لا|تراجع|ابقاء|بلاش|رجوع)/.test(norm)
      ) {
        return abortCancellationKeepBooking();
      }
      return promptSingleCancelConfirmation(targetId);
    }

    if (convo.state === 'awaiting_cancel_choice') {
      const candidateIds = (convo.draft_cancel_booking_ids || '').split(',').filter(Boolean);
      const parsedSel = parseMultiCancelSelection(cleanText, candidateIds.length);
      if (!parsedSel || candidateIds.length === 0) {
        const retryMsg =
          lang === 'ar'
            ? `من فضلك اكتب رقم الحجز (من 1 إلى ${candidateIds.length}) أو عدة أرقام مثل "1, 2" أو "الكل":`
            : `Please reply with a booking number (1–${candidateIds.length}), multiple numbers like "1, 2", or "all":`;
        await saveTurnReply(db, convo.id, {
          state: 'awaiting_cancel_choice',
          draftServiceId: '',
          draftDate: '',
          draftTime: '',
          handoffPaused: 0,
          lastMessageAt: nowIso,
          senderName,
          senderUsername,
          lastMessageText: effectiveInboundDisplay.slice(0, 400),
          inboundMessageId: inboundMsgId,
          replyText: retryMsg,
          preferredLang: lang,
          draftFlowMode: 'cancel',
          draftCancelBookingIds: candidateIds.join(','),
        });
        return wrapOutcome({
          action: 'replied',
          replyText: retryMsg,
          replyMessages: [retryMsg],
          structuredReplies: [
            { text: retryMsg, buttons: [buildComplaintHandoffButton(), buildMainMenuButton()] },
          ],
        });
      }

      const selectedIds = parsedSel.indices.map((i) => candidateIds[i]).filter(Boolean);
      if (parsedSel.mode === 'indices' && selectedIds.length === 1) {
        const chosenRow = await db
          .prepare('SELECT * FROM bookings WHERE id = ? AND provider_id = ? LIMIT 1')
          .bind(selectedIds[0], provider.id)
          .first<BookingRow>();
        if (chosenRow) {
          const normTxt = normalizeArabicText(cleanText);
          if (/(تعديل|تغيير)/.test(normTxt) || /\b(reschedule|change)\b/.test(normTxt)) {
            return beginRescheduleBooking(chosenRow.id);
          }
          return presentMatchedBookingsForCancelOrReschedule([chosenRow], 'ig');
        }
      }

      const confirmText =
        lang === 'ar'
          ? `⚠️ هل أنت متأكد من إلغاء عدد ${selectedIds.length} حجز؟\n\nتنبيه: الإلغاء نهائي ولا يمكن التراجع عنه بعد التأكيد.`
          : `⚠️ Are you sure you want to cancel ${selectedIds.length} selected bookings?\n\nWarning: This action is permanent and cannot be undone once confirmed.`;
      const buttons: DmInteractiveButton[] = [
        {
          type: 'postback',
          title: sanitizeButtonTitle(useArabicButtons ? 'تأكيد إلغاء الكل' : 'Confirm cancel all'),
          payload: CANCEL_CONFIRM_MULTI_PAYLOAD,
        },
        {
          type: 'postback',
          title: sanitizeButtonTitle(useArabicButtons ? 'إبقاء الحجوزات' : 'Keep bookings'),
          payload: CANCEL_ABORT_PAYLOAD,
        },
        buildMainMenuButton(),
      ];
      await saveTurnReply(db, convo.id, {
        state: 'awaiting_cancel_confirm_multi',
        draftServiceId: '',
        draftDate: '',
        draftTime: '',
        handoffPaused: 0,
        lastMessageAt: nowIso,
        senderName,
        senderUsername,
        lastMessageText: effectiveInboundDisplay.slice(0, 400),
        inboundMessageId: inboundMsgId,
        replyText: confirmText,
        preferredLang: lang,
        draftFlowMode: 'cancel',
        draftCancelBookingIds: selectedIds.join(','),
      });
      return wrapOutcome({
        action: 'replied',
        replyText: confirmText,
        replyMessages: [confirmText],
        structuredReplies: [{ text: confirmText, buttons }],
      });
    }

    if (convo.state === 'awaiting_cancel_confirm_multi') {
      const selectedIds = (convo.draft_cancel_booking_ids || '').split(',').filter(Boolean);
      if (isAffirmativeConfirmation(cleanText)) {
        return executeMultiBookingCancel(selectedIds);
      }
      if (isRejectionOrCancel(cleanText)) {
        return abortCancellationKeepBooking();
      }
    }
  }

  // Handle direct handoff trigger (outside cancel menu where complaint triggers cancel-with-complaint option? wait: explicit complaint/staff anywhere -> handoff)
  if (explicitHandoff) {
    return sendHandoffResponse(cleanText || 'Staff requested');
  }

  // Upgrade 1: Post-booking gratitude/closing state — keep state='booked' and reply concisely without full-menu reset
  if (convo.state === 'booked' && !explicitRestart && !explicitHandoff && !cleanPayload) {
    const hasFreshBookingEntities =
      matchServicesByHint(cleanText, activeServices).length > 0 ||
      resolveDateHintToYmd(cleanText, nowCairoDate) !== null ||
      resolveTimeHintToHHMM(cleanText) !== null;

    if (hasImageAttachment && convo.last_booking_id && !hasFreshBookingEntities) {
      const bkRow = await db
        .prepare('SELECT * FROM bookings WHERE id = ? AND provider_id = ? LIMIT 1')
        .bind(convo.last_booking_id, provider.id)
        .first<BookingRow>()
        .catch(() => null);
      if (bkRow && bkRow.booking_status !== 'cancelled') {
        const receiptRes = await processDmReceiptAttachment({
          db,
          ai,
          provider,
          channel: effectiveChannel,
          attachmentUrl: cleanAttachmentUrl,
          nowIso,
          lang,
          totalPrice: bkRow.total_price,
          depositRequired: bkRow.deposit_required,
          currency: (bkRow.currency || provider.currencyMode.split(',')[0] || 'EGP') as CurrencyCode,
          serviceSummary: bkRow.service_summary,
          clientName: bkRow.client_name,
          clientWhatsapp: bkRow.client_whatsapp,
          bookingDate: bkRow.booking_date,
          startTime: bkRow.start_time,
          endTime: bkRow.end_time,
          aiOptions,
        });
        if (!receiptRes.ok) {
          await saveTurnReply(db, convo.id, {
            state: 'booked',
            draftServiceId: '',
            draftDate: '',
            draftTime: '',
            handoffPaused: 0,
            lastMessageAt: nowIso,
            senderName,
            senderUsername,
            lastMessageText: effectiveInboundDisplay.slice(0, 400),
            inboundMessageId: inboundMsgId,
            replyText: receiptRes.replyText,
            preferredLang: lang,
            lastBookingId: bkRow.id,
          });
          return wrapOutcome({
            action: 'replied',
            replyText: receiptRes.replyText,
            replyMessages: [receiptRes.replyText],
          });
        }
        await db
          .prepare("UPDATE bookings SET receipt_url = ?, deposit_status = 'pending_review' WHERE id = ? AND provider_id = ?")
          .bind(receiptRes.mediaUrl, bkRow.id, provider.id)
          .run();
        await bumpSyncVersion(db, provider.id);
        const passUrl = bkRow.qr_token
          ? `${input.origin}/check-in/${bkRow.qr_token}`
          : `${input.origin}/${provider.slug}`;
        const attachedReply =
          effectiveChannel === 'whatsapp' && bkRow.booking_status !== 'confirmed'
            ? renderDmTemplateSafely({
                key: 'booking_submitted_dm',
                lang,
                customBody: storeTemplates.booking_submitted_dm,
                values: {
                  client_name: bkRow.client_name || senderName,
                  store_name: provider.name,
                  service_name: bkRow.service_summary,
                  date: formatDmWeekdayDateLabel(bkRow.booking_date, lang),
                  time: formatDmBookingTimeLabel(bkRow.start_time, bkRow.end_time, lang),
                },
              })
            : lang === 'ar'
              ? `✅ تم استلام صورة إيصال الدفع وإرفاقها بحجزك بنجاح!\nالإدارة هتراجع الإيصال وتأكده قريباً.\n\nبطاقة الحضور (QR):\n${passUrl}`
              : `✅ Payment receipt received and attached to your booking!\nOur team will review it shortly.\n\nCheck-in QR Pass:\n${passUrl}`;
        await saveTurnReply(db, convo.id, {
          state: 'booked',
          draftServiceId: '',
          draftDate: '',
          draftTime: '',
          handoffPaused: 0,
          lastMessageAt: nowIso,
          senderName,
          senderUsername,
          lastMessageText: effectiveInboundDisplay.slice(0, 400),
          inboundMessageId: inboundMsgId,
          replyText: attachedReply,
          preferredLang: lang,
          lastBookingId: bkRow.id,
        });
        return wrapOutcome({
          action: 'replied',
          replyText: attachedReply,
          replyMessages: [attachedReply],
        });
      }
    }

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

      const passUrl =
        effectiveChannel === 'whatsapp' && bkRow?.booking_status !== 'confirmed'
          ? lang === 'ar'
            ? '⏳ في انتظار تأكيد الإدارة لإرسال كود الـ QR'
            : '⏳ Pending team confirmation — your QR pass will be sent right here'
          : bkRow?.qr_token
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
          date: bkRow?.booking_date ? formatDmWeekdayDateLabel(bkRow.booking_date, lang) : '',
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

    // Explicit "cancel" / "reschedule" from booked state enters Option 3 IG booking lookup cleanly
    if (explicitChangeOrCancel && !hasFreshBookingEntities) {
      const matches = await findActiveBookingsForIgUser(
        db,
        provider.id,
        input.senderId,
        senderUsername,
        nowCairoDate,
        senderPhoneHint,
      );
      return presentMatchedBookingsForCancelOrReschedule(
        matches,
        effectiveChannel === 'whatsapp' ? 'wa' : 'ig',
      );
    }
  }

  // Pure Greeting -> 3 Inline Buttons Menu!
  if (pureGreeting) {
    return sendGreetingMenuResponse();
  }

  // Incoming voice note / non-image media without text (when not paused in human handoff)
  if (hasNonImageMedia && !cleanText && !cleanPayload) {
    if (convo.state === 'awaiting_deposit_receipt') {
      const askPhotoReply =
        lang === 'ar'
          ? 'من فضلك أرسل صورة أو لقطة شاشة (Screenshot) واضحة لإيصال التحويل بدلاً من رسالة صوتية أو مرفق آخر لتأكيد حجزك.'
          : 'Please send a clear photo or screenshot of your deposit transfer receipt instead of a voice note or other attachment so we can confirm your booking.';
      await saveTurnReply(db, convo.id, {
        state: 'awaiting_deposit_receipt',
        draftServiceId: convo.draft_service_id,
        draftDate: convo.draft_date,
        draftTime: convo.draft_time,
        handoffPaused: 0,
        lastMessageAt: nowIso,
        senderName,
        senderUsername,
        lastMessageText: effectiveInboundDisplay.slice(0, 400),
        inboundMessageId: inboundMsgId,
        replyText: askPhotoReply,
        preferredLang: lang,
        draftClientName: convo.draft_client_name || '',
        draftClientPhone: convo.draft_client_phone || '',
        draftFlowMode: convo.draft_flow_mode === 'reschedule' ? 'reschedule' : 'book',
        draftCancelBookingIds: convo.draft_cancel_booking_ids || '',
      });
      return wrapOutcome({
        action: 'replied',
        replyText: askPhotoReply,
        replyMessages: [askPhotoReply],
        structuredReplies: [{ text: askPhotoReply, buttons: [buildMainMenuButton()] }],
      });
    }
    return sendGreetingMenuResponse();
  }

  // Clear finished or stale draft when starting fresh from booked state (non-postback)
  if (convo.state === 'booked' && !cleanPayload.startsWith(SVC_PAYLOAD_PREFIX)) {
    convo = {
      ...convo,
      state: 'collecting',
      draft_service_id: '',
      draft_date: '',
      draft_time: '',
      draft_client_name: '',
      draft_client_phone: '',
      draft_flow_mode: 'book',
      draft_cancel_booking_ids: '',
      handoff_paused: 0,
      handoff_reason: '',
    };
  }

  // Active Name / Phone Collection States (deterministic validation before AI/service matching)
  let turnClientName = convo.draft_client_name || '';
  let turnClientPhone = convo.draft_client_phone || '';
  const currentFlowMode: 'book' | 'reschedule' =
    convo.draft_flow_mode === 'reschedule' ? 'reschedule' : 'book';

  if (
    convo.state === 'awaiting_name' &&
    !cleanPayload.startsWith(SVC_PAYLOAD_PREFIX) &&
    !cleanPayload.startsWith(CART_ADD_PAYLOAD_PREFIX) &&
    !cleanPayload.startsWith('ZAHYA_CART:') &&
    !cleanPayload.startsWith(DATE_PAYLOAD_PREFIX) &&
    !cleanPayload.startsWith(DATE_PAGE_PAYLOAD_PREFIX) &&
    !cleanPayload.startsWith(TIME_PAYLOAD_PREFIX) &&
    !cleanPayload.startsWith(TIME_PAGE_PAYLOAD_PREFIX) &&
    !cleanPayload.startsWith(PHONE_PAYLOAD_PREFIX)
  ) {
    if (isRejectionOrCancel(cleanText) && !cleanPayload.startsWith(NAME_PAYLOAD_PREFIX)) {
      const clearedText =
        lang === 'ar'
          ? `ولا يهمك — تم إلغاء مسودة الحجز في ${provider.name}.`
          : `No problem — cleared that pending booking at ${provider.name}.`;
      await saveTurnReply(db, convo.id, {
        state: 'collecting',
        draftServiceId: '',
        draftDate: '',
        draftTime: '',
        handoffPaused: 0,
        lastMessageAt: nowIso,
        senderName,
        senderUsername,
        lastMessageText: effectiveInboundDisplay.slice(0, 400),
        inboundMessageId: inboundMsgId,
        replyText: clearedText,
        preferredLang: lang,
      });
      return wrapOutcome({ action: 'replied', replyText: clearedText, replyMessages: [clearedText] });
    }
    const candidateNameRaw = cleanPayload.startsWith(NAME_PAYLOAD_PREFIX)
      ? cleanPayload.slice(NAME_PAYLOAD_PREFIX.length)
      : cleanText;
    const parsedName = sanitizeClientNameInput(candidateNameRaw);
    if (!parsedName.valid) {
      const askNameAgain =
        lang === 'ar'
          ? 'من فضلك اكتب اسمك الكامل لتسجيل الحجز (مثال: سارة أحمد):'
          : 'Please enter your full name for the booking (e.g. Sara Ahmed):';
      await saveTurnReply(db, convo.id, {
        state: 'awaiting_name',
        draftServiceId: convo.draft_service_id,
        draftDate: convo.draft_date,
        draftTime: convo.draft_time,
        handoffPaused: 0,
        lastMessageAt: nowIso,
        senderName,
        senderUsername,
        lastMessageText: effectiveInboundDisplay.slice(0, 400),
        inboundMessageId: inboundMsgId,
        replyText: askNameAgain,
        preferredLang: lang,
        draftClientName: '',
        draftClientPhone: '',
        draftFlowMode: currentFlowMode,
        draftCancelBookingIds: convo.draft_cancel_booking_ids || '',
      });
      return wrapOutcome({ action: 'replied', replyText: askNameAgain, replyMessages: [askNameAgain] });
    }

    turnClientName = parsedName.name;
    const askPhoneText =
      lang === 'ar'
        ? `أهلاً بك يا ${turnClientName}!\nالخطوة الأخيرة: ابعت رقم الموبايل أو الواتساب للتواصل وتأكيد الحجز:`
        : `Thanks ${turnClientName}!\nLast detail: please reply with your mobile or WhatsApp number for booking confirmation:`;
    const phoneQuickReplies = buildWhatsAppPhoneQuickReply(effectiveChannel, senderPhoneHint);
    await saveTurnReply(db, convo.id, {
      state: 'awaiting_phone',
      draftServiceId: convo.draft_service_id,
      draftDate: convo.draft_date,
      draftTime: convo.draft_time,
      handoffPaused: 0,
      lastMessageAt: nowIso,
      senderName,
      senderUsername,
      lastMessageText: effectiveInboundDisplay.slice(0, 400),
      inboundMessageId: inboundMsgId,
      replyText: askPhoneText,
      preferredLang: lang,
      draftClientName: turnClientName,
      draftClientPhone: '',
      draftFlowMode: currentFlowMode,
      draftCancelBookingIds: convo.draft_cancel_booking_ids || '',
    });
    return wrapOutcome({
      action: 'replied',
      replyText: askPhoneText,
      replyMessages: [askPhoneText],
      ...(phoneQuickReplies ? { structuredReplies: [{ text: askPhoneText, quickReplies: phoneQuickReplies }] } : {}),
    });
  }

  if (
    convo.state === 'awaiting_phone' &&
    !cleanPayload.startsWith(SVC_PAYLOAD_PREFIX) &&
    !cleanPayload.startsWith(CART_ADD_PAYLOAD_PREFIX) &&
    !cleanPayload.startsWith('ZAHYA_CART:') &&
    !cleanPayload.startsWith(DATE_PAYLOAD_PREFIX) &&
    !cleanPayload.startsWith(DATE_PAGE_PAYLOAD_PREFIX) &&
    !cleanPayload.startsWith(TIME_PAYLOAD_PREFIX) &&
    !cleanPayload.startsWith(TIME_PAGE_PAYLOAD_PREFIX)
  ) {
    if (isRejectionOrCancel(cleanText) && !cleanPayload.startsWith(PHONE_PAYLOAD_PREFIX)) {
      const clearedText =
        lang === 'ar'
          ? `ولا يهمك — تم إلغاء مسودة الحجز في ${provider.name}.`
          : `No problem — cleared that pending booking at ${provider.name}.`;
      await saveTurnReply(db, convo.id, {
        state: 'collecting',
        draftServiceId: '',
        draftDate: '',
        draftTime: '',
        handoffPaused: 0,
        lastMessageAt: nowIso,
        senderName,
        senderUsername,
        lastMessageText: effectiveInboundDisplay.slice(0, 400),
        inboundMessageId: inboundMsgId,
        replyText: clearedText,
        preferredLang: lang,
      });
      return wrapOutcome({ action: 'replied', replyText: clearedText, replyMessages: [clearedText] });
    }
    const candidatePhoneRaw = cleanPayload.startsWith(PHONE_PAYLOAD_PREFIX)
      ? cleanPayload.slice(PHONE_PAYLOAD_PREFIX.length)
      : cleanText;
    const parsedPhone = normalizeInstagramPhoneInput(candidatePhoneRaw);
    if (!parsedPhone.valid) {
      const askPhoneAgain =
        lang === 'ar'
          ? 'من فضلك اكتب رقم موبايل أو واتساب صحيح (مثال: 01012345678):'
          : 'Please enter a valid mobile/WhatsApp number (8–15 digits, e.g. 01012345678):';
      await saveTurnReply(db, convo.id, {
        state: 'awaiting_phone',
        draftServiceId: convo.draft_service_id,
        draftDate: convo.draft_date,
        draftTime: convo.draft_time,
        handoffPaused: 0,
        lastMessageAt: nowIso,
        senderName,
        senderUsername,
        lastMessageText: effectiveInboundDisplay.slice(0, 400),
        inboundMessageId: inboundMsgId,
        replyText: askPhoneAgain,
        preferredLang: lang,
        draftClientName: turnClientName,
        draftClientPhone: '',
        draftFlowMode: currentFlowMode,
        draftCancelBookingIds: convo.draft_cancel_booking_ids || '',
      });
      return wrapOutcome({ action: 'replied', replyText: askPhoneAgain, replyMessages: [askPhoneAgain] });
    }
    turnClientPhone = parsedPhone.display;
  }

  // Handle Direct Postback Selection of Service / Cart / Date / Time / Confirm
  const payloadServiceId = cleanPayload.startsWith(SVC_PAYLOAD_PREFIX)
    ? cleanPayload.slice(SVC_PAYLOAD_PREFIX.length).trim()
    : '';
  const payloadCartAddId = cleanPayload.startsWith(CART_ADD_PAYLOAD_PREFIX)
    ? cleanPayload.slice(CART_ADD_PAYLOAD_PREFIX.length).trim()
    : '';
  const payloadCartCheckout = cleanPayload === CART_CHECKOUT_PAYLOAD;
  const payloadCartBrowse = cleanPayload === CART_BROWSE_PAYLOAD;
  const payloadCartClear = cleanPayload === CART_CLEAR_PAYLOAD;
  const payloadDateYmd = cleanPayload.startsWith(DATE_PAYLOAD_PREFIX)
    ? cleanPayload.slice(DATE_PAYLOAD_PREFIX.length).trim()
    : '';
  const payloadDatePage = cleanPayload.startsWith(DATE_PAGE_PAYLOAD_PREFIX)
    ? Math.max(0, Number(cleanPayload.slice(DATE_PAGE_PAYLOAD_PREFIX.length).trim()) || 0)
    : null;
  const payloadTimeHHMM = cleanPayload.startsWith(TIME_PAYLOAD_PREFIX)
    ? cleanPayload.slice(TIME_PAYLOAD_PREFIX.length).trim()
    : '';
  const payloadTimePage = cleanPayload.startsWith(TIME_PAGE_PAYLOAD_PREFIX)
    ? Math.max(0, Number(cleanPayload.slice(TIME_PAGE_PAYLOAD_PREFIX.length).trim()) || 0)
    : null;
  const payloadConfirmYes = cleanPayload === CONFIRM_PAYLOAD_YES;
  const payloadConfirmNo = cleanPayload === CONFIRM_PAYLOAD_NO;

  if (payloadConfirmNo || payloadCartClear) {
    const clearedText = payloadCartClear
      ? lang === 'ar'
        ? `تم مسح السلة بنجاح في ${provider.name}. تقدر تختار خدمات جديدة في أي وقت:`
        : `Cleared your cart at ${provider.name}. You can pick services anytime:`
      : lang === 'ar'
        ? `ولا يهمك — تم إلغاء مسودة الحجز في ${provider.name}. تقدر تختار خدمة أو موعد تاني في أي وقت!`
        : `No problem — cleared that pending booking draft at ${provider.name}.`;
    await saveTurnReply(db, convo.id, {
      state: 'collecting',
      draftServiceId: '',
      draftDate: '',
      draftTime: '',
      handoffPaused: 0,
      lastMessageAt: nowIso,
      senderName,
      senderUsername,
      lastMessageText: effectiveInboundDisplay.slice(0, 400),
      inboundMessageId: inboundMsgId,
      replyText: clearedText,
      preferredLang: lang,
    });
    return wrapOutcome({
      action: 'replied',
      replyText: clearedText,
      replyMessages: [clearedText],
      structuredReplies: [{ text: clearedText, buttons: [buildBookNowButton(), buildMainMenuButton()] }],
    });
  }

  const isReceiptUploadInAwaitState = convo.state === 'awaiting_deposit_receipt' && hasImageAttachment;
  const hasBookingPostback = Boolean(
    payloadServiceId ||
      payloadCartAddId ||
      payloadCartCheckout ||
      payloadCartBrowse ||
      payloadDateYmd ||
      payloadDatePage !== null ||
      payloadTimeHHMM ||
      payloadTimePage !== null ||
      payloadConfirmYes ||
      turnClientPhone ||
      isReceiptUploadInAwaitState,
  );
  const extraction: DmEntityExtraction = hasBookingPostback
    ? {
        intent: payloadConfirmYes || isReceiptUploadInAwaitState ? 'confirm' : 'book',
        service_index: null,
        service_hint: null,
        date_hint: payloadDateYmd || null,
        time_hint: payloadTimeHHMM || null,
        handoff: false,
      }
    : await extractDmIntentWithAi(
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

  if (extraction.handoff || extraction.intent === 'handoff') {
    return sendHandoffResponse(cleanText || 'AI handoff requested', { preserveDraft: true });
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
      lastMessageText: effectiveInboundDisplay.slice(0, 400),
      inboundMessageId: inboundMsgId,
      replyText,
      preferredLang: lang,
    });
    return wrapOutcome({ action: 'replied', extraction, replyText });
  }

  // Explicit cancel/reject: if in active booking draft -> clear draft; if no active booking draft -> enter Option 3 IG booking lookup!
  const hadDraft = Boolean(convo.draft_service_id || convo.draft_date || convo.draft_time);
  if (
    !payloadConfirmYes &&
    (isRejectionOrCancel(cleanText) || extraction.intent === 'cancel')
  ) {
    if (!hadDraft && (explicitChangeOrCancel || extraction.intent === 'cancel')) {
      const matches = await findActiveBookingsForIgUser(
        db,
        provider.id,
        input.senderId,
        senderUsername,
        nowCairoDate,
        senderPhoneHint,
      );
      return presentMatchedBookingsForCancelOrReschedule(
        matches,
        effectiveChannel === 'whatsapp' ? 'wa' : 'ig',
      );
    }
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
      lastMessageText: effectiveInboundDisplay.slice(0, 400),
      inboundMessageId: inboundMsgId,
      replyText,
      preferredLang: lang,
    });
    return wrapOutcome({ action: 'replied', extraction, replyText });
  }

  // Resolve Service(s) (carousel postback, add-to-cart, multi-service text bundle, numbered reply, hint match, or active draft)
  const prevServiceId = convo.draft_service_id || '';
  const prevDate = convo.draft_date || '';
  const prevTime = convo.draft_time || '';

  const prevServices = parseDraftServiceIds(prevServiceId, activeServices);
  let selectedServices: Service[] = prevServices;
  let ambiguousServices: Service[] = [];
  let draftChangedThisTurn = false;

  const priceOrMenuInquiry = isPriceOrMenuInquiry(cleanText);
  const generalPriceCatalogInquiry = isGeneralCatalogPriceRequest(cleanText);
  const menuEntries = activeServices.map((service, idx) => ({ index1Based: idx + 1, service }));
  const isNextPageCmd =
    selectedServices.length === 0 && convo.state === 'awaiting_service' && isNextMenuPageRequest(cleanText);

  if (payloadCartBrowse) {
    return sendServiceCatalogCarousels(
      prevServices.length > 0
        ? [
            lang === 'ar'
              ? `السلة الحالية (${prevServices.length}): ${prevServices.map((s) => s.title).join(' + ')}`
              : `Current cart (${prevServices.length}): ${prevServices.map((s) => s.title).join(' + ')}`,
          ]
        : undefined,
      prevDate,
      serializeServiceIds(prevServices),
    );
  }

  if (payloadCartAddId) {
    const addedSvc = activeServices.find((s) => s.id === payloadCartAddId) ?? null;
    if (addedSvc) {
      const mergedCart = mergeUniqueServices(prevServices, [addedSvc]);
      return sendCartSummaryResponse(mergedCart, prevDate, addedSvc);
    }
  }

  if (payloadCartCheckout) {
    if (prevServices.length === 0) {
      return sendServiceCatalogCarousels(undefined, prevDate);
    }
    selectedServices = prevServices;
  } else if (payloadServiceId) {
    const pickedFromCard = activeServices.find((s) => s.id === payloadServiceId) ?? null;
    if (pickedFromCard) {
      // If client already added services to cart, clicking "Book" keeps cart items and appends this service
      const nextList =
        convo.state === 'awaiting_cart' && prevServices.length > 0
          ? mergeUniqueServices(prevServices, [pickedFromCard])
          : [pickedFromCard];
      if (serializeServiceIds(nextList) !== prevServiceId) {
        draftChangedThisTurn = true;
      }
      selectedServices = nextList;
    }
  } else if (
    !isNextPageCmd &&
    !payloadDateYmd &&
    payloadDatePage === null &&
    !payloadTimeHHMM &&
    payloadTimePage === null &&
    !payloadConfirmYes &&
    !turnClientPhone
  ) {
    const textBundle = !pureGreeting ? matchMultiServiceBundle(cleanText, activeServices) : [];
    const numericPick =
      (selectedServices.length === 0 || convo.state === 'awaiting_cart') &&
      (convo.state === 'awaiting_service' || convo.state === 'awaiting_cart' || convo.state === 'collecting')
        ? parseNumericMenuSelection(cleanText, activeServices.length)
        : null;

    if (textBundle.length >= 2) {
      const nextList =
        convo.state === 'awaiting_cart' && prevServices.length > 0
          ? mergeUniqueServices(prevServices, textBundle)
          : textBundle;
      draftChangedThisTurn = serializeServiceIds(nextList) !== prevServiceId;
      selectedServices = nextList;
    } else if (numericPick !== null) {
      const pickedByNum = activeServices[numericPick - 1] ?? null;
      if (pickedByNum) {
        if (convo.state === 'awaiting_cart' && prevServices.length > 0) {
          const merged = mergeUniqueServices(prevServices, [pickedByNum]);
          return sendCartSummaryResponse(merged, prevDate, pickedByNum);
        }
        draftChangedThisTurn = serializeServiceIds([pickedByNum]) !== prevServiceId;
        selectedServices = [pickedByNum];
      }
    } else if (convo.state === 'awaiting_cart' && prevServices.length > 0) {
      const typedDateInCart = resolveDateHintToYmd(cleanText, nowCairoDate);
      const typedTimeInCart = resolveTimeHintToHHMM(cleanText);
      if (isAffirmativeConfirmation(cleanText) || typedDateInCart || typedTimeInCart) {
        selectedServices = prevServices;
      } else {
        const cartMatches = matchServicesByHint(cleanText, activeServices);
        if (
          cartMatches.length === 1 ||
          (cartMatches.length > 1 && normalizeArabicText(cartMatches[0].title) === normalizeArabicText(cleanText))
        ) {
          const merged = mergeUniqueServices(prevServices, [cartMatches[0]]);
          return sendCartSummaryResponse(merged, prevDate, cartMatches[0]);
        }
        if (cartMatches.length > 1) {
          ambiguousServices = cartMatches;
          selectedServices = [];
        }
      }
    } else {
      const candidateServiceHint =
        extraction.service_hint ??
        (selectedServices.length === 0 && !pureGreeting && !isAffirmativeConfirmation(cleanText) ? cleanText : null);
      if (candidateServiceHint) {
        const bundleFromHint = matchMultiServiceBundle(candidateServiceHint, activeServices);
        if (bundleFromHint.length >= 2) {
          draftChangedThisTurn = serializeServiceIds(bundleFromHint) !== prevServiceId;
          selectedServices = bundleFromHint;
        } else {
          const matches = matchServicesByHint(candidateServiceHint, activeServices);
          if (
            matches.length === 1 ||
            (matches.length > 1 &&
              normalizeArabicText(matches[0].title) === normalizeArabicText(candidateServiceHint))
          ) {
            if (serializeServiceIds([matches[0]]) !== prevServiceId) {
              draftChangedThisTurn = true;
            }
            selectedServices = [matches[0]];
          } else if (
            extraction.service_index &&
            extraction.service_index >= 1 &&
            extraction.service_index <= activeServices.length
          ) {
            const indexedSvc = activeServices[extraction.service_index - 1] ?? null;
            if (indexedSvc && (matches.length === 0 || matches.some((m) => m.id === indexedSvc.id))) {
              if (serializeServiceIds([indexedSvc]) !== prevServiceId) {
                draftChangedThisTurn = true;
              }
              selectedServices = [indexedSvc];
            }
          } else if (matches.length > 1 && extraction.service_hint) {
            ambiguousServices = matches;
            selectedServices = [];
            draftChangedThisTurn = true;
          } else if (
            !priceOrMenuInquiry &&
            !extraction.date_hint &&
            !extraction.time_hint &&
            extraction.intent === 'question'
          ) {
            return sendHandoffResponse(`Unmatched inquiry: ${cleanText.slice(0, 150)}`, { preserveDraft: true });
          }
        }
      } else if (
        selectedServices.length === 0 &&
        extraction.service_index &&
        extraction.service_index >= 1 &&
        extraction.service_index <= activeServices.length
      ) {
        const idxSvc = activeServices[extraction.service_index - 1] ?? null;
        if (idxSvc) {
          selectedServices = [idxSvc];
          draftChangedThisTurn = true;
        }
      }
    }
  }

  if (generalPriceCatalogInquiry && !extraction.service_index && !extraction.service_hint && !payloadServiceId) {
    selectedServices = [];
    ambiguousServices = [];
    draftChangedThisTurn = false;
  }

  // Resolve Date
  const resolvedNewDate = payloadDateYmd
    ? resolveDateHintToYmd(payloadDateYmd, nowCairoDate)
    : resolveDateHintToYmd(extraction.date_hint, nowCairoDate) ??
      resolveDateHintToYmd(cleanText, nowCairoDate);
  const selectedDate = resolvedNewDate ?? prevDate;
  if (resolvedNewDate && resolvedNewDate !== prevDate) {
    draftChangedThisTurn = true;
  }

  // Resolve Time
  const directTimeFallback =
    convo.state === 'awaiting_time' || resolvedNewDate || extraction.service_hint || selectedServices.length > 0
      ? resolveTimeHintToHHMM(cleanText)
      : null;
  const resolvedNewTime = payloadTimeHHMM
    ? resolveTimeHintToHHMM(payloadTimeHHMM)
    : resolveTimeHintToHHMM(extraction.time_hint) ?? directTimeFallback;
  const selectedTime = draftChangedThisTurn && !resolvedNewTime ? '' : resolvedNewTime ?? prevTime;
  if (resolvedNewTime && resolvedNewTime !== prevTime) {
    draftChangedThisTurn = true;
  }

  // Reset collected customer contact info if service/date/time changed in normal booking flow
  if (draftChangedThisTurn && currentFlowMode === 'book') {
    turnClientName = '';
    turnClientPhone = '';
  }

  // Guard: confirmation ("YES" / "تأكيد") when NOT in awaiting_confirm can NEVER book anything stale
  if (
    (isAffirmativeConfirmation(cleanText) || extraction.intent === 'confirm') &&
    convo.state !== 'awaiting_confirm' &&
    convo.state !== 'awaiting_deposit_receipt' &&
    !turnClientPhone
  ) {
    if (selectedServices.length === 0) {
      return sendServiceCatalogCarousels(
        selectedDate
          ? [
              lang === 'ar'
                ? `التاريخ المختار\n${formatYmdWithWeekday(selectedDate, lang)}`
                : `Selected date: ${selectedDate}`,
            ]
          : undefined,
        selectedDate,
      );
    }
    if (!selectedDate) {
      return promptDateSelectionForServices(
        selectedServices,
        currentFlowMode,
        convo.draft_cancel_booking_ids || '',
        turnClientName,
        turnClientPhone,
      );
    }
  }

  // Unanswerable question with zero booking entities -> Step 5 Handoff cleanly
  if (
    !priceOrMenuInquiry &&
    !hasBookingPostback &&
    extraction.intent === 'question' &&
    selectedServices.length === 0 &&
    ambiguousServices.length === 0 &&
    !selectedDate &&
    !selectedTime
  ) {
    return sendHandoffResponse(cleanText || 'Unanswerable question', { preserveDraft: true });
  }

  // Step 1: Service Menu / Carousels or 3-Button Home on totally blank/unmatched starter message
  if (selectedServices.length === 0) {
    const tappedLegacyCardTextOnly =
      !cleanPayload &&
      normalizeArabicText(cleanText).includes('اختار') &&
      cleanText.toLowerCase().includes('select');
    if (tappedLegacyCardTextOnly && convo.state === 'awaiting_service') {
      const nudge =
        lang === 'ar'
          ? 'من فضلك اكتب رقم الخدمة (مثل: 1) أو اسمها للمتابعة، أو اكتب "القائمة" للعودة للبداية:'
          : 'Please reply with the service number (e.g. 1) or name to continue, or type "main menu":';
      await saveTurnReply(db, convo.id, {
        state: 'awaiting_service',
        draftServiceId: '',
        draftDate: selectedDate,
        draftTime: '',
        handoffPaused: 0,
        lastMessageAt: nowIso,
        senderName,
        senderUsername,
        lastMessageText: effectiveInboundDisplay.slice(0, 400),
        inboundMessageId: inboundMsgId,
        replyText: nudge,
        preferredLang: lang,
        menuPage: convo.menu_page ?? 0,
      });
      return wrapOutcome({ action: 'replied', extraction, replyText: nudge, replyMessages: [nudge] });
    }

    const hasAnyCatalogRequest =
      priceOrMenuInquiry ||
      isNextPageCmd ||
      ambiguousServices.length > 0 ||
      Boolean(selectedDate) ||
      Boolean(selectedTime) ||
      (convo.state === 'awaiting_service' &&
        (isAffirmativeConfirmation(cleanText) ||
          extraction.intent === 'book' ||
          extraction.intent === 'availability'));
    if (!hasAnyCatalogRequest) {
      return sendGreetingMenuResponse();
    }

    const entriesToShow =
      ambiguousServices.length > 0
        ? ambiguousServices.map((service) => ({
            index1Based: activeServices.findIndex((s) => s.id === service.id) + 1 || 1,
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
    const carousels = buildServiceCarouselMessages({
      provider,
      entries: entriesToShow,
      origin: input.origin,
      lang,
      customGreeting: storeTemplates.greeting,
      clientName: senderName,
      extraNotes: notes,
      menuMode,
      page: requestedPage,
      igBookingToken,
      channel: effectiveChannel,
    });

    await saveTurnReply(db, convo.id, {
      state: 'awaiting_service',
      draftServiceId: '',
      draftDate: selectedDate,
      draftTime: '',
      handoffPaused: 0,
      lastMessageAt: nowIso,
      senderName,
      senderUsername,
      lastMessageText: effectiveInboundDisplay.slice(0, 400),
      inboundMessageId: inboundMsgId,
      replyText: carousels.joinedFallbackText,
      preferredLang: lang,
      menuPage: carousels.currentPage,
      greetingSentAt: nowIso,
      followupDueAt: computeFollowupDueAt(nowIso, provider.greetingFollowupMinutes),
    });

    return wrapOutcome({
      action: 'replied',
      extraction,
      replyText: carousels.joinedFallbackText,
      replyMessages: carousels.replyMessages,
      structuredReplies: carousels.structuredReplies,
    });
  }

  const serializedServiceIds = serializeServiceIds(selectedServices);
  const combinedTitleSummary = selectedServices.map((s) => s.title).join(' + ');
  const primaryService = selectedServices[0];

  // Step 2: Prompt open dates if date is missing (or client tapped Prev/Next dates page)
  if (!selectedDate || payloadDatePage !== null) {
    return promptDateSelectionForServices(
      selectedServices,
      currentFlowMode,
      convo.draft_cancel_booking_ids || '',
      turnClientName,
      turnClientPhone,
      undefined,
      payloadDatePage ?? 0,
    );
  }

  if (selectedDate < nowCairoDate) {
    const isWaPast = effectiveChannel === 'whatsapp';
    const nextDates = isWaPast
      ? nextOpenWorkingDates(provider, nowCairoDate, 10, 90)
      : nextOpenWorkingDates(provider, nowCairoDate, 30, 90);
    const dateWin = isWaPast
      ? { items: nextDates, page: 0, totalPages: 1, hasPrev: false, hasNext: false }
      : computePaginatedWindow(nextDates, 0);
    const nextDatesBlock = formatOpenDatesList(dateWin.items, lang);
    const ddMmHint = isWaPast
      ? lang === 'ar'
        ? '\n\n📅 إذا أردت يوماً أبعد من القائمة، اكتب التاريخ بصيغة DD/MM (مثال: 25/01).'
        : '\n\n📅 Need a date beyond these 10 days? Reply with DD/MM (e.g. 25/01).'
      : '';
    const replyText =
      lang === 'ar'
        ? `من فضلك اختر تاريخ اليوم أو يوم قادم. الأيام المتاحة في\n${provider.name}\n${nextDatesBlock}${ddMmHint}`
        : `Please pick today or a future date. Upcoming open days at ${provider.name}:\n${nextDatesBlock}${ddMmHint}`;
    await saveTurnReply(db, convo.id, {
      state: 'awaiting_date',
      draftServiceId: serializedServiceIds,
      draftDate: '',
      draftTime: '',
      handoffPaused: 0,
      lastMessageAt: nowIso,
      senderName,
      senderUsername,
      lastMessageText: effectiveInboundDisplay.slice(0, 400),
      inboundMessageId: inboundMsgId,
      replyText,
      preferredLang: lang,
      menuPage: 0,
      draftClientName: turnClientName,
      draftClientPhone: turnClientPhone,
      draftFlowMode: currentFlowMode,
      draftCancelBookingIds: convo.draft_cancel_booking_ids || '',
    });
    return wrapOutcome({
      action: 'replied',
      extraction,
      replyText,
      structuredReplies: [
        {
          text: replyText,
          quickReplies: isWaPast
            ? buildWhatsAppDateQuickReplies(nextDates, lang)
            : buildDateQuickReplies(nextDates, lang, 0),
        },
      ],
    });
  }

  // Step 3: Live D1 availability lookup & slots
  const rescheduleTargetId =
    currentFlowMode === 'reschedule' ? (convo.draft_cancel_booking_ids || '').split(',')[0] || '' : '';

  const quote = computeMultiServiceQuote(provider, selectedServices);
  const [publicStaff, bookingsRes] = await Promise.all([
    loadPublicStaffForProvider(db, provider.id),
    db
      .prepare(
        "SELECT id, start_time, end_time, booking_status, staff_member_id FROM bookings WHERE provider_id = ? AND booking_date = ? AND booking_status != 'cancelled'",
      )
      .bind(provider.id, selectedDate)
      .all<Pick<BookingRow, 'id' | 'start_time' | 'end_time' | 'booking_status' | 'staff_member_id'>>(),
  ]);
  const eligibleStaff = getEligibleStaffForServices(publicStaff, selectedServices);
  const existingBookings = (bookingsRes.results ?? [])
    .filter((b) => !rescheduleTargetId || b.id !== rescheduleTargetId)
    .map((b) => ({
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
    const nextDates = nextOpenWorkingDates(provider, addDaysYmd(selectedDate, 1), 3);
    const nextDatesBlock = formatOpenDatesList(nextDates, lang);
    const replyText =
      lang === 'ar'
        ? `للأسف مفيش مواعيد فاضية لـ\n${combinedTitleSummary}\nيوم ${selectedDate}\nجرّب يوم تاني متاح\n${nextDatesBlock}`
        : `No slots are free for ${combinedTitleSummary} on ${selectedDate}. Try another open day:\n${nextDatesBlock}`;
    await saveTurnReply(db, convo.id, {
      state: 'awaiting_date',
      draftServiceId: serializedServiceIds,
      draftDate: '',
      draftTime: '',
      handoffPaused: 0,
      lastMessageAt: nowIso,
      senderName,
      senderUsername,
      lastMessageText: effectiveInboundDisplay.slice(0, 400),
      inboundMessageId: inboundMsgId,
      replyText,
      preferredLang: lang,
      draftClientName: turnClientName,
      draftClientPhone: turnClientPhone,
      draftFlowMode: currentFlowMode,
      draftCancelBookingIds: convo.draft_cancel_booking_ids || '',
    });
    return wrapOutcome({
      action: 'replied',
      extraction,
      replyText,
      structuredReplies: [{ text: replyText, quickReplies: buildDateQuickReplies(nextDates, lang) }],
    });
  }

  const chosenSlot = selectedTime && payloadTimePage === null ? openSlots.find((s) => s.startTime === selectedTime) : undefined;
  if (!selectedTime || !chosenSlot || payloadTimePage !== null) {
    const isWa = effectiveChannel === 'whatsapp';
    const waBatch1 = openSlots.slice(0, 10);
    const waBatch2 = openSlots.slice(10, 20);
    const timeWin = isWa
      ? { items: waBatch1, page: 0, totalPages: waBatch2.length > 0 ? 2 : 1, hasPrev: false, hasNext: false }
      : computePaginatedWindow(openSlots, payloadTimePage ?? 0);
    const baseTimesList = formatDmSlotsBlock(
      isWa ? openSlots.slice(0, 20).map((s) => s.startTime) : timeWin.items.map((s) => s.startTime),
    );
    const slotPageSuffix = isWa
      ? ''
      : timeWin.totalPages > 1
        ? lang === 'ar'
          ? `\n(صفحة ${timeWin.page + 1}/${timeWin.totalPages} — ${openSlots.length} موعد متاح)`
          : `\n(Page ${timeWin.page + 1}/${timeWin.totalPages} · ${openSlots.length} open slots)`
        : '';
    const timesList = `${baseTimesList}${slotPageSuffix}`;
    const summary = summarizeServicesOption(provider, selectedServices, lang);
    const totalStr = formatDmTotalPrice(quote.totalPrice, quote.currency as CurrencyCode, lang);
    const replyText =
      selectedTime && payloadTimePage === null
        ? lang === 'ar'
          ? `الساعة ${selectedTime} مش متاحة يوم\n${selectedDate}\nالمواعيد الفاضية لـ\n${combinedTitleSummary}\n${timesList}\nتحب أي موعد؟`
          : `${selectedTime} isn't free on ${selectedDate}. Open times for ${combinedTitleSummary}:\n${timesList}\nWhich time works best for you?`
        : renderDmTemplateSafely({
            key: 'ask_time',
            lang,
            customBody: storeTemplates.ask_time,
            values: {
              client_name: turnClientName || senderName,
              store_name: provider.name,
              service_name: summary,
              date: selectedDate,
              slots_list: timesList,
              total: totalStr,
            },
          });

    await saveTurnReply(db, convo.id, {
      state: 'awaiting_time',
      draftServiceId: serializedServiceIds,
      draftDate: selectedDate,
      draftTime: '',
      handoffPaused: 0,
      lastMessageAt: nowIso,
      senderName,
      senderUsername,
      lastMessageText: effectiveInboundDisplay.slice(0, 400),
      inboundMessageId: inboundMsgId,
      replyText,
      preferredLang: lang,
      menuPage: timeWin.page,
      draftClientName: turnClientName,
      draftClientPhone: turnClientPhone,
      draftFlowMode: currentFlowMode,
      draftCancelBookingIds: convo.draft_cancel_booking_ids || '',
    });

    const structuredReplies: DmStructuredReply[] = isWa
      ? [
          {
            text: replyText,
            quickReplies: formatSlotChipSlice(waBatch1, lang),
            ...(waBatch2.length > 0 ? { listButtonTitle: lang === 'ar' ? 'المواعيد (١)' : 'Times (1)' } : {}),
          },
          ...(waBatch2.length > 0
            ? [
                {
                  text: lang === 'ar' ? '🕒 مواعيد إضافية متاحة لنفس اليوم:' : '🕒 More available times for this day:',
                  quickReplies: formatSlotChipSlice(waBatch2, lang),
                  listButtonTitle: lang === 'ar' ? 'المواعيد (٢)' : 'Times (2)',
                },
              ]
            : []),
        ]
      : [{ text: replyText, quickReplies: buildSlotQuickReplies(openSlots, lang, timeWin.page) }];

    return wrapOutcome({
      action: 'replied',
      extraction,
      replyText,
      structuredReplies,
    });
  }

  // Step 3.5: Always collect Full Name & Mobile Number before confirming a new Instagram booking
  if (currentFlowMode === 'book') {
    if (!turnClientName) {
      const askNameText =
        lang === 'ar'
          ? `تم اختيار الموعد:\n${combinedTitleSummary}\n${formatDmWeekdayDateLabel(selectedDate, 'ar', true)}\n${formatDmBookingTimeLabel(chosenSlot.startTime, chosenSlot.endTime, 'ar')}\n\nعشان نثبت الحجز، من فضلك اكتب اسمك الكامل:`
          : `Selected:\n${combinedTitleSummary}\n${formatDmWeekdayDateLabel(selectedDate, 'en', true)} · ${formatDmBookingTimeLabel(chosenSlot.startTime, chosenSlot.endTime, 'en')}\n\nTo register your booking, please reply with your full name:`;
      const nameCandidate = sanitizeClientNameInput(senderName);
      const quickReplies: DmQuickReplyChip[] | undefined =
        nameCandidate.valid && !senderName.startsWith('@')
          ? [
              {
                title: sanitizeButtonTitle(nameCandidate.name),
                payload: `${NAME_PAYLOAD_PREFIX}${nameCandidate.name}`,
              },
            ]
          : undefined;
      await saveTurnReply(db, convo.id, {
        state: 'awaiting_name',
        draftServiceId: serializedServiceIds,
        draftDate: selectedDate,
        draftTime: chosenSlot.startTime,
        handoffPaused: 0,
        lastMessageAt: nowIso,
        senderName,
        senderUsername,
        lastMessageText: effectiveInboundDisplay.slice(0, 400),
        inboundMessageId: inboundMsgId,
        replyText: askNameText,
        preferredLang: lang,
        draftClientName: '',
        draftClientPhone: '',
        draftFlowMode: 'book',
        draftCancelBookingIds: '',
      });
      return wrapOutcome({
        action: 'replied',
        extraction,
        replyText: askNameText,
        replyMessages: [askNameText],
        structuredReplies: quickReplies ? [{ text: askNameText, quickReplies }] : undefined,
      });
    }

    if (!turnClientPhone) {
      const askPhoneText =
        lang === 'ar'
          ? `ممتاز يا ${turnClientName}! من فضلك ابعت رقم الموبايل أو الواتساب للتواصل وتأكيد الحجز:`
          : `Thanks ${turnClientName}! Please enter your mobile or WhatsApp number for your booking:`;
      const phoneQuickReplies = buildWhatsAppPhoneQuickReply(effectiveChannel, senderPhoneHint);
      await saveTurnReply(db, convo.id, {
        state: 'awaiting_phone',
        draftServiceId: serializedServiceIds,
        draftDate: selectedDate,
        draftTime: chosenSlot.startTime,
        handoffPaused: 0,
        lastMessageAt: nowIso,
        senderName,
        senderUsername,
        lastMessageText: effectiveInboundDisplay.slice(0, 400),
        inboundMessageId: inboundMsgId,
        replyText: askPhoneText,
        preferredLang: lang,
        draftClientName: turnClientName,
        draftClientPhone: '',
        draftFlowMode: 'book',
        draftCancelBookingIds: '',
      });
      return wrapOutcome({
        action: 'replied',
        extraction,
        replyText: askPhoneText,
        replyMessages: [askPhoneText],
        ...(phoneQuickReplies ? { structuredReplies: [{ text: askPhoneText, quickReplies: phoneQuickReplies }] } : {}),
      });
    }
  }

  // Step 4: Strict Active Draft Confirmation Lock (Receipt-gated when requireDepositReceipt is enabled)
  const paymentHandlesLine = formatPaymentHandlesLine(provider, lang);
  const totalFormatted = formatDmTotalPrice(quote.totalPrice, quote.currency as CurrencyCode, lang);
  const depositFormatted = formatDepositTokenValue(provider, quote, lang);
  const depositRequiredFlag =
    currentFlowMode === 'book' &&
    (quote.depositRequired > 0 || Boolean(provider.requireDepositReceipt && quote.totalPrice > 0));
  const requiresDepositReceiptToConfirm =
    currentFlowMode === 'book' &&
    Boolean(provider.requireDepositReceipt) &&
    (quote.depositRequired > 0 || quote.totalPrice > 0);

  const matchesActiveDraft = requiresDepositReceiptToConfirm
    ? convo.state === 'awaiting_deposit_receipt' &&
      prevServiceId === serializedServiceIds &&
      prevDate === selectedDate &&
      prevTime === chosenSlot.startTime &&
      !draftChangedThisTurn
    : convo.state === 'awaiting_confirm' &&
      prevServiceId === serializedServiceIds &&
      prevDate === selectedDate &&
      prevTime === chosenSlot.startTime &&
      !draftChangedThisTurn;

  const isExplicitConfirm =
    payloadConfirmYes ||
    isAffirmativeConfirmation(cleanText) ||
    (extraction.intent === 'confirm' && !isRejectionOrCancel(cleanText));

  const isConfirmedTurn = requiresDepositReceiptToConfirm
    ? matchesActiveDraft && hasImageAttachment
    : matchesActiveDraft && isExplicitConfirm;

  const timeRange = formatDmBookingTimeLabel(chosenSlot.startTime, chosenSlot.endTime, lang);
  const displayClientName = turnClientName || senderName;

  if (!isConfirmedTurn) {
    if (requiresDepositReceiptToConfirm) {
      const contactSummaryLine =
        turnClientName || turnClientPhone
          ? lang === 'ar'
            ? `الاسم\n${displayClientName}\nرقم الموبايل\n${turnClientPhone}`
            : `Client: ${displayClientName}\nPhone: ${turnClientPhone}`
          : '';
      const receiptReminderLine = matchesActiveDraft
        ? lang === 'ar'
          ? '⚠️ مطلوب إرسال صورة إيصال تحويل العربون لتأكيد الحجز وإضافته للجدول — لم تصل أي صورة بعد:'
          : '⚠️ A deposit transfer receipt photo is required to confirm and add this booking to the schedule — no image has been attached yet:'
        : '';

      const bookingDetailsBlock =
        lang === 'ar'
          ? [
              `ملخص الحجز (${provider.name}):`,
              `${selectedServices.length > 1 ? 'الخدمات' : 'الخدمة'}: ${combinedTitleSummary}`,
              `التاريخ: ${formatYmdWithWeekday(selectedDate, lang)}`,
              `الوقت: ${timeRange}`,
              totalFormatted ? `الإجمالي: ${totalFormatted}` : '',
            ]
              .filter(Boolean)
              .join('\n')
          : [
              `Booking summary (${provider.name}):`,
              `${selectedServices.length > 1 ? 'Services' : 'Service'}: ${combinedTitleSummary}`,
              `Date: ${formatYmdWithWeekday(selectedDate, lang)}`,
              `Time: ${timeRange}`,
              totalFormatted ? `Total: ${totalFormatted}` : '',
            ]
              .filter(Boolean)
              .join('\n');

      const depositRequirementBlock =
        lang === 'ar'
          ? [
              depositFormatted ? `العربون المطلوب لتأكيد الموعد: ${depositFormatted}` : '',
              paymentHandlesLine ? `بيانات التحويل:\n${paymentHandlesLine}` : '',
              '📸 ابعت صورة إيصال التحويل هنا لتأكيد الحجز وإضافته في جدول المواعيد فوراً.',
            ]
              .filter(Boolean)
              .join('\n')
          : [
              depositFormatted ? `Deposit required to confirm: ${depositFormatted}` : '',
              paymentHandlesLine ? `Payment details:\n${paymentHandlesLine}` : '',
              '📸 Send your transfer receipt photo here to confirm and add your appointment to the schedule.',
            ]
              .filter(Boolean)
              .join('\n');

      const replyText = [receiptReminderLine, contactSummaryLine, bookingDetailsBlock, depositRequirementBlock]
        .filter(Boolean)
        .join('\n\n');

      const cancelOnlyButtons: DmInteractiveButton[] = [
        {
          type: 'postback',
          title: sanitizeButtonTitle(useArabicButtons ? 'إلغاء' : 'Cancel'),
          payload: CONFIRM_PAYLOAD_NO,
        },
      ];

      await saveTurnReply(db, convo.id, {
        state: 'awaiting_deposit_receipt',
        draftServiceId: serializedServiceIds,
        draftDate: selectedDate,
        draftTime: chosenSlot.startTime,
        handoffPaused: 0,
        lastMessageAt: nowIso,
        senderName,
        senderUsername,
        lastMessageText: effectiveInboundDisplay.slice(0, 400),
        inboundMessageId: inboundMsgId,
        replyText,
        preferredLang: lang,
        draftClientName: turnClientName,
        draftClientPhone: turnClientPhone,
        draftFlowMode: currentFlowMode,
        draftCancelBookingIds: convo.draft_cancel_booking_ids || '',
      });

      return wrapOutcome({
        action: 'replied',
        extraction,
        replyText,
        replyMessages: [replyText],
        structuredReplies: [
          replyText.length <= 640
            ? { text: replyText, buttons: cancelOnlyButtons }
            : {
                text: replyText,
                quickReplies: cancelOnlyButtons.map((b) => ({
                  title: b.title,
                  payload: b.payload || CONFIRM_PAYLOAD_NO,
                })),
              },
        ],
      });
    }

    const baseConfirmText = renderDmTemplateSafely({
      key: 'confirm_booking',
      lang,
      customBody: storeTemplates.confirm_booking,
      values: {
        client_name: displayClientName,
        store_name: provider.name,
        service_name: combinedTitleSummary,
        date: selectedDate,
        time: timeRange,
        total: totalFormatted,
        deposit_amount: depositFormatted,
        payment_handles: paymentHandlesLine,
      },
      enforceDepositFact: depositRequiredFlag,
      hasPaymentHandles: Boolean(paymentHandlesLine),
    });

    const contactSummaryLine =
      currentFlowMode === 'book' && (turnClientName || turnClientPhone)
        ? lang === 'ar'
          ? `الاسم\n${displayClientName}\nرقم الموبايل\n${turnClientPhone}`
          : `Client: ${displayClientName}\nPhone: ${turnClientPhone}`
        : currentFlowMode === 'reschedule'
          ? lang === 'ar'
            ? `تعديل الموعد للحجز الحالي:`
            : `Confirm new date & time for your existing booking:`
          : '';

    const replyText = [contactSummaryLine, baseConfirmText].filter(Boolean).join('\n\n');
    const confirmButtons: DmInteractiveButton[] = [
      {
        type: 'postback',
        title: sanitizeButtonTitle(useArabicButtons ? 'تأكيد الحجز' : 'Confirm booking'),
        payload: CONFIRM_PAYLOAD_YES,
      },
      {
        type: 'postback',
        title: sanitizeButtonTitle(useArabicButtons ? 'إلغاء' : 'Cancel'),
        payload: CONFIRM_PAYLOAD_NO,
      },
    ];

    await saveTurnReply(db, convo.id, {
      state: 'awaiting_confirm',
      draftServiceId: serializedServiceIds,
      draftDate: selectedDate,
      draftTime: chosenSlot.startTime,
      handoffPaused: 0,
      lastMessageAt: nowIso,
      senderName,
      senderUsername,
      lastMessageText: effectiveInboundDisplay.slice(0, 400),
      inboundMessageId: inboundMsgId,
      replyText,
      preferredLang: lang,
      draftClientName: turnClientName,
      draftClientPhone: turnClientPhone,
      draftFlowMode: currentFlowMode,
      draftCancelBookingIds: convo.draft_cancel_booking_ids || '',
    });

    return wrapOutcome({
      action: 'replied',
      extraction,
      replyText,
      replyMessages: [replyText],
      structuredReplies: [
        replyText.length <= 640
          ? { text: replyText, buttons: confirmButtons }
          : {
              text: replyText,
              quickReplies: confirmButtons.map((b) => ({
                title: b.title,
                payload: b.payload || CONFIRM_PAYLOAD_YES,
              })),
            },
      ],
    });
  }

  // Allocate optimal staff
  let assignedStaffId = '';
  let assignedStaffName = '';
  if (eligibleStaff.length > 0) {
    const weekMin = addDaysYmd(selectedDate, -3);
    const weekMax = addDaysYmd(selectedDate, 3);
    const weekRes = await db
      .prepare(
        "SELECT id, staff_member_id, booking_date, start_time, end_time, booking_status FROM bookings WHERE provider_id = ? AND booking_date >= ? AND booking_date <= ? AND booking_status != 'cancelled'",
      )
      .bind(provider.id, weekMin, weekMax)
      .all<
        Pick<BookingRow, 'id' | 'staff_member_id' | 'booking_date' | 'start_time' | 'end_time' | 'booking_status'>
      >();
    const filteredWeekRows = (weekRes.results ?? []).filter(
      (b) => !rescheduleTargetId || b.id !== rescheduleTargetId,
    );
    const winner = pickOptimalStaffMember({
      eligibleStaff,
      startTime: chosenSlot.startTime,
      endTime: chosenSlot.endTime,
      bufferMinutes: quote.combinedBufferMinutes,
      dayBookings: existingBookings,
      rollingStats: computeStaffWorkloads(filteredWeekRows, selectedDate),
    });
    if (!winner) {
      const altTimes = openSlots.slice(0, 5).map((s) => s.startTime).join(', ');
      const replyText =
        lang === 'ar'
          ? `للأسف الساعة ${chosenSlot.startTime} اتأخدت لسه حالاً. المواعيد المتاحة يوم ${selectedDate}: ${altTimes}.`
          : `That ${chosenSlot.startTime} slot was just taken. Open times on ${selectedDate}: ${altTimes}.`;
      await saveTurnReply(db, convo.id, {
        state: 'awaiting_time',
        draftServiceId: serializedServiceIds,
        draftDate: selectedDate,
        draftTime: '',
        handoffPaused: 0,
        lastMessageAt: nowIso,
        senderName,
        senderUsername,
        lastMessageText: effectiveInboundDisplay.slice(0, 400),
        inboundMessageId: inboundMsgId,
        replyText,
        preferredLang: lang,
        draftClientName: turnClientName,
        draftClientPhone: turnClientPhone,
        draftFlowMode: currentFlowMode,
        draftCancelBookingIds: convo.draft_cancel_booking_ids || '',
      });
      return wrapOutcome({ action: 'replied', extraction, replyText });
    }
    assignedStaffId = winner.id;
    assignedStaffName = winner.displayName;
  }

  // Branch A: Reschedule existing booking in D1
  if (currentFlowMode === 'reschedule' && rescheduleTargetId) {
    const existingBk = await db
      .prepare('SELECT * FROM bookings WHERE id = ? AND provider_id = ? LIMIT 1')
      .bind(rescheduleTargetId, provider.id)
      .first<BookingRow>();
    if (existingBk) {
      await db
        .prepare(
          `UPDATE bookings SET
            service_id = ?, service_ids = ?, service_summary = ?,
            booking_date = ?, start_time = ?, end_time = ?,
            staff_member_id = ?, staff_member_name = ?, staff_assignment_mode = 'auto',
            booking_status = CASE WHEN booking_status = 'cancelled' THEN 'pending' ELSE booking_status END
           WHERE id = ? AND provider_id = ?`,
        )
        .bind(
          primaryService.id,
          serializedServiceIds,
          quote.titlesSummary,
          selectedDate,
          chosenSlot.startTime,
          chosenSlot.endTime,
          assignedStaffId,
          assignedStaffName,
          existingBk.id,
          provider.id,
        )
        .run();

      const passUrl = `${input.origin.replace(/\/+$/, '')}/check-in/${existingBk.qr_token}`;
      const specialistLine = assignedStaffName
        ? lang === 'ar'
          ? `\nالأخصائية\n${assignedStaffName}`
          : `\nSpecialist: ${assignedStaffName}`
        : '';
      const isWaAlreadyConfirmed =
        effectiveChannel === 'whatsapp' &&
        (existingBk.booking_status === 'confirmed' || existingBk.booking_status === 'checked_in');
      const qrBtnTitle = sanitizeButtonTitle(
        buttonTemplates.btn_open_qr?.trim() || DM_TEMPLATE_SPECS.btn_open_qr.defaults[buttonLang],
      );
      const mapsBtnTitle = sanitizeButtonTitle(
        buttonTemplates.btn_open_location?.trim() ||
          DM_TEMPLATE_SPECS.btn_open_location.defaults[buttonLang],
      );
      const reschedMaps = resolveBookingGoogleMapsInfo(existingBk, provider);
      const replyText =
        lang === 'ar'
          ? `تم تعديل موعد حجزك بنجاح ✅\n${combinedTitleSummary}\n${formatDmWeekdayDateLabel(selectedDate, 'ar', true)}\n${timeRange}${specialistLine}${isWaAlreadyConfirmed ? '' : `\nبطاقة الدخول (QR)\n${passUrl}`}`
          : `Your booking has been rescheduled ✅\n${combinedTitleSummary}\n${formatDmWeekdayDateLabel(selectedDate, 'en', true)} · ${timeRange}${specialistLine}${isWaAlreadyConfirmed ? '' : `\nCheck-in pass: ${passUrl}`}`;

      await saveTurnReply(db, convo.id, {
        state: 'booked',
        draftServiceId: '',
        draftDate: '',
        draftTime: '',
        handoffPaused: 0,
        lastMessageAt: nowIso,
        senderName,
        senderUsername,
        lastMessageText: effectiveInboundDisplay.slice(0, 400),
        inboundMessageId: inboundMsgId,
        replyText,
        preferredLang: lang,
        lastBookingId: existingBk.id,
        draftClientName: '',
        draftClientPhone: '',
        draftFlowMode: 'book',
        draftCancelBookingIds: '',
      });
      await bumpSyncVersion(db, provider.id);

      return wrapOutcome({
        action: 'booked',
        bookingId: existingBk.id,
        qrToken: existingBk.qr_token,
        extraction,
        replyText,
        ...(isWaAlreadyConfirmed
          ? {
              structuredReplies: [
                {
                  text: sliceSafeUnicode(replyText, 640),
                  fallbackText: sliceSafeUnicode(
                    `${replyText}\n🎟️ ${passUrl}${reschedMaps.mapsUrl ? `\n📍 ${reschedMaps.mapsUrl}` : ''}`,
                    900,
                  ),
                  buttons: [
                    {
                      type: 'url',
                      title: qrBtnTitle,
                      url: passUrl,
                    },
                    ...(reschedMaps.mapsUrl
                      ? [
                          {
                            type: 'url' as const,
                            title: mapsBtnTitle,
                            url: reschedMaps.mapsUrl,
                            waFollowBody:
                              lang === 'ar'
                                ? `📍 موقع الموعد${reschedMaps.locationLabel ? ` — ${reschedMaps.locationLabel}` : ''}:`
                                : `📍 Studio location${reschedMaps.locationLabel ? ` — ${reschedMaps.locationLabel}` : ''}:`,
                          },
                        ]
                      : []),
                  ],
                },
              ],
            }
          : {}),
      });
    }
  }

  // Branch B: Process receipt attachment when required (or optionally provided), then insert booking
  const finalClientName = (
    turnClientName ||
    input.senderName.trim() ||
    (input.senderUsername ? `@${input.senderUsername.replace(/^@+/, '')}` : 'Instagram Client')
  ).slice(0, 80);
  const igUsernameClean = input.senderUsername.replace(/^@+/, '').slice(0, 64);
  const igTag = igUsernameClean ? `ig:@${igUsernameClean}` : `ig:${input.senderId}`;
  const finalClientPhone = (turnClientPhone || igTag).slice(0, 64);
  const notes = `Booked via Instagram DM (${igTag})`;

  let finalReceiptUrl = '';
  let finalDepositStatus = 'unpaid';

  if (requiresDepositReceiptToConfirm || hasImageAttachment) {
    if (!hasImageAttachment && requiresDepositReceiptToConfirm) {
      const missingText =
        lang === 'ar'
          ? '⚠️ مطلوب إرسال صورة إيصال تحويل العربون لتأكيد الحجز وإضافته للجدول.'
          : '⚠️ A transfer receipt photo is required to confirm and add your booking to the schedule.';
      await saveTurnReply(db, convo.id, {
        state: 'awaiting_deposit_receipt',
        draftServiceId: serializedServiceIds,
        draftDate: selectedDate,
        draftTime: chosenSlot.startTime,
        handoffPaused: 0,
        lastMessageAt: nowIso,
        senderName,
        senderUsername,
        lastMessageText: effectiveInboundDisplay.slice(0, 400),
        inboundMessageId: inboundMsgId,
        replyText: missingText,
        preferredLang: lang,
        draftClientName: turnClientName,
        draftClientPhone: turnClientPhone,
        draftFlowMode: currentFlowMode,
        draftCancelBookingIds: convo.draft_cancel_booking_ids || '',
      });
      return wrapOutcome({ action: 'replied', extraction, replyText: missingText, replyMessages: [missingText] });
    }

    const receiptRes = await processDmReceiptAttachment({
      db,
      ai,
      provider,
      channel: effectiveChannel,
      attachmentUrl: cleanAttachmentUrl,
      nowIso,
      lang,
      totalPrice: quote.totalPrice,
      depositRequired: quote.depositRequired,
      currency: quote.currency as CurrencyCode,
      serviceSummary: quote.titlesSummary,
      clientName: finalClientName,
      clientWhatsapp: finalClientPhone,
      bookingDate: selectedDate,
      startTime: chosenSlot.startTime,
      endTime: chosenSlot.endTime,
      aiOptions,
    });

    if (!receiptRes.ok) {
      const cancelOnlyButtons: DmInteractiveButton[] = [
        {
          type: 'postback',
          title: sanitizeButtonTitle(useArabicButtons ? 'إلغاء' : 'Cancel'),
          payload: CONFIRM_PAYLOAD_NO,
        },
      ];
      await saveTurnReply(db, convo.id, {
        state: 'awaiting_deposit_receipt',
        draftServiceId: serializedServiceIds,
        draftDate: selectedDate,
        draftTime: chosenSlot.startTime,
        handoffPaused: 0,
        lastMessageAt: nowIso,
        senderName,
        senderUsername,
        lastMessageText: effectiveInboundDisplay.slice(0, 400),
        inboundMessageId: inboundMsgId,
        replyText: receiptRes.replyText,
        preferredLang: lang,
        draftClientName: turnClientName,
        draftClientPhone: turnClientPhone,
        draftFlowMode: currentFlowMode,
        draftCancelBookingIds: convo.draft_cancel_booking_ids || '',
      });
      return wrapOutcome({
        action: 'replied',
        extraction,
        replyText: receiptRes.replyText,
        replyMessages: [receiptRes.replyText],
        structuredReplies: [{ text: receiptRes.replyText, buttons: cancelOnlyButtons }],
      });
    }

    finalReceiptUrl = receiptRes.mediaUrl;
    finalDepositStatus = 'pending_review';
  }

  const bookingId = `bk_${crypto.randomUUID().replace(/-/g, '')}`;
  const qrToken = `qr_${crypto.randomUUID().replace(/-/g, '')}`;

  await db
    .prepare(
      `INSERT INTO bookings (
        id, provider_id, clerk_user_id, client_email, service_id, service_ids, service_summary,
        client_name, client_whatsapp, booking_date, start_time, end_time,
        location_mode, client_address, total_price, deposit_required, currency,
        receipt_url, deposit_status, booking_status, qr_token, qr_status, notes,
        staff_member_id, staff_member_name, staff_assignment_mode, ig_sender_id, ig_username, created_at
      ) VALUES (?, ?, NULL, '', ?, ?, ?, ?, ?, ?, ?, ?, 'studio', '', ?, ?, ?, ?, ?, 'pending', ?, 'active', ?, ?, ?, 'auto', ?, ?, ?)`,
    )
    .bind(
      bookingId,
      provider.id,
      primaryService.id,
      serializedServiceIds,
      quote.titlesSummary,
      finalClientName,
      finalClientPhone,
      selectedDate,
      chosenSlot.startTime,
      chosenSlot.endTime,
      quote.totalPrice,
      quote.depositRequired,
      quote.currency,
      finalReceiptUrl,
      finalDepositStatus,
      qrToken,
      notes,
      assignedStaffId,
      assignedStaffName,
      input.senderId,
      igUsernameClean,
      nowIso,
    )
    .run();

  const passUrl = `${input.origin}/check-in/${qrToken}`;
  const specialistLine = assignedStaffName
    ? lang === 'ar'
      ? `الأخصائية\n${assignedStaffName}`
      : `Specialist: ${assignedStaffName}`
    : '';
  const hasUploadedReceipt = Boolean(finalReceiptUrl);

  let replyText = '';
  if (effectiveChannel === 'whatsapp') {
    const submittedCore = renderDmTemplateSafely({
      key: 'booking_submitted_dm',
      lang,
      customBody: storeTemplates.booking_submitted_dm,
      values: {
        client_name: finalClientName,
        store_name: provider.name,
        service_name: combinedTitleSummary,
        date: formatDmWeekdayDateLabel(selectedDate, lang),
        time: timeRange,
      },
    });
    const receiptNote = hasUploadedReceipt
      ? lang === 'ar'
        ? `✅ تم استلام صورة إيصال الدفع (${depositFormatted || totalFormatted}) وإضافة حجزك إلى جدول المواعيد (قيد مراجعة الإدارة).`
        : `✅ Payment receipt received (${depositFormatted || totalFormatted}) and your appointment has been added to the schedule (pending review).`
      : '';
    replyText = [submittedCore, specialistLine, receiptNote].filter(Boolean).join('\n');
  } else {
    const bookedCore = renderDmTemplateSafely({
      key: 'booked_confirmation',
      lang,
      customBody: storeTemplates.booked_confirmation,
      values: {
        client_name: finalClientName,
        store_name: provider.name,
        service_name: combinedTitleSummary,
        date: selectedDate,
        time: timeRange,
        total: totalFormatted,
        deposit_amount: depositFormatted,
        payment_handles: paymentHandlesLine,
        check_in_url: passUrl,
      },
      enforceDepositFact: !hasUploadedReceipt && depositRequiredFlag && !storeTemplates.deposit_instructions,
      hasPaymentHandles: Boolean(paymentHandlesLine),
    });

    const receiptAttachedLine = hasUploadedReceipt
      ? lang === 'ar'
        ? `✅ تم استلام صورة إيصال الدفع (${depositFormatted || totalFormatted}) وإضافة حجزك إلى جدول المواعيد (قيد مراجعة الإدارة).`
        : `✅ Payment receipt received (${depositFormatted || totalFormatted}) and your appointment has been added to the schedule (pending review).`
      : '';

    const depositBlock =
      !hasUploadedReceipt && depositRequiredFlag
        ? renderDmTemplateSafely({
            key: 'deposit_instructions',
            lang,
            customBody: storeTemplates.deposit_instructions,
            values: {
              client_name: finalClientName,
              store_name: provider.name,
              service_name: combinedTitleSummary,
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

    const replyParts = [bookedCore, specialistLine, receiptAttachedLine];
    if (depositBlock) {
      const hasCustomBookedDeposit = Boolean(
        storeTemplates.booked_confirmation?.includes('{deposit_amount}') && !storeTemplates.deposit_instructions,
      );
      if (!hasCustomBookedDeposit) {
        replyParts.push(depositBlock);
      }
    }
    replyText = replyParts.filter(Boolean).join('\n');
  }

  await saveTurnReply(db, convo.id, {
    state: 'booked',
    draftServiceId: '',
    draftDate: '',
    draftTime: '',
    handoffPaused: 0,
    lastMessageAt: nowIso,
    senderName,
    senderUsername,
    lastMessageText: effectiveInboundDisplay.slice(0, 400),
    inboundMessageId: inboundMsgId,
    replyText,
    preferredLang: lang,
    lastBookingId: bookingId,
    draftClientName: '',
    draftClientPhone: '',
    draftFlowMode: 'book',
    draftCancelBookingIds: '',
  });

  await bumpSyncVersion(db, provider.id);

  return wrapOutcome({
    action: 'booked',
    bookingId,
    qrToken,
    extraction,
    replyText,
  });
}

export function computeFollowupDueAt(
  nowIso: string,
  followupMinutes: number | undefined = 5,
): string {
  const numeric = typeof followupMinutes === 'number' ? followupMinutes : 5;
  const clamped = Number.isFinite(numeric)
    ? Math.min(1440, Math.max(0, Math.round(numeric)))
    : 5;
  if (clamped <= 0) return '';
  const baseMs = Date.parse(nowIso);
  const effectiveMs = Number.isFinite(baseMs) ? baseMs : Date.now();
  return new Date(effectiveMs + clamped * 60_000).toISOString();
}

export interface DueGreetingFollowupRow {
  id: string;
  store_slug: string;
  zernio_account_id: string;
  sender_id: string;
  sender_name: string;
  sender_username: string;
  last_message_text: string;
  greeting_sent_at: string;
  followup_due_at: string;
}

export async function processDueGreetingFollowups(
  db: D1Database,
  opts?: {
    storeSlug?: string;
    nowIso?: string;
    bumpSyncVersion?: (db: D1Database, providerId: string) => Promise<void>;
  },
): Promise<{ triggeredCount: number; storeSlugs: string[]; threadIds: string[] }> {
  const nowIso = opts?.nowIso ?? new Date().toISOString();
  const triggeredStoreSlugs = new Set<string>();
  const triggeredThreadIds: string[] = [];

  try {
    const query = opts?.storeSlug
      ? db
          .prepare(
            `SELECT id, store_slug, zernio_account_id, sender_id, sender_name, sender_username,
                    last_message_text, greeting_sent_at, followup_due_at
             FROM dm_conversations
             WHERE store_slug = ?
               AND state IN ('awaiting_menu', 'awaiting_service')
               AND handoff_paused = 0
               AND followup_due_at != ''
               AND followup_due_at <= ?
               AND followup_triggered_at = ''
             LIMIT 100`,
          )
          .bind(opts.storeSlug, nowIso)
      : db
          .prepare(
            `SELECT id, store_slug, zernio_account_id, sender_id, sender_name, sender_username,
                    last_message_text, greeting_sent_at, followup_due_at
             FROM dm_conversations
             WHERE state IN ('awaiting_menu', 'awaiting_service')
               AND handoff_paused = 0
               AND followup_due_at != ''
               AND followup_due_at <= ?
               AND followup_triggered_at = ''
             LIMIT 100`,
          )
          .bind(nowIso);

    const dueRes = await query.all<DueGreetingFollowupRow>();
    const dueRows = dueRes.results ?? [];
    if (dueRows.length === 0) {
      return { triggeredCount: 0, storeSlugs: [], threadIds: [] };
    }

    for (const row of dueRows) {
      const upd = await db
        .prepare(
          `UPDATE dm_conversations
           SET handoff_paused = 1,
               alert_type = 'greeting_no_reply',
               handoff_reason = 'Client did not select a service after greeting menu',
               followup_triggered_at = ?,
               followup_due_at = ''
           WHERE id = ? AND handoff_paused = 0 AND followup_triggered_at = ''`,
        )
        .bind(nowIso, row.id)
        .run();

      const changes = typeof upd.meta?.changes === 'number' ? upd.meta.changes : 1;
      if (changes > 0) {
        triggeredStoreSlugs.add(row.store_slug);
        triggeredThreadIds.push(row.id);
      }
    }

    if (triggeredStoreSlugs.size > 0) {
      for (const slug of triggeredStoreSlugs) {
        if (opts?.bumpSyncVersion) {
          const pRow = await db
            .prepare('SELECT id FROM providers WHERE slug = ? LIMIT 1')
            .bind(slug)
            .first<{ id: string }>();
          if (pRow?.id) {
            await opts.bumpSyncVersion(db, pRow.id);
          }
        } else {
          await db
            .prepare(
              'UPDATE providers SET sync_version = COALESCE(sync_version, 0) + 1 WHERE slug = ?',
            )
            .bind(slug)
            .run()
            .catch(() => {});
        }
      }
    }
  } catch {
    // Graceful no-op if migration columns have not been applied yet on an older local snapshot
  }

  return {
    triggeredCount: triggeredThreadIds.length,
    storeSlugs: Array.from(triggeredStoreSlugs),
    threadIds: triggeredThreadIds,
  };
}
