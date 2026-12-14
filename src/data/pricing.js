// ============================================================================
// CONFIGURATION: Replace with your WhatsApp business number (country code + number, no '+' or spaces)
// ============================================================================
export const WHATSAPP_NUMBER = '201286667988';

export const CROWD_TIERS = {
  '2k': {
    id: '2k',
    headcount: 2000,
    customPlasticEgp: 16000,
    customTyvekLabel: {
      en: '~EGP 9,755',
      ar: '~9,755 ج.م',
    },
    customTyvekMidEgp: 9755,
    plainTyvekLabel: {
      en: '~EGP 5,200 – 5,420',
      ar: '~5,200 – 5,420 ج.م',
    },
    plainTyvekMidEgp: 5310,
    digitalPackageId: 'growth',
    digitalPriceEgp: 7500,
    savingsVsPlasticEgp: 8500,
    savingsVsTyvekEgp: 2255,
  },
  '5k': {
    id: '5k',
    headcount: 5000,
    customPlasticEgp: 40000,
    customTyvekLabel: {
      en: '~EGP 27,100',
      ar: '~27,100 ج.م',
    },
    customTyvekMidEgp: 27100,
    plainTyvekLabel: {
      en: '~EGP 13,000 – 13,550',
      ar: '~13,000 – 13,550 ج.م',
    },
    plainTyvekMidEgp: 13275,
    digitalPackageId: 'standard',
    digitalPriceEgp: 14500,
    savingsVsPlasticEgp: 25500,
    savingsVsTyvekEgp: 12600,
  },
  '10k': {
    id: '10k',
    headcount: 10000,
    customPlasticEgp: 80000,
    customTyvekLabel: {
      en: '~EGP 48,800 – 54,200',
      ar: '~48,800 – 54,200 ج.م',
    },
    customTyvekMidEgp: 51500,
    plainTyvekLabel: {
      en: '~EGP 26,000 – 27,100',
      ar: '~26,000 – 27,100 ج.م',
    },
    plainTyvekMidEgp: 26550,
    digitalPackageId: 'mega',
    digitalPriceEgp: 19500,
    savingsVsPlasticEgp: 60500,
    savingsVsTyvekEgp: 32000,
  },
};

export const PACKAGES = {
  growth: {
    id: 'growth',
    priceEgp: 7500,
    capacity: 2000,
  },
  standard: {
    id: 'standard',
    priceEgp: 14500,
    capacity: 5000,
  },
  mega: {
    id: 'mega',
    priceEgp: 19500,
    capacity: 10000,
  },
};

export const CITATIONS = [
  {
    id: 'wise',
    name: 'Wise Printing EG',
    url: 'https://wiseprintingeg.com/en/products/printing-on-plastic-wristband',
    benchmark: {
      en: 'EGP 8.00 / unit for custom-printed plastic (PVC) wristbands',
      ar: '8.00 جنيه للوحدة — أساور بلاستيك (PVC) مطبوعة حسب الطلب',
    },
  },
  {
    id: 'alamia',
    name: 'Alamia Bands (Obour City)',
    url: 'https://alamiabands.com/tyvek-wristbands/',
    benchmark: {
      en: '500–1,000 minimum order quantity, 50% upfront deposit, 3–4 business days production',
      ar: 'حد أدنى للطلب 500–1,000 أسورة، عربون 50% مقدم، وتنفيذ خلال 3–4 أيام عمل',
    },
  },
  {
    id: 'myzone',
    name: 'MyZone Printing',
    url: 'https://myzoneprinting.com/wristband-printing/tyvek-wristbands/plain-wristbands/',
    benchmark: {
      en: '$0.048–$0.050 / unit plain unprinted Tyvek (~EGP 2.60–2.71); $0.21+ plain vinyl',
      ar: '0.048–0.050 دولار لتايفك سادة (~2.60–2.71 ج.م)؛ ومن 0.21 دولار للفينيل السادة',
    },
  },
  {
    id: 'comtix',
    name: 'Comtix',
    url: 'https://comtix.com/product/tyvek-wristbands/',
    benchmark: {
      en: '$0.09 / unit custom-printed Tyvek wholesale (2,000 pcs) before shipping & customs',
      ar: '0.09 دولار للوحدة لتايفك مطبوع جملة (2,000 قطعة) قبل الشحن والجمارك',
    },
  },
  {
    id: 'pinpops',
    name: 'Pinpops',
    url: 'https://pinpops.com/en/shop/tyvek-wristband/990913/',
    benchmark: {
      en: '$0.10–$0.15 / unit custom-printed Tyvek wholesale',
      ar: '0.10–0.15 دولار للوحدة لأساور تايفك مطبوعة جملة',
    },
  },
  {
    id: 'ubuy',
    name: 'Ubuy Egypt',
    url: 'https://www.ubuy.com.eg',
    benchmark: {
      en: 'EGP 1,324 per 100-pack custom Tyvek retail benchmark',
      ar: '1,324 ج.م للعبوة (100 أسورة تايفك) — مرجع التجزئة المحلي',
    },
  },
];

export function formatEgp(amount, lang = 'en') {
  const formatted = new Intl.NumberFormat('en-US').format(amount);
  return lang === 'ar' ? `${formatted} ج.م` : `EGP ${formatted}`;
}

export function buildWhatsAppUrl({ lang, crowdId, gateId, packageId }) {
  const tier = CROWD_TIERS[crowdId] || CROWD_TIERS['10k'];
  const pkg = PACKAGES[packageId] || PACKAGES[tier.digitalPackageId];

  const crowdText = {
    '2k': lang === 'ar' ? 'حتى 2,000 زائر' : 'Up to 2,000 visitors',
    '5k': lang === 'ar' ? 'حتى 5,000 زائر' : 'Up to 5,000 visitors',
    '10k': lang === 'ar' ? 'حتى 10,000 زائر' : 'Up to 10,000 visitors',
  }[tier.id];

  const gateText = {
    '1-2': lang === 'ar' ? '1–2 بوابة' : '1–2 gates',
    '3-4': lang === 'ar' ? '3–4 بوابات' : '3–4 gates',
    '5+': lang === 'ar' ? '5+ بوابات' : '5+ gates',
  }[gateId || '3-4'];

  const pkgName = {
    growth: lang === 'ar' ? 'باقة النمو (حتى 2,000 تذكرة)' : 'Growth Bazaar (Up to 2,000 Passes)',
    standard: lang === 'ar' ? 'الباقة القياسية (حتى 5,000 تذكرة)' : 'Standard Bazaar (Up to 5,000 Passes)',
    mega: lang === 'ar' ? 'باقة الميجا بازار (حتى 10,000 تذكرة)' : 'Mega Bazaar (Up to 10,000 Passes)',
  }[pkg.id];

  const message =
    lang === 'ar'
      ? `مرحباً، أراجع عرض التذاكر الرقمية (Apple & Google Wallet) لفعاليات بازار أنوار الخرطوم:\n• حجم الجمهور المتوقع: ${crowdText}\n• عدد البوابات: ${gateText}\n• الباقة المقترحة: ${pkgName} (${formatEgp(pkg.priceEgp, 'ar')})\nنود تنسيق مكالمة سريعة للبدء.`
      : `Hello, we reviewed the Apple & Google Wallet Digital Pass proposal for Khartoum Lights Bazaar:\n• Expected Crowd: ${crowdText}\n• Entry Gates: ${gateText}\n• Recommended Package: ${pkgName} (${formatEgp(pkg.priceEgp, 'en')})\nLet's schedule a quick kickoff call.`;

  return `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(message)}`;
}
