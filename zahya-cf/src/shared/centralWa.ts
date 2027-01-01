import type {
  CentralWaAutomationStep,
  CentralWaFlowTemplates,
  CentralWaStepTrigger,
  CentralWaTemplateButton,
} from './types.ts';

export const ZERNIO_FREE_MONTHLY_OUTBOUND = 10_000;
export const ZERNIO_OVERAGE_PER_10K_USD = 1;
export const CF_FREE_CRON_SUBREQUEST_LIMIT = 50;
export const CF_PAID_CRON_SUBREQUEST_LIMIT = 10_000;
export const CLERK_FREE_MRU_LIMIT = 50_000;
export const META_TIER_OPTIONS = [250, 2000, 10000, 100000] as const;

export const CANCEL_RESCUE_PRESETS: ReadonlyArray<{
  id: string;
  labelEn: string;
  labelAr: string;
  text: string;
}> = [
  {
    id: 'discount_10',
    labelEn: '10% off if rescheduled',
    labelAr: 'خصم 10% عند تعديل الموعد',
    text: '10% off your rescheduled appointment / خصم 10% عند تعديل الموعد',
  },
  {
    id: 'discount_15',
    labelEn: '15% off if rescheduled',
    labelAr: 'خصم 15% عند تعديل الموعد',
    text: '15% off your rescheduled appointment / خصم 15% عند تعديل الموعد',
  },
  {
    id: 'free_addon',
    labelEn: 'Complimentary add-on',
    labelAr: 'إضافة مجانية مع الموعد الجديد',
    text: 'Complimentary add-on when you reschedule / إضافة مجانية عند تغيير الموعد',
  },
  {
    id: 'keep_deposit',
    labelEn: 'Keep deposit toward new date',
    labelAr: 'الاحتفاظ بالعربون لموعد آخر مجاناً',
    text: 'Transfer your booking & deposit to any new date for free / نقل الحجز والعربون لموعد آخر مجاناً',
  },
];

export const DEFAULT_CENTRAL_WA_STEPS: CentralWaAutomationStep[] = [
  {
    id: 'step_booking_pending',
    trigger: 'booking_pending',
    label: 'Booking Received (Pending Review)',
    enabled: true,
    sortOrder: 0,
    offsetMinutes: 0,
    templateName: 'zahya_booking_pending',
    templateLang: 'ar',
    category: 'UTILITY',
    bodyText:
      'أهلاً {{1}}! تم استلام طلب حجزك في {{2}} عبر زهية.\nالخدمة: {{3}}\nالموعد: {{4}} الساعة {{5}}\nبمجرد تأكيد الإدارة سيتم إرسال كود الدخول (QR) هنا تلقائياً.',
    buttons: [],
  },
  {
    id: 'step_booking_confirmed_qr',
    trigger: 'booking_confirmed_qr',
    label: 'Booking Confirmed + QR Pass',
    enabled: true,
    sortOrder: 1,
    offsetMinutes: 0,
    templateName: 'zahya_qr_confirm',
    templateLang: 'ar',
    category: 'UTILITY',
    bodyText:
      'تم تأكيد حجزك في {{2}} بنجاح!\nالعميل: {{1}}\nالخدمة: {{3}}\nالموعد: {{4}} الساعة {{5}}\nاضغط بالأسفل لفتح بطاقة الدخول (QR) وموقع الاستوديو.',
    buttons: [
      {
        type: 'url',
        text: 'فتح كود QR 🎟️',
        url: 'https://www.zahya.tech/check-in/{{1}}',
      },
    ],
  },
  {
    id: 'step_appointment_reminder',
    trigger: 'appointment_reminder',
    label: 'Appointment Reminder (with Reschedule/Cancel)',
    enabled: true,
    sortOrder: 2,
    offsetMinutes: 24 * 60,
    templateName: 'zahya_appointment_reminder',
    templateLang: 'ar',
    category: 'UTILITY',
    bodyText:
      'تذكير بموعدك القادم في {{2}}!\nأهلاً {{1}}، نذكّرك بموعد {{3}} يوم {{4}} الساعة {{5}}.\nهل ستحضر في الموعد؟',
    buttons: [
      { type: 'quick_reply', text: 'تأكيد الحضور ✅' },
      { type: 'quick_reply', text: 'تعديل الموعد 📅' },
      { type: 'quick_reply', text: 'إلغاء الحجز ❌' },
    ],
  },
  {
    id: 'step_post_visit_review',
    trigger: 'post_visit_review',
    label: 'Post-Visit Review & Feedback',
    enabled: true,
    sortOrder: 3,
    offsetMinutes: 2 * 60,
    templateName: 'zahya_visit_review',
    templateLang: 'ar',
    category: 'UTILITY',
    bodyText: 'أهلاً {{1}}! شكراً لزيارتك {{2}} لخدمة {{3}} يوم {{4}}.\nكيف كانت تجربتك معنا؟',
    buttons: [
      { type: 'quick_reply', text: 'ممتازة ⭐' },
      { type: 'quick_reply', text: 'جيدة 👌' },
      { type: 'quick_reply', text: 'ملاحظة للتحسين 💬' },
    ],
  },
];

