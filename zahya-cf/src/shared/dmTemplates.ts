import { formatCurrency } from './pricing.ts';
import type { CurrencyCode, DmTemplateKey, DmTemplateLang, DmTemplateToken } from './types.ts';

export const DM_BUTTON_TEMPLATE_KEYS: readonly DmTemplateKey[] = [
  'btn_book',
  'btn_inquiry',
  'btn_cancel',
  'btn_open_qr',
  'btn_open_location',
] as const;

export const OPTION_B_MESSAGE_KEYS: readonly DmTemplateKey[] = [
  'welcome_menu',
  'inquiry_prompt',
  'complaint_prompt',
  'booking_submitted_dm',
  'qr_confirm_dm',
  'closing_thanks',
] as const;

export const WHATSAPP_FLOW_MESSAGE_KEYS: readonly DmTemplateKey[] = [
  'welcome_menu',
  'inquiry_prompt',
  'complaint_prompt',
  'booking_submitted_dm',
  'qr_confirm_dm',
  'closing_thanks',
  'ask_date',
  'ask_time',
] as const;

export const LEGACY_DM_MESSAGE_KEYS: readonly DmTemplateKey[] = [
  'booking_link_dm',
  'greeting',
  'ask_date',
  'ask_time',
  'confirm_booking',
  'deposit_instructions',
  'booked_confirmation',
  'handoff_reply',
] as const;

export const DM_TEMPLATE_KEYS: readonly DmTemplateKey[] = [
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
  'greeting',
  'ask_date',
  'ask_time',
  'confirm_booking',
  'deposit_instructions',
  'booked_confirmation',
  'handoff_reply',
] as const;

