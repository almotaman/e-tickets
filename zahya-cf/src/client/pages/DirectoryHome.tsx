import { ArrowDown, ArrowRight, CalendarDays, Heart, MapPin, QrCode, Search, Store } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { MyBookingsPanel } from '../components/MyBookingsPanel.tsx';
import { ScopedUserMenu } from '../components/ScopedAuthUi.tsx';
import { SignUpPromptModal } from '../components/SignUpPromptModal.tsx';
import { ThemeButton } from '../components/ThemeButton.tsx';
import { useScopedAuth } from '../lib/scopedAuth.tsx';
import { beginTrackedPage, trackZahyaEvent } from '../lib/tracking.ts';
import { BUSINESS_VERTICALS, readSavedLang } from '../lib/i18n.ts';
import { formatCurrencyModeLabel } from '../../shared/pricing.ts';
import {
  applySiteDocumentMeta,
  fetchLiveSiteConfig,
  readCachedSiteConfig,
  subscribeSiteConfigChange,
} from '../lib/siteConfigClient.ts';
import type { Provider, SiteConfig } from '../../shared/types.ts';

function readDirectoryTabFromUrl(): 'explore' | 'bookings' {
  return new URLSearchParams(window.location.search).get('tab') === 'bookings' ? 'bookings' : 'explore';
}