export const DEFAULT_CENTRAL_WA_FLOWS: CentralWaFlowTemplates = {
  cancelRescueOfferAr:
    'نأسف لإلغاء موعدك في {store_name} 💛\nقبل الإلغاء، {store_name} بيقدملك عرض خاص لو حبيت تغيّر الموعد بدل الإلغاء:\n🎁 {incentive}\n\nتحب تنقل موعدك ليوم تاني وتستفيد بالعرض؟',
  cancelRescueOfferEn:
    'We are sorry you need to cancel at {store_name} 💛\nBefore cancelling, {store_name} would love to offer you:\n🎁 {incentive}\n\nWould you like to reschedule to another day and keep this offer?',
  cancelConfirmedAr:
    'تم إلغاء حجزك في {store_name} بنجاح وإتاحة الموعد. يسعدنا استقبالك في أي وقت لاحقاً 🌿',
  cancelConfirmedEn:
    'Your booking at {store_name} has been cancelled and the slot is now freed. We hope to see you another time 🌿',
  confirmThanksAr:
    'ممتاز! تم تأكيد حضورك في {store_name} ✅\nننتظرك في موعدك، وأبرز كود الـ QR عند الوصول.',
  confirmThanksEn:
    'Awesome! Your attendance at {store_name} is confirmed ✅\nSee you soon — show your QR Pass when you arrive.',
  reviewAmazingFollowupAr:
    'سعداء جداً إن تجربتك في {store_name} كانت ممتازة ⭐\nإيه أكتر حاجة عجبتك في الزيارة؟ (اكتب ردك هنا وسنوصّله للفريق)',
  reviewAmazingFollowupEn:
    'So glad you loved your visit at {store_name} ⭐\nWhat stood out most? Reply here and we will share it with the team!',
  reviewFineFollowupAr:
    'شكراً لتقييمك لتجربتك في {store_name} 👌\nإيه اللي عجبك وإيه اللي نقدر نحسّنه المرة الجاية؟ (ردك يصل للإدارة مباشرة)',
  reviewFineFollowupEn:
    'Thanks for rating {store_name} 👌\nWhat went well and what could be even better next time? Your reply goes directly to the team.',
  reviewFeedbackFollowupAr:
    'يهمنا جداً رأيك في {store_name} 💬\nمن فضلك اكتب لنا إيه اللي محتاج تحسين عشان نصلّحه ونقدملك تجربة أفضل:',
  reviewFeedbackFollowupEn:
    'Your feedback matters to {store_name} 💬\nPlease tell us what needs improvement so the studio can make it right:',
  reviewSavedThanksAr:
    'شكراً لمشاركتك رأيك! تم إرسال ملاحظاتك إلى إدارة {store_name} 🤍',
  reviewSavedThanksEn:
    'Thank you for sharing! Your feedback has been sent directly to {store_name} 🤍',
};

