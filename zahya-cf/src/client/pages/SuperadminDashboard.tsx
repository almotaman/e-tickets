import {
  AlertCircle,
  ArrowLeft,
  BarChart3,
  CheckCircle2,
  Crown,
  ExternalLink,
  Home,
  Instagram,
  LayoutDashboard,
  MessageCircle,
  Palette,
  PauseCircle,
  PlayCircle,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  Store,
  Trash2,
  UserPlus,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ScopedSignInCard, ScopedUserMenu } from '../components/ScopedAuthUi.tsx';
import { SuperadminAnalyticsTab } from '../components/SuperadminAnalyticsTab.tsx';
import { SuperadminCentralWaTab } from '../components/SuperadminCentralWaTab.tsx';
import { SuperadminInstagramTab } from '../components/SuperadminInstagramTab.tsx';
import { SuperadminSiteEditor } from '../components/SuperadminSiteEditor.tsx';
import { ThemeButton } from '../components/ThemeButton.tsx';
import { DEFAULT_PRO_BILLING_SETTINGS, proPaymentMethodLabel } from '../../shared/proPlan.ts';
import { DEFAULT_SITE_CONFIG } from '../../shared/siteConfig.ts';
import { fetchWithClerk } from '../lib/clerk.ts';
import { useScopedAuth } from '../lib/scopedAuth.tsx';
import { formatCurrency } from '../../shared/pricing.ts';
import type {
  ProBillingSettings,
  ProUpgradeRequest,
  SiteConfig,
  SuperadminOverviewResponse,
  SuperadminStoreSummary,
} from '../../shared/types.ts';

type SuperTab = 'home' | 'whatsapp' | 'analytics' | 'instagram' | 'stores' | 'site' | 'upgrades' | 'team';

