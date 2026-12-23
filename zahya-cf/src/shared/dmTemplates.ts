import { formatCurrency } from './pricing.ts';
import type { CurrencyCode, DmTemplateKey, DmTemplateLang, DmTemplateToken } from './types.ts';

export const DM_TEMPLATE_KEYS: readonly DmTemplateKey[] = [
  'greeting',
  'ask_date',
  'ask_time',
  'confirm_booking',
  'deposit_instructions',
  'booked_confirmation',
  'closing_thanks',
  'handoff_reply',
] as const;

export const DM_TEMPLATE_LANGS: readonly DmTemplateLang[] = ['ar', 'en'] as const;

const TOKEN_LABELS: Record<DmTemplateToken, { en: string; ar: string }> = {
  client_name: { en: 'Client name', ar: 'اسم العميل' },
  store_name: { en: 'Store name', ar: 'اسم المتجر' },
  services_list: { en: 'Numbered services', ar: 'قائمة الخدمات' },
  dates_list: { en: 'Open dates', ar: 'الأيام المتاحة' },
  slots_list: { en: 'Available times', ar: 'المواعيد المتاحة' },
  service_name: { en: 'Service name', ar: 'اسم الخدمة' },
  date: { en: 'Date', ar: 'التاريخ' },
  time: { en: 'Time', ar: 'الوقت' },
  total: { en: 'Total price', ar: 'الإجمالي' },
  deposit_amount: { en: 'Deposit due', ar: 'العربون المطلوب' },
  payment_handles: { en: 'Payment handles', ar: 'حسابات الدفع' },
  check_in_url: { en: 'QR pass link', ar: 'رابط بطاقة الدخول' },
};

export interface DmTemplateSpec {
  key: DmTemplateKey;
  labelEn: string;
  labelAr: string;
  descriptionEn: string;
  descriptionAr: string;
  maxLength: number;
  allowedTokens: readonly DmTemplateToken[];
  criticalTokens: readonly DmTemplateToken[];
  defaults: Record<DmTemplateLang, string>;
}