export function DirectoryHome({ navigate }: { navigate: (to: string) => void }) {
  const { isLoaded: authLoaded, isSignedIn, openScopedSignIn } = useScopedAuth();
  const [activeTab, setActiveTab] = useState<'explore' | 'bookings'>(() => readDirectoryTabFromUrl());
  const [siteConfig, setSiteConfig] = useState<SiteConfig>(() => readCachedSiteConfig());
  const [providers, setProviders] = useState<Provider[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState('all');

  useEffect(() => {
    beginTrackedPage({
      scope: 'platform',
      stepName: 'home_view',
      targetLabel: 'Zahya Home',
    });
  }, []);

  useEffect(() => {
    applySiteDocumentMeta(siteConfig);
  }, [siteConfig]);

  useEffect(() => {
    beginTrackedPage({
      scope: 'platform',
      stepName: 'home_view',
      targetLabel: 'Zahya Home',
    });
  }, []);

  useEffect(() => {
    let active = true;
    const syncSite = () => {
      void fetchLiveSiteConfig().then((cfg) => {
        if (active && cfg) setSiteConfig(cfg);
      });
    };
    syncSite();
    const unsubscribe = subscribeSiteConfigChange(syncSite);
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    beginTrackedPage({
      scope: 'platform',
      stepName: 'home_view',
      targetLabel: 'Zahya Home',
    });
  }, []);

  useEffect(() => {
    const onPop = () => setActiveTab(readDirectoryTabFromUrl());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const switchTab = useCallback((nextTab: 'explore' | 'bookings') => {
    setActiveTab(nextTab);
    const targetUrl = nextTab === 'bookings' ? '/?tab=bookings' : '/';
    if (window.location.pathname + window.location.search !== targetUrl) {
      window.history.pushState({}, '', targetUrl);
    }
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, []);

  useEffect(() => {
    beginTrackedPage({
      scope: 'platform',
      stepName: 'home_view',
      targetLabel: 'Zahya Home',
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/providers')
      .then((r) => (r.ok ? (r.json() as Promise<{ providers?: Provider[] }>) : { providers: [] }))
      .then((data) => {
        if (!cancelled) setProviders(data.providers ?? []);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return providers.filter((p) => {
      if (typeFilter !== 'all' && p.businessType !== typeFilter) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.tagline.toLowerCase().includes(q) ||
        p.studioAddress.toLowerCase().includes(q) ||
        p.serviceCategories.some((c) => c.toLowerCase().includes(q))
      );
    });
  }, [providers, query, typeFilter]);

  return (
    <main className="min-h-screen bg-paper pb-[max(1.5rem,env(safe-area-inset-bottom))] text-ink">
      <header className="sticky top-0 z-30 border-b border-stone-200/70 bg-paper/95 backdrop-blur-xl">
        <div className="mx-auto flex max-w-6xl flex-col gap-2.5 px-3.5 py-2.5 sm:px-8 sm:py-3.5 md:flex-row md:items-center md:justify-between">
          <div className="flex items-center justify-between gap-2">
            <a
              href="/"
              onClick={(e) => {
                e.preventDefault();
                switchTab('explore');
              }}
              className="flex items-center gap-2.5 font-display text-xl font-medium"
            >
              {siteConfig.brandLogoUrl && (
                <img
                  src={siteConfig.brandLogoUrl}
                  alt={siteConfig.brandName}
                  className="h-8 w-8 rounded-lg border border-stone-200 object-cover"
                />
              )}
              <span>{siteConfig.brandName}</span>
            </a>
            <nav className="flex items-center gap-1.5 sm:gap-2.5 md:hidden">
              <ThemeButton />
              {authLoaded && !isSignedIn && (
                <button
                  type="button"
                  onClick={() => openScopedSignIn({ fallbackRedirectUrl: '/?tab=bookings' })}
                  className="whitespace-nowrap rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-medium text-stone-700"
                >
                  Sign in
                </button>
              )}
              {isSignedIn && <ScopedUserMenu />}
              <a
                href="/signup"
                onClick={(e) => {
                  e.preventDefault();
                  trackZahyaEvent({
                    eventType: 'cta_click',
                    stepName: 'home_view',
                    scope: 'platform',
                    targetId: 'header_signup_mobile',
                    targetLabel: siteConfig.headerCtaLabel || 'Create Store',
                  });
                  navigate('/signup');
                }}
                className="whitespace-nowrap rounded-lg bg-ink px-2.5 py-1.5 text-xs font-medium text-white"
              >
                {siteConfig.headerCtaLabel}
              </a>
            </nav>
          </div>

          <div
            role="tablist"
            aria-label="Zahya directory tabs"
            className="inline-flex w-full rounded-xl border border-stone-200 bg-white/85 p-1 md:w-auto"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'explore'}
              onClick={() => switchTab('explore')}
              className={`flex-1 whitespace-nowrap rounded-lg px-3 py-1.5 text-center text-xs font-medium transition-colors md:flex-initial ${
                activeTab === 'explore'
                  ? 'bg-ink text-white shadow-sm'
                  : 'text-stone-600 hover:text-ink'
              }`}
            >
              Explore stores
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'bookings'}
              onClick={() => switchTab('bookings')}
              className={`flex-1 whitespace-nowrap rounded-lg px-3 py-1.5 text-center text-xs font-medium transition-colors md:flex-initial ${
                activeTab === 'bookings'
                  ? 'bg-ink text-white shadow-sm'
                  : 'text-stone-600 hover:text-ink'
              }`}
            >
              My bookings
            </button>
          </div>

          <nav className="hidden items-center gap-2.5 md:flex">
            <ThemeButton />
            {authLoaded && !isSignedIn && (
              <button
                type="button"
                onClick={() => openScopedSignIn({ fallbackRedirectUrl: '/?tab=bookings' })}
                className="whitespace-nowrap rounded-lg border border-stone-200 bg-white px-3 py-2 text-xs font-medium text-stone-700 transition-colors hover:border-stone-300 hover:text-ink"
              >
                Sign in
              </button>
            )}
            {isSignedIn && <ScopedUserMenu />}
            <a
              href="/signup"
              onClick={(e) => {
                e.preventDefault();
                trackZahyaEvent({
                  eventType: 'cta_click',
                  stepName: 'home_view',
                  scope: 'platform',
                  targetId: 'header_signup_desktop',
                  targetLabel: siteConfig.headerCtaLabel || 'Create Store',
                });
                navigate('/signup');
              }}
              className="whitespace-nowrap rounded-lg bg-ink px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-stone-800"
            >
              {siteConfig.headerCtaLabel}
            </a>
          </nav>
        </div>
      </header>

      {activeTab === 'bookings' ? (
        <section className="mx-auto max-w-5xl px-3.5 pb-16 pt-5 sm:px-8 sm:pt-8">
          <MyBookingsPanel
            navigate={navigate}
            onBackToContext={() => switchTab('explore')}
            signInRedirectUrl="/?tab=bookings"
          />
        </section>
      ) : (
        <div className="flex flex-col">

      <section className="order-1 mx-auto w-full max-w-6xl px-3.5 pb-6 pt-5 sm:px-8 sm:pb-10 sm:pt-12">
        <div className="max-w-3xl">
          <p className="eyebrow">{siteConfig.heroEyebrow}</p>
          <h1 className="mt-2.5 font-display text-4xl font-medium leading-[1.04] tracking-[-0.03em] sm:mt-4 sm:text-6xl lg:text-7xl">
            {siteConfig.heroTitle}{' '}
            <em style={{ color: siteConfig.accentColor }}>{siteConfig.heroHighlight}</em>
          </h1>
          <p className="mt-3 max-w-xl text-sm leading-6 text-stone-600 sm:mt-6 sm:text-base sm:leading-7">
            {siteConfig.heroSubtitle}
          </p>
          <div className="mt-5 flex flex-wrap gap-2.5 sm:mt-8 sm:gap-3">
            <a
              className="primary-button min-h-10 px-4 text-xs sm:min-h-11 sm:px-5 sm:text-sm"
              style={{ backgroundColor: siteConfig.accentColor }}
              href="#providers"
            >
              {siteConfig.heroPrimaryCta} <ArrowDown size={15} strokeWidth={1.5} />
            </a>
            <button
              type="button"
              onClick={() => navigate('/signup')}
              className="min-h-10 rounded-[10px] border border-stone-200 bg-white px-4 py-2 text-xs font-medium text-ink transition-colors hover:border-stone-300 sm:min-h-11 sm:px-5 sm:py-2.5 sm:text-sm"
            >
              {siteConfig.heroSecondaryCta}
            </button>
          </div>
        </div>
      </section>

      <section id="providers" className="order-2 mx-auto w-full max-w-6xl px-3.5 pb-12 sm:px-8 sm:pb-16">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between sm:gap-4">
          <div>
            <p className="eyebrow">{siteConfig.directoryEyebrow}</p>
            <h2 className="section-title">{siteConfig.directoryTitle}</h2>
          </div>
          <div className="relative w-full sm:w-72">
            <Search size={15} className="pointer-events-none absolute start-3.5 top-3.5 text-stone-400 sm:top-3" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search name, city, service…"
              className="field-input ps-10"
            />
          </div>
        </div>

        <div className="no-scrollbar mt-4 flex gap-2 overflow-x-auto pb-1 sm:mt-5 sm:flex-wrap sm:overflow-visible sm:pb-0">
          <button
            type="button"
            onClick={() => setTypeFilter('all')}
            className={`filter-pill shrink-0 whitespace-nowrap ${typeFilter === 'all' ? 'filter-pill-active' : ''}`}
          >
            All
          </button>
          {BUSINESS_VERTICALS.map((v) => (
            <button
              key={v.id}
              type="button"
              onClick={() => setTypeFilter(v.id)}
              className={`filter-pill shrink-0 whitespace-nowrap ${typeFilter === v.id ? 'filter-pill-active' : ''}`}
            >
              {v.labelEn}
            </button>
          ))}
        </div>

        {loading ? (
          <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-44 animate-pulse rounded-2xl border border-stone-200 bg-white" />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="mt-6 rounded-2xl border border-stone-200 bg-white p-10 text-center text-sm text-stone-600">
            <Store size={24} className="mx-auto mb-2 text-stone-400" />
            No matching stores found.{' '}
            <button
              type="button"
              onClick={() => navigate('/signup')}
              className="font-semibold text-ink underline underline-offset-4"
            >
              Create the first one
            </button>
            .
          </div>
        ) : (
          <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {filtered.map((prov) => (
              <a
                key={prov.id}
                href={`/${prov.slug}`}
                onClick={(e) => {
                  e.preventDefault();
                  trackZahyaEvent({
                    eventType: 'cta_click',
                    stepName: 'home_view',
                    scope: 'platform',
                    storeSlug: prov.slug,
                    targetId: prov.id,
                    targetLabel: `Open Store: ${prov.name}`,
                  });
                  navigate(`/${prov.slug}`);
                }}
                className="group flex min-w-0 flex-col justify-between overflow-hidden rounded-2xl border border-stone-200/80 bg-white p-4 transition-colors hover:border-stone-400 sm:p-5"
              >
                <div>
                  <div className="flex items-center gap-3">
                    <span
                      className="grid h-12 w-12 shrink-0 place-items-center overflow-hidden rounded-xl font-display text-lg font-medium text-white"
                      style={{ backgroundColor: prov.accentColor || '#8b5e68' }}
                    >
                      {prov.logoUrl ? (
                        <img src={prov.logoUrl} alt={prov.name} className="h-full w-full object-cover" />
                      ) : (
                        prov.name.charAt(0).toUpperCase()
                      )}
                    </span>
                    <div className="min-w-0">
                      <h3 className="truncate font-display text-xl font-medium text-ink">{prov.name}</h3>
                      <p className="truncate text-xs text-stone-500">
                        {prov.servicesCount ?? 0} services · {formatCurrencyModeLabel(prov.currencyMode)}
                      </p>
                    </div>
                  </div>
                  {prov.tagline && (
                    <p className="mt-3 line-clamp-2 text-sm text-stone-600">{prov.tagline}</p>
                  )}
                </div>
                <div className="mt-5 flex items-center justify-between gap-3 border-t border-stone-100 pt-3 text-xs text-stone-500">
                  <span className="flex min-w-0 flex-1 items-center gap-1">
                    <MapPin size={12} className="shrink-0" />
                    <span className="truncate">{prov.studioAddress || 'Online / Studio'}</span>
                  </span>
                  <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap font-semibold text-ink group-hover:underline">
                    Book <ArrowRight size={13} />
                  </span>
                </div>
              </a>
            ))}
          </div>
        )}
      </section>

      <section className="order-3 mx-auto w-full max-w-6xl px-3.5 pb-14 sm:px-8 sm:pb-16">
        <div className="grid gap-3 sm:grid-cols-3 sm:gap-4">
          <div className="rounded-2xl border border-stone-200/80 bg-white p-5 sm:p-6">
            <Heart className="text-stone-500" size={18} strokeWidth={1.5} />
            <h2 className="mt-3 font-display text-lg font-medium sm:mt-4 sm:text-xl">{siteConfig.feature1Title}</h2>
            <p className="mt-1.5 text-xs leading-5 text-stone-600 sm:mt-2 sm:text-sm sm:leading-6">
              {siteConfig.feature1Desc}
            </p>
          </div>
          <div className="rounded-2xl border border-stone-200/80 bg-white p-5 sm:p-6">
            <CalendarDays className="text-stone-500" size={18} strokeWidth={1.5} />
            <h2 className="mt-3 font-display text-lg font-medium sm:mt-4 sm:text-xl">{siteConfig.feature2Title}</h2>
            <p className="mt-1.5 text-xs leading-5 text-stone-600 sm:mt-2 sm:text-sm sm:leading-6">
              {siteConfig.feature2Desc}
            </p>
          </div>
          <div className="rounded-2xl border border-stone-200/80 bg-white p-5 sm:p-6">
            <QrCode className="text-stone-500" size={18} strokeWidth={1.5} />
            <h2 className="mt-3 font-display text-lg font-medium sm:mt-4 sm:text-xl">{siteConfig.feature3Title}</h2>
            <p className="mt-1.5 text-xs leading-5 text-stone-600 sm:mt-2 sm:text-sm sm:leading-6">
              {siteConfig.feature3Desc}
            </p>
          </div>
        </div>
      </section>
        </div>
      )}

      <footer className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 border-t border-stone-200 px-5 py-7 text-xs text-stone-500 sm:px-8">
        <span>{siteConfig.footerText}</span>
        <nav className="flex flex-wrap items-center gap-4 font-medium">
          <a
            href="/?tab=bookings"
            onClick={(e) => {
              e.preventDefault();
              switchTab('bookings');
            }}
            className="hover:text-ink hover:underline"
          >
            My bookings
          </a>
          <a
            href="/signup"
            onClick={(e) => {
              e.preventDefault();
              navigate('/signup');
            }}
            className="hover:text-ink hover:underline"
          >
            Create store
          </a>
          <a
            href="/admin/login"
            onClick={(e) => {
              e.preventDefault();
              navigate('/admin/login');
            }}
            className="hover:text-ink hover:underline"
          >
            Business login
          </a>
          <a
            href="/docs/ai"
            onClick={(e) => {
              e.preventDefault();
              navigate('/docs/ai');
            }}
            className="hover:text-ink hover:underline"
          >
            AI Docs
          </a>
          <a
            href="/privacy"
            onClick={(e) => {
              e.preventDefault();
              navigate('/privacy');
            }}
            className="hover:text-ink hover:underline"
          >
            Privacy
          </a>
          <a
            href="/terms"
            onClick={(e) => {
              e.preventDefault();
              navigate('/terms');
            }}
            className="hover:text-ink hover:underline"
          >
            Terms
          </a>
        </nav>
      </footer>

      <SignUpPromptModal
        accentColor={siteConfig.accentColor}
        lang={readSavedLang()}
        ready={activeTab === 'explore'}
        scopeKey="directory:home"
      />
    </main>
  );
}