export interface MetaTemplateSeedSpec {
  name: string;
  trigger: CentralWaStepTrigger;
  category: 'UTILITY';
  language: 'ar' | 'en';
  components: Array<Record<string, unknown>>;
}

export const SAMPLE_TEMPLATE_VARS_AR = ['سلمى', 'أتيليه نورا', 'سشوار', 'السبت 3 يناير', '14:00'] as const;
export const SAMPLE_TEMPLATE_VARS_EN = ['Salma', 'Atelier Noura', 'Blowout', 'Sat Jan 3', '14:00'] as const;

export function countTemplateParamSlots(
  bodyText: string,
  buttons?: CentralWaTemplateButton[],
): { maxBodyVar: number; hasDynamicUrlButton: boolean } {
  let maxBodyVar = 0;
  const re = /\{\{(\d+)\}\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(bodyText || '')) !== null) {
    const idx = Number(m[1]);
    if (Number.isFinite(idx) && idx > maxBodyVar && idx <= 10) {
      maxBodyVar = idx;
    }
  }
  const hasDynamicUrlButton = (buttons ?? []).some(
    (b) => b.type === 'url' && typeof b.url === 'string' && b.url.includes('{{1}}'),
  );
  return { maxBodyVar, hasDynamicUrlButton };
}

export function buildMetaTemplateComponents(
  bodyText: string,
  buttons: CentralWaTemplateButton[] | undefined,
  lang: 'ar' | 'en',
): Array<Record<string, unknown>> {
  const cleanBody = (bodyText || '').trim();
  const { maxBodyVar } = countTemplateParamSlots(cleanBody, buttons);
  const samples = lang === 'en' ? SAMPLE_TEMPLATE_VARS_EN : SAMPLE_TEMPLATE_VARS_AR;

  const bodyComp: Record<string, unknown> = {
    type: 'body',
    text: cleanBody,
  };
  if (maxBodyVar > 0) {
    const row: string[] = [];
    for (let i = 0; i < maxBodyVar; i++) {
      row.push(samples[i] ?? (lang === 'en' ? `Value ${i + 1}` : `قيمة ${i + 1}`));
    }
    bodyComp.example = { body_text: [row] };
  }

  const components: Array<Record<string, unknown>> = [bodyComp];

  const cleanButtons = (buttons ?? [])
    .filter((b) => b && typeof b.text === 'string' && b.text.trim())
    .slice(0, 3)
    .map((b) => {
      const label = Array.from(b.text.trim()).slice(0, 25).join('').trim();
      if (b.type === 'url' && typeof b.url === 'string' && /^https?:\/\//i.test(b.url.trim())) {
        const cleanUrl = b.url.trim();
        return {
          type: 'url',
          text: label,
          url: cleanUrl,
          ...(cleanUrl.includes('{{1}}') ? { example: ['qr_sample123'] } : {}),
        };
      }
      return {
        type: 'quick_reply',
        text: label,
      };
    });

  if (cleanButtons.length > 0) {
    components.push({
      type: 'buttons',
      buttons: cleanButtons,
    });
  }

  return components;
}

export const DEFAULT_META_TEMPLATES_SEED: readonly MetaTemplateSeedSpec[] = DEFAULT_CENTRAL_WA_STEPS.map(
  (step) => ({
    name: step.templateName,
    trigger: step.trigger,
    category: 'UTILITY',
    language: step.templateLang,
    components: buildMetaTemplateComponents(step.bodyText || '', step.buttons, step.templateLang),
  }),
);