export const DM_TEMPLATE_SPECS: Record<DmTemplateKey, DmTemplateSpec> = {
  greeting: {
    key: 'greeting',
    labelEn: 'Welcome & Services Menu',
    labelAr: 'الترحيب وقائمة الخدمات',
    descriptionEn: 'First reply when a customer sends a greeting or asks about services.',
    descriptionAr: 'أول رسالة ترحيب عند تواصل العميل مع قائمة الخدمات المرقّمة.',
    maxLength: 700,
    allowedTokens: ['client_name', 'store_name', 'services_list'],
    criticalTokens: ['services_list'],
    defaults: {
      en: [
        'Hi {client_name}! ✨ Welcome to {store_name}.',
        'Here are our services:',
        '{services_list}',
        '',
        'Reply with the service number or name to choose your date.',
      ].join('\n'),
      ar: [
        'أهلاً {client_name} في {store_name}! ✨',
        'خدماتنا المتاحة:',
        '{services_list}',
        '',
        'اكتب رقم الخدمة أو اسمها عشان نكمل الحجز.',
      ].join('\n'),
    },
  },
  ask_date: {
    key: 'ask_date',
    labelEn: 'Ask Preferred Date',
    labelAr: 'طلب اليوم المناسب',
    descriptionEn: 'Sent right after a service is picked to offer upcoming open days.',
    descriptionAr: 'تُرسل بعد اختيار الخدمة لاقتراح أقرب الأيام المتاحة.',
    maxLength: 500,
    allowedTokens: ['client_name', 'store_name', 'service_name', 'dates_list', 'total'],
    criticalTokens: ['dates_list'],
    defaults: {
      en: [
        'Great choice: {service_name}',
        'Which day would you like?',
        '{dates_list}',
      ].join('\n'),
      ar: [
        'اختيار ممتاز ✨',
        '{service_name}',
        '',
        'تحب تحجز أي يوم؟ الأيام المتاحة قريباً',
        '{dates_list}',
      ].join('\n'),
    },
  },
  ask_time: {
    key: 'ask_time',
    labelEn: 'Ask Time Slot',
    labelAr: 'طلب الساعة المتاحة',
    descriptionEn: 'Lists real open appointment times for the chosen service and date.',
    descriptionAr: 'تعرض المواعيد الفاضية للخدمة واليوم المختارين.',
    maxLength: 500,
    allowedTokens: ['client_name', 'store_name', 'service_name', 'date', 'slots_list', 'total'],
    criticalTokens: ['slots_list'],
    defaults: {
      en: [
        'Available times for {service_name} ({date}):',
        '{slots_list}',
        'Which time works best for you?',
      ].join('\n'),
      ar: [
        'المواعيد المتاحة لـ',
        '{service_name}',
        'اليوم',
        '{date}',
        '',
        '{slots_list}',
        '',
        'اكتب الساعة المناسبة لك.',
      ].join('\n'),
    },
  },
  confirm_booking: {
    key: 'confirm_booking',
    labelEn: 'Confirm Before Booking',
    labelAr: 'تأكيد تفاصيل الموعد',
    descriptionEn: 'Final recap before locking the slot (shows price, deposit & handles).',
    descriptionAr: 'ملخص أخير قبل تأكيد الحجز يعرض السعر والعربون وبيانات التحويل.',
    maxLength: 600,
    allowedTokens: [
      'client_name',
      'store_name',
      'service_name',
      'date',
      'time',
      'total',
      'deposit_amount',
      'payment_handles',
    ],
    criticalTokens: ['service_name', 'date', 'time', 'deposit_amount', 'payment_handles'],
    defaults: {
      en: [
        'Confirm Booking Details ✅',
        'Studio: {store_name}',
        'Service: {service_name}',
        'Date: {date}',
        'Time: {time}',
        'Total: {total}',
        'Deposit: {deposit_amount}',
        '',
        '{payment_handles}',
        '',
        'Reply YES to confirm.',
      ].join('\n'),
      ar: [
        'تأكيد تفاصيل الحجز ✅',
        'المتجر',
        '{store_name}',
        'الخدمة',
        '{service_name}',
        'التاريخ',
        '{date}',
        'الوقت',
        '{time}',
        'الإجمالي',
        '{total}',
        'العربون المطلوب',
        '{deposit_amount}',
        '',
        '{payment_handles}',
        '',
        'رد بـ "تأكيد" أو "YES" لتثبيت الموعد واستلام بطاقة الـ QR.',
      ].join('\n'),
    },
  },
  deposit_instructions: {
    key: 'deposit_instructions',
    labelEn: 'Deposit Instructions',
    labelAr: 'تعليمات تحويل العربون',
    descriptionEn: 'Included when a deposit or transfer receipt screenshot is required.',
    descriptionAr: 'تظهر تلقائياً عند وجود عربون أو شرط رفع إيصال التحويل.',
    maxLength: 550,
    allowedTokens: [
      'client_name',
      'store_name',
      'service_name',
      'date',
      'time',
      'total',
      'deposit_amount',
      'payment_handles',
      'check_in_url',
    ],
    criticalTokens: ['deposit_amount', 'payment_handles'],
    defaults: {
      en: [
        'Deposit due: {deposit_amount} (Total: {total})',
        '{payment_handles}',
        'Send your transfer screenshot right here on DM to verify and lock your spot.',
      ].join('\n'),
      ar: [
        'تفاصيل العربون 💳',
        'العربون المطلوب',
        '{deposit_amount}',
        'الإجمالي',
        '{total}',
        '',
        '{payment_handles}',
        '',
        'ابعت صورة إيصال التحويل هنا في الرسائل لتثبيت موعدك.',
      ].join('\n'),
    },
  },
  booked_confirmation: {
    key: 'booked_confirmation',
    labelEn: 'Booked & QR Pass',
    labelAr: 'رسالة تأكيد الحجز وبطاقة QR',
    descriptionEn: 'Sent immediately after confirmation with date, deposit/handles, and QR pass URL.',
    descriptionAr: 'تُرسل فور تثبيت الحجز مع الموعد وتفاصيل العربون ورابط بطاقة الدخول.',
    maxLength: 700,
    allowedTokens: [
      'client_name',
      'store_name',
      'service_name',
      'date',
      'time',
      'total',
      'deposit_amount',
      'payment_handles',
      'check_in_url',
    ],
    criticalTokens: ['service_name', 'date', 'time', 'check_in_url'],
    defaults: {
      en: [
        'Booked! 🎉 {service_name} at {store_name}',
        'Date: {date} · Time: {time}',
        'Total: {total}',
        'Check-in Pass & Cancel link: {check_in_url}',
      ].join('\n'),
      ar: [
        'تم تثبيت الحجز بنجاح 🎉',
        'المتجر',
        '{store_name}',
        'الخدمة',
        '{service_name}',
        'التاريخ',
        '{date}',
        'الوقت',
        '{time}',
        'الإجمالي',
        '{total}',
        'بطاقة الدخول (QR Pass)',
        '{check_in_url}',
      ].join('\n'),
    },
  },
  handoff_reply: {
    key: 'handoff_reply',
    labelEn: 'Human Staff Handoff',
    labelAr: 'تحويل لفريق المتجر',
    descriptionEn: 'Sent once before pausing AI when a customer asks for a human or support.',
    descriptionAr: 'تُرسل مرة واحدة قبل إيقاف الرد التلقائي عند طلب التحدث مع موظف.',
    maxLength: 400,
    allowedTokens: ['client_name', 'store_name'],
    criticalTokens: [],
    defaults: {
      en: "Sure {client_name} — I've paused automated replies and flagged this chat for a {store_name} team member to assist you shortly.",
      ar: 'حاضر {client_name} — تم إيقاف الرد التلقائي وتحويل المحادثة لأحد أفراد فريق {store_name} وسيتواصل معك هنا فوراً.',
    },
  },
  closing_thanks: {
    key: 'closing_thanks',
    labelEn: 'Post-Booking Closing & Thanks',
    labelAr: 'رد الشكر بعد الحجز',
    descriptionEn: 'Concise reply to gratitude/closing messages after booking without restarting the menu.',
    descriptionAr: 'رد مختصر على عبارات الشكر بعد تأكيد الحجز بدون إعادة إرسال قائمة الخدمات.',
    maxLength: 500,
    allowedTokens: ['client_name', 'store_name', 'service_name', 'date', 'time', 'check_in_url'],
    criticalTokens: [],
    defaults: {
      en: [
        "You're very welcome {client_name}! 🌸 Your {service_name} booking at {store_name} ({date} · {time}) is all set.",
        'Pass link: {check_in_url}',
        'Reply "change", "cancel", or "manager" anytime if you need help.',
      ].join('\n'),
      ar: [
        'العفو {client_name}! 🌸',
        'موعدك مؤكد وجاهز في',
        '{store_name}',
        'الخدمة',
        '{service_name}',
        'التاريخ',
        '{date}',
        'الوقت',
        '{time}',
        'رابط البطاقة',
        '{check_in_url}',
        '',
        'اكتب "تعديل" أو "إلغاء" أو "موظف" في أي وقت لو احتجت مساعدة.',
      ].join('\n'),
    },
  },
};