export function isButtonTemplateKey(value: string): boolean {
  return (DM_BUTTON_TEMPLATE_KEYS as readonly string[]).includes(value);
}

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
  welcome_menu: {
    key: 'welcome_menu',
    labelEn: '1. First Greeting & Buttons',
    labelAr: '١. رسالة الترحيب والأزرار الثلاثة',
    descriptionEn: 'First reply when a customer messages your store (shown directly above your 3 interactive buttons).',
    descriptionAr: 'أول رسالة ترحيب تصِل للعميل عند مراسلتك وتظهر فوق الأزرار الثلاثة مباشرة.',
    maxLength: 600,
    allowedTokens: ['client_name', 'store_name'],
    criticalTokens: [],
    defaults: {
      en: [
        '👋 Welcome {client_name} to {store_name}! ✨',
        'Tap "Book now" to book online in seconds, or pick an option:',
      ].join('\n'),
      ar: [
        '👋 أهلاً {client_name} بك في {store_name}! ✨',
        'اضغط «احجز الآن» للحجز مباشرة في ثوانٍ، أو اختر من القائمة:',
      ].join('\n'),
    },
  },
  booking_link_dm: {
    key: 'booking_link_dm',
    labelEn: 'Typed "Book" Fallback (WhatsApp)',
    labelAr: 'رد كتابة "حجز" نصياً (واتساب)',
    descriptionEn: 'Sent only if the customer types "1" or "Book" instead of tapping the Book button on WhatsApp.',
    descriptionAr: 'تُرسل فقط إذا كتب العميل «1» أو «احجز» بدلاً من الضغط على زر الحجز في واتساب.',
    maxLength: 500,
    allowedTokens: ['client_name', 'store_name'],
    criticalTokens: [],
    defaults: {
      en: [
        'Welcome {client_name} to {store_name} ✨',
        'Tap the button below to choose your service(s), pick your slot, and complete your booking:',
      ].join('\n'),
      ar: [
        'أهلاً {client_name} في {store_name} ✨',
        'اضغط على الزر بالأسفل لاختيار الخدمة والموعد المناسب وإتمام حجزك فوراً:',
      ].join('\n'),
    },
  },
  btn_book: {
    key: 'btn_book',
    labelEn: 'Button 1: Book Online',
    labelAr: 'الزر الأول: الحجز من الرابط',
    descriptionEn: 'Opens your booking page directly on Instagram & WhatsApp (max 20 characters per Meta limit).',
    descriptionAr: 'يفتح صفحة الحجز مباشرة في إنستغرام وواتساب (الحد الأقصى 20 حرفاً).',
    maxLength: 20,
    allowedTokens: [],
    criticalTokens: [],
    defaults: { en: 'Book now ✨', ar: 'احجز الآن ✨' },
  },
  btn_inquiry: {
    key: 'btn_inquiry',
    labelEn: 'Button 2: Questions',
    labelAr: 'الزر الثاني: الأسئلة والاستفسارات',
    descriptionEn: 'Flags chat for live staff & prompts the customer to type their question (max 20 characters).',
    descriptionAr: 'يحوّل المحادثة للاستفسارات ويطلب من العميل كتابة سؤاله (الحد الأقصى 20 حرفاً).',
    maxLength: 20,
    allowedTokens: [],
    criticalTokens: [],
    defaults: { en: 'Questions & Help', ar: 'الأسئلة والاستفسارات' },
  },
  btn_cancel: {
    key: 'btn_cancel',
    labelEn: 'Button 3: Cancel / Complaints',
    labelAr: 'الزر الثالث: الشكاوى والإلغاء',
    descriptionEn: 'Lets customers manage bookings or report an issue (max 20 characters).',
    descriptionAr: 'يتيح للعميل تعديل أو إلغاء حجزه أو تقديم شكوى (الحد الأقصى 20 حرفاً).',
    maxLength: 20,
    allowedTokens: [],
    criticalTokens: [],
    defaults: { en: 'Cancel & Complaints', ar: 'الشكاوى وإلغاء الحجز' },
  },
  btn_open_qr: {
    key: 'btn_open_qr',
    labelEn: 'Button: Open QR Pass',
    labelAr: 'زر فتح بطاقة الدخول (QR)',
    descriptionEn: 'Button shown on confirmed DM to open the QR pass (max 20 characters).',
    descriptionAr: 'الزر الذي يظهر للعميل عند تأكيد الحجز لفتح بطاقة الـ QR (الحد الأقصى 20 حرفاً).',
    maxLength: 20,
    allowedTokens: [],
    criticalTokens: [],
    defaults: { en: 'Open QR Pass 🎟️', ar: 'فتح كود QR 🎟️' },
  },
  btn_open_location: {
    key: 'btn_open_location',
    labelEn: 'Button: Google Maps Location',
    labelAr: 'زر فتح الموقع على الخريطة',
    descriptionEn: 'Button shown on confirmed QR DMs when your store or branch has a Google Maps link (max 20 characters).',
    descriptionAr: 'زر يظهر مع رسالة كود الـ QR لفتح موقع الاستوديو أو الفرع على خرائط Google عند إضافة رابط الخريطة (الحد الأقصى 20 حرفاً).',
    maxLength: 20,
    allowedTokens: [],
    criticalTokens: [],
    defaults: { en: 'Google Maps 📍', ar: 'خرائط Google 📍' },
  },
  inquiry_prompt: {
    key: 'inquiry_prompt',
    labelEn: '2. Questions Prompt',
    labelAr: '٢. رسالة الأسئلة والاستفسارات',
    descriptionEn: 'Sent when the customer taps the Questions button, prompting them to type their question.',
    descriptionAr: 'تُرسل عند ضغط زر الأسئلة لتطلب من العميل كتابة سؤاله فيصل للموظفين كرسالة غير مقروءة.',
    maxLength: 400,
    allowedTokens: ['client_name', 'store_name'],
    criticalTokens: [],
    defaults: {
      en: '❓ [Question] — Hi {client_name}! Please type your question below and our {store_name} team will reply shortly 👇',
      ar: '❓ [استفسار] — أهلاً {client_name}! اكتب سؤالك بالتفصيل هنا وهيرد عليك فريق {store_name} فوراً 👇',
    },
  },
  complaint_prompt: {
    key: 'complaint_prompt',
    labelEn: '3. Complaints Prompt',
    labelAr: '٣. رسالة الشكاوى والدعم',
    descriptionEn: 'Sent when the customer chooses Complaint / Staff, prompting them to write details.',
    descriptionAr: 'تُرسل عند طلب تقديم شكوى أو التحدث مع الإدارة لتسجيل تفاصيل الشكوى.',
    maxLength: 400,
    allowedTokens: ['client_name', 'store_name'],
    criticalTokens: [],
    defaults: {
      en: '🚨 [Complaint] — Hi {client_name}! Please type your complaint or request below and our {store_name} team will assist you right away 👇',
      ar: '🚨 [شكوى] — أهلاً {client_name}! اكتب تفاصيل شكوتك أو طلبك هنا وهيتابع معك فريق {store_name} فوراً 👇',
    },
  },
  booking_submitted_dm: {
    key: 'booking_submitted_dm',
    labelEn: '4. Booking Submitted (Receipt Review)',
    labelAr: '٤. استلام الحجز (مراجعة الإيصال)',
    descriptionEn: 'Auto-sent on Instagram when a linked booking & receipt are submitted online, before admin approval.',
    descriptionAr: 'تُرسل تلقائياً عند تقديم الحجز وإيصال الدفع من الرابط قبل اعتماد الإدارة.',
    maxLength: 600,
    allowedTokens: ['client_name', 'store_name', 'service_name', 'date', 'time'],
    criticalTokens: ['service_name', 'date', 'time'],
    defaults: {
      en: [
        '📩 Booking & receipt received at {store_name}!',
        '',
        '✨ {service_name}',
        '📅 {date}',
        '🕒 {time}',
        '',
        'Once our team confirms your receipt, your QR Check-In Pass will be sent right here automatically ✅',
      ].join('\n'),
      ar: [
        '📩 تم استلام طلب حجزك وإيصال الدفع في {store_name}!',
        '',
        '✨ {service_name}',
        '📅 {date}',
        '🕒 {time}',
        '',
        'بمجرد مراجعة الإدارة وتأكيد الإيصال، هيتبعتلك كود الدخول (QR) هنا تلقائياً ✅',
      ].join('\n'),
    },
  },
  qr_confirm_dm: {
    key: 'qr_confirm_dm',
    labelEn: '5. Receipt Confirmed + Auto QR',
    labelAr: '٥. تأكيد الإيصال وإرسال كود QR',
    descriptionEn: 'Sent automatically via DM with the QR Pass button the instant Admin confirms the receipt/booking.',
    descriptionAr: 'تُرسل تلقائياً في الرسائل فور تأكيد الحجز من لوحة التحكم مع زر فتح كود الـ QR.',
    maxLength: 600,
    allowedTokens: ['client_name', 'store_name', 'service_name', 'date', 'time'],
    criticalTokens: ['service_name', 'date', 'time'],
    defaults: {
      en: [
        '✅ Your booking & receipt are confirmed at {store_name}!',
        '',
        '✨ {service_name}',
        '📅 {date}',
        '🕒 {time}',
        '',
        'Tap the button below to open your QR Check-In Pass when you arrive:',
      ].join('\n'),
      ar: [
        '✅ تم تأكيد حجزك وإيصال الدفع في {store_name}!',
        '',
        '✨ {service_name}',
        '📅 {date}',
        '🕒 {time}',
        '',
        'اضغط على الزر بالأسفل لفتح بطاقة الحضور (QR Code) وعرضها عند الوصول:',
      ].join('\n'),
    },
  },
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

