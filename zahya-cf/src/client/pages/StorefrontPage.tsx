import {
  ChevronDown,
  ArrowLeft,
  ArrowRight,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronLeft,
  Clock3,
  Copy,
  Gift,
  Globe,
  Home,
  Images,
  MapPin,
  MessageCircle,
  Plus,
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
import {
  AnimatedEmptyTransition,
  ConnectedStepRail,
  LiveInputRequirements,
  SkeletonTransition,
  StackedSelectionDeck,
  SwipeActionRow,
  triggerParticleBurst,
  useElasticOverscroll,
} from '../components/MotionPrimitives.tsx';
import { evaluateBookingInputRequirements } from '../../shared/microinteractions.ts';
import { MyBookingsPanel } from '../components/MyBookingsPanel.tsx';
import { InstagramBrandIcon, WhatsAppBrandIcon } from '../components/PlatformIcons.tsx';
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
import {
  getActiveBranches,
  getEligibleBranchesForServices,
  getEligibleStaffForBranch,
  isItemAvailableAtBranch,
  resolveBranchSchedule,
} from '../../shared/branches.ts';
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
import { resolvePortfolioLinkedServices } from '../../shared/portfolioLinks.ts';
import { getEligibleStaffForServices } from '../../shared/staffAllocation.ts';
import { bookingWhatsAppUrl, buildBookingWhatsAppMessage } from '../../shared/whatsappMessage.ts';
import type {
  Booking,
  CurrencyCode,
  PortfolioItem,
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

function addLocalDaysYmd(baseYmd: string, offset: number): string {
  const [y, m, d] = baseYmd.split('-').map(Number);
  const dt = new Date(Date.UTC(y || 2026, (m || 1) - 1, (d || 1) + offset));
  return dt.toISOString().slice(0, 10);
}

function formatDayChip(ymd: string, lang: UiLang): { dow: string; dayNum: string; month: string } {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y || 2026, (m || 1) - 1, d || 1));
  const loc = lang === 'ar' ? 'ar-EG' : 'en-US';
  return {
    dow: new Intl.DateTimeFormat(loc, { weekday: 'short', timeZone: 'UTC' }).format(dt),
    dayNum: String(dt.getUTCDate()),
    month: new Intl.DateTimeFormat(loc, { month: 'short', timeZone: 'UTC' }).format(dt),
  };
}

function formatShortDate(ymd: string, lang: UiLang): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y || 2026, (m || 1) - 1, d || 1));
  return new Intl.DateTimeFormat(lang === 'ar' ? 'ar-EG' : 'en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(dt);
}

function formatHourRange(openHour: number, closeHour: number): string {
  const fmt = (h: number) => `${String(h).padStart(2, '0')}:00`;
  return `${fmt(openHour)}–${fmt(closeHour)}`;
}