export function isValidDmTemplateKey(value: string): value is DmTemplateKey {
  return (DM_TEMPLATE_KEYS as readonly string[]).includes(value);
}

export function isValidDmTemplateLang(value: string): value is DmTemplateLang {
  return (DM_TEMPLATE_LANGS as readonly string[]).includes(value);
}

export function getDmTokenLabel(token: DmTemplateToken, lang: DmTemplateLang): string {
  return lang === 'ar' ? TOKEN_LABELS[token].ar : TOKEN_LABELS[token].en;
}

export function getTokenChipSpecs(key: DmTemplateKey) {
  return DM_TEMPLATE_SPECS[key].allowedTokens.map((token) => ({
    token,
    labelEn: TOKEN_LABELS[token].en,
    labelAr: TOKEN_LABELS[token].ar,
  }));
}

const WEEKDAY_NAMES_EN = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

const WEEKDAY_NAMES_AR = [
  'الأحد',
  'الاثنين',
  'الثلاثاء',
  'الأربعاء',
  'الخميس',
  'الجمعة',
  'السبت',
] as const;

const MONTH_SHORT_EN = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

const MONTH_NAMES_AR = [
  'يناير',
  'فبراير',
  'مارس',
  'أبريل',
  'مايو',
  'يونيو',
  'يوليو',
  'أغسطس',
  'سبتمبر',
  'أكتوبر',
  'نوفمبر',
  'ديسمبر',
] as const;

