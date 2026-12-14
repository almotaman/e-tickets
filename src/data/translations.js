export const translations = {
  en: {
    brand: {
      name: 'Khartoum Lights',
      sub: 'Digital Event Pass System',
      badge: 'Turnkey Wallet Ticketing',
    },
    nav: {
      stepOf: 'Step {current} of {total}',
      proposal: 'Final Proposal',
      switchLang: 'العربية',
      back: 'Back',
      next: 'Continue',
      viewProposal: 'View Full Proposal',
      restart: 'Start Over',
      citations: 'Market Citations',
    },
    langSelector: {
      eyebrow: 'Interactive Operational & Cost Diagnostic',
      title: 'Khartoum Lights Bazaar',
      subtitle:
        'See how replacing physical wristbands with Apple Wallet & Google Wallet passes cuts entry costs, eliminates gate queues, and builds a reusable visitor database.',
      choosePrompt: 'Select your preferred language to begin',
      arLabel: 'العربية',
      arSub: 'تجربة تفاعلية كاملة باللغة العربية',
      enLabel: 'English',
      enSub: 'Full interactive diagnostic in English',
    },
    labels: {
      painPoint: 'The Hidden Cost & Friction',
      solution: 'Digital Wallet Pass Solution',
      selectHint: 'Select an option below to reveal the operational breakdown',
    },
    steps: {
      crowd: {
        title: 'Expected Crowd Size',
        question: 'How many visitors do you expect at the next Khartoum Lights bazaar?',
        options: [
          { id: '2k', label: '2,000 – 3,000 visitors', meta: 'Boutique / Growth edition' },
          { id: '5k', label: '5,000 visitors', meta: 'Mid-scale weekend bazaar' },
          { id: '10k', label: '10,000+ visitors', meta: 'Full-scale mega bazaar' },
        ],
        pain: {
          plasticLabel: 'Custom Plastic PVC (Wise Printing EG · EGP 8.00/band)',
          customTyvekLabel: 'Custom Tyvek "Paper" (Comtix / Pinpops · $0.09–$0.12/band)',
          plainTyvekLabel: 'Plain Unprinted Tyvek (MyZone · $0.048–$0.050/band)',
          note: 'Tyvek wholesale rates exclude international shipping, customs clearance, and leftover unused stock.',
        },
        solution: {
          headline: 'Flat turnkey package: {price}',
          savingsBadge: 'Save {savings} vs. custom plastic',
          body: 'Fixed pricing for up to {capacity} digital Apple & Google Wallet passes. Zero printing waste, zero leftover boxes, and up to EGP 60,000+ saved at 10,000 guests.',
        },
      },
      gates: {
        title: 'Entry Gates & Queue Flow',
        question: 'How many entry gates or check-in points do you run during peak hours?',
        options: [
          { id: '1-2', label: '1–2 gates', meta: 'Single main entrance' },
          { id: '3-4', label: '3–4 gates', meta: 'Multi-lane festival entry' },
          { id: '5+', label: '5+ gates / multiple entrances', meta: 'High-volume distributed access' },
        ],
        pain: {
          headline: 'Manual strapping bottlenecks & screenshot fraud',
          body: 'Handing out and fastening physical wristbands stalls peak-hour queues. Sending basic QR images on WhatsApp invites screenshot sharing and re-entry fraud—while organizers get zero live headcount per gate.',
        },
        solution: {
          headline: 'Under 2 seconds per scan across all {gates}',
          body: 'Staff scan passes with standard smartphones across 3–4+ gates simultaneously. Once scanned, the pass locks as redeemed to block screenshot sharing. Dual-carrier mobile hotspot + backup MiFi redundancy keeps gates moving even during heavy crowd cell congestion.',
        },
      },
      leadTime: {
        title: 'Print Lead Times & Changes',
        question: 'How do you currently handle last-minute crowd surges or event schedule updates?',
        options: [
          { id: 'overorder', label: 'We over-order wristbands just in case', meta: 'Locked cash in unused stock' },
          { id: 'rush', label: 'We rush-print or buy plain bands locally', meta: 'Higher unit cost & no branding' },
          { id: 'cant-update', label: 'We cannot update info once printed', meta: 'Static schedules & maps' },
        ],
        pain: {
          headline: '50% upfront deposit & permanent static print',
          body: 'Local Egyptian wristband factories (e.g., Alamia Bands, Obour City) require a 50% upfront deposit, 500–1,000 minimum order quantities, and 3–4 business days for production. Printed QR codes and details on PVC bands are permanently fixed.',
        },
        solution: {
          headline: '48-hour digital launch with live over-the-air updates',
          body: 'Launch in 48 hours with zero printing wait. Need to adjust gate hours, update the venue map, or swap a sponsor offer? Edit once in the dashboard and all 10,000 passes update live on attendees’ phones.',
        },
      },
      data: {
        title: 'Post-Event Audience & Data',
        question: 'After the bazaar ends, how do you re-invite the same visitors to the next edition?',
        options: [
          { id: 'ads', label: 'Pay for Instagram/TikTok ads all over again', meta: 'Rising CAC every edition' },
          { id: 'social', label: 'Hope they follow our social pages', meta: 'Low organic reach' },
          { id: 'manual', label: 'We collect some numbers manually', meta: 'Fragmented & unverified' },
        ],
        pain: {
          headline: 'Wristbands end up in the trash with zero data left behind',
          body: 'Physical wristbands are cut off at the end of the night—leaving you with zero verified attendee database and forcing you to pay ad platforms all over again to reach your own loyal visitors.',
        },
        solution: {
          headline: '100% owned CSV database + lock-screen re-engagement',
          body: 'Every visitor registers their Name, Phone, and Email before adding their pass to Apple or Google Wallet. You keep 100% of the verified CSV guest list and can send direct lock-screen push notifications for the next Khartoum Lights edition (optional add-on).',
        },
      },
      preview: {
        title: 'Interactive Pass & Sponsor Slot',
        question: 'Preview how your attendees experience Khartoum Lights on their phone',
        subtitle:
          'Click the pass to flip between Front (gate entry) and Back (venue map, schedule, and monetizable sponsor placement).',
        frontBtn: 'Front of Pass',
        backBtn: 'Back of Pass',
        tierGeneral: 'General Admission',
        tierVip: 'VIP Access',
        flipHint: 'Click pass to flip',
        sponsorCalloutTitle: 'Turn Ticketing From a Cost Into Revenue',
        sponsorCalloutBody:
          'Selling the Headline Sponsor banner & promo code slot on the back of 10,000 digital passes can cover the entire cost of the ticketing system—making your entry infrastructure net-zero or profitable.',
        passData: {
          eventTitle: 'KHARTOUM LIGHTS',
          edition: 'Cairo Bazaar Edition',
          dateLabel: 'DATE',
          dateValue: 'Fri–Sat · 4 PM – 12 AM',
          gateLabel: 'GATE',
          gateValue: 'Gate A · Main Plaza',
          guestLabel: 'ATTENDEE',
          guestValue: 'Amira Hassan',
          backScheduleTitle: 'Bazaar Highlights',
          backScheduleText: 'Main Stage Acoustic Set at 8:00 PM · Sudanese Craft Pavilion · Food Court Open Late',
          backMapTitle: 'Venue Map & Directions',
          backMapLink: 'Open Interactive Bazaar Map',
          sponsorLabel: 'HEADLINE SPONSOR',
          sponsorTitle: 'Nile Craft Roasters — 20% Off',
          sponsorCode: 'CODE: LIGHTS20 at Booth C4',
        },
      },
    },
    proposal: {
      eyebrow: 'Tailored Proposal · Khartoum Lights Bazaar',
      title: 'Your Digital Pass Rollout Plan',
      subtitle: 'Built from your selected crowd size ({crowd}) and gate setup ({gates}).',
      comparisonTitle: 'Cost & Savings Comparison',
      tableHeaders: {
        option: 'Ticketing Method',
        unitCost: 'Unit / Model',
        totalCost: 'Estimated Total',
        savings: 'Your Savings',
      },
      tableRows: {
        plastic: 'Custom Plastic PVC (Wise Printing EG)',
        customTyvek: 'Custom Printed Tyvek (Comtix / Pinpops)',
        plainTyvek: 'Plain Unprinted Tyvek (MyZone)',
        digital: 'Khartoum Lights Digital Wallet Pass',
      },
      unitLabels: {
        plastic: 'EGP 8.00 / band',
        customTyvek: '$0.09–$0.12 / band (+ shipping)',
        plainTyvek: '$0.048–$0.050 / band (+ shipping)',
        digital: 'Flat turnkey package',
      },
      recommendedBadge: 'Recommended for Your Scale',
      packagesTitle: 'Turnkey Packages',
      packages: {
        growth: {
          name: 'Growth Bazaar',
          cap: 'Up to 2,000 Digital Passes',
          features: [
            'Branded Apple & Google Wallet passes',
            'Guest registration (Name, Phone, Email) + CSV export',
            'Multi-gate smartphone scanner web app',
            'Single-scan anti-screenshot lock',
          ],
        },
        standard: {
          name: 'Standard Bazaar',
          cap: 'Up to 5,000 Digital Passes',
          features: [
            'Everything in Growth Bazaar',
            'Multi-tier passes (General & VIP)',
            'Live over-the-air pass updates & sponsor slot',
            'Dedicated gate-day connectivity backup',
          ],
        },
        mega: {
          name: 'Mega Bazaar',
          cap: 'Up to 10,000 Digital Passes',
          features: [
            'Everything in Standard Bazaar',
            'Full 5+ gate concurrent scanning & live headcount',
            'Headline Sponsor back-of-pass placement',
            'Post-event verified CSV + push-notification readiness',
          ],
        },
      },
      timelineTitle: '48-Hour Launch Timeline',
      timeline: [
        {
          phase: 'Day 1 · Setup',
          title: 'Branding, Registration & Pass Design',
          desc: 'We configure your Khartoum Lights Apple/Google Wallet template, registration fields, and sponsor slot.',
        },
        {
          phase: 'Day 2 · Test & Go Live',
          title: 'Gate Scanner QA & Public Link Launch',
          desc: 'Test multi-gate scanning on staff phones, verify dual-carrier hotspot backup, and publish registration.',
        },
        {
          phase: 'Event Day',
          title: 'Live Monitoring & Rapid Check-In',
          desc: 'Sub-2-second scans per guest, real-time gate headcount, and instant anti-screenshot redemption lock.',
        },
        {
          phase: 'Post-Event',
          title: 'Verified Guest Database Handover',
          desc: 'Receive 100% of your clean CSV attendee list for direct re-invitation to the next edition.',
        },
      ],
      ctaTitle: 'Ready to launch in 48 hours?',
      ctaSubtitle: 'Send your diagnostic summary directly via WhatsApp to lock in your event dates.',
      ctaButton: 'Book Kickoff on WhatsApp',
      citationsBtn: 'View Verified Market Citations (6 Sources)',
    },
    citationsModal: {
      title: 'Verified Market Citations',
      subtitle: 'All physical wristband pricing and lead-time figures are sourced directly from supplier benchmarks.',
      close: 'Close',
      visit: 'Source',
    },
  },
  ar: {
    brand: {
      name: 'أنوار الخرطوم',
      sub: 'نظام التذاكر الرقمية للفعاليات',
      badge: 'تذاكر Apple و Google Wallet جاهزة',
    },
    nav: {
      stepOf: 'الخطوة {current} من {total}',
      proposal: 'العرض النهائي',
      switchLang: 'English',
      back: 'السابق',
      next: 'التالي',
      viewProposal: 'عرض الخطة والأسعار',
      restart: 'إعادة التقييم',
      citations: 'المصادر الموثقة',
    },
    langSelector: {
      eyebrow: 'تقييم تشغيلي ومالي تفاعلي',
      title: 'بازار أنوار الخرطوم',
      subtitle:
        'اكتشف كيف يوفر استبدال الأساور الورقية والبلاستيكية بتذاكر Apple Wallet و Google Wallet آلاف الجنيهات، ويمنع تكدس البوابات، ويبني لك قاعدة بيانات حقيقية لزوارك.',
      choosePrompt: 'اختر اللغة المناسبة للبدء',
      arLabel: 'العربية',
      arSub: 'عرض تفاعلي كامل باللغة العربية',
      enLabel: 'English',
      enSub: 'Full interactive diagnostic in English',
    },
    labels: {
      painPoint: 'التكلفة الخفية والتحدي التشغيلي',
      solution: 'حل التذاكر الرقمية (Wallet Pass)',
      selectHint: 'اختر الإجابة الأقرب لوضعكم الحالي لعرض المقارنة الفورية',
    },
    steps: {
      crowd: {
        title: 'حجم الجمهور المتوقع',
        question: 'كم عدد الزوار المتوقع حضورهم في النسخة القادمة من بازار أنوار الخرطوم؟',
        options: [
          { id: '2k', label: '2,000 – 3,000 زائر', meta: 'نسخة متوسطة / متنامية' },
          { id: '5k', label: '5,000 زائر', meta: 'بازار عطلة نهاية أسبوع كبير' },
          { id: '10k', label: '10,000+ زائر', meta: 'ميجا بازار كامل الطاقة' },
        ],
        pain: {
          plasticLabel: 'أساور بلاستيك PVC مطبوعة (Wise Printing EG · 8.00 ج.م/أسورة)',
          customTyvekLabel: 'أساور تايفك "ورقية" مطبوعة (Comtix / Pinpops · 0.09–0.12 دولار)',
          plainTyvekLabel: 'أساور تايفك سادة بدون طباعة (MyZone · 0.048–0.050 دولار)',
          note: 'أسعار التايفك بالجملة لا تشمل الشحن الدولي أو الجمارك أو الكميات الفائضة غير المستخدمة.',
        },
        solution: {
          headline: 'باقة شاملة بسعر ثابت: {price}',
          savingsBadge: 'وفر {savings} مقارنة بالبلاستيك المطبوع',
          body: 'سعر ثابت يغطي حتى {capacity} تذكرة رقمية على Apple و Google Wallet. بدون هدر طباعة أو مخزون راكد، مع توفير يصل إلى أكثر من 60,000 ج.م عند 10,000 زائر.',
        },
      },
      gates: {
        title: 'بوابات الدخول والازدحام',
        question: 'كم عدد بوابات الدخول أو نقاط التفتيش التي تعمل في ساعات الذروة؟',
        options: [
          { id: '1-2', label: '1–2 بوابة', meta: 'مدخل رئيسي واحد' },
          { id: '3-4', label: '3–4 بوابات', meta: 'عدة مسارات دخول' },
          { id: '5+', label: '5+ بوابات / مداخل متعددة', meta: 'توزيع عالي الكثافة' },
        ],
        pain: {
          headline: 'بطء تسليم الأساور وتكرار استخدام لقطات الشاشة',
          body: 'توزيع وربط الأساور يدوياً يعطل الصفوف في أوقات الذروة. وإرسال صور QR عادية عبر واتساب يفتح باب التحايل وتمرير لقطة الشاشة—مع غياب أي إحصائية لحظية لعدد الداخلين من كل بوابة.',
        },
        solution: {
          headline: 'مسح في أقل من ثانيتين عبر جميع البوابات ({gates})',
          body: 'يمسح فريق البوابات التذاكر بهواتفهم العادية في 3–4+ بوابات بالتوازي. بمجرد المسح تتحول التذكرة إلى "مستخدمة" لمنع تكرار الدخول. كما نوفر اتصالاً احتياطياً عبر شبكتين (Dual-carrier Hotspot + MiFi) لضمان استمرار العمل وقت ضغط الشبكة.',
        },
      },
      leadTime: {
        title: 'وقت الطباعة والتعديلات الطارئة',
        question: 'كيف تتعاملون حالياً مع زيادة الإقبال المفاجئة أو تعديل جدول الفعالية في اللحظة الأخيرة؟',
        options: [
          { id: 'overorder', label: 'نطلب كميات زائدة احتياطياً', meta: 'سيولة مجمدة في أساور راكدة' },
          { id: 'rush', label: 'نطبع بشكل مستعجل أو نشتري أساور سادة', meta: 'تكلفة أعلى وبدون هوية بصرية' },
          { id: 'cant-update', label: 'لا يمكننا تعديل أي معلومة بعد الطباعة', meta: 'مواعيد وخرائط ثابتة' },
        ],
        pain: {
          headline: 'عربون 50% مقدم، حد أدنى للطلب، وطباعة غير قابلة للتعديل',
          body: 'المصانع المحلية في مصر (مثل العالمية للأساور بالعبور) تشترط عربون 50%، وحد أدنى 500–1,000 أسورة، و3–4 أيام عمل للتنفيذ—وبمجرد طباعة رمز QR أو التفاصيل على البلاستيك يستحيل تعديلها.',
        },
        solution: {
          headline: 'إطلاق خلال 48 ساعة مع تحديث فوري على هواتف الجميع',
          body: 'انطلق خلال 48 ساعة بدون انتظار مطابع. احتجت تعديل مواعيد البوابات، خريطة البازار، أو عرض راعٍ جديد؟ عدّل مرة واحدة من لوحة التحكم وتتحدث التذاكر تلقائياً على هواتف الـ 10,000 زائر.',
        },
      },
      data: {
        title: 'الجمهور والبيانات بعد البازار',
        question: 'بعد انتهاء البازار، كيف تعيدون دعوة نفس الزوار للنسخة القادمة؟',
        options: [
          { id: 'ads', label: 'ندفع لإعلانات إنستغرام وتيك توك من جديد', meta: 'تكلفة استحواذ متكررة' },
          { id: 'social', label: 'نأمل أن يتابعوا صفحاتنا', meta: 'وصول عضوي محدود' },
          { id: 'manual', label: 'نجمع بعض الأرقام يدوياً', meta: 'بيانات متفرقة وغير موثقة' },
        ],
        pain: {
          headline: 'الأساور تُرمى في سلة المهملات وتضيع معها بيانات الزوار',
          body: 'في نهاية اليوم تُقص الأساور وتُرمى—فتخرجون بدون أي قاعدة بيانات موثقة للحضور، وتضطرون للدفع لمنصات الإعلانات مرة أخرى للوصول لجمهوركم نفسه.',
        },
        solution: {
          headline: 'ملكية كاملة لقاعدة بيانات CSV + إشعارات شاشة القفل',
          body: 'يسجل كل زائر (الاسم، الهاتف، البريد الإلكتروني) قبل إضافة التذكرة إلى Apple أو Google Wallet. تحتفظون بنسبة 100% من قائمة الزوار بصيغة CSV، مع إمكانية إرسال إشعارات مباشرة لشاشة القفل للنسخة القادمة (إضافة اختيارية).',
        },
      },
      preview: {
        title: 'معاينة التذكرة وقيمة الرعاية',
        question: 'شاهد كيف تبدو تذكرة بازار أنوار الخرطوم على هاتف الزائر',
        subtitle:
          'اضغط على التذكرة لقلبها بين الواجهة الأمامية (الدخول السريع) والخلفية (خريطة المكان، الجدول، ومساحة الراعي الرئيسي).',
        frontBtn: 'الواجهة الأمامية',
        backBtn: 'الواجهة الخلفية',
        tierGeneral: 'دخول عام',
        tierVip: 'دخول VIP',
        flipHint: 'اضغط لقلب التذكرة',
        sponsorCalloutTitle: 'حوّل التذاكر من مصروف إلى مصدر دخل',
        sponsorCalloutBody:
          'بيع مساحة الراعي الرئيسي وكود الخصم في خلفية 10,000 تذكرة رقمية يمكنه تغطية تكلفة نظام التذاكر بالكامل—لتصبح بوابات الدخول بدون تكلفة صافية أو بعائد ربح.',
        passData: {
          eventTitle: 'أنوار الخرطوم',
          edition: 'نسخة بازار القاهرة',
          dateLabel: 'الموعد',
          dateValue: 'الجمعة والسبت · 4 م – 12 ص',
          gateLabel: 'البوابة',
          gateValue: 'بوابة أ · الساحة الرئيسية',
          guestLabel: 'الزائر',
          guestValue: 'أميرة حسن',
          backScheduleTitle: 'أبرز فعاليات البازار',
          backScheduleText: 'حفل صوتي على المسرح الرئيسي 8:00 م · جناح الحرف السودانية · منطقة المطاعم',
          backMapTitle: 'خريطة البازار والاتجاهات',
          backMapLink: 'افتح خريطة البازار التفاعلية',
          sponsorLabel: 'الراعي الرئيسي',
          sponsorTitle: 'محامص حرفة النيل — خصم 20%',
          sponsorCode: 'كود: LIGHTS20 في جناح C4',
        },
      },
    },
    proposal: {
      eyebrow: 'عرض مخصص · بازار أنوار الخرطوم',
      title: 'خطة إطلاق التذاكر الرقمية',
      subtitle: 'مصممة بناءً على اختياركم لحجم الجمهور ({crowd}) وعدد البوابات ({gates}).',
      comparisonTitle: 'مقارنة التكلفة والوفورات',
      tableHeaders: {
        option: 'وسيلة الدخول',
        unitCost: 'تكلفة الوحدة / النظام',
        totalCost: 'التكلفة التقديرية',
        savings: 'صافي التوفير',
      },
      tableRows: {
        plastic: 'أساور بلاستيك PVC مطبوعة (Wise Printing EG)',
        customTyvek: 'أساور تايفك مطبوعة (Comtix / Pinpops)',
        plainTyvek: 'أساور تايفك سادة (MyZone)',
        digital: 'نظام تذاكر أنوار الخرطوم (Wallet Pass)',
      },
      unitLabels: {
        plastic: '8.00 ج.م / أسورة',
        customTyvek: '0.09–0.12 دولار / أسورة (+ شحن)',
        plainTyvek: '0.048–0.050 دولار / أسورة (+ شحن)',
        digital: 'باقة شاملة بسعر ثابت',
      },
      recommendedBadge: 'الباقة الأنسب لحجم فعاليتكم',
      packagesTitle: 'الباقات الجاهزة للتنفيذ',
      packages: {
        growth: {
          name: 'باقة النمو (Growth Bazaar)',
          cap: 'حتى 2,000 تذكرة رقمية',
          features: [
            'تذاكر Apple و Google Wallet بهوية البازار',
            'تسجيل الزوار (الاسم، الهاتف، الإيميل) وتصدير CSV',
            'تطبيق ويب لمسح التذاكر عبر هواتف البوابات',
            'قفل فوري بعد المسح لمنع مشاركة لقطات الشاشة',
          ],
        },
        standard: {
          name: 'الباقة القياسية (Standard Bazaar)',
          cap: 'حتى 5,000 تذكرة رقمية',
          features: [
            'كل مزايا باقة النمو',
            'فئات تذاكر متعددة (عام و VIP)',
            'تحديثات فورية على التذاكر ومساحة للراعي',
            'خطة اتصال احتياطية مخصصة ليوم البازار',
          ],
        },
        mega: {
          name: 'باقة الميجا بازار (Mega Bazaar)',
          cap: 'حتى 10,000 تذكرة رقمية',
          features: [
            'كل مزايا الباقة القياسية',
            'تشغيل متزامن لـ 5+ بوابات مع إحصاء لحظي',
            'مساحة إعلانية للراعي الرئيسي خلف التذكرة',
            'تسليم قاعدة بيانات موثقة + جاهزية إشعارات القفل',
          ],
        },
      },
      timelineTitle: 'جدول الإطلاق خلال 48 ساعة',
      timeline: [
        {
          phase: 'اليوم الأول · الإعداد',
          title: 'التصميم، نموذج التسجيل، ومساحة الراعي',
          desc: 'تجهيز قالب تذاكر أنوار الخرطوم لـ Apple و Google Wallet وربط حقول تسجيل الزوار.',
        },
        {
          phase: 'اليوم الثاني · الاختبار والإطلاق',
          title: 'تجربة البوابات ونشر رابط التسجيل',
          desc: 'اختبار المسح على هواتف الفريق والتأكد من خطوط الإنترنت الاحتياطية ثم فتح التسجيل للجمهور.',
        },
        {
          phase: 'يوم الفعالية',
          title: 'مراقبة حية ودخول في أقل من ثانيتين',
          desc: 'متابعة أعداد الحضور لحظياً عبر البوابات مع تفعيل القفل التلقائي ضد تكرار التذاكر.',
        },
        {
          phase: 'بعد الفعالية',
          title: 'تسليم قاعدة بيانات الزوار الموثقة',
          desc: 'استلام ملف CSV كامل ونظيف لبيانات الزوار لإعادة دعوتهم للنسخة القادمة مباشرة.',
        },
      ],
      ctaTitle: 'جاهز للإطلاق خلال 48 ساعة؟',
      ctaSubtitle: 'أرسل ملخص التقييم مباشرة عبر واتساب لتأكيد المواعيد والبدء فوراً.',
      ctaButton: 'احجز مكالمة البدء عبر واتساب',
      citationsBtn: 'عرض المصادر الموثقة للأسعار (6 مصادر)',
    },
    citationsModal: {
      title: 'المصادر السوقية الموثقة',
      subtitle: 'جميع أرقام أسعار الأساور ومهل التصنيع مأخوذة مباشرة من الموردين المرجعيين.',
      close: 'إغلاق',
      visit: 'المصدر',
    },
  },
};

export function interpolate(str, vars = {}) {
  return Object.entries(vars).reduce(
    (acc, [key, val]) => acc.replaceAll(`{${key}}`, String(val)),
    str
  );
}