function ServiceThumbnailFrame({
  imageUrl,
  alt,
  category,
  accentColor,
  durationLabel,
}: {
  imageUrl?: string;
  alt: string;
  category: string;
  accentColor: string;
  durationLabel: string;
}) {
  return (
    <div className="relative aspect-video w-full overflow-hidden bg-stone-100">
      {imageUrl ? (
        <>
          <img
            src={imageUrl}
            alt=""
            aria-hidden="true"
            loading="lazy"
            className="pointer-events-none absolute inset-0 h-full w-full scale-125 object-cover opacity-70 blur-xl saturate-125"
          />
          <span aria-hidden="true" className="pointer-events-none absolute inset-0 bg-black/[0.05]" />
          <img
            src={imageUrl}
            alt={alt}
            loading="lazy"
            className="relative z-10 h-full w-full object-contain transition duration-300 group-hover:scale-[1.02]"
          />
        </>
      ) : (
        <div
          className="grid h-full place-items-center p-4 text-center"
          style={{ backgroundColor: `${accentColor}14` }}
        >
          <span className="text-xs font-semibold uppercase tracking-wider text-stone-500">
            {category}
          </span>
        </div>
      )}
      <span className="absolute bottom-2.5 end-2.5 z-20 inline-flex items-center gap-1 rounded-full bg-black/65 px-2.5 py-0.5 text-[11px] font-semibold text-white backdrop-blur-sm">
        <Clock3 size={11} /> {durationLabel}
      </span>
    </div>
  );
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
  const [storeSection, setStoreSection] = useState<'services' | 'lookbook'>('services');
  const [lang, setLang] = useState<UiLang>(() => readSavedLang());
  const [provider, setProvider] = useState<Provider | null>(null);
  const [services, setServices] = useState<Service[]>([]);
  const [offers, setOffers] = useState<Service[]>([]);
  const [portfolio, setPortfolio] = useState<PortfolioItem[]>([]);
  const [staff, setStaff] = useState<PublicStaffMember[]>([]);
  const [preferredStaffId, setPreferredStaffId] = useState('any');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [svcCat, setSvcCat] = useState('__all__');
  const [serviceQuery, setServiceQuery] = useState('');
  const [selectedBranchId, setSelectedBranchId] = useState<string>(() => {
    try {
      return new URLSearchParams(window.location.search).get('branch')?.trim() || '';
    } catch {
      return '';
    }
  });
  const [branchesModalOpen, setBranchesModalOpen] = useState(false);
  const [branchSearchQuery, setBranchSearchQuery] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [lightboxItem, setLightboxItem] = useState<PortfolioItem | null>(null);
  const [igContextToken, setIgContextToken] = useState<string>(() => readIgContextToken(slug));
  const [dmChannel, setDmChannel] = useState<'instagram' | 'whatsapp'>(() => readDmChannelFromUrl(slug));

  const t = useMemo(() => getCopy(lang), [lang]);
  const isRtl = lang === 'ar';

  useEffect(() => {
    setActiveTab(readStorefrontTabFromUrl());
    setStoreSection('services');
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
          portfolio?: PortfolioItem[];
          staff?: PublicStaffMember[];
          error?: string;
        };
        if (!r.ok || !data.provider) throw new Error(data.error || 'Studio not found.');
        if (!cancelled) {
          const loadedServices = data.services ?? [];
          const loadedOffers = data.offers ?? [];
          const allCatalog = [...loadedOffers, ...loadedServices];
          setProvider(data.provider);
          if (data.provider.slug && data.provider.slug !== slug) {
            try {
              const nextBase = isPrefixedStorePath
                ? `/s/${encodeURIComponent(data.provider.slug)}`
                : `/${encodeURIComponent(data.provider.slug)}`;
              const nextPath = serviceId
                ? `${nextBase}/service/${encodeURIComponent(serviceId)}`
                : nextBase;
              window.history.replaceState({}, '', `${nextPath}${window.location.search}`);
            } catch {
              // Ignore history replacement restrictions.
            }
          }
          setServices(loadedServices);
          setOffers(loadedOffers);
          setPortfolio(data.portfolio ?? []);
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

  const activeBranches = useMemo(() => getActiveBranches(provider), [provider]);
  const selectedBranch = useMemo(
    () => (selectedBranchId ? activeBranches.find((b) => b.id === selectedBranchId) ?? null : null),
    [activeBranches, selectedBranchId],
  );
  const visibleOffers = useMemo(
    () => (selectedBranch ? offers.filter((o) => isItemAvailableAtBranch(o, selectedBranch.id)) : offers),
    [offers, selectedBranch],
  );
  const branchScopedServices = useMemo(
    () => (selectedBranch ? services.filter((s) => isItemAvailableAtBranch(s, selectedBranch.id)) : services),
    [services, selectedBranch],
  );
  const serviceCats = useMemo(
    () => [...new Set(branchScopedServices.map((s) => s.category).filter(Boolean))],
    [branchScopedServices],
  );
  const visibleServices = useMemo(() => {
    const q = serviceQuery.trim().toLowerCase();
    return branchScopedServices.filter((s) => {
      if (svcCat !== '__all__' && s.category !== svcCat) return false;
      if (!q) return true;
      return (
        s.title.toLowerCase().includes(q) ||
        s.category.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q)
      );
    });
  }, [branchScopedServices, svcCat, serviceQuery]);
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
      <main className="mx-auto max-w-6xl space-y-6 bg-paper px-4 py-8">
        <div className="h-36 animate-pulse rounded-3xl bg-white" />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-64 animate-pulse rounded-3xl bg-white" />
          ))}
        </div>
      </main>
    );
  }

  if (error || !provider) {
    return (
      <main className="grid min-h-screen place-items-center bg-paper p-6 text-center text-ink">
        <div className="max-w-md rounded-3xl border border-stone-200 bg-white p-8 shadow-sm">
          <h1 className="font-display text-3xl">Studio not found</h1>
          <p className="mt-2 text-sm text-stone-500">{error || 'Check the link or explore other studios.'}</p>
          <button type="button" onClick={() => navigate('/')} className="primary-button mt-6 bg-ink">
            Zahya
          </button>
        </div>
      </main>
    );
  }

  const accentStyle = { '--accent': provider.accentColor || '#8b5e68' } as React.CSSProperties;

  function toggleService(svc: Service, sourceEl?: HTMLElement | null) {
    setSelectedIds((prev) => {
      if (prev.includes(svc.id)) return prev.filter((id) => id !== svc.id);
      if (prev.length >= 10) return prev;
      if (sourceEl) triggerParticleBurst(sourceEl, { color: provider?.accentColor || '#10b981' });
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

  function bookServiceNow(svc: Service) {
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
    setSelectedIds((prev) => {
      if (prev.length === 0) return [svc.id];
      if (prev.includes(svc.id)) return prev;
      if (prev.length >= 10) return prev;
      return [...prev, svc.id];
    });
    setDrawerOpen(true);
  }

  function bookLinkedServices(linked: Service[]) {
    if (linked.length === 0) return;
    setSelectedIds(linked.map((s) => s.id).slice(0, 10));
    setLightboxItem(null);
    setDrawerOpen(true);
  }

  const detailService = serviceId ? allCatalog.find((s) => s.id === serviceId) : undefined;
  const waHref = provider.whatsappNumber
    ? bookingWhatsAppUrl(provider.whatsappNumber, lang === 'ar' ? `أهلاً ${provider.name}` : `Hi ${provider.name}`)
    : '';
  const igHref = provider.instagramHandle
    ? `https://instagram.com/${provider.instagramHandle.replace(/^@+/, '')}`
    : '';

  return (
    <main
      dir={isRtl ? 'rtl' : 'ltr'}
      style={accentStyle}
      className="min-h-screen bg-paper pb-[calc(6.5rem+env(safe-area-inset-bottom))] text-ink sm:pb-28"
    >
      {/* SINGLE COMPACT STICKY HEADER */}
      <header className="sticky top-0 z-30 border-b border-stone-200/70 bg-paper/95 backdrop-blur-xl">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-2 px-3 sm:h-16 sm:px-6">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <button
              type="button"
              onClick={() => {
                if (serviceId) navigate(storeBaseHref);
                else if (activeTab !== 'store') switchStoreTab('store');
                else navigate('/');
              }}
              aria-label={lang === 'ar' ? 'رجوع' : 'Back'}
              className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-stone-200/80 bg-white text-ink transition hover:bg-stone-50"
            >
              <ChevronLeft size={18} className="rtl:rotate-180" />
            </button>
            <button
              type="button"
              onClick={() => {
                setStoreSection('services');
                switchStoreTab('store');
              }}
              className="flex min-w-0 items-center gap-2 text-start"
            >
              <span
                className="grid h-8 w-8 shrink-0 place-items-center overflow-hidden rounded-lg font-display text-sm font-semibold text-white"
                style={{ backgroundColor: provider.accentColor || '#8b5e68' }}
              >
                {provider.logoUrl ? (
                  <img src={provider.logoUrl} alt={provider.name} className="h-full w-full object-cover" />
                ) : (
                  provider.name.charAt(0).toUpperCase()
                )}
              </span>
              <span className="truncate font-display text-base font-medium leading-none sm:text-lg">
                {provider.name}
              </span>
            </button>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => switchStoreTab(activeTab === 'bookings' ? 'store' : 'bookings')}
              className={`inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-xl px-2.5 text-xs font-semibold transition sm:px-3 ${
                activeTab === 'bookings'
                  ? 'bg-ink text-white'
                  : 'border border-stone-200/80 bg-white text-ink hover:bg-stone-50'
              }`}
            >
              <Ticket size={14} className="shrink-0" />
              <span className="hidden sm:inline">{lang === 'ar' ? 'حجوزاتي' : 'Bookings'}</span>
            </button>
            <button
              type="button"
              onClick={toggleLang}
              aria-label="Language"
              className="inline-flex h-9 items-center gap-1 whitespace-nowrap rounded-xl border border-stone-200/80 bg-white px-2.5 text-xs font-semibold text-stone-700 hover:bg-stone-50"
            >
              <Globe size={13} /> {t.langBtn}
            </button>
            <ThemeButton />
            {authLoaded && !isSignedIn && (
              <button
                type="button"
                onClick={() => openScopedSignIn()}
                className="hidden h-9 items-center whitespace-nowrap rounded-xl border border-stone-200/80 bg-white px-3 text-xs font-semibold text-stone-700 hover:bg-stone-50 sm:inline-flex"
              >
                {lang === 'ar' ? 'دخول' : 'Sign in'}
              </button>
            )}
            {isSignedIn && <ScopedUserMenu lang={lang} />}
          </div>
        </div>
      </header>

      {activeTab === 'bookings' ? (
        <section className="mx-auto max-w-4xl px-3.5 pt-5 sm:px-6 sm:pt-8">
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
            onBookNow={() => bookServiceNow(detailService)}
          />
        ) : (
          <section className="mx-auto max-w-md px-4 py-16 text-center">
            <div className="surface-card p-8">
              <h2 className="font-display text-2xl font-medium">Service not found</h2>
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
        <div className="mx-auto max-w-6xl space-y-4 px-3.5 pt-3 sm:space-y-6 sm:px-6 sm:pt-5">
          {/* COMPACT STUDIO PROFILE HERO */}
          <section className="surface-card p-3 sm:p-4">
            <div className="flex items-center justify-between gap-2.5">
              <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
                <div
                  className="grid h-11 w-11 shrink-0 place-items-center overflow-hidden rounded-xl font-display text-lg font-semibold text-white shadow-sm sm:h-12 sm:w-12 sm:text-xl"
                  style={{ backgroundColor: provider.accentColor || '#8b5e68' }}
                >
                  {provider.logoUrl ? (
                    <img src={provider.logoUrl} alt={provider.name} className="h-full w-full object-cover" />
                  ) : (
                    provider.name.charAt(0).toUpperCase()
                  )}
                </div>
                <div className="min-w-0">
                  <h1 className="truncate font-display text-lg font-medium leading-tight tracking-[-0.015em] sm:text-xl">
                    {provider.name}
                  </h1>
                  {provider.tagline && (
                    <p className="mt-0.5 line-clamp-1 text-[11px] text-stone-500 sm:text-xs">
                      {provider.tagline}
                    </p>
                  )}
                </div>
              </div>

              {(waHref || igHref) && (
                <div className="flex shrink-0 items-center gap-1.5">
                  {waHref && (
                    <a
                      href={waHref}
                      target="_blank"
                      rel="noreferrer"
                      aria-label="WhatsApp"
                      title="WhatsApp"
                      className="grid h-9 w-9 place-items-center rounded-xl border border-stone-200/90 bg-white transition hover:border-emerald-300 hover:bg-stone-50"
                    >
                      <WhatsAppBrandIcon size={18} />
                    </a>
                  )}
                  {igHref && (
                    <a
                      href={igHref}
                      target="_blank"
                      rel="noreferrer"
                      aria-label="Instagram"
                      title={`@${provider.instagramHandle.replace(/^@+/, '')}`}
                      className="grid h-9 w-9 place-items-center rounded-xl border border-stone-200/90 bg-white transition hover:border-stone-300 hover:bg-stone-50"
                    >
                      <InstagramBrandIcon size={18} />
                    </a>
                  )}
                </div>
              )}
            </div>

            <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-stone-100 pt-2">
              <span className="inline-flex items-center gap-1 rounded-full border border-stone-200/80 bg-stone-50 px-2 py-0.5 text-[10.5px] font-medium text-stone-600">
                <Clock3 size={10} className="text-stone-500" />
                {formatHourRange(
                  resolveBranchSchedule(provider, selectedBranch).openHour,
                  resolveBranchSchedule(provider, selectedBranch).closeHour,
                )}
              </span>
              {activeBranches.length > 1 ? (
                <button
                  type="button"
                  onClick={() => {
                    setBranchSearchQuery('');
                    setBranchesModalOpen(true);
                  }}
                  className="inline-flex max-w-[210px] items-center gap-1 rounded-full border border-stone-200 bg-white px-2.5 py-0.5 text-[10.5px] font-semibold text-ink hover:border-stone-400 sm:max-w-[280px]"
                >
                  <MapPin size={10} className="shrink-0 text-stone-500" />
                  <span className="truncate">
                    {selectedBranch
                      ? selectedBranch.name
                      : lang === 'ar'
                        ? `${activeBranches.length} فروع`
                        : `${activeBranches.length} Branches`}
                  </span>
                  <ChevronDown size={10} className="shrink-0 text-stone-400" />
                </button>
              ) : (
                provider.studioAddress &&
                (provider.studioMapsUrl ? (
                  <a
                    href={provider.studioMapsUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex max-w-[175px] items-center gap-1 truncate rounded-full border border-stone-200/80 bg-stone-50 px-2 py-0.5 text-[10.5px] font-medium text-stone-600 hover:border-stone-400 hover:text-ink sm:max-w-[260px]"
                  >
                    <MapPin size={10} className="shrink-0 text-stone-500" />
                    <span className="truncate">{provider.studioAddress}</span>
                  </a>
                ) : (
                  <span className="inline-flex max-w-[175px] items-center gap-1 truncate rounded-full border border-stone-200/80 bg-stone-50 px-2 py-0.5 text-[10.5px] font-medium text-stone-600 sm:max-w-[260px]">
                    <MapPin size={10} className="shrink-0 text-stone-500" />
                    <span className="truncate">{provider.studioAddress}</span>
                  </span>
                ))
              )}
              {provider.offersHomeService && (
                <span className="inline-flex items-center gap-1 rounded-full border border-stone-200/80 bg-stone-50 px-2 py-0.5 text-[10.5px] font-medium text-stone-600">
                  <Home size={10} className="text-stone-500" />
                  {t.homeOpt}
                </span>
              )}
              {igContextToken && (
                <span className="status-tag py-0.5 text-[10.5px]">
                  <span className="h-[5px] w-[5px] rounded-full bg-emerald-600" />
                  {dmChannel === 'whatsapp'
                    ? lang === 'ar'
                      ? 'متصل بواتساب · QR في المحادثة'
                      : 'WhatsApp linked · QR in chat'
                    : lang === 'ar'
                      ? 'متصل بإنستغرام · QR في الخاص'
                      : 'IG linked · QR in DM'}
                </span>
              )}
            </div>
          </section>

          {/* SECTION SWITCHER (ONLY WHEN LOOKBOOK EXISTS) */}
          {portfolio.length > 0 && (
            <div className="flex items-center justify-between gap-3">
              <div
                role="tablist"
                aria-label={lang === 'ar' ? 'أقسام المتجر' : 'Store sections'}
                className="inline-flex w-full rounded-2xl border border-stone-200 bg-white p-1 sm:w-auto"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={storeSection === 'services'}
                  onClick={() => setStoreSection('services')}
                  className={`flex flex-1 items-center justify-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold transition sm:flex-initial ${
                    storeSection === 'services' ? 'bg-ink text-white shadow-sm' : 'text-stone-600 hover:text-ink'
                  }`}
                >
                  <Sparkles size={13} />
                  {t.servicesTitle}
                  <span className={`rounded-full px-1.5 py-0.5 text-[10px] ${storeSection === 'services' ? 'bg-white/20 text-white' : 'bg-stone-100 text-stone-600'}`}>
                    {services.length + offers.length}
                  </span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={storeSection === 'lookbook'}
                  onClick={() => setStoreSection('lookbook')}
                  className={`flex flex-1 items-center justify-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold transition sm:flex-initial ${
                    storeSection === 'lookbook' ? 'bg-ink text-white shadow-sm' : 'text-stone-600 hover:text-ink'
                  }`}
                >
                  <Images size={13} />
                  {t.portfolioTitle}
                  <span className={`rounded-full px-1.5 py-0.5 text-[10px] ${storeSection === 'lookbook' ? 'bg-white/20 text-white' : 'bg-stone-100 text-stone-600'}`}>
                    {portfolio.length}
                  </span>
                </button>
              </div>
            </div>
          )}

          {/* LOOKBOOK VIEW */}
          {storeSection === 'lookbook' && portfolio.length > 0 ? (
            <section className="grid grid-cols-2 gap-3 sm:gap-5 md:grid-cols-3">
              {portfolio.map((item) => {
                const linked = resolvePortfolioLinkedServices(item, allCatalog, true);
                return (
                  <article
                    key={item.id}
                    className="group surface-card overflow-hidden transition hover:shadow-md"
                  >
                    <button
                      type="button"
                      onClick={() => setLightboxItem(item)}
                      className="relative block aspect-square w-full overflow-hidden bg-stone-100"
                    >
                      <img
                        src={item.imageUrl}
                        alt={item.title}
                        className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.03]"
                      />
                    </button>
                    <div className="flex items-center justify-between gap-2 p-3 sm:p-4">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-ink">{item.title}</p>
                        <p className="truncate text-[11px] text-stone-500">{item.category}</p>
                      </div>
                      {linked.length > 0 && (
                        <button
                          type="button"
                          onClick={() => bookLinkedServices(linked)}
                          className="shrink-0 rounded-xl bg-[var(--accent)] px-3 py-1.5 text-[11px] font-semibold text-white transition hover:brightness-95"
                        >
                          {t.bookLook}
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </section>
          ) : (
            <div className="space-y-5 sm:space-y-7">
              {/* BRANCH FILTER BAR (ONLY WHEN MULTI-BRANCH) */}
              {activeBranches.length > 1 && (
                activeBranches.length <= 5 ? (
                  <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5">
                    <button
                      type="button"
                      onClick={() => setSelectedBranchId('')}
                      className={`filter-pill shrink-0 whitespace-nowrap ${!selectedBranchId ? 'filter-pill-active' : ''}`}
                    >
                      {lang === 'ar' ? `كل الفروع (${activeBranches.length})` : `All branches (${activeBranches.length})`}
                    </button>
                    {activeBranches.map((br) => (
                      <button
                        key={br.id}
                        type="button"
                        onClick={() => setSelectedBranchId(br.id)}
                        className={`filter-pill inline-flex shrink-0 items-center gap-1 whitespace-nowrap ${
                          selectedBranchId === br.id ? 'filter-pill-active' : ''
                        }`}
                      >
                        <MapPin size={11} />
                        {br.name}
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-2 rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs">
                    <div className="flex min-w-0 items-center gap-2">
                      <MapPin size={14} className="shrink-0 text-stone-500" />
                      <span className="truncate font-semibold text-ink">
                        {selectedBranch
                          ? selectedBranch.name
                          : lang === 'ar'
                            ? `كل الفروع (${activeBranches.length})`
                            : `All branches (${activeBranches.length})`}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {selectedBranchId && (
                        <button
                          type="button"
                          onClick={() => setSelectedBranchId('')}
                          className="rounded-lg border border-stone-200 px-2 py-1 text-[11px] font-medium text-stone-600 hover:bg-stone-50"
                        >
                          {lang === 'ar' ? 'الكل' : 'All'}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setBranchSearchQuery('');
                          setBranchesModalOpen(true);
                        }}
                        className="rounded-lg border border-stone-200 bg-stone-50 px-2.5 py-1 text-[11px] font-semibold text-ink hover:bg-stone-100"
                      >
                        {lang === 'ar' ? 'اختر فرع' : 'Choose'}
                      </button>
                    </div>
                  </div>
                )
              )}

              {/* OFFERS (Compact Promo Cards) */}
              {visibleOffers.length > 0 && (
                <section className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <Gift size={16} className="text-amber-700" />
                      <h2 className="font-display text-lg font-medium sm:text-xl">
                        {lang === 'ar' ? 'العروض' : 'Offers'}
                      </h2>
                    </div>
                    {visibleOffers.length > 1 && (
                      <span className="count-chip">
                        {visibleOffers.length}
                      </span>
                    )}
                  </div>

                  <div
                    className={
                      visibleOffers.length > 1
                        ? 'no-scrollbar -mx-3.5 flex snap-x snap-mandatory gap-3 overflow-x-auto px-3.5 pb-1 sm:mx-0 sm:grid sm:grid-cols-2 sm:overflow-visible sm:px-0 lg:grid-cols-3'
                        : 'grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3'
                    }
                  >
                    {visibleOffers.map((offer) => {
                      const isSelected = selectedIds.includes(offer.id);
                      const lines = getServicePriceLines(provider, offer);
                      const mainLine = lines[0];
                      const origAmt = mainLine ? getOfferOriginalPriceForCurrency(offer, mainLine.currency) : 0;
                      const savings = mainLine ? computeOfferSavingsPercent(mainLine.amount, origAmt) : null;
                      const dep = mainLine
                        ? resolveDepositForService(provider, offer, mainLine.amount, mainLine.currency)
                        : 0;
                      const detailHref = serviceDetailHref(offer.id);
                      const includedNames = (offer.includedServiceIds ?? [])
                        .map((id) => services.find((s) => s.id === id)?.title)
                        .filter((x): x is string => Boolean(x));
                      const detailSummary = [
                        includedNames.length > 0
                          ? `${lang === 'ar' ? 'يشمل' : 'Includes'}: ${includedNames.join(' + ')}`
                          : '',
                        offer.description,
                      ]
                        .filter(Boolean)
                        .join(' · ');

                      return (
                        <article
                          key={offer.id}
                          className={`group flex flex-col justify-between rounded-2xl border bg-white p-3.5 transition-all hover:shadow-md ${
                            offers.length > 1 ? 'w-[86%] max-w-[330px] shrink-0 snap-start sm:w-auto sm:max-w-none' : ''
                          } ${
                            isSelected
                              ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]'
                              : 'border-amber-200/80'
                          }`}
                        >
                          <div>
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="inline-flex items-center gap-1 rounded-md bg-ink px-2 py-0.5 text-[10px] font-semibold text-white">
                                  <Tag size={9} /> {offer.badgeLabel || (lang === 'ar' ? 'عرض' : 'Offer')}
                                </span>
                                {savings !== null && !(offer.badgeLabel && /\d+\s*%/.test(offer.badgeLabel)) && (
                                  <span className="status-tag py-0.5 text-[10px]">
                                    <span className="h-[5px] w-[5px] rounded-full bg-emerald-600" />
                                    -{savings}%
                                  </span>
                                )}
                              </div>
                              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-stone-100 px-2 py-0.5 text-[10.5px] font-semibold text-stone-600">
                                <Clock3 size={10} /> {formatDurationLabel(offer.durationMinutes)}
                              </span>
                            </div>

                            <div className="mt-2.5 flex items-start gap-2.5">
                              {offer.imageUrl && (
                                <a
                                  href={detailHref}
                                  onClick={(e) => {
                                    e.preventDefault();
                                    navigate(detailHref);
                                  }}
                                  className="relative block h-14 w-24 shrink-0 overflow-hidden rounded-xl bg-stone-100"
                                >
                                  <img
                                    src={offer.imageUrl}
                                    alt=""
                                    aria-hidden="true"
                                    loading="lazy"
                                    className="pointer-events-none absolute inset-0 h-full w-full scale-125 object-cover opacity-70 blur-lg saturate-125"
                                  />
                                  <img
                                    src={offer.imageUrl}
                                    alt={offer.title}
                                    loading="lazy"
                                    className="relative z-10 h-full w-full object-contain"
                                  />
                                </a>
                              )}
                              <div className="min-w-0 flex-1">
                                <a
                                  href={detailHref}
                                  onClick={(e) => {
                                    e.preventDefault();
                                    navigate(detailHref);
                                  }}
                                  className="block truncate font-display text-base font-medium leading-snug text-ink hover:underline"
                                >
                                  {offer.title}
                                </a>
                                {detailSummary && (
                                  <p className="mt-0.5 line-clamp-2 text-xs leading-4 text-stone-500">
                                    {detailSummary}
                                  </p>
                                )}
                                {offer.validUntil && (
                                  <p className="mt-0.5 text-[10.5px] font-medium text-amber-800">
                                    {lang === 'ar' ? `حتى ${offer.validUntil}` : `Until ${offer.validUntil}`}
                                  </p>
                                )}
                              </div>
                            </div>
                          </div>

                          <div className="mt-3 flex items-center justify-between gap-2 border-t border-stone-100 pt-2.5">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-baseline gap-1.5">
                                <span className="font-display text-base font-semibold text-ink tabular-nums sm:text-lg">
                                  {lines.map((l) => formatCurrency(l.amount, l.currency)).join(' / ')}
                                </span>
                                {origAmt > 0 && mainLine && origAmt > mainLine.amount && (
                                  <span className="text-[11px] text-stone-400 line-through tabular-nums">
                                    {formatCurrency(origAmt, mainLine.currency)}
                                  </span>
                                )}
                              </div>
                              {mainLine && dep > 0 && (
                                <p className="text-[10px] font-medium text-stone-500 tabular-nums">
                                  {t.deposit} {formatCurrency(dep, mainLine.currency)}
                                </p>
                              )}
                            </div>

                            <div className="flex shrink-0 items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => bookServiceNow(offer)}
                                className="inline-flex h-9 items-center justify-center rounded-xl bg-[var(--accent)] px-3.5 text-xs font-semibold text-white transition hover:brightness-95 active:scale-[0.99]"
                              >
                                {t.bookService}
                              </button>
                              <button
                                type="button"
                                onClick={(e) => toggleService(offer, e.currentTarget)}
                                aria-label={isSelected ? t.selected : t.addToSelection}
                                className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl border transition ${
                                  isSelected
                                    ? 'border-ink bg-ink text-white'
                                    : 'border-stone-200 bg-stone-50 text-ink hover:bg-stone-100'
                                }`}
                              >
                                {isSelected ? <Check size={15} strokeWidth={2.5} /> : <Plus size={15} />}
                              </button>
                            </div>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                </section>
              )}

              {/* SERVICES */}
              <section id="services" className="space-y-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-display text-xl font-medium sm:text-2xl">{t.servicesTitle}</h2>
                    {serviceCats.length > 1 && (
                      <div className="no-scrollbar flex gap-1.5 overflow-x-auto pb-0.5">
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
                  </div>
                  {services.length > 3 && (
                    <div className="relative w-full sm:w-60">
                      <Search size={14} className="pointer-events-none absolute start-3.5 top-1/2 -translate-y-1/2 text-stone-400" />
                      <input
                        type="search"
                        value={serviceQuery}
                        onChange={(e) => setServiceQuery(e.target.value)}
                        placeholder={t.searchServicesPlaceholder}
                        aria-label={t.searchServicesPlaceholder}
                        className="field-input h-10 rounded-full py-2 ps-9 text-xs"
                      />
                    </div>
                  )}
                </div>

                {services.length === 0 && offers.length === 0 ? (
                  <div className="surface-card p-10 text-center text-sm text-stone-500">
                    No services yet
                  </div>
                ) : services.length > 0 && visibleServices.length === 0 ? (
                  <div className="surface-card p-10 text-center text-sm text-stone-600">
                    <p>{t.noMatchingServices}</p>
                    <button
                      type="button"
                      onClick={() => {
                        setServiceQuery('');
                        setSvcCat('__all__');
                      }}
                      className="secondary-button mt-3 min-h-9 text-xs"
                    >
                      {t.resetFilters}
                    </button>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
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
                          className={`group flex flex-col justify-between overflow-hidden rounded-2xl border bg-white transition-all hover:shadow-md ${
                            isSelected
                              ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]'
                              : 'border-stone-200/80'
                          }`}
                        >
                          <a
                            href={detailHref}
                            onClick={(e) => {
                              e.preventDefault();
                              navigate(detailHref);
                            }}
                            className="block w-full"
                          >
                            <ServiceThumbnailFrame
                              imageUrl={svc.imageUrl}
                              alt={svc.title}
                              category={svc.category}
                              accentColor={provider.accentColor || '#8b5e68'}
                              durationLabel={formatDurationLabel(svc.durationMinutes)}
                            />
                          </a>

                          <div className="flex flex-1 flex-col justify-between p-3.5 sm:p-4">
                            <div>
                              <p className="text-[11px] font-semibold uppercase tracking-wide text-stone-400">
                                {svc.category}
                              </p>
                              <a
                                href={detailHref}
                                onClick={(e) => {
                                  e.preventDefault();
                                  navigate(detailHref);
                                }}
                                className="mt-0.5 block font-display text-lg font-medium leading-snug text-ink hover:underline sm:text-xl"
                              >
                                {svc.title}
                              </a>
                              {svc.description && (
                                <p className="mt-1 line-clamp-2 text-xs leading-5 text-stone-500">
                                  {svc.description}
                                </p>
                              )}
                            </div>

                            <div className="mt-3 space-y-2.5">
                              <div className="flex items-baseline justify-between gap-2">
                                <span className="font-display text-xl font-medium text-ink tabular-nums">
                                  {lines.map((l) => formatCurrency(l.amount, l.currency)).join(' / ')}
                                </span>
                                {mainLine && dep > 0 && (
                                  <span className="shrink-0 whitespace-nowrap rounded-full bg-stone-100 px-2 py-0.5 text-[10px] font-semibold text-stone-600 tabular-nums">
                                    {t.deposit} {formatCurrency(dep, mainLine.currency)}
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => bookServiceNow(svc)}
                                  className="inline-flex min-h-10 flex-1 items-center justify-center rounded-xl bg-[var(--accent)] px-4 text-xs font-semibold text-white transition hover:brightness-95 active:scale-[0.99]"
                                >
                                  {t.bookService}
                                </button>
                                <button
                                  type="button"
                                  onClick={(e) => toggleService(svc, e.currentTarget)}
                                  aria-label={isSelected ? t.selected : t.addToSelection}
                                  className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl border transition ${
                                    isSelected
                                      ? 'border-ink bg-ink text-white'
                                      : 'border-stone-200 bg-stone-50 text-ink hover:bg-stone-100'
                                  }`}
                                >
                                  {isSelected ? <Check size={16} strokeWidth={2.5} /> : <Plus size={16} />}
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
            </div>
          )}
        </div>
      )}

      {/* LOOKBOOK LIGHTBOX */}
      {lightboxItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          onClick={() => setLightboxItem(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative w-full max-w-2xl overflow-hidden rounded-3xl bg-white shadow-2xl"
          >
            <button
              type="button"
              onClick={() => setLightboxItem(null)}
              aria-label={t.close}
              className="absolute end-3 top-3 z-10 grid h-9 w-9 place-items-center rounded-full bg-white/95 text-ink shadow"
            >
              <X size={18} />
            </button>
            <img
              src={lightboxItem.imageUrl}
              alt={lightboxItem.title}
              className="max-h-[70vh] w-full bg-stone-100 object-contain"
            />
            <div className="flex flex-wrap items-center justify-between gap-3 p-4">
              <div>
                <p className="font-display text-lg font-medium text-ink">{lightboxItem.title}</p>
                <p className="text-xs text-stone-500">{lightboxItem.category}</p>
              </div>
              {(() => {
                const linked = resolvePortfolioLinkedServices(lightboxItem, allCatalog, true);
                if (linked.length === 0) return null;
                return (
                  <button
                    type="button"
                    onClick={() => bookLinkedServices(linked)}
                    className="primary-button min-h-10 px-4 text-xs"
                  >
                    {t.bookLook}
                  </button>
                );
              })()}
            </div>
          </div>
        </div>
      )}

      {/* FLOATING MULTI-SERVICE CART BAR */}
      {activeTab === 'store' && selectedServices.length > 0 && !drawerOpen && (
        <div className="zahya-empty-rise fixed inset-x-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-40 mx-auto max-w-lg rounded-2xl bg-ink px-3.5 py-2.5 text-white shadow-2xl">
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <StackedSelectionDeck
                items={selectedServices.map((s) => ({
                  id: s.id,
                  title: s.title,
                  imageUrl: s.imageUrl,
                }))}
              />
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold">
                  {t.servicesCount(selectedServices.length)}
                  {selectionSummary ? ` · ${formatDurationLabel(selectionSummary.totalDurationMinutes)}` : ''}
                </p>
                {selectionSummary ? (
                  <p className="text-sm font-bold tabular-nums opacity-95">
                    {formatCurrency(selectionSummary.totalPrice, selectionSummary.currency)}
                  </p>
                ) : (
                  <p className="text-[11px] text-rose-300">Mixed currencies</p>
                )}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => setSelectedIds([])}
                aria-label={t.clear}
                className="grid h-9 w-9 place-items-center rounded-xl bg-white/15 text-white hover:bg-white/25"
              >
                <X size={16} />
              </button>
              <button
                type="button"
                disabled={!selectionSummary}
                onClick={() => setDrawerOpen(true)}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[var(--accent)] px-4 text-xs font-semibold text-white shadow-sm transition hover:brightness-110 disabled:opacity-50"
              >
                {t.continueBook}
                <ArrowRight size={14} className="rtl:rotate-180" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 2-STEP BOOKING DRAWER */}
      {drawerOpen && selectedServices.length > 0 && (
        <BookingModal
          provider={provider}
          services={selectedServices}
          staff={staff}
          initialStaffId={preferredStaffId}
          initialBranchId={selectedBranchId}
          igContextToken={igContextToken}
          initialDmChannel={dmChannel}
          lang={lang}
          onClose={() => setDrawerOpen(false)}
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

      {/* BRANCHES DIRECTORY MODAL */}
      {branchesModalOpen && activeBranches.length > 1 && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-ink/55 p-0 backdrop-blur-[2px] sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setBranchesModalOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[82vh] w-full max-w-md flex-col overflow-hidden rounded-t-3xl border border-stone-200 bg-white shadow-2xl sm:rounded-2xl"
          >
            <div className="flex items-center justify-between border-b border-stone-100 px-5 py-4">
              <div className="flex items-center gap-2">
                <MapPin size={16} className="text-stone-500" />
                <h2 className="font-display text-xl font-medium">
                  {lang === 'ar' ? 'الفروع' : 'Branches'}
                </h2>
                <span className="count-chip">{activeBranches.length}</span>
              </div>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setBranchesModalOpen(false)}
                className="icon-button h-9 w-9"
              >
                <X size={16} />
              </button>
            </div>
            {activeBranches.length >= 4 && (
              <div className="border-b border-stone-100 px-4 py-2.5">
                <div className="relative">
                  <Search size={13} className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-stone-400" />
                  <input
                    type="search"
                    value={branchSearchQuery}
                    onChange={(e) => setBranchSearchQuery(e.target.value)}
                    placeholder={lang === 'ar' ? 'ابحث عن الفرع أو المنطقة…' : 'Search branch or area…'}
                    className="field-input h-9 py-1.5 ps-8 text-xs"
                  />
                </div>
              </div>
            )}
            <div className="flex-1 divide-y divide-stone-100 overflow-y-auto p-2">
              <button
                type="button"
                onClick={() => {
                  setSelectedBranchId('');
                  setBranchesModalOpen(false);
                }}
                className={`flex w-full items-center justify-between rounded-xl px-3.5 py-3 text-start text-xs transition ${
                  !selectedBranchId ? 'bg-stone-100 font-semibold text-ink' : 'text-stone-700 hover:bg-stone-50'
                }`}
              >
                <span>{lang === 'ar' ? 'عرض كل الفروع' : 'All branches'}</span>
                {!selectedBranchId && <Check size={14} />}
              </button>
              {activeBranches
                .filter((br) => {
                  const q = branchSearchQuery.trim().toLowerCase();
                  if (!q) return true;
                  return br.name.toLowerCase().includes(q) || br.address.toLowerCase().includes(q);
                })
                .map((br) => {
                  const sched = resolveBranchSchedule(provider, br);
                  const active = selectedBranchId === br.id;
                  return (
                    <div
                      key={br.id}
                      className={`flex items-start justify-between gap-2 rounded-xl px-3.5 py-3 text-xs transition ${
                        active ? 'bg-stone-100' : 'hover:bg-stone-50'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedBranchId(br.id);
                          setBranchesModalOpen(false);
                        }}
                        className="min-w-0 flex-1 text-start"
                      >
                        <p className="flex items-center gap-1.5 font-semibold text-ink">
                          <span className="truncate">{br.name}</span>
                          {active && <Check size={13} className="shrink-0" />}
                        </p>
                        {br.address && (
                          <p className="mt-0.5 text-[11px] text-stone-500">{br.address}</p>
                        )}
                        <p className="mt-0.5 text-[10.5px] text-stone-400 tabular-nums">
                          {formatHourRange(sched.openHour, sched.closeHour)}
                          {br.phone ? ` · ${br.phone}` : ''}
                        </p>
                      </button>
                      {br.mapsUrl && (
                        <a
                          href={br.mapsUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="shrink-0 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-ink hover:bg-stone-100"
                        >
                          {lang === 'ar' ? 'الموقع' : 'Maps'}
                        </a>
                      )}
                    </div>
                  );
                })}
            </div>
          </div>
        </div>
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
  initialBranchId = '',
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
  initialBranchId?: string;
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
  const activeBranches = useMemo(() => getActiveBranches(provider), [provider]);
  const eligibleBranches = useMemo(
    () => getEligibleBranchesForServices(activeBranches, services),
    [activeBranches, services],
  );
  const branchMismatch = activeBranches.length > 0 && services.length > 0 && eligibleBranches.length === 0;
  const [selectedBranchId, setSelectedBranchId] = useState<string>(() => {
    const elig = getEligibleBranchesForServices(getActiveBranches(provider), services);
    if (initialBranchId && elig.some((b) => b.id === initialBranchId)) return initialBranchId;
    if (elig.length === 1) return elig[0].id;
    return elig[0]?.id ?? '';
  });
  const [branchPickerQuery, setBranchPickerQuery] = useState('');
  const [branchPickerOpen, setBranchPickerOpen] = useState(eligibleBranches.length > 4);
  const pickedBranch = useMemo(() => {
    if (eligibleBranches.length === 0) return null;
    if (selectedBranchId && eligibleBranches.some((b) => b.id === selectedBranchId)) {
      return eligibleBranches.find((b) => b.id === selectedBranchId) ?? null;
    }
    return eligibleBranches.length === 1 ? eligibleBranches[0] : null;
  }, [eligibleBranches, selectedBranchId]);
  const branchSchedule = useMemo(
    () => resolveBranchSchedule(provider, pickedBranch),
    [provider, pickedBranch],
  );
  const currencyLines = useMemo(
    () => resolveAvailableCurrencyLines(provider, services),
    [provider, services],
  );
  const branchStaff = useMemo(
    () => (pickedBranch ? getEligibleStaffForBranch(staff, pickedBranch.id) : staff),
    [staff, pickedBranch],
  );
  const eligibleStaff = useMemo(
    () => getEligibleStaffForServices(branchStaff, services),
    [branchStaff, services],
  );
  const staffMismatch =
    branchStaff.length > 0 && services.some((s) => s.staffIds.length > 0) && eligibleStaff.length === 0;
  const [selectedStaffId, setSelectedStaffId] = useState<string>(() =>
    initialStaffId && getEligibleStaffForServices(staff, services).some((s) => s.id === initialStaffId)
      ? initialStaffId
      : 'any',
  );
  const effectiveStaffId =
    selectedStaffId !== 'any' && eligibleStaff.some((s) => s.id === selectedStaffId) ? selectedStaffId : 'any';

  const todayYmd = useMemo(() => localTodayYmd(), []);
  const quickDates = useMemo(
    () => Array.from({ length: 14 }, (_, i) => addLocalDaysYmd(todayYmd, i)),
    [todayYmd],
  );

  const [step, setStep] = useState<1 | 2>(1);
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
  const [showNoteInput, setShowNoteInput] = useState(false);
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [receiptPreviewUrl, setReceiptPreviewUrl] = useState('');
  const [copiedHandle, setCopiedHandle] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [confirmed, setConfirmed] = useState<Booking | null>(null);
  const [igAutoQrQueued, setIgAutoQrQueued] = useState(false);
  const [confirmedDmChannel, setConfirmedDmChannel] = useState<'instagram' | 'whatsapp'>(initialDmChannel);
  const storeProActive = isProviderProActive(provider);
  const detailsTrackedRef = useRef(false);
  const slotTrackedRef = useRef(false);
  const step1ScrollRef = useElasticOverscroll<HTMLDivElement>();
  const step2ScrollRef = useElasticOverscroll<HTMLDivElement>();

  useEffect(() => {
    if (!receiptFile) {
      setReceiptPreviewUrl('');
      return;
    }
    const url = URL.createObjectURL(receiptFile);
    setReceiptPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [receiptFile]);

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

  const isClosedDay = !isWorkingDayOpen(branchSchedule.workingDays, date);
  const needsBranchSelection = activeBranches.length > 1 && !pickedBranch;
  const receiptRequired = Boolean(provider.requireDepositReceipt && quote && quote.depositRequired > 0);
  const paymentHandles = [
    provider.instapayHandle ? { key: 'instapay', label: 'InstaPay', value: provider.instapayHandle } : null,
    provider.vodafoneCashNumber ? { key: 'vodafone', label: 'Vodafone Cash', value: provider.vodafoneCashNumber } : null,
    provider.bankakAccount ? { key: 'bankak', label: 'Bankak', value: provider.bankakAccount } : null,
  ].filter((x): x is { key: string; label: string; value: string } => Boolean(x));

  useEffect(() => {
    if (!date || isClosedDay || staffMismatch || branchMismatch || needsBranchSelection) {
      setSlots([]);
      setSelectedTime('');
      return;
    }
    let cancelled = false;
    setSlotsLoading(true);
    const params = new URLSearchParams({ date, staffId: effectiveStaffId });
    if (pickedBranch?.id) params.set('branchId', pickedBranch.id);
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
  }, [date, effectiveStaffId, provider.slug, services, isClosedDay, selectedTime, staffMismatch, branchMismatch, needsBranchSelection, pickedBranch?.id]);

  function copyPaymentHandle(key: string, val: string, el?: HTMLElement | null) {
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(val).catch(() => {});
    }
    if (el) triggerParticleBurst(el, { color: '#10b981' });
    setCopiedHandle(key);
    window.setTimeout(() => setCopiedHandle((cur) => (cur === key ? '' : cur)), 1800);
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!quote || submitting || staffMismatch) return;
    if (!selectedTime) {
      setStep(1);
      setError(lang === 'ar' ? 'اختر الموعد أولاً' : 'Pick a time slot first');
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
      if (locationMode === 'studio' && pickedBranch?.id) {
        fd.set('branchId', pickedBranch.id);
      }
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
  const pickedStaffObj = eligibleStaff.find((m) => m.id === effectiveStaffId);

  return (
    <div className="fixed inset-0 z-50">
      <button type="button" aria-label={t.close} onClick={onClose} className="absolute inset-0 bg-ink/50 backdrop-blur-[2px]" />
      <aside
        role="dialog"
        aria-modal="true"
        className="absolute bottom-0 end-0 flex h-[92dvh] w-full flex-col overflow-hidden rounded-t-3xl bg-paper shadow-2xl sm:top-0 sm:h-full sm:max-w-lg sm:rounded-none sm:border-s sm:border-stone-200"
      >
        <div className="mx-auto mt-2 h-1 w-10 rounded-full bg-stone-300 sm:hidden" />

        {/* Drawer Header */}
        <div className="flex items-center justify-between border-b border-stone-200 bg-white px-4 py-3.5 sm:px-5">
          <div className="flex items-center gap-2.5 min-w-0">
            {!confirmed && step === 2 && (
              <button
                type="button"
                onClick={() => {
                  setStep(1);
                  setError('');
                }}
                aria-label="Back"
                className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-stone-200 text-ink hover:bg-stone-50"
              >
                <ArrowLeft size={16} className="rtl:rotate-180" />
              </button>
            )}
            <div className="min-w-0">
              <p className="truncate text-[11px] font-semibold text-stone-500">{provider.name}</p>
              <h2 className="font-display text-lg font-medium leading-tight sm:text-xl">
                {confirmed
                  ? shouldHideQrUntilApproved
                    ? lang === 'ar'
                      ? 'تم الإرسال'
                      : 'Request Sent'
                    : t.confirmedTitle
                  : step === 1
                    ? lang === 'ar'
                      ? 'اختر الموعد'
                      : 'Choose Time'
                    : lang === 'ar'
                      ? 'بياناتك'
                      : 'Your Details'}
              </h2>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2.5">
            {!confirmed && (
              <ConnectedStepRail
                compact
                activeIndex={step - 1}
                steps={[
                  { label: lang === 'ar' ? 'الوقت' : 'Time' },
                  { label: lang === 'ar' ? 'بياناتك' : 'Details' },
                ]}
              />
            )}
            <button type="button" onClick={onClose} aria-label={t.close} className="icon-button h-9 w-9">
              <X size={17} />
            </button>
          </div>
        </div>

        {/* CONFIRMED SCREENS */}
        {confirmed ? (
          shouldHideQrUntilApproved ? (
            <div className="flex-1 space-y-4 overflow-y-auto p-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] text-center">
              <div className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-emerald-100 text-emerald-700">
                <CheckCircle2 size={28} />
              </div>
              <div className="space-y-1">
                <h3 className="font-display text-2xl font-medium text-ink">
                  {lang === 'ar' ? 'تم استلام طلبك' : 'Request Received'}
                </h3>
                <p className="mx-auto max-w-xs text-xs text-stone-500">
                  {confirmedDmChannel === 'whatsapp'
                    ? lang === 'ar'
                      ? 'سيصلك كود الـ QR على واتساب فور التأكيد'
                      : 'QR Pass will arrive on WhatsApp once approved'
                    : lang === 'ar'
                      ? 'سيصلك كود الـ QR في رسائل إنستغرام فور التأكيد'
                      : 'QR Pass will arrive in Instagram DM once approved'}
                </p>
              </div>
              <div className="surface-card p-4 text-start text-xs space-y-1.5">
                <p className="font-semibold text-sm text-ink">{confirmed.serviceSummary}</p>
                <p className="text-stone-600 tabular-nums">
                  {confirmed.bookingDate} · {confirmed.startTime}–{confirmed.endTime}
                </p>
                {confirmed.staffMemberName && (
                  <p className="text-stone-600">
                    {t.specialistAssigned}: <b>{confirmed.staffMemberName}</b>
                  </p>
                )}
                <p className="text-stone-600 tabular-nums">
                  {t.total}: <b>{formatCurrency(confirmed.totalPrice, confirmed.currency)}</b>
                  {confirmed.depositRequired > 0
                    ? ` · ${t.deposit}: ${formatCurrency(confirmed.depositRequired, confirmed.currency)}`
                    : ''}
                </p>
              </div>
              <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-center space-y-1">
                <p className="inline-flex items-center justify-center gap-1.5 text-sm font-semibold text-emerald-950">
                  <span>{lang === 'ar' ? 'أغلق هذه الصفحة' : 'Close this page'}</span>
                  <span className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-emerald-300 bg-white text-emerald-900">
                    <X size={12} />
                  </span>
                </p>
                <p className="text-xs text-emerald-900">
                  {confirmedDmChannel === 'whatsapp'
                    ? lang === 'ar'
                      ? 'اضغط ✕ للعودة إلى واتساب'
                      : 'Tap ✕ to return to WhatsApp'
                    : lang === 'ar'
                      ? 'اضغط ✕ للعودة إلى إنستغرام'
                      : 'Tap ✕ to return to Instagram'}
                </p>
              </div>
            </div>
          ) : (
            <div className="flex-1 space-y-4 overflow-y-auto p-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] text-center">
              {igAutoQrQueued && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-900">
                  {confirmedDmChannel === 'whatsapp'
                    ? lang === 'ar'
                      ? 'QR سيصلك في واتساب أيضاً ✓'
                      : 'QR also sent to WhatsApp ✓'
                    : lang === 'ar'
                      ? 'QR سيصلك في الخاص أيضاً ✓'
                      : 'QR also sent to Instagram DM ✓'}
                </div>
              )}
              <div className="flex flex-col items-center gap-2.5">
                <QrCodeBox value={confirmed.qrToken} size={172} />
                <p className="font-mono text-[11px] text-stone-400">{confirmed.qrToken}</p>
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
              <div className="surface-card p-4 text-start text-xs space-y-1">
                <p className="font-semibold text-sm text-ink">{confirmed.serviceSummary}</p>
                <p className="text-stone-600 tabular-nums">
                  {confirmed.bookingDate} · {confirmed.startTime}–{confirmed.endTime}
                </p>
                {confirmed.staffMemberName && (
                  <p className="text-stone-600">
                    {t.specialistAssigned}: <b>{confirmed.staffMemberName}</b>
                  </p>
                )}
                <p className="text-stone-600 tabular-nums">
                  {t.total}: <b>{formatCurrency(confirmed.totalPrice, confirmed.currency)}</b>
                  {confirmed.depositRequired > 0
                    ? ` · ${t.deposit}: ${formatCurrency(confirmed.depositRequired, confirmed.currency)}`
                    : ''}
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
                  <MessageCircle size={15} /> {t.sendWhatsapp}
                </a>
                <button
                  type="button"
                  onClick={() => navigate(`/check-in/${confirmed.qrToken}`)}
                  className="secondary-button w-full text-xs"
                >
                  {t.viewPass}
                </button>
                {isSignedIn && (
                  <button
                    type="button"
                    onClick={onOpenBookingsTab}
                    className="rounded-xl border border-stone-200 bg-stone-50 py-2.5 text-xs font-semibold text-stone-700 hover:bg-stone-100"
                  >
                    {lang === 'ar' ? 'حجوزاتي' : 'My Bookings'}
                  </button>
                )}
              </div>
            </div>
          )
        ) : step === 1 ? (
          /* STEP 1: TIME, DAY & SPECIALIST */
          <div className="flex min-h-0 flex-1 flex-col">
            <div ref={step1ScrollRef} className="flex-1 space-y-5 overflow-y-auto p-4 sm:p-5">
              {/* Selected Services (Swipe to remove when 2+) */}
              <div className="surface-card p-3.5 space-y-2.5">
                {services.length > 1 ? (
                  <div className="divide-y divide-stone-100 overflow-hidden rounded-xl border border-stone-200 bg-white">
                    {services.map((s) => (
                      <SwipeActionRow
                        key={s.id}
                        actionLabel={lang === 'ar' ? 'حذف' : 'Remove'}
                        actionIcon={<Trash2 size={13} />}
                        actionTone="rose"
                        actionWidthPx={74}
                        onAction={() => onRemove(s.id)}
                        className="bg-white"
                      >
                        <div className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="truncate font-semibold text-ink">{s.title}</span>
                            <span className="shrink-0 text-stone-400">{formatDurationLabel(s.durationMinutes)}</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => onRemove(s.id)}
                            aria-label={`Remove ${s.title}`}
                            className="shrink-0 rounded-lg p-1 text-stone-400 hover:bg-rose-50 hover:text-rose-700"
                          >
                            <X size={13} />
                          </button>
                        </div>
                      </SwipeActionRow>
                    ))}
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {services.map((s) => (
                      <span
                        key={s.id}
                        className="inline-flex items-center gap-1.5 rounded-full border border-stone-200 bg-stone-50 px-2.5 py-1 text-[11px] font-semibold text-ink"
                      >
                        <span>{s.title}</span>
                        <span className="text-stone-400">{formatDurationLabel(s.durationMinutes)}</span>
                      </span>
                    ))}
                  </div>
                )}
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-stone-100 pt-2 text-xs">
                  {currencyLines.length > 1 ? (
                    <div className="flex items-center gap-1">
                      {currencyLines.map((line) => (
                        <button
                          key={line.currency}
                          type="button"
                          onClick={() => setCurrency(line.currency)}
                          className={`rounded-lg px-2 py-0.5 text-[11px] font-bold ${
                            quote?.currency === line.currency ? 'bg-ink text-white' : 'bg-stone-100 text-stone-600'
                          }`}
                        >
                          {line.currency}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <span className="text-stone-500">
                      {quote ? formatDurationLabel(quote.totalDurationMinutes) : ''}
                    </span>
                  )}
                  {quote && (
                    <span className="font-bold text-ink tabular-nums">
                      {formatCurrency(quote.totalPrice, quote.currency)}
                    </span>
                  )}
                </div>
              </div>

              {/* Branch Picker (when store has multiple branches) */}
              {activeBranches.length > 1 && (
                <div className="space-y-2">
                  <p className="flex items-center justify-between gap-2 text-xs font-semibold text-stone-700">
                    <span className="flex items-center gap-1.5">
                      <MapPin size={13} /> {lang === 'ar' ? 'الفرع' : 'Branch'}
                    </span>
                    {eligibleBranches.length > 4 && pickedBranch && !branchPickerOpen && (
                      <button
                        type="button"
                        onClick={() => setBranchPickerOpen(true)}
                        className="text-[11px] font-semibold text-ink underline"
                      >
                        {lang === 'ar' ? 'تغيير' : 'Change'}
                      </button>
                    )}
                  </p>
                  {branchMismatch ? (
                    <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-semibold text-amber-900">
                      {lang === 'ar'
                        ? 'الخدمات المختارة متوفرة في فروع مختلفة — من فضلك احجز كل خدمة منفصلة.'
                        : 'Selected services are offered at different branches — please book them separately.'}
                    </p>
                  ) : eligibleBranches.length <= 4 ? (
                    <div className="grid grid-cols-2 gap-2">
                      {eligibleBranches.map((br) => {
                        const active = pickedBranch?.id === br.id;
                        return (
                          <button
                            key={br.id}
                            type="button"
                            onClick={() => {
                              setSelectedBranchId(br.id);
                              setSelectedStaffId('any');
                              setSelectedTime('');
                              setError('');
                            }}
                            className={`rounded-xl border px-3 py-2 text-start transition ${
                              active
                                ? 'border-ink bg-ink text-white'
                                : 'border-stone-200 bg-white text-ink hover:border-stone-400'
                            }`}
                          >
                            <span className="block truncate text-xs font-semibold">{br.name}</span>
                            {br.address && (
                              <span className={`block truncate text-[10.5px] ${active ? 'text-white/80' : 'text-stone-500'}`}>
                                {br.address}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  ) : pickedBranch && !branchPickerOpen ? (
                    <div className="flex items-center justify-between gap-2 rounded-xl border border-stone-200 bg-stone-50 px-3 py-2.5 text-xs">
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-ink">{pickedBranch.name}</p>
                        {pickedBranch.address && (
                          <p className="truncate text-[10.5px] text-stone-500">{pickedBranch.address}</p>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => setBranchPickerOpen(true)}
                        className="shrink-0 rounded-lg border border-stone-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-ink"
                      >
                        {lang === 'ar' ? 'تغيير' : 'Change'}
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-1.5 rounded-xl border border-stone-200 bg-stone-50/70 p-2">
                      <div className="relative">
                        <Search size={12} className="pointer-events-none absolute start-2.5 top-1/2 -translate-y-1/2 text-stone-400" />
                        <input
                          type="search"
                          value={branchPickerQuery}
                          onChange={(e) => setBranchPickerQuery(e.target.value)}
                          placeholder={lang === 'ar' ? 'ابحث عن الفرع…' : 'Search branch…'}
                          className="field-input h-8 py-1 ps-7 text-xs"
                        />
                      </div>
                      <div className="max-h-40 space-y-1 overflow-y-auto">
                        {eligibleBranches
                          .filter((br) => {
                            const q = branchPickerQuery.trim().toLowerCase();
                            if (!q) return true;
                            return br.name.toLowerCase().includes(q) || br.address.toLowerCase().includes(q);
                          })
                          .map((br) => {
                            const active = pickedBranch?.id === br.id;
                            return (
                              <button
                                key={br.id}
                                type="button"
                                onClick={() => {
                                  setSelectedBranchId(br.id);
                                  setSelectedStaffId('any');
                                  setSelectedTime('');
                                  setBranchPickerOpen(false);
                                  setError('');
                                }}
                                className={`flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-start text-xs transition ${
                                  active
                                    ? 'border-ink bg-ink text-white'
                                    : 'border-stone-200 bg-white text-ink hover:border-stone-400'
                                }`}
                              >
                                <span className="min-w-0">
                                  <span className="block truncate font-semibold">{br.name}</span>
                                  {br.address && (
                                    <span className={`block truncate text-[10.5px] ${active ? 'text-white/80' : 'text-stone-500'}`}>
                                      {br.address}
                                    </span>
                                  )}
                                </span>
                                {active && <Check size={13} className="shrink-0" />}
                              </button>
                            );
                          })}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Specialist Picker */}
              {eligibleStaff.length > 0 && (
                <div className="space-y-2">
                  <p className="flex items-center gap-1.5 text-xs font-semibold text-stone-700">
                    <UserCheck size={13} /> {t.specialistLabel}
                  </p>
                  <div className="no-scrollbar flex gap-2 overflow-x-auto pb-1">
                    <button
                      type="button"
                      onClick={() => setSelectedStaffId('any')}
                      className={`flex shrink-0 items-center gap-2 rounded-2xl border px-3 py-2 text-xs font-semibold transition ${
                        effectiveStaffId === 'any'
                          ? 'border-ink bg-ink text-white'
                          : 'border-stone-200 bg-white text-ink hover:bg-stone-50'
                      }`}
                    >
                      <Sparkles size={13} />
                      <span>{t.anyAvailableStaff}</span>
                    </button>
                    {eligibleStaff.map((member) => {
                      const active = effectiveStaffId === member.id;
                      return (
                        <button
                          key={member.id}
                          type="button"
                          onClick={() => setSelectedStaffId(member.id)}
                          className={`flex shrink-0 items-center gap-2 rounded-2xl border px-3 py-2 text-xs font-semibold transition ${
                            active
                              ? 'border-ink bg-ink text-white'
                              : 'border-stone-200 bg-white text-ink hover:bg-stone-50'
                          }`}
                        >
                          {member.avatarUrl ? (
                            <img
                              src={member.avatarUrl}
                              alt={member.displayName}
                              className="h-5 w-5 rounded-full object-cover"
                            />
                          ) : (
                            <span className="grid h-5 w-5 place-items-center rounded-full bg-stone-200 text-[10px] font-bold text-ink">
                              {member.displayName.slice(0, 1).toUpperCase()}
                            </span>
                          )}
                          <span>{member.displayName}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {staffMismatch && (
                <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-semibold text-amber-900">
                  {t.specialistIncompatibleError}
                </p>
              )}

              {/* 14-Day Horizontal Date Strip + Date Picker */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-xs font-semibold text-stone-700">
                    <CalendarDays size={13} /> {t.dateLabel}
                  </span>
                  <input
                    type="date"
                    min={todayYmd}
                    value={date}
                    onChange={(e) => e.target.value && setDate(e.target.value)}
                    aria-label={t.dateLabel}
                    className="h-8 rounded-lg border border-stone-200 bg-white px-2 text-[11px] font-medium text-ink tabular-nums"
                  />
                </div>
                <div className="no-scrollbar flex gap-2 overflow-x-auto pb-1">
                  {quickDates.map((ymd) => {
                    const chip = formatDayChip(ymd, lang);
                    const open = isWorkingDayOpen(branchSchedule.workingDays, ymd);
                    const active = ymd === date;
                    return (
                      <button
                        key={ymd}
                        type="button"
                        onClick={() => {
                          setDate(ymd);
                          setError('');
                        }}
                        className={`flex min-w-[58px] shrink-0 flex-col items-center rounded-2xl border py-2.5 px-2 transition ${
                          active
                            ? 'border-ink bg-ink text-white shadow-sm'
                            : open
                              ? 'border-stone-200 bg-white text-ink hover:border-stone-400'
                              : 'border-stone-200 bg-stone-100/70 text-stone-400 opacity-70'
                        }`}
                      >
                        <span className="text-[10px] font-semibold uppercase">{chip.dow}</span>
                        <span className="mt-0.5 font-display text-lg font-medium leading-none tabular-nums">
                          {chip.dayNum}
                        </span>
                        <span className="mt-0.5 text-[10px] opacity-80">{chip.month}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Time Slots */}
              <div className="space-y-2">
                <p className="flex items-center gap-1.5 text-xs font-semibold text-stone-700">
                  <Clock3 size={13} /> {t.timeLabel}
                </p>
                {isClosedDay ? (
                  <p className="rounded-xl bg-amber-50 p-3 text-center text-xs font-medium text-amber-900">
                    {t.closedDay}
                  </p>
                ) : (
                  <SkeletonTransition
                    loading={slotsLoading}
                    skeleton={
                      <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                        {[1, 2, 3, 4, 5, 6, 7, 8].map((i) => (
                          <div key={i} className="h-11 animate-pulse rounded-xl bg-stone-200/70" />
                        ))}
                      </div>
                    }
                  >
                    <AnimatedEmptyTransition
                      count={slots.filter((s) => s.available).length}
                      empty={
                        <p className="rounded-xl bg-stone-100 p-3 text-center text-xs text-stone-600">{t.noSlots}</p>
                      }
                    >
                      <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                        {slots
                          .filter((s) => s.available)
                          .map((slot) => (
                            <button
                              key={slot.startTime}
                              type="button"
                              onClick={() => {
                                setSelectedTime(slot.startTime);
                                setError('');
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
                              className={`min-h-11 rounded-xl border text-xs font-semibold tabular-nums transition active:scale-[0.97] ${
                                selectedTime === slot.startTime
                                  ? 'border-[var(--accent)] bg-[var(--accent)] text-white shadow-sm'
                                  : 'border-stone-200 bg-white text-ink hover:border-stone-400'
                              }`}
                            >
                              {slot.startTime}
                            </button>
                          ))}
                      </div>
                    </AnimatedEmptyTransition>
                  </SkeletonTransition>
                )}
              </div>

              {error && (
                <p role="alert" className="rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800">
                  {error}
                </p>
              )}
            </div>

            <div className="border-t border-stone-200 bg-white p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
              <button
                type="button"
                disabled={!selectedTime || !quote || staffMismatch || branchMismatch || needsBranchSelection}
                onClick={() => {
                  setError('');
                  setStep(2);
                }}
                className="primary-button w-full justify-between px-5"
              >
                <span className="truncate text-xs font-semibold opacity-95 tabular-nums">
                  {selectedTime ? `${formatShortDate(date, lang)} · ${selectedTime}` : t.timeLabel}
                </span>
                <span className="inline-flex shrink-0 items-center gap-1.5 text-sm">
                  {lang === 'ar' ? 'التالي' : 'Next'}
                  <ArrowRight size={15} className="rtl:rotate-180" />
                </span>
              </button>
            </div>
          </div>
        ) : (
          /* STEP 2: DETAILS, DEPOSIT & CONFIRM */
          <form onSubmit={onSubmit} className="flex min-h-0 flex-1 flex-col">
            <div ref={step2ScrollRef} className="flex-1 space-y-4 overflow-y-auto p-4 sm:p-5">
              {/* Live Input Readiness Feedback */}
              <LiveInputRequirements
                items={evaluateBookingInputRequirements({
                  clientName,
                  clientWhatsapp,
                  locationMode,
                  clientAddress,
                  receiptRequired,
                  hasReceipt: Boolean(receiptFile),
                  lang,
                })}
              />
              {/* Appointment Summary Bar */}
              <div className="surface-card flex items-center justify-between gap-2 p-3 text-xs">
                <div className="min-w-0">
                  <p className="font-semibold text-ink tabular-nums">
                    {formatShortDate(date, lang)} · {selectedTime}
                  </p>
                  <p className="truncate text-[11px] text-stone-500">
                    {quote?.titlesSummary}
                    {locationMode === 'studio' && pickedBranch && activeBranches.length > 1 ? ` · ${pickedBranch.name}` : ''}
                    {pickedStaffObj ? ` · ${pickedStaffObj.displayName}` : ''}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setStep(1)}
                  className="shrink-0 rounded-lg border border-stone-200 bg-stone-50 px-2.5 py-1 text-[11px] font-semibold text-ink hover:bg-stone-100"
                >
                  {lang === 'ar' ? 'تغيير' : 'Edit'}
                </button>
              </div>

              {/* Studio / Home Switcher */}
              {provider.offersHomeService && (
                <div className="space-y-2">
                  <div className="grid grid-cols-2 gap-2 text-xs font-semibold">
                    <button
                      type="button"
                      onClick={() => setLocationMode('studio')}
                      className={`flex min-h-11 items-center justify-center gap-1.5 rounded-xl border transition ${
                        locationMode === 'studio'
                          ? 'border-ink bg-ink text-white'
                          : 'border-stone-200 bg-white text-ink hover:bg-stone-50'
                      }`}
                    >
                      <MapPin size={14} /> {t.studioOpt}
                    </button>
                    <button
                      type="button"
                      onClick={() => setLocationMode('home')}
                      className={`flex min-h-11 items-center justify-center gap-1.5 rounded-xl border transition ${
                        locationMode === 'home'
                          ? 'border-ink bg-ink text-white'
                          : 'border-stone-200 bg-white text-ink hover:bg-stone-50'
                      }`}
                    >
                      <Home size={14} /> {t.homeOpt}
                    </button>
                  </div>
                  {locationMode === 'home' && (
                    <input
                      required
                      value={clientAddress}
                      onChange={(e) => setClientAddress(e.target.value)}
                      placeholder={t.addressLabel}
                      className="field-input"
                    />
                  )}
                </div>
              )}

              {/* Name & WhatsApp */}
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="field-label">{t.nameLabel}</label>
                  <input
                    required
                    value={clientName}
                    onChange={(e) => setClientName(e.target.value)}
                    placeholder={lang === 'ar' ? 'الاسم' : 'Full name'}
                    className="field-input"
                  />
                </div>
                <div>
                  <label className="field-label">{t.whatsappLabel}</label>
                  <input
                    required
                    type="tel"
                    value={clientWhatsapp}
                    onChange={(e) => setClientWhatsapp(e.target.value)}
                    placeholder="012..."
                    className="field-input"
                  />
                </div>
              </div>

              {/* Collapsible Note */}
              {showNoteInput || notes ? (
                <div>
                  <label className="field-label">{t.notesLabel}</label>
                  <input
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder={lang === 'ar' ? 'أي طلب خاص…' : 'Any special request…'}
                    className="field-input"
                  />
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowNoteInput(true)}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-stone-500 hover:text-ink"
                >
                  <Plus size={13} /> {lang === 'ar' ? 'إضافة ملاحظة' : 'Add note'}
                </button>
              )}

              {/* Deposit Payment Handles & Receipt Upload */}
              {quote && quote.depositRequired > 0 && (
                <div className="surface-card p-3.5 space-y-3">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-ink">{t.deposit}</span>
                    <span className="rounded-full bg-amber-100 px-2.5 py-0.5 font-bold text-amber-950 tabular-nums">
                      {formatCurrency(quote.depositRequired, quote.currency)}
                    </span>
                  </div>

                  {paymentHandles.length > 0 && (
                    <div className="space-y-1.5">
                      {paymentHandles.map((item) => (
                        <div
                          key={item.key}
                          className="flex items-center justify-between gap-2 rounded-xl border border-stone-200 bg-stone-50 px-3 py-2 text-xs"
                        >
                          <div className="min-w-0">
                            <span className="text-[10px] font-semibold uppercase text-stone-400">{item.label}</span>
                            <p className="truncate font-mono font-semibold text-ink">{item.value}</p>
                          </div>
                          <button
                            type="button"
                            onClick={(e) => copyPaymentHandle(item.key, item.value, e.currentTarget)}
                            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 text-[11px] font-semibold text-ink hover:bg-stone-100"
                          >
                            {copiedHandle === item.key ? (
                              <>
                                <Check size={12} className="text-emerald-600" /> {t.copied}
                              </>
                            ) : (
                              <>
                                <Copy size={12} /> {lang === 'ar' ? 'نسخ' : 'Copy'}
                              </>
                            )}
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  <label
                    className={`flex cursor-pointer items-center gap-3 rounded-xl border border-dashed p-3 text-xs font-medium transition hover:bg-stone-50 ${
                      receiptRequired && !receiptFile
                        ? 'border-amber-400 bg-amber-50/40 text-amber-950'
                        : 'border-stone-300 bg-white text-stone-700'
                    }`}
                  >
                    {receiptPreviewUrl ? (
                      <img
                        src={receiptPreviewUrl}
                        alt="Receipt preview"
                        className="h-12 w-12 shrink-0 rounded-lg border border-stone-200 object-cover"
                      />
                    ) : (
                      <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-stone-100 text-stone-600">
                        <Upload size={16} />
                      </span>
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold text-ink">
                        {receiptFile ? receiptFile.name : receiptRequired ? t.receiptRequiredLabel : t.receiptLabel}
                      </span>
                      {receiptFile && (
                        <span className="text-[10px] text-emerald-700 font-semibold">
                          {lang === 'ar' ? 'اضغط لتغيير الصورة' : 'Tap to replace'}
                        </span>
                      )}
                    </span>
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
              )}

              {/* Compact Auth Line */}
              <div className="flex items-center justify-between gap-2 px-1 text-[11px] text-stone-500">
                {isSignedIn ? (
                  <span className="truncate">
                    ✓ {user?.primaryEmailAddress?.emailAddress || user?.fullName || (lang === 'ar' ? 'مسجل' : 'Signed in')}
                  </span>
                ) : (
                  <>
                    <span>{lang === 'ar' ? 'احفظ تذكرتك في حسابك' : 'Save QR in My Bookings'}</span>
                    <button
                      type="button"
                      onClick={() => openScopedSignIn()}
                      className="shrink-0 font-semibold text-ink underline underline-offset-2"
                    >
                      {lang === 'ar' ? 'دخول' : 'Sign in'}
                    </button>
                  </>
                )}
              </div>

              {error && (
                <p role="alert" className="rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800">
                  {error}
                </p>
              )}
            </div>

            <div className="border-t border-stone-200 bg-white p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
              <button
                type="submit"
                disabled={submitting || !quote || staffMismatch}
                className="primary-button w-full justify-between px-5"
              >
                <span className="text-sm">{submitting ? t.submitting : t.confirmBtn}</span>
                {quote && (
                  <span className="rounded-lg bg-white/20 px-2 py-0.5 text-xs font-bold tabular-nums">
                    {formatCurrency(quote.totalPrice, quote.currency)}
                  </span>
                )}
              </button>
            </div>
          </form>
        )}
      </aside>
    </div>
  );
}