export function normalizeWhatsappE164(raw: string | null | undefined, defaultCountry: 'EG' | 'SD' = 'EG'): string {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
  if (!cleaned || cleaned.startsWith('@') || cleaned.startsWith('ig:')) return '';

  const hasPlus = cleaned.startsWith('+');
  const digits = cleaned.replace(/\D/g, '');
  if (digits.length < 9 || digits.length > 15) return '';

  if (hasPlus) return `+${digits}`;
  if (digits.startsWith('00') && digits.length >= 11) {
    return `+${digits.slice(2)}`;
  }
  // Egyptian local mobile: 010/011/012/015 + 8 digits (11 digits)
  if (/^01[0125]\d{8}$/.test(digits)) {
    return `+20${digits.slice(1)}`;
  }
  // Already prefixed 201...
  if (/^201[0125]\d{8}$/.test(digits)) {
    return `+${digits}`;
  }
  // Sudanese local mobile: 09xxxxxxxx or 01xxxxxxxx (10 digits)
  if (defaultCountry === 'SD' && /^0[19]\d{8}$/.test(digits)) {
    return `+249${digits.slice(1)}`;
  }
  if (/^249\d{9}$/.test(digits)) {
    return `+${digits}`;
  }
  // Gulf / common international without leading +
  if (/^(?:966|971|965|974|973|968|962|961|1|44|49|33)\d{7,12}$/.test(digits)) {
    return `+${digits}`;
  }
  if (digits.length === 10 && digits.startsWith('1')) {
    return `+20${digits}`;
  }
  return `+${digits}`;
}

export function detectPhoneCountryCode(phoneE164: string): 'EG' | 'SD' | 'SA' | 'AE' | 'OTHER' {
  const digits = phoneE164.replace(/\D/g, '');
  if (digits.startsWith('20')) return 'EG';
  if (digits.startsWith('249')) return 'SD';
  if (digits.startsWith('966')) return 'SA';
  if (digits.startsWith('971')) return 'AE';
  return 'OTHER';
}

export function estimateMetaTemplateCostUsd(
  phoneE164: string,
  category: 'UTILITY' | 'MARKETING' | 'SERVICE_FREE',
): number {
  if (category === 'SERVICE_FREE') return 0;
  const cc = detectPhoneCountryCode(phoneE164);
  if (category === 'MARKETING') {
    if (cc === 'EG') return 0.0644;
    if (cc === 'SD') return 0.0225;
    if (cc === 'SA' || cc === 'AE') return 0.0576;
    return 0.04;
  }
  // UTILITY rates (Meta per-message rates)
  if (cc === 'EG') return 0.0036;
  if (cc === 'SD') return 0.004;
  if (cc === 'SA') return 0.0107;
  if (cc === 'AE') return 0.0157;
  return 0.005;
}