export function formatDmWeekdayDateLabel(
  ymd: string,
  lang: DmTemplateLang,
  includeShortDate = true,
): string {
  const mYmd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd.trim());
  if (!mYmd) return ymd;
  const year = Number(mYmd[1]);
  const month = Number(mYmd[2]);
  const day = Number(mYmd[3]);
  const idx = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  if (lang === 'ar') {
    const weekday = WEEKDAY_NAMES_AR[idx] ?? ymd;
    const monthName = MONTH_NAMES_AR[month - 1] ?? '';
    return includeShortDate && monthName ? `${weekday} · ${day} ${monthName}` : weekday;
  }
  const weekday = WEEKDAY_NAMES_EN[idx] ?? ymd;
  const monthShort = MONTH_SHORT_EN[month - 1] ?? '';
  return includeShortDate && monthShort ? `${weekday} (${monthShort} ${day})` : weekday;
}

export function formatDmOpenDatesBlock(ymds: string[], lang: DmTemplateLang): string {
  return ymds.map((d) => `• ${formatDmWeekdayDateLabel(d, lang, true)}`).join('\n');
}

export function formatDmSlotsBlock(startTimes: string[]): string {
  return startTimes.map((t) => `• ${t}`).join('\n');
}

export function formatDmBookingTimeLabel(
  startTime: string,
  endTime: string,
  lang: DmTemplateLang,
): string {
  if (lang === 'ar') return startTime;
  return endTime ? `${startTime} to ${endTime}` : startTime;
}

export interface TemplateValidationResult {
  ok: true;
  templateKey: DmTemplateKey;
  lang: DmTemplateLang;
  bodyText: string;
}

export interface TemplateValidationError {
  ok: false;
  error: string;
}

export function sliceSafeUnicode(text: string, maxChars: number): string {
  if (maxChars <= 0) return '';
  const codepoints = Array.from(text);
  if (codepoints.length <= maxChars) return text;
  return codepoints.slice(0, maxChars).join('');
}

export function formatDmTotalPrice(
  totalPrice: number,
  currency: CurrencyCode,
  lang: DmTemplateLang,
): string {
  if (totalPrice > 0) {
    return formatCurrency(totalPrice, currency);
  }
  return lang === 'ar' ? 'يُحدد عند المعاينة' : 'Confirmed at studio';
}

export function formatDmServiceMeta(opts: {
  totalPrice: number;
  currency: CurrencyCode;
  durationMinutes: number;
  lang: DmTemplateLang;
}): string {
  const durLabel = opts.lang === 'ar' ? `${opts.durationMinutes} دقيقة` : `${opts.durationMinutes}m`;
  if (opts.totalPrice > 0) {
    return `${formatCurrency(opts.totalPrice, opts.currency)} · ${durLabel}`;
  }
  return durLabel;
}

export function formatDmServiceMenuItem(opts: {
  index1Based: number;
  title: string;
  totalPrice: number;
  currency: CurrencyCode;
  durationMinutes: number;
  lang: DmTemplateLang;
}): string {
  const meta = formatDmServiceMeta(opts);
  return `${opts.index1Based}. ${opts.title}\n• ${meta}`;
}

export function formatDmServiceInlineSummary(opts: {
  title: string;
  totalPrice: number;
  currency: CurrencyCode;
  durationMinutes: number;
  lang: DmTemplateLang;
}): string {
  const meta = formatDmServiceMeta(opts);
  return `${opts.title} — ${meta}`;
}

export function formatDmPaymentHandlesBlock(
  handles: {
    instapayHandle?: string;
    vodafoneCashNumber?: string;
    bankakAccount?: string;
  },
  lang: DmTemplateLang,
): string {
  const ip = (handles.instapayHandle ?? '').trim();
  const vf = (handles.vodafoneCashNumber ?? '').trim();
  const bk = (handles.bankakAccount ?? '').trim();

  if (lang === 'ar') {
    const blocks = [
      ip ? `• InstaPay\n${ip}` : '',
      vf ? `• فودافون كاش\n${vf}` : '',
      bk ? `• بنكك\n${bk}` : '',
    ].filter(Boolean);
    if (blocks.length === 0) return '';
    return `بيانات التحويل 💳\n${blocks.join('\n')}`;
  }

  const methods = [
    ip ? `• InstaPay: ${ip}` : '',
    vf ? `• Vodafone Cash: ${vf}` : '',
    bk ? `• Bankak: ${bk}` : '',
  ].filter(Boolean);
  if (methods.length === 0) return '';
  return `Pay using:\n${methods.join('\n')}`;
}