export function SuperadminDashboard({ navigate }: { navigate: (to: string) => void }) {
  const { isLoaded, isSignedIn, getToken, signOutScope, user } = useScopedAuth();

  const [igCallback, setIgCallback] = useState(() => {
    const q = new URLSearchParams(window.location.search);
    const isWaQuery =
      q.get('tab') === 'whatsapp' ||
      q.get('wa') === 'connected' ||
      q.get('connected') === 'whatsapp' ||
      q.get('platform') === 'whatsapp';
    return (
      !isWaQuery &&
      (q.get('ig') === 'connected' ||
        q.get('connected') === 'instagram' ||
        Boolean(q.get('accountId') || q.get('profileId')))
    );
  });
  const [igSyncQuery] = useState(() => {
    const q = new URLSearchParams(window.location.search);
    const out = new URLSearchParams();
    for (const k of ['profileId', 'accountId', 'username']) {
      const v = q.get(k);
      if (v) out.set(k, v);
    }
    return out.toString();
  });
  const [tab, setTab] = useState<SuperTab>(() => {
    const q = new URLSearchParams(window.location.search);
    const isWaQuery =
      q.get('tab') === 'whatsapp' ||
      q.get('wa') === 'connected' ||
      q.get('connected') === 'whatsapp' ||
      q.get('platform') === 'whatsapp';
    if (isWaQuery) {
      return 'whatsapp';
    }
    if (
      q.get('ig') === 'connected' ||
      q.get('connected') === 'instagram' ||
      q.get('accountId') ||
      q.get('profileId') ||
      q.get('tab') === 'instagram'
    ) {
      return 'instagram';
    }
    return 'home';
  });
  const [data, setData] = useState<SuperadminOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [accessDenied, setAccessDenied] = useState<{ email: string; message: string } | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  // Stores filters
  const [storeFilter, setStoreFilter] = useState<'all' | 'live' | 'paused'>('all');
  const [storeQuery, setStoreQuery] = useState('');

  // Interactive modals & row state
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteStore, setConfirmDeleteStore] = useState<SuperadminStoreSummary | null>(null);

  // Team form
  const [teamEmail, setTeamEmail] = useState('');
  const [teamNote, setTeamNote] = useState('');
  const [addingMember, setAddingMember] = useState(false);

  // Pro billing settings & upgrade receipt review
  const [billingDraft, setBillingDraft] = useState<ProBillingSettings>(DEFAULT_PRO_BILLING_SETTINGS);
  const billingDirtyRef = useRef(false);
  const [savingBilling, setSavingBilling] = useState(false);
  const [upgradeFilter, setUpgradeFilter] = useState<'pending' | 'all' | 'approved' | 'rejected'>('pending');
  const [previewReceiptUrl, setPreviewReceiptUrl] = useState<string | null>(null);
  const [rejectTarget, setRejectTarget] = useState<ProUpgradeRequest | null>(null);
  const [rejectNote, setRejectNote] = useState('');

  const apiFetch = useCallback(
    (input: RequestInfo | URL, init?: RequestInit) => fetchWithClerk(input, getToken, init),
    [getToken],
  );

  const loadOverview = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!isLoaded) return;
      if (!isSignedIn) {
        setLoading(false);
        setData(null);
        setAccessDenied(null);
        return;
      }
      if (!opts?.silent) setError('');
      setRefreshing(true);
      try {
        const res = await apiFetch('/api/superadmin/overview', { cache: 'no-store' });
        if (res.status === 401) {
          setData(null);
          return;
        }
        if (res.status === 403) {
          const payload = (await res.json().catch(() => ({}))) as { error?: string; signedInEmail?: string };
          setAccessDenied({
            email: payload.signedInEmail || user?.primaryEmailAddress?.emailAddress || '',
            message: payload.error || 'This account does not have Superadmin access.',
          });
          setData(null);
          return;
        }
        if (!res.ok) {
          throw new Error('Could not load Zahya Control Center.');
        }
        const overview = (await res.json()) as SuperadminOverviewResponse;
        setAccessDenied(null);
        setData(overview);
        if (!billingDirtyRef.current && overview.billingSettings) {
          setBillingDraft(overview.billingSettings);
        }
      } catch (err) {
        if (!opts?.silent) {
          setError(err instanceof Error ? err.message : 'Failed to load dashboard.');
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [apiFetch, isLoaded, isSignedIn, user?.primaryEmailAddress?.emailAddress],
  );

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  // Live auto-refresh every 15s while tab is visible
  useEffect(() => {
    if (!isSignedIn || accessDenied) return;
    const id = window.setInterval(() => {
      if (!document.hidden) {
        void loadOverview({ silent: true });
      }
    }, 15_000);
    return () => window.clearInterval(id);
  }, [accessDenied, isSignedIn, loadOverview]);

  useEffect(() => {
    if (!notice) return;
    const id = window.setTimeout(() => setNotice(''), 4000);
    return () => window.clearTimeout(id);
  }, [notice]);

  useEffect(() => {
    if (!igCallback) return;
    setNotice('Zahya HQ Instagram connected!');
    const url = new URL(window.location.href);
    for (const k of ['ig', 'profileId', 'accountId', 'username', 'status']) {
      url.searchParams.delete(k);
    }
    window.history.replaceState({}, '', url.pathname + url.search);
  }, [igCallback]);

  async function saveBillingSettings(e: FormEvent) {
    e.preventDefault();
    if (savingBilling) return;
    setSavingBilling(true);
    setError('');
    try {
      const res = await apiFetch('/api/superadmin/billing-settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings: billingDraft }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        billingSettings?: ProBillingSettings;
        error?: string;
      };
      if (!res.ok || !payload.billingSettings) {
        throw new Error(payload.error || 'Could not save Pro payment settings.');
      }
      billingDirtyRef.current = false;
      setBillingDraft(payload.billingSettings);
      setNotice('Zahya Pro payout details saved!');
      await loadOverview({ silent: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setSavingBilling(false);
    }
  }

  async function reviewUpgradeRequest(
    reqId: string,
    action: 'approve' | 'reject',
    reviewNote = '',
  ) {
    setBusyId(reqId);
    setError('');
    try {
      const res = await apiFetch(`/api/superadmin/pro-upgrades/${encodeURIComponent(reqId)}/review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, reviewNote }),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(payload.error || 'Could not process upgrade review.');
      setRejectTarget(null);
      setRejectNote('');
      setNotice(
        action === 'approve'
          ? 'Payment verified & Zahya Pro unlocked for 30 days!'
          : 'Upgrade receipt rejected.',
      );
      await loadOverview({ silent: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Review failed.');
    } finally {
      setBusyId(null);
    }
  }

  async function toggleStoreProTier(store: SuperadminStoreSummary) {
    setBusyId(store.id);
    setError('');
    try {
      const nextTier = store.planTier === 'pro' ? 'free' : 'pro';
      const res = await apiFetch(`/api/superadmin/stores/${encodeURIComponent(store.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ planTier: nextTier }),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(payload.error || 'Could not update store plan tier.');
      setNotice(nextTier === 'pro' ? `${store.name} upgraded to Zahya Pro.` : `${store.name} moved to Free plan.`);
      await loadOverview({ silent: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Plan update failed.');
    } finally {
      setBusyId(null);
    }
  }

  async function toggleStoreLive(store: SuperadminStoreSummary) {
    setBusyId(store.id);
    setError('');
    try {
      const nextActive = !store.isActive;
      const res = await apiFetch(`/api/superadmin/stores/${encodeURIComponent(store.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isActive: nextActive }),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(payload.error || 'Could not update store.');
      setNotice(nextActive ? `${store.name} is now Live on Zahya.` : `${store.name} paused from directory.`);
      await loadOverview({ silent: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update store.');
    } finally {
      setBusyId(null);
    }
  }

  async function deleteStore(store: SuperadminStoreSummary) {
    setBusyId(store.id);
    setError('');
    try {
      const res = await apiFetch(`/api/superadmin/stores/${encodeURIComponent(store.id)}`, {
        method: 'DELETE',
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(payload.error || 'Could not delete store.');
      setConfirmDeleteStore(null);
      setNotice(`Deleted ${store.name}.`);
      await loadOverview({ silent: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed.');
    } finally {
      setBusyId(null);
    }
  }

  async function addTeamMember(e: FormEvent) {
    e.preventDefault();
    if (addingMember) return;
    setAddingMember(true);
    setError('');
    try {
      const res = await apiFetch('/api/superadmin/team', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: teamEmail, note: teamNote || 'Team member' }),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(payload.error || 'Could not add team member.');
      setTeamEmail('');
      setTeamNote('');
      setNotice('Team member added!');
      await loadOverview({ silent: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add team member.');
    } finally {
      setAddingMember(false);
    }
  }

  async function removeTeamMember(id: string, email: string) {
    setBusyId(id);
    setError('');
    try {
      const res = await apiFetch(`/api/superadmin/team/${encodeURIComponent(id)}`, { method: 'DELETE' });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(payload.error || 'Could not remove team member.');
      setNotice(`Removed ${email} from team.`);
      await loadOverview({ silent: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Remove failed.');
    } finally {
      setBusyId(null);
    }
  }

  const filteredStores = useMemo(() => {
    const all = data?.stores ?? [];
    const q = storeQuery.trim().toLowerCase();
    return all.filter((s) => {
      if (storeFilter === 'live' && !s.isActive) return false;
      if (storeFilter === 'paused' && s.isActive) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.slug.toLowerCase().includes(q) ||
        s.ownerEmail.toLowerCase().includes(q) ||
        s.businessType.toLowerCase().includes(q)
      );
    });
  }, [data?.stores, storeFilter, storeQuery]);

  const filteredUpgrades = useMemo(() => {
    const all = data?.proUpgradeRequests ?? [];
    if (upgradeFilter === 'all') return all;
    return all.filter((r) => r.status === upgradeFilter);
  }, [data?.proUpgradeRequests, upgradeFilter]);

  if (!isLoaded || loading) {
    return (
      <main className="mx-auto max-w-6xl space-y-4 bg-paper p-6">
        <div className="h-20 animate-pulse rounded-2xl bg-white" />
        <div className="grid gap-4 sm:grid-cols-4">
          {[1, 2, 3, 4].map((n) => (
            <div key={n} className="h-28 animate-pulse rounded-2xl bg-white" />
          ))}
        </div>
        <div className="h-72 animate-pulse rounded-2xl bg-white" />
      </main>
    );
  }

  if (!isSignedIn) {
    return (
      <main className="flex min-h-screen w-full items-center justify-center overflow-x-hidden bg-paper px-3.5 py-8 text-ink sm:px-5 sm:py-10">
        <div className="w-full min-w-0 max-w-lg rounded-2xl border border-stone-200 bg-white p-4 shadow-sm sm:p-8">
          <div className="flex items-center justify-between gap-2">
            <a
              href="/"
              onClick={(e) => {
                e.preventDefault();
                navigate('/');
              }}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-stone-500 hover:text-ink"
            >
              <ArrowLeft size={14} /> Back to Zahya
            </a>
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-900">
              <ShieldCheck size={13} /> Team Only
            </span>
          </div>
          <h1 className="mt-4 font-display text-3xl font-medium">Zahya Superadmin</h1>
          <p className="mt-1.5 text-sm text-stone-600">
            Sign in with your founder or invited team account to manage Zahya stores, Pro upgrades, and team access.
          </p>
          <div className="mt-6 flex w-full min-w-0 justify-center">
            <ScopedSignInCard
              fallbackRedirectUrl="/superadmin"
              appearance={{
                elements: {
                  rootBox: 'w-full max-w-full',
                  cardBox: 'w-full max-w-full shadow-none border border-stone-200',
                },
              }}
            />
          </div>
        </div>
      </main>
    );
  }

  if (accessDenied || !data) {
    return (
      <main className="flex min-h-screen w-full items-center justify-center overflow-x-hidden bg-paper px-3.5 py-8 text-ink sm:px-5 sm:py-10">
        <div className="w-full min-w-0 max-w-lg space-y-5 rounded-2xl border border-stone-200 bg-white p-4 shadow-sm sm:p-8">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-rose-50 px-3 py-1 text-xs font-semibold text-rose-800">
              <AlertCircle size={14} /> Superadmin Access Required
            </span>
            <ScopedUserMenu />
          </div>
          <div>
            <h1 className="font-display text-2xl font-medium">You don&apos;t have team access yet</h1>
            <p className="mt-2 text-sm text-stone-600">
              Signed in as <b>{accessDenied?.email || user?.primaryEmailAddress?.emailAddress || 'your account'}</b>.
              Ask the Zahya founder to add your email inside <b>Superadmin → Team</b>, or switch to your founder account.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => navigate('/')}
              className="primary-button bg-ink text-xs"
            >
              <Home size={14} /> Go to Zahya Home
            </button>
            <button
              type="button"
              onClick={() => navigate('/admin')}
              className="rounded-xl border border-stone-200 px-4 py-2 text-xs font-semibold text-ink hover:bg-stone-50"
            >
              Open My Store
            </button>
            <button
              type="button"
              onClick={() => void signOutScope()}
              className="rounded-xl border border-stone-200 px-4 py-2 text-xs font-medium text-stone-600 hover:bg-stone-50"
            >
              Switch Account
            </button>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-paper pb-20 text-ink">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 border-b border-stone-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-8">
          <div className="flex items-center gap-3">
            <span className="grid h-10 w-10 place-items-center rounded-xl bg-ink text-white">
              <ShieldCheck size={18} />
            </span>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="font-display text-xl font-medium sm:text-2xl">Zahya Control Center</h1>
                <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-900">
                  Superadmin
                </span>
              </div>
              <p className="flex items-center gap-1.5 text-[11px] text-stone-500">
                <span className="inline-block h-2 w-2 rounded-full bg-emerald-500" />
                Signed in as {data.viewer.email} ({data.viewer.role})
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <ThemeButton />
            <button
              type="button"
              onClick={() => void loadOverview({ silent: true })}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-stone-200 bg-stone-50 px-3 text-xs font-medium hover:bg-stone-100"
            >
              <RefreshCw size={13} className={refreshing ? 'animate-spin' : ''} /> Refresh
            </button>
            <button
              type="button"
              onClick={() => navigate('/admin')}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-stone-200 bg-stone-50 px-3 text-xs font-medium hover:bg-stone-100"
            >
              <Store size={13} /> My Store
            </button>
            <a
              href="/"
              onClick={(e) => {
                e.preventDefault();
                navigate('/');
              }}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-ink px-3.5 text-xs font-medium text-white hover:bg-stone-800"
            >
              Public Site <ExternalLink size={12} />
            </a>
            <ScopedUserMenu />
          </div>
        </div>

        {/* Clean 5-Tab SaaS Navigation */}
        <div className="mx-auto flex max-w-6xl gap-1 overflow-x-auto px-4 sm:px-8">
          {(
            [
              ['home', 'Home', LayoutDashboard, 0],
              ['whatsapp', 'WhatsApp Studio', MessageCircle, 0],
              ['analytics', 'Analytics', BarChart3, 0],
              ['instagram', 'Instagram HQ', Instagram, 0],
              ['stores', `Stores (${data.stats.totalStores})`, Store, 0],
              ['site', 'Site Editor', Palette, 0],
              ['upgrades', 'Pro Upgrades', Crown, data.stats.proUpgradesWaiting],
              ['team', `Team (${data.team.length})`, Users, 0],
            ] as const
          ).map(([id, label, Icon, badge]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`inline-flex shrink-0 items-center gap-1.5 border-b-2 px-4 py-3 text-xs font-semibold transition-colors ${
                tab === id
                  ? 'border-ink text-ink'
                  : 'border-transparent text-stone-500 hover:text-ink'
              }`}
            >
              <Icon size={14} />
              <span>{label}</span>
              {badge > 0 && (
                <span className="rounded-full bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold text-white">
                  {badge}
                </span>
              )}
            </button>
          ))}
        </div>
      </header>

      <div className="mx-auto max-w-6xl px-4 pt-6 sm:px-8 space-y-6">
        {/* HOME TAB */}
        {tab === 'home' && (
          <>
            <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <button
                type="button"
                onClick={() => setTab('stores')}
                className="rounded-2xl border border-stone-200 bg-white p-5 text-left transition hover:border-stone-400"
              >
                <p className="text-xs font-semibold text-stone-500">Live Stores</p>
                <p className="mt-2 font-display text-3xl font-medium text-ink">
                  {data.stats.liveStores}
                  <span className="ml-1.5 text-sm font-sans text-stone-400">/ {data.stats.totalStores}</span>
                </p>
                <p className="mt-1 text-[11px] text-stone-500">
                  {data.stats.pausedStores} paused · {data.stats.totalServices} total services
                </p>
              </button>

              <button
                type="button"
                onClick={() => setTab('upgrades')}
                className={`rounded-2xl border p-5 text-left transition ${
                  data.stats.proUpgradesWaiting > 0
                    ? 'border-amber-300 bg-amber-50/70 hover:border-amber-400'
                    : 'border-stone-200 bg-white hover:border-stone-400'
                }`}
              >
                <p className="text-xs font-semibold text-stone-500">Pro Upgrade Receipts</p>
                <p className="mt-2 font-display text-3xl font-medium text-ink">
                  {data.stats.proUpgradesWaiting}
                </p>
                <p className="mt-1 text-[11px] text-stone-500">
                  {data.stats.proUpgradesWaiting > 0
                    ? 'Tap to review transfer screenshots →'
                    : '0 pending · Configure InstaPay / Vodafone / Bankak'}
                </p>
              </button>

              <div className="rounded-2xl border border-stone-200 bg-white p-5">
                <p className="text-xs font-semibold text-stone-500">Platform Bookings</p>
                <p className="mt-2 font-display text-3xl font-medium text-ink">
                  {data.stats.totalBookings}
                </p>
                <p className="mt-1 text-[11px] text-stone-500">
                  {data.stats.activeBookings} currently active across stores
                </p>
              </div>

              <div className="rounded-2xl border border-stone-200 bg-white p-5">
                <p className="text-xs font-semibold text-stone-500">Platform Booking Volume</p>
                {(() => {
                  const byCcy = Object.entries(data.stats.revenueByCurrency ?? {}).filter(([, amt]) => amt > 0);
                  if (byCcy.length === 0) {
                    return (
                      <>
                        <p className="mt-2 font-display text-2xl font-medium text-ink">
                          {formatCurrency(data.stats.revenueEgp, 'EGP')}
                        </p>
                        <p className="mt-1 text-xs font-semibold text-stone-600">
                          + {formatCurrency(data.stats.revenueSdg, 'SDG')}
                        </p>
                      </>
                    );
                  }
                  const [first, ...rest] = byCcy;
                  return (
                    <>
                      <p className="mt-2 font-display text-2xl font-medium text-ink">
                        {formatCurrency(first[1], first[0])}
                      </p>
                      {rest.length > 0 && (
                        <p className="mt-1 text-xs font-semibold text-stone-600">
                          {rest.map(([code, amt]) => `+ ${formatCurrency(amt, code)}`).join(' · ')}
                        </p>
                      )}
                    </>
                  );
                })()}
              </div>
            </section>

            {/* Pro Upgrade Receipts Notice */}
            <section className="flex flex-col justify-between gap-4 rounded-2xl border border-stone-200 bg-white p-5 sm:flex-row sm:items-center sm:p-6">
              <div className="flex items-start gap-3">
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-amber-50 text-amber-800">
                  <Crown size={18} />
                </span>
                <div>
                  <h2 className="font-display text-xl font-medium text-ink">Zahya Pro Plan (1,500 EGP/mo) &amp; Receipts</h2>
                  <p className="mt-1 text-xs leading-5 text-stone-600">
                    Set your InstaPay, Vodafone Cash, and Bankak accounts inside <b>Pro Upgrades</b>, and verify store owner transfer screenshots to unlock Instagram Connect. Customer booking deposits stay inside each store&apos;s own dashboard.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setTab('upgrades')}
                className="shrink-0 rounded-xl border border-stone-200 bg-stone-50 px-4 py-2 text-xs font-semibold text-ink hover:bg-stone-100"
              >
                Open Pro Upgrades
              </button>
            </section>

            {/* Stores Quick List */}
            <section className="rounded-2xl border border-stone-200 bg-white p-5 sm:p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="font-display text-2xl font-medium">Stores on Zahya</h2>
                  <p className="text-xs text-stone-500">Overview of every studio registered on the platform.</p>
                </div>
                <button
                  type="button"
                  onClick={() => setTab('stores')}
                  className="rounded-xl border border-stone-200 bg-stone-50 px-3.5 py-2 text-xs font-semibold text-ink hover:bg-stone-100"
                >
                  Manage stores
                </button>
              </div>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {data.stores.map((s) => (
                  <div
                    key={s.id}
                    className="flex flex-col justify-between gap-3 rounded-2xl border border-stone-200 bg-stone-50/60 p-4"
                  >
                    <div className="flex items-center gap-3">
                      {s.logoUrl ? (
                        <img
                          src={s.logoUrl}
                          alt={s.name}
                          className="h-11 w-11 shrink-0 rounded-xl border border-stone-200 object-cover bg-white"
                        />
                      ) : (
                        <div className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-ink font-display text-lg text-white">
                          {s.name.slice(0, 1).toUpperCase()}
                        </div>
                      )}
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <p className="truncate font-semibold text-ink">{s.name}</p>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                              s.isActive
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-stone-200 text-stone-600'
                            }`}
                          >
                            {s.isActive ? 'Live' : 'Paused'}
                          </span>
                          <span className="rounded-full bg-stone-200/80 px-2 py-0.5 text-[10px] font-bold uppercase text-stone-700">
                            {s.planTier}
                          </span>
                        </div>
                        <p className="truncate text-[11px] text-stone-500">/{s.slug}</p>
                      </div>
                    </div>
                    <div className="flex items-center justify-between text-xs text-stone-600">
                      <span>{s.servicesCount} services</span>
                      <span>{s.bookingsCount} bookings</span>
                      <a
                        href={`/${s.slug}`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 font-semibold text-ink underline"
                      >
                        Visit <ExternalLink size={11} />
                      </a>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </>
        )}

        {/* CENTRAL WHATSAPP STUDIO & LIMIT TRACKER TAB */}
        {tab === 'whatsapp' && (
          <SuperadminCentralWaTab
            apiFetch={apiFetch}
            onNotice={setNotice}
            onError={setError}
          />
        )}

        {/* ANALYTICS TAB */}
        {tab === 'analytics' && (
          <SuperadminAnalyticsTab stores={data.stores} authedFetch={apiFetch} onError={setError} />
        )}

        {/* ZAHYA HQ INSTAGRAM MARKETING & ONBOARDING TAB */}
        {tab === 'instagram' && (
          <SuperadminInstagramTab
            authedFetch={apiFetch}
            igCallback={igCallback}
            igSyncQuery={igSyncQuery}
            onClearIgCallback={() => setIgCallback(false)}
            onNotice={setNotice}
            onError={setError}
          />
        )}

        {/* STORES TAB */}
        {tab === 'stores' && (
          <section className="space-y-4">
            <div className="flex flex-col gap-3 rounded-2xl border border-stone-200 bg-white p-5 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="font-display text-2xl font-medium">Manage Stores</h2>
                <p className="text-xs text-stone-500">
                  Publish or pause stores on the public Zahya directory, view stats, or delete test stores.
                </p>
              </div>
              <div className="relative w-full sm:w-64">
                <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-stone-400" />
                <input
                  value={storeQuery}
                  onChange={(e) => setStoreQuery(e.target.value)}
                  placeholder="Search store name or email…"
                  className="field-input pl-9 text-xs"
                />
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              {(
                [
                  ['all', 'All Stores'],
                  ['live', 'Live Only'],
                  ['paused', 'Paused'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setStoreFilter(id)}
                  className={`rounded-full border px-4 py-1.5 text-xs font-semibold transition ${
                    storeFilter === id
                      ? 'border-ink bg-ink text-white'
                      : 'border-stone-200 bg-white text-stone-700 hover:border-stone-400'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="grid gap-4 md:grid-cols-2">
              {filteredStores.map((store) => (
                <div
                  key={store.id}
                  className="flex flex-col justify-between gap-4 rounded-2xl border border-stone-200 bg-white p-5"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      {store.logoUrl ? (
                        <img
                          src={store.logoUrl}
                          alt={store.name}
                          className="h-12 w-12 shrink-0 rounded-xl border border-stone-200 object-cover bg-stone-50"
                        />
                      ) : (
                        <div className="grid h-12 w-12 shrink-0 place-items-center rounded-xl bg-ink font-display text-xl text-white">
                          {store.name.slice(0, 1).toUpperCase()}
                        </div>
                      )}
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <h3 className="truncate font-display text-xl font-medium text-ink">{store.name}</h3>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                              store.isActive ? 'bg-emerald-100 text-emerald-800' : 'bg-stone-200 text-stone-600'
                            }`}
                          >
                            {store.isActive ? 'Live' : 'Paused'}
                          </span>
                          <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[10px] font-bold uppercase text-stone-700">
                            {store.planTier}
                          </span>
                        </div>
                        <p className="truncate text-xs text-stone-500">
                          /{store.slug} · {store.ownerEmail}
                        </p>
                      </div>
                    </div>
                    <a
                      href={`/${store.slug}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-stone-200 px-2.5 py-1.5 text-xs font-semibold text-ink hover:bg-stone-50"
                    >
                      Visit <ExternalLink size={12} />
                    </a>
                  </div>

                  <div className="grid grid-cols-3 gap-2 rounded-xl bg-stone-50 p-3 text-center text-xs">
                    <div>
                      <p className="text-[10px] uppercase tracking-wider text-stone-500">Services</p>
                      <p className="mt-0.5 font-semibold text-ink">{store.servicesCount}</p>
                    </div>
                    <div>
                      <p className="text-[10px] uppercase tracking-wider text-stone-500">Photos</p>
                      <p className="mt-0.5 font-semibold text-ink">{store.photosCount}</p>
                    </div>
                    <div>
                      <p className="text-[10px] uppercase tracking-wider text-stone-500">Bookings</p>
                      <p className="mt-0.5 font-semibold text-ink">{store.bookingsCount}</p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={busyId === store.id}
                        onClick={() => void toggleStoreLive(store)}
                        className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
                          store.isActive
                            ? 'border border-stone-300 bg-stone-50 text-ink hover:bg-stone-100'
                            : 'bg-emerald-600 text-white hover:bg-emerald-700'
                        }`}
                      >
                        {store.isActive ? <PauseCircle size={13} /> : <PlayCircle size={13} />}
                        {store.isActive ? 'Pause Store' : 'Publish Store'}
                      </button>

                      <button
                        type="button"
                        disabled={busyId === store.id}
                        onClick={() => void toggleStoreProTier(store)}
                        className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                          store.planTier === 'pro'
                            ? 'border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100'
                            : 'border-stone-200 bg-white text-ink hover:bg-stone-50'
                        }`}
                      >
                        <Crown size={13} />
                        {store.planTier === 'pro' ? 'Pro Active (Set Free)' : 'Grant Pro (30d)'}
                      </button>
                    </div>

                    <button
                      type="button"
                      disabled={busyId === store.id}
                      onClick={() => setConfirmDeleteStore(store)}
                      className="inline-flex items-center gap-1 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100"
                    >
                      <Trash2 size={13} /> Delete
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* PRO UPGRADES TAB */}
        {tab === 'upgrades' && (
          <section className="space-y-6">
            {/* Founder Payout Details Form */}
            <form
              onSubmit={saveBillingSettings}
              className="space-y-4 rounded-2xl border border-stone-200 bg-white p-5 sm:p-6"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="font-display text-2xl font-medium text-ink">
                    Pro Plan Payout Details
                  </h2>
                  <p className="mt-0.5 text-xs text-stone-600">
                    Store owners see these transfer accounts on the Upgrade / Payment page when paying {billingDraft.priceEgp.toLocaleString('en-US')} EGP/month to unlock Zahya Pro features (such as Instagram Connect).
                  </p>
                </div>
                <button
                  type="submit"
                  disabled={savingBilling}
                  className="primary-button bg-ink text-xs"
                >
                  <Save size={14} /> {savingBilling ? 'Saving…' : 'Save Payment Details'}
                </button>
              </div>

              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                <div>
                  <label className="field-label">Monthly Pro Price (EGP)</label>
                  <input
                    type="number"
                    min={100}
                    max={100000}
                    value={billingDraft.priceEgp}
                    onChange={(e) => {
                      billingDirtyRef.current = true;
                      setBillingDraft((c) => ({ ...c, priceEgp: Number(e.target.value) || 1500 }));
                    }}
                    className="field-input text-xs"
                  />
                </div>
                <div>
                  <label className="field-label">InstaPay Handle / Address</label>
                  <input
                    value={billingDraft.instapayHandle}
                    onChange={(e) => {
                      billingDirtyRef.current = true;
                      setBillingDraft((c) => ({ ...c, instapayHandle: e.target.value }));
                    }}
                    placeholder="e.g. almotaman@instapay or 012..."
                    className="field-input text-xs"
                  />
                </div>
                <div>
                  <label className="field-label">Vodafone Cash Number</label>
                  <input
                    value={billingDraft.vodafoneCashNumber}
                    onChange={(e) => {
                      billingDirtyRef.current = true;
                      setBillingDraft((c) => ({ ...c, vodafoneCashNumber: e.target.value }));
                    }}
                    placeholder="e.g. 010..."
                    className="field-input text-xs"
                  />
                </div>
                <div>
                  <label className="field-label">Bankak Account Number</label>
                  <input
                    value={billingDraft.bankakAccount}
                    onChange={(e) => {
                      billingDirtyRef.current = true;
                      setBillingDraft((c) => ({ ...c, bankakAccount: e.target.value }));
                    }}
                    placeholder="e.g. 4122522"
                    className="field-input text-xs"
                  />
                </div>
                <div>
                  <label className="field-label">Bankak Account Holder Name</label>
                  <input
                    value={billingDraft.bankakAccountName}
                    onChange={(e) => {
                      billingDirtyRef.current = true;
                      setBillingDraft((c) => ({ ...c, bankakAccountName: e.target.value }));
                    }}
                    placeholder="e.g. Almotaman Abdalbagy"
                    className="field-input text-xs"
                  />
                </div>
                <div>
                  <label className="field-label">Instructions for Store Owners</label>
                  <input
                    value={billingDraft.paymentNotes}
                    onChange={(e) => {
                      billingDirtyRef.current = true;
                      setBillingDraft((c) => ({ ...c, paymentNotes: e.target.value }));
                    }}
                    placeholder="Include store name in transfer note"
                    className="field-input text-xs"
                  />
                </div>
              </div>
            </form>

            {/* Upgrade Receipts Queue */}
            <div className="space-y-4 rounded-2xl border border-stone-200 bg-white p-5 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-2xl font-medium text-ink">
                    Pro Upgrade Receipts ({data.stats.proUpgradesWaiting} pending)
                  </h2>
                  <p className="text-xs text-stone-500">
                    Inspect transfer screenshots and approve to immediately unlock Pro on that store for 30 days.
                  </p>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      ['pending', `Pending (${data.stats.proUpgradesWaiting})`],
                      ['approved', 'Approved'],
                      ['rejected', 'Rejected'],
                      ['all', 'All'],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setUpgradeFilter(id)}
                      className={`rounded-full border px-3.5 py-1 text-xs font-semibold ${
                        upgradeFilter === id
                          ? 'border-ink bg-ink text-white'
                          : 'border-stone-200 bg-white text-stone-700 hover:border-stone-400'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {filteredUpgrades.length === 0 ? (
                <div className="rounded-xl border border-stone-200 bg-stone-50 p-8 text-center text-xs text-stone-500">
                  No {upgradeFilter === 'all' ? '' : `${upgradeFilter} `}Pro upgrade receipts yet.
                </div>
              ) : (
                <div className="grid gap-4 md:grid-cols-2">
                  {filteredUpgrades.map((req) => (
                    <article
                      key={req.id}
                      className="flex flex-col justify-between gap-3 rounded-2xl border border-stone-200 bg-stone-50/50 p-4 text-xs"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <h3 className="font-display text-lg font-medium text-ink">
                              {req.storeName}
                            </h3>
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                                req.status === 'approved'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : req.status === 'rejected'
                                    ? 'bg-rose-100 text-rose-800'
                                    : 'bg-amber-100 text-amber-900'
                              }`}
                            >
                              {req.status}
                            </span>
                          </div>
                          <p className="text-[11px] text-stone-500">
                            /{req.storeSlug} · {req.submittedByEmail || req.ownerEmail}
                          </p>
                          <p className="font-semibold text-ink">
                            {req.amountEgp.toLocaleString('en-US')} EGP ·{' '}
                            {proPaymentMethodLabel(req.paymentMethod)}
                          </p>
                          {req.senderReference && (
                            <p className="text-stone-600">Sender ref: {req.senderReference}</p>
                          )}
                          {req.notes && (
                            <p className="text-stone-600">Note: &ldquo;{req.notes}&rdquo;</p>
                          )}
                          {req.reviewNote && (
                            <p className="text-stone-500">Review note: &ldquo;{req.reviewNote}&rdquo;</p>
                          )}
                          <p className="text-[10px] text-stone-400">
                            Submitted {req.createdAt.slice(0, 16).replace('T', ' ')}
                          </p>
                        </div>

                        {req.receiptUrl && (
                          <button
                            type="button"
                            onClick={() => setPreviewReceiptUrl(req.receiptUrl)}
                            className="shrink-0 overflow-hidden rounded-xl border border-stone-200 bg-white hover:opacity-90"
                            title="Zoom receipt screenshot"
                          >
                            <img
                              src={req.receiptUrl}
                              alt={`Receipt from ${req.storeName}`}
                              className="h-24 w-20 object-cover"
                            />
                          </button>
                        )}
                      </div>

                      {req.status === 'pending' && (
                        <div className="flex flex-wrap gap-2 border-t border-stone-200 pt-3">
                          <button
                            type="button"
                            disabled={busyId === req.id}
                            onClick={() => void reviewUpgradeRequest(req.id, 'approve')}
                            className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                          >
                            <CheckCircle2 size={14} /> Approve &amp; Unlock Pro
                          </button>
                          <button
                            type="button"
                            disabled={busyId === req.id}
                            onClick={() => {
                              setRejectTarget(req);
                              setRejectNote('');
                            }}
                            className="inline-flex items-center justify-center gap-1 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800 hover:bg-rose-100 disabled:opacity-50"
                          >
                            <XCircle size={14} /> Reject
                          </button>
                        </div>
                      )}
                    </article>
                  ))}
                </div>
              )}
            </div>
          </section>
        )}

        {/* SITE EDITOR TAB */}
        {tab === 'site' && (
          <SuperadminSiteEditor
            initialConfig={data.siteConfig ?? DEFAULT_SITE_CONFIG}
            apiFetch={apiFetch}
            onPublished={async (saved: SiteConfig) => {
              setData((cur) => (cur ? { ...cur, siteConfig: saved } : cur));
              setNotice('Site changes published live to zahya.tech!');
            }}
            onError={setError}
          />
        )}

        {/* TEAM TAB */}
        {tab === 'team' && (
          <section className="space-y-5">
            <div className="rounded-2xl border border-stone-200 bg-white p-5 sm:p-6 space-y-4">
              <div>
                <h2 className="font-display text-2xl font-medium">Superadmin Team Access</h2>
                <p className="mt-1 text-xs text-stone-600">
                  Add teammates using their Google / Clerk sign-in email so they can help manage Zahya stores and Pro upgrade approvals.
                </p>
              </div>

              <form onSubmit={addTeamMember} className="grid gap-3 sm:grid-cols-3">
                <input
                  type="email"
                  required
                  value={teamEmail}
                  onChange={(e) => setTeamEmail(e.target.value)}
                  placeholder="teammate@gmail.com"
                  className="field-input text-xs"
                />
                <input
                  value={teamNote}
                  onChange={(e) => setTeamNote(e.target.value)}
                  placeholder="Role note (e.g. Co-founder / Support)"
                  className="field-input text-xs"
                />
                <button
                  type="submit"
                  disabled={addingMember}
                  className="primary-button bg-ink text-xs"
                >
                  <UserPlus size={14} /> {addingMember ? 'Adding…' : 'Add Team Member'}
                </button>
              </form>
            </div>

            <div className="space-y-2.5">
              {data.team.map((member) => (
                <div
                  key={member.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-stone-200 bg-white p-4"
                >
                  <div className="flex items-center gap-3">
                    <span className="grid h-10 w-10 place-items-center rounded-xl bg-stone-100 text-ink">
                      {member.protected ? <ShieldCheck size={17} /> : <Users size={17} />}
                    </span>
                    <div>
                      <div className="flex items-center gap-2">
                        <p className="text-sm font-semibold text-ink">{member.email}</p>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                            member.role === 'owner'
                              ? 'bg-amber-100 text-amber-900'
                              : 'bg-stone-100 text-stone-700'
                          }`}
                        >
                          {member.role}
                        </span>
                      </div>
                      <p className="text-xs text-stone-500">{member.note || 'Team member'}</p>
                    </div>
                  </div>
                  {member.protected ? (
                    <span className="text-xs font-medium text-stone-400">Protected Owner</span>
                  ) : (
                    <button
                      type="button"
                      disabled={busyId === member.id}
                      onClick={() => void removeTeamMember(member.id, member.email)}
                      className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100"
                    >
                      Remove
                    </button>
                  )}
                </div>
              ))}
            </div>
          </section>
        )}
      </div>

      {/* Receipt Lightbox Modal */}
      {previewReceiptUrl && (
        <div
          className="fixed inset-0 z-50 grid place-items-center bg-black/75 p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setPreviewReceiptUrl(null)}
        >
          <div className="relative max-h-[90vh] max-w-xl" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => setPreviewReceiptUrl(null)}
              className="absolute -top-3 -end-3 grid h-8 w-8 place-items-center rounded-full bg-white text-ink shadow"
              aria-label="Close receipt preview"
            >
              <X size={16} />
            </button>
            <img
              src={previewReceiptUrl}
              alt="Full receipt preview"
              className="max-h-[85vh] w-auto rounded-2xl border border-stone-200 bg-white object-contain"
            />
          </div>
        </div>
      )}

      {/* Reject Receipt Note Modal */}
      {rejectTarget && (
        <div
          className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md space-y-4 rounded-2xl bg-white p-6 shadow-xl">
            <h3 className="font-display text-xl font-medium text-ink">
              Reject receipt from {rejectTarget.storeName}?
            </h3>
            <input
              value={rejectNote}
              onChange={(e) => setRejectNote(e.target.value)}
              placeholder="Optional reason (e.g. screenshot cropped or wrong amount)"
              className="field-input text-xs"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRejectTarget(null)}
                className="rounded-xl border border-stone-200 px-4 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyId === rejectTarget.id}
                onClick={() => void reviewUpgradeRequest(rejectTarget.id, 'reject', rejectNote)}
                className="rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
              >
                Reject Receipt
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {confirmDeleteStore && (
        <div
          className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-2xl bg-white p-6 space-y-4 shadow-xl">
            <h3 className="font-display text-2xl font-medium text-ink">
              Delete {confirmDeleteStore.name}?
            </h3>
            <p className="text-sm text-stone-600">
              This permanently removes <b>{confirmDeleteStore.name}</b> along with its{' '}
              {confirmDeleteStore.servicesCount} services and {confirmDeleteStore.bookingsCount} bookings.
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteStore(null)}
                className="rounded-xl border border-stone-200 px-4 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyId === confirmDeleteStore.id}
                onClick={() => void deleteStore(confirmDeleteStore)}
                className="rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-60"
              >
                {busyId === confirmDeleteStore.id ? 'Deleting…' : 'Yes, Delete Store'}
              </button>
            </div>
          </div>
        </div>
      )}

      {(notice || error) && (
        <div className="fixed bottom-5 end-5 z-50 flex w-[min(26rem,calc(100vw-2.5rem))] flex-col gap-2">
          {error && (
            <div
              role="alert"
              className="flex items-start justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-semibold text-rose-900 shadow-lg"
            >
              <span>{error}</span>
              <button type="button" onClick={() => setError('')}>
                <X size={14} />
              </button>
            </div>
          )}
          {notice && (
            <div
              role="status"
              className="flex items-start justify-between gap-2 rounded-xl bg-ink px-4 py-3 text-xs font-semibold text-white shadow-lg"
            >
              <span>{notice}</span>
              <button type="button" onClick={() => setNotice('')}>
                <X size={14} />
              </button>
            </div>
          )}
        </div>
      )}
    </main>
  );
}