export function normalizeCentralWaSteps(raw: unknown): CentralWaAutomationStep[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    return DEFAULT_CENTRAL_WA_STEPS.map((s) => ({ ...s }));
  }
  const validTriggers = new Set<CentralWaStepTrigger>([
    'booking_pending',
    'booking_confirmed_qr',
    'appointment_reminder',
    'post_visit_review',
  ]);
  const out: CentralWaAutomationStep[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i] as Record<string, unknown> | null;
    if (!item || typeof item !== 'object') continue;
    const trigger = String(item.trigger ?? '').trim() as CentralWaStepTrigger;
    if (!validTriggers.has(trigger)) continue;
    const fallback = DEFAULT_CENTRAL_WA_STEPS.find((d) => d.trigger === trigger) ?? DEFAULT_CENTRAL_WA_STEPS[0];
    const id = String(item.id ?? fallback.id).trim().slice(0, 64) || `step_${trigger}_${i}`;
    const label = String(item.label ?? fallback.label).trim().slice(0, 120) || fallback.label;
    const enabled = item.enabled !== false;
    const offsetRaw = Number(item.offsetMinutes);
    const offsetMinutes = Number.isFinite(offsetRaw)
      ? Math.max(0, Math.min(14 * 24 * 60, Math.round(offsetRaw)))
      : fallback.offsetMinutes;
    const templateName =
      String(item.templateName ?? fallback.templateName)
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_]/g, '_')
        .slice(0, 80) || fallback.templateName;
    const templateLang = String(item.templateLang ?? fallback.templateLang).trim() === 'en' ? 'en' : 'ar';
    const category = String(item.category ?? 'UTILITY').toUpperCase() === 'MARKETING' ? 'MARKETING' : 'UTILITY';
    const rawBody = typeof item.bodyText === 'string' ? item.bodyText.trim().slice(0, 1024) : '';
    const bodyText = rawBody || fallback.bodyText || '';
    const buttons: CentralWaTemplateButton[] = Array.isArray(item.buttons)
      ? item.buttons
          .map((btn): CentralWaTemplateButton | null => {
            if (!btn || typeof btn !== 'object') return null;
            const b = btn as Record<string, unknown>;
            const type: 'quick_reply' | 'url' =
              String(b.type ?? '').toLowerCase() === 'url' ? 'url' : 'quick_reply';
            const text = Array.from(String(b.text ?? '').trim()).slice(0, 25).join('').trim();
            if (!text) return null;
            const url = type === 'url' && typeof b.url === 'string' ? b.url.trim().slice(0, 300) : undefined;
            return { type, text, ...(url ? { url } : {}) };
          })
          .filter((b): b is CentralWaTemplateButton => b !== null)
          .slice(0, 3)
      : (fallback.buttons ?? []).map((b) => ({ ...b }));
    out.push({
      id,
      trigger,
      label,
      enabled,
      sortOrder: out.length,
      offsetMinutes,
      templateName,
      templateLang,
      category,
      bodyText,
      buttons,
    });
  }
  return out.length > 0
    ? out
    : DEFAULT_CENTRAL_WA_STEPS.map((s) => ({ ...s, buttons: (s.buttons ?? []).map((b) => ({ ...b })) }));
}

export function normalizeCentralWaFlows(raw: unknown): CentralWaFlowTemplates {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const pick = (key: keyof CentralWaFlowTemplates): string => {
    const val = typeof input[key] === 'string' ? input[key].trim().slice(0, 900) : '';
    return val || DEFAULT_CENTRAL_WA_FLOWS[key];
  };
  return {
    cancelRescueOfferAr: pick('cancelRescueOfferAr'),
    cancelRescueOfferEn: pick('cancelRescueOfferEn'),
    cancelConfirmedAr: pick('cancelConfirmedAr'),
    cancelConfirmedEn: pick('cancelConfirmedEn'),
    confirmThanksAr: pick('confirmThanksAr'),
    confirmThanksEn: pick('confirmThanksEn'),
    reviewAmazingFollowupAr: pick('reviewAmazingFollowupAr'),
    reviewAmazingFollowupEn: pick('reviewAmazingFollowupEn'),
    reviewFineFollowupAr: pick('reviewFineFollowupAr'),
    reviewFineFollowupEn: pick('reviewFineFollowupEn'),
    reviewFeedbackFollowupAr: pick('reviewFeedbackFollowupAr'),
    reviewFeedbackFollowupEn: pick('reviewFeedbackFollowupEn'),
    reviewSavedThanksAr: pick('reviewSavedThanksAr'),
    reviewSavedThanksEn: pick('reviewSavedThanksEn'),
  };
}

export function buildStoreWhatsAppGreetingSamples(storeName: string, storeUrl: string): {
  ar: string;
  en: string;
} {
  return {
    ar: `أهلاً بك في ${storeName} ✨\nلمعرفة الأسعار والخدمات المتاحة وحجز موعدك فوراً في ثوانٍ، اضغط على الرابط التالي:\n${storeUrl}\n\nسيصلك تأكيد الحجز وكود الدخول (QR) والتذكير تلقائياً على واتساب ✅`,
    en: `Welcome to ${storeName} ✨\nBrowse our services, prices & book your appointment online in seconds:\n${storeUrl}\n\nYou'll receive your confirmation, QR Check-In Pass & reminder automatically on WhatsApp ✅`,
  };
}