export function sanitizeDmTemplateText(raw: string): string {
  return String(raw ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    // Remove script/style blocks completely before stripping remaining tags
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    // Strip HTML tags & stray angle brackets cleanly
    .replace(/<[^>]+>/g, '')
    .replace(/[<>]/g, '')
    // Strip C0 & C1 control characters (except \n) + bidi override/isolate controls while preserving Unicode emojis
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g, '')
    .replace(/^[ \t]+$/gm, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export type DmPreviewSegment =
  | { kind: 'text'; value: string }
  | { kind: 'token'; token: DmTemplateToken };

export interface DmPreviewLine {
  index: number;
  segments: DmPreviewSegment[];
}

export function parseDmTemplateToBlocks(
  rawTemplate: string,
  allowedTokens: readonly DmTemplateToken[],
): DmPreviewLine[] {
  const normalized = String(rawTemplate ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
  const allowedSet = new Set<string>(allowedTokens);
  const rawLines = normalized.split('\n');

  return rawLines.map((line, index) => {
    if (!line) return { index, segments: [{ kind: 'text', value: '' }] };
    const segments: DmPreviewSegment[] = [];
    let lastPos = 0;
    const re = /\{([a-z0-9_]+)\}/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(line)) !== null) {
      const tokenName = (m[1] ?? '').trim();
      if (!allowedSet.has(tokenName)) continue;
      if (m.index > lastPos) {
        segments.push({ kind: 'text', value: line.slice(lastPos, m.index) });
      }
      segments.push({ kind: 'token', token: tokenName as DmTemplateToken });
      lastPos = m.index + m[0].length;
    }
    if (lastPos < line.length) {
      segments.push({ kind: 'text', value: line.slice(lastPos) });
    }
    if (segments.length === 0) {
      segments.push({ kind: 'text', value: '' });
    }
    return { index, segments };
  });
}

export function sanitizePreviewSegmentText(raw: string): string {
  return String(raw ?? '')
    .replace(/[\r\n]/g, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/[<>]/g, '')
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g, '');
}

