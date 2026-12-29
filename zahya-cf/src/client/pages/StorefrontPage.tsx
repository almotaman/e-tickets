import {
  Check,
  CheckCircle2,
  Clock3,
  Eye,
  Gift,
  Globe,
  Search,
  Sparkles,
  Tag,
  Ticket,
  Trash2,
  Upload,
  UserCheck,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { MyBookingsPanel } from '../components/MyBookingsPanel.tsx';
import { DownloadQrButton, GuestQrWarningFlag, QrCodeBox } from '../components/QrCodeBox.tsx';
import { ScopedUserMenu } from '../components/ScopedAuthUi.tsx';
import { ServiceDetailView } from '../components/ServiceDetailView.tsx';
import { SignUpPromptModal } from '../components/SignUpPromptModal.tsx';
import { ThemeButton } from '../components/ThemeButton.tsx';
import { fetchWithClerk } from '../lib/clerk.ts';
import { getCopy, readSavedLang, saveLang, type UiLang } from '../lib/i18n.ts';
import { optimizeImageForUpload } from '../lib/optimizeImage.ts';
import { useScopedAuth } from '../lib/scopedAuth.tsx';
import {
  beginTrackedPage,
  captureOrReadAttribution,
  syncStoreMetaPixel,
  trackStoreMetaPixelEvent,
  trackZahyaEvent,
} from '../lib/tracking.ts';
import { isProviderProActive } from '../../shared/proPlan.ts';
import { shouldShowGuestQrWarning } from '../../shared/passUi.ts';
import {
  computeMultiServiceQuote,
  formatCurrency,
  formatDurationLabel,
  getServicePriceLines,
  isWorkingDayOpen,
  resolveAvailableCurrencyLines,
  resolveDepositForService,
} from '../../shared/pricing.ts';
import { computeOfferSavingsPercent, getOfferOriginalPriceForCurrency } from '../../shared/igGrowth.ts';
import { getEligibleStaffForServices } from '../../shared/staffAllocation.ts';
import { bookingWhatsAppUrl, buildBookingWhatsAppMessage } from '../../shared/whatsappMessage.ts';
import type {
  Booking,
  CurrencyCode,
  Provider,
  PublicStaffMember,
  Service,
  TimeSlotOption,
} from '../../shared/types.ts';

function localTodayYmd(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function readStorefrontTabFromUrl(): 'store' | 'bookings' {
  return new URLSearchParams(window.location.search).get('tab') === 'bookings' ? 'bookings' : 'store';
}

function readIgContextToken(slug: string): string {
  const urlToken = new URLSearchParams(window.location.search).get('ig_t')?.trim() ?? '';
  if (urlToken) {
    try {
      sessionStorage.setItem(`zahya_ig_t:${slug}`, urlToken);
    } catch {
      // Ignore storage restriction inside private webviews.
    }
    return urlToken;
  }
  try {
    return sessionStorage.getItem(`zahya_ig_t:${slug}`)?.trim() ?? '';
  } catch {
    return '';
  }
}

function readDmChannelFromUrl(slug: string): 'instagram' | 'whatsapp' {
  const q = new URLSearchParams(window.location.search);
  const explicit = q.get('dm_ch')?.trim().toLowerCase();
  if (explicit === 'whatsapp' || explicit === 'instagram') {
    try {
      sessionStorage.setItem(`zahya_dm_ch:${slug}`, explicit);
    } catch {
      // Ignore storage error.
    }
    return explicit;
  }
  try {
    return sessionStorage.getItem(`zahya_dm_ch:${slug}`) === 'whatsapp' ? 'whatsapp' : 'instagram';
  } catch {
    return 'instagram';
  }
}

function readInitialServiceSelectionFromUrl(): { svcIds: string[]; openDrawer: boolean } {
  const params = new URLSearchParams(window.location.search);
  const raw = [
    ...params.getAll('svc'),
    ...(params.get('svcs') ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  ].filter(Boolean);
  const svcIds = [...new Set(raw)].slice(0, 10);
  const openParam = params.get('open');
  return {
    svcIds,
    openDrawer: svcIds.length > 0 && (openParam === '1' || openParam === 'true' || openParam === null),
  };
}

export function StorefrontPage({
  slug,
  serviceId,
  navigate,
}: {
  slug: string;
  serviceId?: string;
  navigate: (to: string) => void;
}) {
  const { isLoaded: authLoaded, isSignedIn, openScopedSignIn } = useScopedAuth();
  const [activeTab, setActiveTab] = useState<'store' | 'bookings'>(() => readStorefrontTabFromUrl());
  const [lang, setLang] = useState<UiLang>(() => readSavedLang());
  const [provider, setProvider] = useState<Provider | null>(null);
  const [services, setServices] = useState<Service[]>([]);
  const [offers, setOffers] = useState<Service[]>([]);
  const [staff, setStaff] = useState<PublicStaffMember[]>([]);
  const [preferredStaffId, setPreferredStaffId] = useState('any');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [svcCat, setSvcCat] = useState('__all__');
  const [serviceQuery, setServiceQuery] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [igContextToken, setIgContextToken] = useState<string>(() => readIgContextToken(slug));
  const [dmChannel, setDmChannel] = useState<'instagram' | 'whatsapp'>(() => readDmChannelFromUrl(slug));

  const t = useMemo(() => getCopy(lang), [lang]);
  const isRtl = lang === 'ar';

  useEffect(() => {
    setActiveTab(readStorefrontTabFromUrl());
    setIgContextToken(readIgContextToken(slug));
    setDmChannel(readDmChannelFromUrl(slug));
    setServiceQuery('');
    setSvcCat('__all__');
    const onPop = () => setActiveTab(readStorefrontTabFromUrl());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [slug]);

  const isPrefixedStorePath = window.location.pathname.startsWith('/s/');
  const storeBaseHref = isPrefixedStorePath ? `/s/${slug}` : `/${slug}`;
  const serviceDetailHref = useCallback(
    (svcId: string) =>
      `${storeBaseHref}/service/${encodeURIComponent(svcId)}${
        igContextToken ? `?ig_t=${encodeURIComponent(igContextToken)}` : ''
      }`,
    [storeBaseHref, igContextToken],
  );

  const switchStoreTab = useCallback(
    (nextTab: 'store' | 'bookings') => {
      setActiveTab(nextTab);
      const targetUrl = nextTab === 'bookings' ? `${storeBaseHref}?tab=bookings` : storeBaseHref;
      if (serviceId || `${window.location.pathname}${window.location.search}` !== targetUrl) {
        navigate(targetUrl);
        return;
      }
      window.scrollTo({ top: 0, behavior: 'auto' });
    },
    [navigate, serviceId, storeBaseHref],
  );

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    fetch(`/api/providers/${encodeURIComponent(slug)}`)
      .then(async (r) => {
        const data = (await r.json().catch(() => ({}))) as {
          provider?: Provider;
          services?: Service[];
          offers?: Service[];
          staff?: PublicStaffMember[];
          error?: string;
        };
        if (!r.ok || !data.provider) throw new Error(data.error || 'Studio not found.');
        if (!cancelled) {
          const loadedServices = data.services ?? [];
          const loadedOffers = data.offers ?? [];
          const allCatalog = [...loadedOffers, ...loadedServices];
          setProvider(data.provider);
          setServices(loadedServices);
          setOffers(loadedOffers);
          setStaff(data.staff ?? []);
          const storePro = isProviderProActive(data.provider);
          syncStoreMetaPixel(data.provider.metaPixelId, storePro);
          const viewedSvc = serviceId ? allCatalog.find((s) => s.id === serviceId) : undefined;
          beginTrackedPage({
            storeSlug: data.provider.slug,
            scope: 'store',
            stepName: viewedSvc ? 'service_view' : 'store_visit',
            targetLabel: viewedSvc ? viewedSvc.title : data.provider.name,
          });
          if (viewedSvc) {
            trackZahyaEvent({
              eventType: 'service_view',
              stepName: 'service_view',
              storeSlug: data.provider.slug,
              scope: 'store',
              targetId: viewedSvc.id,
              targetLabel: viewedSvc.title,
            });
            trackStoreMetaPixelEvent(data.provider.metaPixelId, storePro, 'ViewContent', {
              content_name: viewedSvc.title,
              content_ids: [viewedSvc.id],
              content_type: 'product',
            });
          }
          const initial = readInitialServiceSelectionFromUrl();
          if (initial.svcIds.length > 0) {
            const validIds = initial.svcIds.filter((id) => allCatalog.some((s) => s.id === id));
            if (validIds.length > 0) {
              setSelectedIds(validIds);
              if (initial.openDrawer) {
                setDrawerOpen(true);
              }
            }
          }
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Unable to load store.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [slug]);

  function toggleLang() {
    const next: UiLang = lang === 'ar' ? 'en' : 'ar';
    setLang(next);
    saveLang(next);
  }

  const serviceCats = useMemo(
    () => [...new Set(services.map((s) => s.category).filter(Boolean))],
    [services],
  );
  const visibleServices = useMemo(() => {
    const q = serviceQuery.trim().toLowerCase();
    return services.filter((s) => {
      if (svcCat !== '__all__' && s.category !== svcCat) return false;
      if (!q) return true;
      return (
        s.title.toLowerCase().includes(q) ||
        s.category.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q)
      );
    });
  }, [services, svcCat, serviceQuery]);
  const allCatalog = useMemo(() => [...offers, ...services], [offers, services]);
  const selectedServices = useMemo(
    () => selectedIds.map((id) => allCatalog.find((s) => s.id === id)).filter((s): s is Service => Boolean(s)),
    [selectedIds, allCatalog],
  );

  const selectionSummary = useMemo(() => {
    if (!provider || selectedServices.length === 0) return null;
    try {
      return computeMultiServiceQuote(provider, selectedServices);
    } catch {
      return null;
    }
  }, [provider, selectedServices]);

  if (loading) {
    return (
      <main className="mx-auto max-w-6xl space-y-8 bg-paper px-5 py-10">
        <div className="h-80 animate-pulse rounded-2xl bg-white" />
        <div className="grid gap-4 sm:grid-cols-3">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-56 animate-pulse rounded-2xl bg-white" />
          ))}
        </div>
      </main>
    );
  }

  if (error || !provider) {
    return (
      <main className="grid min-h-screen place-items-center bg-paper p-6 text-center text-ink">
        <div className="max-w-md rounded-2xl border border-stone-200 bg-white p-8">
          <h1 className="font-display text-3xl">Studio not found</h1>
          <p className="mt-2 text-sm text-stone-600">{error || 'Check the link or explore other businesses.'}</p>
          <button type="button" onClick={() => navigate('/')} className="primary-button mt-6 bg-ink">
            Back to Zahya
          </button>
        </div>
      </main>
    );
  }

  const accentStyle = { '--accent': provider.accentColor || '#8b5e68' } as React.CSSProperties;

  function toggleService(svc: Service) {
    setSelectedIds((prev) => {
      if (prev.includes(svc.id)) return prev.filter((id) => id !== svc.id);
      if (prev.length >= 10) return prev;
      trackZahyaEvent({
        eventType: 'service_select',
        stepName: 'service_view',
        storeSlug: provider!.slug,
        scope: 'store',
        targetId: svc.id,
        targetLabel: svc.title,
      });
      trackStoreMetaPixelEvent(provider!.metaPixelId, isProviderProActive(provider!), 'ViewContent', {
        content_name: svc.title,
        content_ids: [svc.id],
        content_type: 'product',
      });
      return [...prev, svc.id];
    });
  }

  const detailService = serviceId ? allCatalog.find((s) => s.id === serviceId) : undefined;

  return (
    <main
      dir={isRtl ? 'rtl' : 'ltr'}
      style={accentStyle}
      className="min-h-screen bg-paper pb-[calc(7.5rem+env(safe-area-inset-bottom))] text-ink sm:pb-28"
    >
      <header className="sticky top-0 z-30 border-b border-stone-200/70 bg-paper/95 backdrop-blur-xl">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-2.5 px-3.5 py-2.5 sm:px-8 sm:py-3">
          <a
            href="/"
            onClick={(e) => {
              e.preventDefault();
              if (activeTab !== 'store') {
                switchStoreTab('store');
              } else {
                navigate('/');
              }
            }}
            className="flex min-w-0 flex-1 items-center gap-2.5 sm:gap-3"
          >
            <span
              className="grid h-9 w-9 shrink-0 place-items-center overflow-hidden rounded-xl font-display text-base font-medium text-white sm:h-10 sm:w-10 sm:text-lg"
              style={{ backgroundColor: provider.accentColor || '#8b5e68' }}
            >
              {provider.logoUrl ? (
                <img src={provider.logoUrl} alt={provider.name} className="h-full w-full object-cover" />
              ) : (
                provider.name.charAt(0).toUpperCase()
              )}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-display text-base font-medium leading-tight sm:text-lg">
                {provider.name}
              </span>
              {provider.tagline && (
                <span className="block truncate text-[11px] text-stone-500">{provider.tagline}</span>
              )}
            </span>
          </a>
          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            <ThemeButton />
            <button
              type="button"
              onClick={toggleLang}
              className="inline-flex h-9 items-center gap-1 whitespace-nowrap rounded-lg border border-stone-200 bg-white px-2.5 text-xs font-medium text-stone-700 hover:bg-stone-50 sm:px-3"
            >
              <Globe size={13} /> {t.langBtn}
            </button>
            {authLoaded && !isSignedIn && (
              <button
                type="button"
                onClick={() => openScopedSignIn()}
                className="inline-flex h-9 items-center gap-1 whitespace-nowrap rounded-lg border border-stone-200 bg-white px-2.5 text-xs font-medium text-stone-700 hover:bg-stone-50 sm:px-3"
              >
                {lang === 'ar' ? 'دخول' : 'Sign in'}
              </button>
            )}
            {isSignedIn && <ScopedUserMenu lang={lang} />}
          </div>
        </div>

        {/* Integrated Store / My Bookings Tab Strip */}
        <div className="border-t border-stone-200/60 bg-paper/75">
          <div className="mx-auto flex max-w-7xl items-center justify-between gap-2 px-3.5 py-2 sm:px-8">
            <a
              href="/"
              onClick={(e) => {
                e.preventDefault();
                navigate('/');
              }}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs font-medium text-stone-600 transition-colors hover:text-ink hover:underline"
            >
              <span>{lang === 'ar' ? '← زاهية' : '← Zahya'}</span>
            </a>
            <div
              role="tablist"
              aria-label={lang === 'ar' ? 'تبويبات المتجر' : 'Storefront tabs'}
              className="inline-flex min-w-0 flex-1 rounded-xl border border-stone-200 bg-white/85 p-1 sm:flex-initial"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'store'}
                onClick={() => switchStoreTab('store')}
                className={`flex-1 whitespace-nowrap rounded-lg px-3 py-1.5 text-center text-xs font-medium transition-colors sm:flex-initial sm:px-4 ${
                  activeTab === 'store'
                    ? 'bg-ink text-white shadow-sm'
                    : 'text-stone-600 hover:text-ink'
                }`}
              >
                <span>{lang === 'ar' ? 'الخدمات' : 'Services'}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'bookings'}
                onClick={() => switchStoreTab('bookings')}
                className={`inline-flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium transition-colors sm:flex-initial sm:px-4 ${
                  activeTab === 'bookings'
                    ? 'bg-ink text-white shadow-sm'
                    : 'text-stone-600 hover:text-ink'
                }`}
              >
                <Ticket size={12} className="shrink-0" />
                <span>{lang === 'ar' ? 'حجوزاتي' : 'My Bookings'}</span>
              </button>
            </div>
          </div>
        </div>
      </header>

      {activeTab === 'bookings' ? (
        <section className="mx-auto max-w-5xl px-3.5 pt-5 sm:px-8 sm:pt-8">
          <MyBookingsPanel
            navigate={navigate}
            lang={lang}
            currentProviderSlug={provider.slug}
            currentProviderName={provider.name}
            onBackToContext={() => switchStoreTab('store')}
            signInRedirectUrl={`${storeBaseHref}?tab=bookings`}
          />
        </section>
      ) : serviceId ? (
        detailService ? (
          <ServiceDetailView
            provider={provider}
            service={detailService}
            lang={lang}
            isSelected={selectedIds.includes(detailService.id)}
            eligibleStaff={getEligibleStaffForServices(staff, [detailService])}
            selectedStaffId={preferredStaffId}
            onSelectStaff={setPreferredStaffId}
            onBack={() => navigate(storeBaseHref)}
            onToggleSelect={() => toggleService(detailService)}
            onBookNow={() => {
              trackZahyaEvent({
                eventType: 'service_select',
                stepName: 'service_view',
                storeSlug: provider.slug,
                scope: 'store',
                targetId: detailService.id,
                targetLabel: detailService.title,
              });
              setSelectedIds((prev) =>
                prev.includes(detailService.id)
                  ? prev
                  : prev.length >= 10
                    ? prev
                    : [...prev, detailService.id],
              );
              setDrawerOpen(true);
            }}
          />
        ) : (
          <section className="mx-auto max-w-2xl px-4 py-12 text-center">
            <div className="rounded-2xl border border-stone-200 bg-white p-8">
              <h2 className="font-display text-2xl font-medium">Service not found</h2>
              <p className="mt-2 text-sm text-stone-600">{t.noMatchingServices}</p>
              <button
                type="button"
                onClick={() => navigate(storeBaseHref)}
                className="primary-button mt-5 bg-ink text-xs"
              >
                {t.backToServices}
              </button>
            </div>
          </section>
        )
      ) : (
        <>
      {/* Services */}
      <section id="services" className="mx-auto max-w-7xl px-3.5 pb-8 pt-4 sm:px-8 sm:pb-12 sm:pt-6">
        {igContextToken && (
          <div className="mb-4 rounded-xl border border-indigo-200 bg-indigo-50/80 px-4 py-3 text-xs text-indigo-950">
            {dmChannel === 'whatsapp'
              ? lang === 'ar'
                ? 'أهلاً بك من واتساب 👋 اختر خدمتك واملأ الحجز، وفور تأكيد الإدارة للإيصال هيوصلك كود الـ QR تلقائياً في محادثة واتساب.'
                : 'Welcome from WhatsApp 👋 Pick your service(s) below — once our team confirms your receipt, your QR Pass will be sent automatically to your WhatsApp chat.'
              : lang === 'ar'
                ? 'أهلاً بك من إنستغرام 👋 اختر خدمتك واملأ الحجز، وفور تأكيد الإدارة للإيصال هيوصلك كود الـ QR تلقائياً في رسائل إنستغرام.'
                : 'Welcome from Instagram 👋 Pick your service(s) below — once our team confirms your receipt, your QR Pass will be sent automatically to your IG DM.'}
          </div>
        )}

        {offers.length > 0 && (
          <div className="mb-8 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="eyebrow inline-flex items-center gap-1 text-amber-800">
                  <Gift size={12} /> {lang === 'ar' ? 'عروض خاصة وباكدجات' : 'Limited Deals & Bundles'}
                </p>
                <h2 className="section-title">
                  {lang === 'ar' ? 'العروض والباكدجات' : 'Offers & Packages'}
                </h2>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:gap-6">
              {offers.map((offer) => {
                const isSelected = selectedIds.includes(offer.id);
                const lines = getServicePriceLines(provider, offer);
                const mainLine = lines[0];
                const origAmt = mainLine ? getOfferOriginalPriceForCurrency(offer, mainLine.currency) : 0;
                const savings = mainLine ? computeOfferSavingsPercent(mainLine.amount, origAmt) : null;
                const dep = mainLine
                  ? resolveDepositForService(provider, offer, mainLine.amount, mainLine.currency)
                  : 0;
                const detailHref = serviceDetailHref(offer.id);
                const includedTitles = (offer.includedServiceIds ?? [])
                  .map((id) => services.find((s) => s.id === id)?.title)
                  .filter((x): x is string => Boolean(x));

                return (
                  <article
                    key={offer.id}
                    className={`flex flex-col justify-between overflow-hidden rounded-3xl border bg-gradient-to-br from-amber-50/50 via-white to-white transition-all ${
                      isSelected
                        ? 'border-[var(--accent)] ring-2 ring-[var(--accent)] shadow-sm'
                        : 'border-amber-200/90 hover:border-amber-300 hover:shadow-sm'
                    }`}
                  >
                    <a
                      href={detailHref}
                      onClick={(e) => {
                        e.preventDefault();
                        navigate(detailHref);
                      }}
                      className="group relative block aspect-[4/3] w-full overflow-hidden border-b border-amber-100 bg-stone-50"
                    >
                      {offer.imageUrl ? (
                        <img
                          src={offer.imageUrl}
                          alt={offer.title}
                          className="h-full w-full object-contain p-1.5 transition duration-200 group-hover:scale-[1.02]"
                        />
                      ) : (
                        <div className="grid h-full place-items-center p-4 text-center text-sm text-amber-800">
                          <Gift size={28} />
                        </div>
                      )}
                      <div className="absolute start-3 top-3 flex flex-wrap gap-1.5">
                        <span className="inline-flex items-center gap-1 rounded-full bg-amber-950 px-2.5 py-1 text-[11px] font-bold text-white shadow-sm">
                          <Tag size={10} /> {offer.badgeLabel || (lang === 'ar' ? 'عرض خاص' : 'Special Offer')}
                        </span>
                        {savings !== null && (
                          <span className="rounded-full bg-emerald-600 px-2.5 py-1 text-[11px] font-bold text-white shadow-sm">
                            -{savings}%
                          </span>
                        )}
                      </div>
                    </a>

                    <div className="flex flex-1 flex-col justify-between p-5 sm:p-6">
                      <div>
                        <div className="flex items-center justify-between gap-2 text-xs text-stone-500">
                          <span className="font-semibold text-amber-900">
                            {offer.validUntil
                              ? lang === 'ar'
                                ? `ساري حتى ${offer.validUntil}`
                                : `Valid until ${offer.validUntil}`
                              : lang === 'ar'
                                ? 'عرض متاح الآن'
                                : 'Active Offer'}
                          </span>
                          <span className="flex items-center gap-1 font-medium">
                            <Clock3 size={12} /> {formatDurationLabel(offer.durationMinutes)}
                          </span>
                        </div>
                        <a
                          href={detailHref}
                          onClick={(e) => {
                            e.preventDefault();
                            navigate(detailHref);
                          }}
                          className="mt-1.5 block font-display text-xl font-medium leading-snug text-ink hover:underline sm:text-2xl"
                        >
                          {offer.title}
                        </a>
                        {includedTitles.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-1">
                            {includedTitles.map((name) => (
                              <span
                                key={name}
                                className="rounded-full border border-stone-200 bg-white px-2.5 py-0.5 text-[11px] text-stone-700"
                              >
                                {name}
                              </span>
                            ))}
                          </div>
                        )}
                        {offer.description && (
                          <p className="mt-2 line-clamp-3 text-sm leading-6 text-stone-600">
                            {offer.description}
                          </p>
                        )}
                      </div>

                      <div className="mt-5 border-t border-amber-100 pt-4 space-y-3">
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          <div className="flex flex-wrap items-baseline gap-2">
                            <span className="font-display text-xl font-medium text-ink tabular-nums">
                              {lines.map((l) => formatCurrency(l.amount, l.currency)).join(' / ')}
                            </span>
                            {origAmt > 0 && mainLine && origAmt > mainLine.amount && (
                              <span className="text-xs text-stone-400 line-through tabular-nums">
                                {formatCurrency(origAmt, mainLine.currency)}
                              </span>
                            )}
                          </div>
                          {mainLine && (
                            <span className="text-xs text-stone-600">
                              {t.deposit}: <b>{formatCurrency(dep, mainLine.currency)}</b>
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <a
                            href={detailHref}
                            onClick={(e) => {
                              e.preventDefault();
                              navigate(detailHref);
                            }}
                            className="inline-flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs font-semibold text-ink transition hover:bg-stone-50"
                          >
                            <Eye size={13} /> {t.viewDetails}
                          </a>
                          <button
                            type="button"
                            onClick={() => toggleService(offer)}
                            className={`inline-flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
                              isSelected
                                ? 'bg-stone-900 text-white'
                                : 'bg-[var(--accent)] text-white hover:brightness-95'
                            }`}
                          >
                            {isSelected && <Check size={13} strokeWidth={2.5} />}
                            <span>{isSelected ? t.selected : t.select}</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          </div>
        )}
        <div className="mb-4 flex flex-col gap-3 sm:mb-6 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="eyebrow">{t.servicesEyebrow}</p>
            <h2 className="section-title">{t.servicesTitle}</h2>
            <p className="mt-1.5 text-xs text-stone-600 sm:mt-2 sm:text-sm">{t.pickServicesHint}</p>
          </div>
          {services.length > 0 && (
            <div className="relative w-full sm:w-72">
              <Search size={15} className="pointer-events-none absolute start-3.5 top-3.5 text-stone-400 sm:top-3" />
              <input
                type="search"
                value={serviceQuery}
                onChange={(e) => setServiceQuery(e.target.value)}
                placeholder={t.searchServicesPlaceholder}
                aria-label={t.searchServicesPlaceholder}
                className="field-input ps-10"
              />
            </div>
          )}
        </div>

        {serviceCats.length > 1 && (
          <div className="no-scrollbar mb-4 flex gap-2 overflow-x-auto pb-1 sm:mb-5 sm:flex-wrap sm:overflow-visible sm:pb-0">
            <button
              type="button"
              onClick={() => setSvcCat('__all__')}
              className={`filter-pill shrink-0 whitespace-nowrap ${svcCat === '__all__' ? 'filter-pill-active' : ''}`}
            >
              {t.allServices}
            </button>
            {serviceCats.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setSvcCat(c)}
                className={`filter-pill shrink-0 whitespace-nowrap ${svcCat === c ? 'filter-pill-active' : ''}`}
              >
                {c}
              </button>
            ))}
          </div>
        )}

        {services.length === 0 && offers.length === 0 ? (
          <div className="rounded-2xl border border-stone-200 bg-white p-8 text-center text-sm text-stone-500 sm:p-10">
            No services added yet.
          </div>
        ) : services.length > 0 && visibleServices.length === 0 ? (
          <div className="rounded-2xl border border-stone-200 bg-white p-8 text-center text-sm text-stone-600 sm:p-10">
            <p>{t.noMatchingServices}</p>
            <button
              type="button"
              onClick={() => {
                setServiceQuery('');
                setSvcCat('__all__');
              }}
              className="mt-3 rounded-lg border border-stone-200 px-3.5 py-2 text-xs font-semibold text-ink hover:bg-stone-50"
            >
              {t.resetFilters}
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:gap-6">
            {visibleServices.map((svc) => {
              const isSelected = selectedIds.includes(svc.id);
              const lines = getServicePriceLines(provider, svc);
              const mainLine = lines[0];
              const dep = mainLine
                ? resolveDepositForService(provider, svc, mainLine.amount, mainLine.currency)
                : 0;
              const detailHref = serviceDetailHref(svc.id);
              return (
                <article
                  key={svc.id}
                  className={`flex flex-col justify-between overflow-hidden rounded-3xl border bg-white transition-all ${
                    isSelected
                      ? 'border-[var(--accent)] ring-2 ring-[var(--accent)] shadow-sm'
                      : 'border-stone-200 hover:border-stone-300 hover:shadow-sm'
                  }`}
                >
                  <a
                    href={detailHref}
                    onClick={(e) => {
                      e.preventDefault();
                      navigate(detailHref);
                    }}
                    className="group relative block aspect-[4/3] w-full overflow-hidden border-b border-stone-100 bg-stone-50"
                  >
                    {svc.imageUrl ? (
                      <img
                        src={svc.imageUrl}
                        alt={svc.title}
                        className="h-full w-full object-contain p-1.5 transition duration-200 group-hover:scale-[1.02]"
                      />
                    ) : (
                      <div className="grid h-full place-items-center p-4 text-center text-sm text-stone-500">
                        {svc.category}
                      </div>
                    )}
                  </a>
                  <div className="flex flex-1 flex-col justify-between p-5 sm:p-6">
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-xs font-semibold text-stone-500">{svc.category}</p>
                        <p className="flex items-center gap-1 text-xs font-medium text-stone-500">
                          <Clock3 size={12} /> {formatDurationLabel(svc.durationMinutes)}
                        </p>
                      </div>
                      <a
                        href={detailHref}
                        onClick={(e) => {
                          e.preventDefault();
                          navigate(detailHref);
                        }}
                        className="mt-1.5 block font-display text-xl font-medium leading-snug text-ink hover:underline sm:text-2xl"
                      >
                        {svc.title}
                      </a>
                      {svc.description && (
                        <p className="mt-2 line-clamp-3 text-sm leading-6 text-stone-600">
                          {svc.description}
                        </p>
                      )}
                    </div>

                    <div className="mt-5 border-t border-stone-100 pt-4 space-y-3">
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <span className="font-display text-xl font-medium text-ink tabular-nums">
                          {lines.map((l) => formatCurrency(l.amount, l.currency)).join(' / ')}
                        </span>
                        {mainLine && (
                          <span className="text-xs text-stone-600">
                            {t.deposit}: <b>{formatCurrency(dep, mainLine.currency)}</b>
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <a
                          href={detailHref}
                          onClick={(e) => {
                            e.preventDefault();
                            navigate(detailHref);
                          }}
                          className="inline-flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-xl border border-stone-200 bg-stone-50 px-3 py-2 text-xs font-semibold text-ink transition hover:bg-stone-100"
                        >
                          <Eye size={13} /> {t.viewDetails}
                        </a>
                        <button
                          type="button"
                          onClick={() => toggleService(svc)}
                          className={`inline-flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
                            isSelected
                              ? 'bg-stone-900 text-white'
                              : 'bg-[var(--accent)] text-white hover:brightness-95'
                          }`}
                        >
                          {isSelected && <Check size={13} strokeWidth={2.5} />}
                          <span>{isSelected ? t.selected : t.select}</span>
                        </button>
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
        </>
      )}

      {/* Sticky Selection Bar */}
      {activeTab === 'store' && selectedServices.length > 0 && !drawerOpen && (
        <div className="fixed inset-x-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-40 rounded-2xl border border-stone-200 bg-paper/95 px-3.5 py-2.5 shadow-lg backdrop-blur-xl sm:inset-x-0 sm:bottom-0 sm:rounded-none sm:border-x-0 sm:border-b-0 sm:px-8 sm:py-3 sm:shadow-none">
          <div className="mx-auto flex max-w-7xl items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-ink">
                {t.servicesCount(selectedServices.length)}
                {selectionSummary
                  ? ` · ${formatDurationLabel(selectionSummary.totalDurationMinutes)}`
                  : ''}
              </p>
              {selectionSummary ? (
                <p className="flex flex-wrap gap-x-2 text-[11px] text-stone-600 sm:text-xs">
                  <span>
                    {t.total} <b>{formatCurrency(selectionSummary.totalPrice, selectionSummary.currency)}</b>
                  </span>
                  <span>
                    {t.deposit} <b>{formatCurrency(selectionSummary.depositRequired, selectionSummary.currency)}</b>
                  </span>
                </p>
              ) : (
                <p className="text-xs text-rose-700">Selected services use incompatible currencies</p>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => setSelectedIds([])}
                className="rounded-lg border border-stone-300 bg-white px-3 py-2 text-xs font-medium text-stone-700 hover:bg-stone-50"
              >
                {t.clear}
              </button>
              <button
                type="button"
                disabled={!selectionSummary}
                onClick={() => setDrawerOpen(true)}
                className="primary-button min-h-10 px-4 text-xs"
              >
                {t.continueBook}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Booking Drawer */}
      {drawerOpen && selectedServices.length > 0 && (
        <BookingModal
          provider={provider}
          services={selectedServices}
          staff={staff}
          initialStaffId={preferredStaffId}
          igContextToken={igContextToken}
          initialDmChannel={dmChannel}
          lang={lang}
          onClose={() => {
            setDrawerOpen(false);
          }}
          onRemove={(id) =>
            setSelectedIds((prev) => {
              const next = prev.filter((i) => i !== id);
              if (next.length === 0) setDrawerOpen(false);
              return next;
            })
          }
          onOpenBookingsTab={() => {
            setDrawerOpen(false);
            setSelectedIds([]);
            switchStoreTab('bookings');
          }}
          navigate={navigate}
        />
      )}

      <SignUpPromptModal
        providerName={provider.name}
        accentColor={provider.accentColor || '#8b5e68'}
        lang={lang}
        ready={!loading && Boolean(provider) && !drawerOpen && activeTab === 'store' && !igContextToken}
        scopeKey={`store:${slug}`}
      />
    </main>
  );
}

function BookingModal({
  provider,
  services,
  staff,
  initialStaffId = 'any',
  igContextToken = '',
  initialDmChannel = 'instagram',
  lang,
  onClose,
  onRemove,
  onOpenBookingsTab,
  navigate,
}: {
  provider: Provider;
  services: Service[];
  staff: PublicStaffMember[];
  initialStaffId?: string;
  igContextToken?: string;
  initialDmChannel?: 'instagram' | 'whatsapp';
  lang: UiLang;
  onClose: () => void;
  onRemove: (id: string) => void;
  onOpenBookingsTab: () => void;
  navigate: (to: string) => void;
}) {
  const t = getCopy(lang);
  const { isLoaded: authLoaded, isSignedIn, getToken, user, openScopedSignIn } = useScopedAuth();
  const isGuest = shouldShowGuestQrWarning({ isLoaded: authLoaded, isSignedIn });
  const currencyLines = useMemo(
    () => resolveAvailableCurrencyLines(provider, services),
    [provider, services],
  );
  const eligibleStaff = useMemo(
    () => getEligibleStaffForServices(staff, services),
    [staff, services],
  );
  const staffMismatch =
    staff.length > 0 && services.some((s) => s.staffIds.length > 0) && eligibleStaff.length === 0;
  const [selectedStaffId, setSelectedStaffId] = useState<string>(() =>
    initialStaffId && getEligibleStaffForServices(staff, services).some((s) => s.id === initialStaffId)
      ? initialStaffId
      : 'any',
  );
  const effectiveStaffId =
    selectedStaffId !== 'any' && eligibleStaff.some((s) => s.id === selectedStaffId) ? selectedStaffId : 'any';

  const [currency, setCurrency] = useState<CurrencyCode>(() => currencyLines[0]?.currency ?? 'EGP');
  const [date, setDate] = useState(() => localTodayYmd());
  const [slots, setSlots] = useState<TimeSlotOption[]>([]);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [selectedTime, setSelectedTime] = useState('');
  const [locationMode, setLocationMode] = useState<'studio' | 'home'>('studio');
  const [clientAddress, setClientAddress] = useState('');
  const [clientName, setClientName] = useState('');
  const [clientWhatsapp, setClientWhatsapp] = useState('');
  const [notes, setNotes] = useState('');
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [confirmed, setConfirmed] = useState<Booking | null>(null);
  const [igAutoQrQueued, setIgAutoQrQueued] = useState(false);
  const [confirmedDmChannel, setConfirmedDmChannel] = useState<'instagram' | 'whatsapp'>(initialDmChannel);
  const storeProActive = isProviderProActive(provider);
  const detailsTrackedRef = useRef(false);
  const slotTrackedRef = useRef(false);

  useEffect(() => {
    trackZahyaEvent({
      eventType: 'booking_open',
      stepName: 'booking_open',
      storeSlug: provider.slug,
      scope: 'store',
      targetLabel: services.map((s) => s.title).join(' + '),
    });
    trackStoreMetaPixelEvent(provider.metaPixelId, storeProActive, 'InitiateCheckout', {
      num_items: services.length,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!detailsTrackedRef.current && clientName.trim().length >= 2 && clientWhatsapp.trim().length >= 6) {
      detailsTrackedRef.current = true;
      trackZahyaEvent({
        eventType: 'booking_details',
        stepName: 'booking_details',
        storeSlug: provider.slug,
        scope: 'store',
        targetLabel: services.map((s) => s.title).join(' + '),
      });
    }
  }, [clientName, clientWhatsapp, provider.slug, services]);

  useEffect(() => {
    const fullName = user?.fullName?.trim();
    if (fullName) {
      setClientName((prev) => prev || fullName);
    }
  }, [user?.fullName]);

  const quote = useMemo(() => {
    try {
      const ccy = currencyLines.some((l) => l.currency === currency) ? currency : currencyLines[0]?.currency;
      return computeMultiServiceQuote(provider, services, ccy);
    } catch {
      return null;
    }
  }, [provider, services, currency, currencyLines]);

  const isClosedDay = !isWorkingDayOpen(provider.workingDays, date);
  const receiptRequired = Boolean(provider.requireDepositReceipt && quote && quote.depositRequired > 0);

  useEffect(() => {
    if (!date || isClosedDay || staffMismatch) {
      setSlots([]);
      setSelectedTime('');
      return;
    }
    let cancelled = false;
    setSlotsLoading(true);
    const params = new URLSearchParams({ date, staffId: effectiveStaffId });
    services.forEach((s) => params.append('serviceIds', s.id));
    fetch(`/api/providers/${encodeURIComponent(provider.slug)}/availability?${params.toString()}`)
      .then((r) => (r.ok ? (r.json() as Promise<{ slots?: TimeSlotOption[] }>) : { slots: [] }))
      .then((data) => {
        if (!cancelled) {
          const list = data.slots ?? [];
          setSlots(list);
          if (!list.some((s) => s.startTime === selectedTime && s.available)) {
            setSelectedTime('');
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setSlotsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [date, effectiveStaffId, provider.slug, services, isClosedDay, selectedTime, staffMismatch]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!quote || submitting || staffMismatch) return;
    if (!selectedTime) {
      setError('Pick an available time slot first.');
      return;
    }
    if (receiptRequired && !receiptFile) {
      setError(t.receiptMissingError);
      return;
    }
    setSubmitting(true);
    setError('');

    try {
      const fd = new FormData();
      fd.set('providerSlug', provider.slug);
      services.forEach((s) => fd.append('serviceIds', s.id));
      fd.set('staffMemberId', effectiveStaffId);
      fd.set('bookingDate', date);
      fd.set('startTime', selectedTime);
      fd.set('currency', quote.currency);
      fd.set('locationMode', locationMode);
      fd.set('clientAddress', locationMode === 'home' ? clientAddress : '');
      fd.set('clientName', clientName.trim());
      fd.set('clientWhatsapp', clientWhatsapp.trim());
      fd.set('notes', notes.trim());
      if (igContextToken.trim()) {
        fd.set('igContextToken', igContextToken.trim());
      }
      const attr = captureOrReadAttribution();
      fd.set('sourceChannel', attr.sourceChannel);
      if (attr.utmCampaign) {
        fd.set('utmCampaign', attr.utmCampaign);
      }
      trackZahyaEvent({
        eventType: 'booking_submit',
        stepName: receiptFile ? 'booking_receipt' : 'booking_details',
        storeSlug: provider.slug,
        scope: 'store',
        targetLabel: quote.titlesSummary,
      });
      if (receiptFile) {
        const compressed = await optimizeImageForUpload(receiptFile);
        fd.set('receipt', compressed, compressed.name);
      }

      const res = await fetchWithClerk('/api/bookings', getToken, { method: 'POST', body: fd });
      const data = (await res.json().catch(() => ({}))) as {
        booking?: Booking;
        igLinked?: boolean;
        igAckSent?: boolean;
        igHandle?: string;
        dmChannel?: 'instagram' | 'whatsapp';
        error?: string;
      };
      if (!res.ok || !data.booking) {
        throw new Error(data.error || 'Could not complete your booking.');
      }
      if (data.dmChannel === 'whatsapp' || data.dmChannel === 'instagram') {
        setConfirmedDmChannel(data.dmChannel);
      }
      if (data.igLinked) {
        setIgAutoQrQueued(true);
        try {
          sessionStorage.removeItem(`zahya_ig_t:${provider.slug}`);
          sessionStorage.removeItem(`zahya_dm_ch:${provider.slug}`);
        } catch {
          // Ignore storage error.
        }
      }
      if (typeof BroadcastChannel !== 'undefined') {
        try {
          const bc = new BroadcastChannel('zahya-lite-live');
          bc.postMessage({ topic: 'bookings', providerSlug: provider.slug });
          bc.close();
        } catch {
          // Ignore BroadcastChannel restriction.
        }
      }
      trackZahyaEvent({
        eventType: 'booking_complete',
        stepName: 'booking_complete',
        storeSlug: provider.slug,
        scope: 'store',
        targetId: data.booking.id,
        targetLabel: data.booking.serviceSummary,
        meta: { total: data.booking.totalPrice, currency: data.booking.currency },
      });
      trackStoreMetaPixelEvent(provider.metaPixelId, storeProActive, 'Purchase', {
        value: data.booking.totalPrice,
        currency: data.booking.currency,
        content_name: data.booking.serviceSummary,
      });
      setConfirmed(data.booking);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Booking failed.');
    } finally {
      setSubmitting(false);
    }
  }

  const shouldHideQrUntilApproved =
    Boolean(confirmed) && igAutoQrQueued && confirmed?.bookingStatus !== 'confirmed';

  return (
    <div className="fixed inset-0 z-50">
      <button type="button" aria-label={t.close} onClick={onClose} className="absolute inset-0 bg-ink/50 backdrop-blur-[2px]" />
      <aside
        role="dialog"
        aria-modal="true"
        className="absolute bottom-0 end-0 flex h-[92dvh] w-full flex-col overflow-hidden rounded-t-3xl bg-paper sm:top-0 sm:h-full sm:max-w-lg sm:rounded-none sm:border-s sm:border-stone-200"
      >
        <div className="mx-auto mt-2 h-1 w-10 rounded-full bg-stone-300 sm:hidden" />
        <div className="flex items-center justify-between border-b border-stone-200 px-4 py-3.5 sm:px-5 sm:py-4">
          <div>
            <p className="eyebrow">{provider.name}</p>
            <h2 className="font-display text-xl sm:text-2xl">
              {confirmed
                ? shouldHideQrUntilApproved
                  ? lang === 'ar'
                    ? 'تم إرسال طلب الحجز'
                    : 'Booking Request Sent'
                  : t.confirmedTitle
                : t.bookNow}
            </h2>
          </div>
          <button type="button" onClick={onClose} aria-label={t.close} className="icon-button">
            <X size={18} />
          </button>
        </div>

        {confirmed ? (
          shouldHideQrUntilApproved ? (
            <div className="flex-1 space-y-4 overflow-y-auto p-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] text-center sm:p-6">
              <div className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-emerald-100 text-emerald-700">
                <CheckCircle2 size={28} />
              </div>

              <div className="space-y-1.5">
                <h3 className="font-display text-2xl font-medium text-ink">
                  {lang === 'ar' ? 'تم استلام طلب حجزك ✅' : 'Booking Request Sent ✅'}
                </h3>
                <p className="mx-auto max-w-sm text-xs leading-5 text-stone-600 sm:text-sm">
                  {confirmedDmChannel === 'whatsapp'
                    ? lang === 'ar'
                      ? 'أرسلنا لك رسالة تأكيد الانتظار على واتساب الآن. فور مراجعة الإدارة والموافقة، سيصلك كود الدخول (QR) تلقائياً في نفس محادثة واتساب.'
                      : 'We sent your pending confirmation message on WhatsApp. As soon as the studio approves your booking, your QR Check-In Pass will arrive automatically on WhatsApp.'
                    : lang === 'ar'
                      ? 'أرسلنا لك رسالة تأكيد الانتظار في محادثة إنستغرام الآن. فور مراجعة الإدارة والموافقة، سيصلك كود الدخول (QR) تلقائياً في نفس الشات.'
                      : 'We sent your pending confirmation message inside your Instagram chat. As soon as the studio approves your booking, your QR Check-In Pass will arrive automatically in DM.'}
                </p>
              </div>

              <div className="rounded-xl border border-stone-200 bg-white p-4 text-start text-xs space-y-1.5">
                <p className="font-semibold text-sm">{confirmed.serviceSummary}</p>
                <p>
                  {confirmed.bookingDate} · {confirmed.startTime}–{confirmed.endTime}
                </p>
                {confirmed.staffMemberName && (
                  <p>
                    {t.specialistAssigned}: <b>{confirmed.staffMemberName}</b>{' '}
                    {confirmed.staffAssignmentMode === 'auto' ? `(${t.autoMatchedTag})` : ''}
                  </p>
                )}
                <p>
                  {t.total}: <b>{formatCurrency(confirmed.totalPrice, confirmed.currency)}</b> · {t.deposit}:{' '}
                  <b>{formatCurrency(confirmed.depositRequired, confirmed.currency)}</b>
                </p>
              </div>

              <div className="rounded-xl border border-emerald-200 bg-emerald-50/80 p-4 text-center space-y-1.5">
                <p className="inline-flex items-center justify-center gap-1.5 text-sm font-semibold text-emerald-950">
                  <span>{lang === 'ar' ? 'يمكنك إغلاق هذه الصفحة الآن' : 'You can close this page now'}</span>
                  <span
                    aria-hidden="true"
                    className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-emerald-300 bg-white text-emerald-900"
                  >
                    <X size={12} />
                  </span>
                </p>
                <p className="text-xs leading-5 text-emerald-900">
                  {confirmedDmChannel === 'whatsapp'
                    ? lang === 'ar'
                      ? 'اضغط على علامة ✕ في أعلى الشاشة لإغلاق هذه الصفحة والعودة مباشرة إلى محادثة واتساب.'
                      : 'Tap the ✕ at the top of your screen to close this page and return straight to WhatsApp.'
                    : lang === 'ar'
                      ? 'اضغط على علامة ✕ في أعلى الشاشة لإغلاق هذه الصفحة والعودة مباشرة إلى محادثة إنستغرام.'
                      : 'Tap the ✕ at the top of your screen to close this page and go straight back to your Instagram chat.'}
                </p>
              </div>
            </div>
          ) : (
            <div className="flex-1 space-y-4 overflow-y-auto p-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] text-center sm:p-6">
              {igAutoQrQueued && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-xs font-medium text-emerald-950">
                  {confirmedDmChannel === 'whatsapp'
                    ? lang === 'ar'
                      ? '📩 تم ربط الحجز بمحادثة واتساب — سيصلك كود الـ QR تلقائياً في الرسائل ✅'
                      : '📩 Linked to WhatsApp — your QR Check-In Pass is sent to your WhatsApp chat automatically ✅'
                    : lang === 'ar'
                      ? '📩 تم ربط الحجز بحسابك على إنستغرام — سيصلك كود الـ QR تلقائياً في الرسائل ✅'
                      : '📩 Linked to your Instagram DM — your QR Check-In Pass is sent to your DM automatically ✅'}
                </div>
              )}
              <p className="text-sm text-stone-600">{t.pendingDepositMsg}</p>
              <div className="flex flex-col items-center gap-2.5">
                <QrCodeBox value={confirmed.qrToken} size={172} />
                <p className="font-mono text-[11px] text-stone-500">{confirmed.qrToken}</p>
                <DownloadQrButton
                  value={confirmed.qrToken}
                  storeName={provider.name}
                  serviceSummary={confirmed.serviceSummary}
                  dateTimeLine={`${confirmed.bookingDate} · ${confirmed.startTime}–${confirmed.endTime}`}
                  qrToken={confirmed.qrToken}
                  lang={lang}
                />
              </div>
              {isGuest && <GuestQrWarningFlag lang={lang} />}
              <div className="rounded-xl border border-stone-200 bg-white p-4 text-left text-xs space-y-1.5">
                <p className="font-semibold text-sm">{confirmed.serviceSummary}</p>
                <p>
                  {confirmed.bookingDate} · {confirmed.startTime}–{confirmed.endTime}
                </p>
                {confirmed.staffMemberName && (
                  <p>
                    {t.specialistAssigned}: <b>{confirmed.staffMemberName}</b>{' '}
                    {confirmed.staffAssignmentMode === 'auto' ? `(${t.autoMatchedTag})` : ''}
                  </p>
                )}
                <p>
                  {t.total}: <b>{formatCurrency(confirmed.totalPrice, confirmed.currency)}</b> · {t.deposit}:{' '}
                  <b>{formatCurrency(confirmed.depositRequired, confirmed.currency)}</b>
                </p>
              </div>
              <div className="grid gap-2">
                <a
                  href={bookingWhatsAppUrl(
                    provider.whatsappNumber,
                    buildBookingWhatsAppMessage(confirmed, confirmed.serviceSummary, provider, 'clientToProvider'),
                  )}
                  target="_blank"
                  rel="noreferrer"
                  className="primary-button w-full"
                >
                  {t.sendWhatsapp}
                </a>
                <button
                  type="button"
                  onClick={() => navigate(`/check-in/${confirmed.qrToken}`)}
                  className="rounded-[10px] border border-stone-200 bg-white py-2.5 text-sm font-medium text-ink"
                >
                  {t.viewPass}
                </button>
                <p className="text-[11px] text-stone-500">
                  {isGuest
                    ? lang === 'ar'
                      ? 'احتفظ بصورة رمز الـ QR الآن — الحجز كضيف لا يظهر في تبويب حجوزاتي بعد إغلاق الصفحة.'
                      : 'Keep your downloaded QR image safe — guest bookings cannot be recovered from My Bookings after closing this page.'
                    : lang === 'ar'
                      ? 'يمكنك عرض بطاقة الدخول أو إلغاء الحجز من صفحة البطاقة أو من تبويب حجوزاتي.'
                      : 'You can view your QR pass or cancel this booking anytime from the pass page or My Bookings.'}
                </p>
                {isSignedIn && (
                  <button
                    type="button"
                    onClick={onOpenBookingsTab}
                    className="rounded-[10px] border border-stone-200 bg-stone-50 py-2.5 text-xs font-semibold text-stone-700 hover:bg-stone-100"
                  >
                    {lang === 'ar' ? 'عرض في تبويب حجوزاتي' : 'Open in My Bookings tab'}
                  </button>
                )}
              </div>
            </div>
          )
        ) : (
          <form onSubmit={onSubmit} className="flex-1 space-y-4 overflow-y-auto p-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:p-5">

            <div className="rounded-xl border border-stone-200 bg-white p-4 space-y-2">
              {services.map((s) => (
                <div key={s.id} className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-medium truncate">
                    {s.title} ({formatDurationLabel(s.durationMinutes)})
                  </span>
                  <button
                    type="button"
                    onClick={() => onRemove(s.id)}
                    className="rounded p-1 text-stone-400 hover:bg-rose-50 hover:text-rose-700"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}
              {currencyLines.length > 1 && (
                <div className="flex items-center gap-2 border-t border-stone-100 pt-2">
                  <span className="text-xs text-stone-500">{t.currency}:</span>
                  {currencyLines.map((line) => (
                    <button
                      key={line.currency}
                      type="button"
                      onClick={() => setCurrency(line.currency)}
                      className={`rounded-md px-2.5 py-1 text-xs font-semibold ${
                        quote?.currency === line.currency ? 'bg-ink text-white' : 'bg-stone-100 text-stone-700'
                      }`}
                    >
                      {line.currency}
                    </button>
                  ))}
                </div>
              )}
              {quote && (
                <div className="flex items-center justify-between border-t border-stone-100 pt-2 text-xs">
                  <span>
                    {t.total}: <b>{formatCurrency(quote.totalPrice, quote.currency)}</b>
                  </span>
                  <span>
                    {t.deposit}: <b>{formatCurrency(quote.depositRequired, quote.currency)}</b>
                  </span>
                </div>
              )}
            </div>

            {eligibleStaff.length > 0 && (
              <div>
                <label className="field-label flex items-center gap-1.5">
                  <UserCheck size={13} /> {t.specialistLabel}
                </label>
                <div className="grid gap-2 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={() => setSelectedStaffId('any')}
                    className={`flex items-center gap-2.5 rounded-xl border p-2.5 text-start transition ${
                      effectiveStaffId === 'any'
                        ? 'border-ink bg-ink text-white'
                        : 'border-stone-200 bg-white text-ink hover:bg-stone-50'
                    }`}
                  >
                    <Sparkles size={15} className="shrink-0" />
                    <span className="min-w-0">
                      <span className="block text-xs font-semibold leading-tight">{t.anyAvailableStaff}</span>
                      <span className="block truncate text-[10px] opacity-80">{t.anyAvailableHint}</span>
                    </span>
                  </button>
                  {eligibleStaff.map((member) => {
                    const active = effectiveStaffId === member.id;
                    return (
                      <button
                        key={member.id}
                        type="button"
                        onClick={() => setSelectedStaffId(member.id)}
                        className={`flex items-center gap-2.5 rounded-xl border p-2.5 text-start transition ${
                          active
                            ? 'border-ink bg-ink text-white'
                            : 'border-stone-200 bg-white text-ink hover:bg-stone-50'
                        }`}
                      >
                        {member.avatarUrl ? (
                          <img
                            src={member.avatarUrl}
                            alt={member.displayName}
                            className="h-7 w-7 shrink-0 rounded-full object-cover"
                          />
                        ) : (
                          <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-stone-100 text-[11px] font-bold text-ink">
                            {member.displayName.slice(0, 1).toUpperCase()}
                          </span>
                        )}
                        <span className="min-w-0">
                          <span className="block truncate text-xs font-semibold leading-tight">
                            {member.displayName}
                          </span>
                          <span className="block truncate text-[10px] opacity-75">
                            {member.specialty || member.roleName}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {staffMismatch && (
              <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-medium text-amber-900">
                {t.specialistIncompatibleError}
              </p>
            )}

            <div>
              <label className="field-label">{t.dateLabel}</label>
              <input
                type="date"
                min={localTodayYmd()}
                value={date}
                onChange={(e) => setDate(e.target.value)}
                required
                className="field-input"
              />
            </div>

            <div>
              <label className="field-label">{t.timeLabel}</label>
              {isClosedDay ? (
                <p className="rounded-xl bg-amber-50 p-3 text-xs text-amber-900">{t.closedDay}</p>
              ) : slotsLoading ? (
                <p className="text-xs text-stone-500">Loading slots…</p>
              ) : slots.filter((s) => s.available).length === 0 ? (
                <p className="rounded-xl bg-stone-100 p-3 text-xs text-stone-600">{t.noSlots}</p>
              ) : (
                <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                  {slots
                    .filter((s) => s.available)
                    .map((slot) => (
                      <button
                        key={slot.startTime}
                        type="button"
                        onClick={() => {
                          setSelectedTime(slot.startTime);
                          if (!slotTrackedRef.current) {
                            slotTrackedRef.current = true;
                            trackZahyaEvent({
                              eventType: 'booking_datetime',
                              stepName: 'booking_datetime',
                              storeSlug: provider.slug,
                              scope: 'store',
                              targetLabel: `${date} ${slot.startTime}`,
                            });
                          }
                        }}
                        className={`min-h-11 rounded-lg border py-2 text-xs font-semibold tabular-nums transition ${
                          selectedTime === slot.startTime
                            ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                            : 'border-stone-200 bg-white text-ink hover:border-stone-400'
                        }`}
                      >
                        {slot.startTime}
                      </button>
                    ))}
                </div>
              )}
            </div>

            {provider.offersHomeService && (
              <div>
                <label className="field-label">{t.locationLabel}</label>
                <div className="grid grid-cols-2 gap-2 text-xs font-semibold">
                  <button
                    type="button"
                    onClick={() => setLocationMode('studio')}
                    className={`rounded-lg border py-2 ${
                      locationMode === 'studio' ? 'border-ink bg-ink text-white' : 'border-stone-200 bg-white'
                    }`}
                  >
                    {t.studioOpt}
                  </button>
                  <button
                    type="button"
                    onClick={() => setLocationMode('home')}
                    className={`rounded-lg border py-2 ${
                      locationMode === 'home' ? 'border-ink bg-ink text-white' : 'border-stone-200 bg-white'
                    }`}
                  >
                    {t.homeOpt}
                  </button>
                </div>
                {locationMode === 'home' && (
                  <input
                    required
                    value={clientAddress}
                    onChange={(e) => setClientAddress(e.target.value)}
                    placeholder={t.addressLabel}
                    className="field-input mt-2"
                  />
                )}
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="field-label">{t.nameLabel}</label>
                <input
                  required
                  value={clientName}
                  onChange={(e) => setClientName(e.target.value)}
                  className="field-input"
                />
              </div>
              <div>
                <label className="field-label">{t.whatsappLabel}</label>
                <input
                  required
                  value={clientWhatsapp}
                  onChange={(e) => setClientWhatsapp(e.target.value)}
                  placeholder="012..."
                  className="field-input"
                />
              </div>
            </div>

            <div>
              <label className="field-label">{t.notesLabel}</label>
              <input value={notes} onChange={(e) => setNotes(e.target.value)} className="field-input" />
            </div>

            {(provider.instapayHandle || provider.vodafoneCashNumber || provider.bankakAccount) && (
              <div className="rounded-xl bg-stone-50 p-3 text-xs text-stone-700 space-y-1">
                <p className="font-semibold">{t.payUsing}</p>
                {provider.instapayHandle && <p>• InstaPay: {provider.instapayHandle}</p>}
                {provider.vodafoneCashNumber && <p>• Vodafone Cash: {provider.vodafoneCashNumber}</p>}
                {provider.bankakAccount && <p>• Bankak: {provider.bankakAccount}</p>}
              </div>
            )}

            <div>
              <label className="field-label">
                {receiptRequired ? t.receiptRequiredLabel : t.receiptLabel}
              </label>
              <label
                className={`flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed bg-white px-4 py-3 text-xs font-medium text-stone-700 hover:bg-stone-50 ${
                  receiptRequired && !receiptFile ? 'border-amber-400 bg-amber-50/30' : 'border-stone-300'
                }`}
              >
                <Upload size={14} />
                <span>{receiptFile ? receiptFile.name : 'Choose screenshot'}</span>
                <input
                  type="file"
                  accept="image/*"
                  className="sr-only"
                  onChange={(e) => {
                    const nextFile = e.target.files?.[0] ?? null;
                    setReceiptFile(nextFile);
                    setError('');
                    if (nextFile) {
                      trackZahyaEvent({
                        eventType: 'booking_receipt',
                        stepName: 'booking_receipt',
                        storeSlug: provider.slug,
                        scope: 'store',
                        targetLabel: nextFile.name,
                      });
                    }
                  }}
                />
              </label>
            </div>

            <div className="rounded-xl border border-stone-200 bg-stone-50/80 px-3 py-2 text-[11px] text-stone-600">
              {isSignedIn ? (
                <span>
                  {lang === 'ar'
                    ? `مسجل كـ ${user?.primaryEmailAddress?.emailAddress || user?.fullName || 'عميل'} — سيتم حفظ الحجز في حجوزاتي.`
                    : `Signed in${user?.primaryEmailAddress?.emailAddress ? ` as ${user.primaryEmailAddress.emailAddress}` : ''} — saved automatically to My Bookings.`}
                </span>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    {lang === 'ar'
                      ? 'الحجز كضيف متاح، أو سجل دخولك لحفظ سجل الحجوزات ورموز QR:'
                      : 'Guest booking works without an account, or sign in to save order history:'}
                  </span>
                  <button
                    type="button"
                    onClick={() => openScopedSignIn()}
                    className="font-semibold text-ink underline underline-offset-2"
                  >
                    {lang === 'ar' ? 'تسجيل الدخول' : 'Sign in (optional)'}
                  </button>
                </div>
              )}
            </div>

            {error && (
              <p role="alert" className="rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800">
                {error}
              </p>
            )}

            <button type="submit" disabled={submitting || !quote || staffMismatch} className="primary-button w-full">
              {submitting ? t.submitting : t.confirmBtn}
            </button>
          </form>
        )}
      </aside>
    </div>
  );
}