export function getDmTokenLabel(token: DmTemplateToken | string, lang: DmTemplateLang): string {
  return getDmTokenLabels(String(token))[lang];
}

export function getTokenChipSpecs(
  key: DmTemplateKey,
  activeServiceCount = 0,
): Array<{ token: DmTemplateToken; labelEn: string; labelAr: string }> {
  const base = DM_TEMPLATE_SPECS[key].allowedTokens.map((token) => ({
    token,
    labelEn: TOKEN_LABELS[token].en,
    labelAr: TOKEN_LABELS[token].ar,
  }));
  if (key === 'greeting' && activeServiceCount > 0) {
    for (const dynTok of buildGreetingDynamicTokens(activeServiceCount)) {
      const labels = getDmTokenLabels(dynTok);
      base.push({
        token: dynTok,
        labelEn: labels.en,
        labelAr: labels.ar,
      });
    }
  }
  return base;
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

export const MAX_DYNAMIC_SERVICE_TOKENS = 200;

export function parseDynamicServiceToken(
  token: string,
): { index: number; kind: 'title' | 'price' } | null {
  const match = /^service_([1-9]\d{0,2})(_price)?$/.exec(token.trim());
  if (!match) return null;
  const index = Number(match[1]);
  if (!Number.isInteger(index) || index < 1 || index > MAX_DYNAMIC_SERVICE_TOKENS) {
    return null;
  }
  return {
    index,
    kind: match[2] === '_price' ? 'price' : 'title',
  };
}

export function getDmTokenLabels(token: string): { en: string; ar: string } {
  const dyn = parseDynamicServiceToken(token);
  if (dyn) {
    return dyn.kind === 'price'
      ? { en: `Service #${dyn.index} Price`, ar: `سعر الخدمة ${dyn.index}` }
      : { en: `Service #${dyn.index}`, ar: `الخدمة ${dyn.index}` };
  }
  const map = TOKEN_LABELS as Record<string, { en: string; ar: string }>;
  return map[token] ?? { en: token, ar: token };
}

export function isTokenAllowedForKey(
  key: DmTemplateKey,
  token: string,
  activeServiceCount?: number,
): boolean {
  const spec = DM_TEMPLATE_SPECS[key];
  if (spec.allowedTokens.includes(token as DmTemplateToken)) return true;
  if (key !== 'greeting') return false;
  const dyn = parseDynamicServiceToken(token);
  if (!dyn) return false;
  if (typeof activeServiceCount === 'number' && activeServiceCount > 0) {
    return dyn.index <= activeServiceCount;
  }
  return true;
}

export function getDmTemplateMaxLength(
  key: DmTemplateKey,
  activeServiceCount = 0,
  baseMaxLength = 900,
): number {
  if (key === 'greeting' && activeServiceCount > 0) {
    return Math.max(baseMaxLength, Math.min(6000, 450 + activeServiceCount * 85));
  }
  return baseMaxLength;
}

export function buildGreetingDefaultTemplate(serviceCount: number, lang: DmTemplateLang): string {
  const count = Math.min(Math.max(0, Math.floor(serviceCount)), MAX_DYNAMIC_SERVICE_TOKENS);
  if (count <= 0) {
    if (lang === 'ar') {
      return 'أهلاً {client_name}! مرحباً بك في {store_name}.\nدي خدماتنا المتاحة:\n{services_list}\n\nاكتب رقم الخدمة أو اسمها للحجز.';
    }
    return 'Hi {client_name}! Welcome to {store_name}.\nHere are our services:\n{services_list}\n\nReply with the service number or name to book.';
  }
  const lines = Array.from(
    { length: count },
    (_, idx) => `${idx + 1}. {service_${idx + 1}} — {service_${idx + 1}_price}`,
  ).join('\n');
  if (lang === 'ar') {
    return `أهلاً {client_name}! مرحباً بك في {store_name}.\nدي خدماتنا المتاحة:\n${lines}\n\nاكتب رقم الخدمة أو اسمها للحجز.`;
  }
  return `Hi {client_name}! Welcome to {store_name}.\nHere are our services:\n${lines}\n\nReply with the service number or name to book.`;
}

export function buildDynamicServiceTokenValues(
  services: ReadonlyArray<{
    title: string;
    totalPrice: number;
    currency: CurrencyCode;
    durationMinutes: number;
  }>,
  lang: DmTemplateLang,
): Record<string, string> {
  const out: Record<string, string> = {};
  const capped = services.slice(0, MAX_DYNAMIC_SERVICE_TOKENS);
  for (let i = 0; i < capped.length; i++) {
    const svc = capped[i];
    const n = i + 1;
    out[`service_${n}`] = svc.title;
    out[`service_${n}_price`] = formatDmServiceMeta({
      totalPrice: svc.totalPrice,
      currency: svc.currency,
      durationMinutes: svc.durationMinutes,
      lang,
    });
  }
  return out;
}

export function buildGreetingDynamicTokens(serviceCount: number): DmTemplateToken[] {
  const count = Math.min(Math.max(0, Math.floor(serviceCount)), MAX_DYNAMIC_SERVICE_TOKENS);
  const tokens: DmTemplateToken[] = [];
  for (let i = 1; i <= count; i++) {
    tokens.push(`service_${i}` as DmTemplateToken);
    tokens.push(`service_${i}_price` as DmTemplateToken);
  }
  return tokens;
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
  const allowsDynamicServices = allowedSet.has('services_list');
  const rawLines = normalized.split('\n');

  return rawLines.map((line, index) => {
    if (!line) return { index, segments: [{ kind: 'text', value: '' }] };
    const segments: DmPreviewSegment[] = [];
    let lastPos = 0;
    const re = /\{([a-z0-9_]+)\}/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(line)) !== null) {
      const tokenName = (m[1] ?? '').trim();
      const isAllowed =
        allowedSet.has(tokenName) ||
        (allowsDynamicServices && parseDynamicServiceToken(tokenName) !== null);
      if (!isAllowed) continue;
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
    const rawVal = opts.values[tok as keyof DmTemplateRenderValues];
    const sampleVal = typeof rawVal === 'string' ? rawVal.trim() : '';
    if (sampleVal.length >= 3 && lowerLiteral.includes(sampleVal.toLowerCase())) {
      const labels = getDmTokenLabels(tok);
      warnings.push({
        token: tok,
        matchedSample: sampleVal,
        labelEn: labels.en,
        labelAr: labels.ar,
      });
    }
  }

  // Catch hardcoded titles or prices replacing dynamic {service_i} / {service_i_price} chips
  if (opts.key === 'greeting' && opts.values.dynamicValues) {
    for (const [tok, rawSample] of Object.entries(opts.values.dynamicValues)) {
      if (!parseDynamicServiceToken(tok)) continue;
      if (lowerDraft.includes(`{${tok}}`)) continue;
      const sampleVal = String(rawSample ?? '').trim();
      if (sampleVal.length >= 3 && lowerLiteral.includes(sampleVal.toLowerCase())) {
        const labels = getDmTokenLabels(tok);
        if (!warnings.some((w) => w.token === tok)) {
          warnings.push({
            token: tok as DmTemplateToken,
            matchedSample: sampleVal,
            labelEn: labels.en,
            labelAr: labels.ar,
          });
        }
      }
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
  activeServiceCount?: number;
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

  let sanitized = sanitizeDmTemplateText(input.bodyText);
  if (isButtonTemplateKey(keyRaw)) {
    sanitized = sanitized.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  }
  if (!sanitized) {
    return { ok: false, error: 'Message text cannot be empty.' };
  }

  const spec = DM_TEMPLATE_SPECS[keyRaw];
  // Reject unclosed braces & any placeholder token not allowlisted for this key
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

  let maxReferencedServiceIdx = 0;
  const tokenMatches = sanitized.matchAll(/\{([^}]*)\}/g);
  for (const m of tokenMatches) {
    const tokenName = (m[1] ?? '').trim();
    if (!tokenName || !isTokenAllowedForKey(keyRaw, tokenName, input.activeServiceCount)) {
      return {
        ok: false,
        error: `Unknown or unsupported placeholder "{${tokenName}}" for "${keyRaw}".`,
      };
    }
    const dyn = parseDynamicServiceToken(tokenName);
    if (dyn && dyn.index > maxReferencedServiceIdx) {
      maxReferencedServiceIdx = dyn.index;
    }
  }

  const effectiveServiceCount =
    typeof input.activeServiceCount === 'number' && input.activeServiceCount > 0
      ? input.activeServiceCount
      : maxReferencedServiceIdx;
  const maxLength = getDmTemplateMaxLength(keyRaw, effectiveServiceCount, spec.maxLength);
  const measuredLength = isButtonTemplateKey(keyRaw)
    ? Array.from(sanitized).length
    : sanitized.length;
  if (measuredLength > maxLength) {
    return {
      ok: false,
      error: isButtonTemplateKey(keyRaw)
        ? `Button label is too long (${measuredLength}/${maxLength} characters max per Meta IG limit).`
        : `Message is too long (${measuredLength}/${maxLength} characters max).`,
    };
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
  dynamicValues?: Record<string, string>;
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

  let templateToRender = rawTemplate;
  const usedTokens = new Set<DmTemplateToken>();
  const usedDynamicIndices = new Set<number>();

  // Before substituting tokens on greeting, if custom template uses indexed {service_i} tokens
  // (and not {services_list}), splice any newly added active services right after the last service line
  // so they appear above the trailing CTA instead of at the bottom.
  if (
    opts.key === 'greeting' &&
    !templateToRender.includes('{services_list}') &&
    /\{service_[1-9]\d{0,2}(?:_price)?\}/i.test(templateToRender) &&
    opts.values.dynamicValues
  ) {
    const referencedInTemplate = new Set<number>();
    for (const m of templateToRender.matchAll(/\{service_([1-9]\d{0,2})(?:_price)?\}/gi)) {
      const idx = Number(m[1]);
      if (Number.isInteger(idx) && idx >= 1) referencedInTemplate.add(idx);
    }
    const missingLines: string[] = [];
    for (let idx = 1; idx <= MAX_DYNAMIC_SERVICE_TOKENS; idx++) {
      const title = opts.values.dynamicValues[`service_${idx}`];
      if (!title) break;
      if (!referencedInTemplate.has(idx)) {
        missingLines.push(`${idx}. {service_${idx}} — {service_${idx}_price}`);
      }
    }
    if (missingLines.length > 0) {
      const lines = templateToRender.split('\n');
      let lastServiceLine = -1;
      for (let i = 0; i < lines.length; i++) {
        if (/\{service_[1-9]\d{0,2}(?:_price)?\}/i.test(lines[i])) {
          lastServiceLine = i;
        }
      }
      if (lastServiceLine >= 0) {
        lines.splice(lastServiceLine + 1, 0, ...missingLines);
        templateToRender = lines.join('\n');
      }
    }
  }

  let rendered = templateToRender.replace(/\{([a-z0-9_]+)\}/gi, (full, rawToken: string) => {
    const token = rawToken.trim();
    if (!allowedSet.has(token)) {
      if (opts.key === 'greeting') {
        const dyn = parseDynamicServiceToken(token);
        if (dyn) {
          usedTokens.add(token as DmTemplateToken);
          usedDynamicIndices.add(dyn.index);
          const dynVal = opts.values.dynamicValues?.[token];
          return typeof dynVal === 'string' ? dynVal : '';
        }
      }
      return full;
    }
    usedTokens.add(token as DmTemplateToken);
    const val = opts.values[token as keyof DmTemplateRenderValues];
    return typeof val === 'string' ? val : '';
  });

  // Tidy whitespace around omitted optional {client_name} or blank tokens
  if (!opts.values.client_name?.trim()) {
    rendered = rendered
      .replace(/👋\s*أهلاً\s+بك\s+في/g, '👋 أهلاً بك في')
      .replace(/👋\s*أهلاً\s+في/g, '👋 أهلاً بك في')
      .replace(/أهلاً\s+!\s*/g, 'أهلاً! ')
      .replace(/^أهلاً\s+في/gm, 'أهلاً بك في')
      .replace(/👋\s*Welcome\s+to/g, '👋 Welcome to')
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

  if (opts.key === 'greeting' && opts.values.services_list) {
    if (!usedTokens.has('services_list') && usedDynamicIndices.size === 0) {
      appended.push(opts.values.services_list);
    } else if (!usedTokens.has('services_list') && opts.values.dynamicValues) {
      const missingLines: string[] = [];
      for (let idx = 1; idx <= MAX_DYNAMIC_SERVICE_TOKENS; idx++) {
        const title = opts.values.dynamicValues[`service_${idx}`];
        if (!title) break;
        if (!usedDynamicIndices.has(idx)) {
          const price = opts.values.dynamicValues[`service_${idx}_price`];
          missingLines.push(price ? `${idx}. ${title} — ${price}` : `${idx}. ${title}`);
        }
      }
      if (missingLines.length > 0) {
        appended.push(missingLines.join('\n'));
      }
    }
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

  if (opts.key === 'booking_submitted_dm' || opts.key === 'qr_confirm_dm') {
    const missingBooking =
      (opts.values.service_name && !usedTokens.has('service_name')) ||
      (opts.values.date && !usedTokens.has('date')) ||
      (opts.values.time && !usedTokens.has('time'));
    if (missingBooking) {
      if (opts.values.service_name) appended.push(`✨ ${opts.values.service_name}`);
      if (opts.values.date) appended.push(`📅 ${opts.values.date}`);
      if (opts.values.time) appended.push(`🕒 ${opts.values.time}`);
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