export function serializeDmPreviewBlocks(lines: DmPreviewLine[]): string {
  const joined = lines
    .map((line) =>
      line.segments
        .map((seg) => (seg.kind === 'token' ? `{${seg.token}}` : sanitizePreviewSegmentText(seg.value)))
        .join(''),
    )
    .join('\n')
    .replace(/^[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n');
  return joined;
}

export interface HardcodedSampleOverrideWarning {
  token: DmTemplateToken;
  matchedSample: string;
  labelEn: string;
  labelAr: string;
}

export function detectHardcodedSampleOverrides(opts: {
  key: DmTemplateKey;
  draftText: string;
  values: DmTemplateRenderValues;
}): HardcodedSampleOverrideWarning[] {
  const spec = DM_TEMPLATE_SPECS[opts.key];
  const warnings: HardcodedSampleOverrideWarning[] = [];
  const lowerDraft = opts.draftText.toLowerCase();

  // Strip valid {token} placeholders so we only inspect literal surrounding text
  const textWithoutTokens = opts.draftText.replace(/\{([a-z0-9_]+)\}/gi, ' ');
  const lowerLiteral = textWithoutTokens.toLowerCase();

  const scalarKeys: DmTemplateToken[] = [
    'store_name',
    'service_name',
    'date',
    'time',
    'total',
    'deposit_amount',
    'check_in_url',
  ];

  for (const tok of scalarKeys) {
    if (!spec.allowedTokens.includes(tok)) continue;
    if (lowerDraft.includes(`{${tok}}`)) continue;
    const sampleVal = (opts.values[tok as keyof DmTemplateRenderValues] ?? '').trim();
    if (sampleVal.length >= 3 && lowerLiteral.includes(sampleVal.toLowerCase())) {
      warnings.push({
        token: tok,
        matchedSample: sampleVal,
        labelEn: TOKEN_LABELS[tok].en,
        labelAr: TOKEN_LABELS[tok].ar,
      });
    }
  }

  // Catch arbitrary hardcoded prices (like "175 EGP" or "500 SDG") when total or deposit token is missing
  if (
    (spec.allowedTokens.includes('total') || spec.allowedTokens.includes('deposit_amount')) &&
    (!lowerDraft.includes('{total}') || !lowerDraft.includes('{deposit_amount}'))
  ) {
    const moneyMatch = /\b\d[\d,.]*\s*(?:EGP|SDG)\b/i.exec(textWithoutTokens);
    if (moneyMatch) {
      const targetTok: DmTemplateToken = !lowerDraft.includes('{deposit_amount}') &&
      spec.allowedTokens.includes('deposit_amount')
        ? 'deposit_amount'
        : 'total';
      if (!warnings.some((w) => w.token === targetTok)) {
        warnings.push({
          token: targetTok,
          matchedSample: moneyMatch[0],
          labelEn: TOKEN_LABELS[targetTok].en,
          labelAr: TOKEN_LABELS[targetTok].ar,
        });
      }
    }
  }

  // Catch payment handle substrings when {payment_handles} was replaced with manual text
  if (spec.allowedTokens.includes('payment_handles') && !lowerDraft.includes('{payment_handles}')) {
    const handlesVal = (opts.values.payment_handles ?? '').trim();
    const handleTokens = handlesVal
      .split(/\n/)
      .map((l) => l.trim())
      .filter((l) => l.length >= 4 && !l.startsWith('بيانات') && !l.startsWith('Pay ') && !l.startsWith('•'));
    for (const candidate of handleTokens) {
      const colonSplit = candidate.includes(':') ? candidate.split(':').slice(1).join(':').trim() : candidate;
      const needle = colonSplit.length >= 4 ? colonSplit : candidate;
      if (needle.length >= 4 && lowerLiteral.includes(needle.toLowerCase())) {
        warnings.push({
          token: 'payment_handles',
          matchedSample: needle,
          labelEn: TOKEN_LABELS.payment_handles.en,
          labelAr: TOKEN_LABELS.payment_handles.ar,
        });
        break;
      }
    }
  }

  return warnings;
}

export function rebindSampleOverrideToToken(
  draftText: string,
  token: DmTemplateToken,
  matchedSample: string,
): string {
  if (!matchedSample.trim()) return draftText;
  const escaped = matchedSample.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return draftText.replace(new RegExp(escaped, 'i'), `{${token}}`);
}

export function validateAndSanitizeDmTemplate(input: {
  templateKey: unknown;
  lang: unknown;
  bodyText: unknown;
}): TemplateValidationResult | TemplateValidationError {
  const keyRaw = String(input.templateKey ?? '').trim();
  if (!isValidDmTemplateKey(keyRaw)) {
    return { ok: false, error: `Invalid templateKey "${keyRaw}".` };
  }
  const langRaw = String(input.lang ?? '').trim();
  if (!isValidDmTemplateLang(langRaw)) {
    return { ok: false, error: `Invalid lang "${langRaw}". Allowed values: ar, en.` };
  }
  if (typeof input.bodyText !== 'string') {
    return { ok: false, error: 'Message text is required.' };
  }

  const sanitized = sanitizeDmTemplateText(input.bodyText);
  if (!sanitized) {
    return { ok: false, error: 'Message text cannot be empty.' };
  }

  const spec = DM_TEMPLATE_SPECS[keyRaw];
  if (sanitized.length > spec.maxLength) {
    return {
      ok: false,
      error: `Message is too long (${sanitized.length}/${spec.maxLength} characters max).`,
    };
  }

  // Reject unclosed braces & any placeholder token not allowlisted for this key
  const allowedSet = new Set<string>(spec.allowedTokens);
  let braceBalance = 0;
  for (let i = 0; i < sanitized.length; i++) {
    if (sanitized[i] === '{') braceBalance++;
    else if (sanitized[i] === '}') braceBalance--;
    if (braceBalance < 0 || braceBalance > 1) {
      return { ok: false, error: 'Malformed placeholder braces. Use {token_name} from the chips above.' };
    }
  }
  if (braceBalance !== 0) {
    return { ok: false, error: 'Unclosed placeholder brace "{". Use {token_name} from the chips above.' };
  }

  const tokenMatches = sanitized.matchAll(/\{([^}]*)\}/g);
  for (const m of tokenMatches) {
    const tokenName = (m[1] ?? '').trim();
    if (!tokenName || !allowedSet.has(tokenName)) {
      return {
        ok: false,
        error: `Unknown or unsupported placeholder "{${tokenName}}" for "${keyRaw}".`,
      };
    }
  }

  return { ok: true, templateKey: keyRaw, lang: langRaw, bodyText: sanitized };
}

export interface DmTemplateRenderValues {
  client_name?: string;
  store_name?: string;
  services_list?: string;
  dates_list?: string;
  slots_list?: string;
  service_name?: string;
  date?: string;
  time?: string;
  total?: string;
  deposit_amount?: string;
  payment_handles?: string;
  check_in_url?: string;
}

export interface RenderDmTemplateOptions {
  key: DmTemplateKey;
  lang: DmReplyLang;
  customBody?: string | null;
  values: DmTemplateRenderValues;
  enforceDepositFact?: boolean;
  hasPaymentHandles?: boolean;
}

type DmReplyLang = DmTemplateLang;

export interface RenderedDmTemplateDetailed {
  body: string;
  appendedFallbackLines: string[];
  combined: string;
  usedTokens: DmTemplateToken[];
}

export function renderDmTemplateDetailed(opts: RenderDmTemplateOptions): RenderedDmTemplateDetailed {
  const spec = DM_TEMPLATE_SPECS[opts.key];
  const rawTemplate = opts.customBody && opts.customBody.trim() ? opts.customBody.trim() : spec.defaults[opts.lang];
  const allowedSet = new Set<string>(spec.allowedTokens);

  const usedTokens = new Set<DmTemplateToken>();
  let rendered = rawTemplate.replace(/\{([a-z0-9_]+)\}/gi, (full, rawToken: string) => {
    const token = rawToken.trim();
    if (!allowedSet.has(token)) return full;
    usedTokens.add(token as DmTemplateToken);
    const val = opts.values[token as keyof DmTemplateRenderValues];
    return typeof val === 'string' ? val : '';
  });

  // Tidy whitespace around omitted optional {client_name} or blank tokens
  if (!opts.values.client_name?.trim()) {
    rendered = rendered
      .replace(/^أهلاً\s+في/gm, 'أهلاً بك في')
      .replace(/^Hi\s+!/gm, 'Hi!')
      .replace(/^Hi\s+[,!—–-]+/gm, (m) => (m.includes('!') ? 'Hi!' : 'Hi —'))
      .replace(/^Sure\s+—/gm, 'Sure —')
      .replace(/^حاضر\s+—/gm, 'حاضر —')
      .replace(/^You're very welcome\s+!/gm, "You're very welcome!")
      .replace(/^العفو\s+!/gm, 'العفو!');
  }
  rendered = rendered
    .replace(/\(\s*·\s*\)/g, '')
    .replace(/^[ \t]+$/gm, '')
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g, '')
    .replace(/ {2,}/g, (match, offset: number, full: string) =>
      offset === 0 || full[offset - 1] === '\n' ? match : ' ',
    )
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  // Safety guard: never drop critical real D1 facts if merchant edited them out
  const appended: string[] = [];

  if (opts.key === 'greeting' && opts.values.services_list && !usedTokens.has('services_list')) {
    appended.push(opts.values.services_list);
  }
  if (opts.key === 'ask_date' && opts.values.dates_list && !usedTokens.has('dates_list')) {
    appended.push(
      opts.lang === 'ar'
        ? `الأيام المتاحة\n${opts.values.dates_list}`
        : `Next open days:\n${opts.values.dates_list}`,
    );
  }
  if (opts.key === 'ask_time' && opts.values.slots_list && !usedTokens.has('slots_list')) {
    appended.push(
      opts.lang === 'ar'
        ? [
            opts.values.date ? `اليوم\n${opts.values.date}` : '',
            'المواعيد المتاحة',
            opts.values.slots_list,
          ]
            .filter(Boolean)
            .join('\n')
        : `Available times (${opts.values.date || ''}):\n${opts.values.slots_list}`,
    );
  }

  if (opts.key === 'confirm_booking') {
    const missingBooking =
      (opts.values.service_name && !usedTokens.has('service_name')) ||
      (opts.values.date && !usedTokens.has('date')) ||
      (opts.values.time && !usedTokens.has('time'));
    if (missingBooking) {
      if (opts.lang === 'ar') {
        if (opts.values.service_name) appended.push(`الخدمة\n${opts.values.service_name}`);
        if (opts.values.date) appended.push(`التاريخ\n${opts.values.date}`);
        if (opts.values.time) appended.push(`الوقت\n${opts.values.time}`);
      } else {
        const recapParts = [opts.values.service_name, opts.values.date, opts.values.time].filter(Boolean);
        appended.push(recapParts.join(' · '));
      }
    }
    if (opts.enforceDepositFact && opts.values.deposit_amount && !usedTokens.has('deposit_amount')) {
      appended.push(
        opts.lang === 'ar'
          ? `العربون المطلوب\n${opts.values.deposit_amount}`
          : `Deposit required: ${opts.values.deposit_amount}`,
      );
    }
    if (opts.enforceDepositFact && opts.hasPaymentHandles && opts.values.payment_handles && !usedTokens.has('payment_handles')) {
      appended.push(opts.values.payment_handles);
    }
  }

  if (opts.key === 'deposit_instructions') {
    if (opts.enforceDepositFact && opts.values.deposit_amount && !usedTokens.has('deposit_amount')) {
      appended.push(
        opts.lang === 'ar'
          ? `العربون المطلوب\n${opts.values.deposit_amount}`
          : `Deposit due: ${opts.values.deposit_amount}`,
      );
    }
    if (opts.hasPaymentHandles && opts.values.payment_handles && !usedTokens.has('payment_handles')) {
      appended.push(opts.values.payment_handles);
    }
  }

  if (opts.key === 'booked_confirmation') {
    const missingBooking =
      (opts.values.service_name && !usedTokens.has('service_name')) ||
      (opts.values.date && !usedTokens.has('date')) ||
      (opts.values.time && !usedTokens.has('time'));
    if (missingBooking) {
      if (opts.lang === 'ar') {
        if (opts.values.service_name) appended.push(`الخدمة\n${opts.values.service_name}`);
        if (opts.values.date) appended.push(`التاريخ\n${opts.values.date}`);
        if (opts.values.time) appended.push(`الوقت\n${opts.values.time}`);
      } else {
        appended.push([opts.values.service_name, opts.values.date, opts.values.time].filter(Boolean).join(' · '));
      }
    }
    if (opts.enforceDepositFact && opts.values.deposit_amount && !usedTokens.has('deposit_amount')) {
      appended.push(
        opts.lang === 'ar'
          ? `العربون المطلوب\n${opts.values.deposit_amount}`
          : `Deposit required: ${opts.values.deposit_amount}`,
      );
    }
    if (opts.enforceDepositFact && opts.hasPaymentHandles && opts.values.payment_handles && !usedTokens.has('payment_handles')) {
      appended.push(opts.values.payment_handles);
    }
    if (opts.values.check_in_url && !usedTokens.has('check_in_url')) {
      appended.push(
        opts.lang === 'ar'
          ? `بطاقة الدخول (QR Pass)\n${opts.values.check_in_url}`
          : `Check-in Pass & Cancel link: ${opts.values.check_in_url}`,
      );
    }
  }

  if (opts.key === 'closing_thanks') {
    if (opts.values.check_in_url && !usedTokens.has('check_in_url')) {
      appended.push(
        opts.lang === 'ar'
          ? `رابط البطاقة\n${opts.values.check_in_url}`
          : `Pass link: ${opts.values.check_in_url}`,
      );
    }
  }

  const combined = appended.length > 0 ? `${rendered}\n${appended.join('\n')}`.trim() : rendered;
  return {
    body: rendered,
    appendedFallbackLines: appended,
    combined,
    usedTokens: Array.from(usedTokens),
  };
}

export function renderDmTemplateSafely(opts: RenderDmTemplateOptions): string {
  return renderDmTemplateDetailed(opts).combined;
}
