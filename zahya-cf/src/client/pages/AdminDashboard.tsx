import {
  BarChart3,
  Bot,
  CalendarDays,
  Check,
  Copy,
  Crown,
  ExternalLink,
  Gift,
  Images,
  Inbox,
  Link2,
  LogOut,
  MoreHorizontal,
  Pencil,
  Plus,
  Scissors,
  Settings,
  ShieldCheck,
  Star,
  Store,
  Ticket,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AnimatedEmptyTransition,
  FloatingSelectionToolbar,
  HoldToConfirmButton,
  StackedSelectionDeck,
  triggerParticleBurst,
} from '../components/MotionPrimitives.tsx';
import { AdminCrmTab, type CrmSubTab } from '../components/AdminCrmTab.tsx';
import {
  AdminScheduleCalendar,
  type BookingMutationAction,
  type ExternalManualBookingPrefill,
  type ManualBookingConflict,
  type ManualBookingInput,
  type ManualBookingResult,
} from '../components/AdminScheduleCalendar.tsx';
import { AdminAnalyticsTab } from '../components/AdminAnalyticsTab.tsx';
import { AdminOffersTab } from '../components/AdminOffersTab.tsx';
import { AdminReviewsTab } from '../components/AdminReviewsTab.tsx';
import { AdminTeamTab } from '../components/AdminTeamTab.tsx';
import { AiConnectPanel } from '../components/AiConnectPanel.tsx';
import { BranchesSettingsCard, BranchScopePicker } from '../components/BranchControls.tsx';
import { CurrencyPicker } from '../components/CurrencyControls.tsx';
import { ScopedUserMenu } from '../components/ScopedAuthUi.tsx';
import { ThemeButton } from '../components/ThemeButton.tsx';
import { fetchWithClerk } from '../lib/clerk.ts';
import { useScopedAuth } from '../lib/scopedAuth.tsx';
import { buildStoreWhatsAppGreetingSamples, CANCEL_RESCUE_PRESETS } from '../../shared/centralWa.ts';
import { formatStoreSlugBase } from '../../shared/slug.ts';
import { DAYS_OF_WEEK } from '../lib/i18n.ts';
import { optimizeImageForUpload } from '../lib/optimizeImage.ts';
import {
  hasDisjointPortfolioCurrencies,
  parsePortfolioServiceIds,
  resolvePortfolioLinkedServices,
} from '../../shared/portfolioLinks.ts';
import type { StoreBranch } from '../../shared/types.ts';
import { formatCurrency, formatDurationLabel, getServicePriceLines, parseCurrencyMode } from '../../shared/pricing.ts';
import { isProviderProActive } from '../../shared/proPlan.ts';
import type {
  Booking,
  CurrencyMode,
  DmHandoffThread,
  IgAutomationTriggerType,
  PortfolioItem,
  Provider,
  Service,
  StoreAccessInfo,
  StorePermission,
  StoreRole,
  StoreTeamMember,
} from '../../shared/types.ts';

type Tab =
  | 'bookings'
  | 'reviews'
  | 'crm'
  | 'analytics'
  | 'services'
  | 'offers'
  | 'portfolio'
  | 'team'
  | 'ai'
  | 'settings';
type AuthedFetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const ACCENT_PRESETS = ['#8b5e68', '#1c1917', '#0f766e', '#4f46e5', '#b45309', '#be185d'];

function ToggleSwitch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="flex w-full items-center justify-between gap-3 rounded-2xl border border-stone-200 bg-stone-50/70 px-4 py-3 text-start transition hover:bg-stone-100/70"
    >
      <span className="text-sm font-semibold text-ink">{label}</span>
      <span
        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
          checked ? 'bg-ink' : 'bg-stone-300'
        }`}
      >
        <span
          className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
            checked ? 'translate-x-6' : 'translate-x-1'
          }`}
        />
      </span>
    </button>
  );
}

export function AdminDashboard({ navigate }: { navigate: (to: string) => void }) {
  const { isLoaded, isSignedIn, getToken, signOutScope, user } = useScopedAuth();
  const [provider, setProvider] = useState<Provider | null>(null);
  const [email, setEmail] = useState('');
  const [isSuperadmin, setIsSuperadmin] = useState(false);
  const [access, setAccess] = useState<StoreAccessInfo | null>(null);
  const [roles, setRoles] = useState<StoreRole[]>([]);
  const [team, setTeam] = useState<StoreTeamMember[]>([]);
  const [dmHandoffs, setDmHandoffs] = useState<DmHandoffThread[]>([]);
  const [services, setServices] = useState<Service[]>([]);
  const [offers, setOffers] = useState<Service[]>([]);
  const [igRuleDraft, setIgRuleDraft] = useState<{
    offer: Service;
    triggerType: IgAutomationTriggerType;
    nonce: number;
  } | null>(null);
  const [portfolio, setPortfolio] = useState<PortfolioItem[]>([]);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [igCallback, setIgCallback] = useState(() => {
    const q = new URLSearchParams(window.location.search);
    return q.get('ig') === 'connected' || (q.get('tab') !== 'whatsapp' && Boolean(q.get('accountId') || q.get('profileId')));
  });
  const [waCallback, setWaCallback] = useState(() => {
    const q = new URLSearchParams(window.location.search);
    return q.get('wa') === 'connected' || (q.get('tab') === 'whatsapp' && Boolean(q.get('accountId') || q.get('profileId')));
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
  const [tab, setTab] = useState<Tab>(() => {
    const q = new URLSearchParams(window.location.search);
    if (
      q.get('wa') === 'connected' ||
      q.get('tab') === 'whatsapp' ||
      q.get('ig') === 'connected' ||
      q.get('tab') === 'instagram' ||
      q.get('tab') === 'crm' ||
      q.get('accountId') ||
      q.get('profileId')
    ) {
      return 'crm';
    }
    const t = q.get('tab');
    if (
      t === 'analytics' ||
      t === 'services' ||
      t === 'offers' ||
      t === 'portfolio' ||
      t === 'team' ||
      t === 'ai' ||
      t === 'settings'
    ) {
      return t;
    }
    return 'bookings';
  });
  const [crmSubTab, setCrmSubTab] = useState<CrmSubTab>(() => {
    const q = new URLSearchParams(window.location.search);
    if (
      q.get('wa') === 'connected' ||
      q.get('ig') === 'connected' ||
      q.get('tab') === 'whatsapp' ||
      q.get('tab') === 'instagram' ||
      q.get('accountId') ||
      q.get('profileId')
    ) {
      return 'connections';
    }
    return 'inbox';
  });
  const [crmPlatform, setCrmPlatform] = useState<'whatsapp' | 'instagram'>(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.get('wa') === 'connected' || q.get('tab') === 'whatsapp') return 'whatsapp';
    if (q.get('ig') === 'connected' || q.get('tab') === 'instagram' || q.get('accountId') || q.get('profileId')) {
      return 'instagram';
    }
    return 'whatsapp';
  });
  const [crmNeedsHumanCount, setCrmNeedsHumanCount] = useState<number>(0);
  const [syncPulseKey, setSyncPulseKey] = useState<number>(0);
  const [externalManualPrefill, setExternalManualPrefill] = useState<ExternalManualBookingPrefill | null>(null);
  const [loading, setLoading] = useState(true);
  const [noStoreForClerk, setNoStoreForClerk] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [copiedLink, setCopiedLink] = useState(false);
  const syncVersionRef = useRef<number | null>(null);
  const seenBookingIdsRef = useRef<Set<string> | null>(null);

  const adminFetch = useCallback<AuthedFetcher>(
    (input, init) => fetchWithClerk(input, getToken, init),
    [getToken],
  );

  const switchAdminTab = useCallback((nextTab: Tab) => {
    setTab(nextTab);
    try {
      const url = new URL(window.location.href);
      if (nextTab === 'bookings') url.searchParams.delete('tab');
      else url.searchParams.set('tab', nextTab);
      window.history.replaceState({}, '', url.pathname + url.search);
    } catch {
      // Ignore history errors.
    }
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, []);

  const load = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!isLoaded) return;
      const silent = Boolean(opts?.silent);
      if (!silent) setError('');
      setSyncing(true);
      try {
        const res = await adminFetch('/api/admin/dashboard', { cache: 'no-store' });
        if (res.status === 401) {
          if (isSignedIn) {
            setNoStoreForClerk(true);
            setProvider(null);
            return;
          }
          navigate('/admin/login');
          return;
        }
        if (!res.ok) {
          const errJson = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(errJson.error || `Failed to load dashboard (${res.status}).`);
        }
        setNoStoreForClerk(false);
        const data = (await res.json()) as {
          provider: Provider;
          email: string;
          isSuperadmin?: boolean;
          access?: StoreAccessInfo;
          roles?: StoreRole[];
          team?: StoreTeamMember[];
          dmHandoffs?: DmHandoffThread[];
          syncVersion?: number;
          services: Service[];
          offers?: Service[];
          portfolio: PortfolioItem[];
          bookings: Booking[];
        };
        setProvider(data.provider);
        setEmail(data.email);
        setIsSuperadmin(Boolean(data.isSuperadmin));
        setAccess(data.access ?? null);
        setRoles(data.roles ?? []);
        setTeam(data.team ?? []);
        setDmHandoffs(data.dmHandoffs ?? []);
        setCrmNeedsHumanCount((data.dmHandoffs ?? []).length);
        setServices(data.services);
        setOffers(data.offers ?? []);
        setPortfolio(data.portfolio);
        setBookings(data.bookings);
        syncVersionRef.current = typeof data.syncVersion === 'number' ? data.syncVersion : syncVersionRef.current;
        setSyncPulseKey((n) => n + 1);
        setLastSyncedAt(Date.now());

        if (seenBookingIdsRef.current === null) {
          seenBookingIdsRef.current = new Set(data.bookings.map((b) => b.id));
        } else {
          const added = data.bookings.filter((b) => !seenBookingIdsRef.current!.has(b.id));
          if (added.length > 0) {
            for (const b of added) seenBookingIdsRef.current.add(b.id);
            setNotice(
              added.length === 1
                ? `New booking: ${added[0].clientName} (${added[0].startTime})`
                : `${added.length} new bookings`,
            );
          }
        }
      } catch {
        if (!silent) setError('Failed to load dashboard.');
      } finally {
        setSyncing(false);
        if (!silent) setLoading(false);
      }
    },
    [adminFetch, isLoaded, isSignedIn, navigate],
  );

  const checkLivePulse = useCallback(async () => {
    if (document.hidden || !isLoaded || noStoreForClerk) return;
    try {
      const res = await adminFetch('/api/admin/pulse', { cache: 'no-store' });
      if (res.status === 401) {
        if (!isSignedIn) navigate('/admin/login');
        return;
      }
      if (!res.ok) return;
      const data = (await res.json()) as { syncVersion?: number };
      if (typeof data.syncVersion === 'number' && data.syncVersion !== syncVersionRef.current) {
        await load({ silent: true });
      } else {
        setLastSyncedAt(Date.now());
      }
    } catch {
      // Ignore transient network drops during background pulse.
    }
  }, [adminFetch, isLoaded, isSignedIn, load, navigate, noStoreForClerk]);

  useEffect(() => {
    void load();
  }, [load]);

  const hasActiveLiveChat = dmHandoffs.length > 0 || tab === 'crm';

  useEffect(() => {
    let bc: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        bc = new BroadcastChannel('zahya-lite-live');
        bc.onmessage = () => {
          void load({ silent: true });
        };
      } catch {
        bc = null;
      }
    }
    const pollIntervalMs = hasActiveLiveChat ? 2_000 : 5_000;
    const intervalId = window.setInterval(() => {
      void checkLivePulse();
    }, pollIntervalMs);
    const onWake = () => {
      if (!document.hidden) void checkLivePulse();
    };
    window.addEventListener('focus', onWake);
    window.addEventListener('online', onWake);
    document.addEventListener('visibilitychange', onWake);
    return () => {
      bc?.close();
      window.clearInterval(intervalId);
      window.removeEventListener('focus', onWake);
      window.removeEventListener('online', onWake);
      document.removeEventListener('visibilitychange', onWake);
    };
  }, [checkLivePulse, hasActiveLiveChat, load]);

  useEffect(() => {
    if (igCallback || waCallback) {
      setNotice(waCallback ? 'WhatsApp connected!' : 'Instagram connected!');
      const url = new URL(window.location.href);
      for (const k of ['ig', 'wa', 'profileId', 'accountId', 'username', 'status']) {
        url.searchParams.delete(k);
      }
      window.history.replaceState({}, '', url.pathname + url.search);
    }
  }, [igCallback, waCallback]);

  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(''), 4000);
    return () => window.clearTimeout(t);
  }, [notice]);

  const pendingReviewCount = bookings.filter((b) => b.bookingStatus === 'pending').length;

  const can = useCallback(
    (perm: StorePermission): boolean => {
      if (!access) return true;
      if (access.isOwner) return true;
      return access.permissions.includes(perm);
    },
    [access],
  );

  const catalogTabs = useMemo(() => {
    const items: Array<{ id: Tab; label: string; count: number; Icon: typeof Scissors }> = [];
    if (can('manage_services')) {
      items.push({ id: 'services', label: 'Services', count: services.length, Icon: Scissors });
      items.push({ id: 'offers', label: 'Offers', count: offers.length, Icon: Gift });
    }
    if (can('manage_portfolio')) {
      items.push({ id: 'portfolio', label: 'Lookbook', count: portfolio.length, Icon: Images });
    }
    return items;
  }, [can, offers.length, portfolio.length, services.length]);

  const moreTabs = useMemo(() => {
    const items: Array<{ id: Tab; label: string; Icon: typeof Users }> = [];
    if (can('manage_team')) items.push({ id: 'team', label: 'Team', Icon: Users });
    if (can('manage_settings')) {
      items.push({ id: 'settings', label: 'Settings', Icon: Settings });
    }
    return items;
  }, [can]);

  const allAllowedTabIds = useMemo(() => {
    const ids: Tab[] = [];
    if (can('view_schedule') || can('manage_bookings')) ids.push('bookings');
    ids.push('reviews');
    ids.push('crm');
    if (can('manage_settings')) ids.push('analytics');
    for (const c of catalogTabs) ids.push(c.id);
    for (const m of moreTabs) ids.push(m.id);
    return ids;
  }, [can, catalogTabs, moreTabs]);

  useEffect(() => {
    if (allAllowedTabIds.length > 0 && !allAllowedTabIds.includes(tab)) {
      setTab(allAllowedTabIds[0]);
    }
  }, [allAllowedTabIds, tab]);

  const isCatalogTab = tab === 'services' || tab === 'offers' || tab === 'portfolio';
  const isMoreTab = tab === 'team' || tab === 'ai' || tab === 'settings';

  function broadcastLiveChange() {
    if (typeof BroadcastChannel === 'undefined') return;
    try {
      const bc = new BroadcastChannel('zahya-lite-live');
      bc.postMessage({ topic: 'dashboard' });
      bc.close();
    } catch {
      // Ignore BroadcastChannel restriction.
    }
  }

  async function uploadMediaFile(rawFile: File): Promise<string> {
    const file = await optimizeImageForUpload(rawFile);
    const fd = new FormData();
    fd.set('file', file, file.name);
    const res = await adminFetch('/api/admin/media', { method: 'POST', body: fd });
    const data = (await res.json().catch(() => ({}))) as { imageUrl?: string; error?: string };
    if (!res.ok || !data.imageUrl) throw new Error(data.error || 'Upload failed.');
    return data.imageUrl;
  }

  async function logout() {
    if (isSignedIn) {
      await signOutScope().catch(() => {});
    }
    navigate('/admin/login');
  }

  if (!isLoaded || loading) {
    return (
      <main className="mx-auto max-w-6xl space-y-4 bg-paper p-6">
        <div className="h-20 animate-pulse rounded-2xl bg-white" />
        <div className="h-96 animate-pulse rounded-2xl bg-white" />
      </main>
    );
  }

  if (noStoreForClerk || !provider) {
    return (
      <main className="grid min-h-screen place-items-center bg-paper px-5 py-10 text-ink">
        <div className="w-full max-w-md space-y-5 rounded-3xl border border-stone-200 bg-white p-7 shadow-sm">
          <div className="flex items-center justify-between">
            <a
              href="/"
              onClick={(e) => {
                e.preventDefault();
                navigate('/');
              }}
              className="text-xs font-semibold text-stone-500 hover:text-ink"
            >
              ← Zahya
            </a>
            <ScopedUserMenu />
          </div>
          <div>
            <h1 className="font-display text-2xl font-medium">No studio linked</h1>
            <p className="mt-1 text-xs text-stone-500">{user?.primaryEmailAddress?.emailAddress || ''}</p>
          </div>
          <div className="grid gap-2">
            <button type="button" onClick={() => navigate('/signup')} className="primary-button bg-ink text-xs">
              <Store size={14} /> Create Studio
            </button>
            <button
              type="button"
              onClick={() => navigate('/my-bookings')}
              className="secondary-button text-xs"
            >
              <Ticket size={14} /> My Bookings
            </button>
            <button
              type="button"
              onClick={() => void logout()}
              className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl border border-stone-200 text-xs font-medium text-stone-600 hover:bg-stone-50"
            >
              <LogOut size={13} /> Sign out
            </button>
          </div>
        </div>
      </main>
    );
  }

  async function assignBookingStaff(bookingId: string, staffMemberId: string) {
    setError('');
    try {
      const res = await adminFetch(`/api/admin/bookings/${encodeURIComponent(bookingId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'assign_staff', staffMemberId }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error || 'Could not assign staff.');
      setNotice('Specialist updated!');
      broadcastLiveChange();
      await load({ silent: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Staff update failed.');
    }
  }

  async function mutateBooking(id: string, action: BookingMutationAction) {
    setError('');
    try {
      const res = await adminFetch(`/api/admin/bookings/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error || 'Could not update booking.');
      const msg =
        action === 'complete'
          ? 'Completed & slot freed'
          : action === 'cancel'
            ? 'Cancelled (kept 48h)'
            : action === 'reactivate'
              ? 'Booking reactivated'
              : action === 'delete'
                ? 'Deleted'
                : 'Booking updated';
      setNotice(msg);
      broadcastLiveChange();
      await load({ silent: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Update failed.');
    }
  }

  async function resumeDmHandoff(threadId: string) {
    setError('');
    try {
      const res = await adminFetch(`/api/admin/dm-handoffs/${encodeURIComponent(threadId)}/resume`, {
        method: 'POST',
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error || 'Could not resume AI replies.');
      setDmHandoffs((cur) => cur.filter((h) => h.id !== threadId));
      setNotice('AI resumed');
      broadcastLiveChange();
      await load({ silent: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Resume failed.');
    }
  }

  async function sendDmHandoffReply(
    threadId: string,
    message: string,
  ): Promise<{ ok: boolean; error?: string; thread?: DmHandoffThread }> {
    try {
      const res = await adminFetch(`/api/admin/dm-handoffs/${encodeURIComponent(threadId)}/reply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        thread?: DmHandoffThread;
      };
      if (!res.ok) {
        return {
          ok: false,
          error: data.error || `Failed to send DM (${res.status}).`,
        };
      }
      if (data.thread) {
        setDmHandoffs((cur) => cur.map((h) => (h.id === threadId ? data.thread! : h)));
      }
      broadcastLiveChange();
      void load({ silent: true });
      return { ok: true, thread: data.thread };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Network error.',
      };
    }
  }

  async function createManualBooking(input: ManualBookingInput): Promise<ManualBookingResult> {
    try {
      const res = await adminFetch('/api/admin/bookings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        conflict?: boolean;
        conflicts?: ManualBookingConflict[];
        booking?: Booking;
        checkInUrl?: string;
        dmNotification?: ManualBookingResult['dmNotification'];
      };
      if (!res.ok) {
        return {
          ok: false,
          error: data.error || `Could not create booking (${res.status}).`,
          conflict: Boolean(data.conflict),
          conflicts: data.conflicts ?? [],
        };
      }
      if (data.dmNotification?.sent) {
        const chName = data.dmNotification.platform === 'whatsapp' ? 'WhatsApp' : 'Instagram';
        setNotice(
          data.dmNotification.kind === 'qr_confirmed'
            ? `Booking added & QR Pass sent on ${chName}!`
            : `Booking added & confirmation notice sent on ${chName}!`,
        );
      } else {
        setNotice('Booking added!');
      }
      broadcastLiveChange();
      await load({ silent: true });
      return {
        ok: true,
        booking: data.booking,
        checkInUrl: data.checkInUrl || '',
        dmNotification: data.dmNotification,
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Network error.',
      };
    }
  }

  const redeemQrToken = useCallback(
    async (token: string): Promise<{ ok: boolean; booking?: Booking; error?: string }> => {
      setError('');
      try {
        const res = await adminFetch('/api/admin/check-in', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token }),
        });
        const data = (await res.json().catch(() => ({}))) as { error?: string; booking?: Booking };
        if (!res.ok) {
          const msg = data.error || 'Check-in failed.';
          setError(msg);
          return { ok: false, booking: data.booking, error: msg };
        }
        setNotice(`Checked in ${data.booking?.clientName || 'client'}`);
        broadcastLiveChange();
        await load({ silent: true });
        return { ok: true, booking: data.booking };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Check-in failed.';
        setError(msg);
        return { ok: false, error: msg };
      }
    },
    [adminFetch, load],
  );

  const publicUrl = `${window.location.origin}/${provider.slug}`;
  const isPro = isProviderProActive(provider);
  const canSchedule = can('view_schedule') || can('manage_bookings');
  const canAnalytics = can('manage_settings');

  const navButtonClass = (active: boolean) =>
    `flex w-full items-center justify-between gap-2.5 rounded-xl px-3 py-2.5 text-sm font-semibold transition ${
      active ? 'bg-ink text-white shadow-sm' : 'text-stone-600 hover:bg-stone-100 hover:text-ink'
    }`;

  return (
    <div className="min-h-screen bg-paper text-ink lg:flex">
      {/* DESKTOP LEFT SIDEBAR */}
      <aside className="hidden lg:sticky lg:top-0 lg:z-40 lg:flex lg:h-screen lg:w-60 lg:shrink-0 lg:flex-col lg:justify-between lg:border-e lg:border-stone-200 lg:bg-white lg:p-4">
        <div className="space-y-5 overflow-y-auto">
          {/* Brand Block */}
          <div className="space-y-3">
            <div className="flex items-center gap-2.5 px-1">
              <span
                className="grid h-10 w-10 shrink-0 place-items-center overflow-hidden rounded-xl font-display text-lg text-white shadow-sm"
                style={{ backgroundColor: provider.accentColor || '#8b5e68' }}
              >
                {provider.logoUrl ? (
                  <img src={provider.logoUrl} alt={provider.name} className="h-full w-full object-cover" />
                ) : (
                  provider.name.charAt(0).toUpperCase()
                )}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <h1 className="truncate font-display text-base font-medium leading-tight text-ink">
                    {provider.name}
                  </h1>
                  {isPro && (
                    <button
                      type="button"
                      onClick={() => navigate('/admin/upgrade')}
                      title="Manage Zahya Pro"
                      className="shrink-0 rounded border border-stone-200 bg-stone-100 px-1.5 py-0.5 text-[9.5px] font-semibold uppercase tracking-wider text-stone-600 hover:text-ink"
                    >
                      Pro
                    </button>
                  )}
                </div>
                <p className="truncate text-[11px] text-stone-400">
                  {access && !access.isOwner ? access.roleName : email}
                </p>
              </div>
            </div>

            {can('manage_settings') && !isPro && (
              <button
                type="button"
                onClick={() => navigate('/admin/upgrade')}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-stone-200 bg-stone-50 px-3 py-1.5 text-[11px] font-semibold text-ink transition hover:bg-stone-100"
              >
                <Crown size={12} className="text-stone-500" />
                Upgrade to Pro
              </button>
            )}
          </div>

          {/* Primary Nav */}
          <nav className="space-y-1" aria-label="Admin navigation">
            {canSchedule && (
              <button type="button" onClick={() => switchAdminTab('bookings')} className={navButtonClass(tab === 'bookings')}>
                <span className="flex items-center gap-2.5">
                  <CalendarDays size={17} /> Schedule
                </span>
                {pendingReviewCount > 0 && (
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${
                      tab === 'bookings' ? 'bg-white/20 text-white' : 'bg-stone-100 text-stone-700'
                    }`}
                  >
                    {pendingReviewCount}
                  </span>
                )}
              </button>
            )}

            {catalogTabs.length > 0 && (
              <button
                type="button"
                onClick={() => switchAdminTab(isCatalogTab ? tab : catalogTabs[0].id)}
                className={navButtonClass(isCatalogTab)}
              >
                <span className="flex items-center gap-2.5">
                  <Scissors size={17} /> Catalog
                </span>
              </button>
            )}

            <button type="button" onClick={() => switchAdminTab('reviews')} className={navButtonClass(tab === 'reviews')}>
              <span className="flex items-center gap-2.5">
                <Star size={17} /> Reviews
              </span>
            </button>

            {moreTabs.length > 0 && (
              <div className="my-3 border-t border-stone-100 pt-3 space-y-1">
                {moreTabs.map(({ id, label, Icon }) => (
                  <button key={id} type="button" onClick={() => switchAdminTab(id)} className={navButtonClass(tab === id)}>
                    <span className="flex items-center gap-2.5">
                      <Icon size={17} /> {label}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </nav>
        </div>

        {/* Sidebar Footer */}
        <div className="space-y-2 border-t border-stone-100 pt-3">
          {isSuperadmin && (
            <button
              type="button"
              onClick={() => navigate('/superadmin')}
              className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-stone-200 bg-stone-50 px-3 py-2 text-xs font-medium text-stone-700 hover:bg-stone-100 hover:text-ink"
            >
              <ShieldCheck size={14} /> Superadmin
            </button>
          )}
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(publicUrl);
                setCopiedLink(true);
                setTimeout(() => setCopiedLink(false), 1800);
              }}
              className="inline-flex h-9 items-center justify-center gap-1 rounded-xl border border-stone-200 bg-stone-50 text-xs font-semibold text-ink hover:bg-stone-100"
            >
              {copiedLink ? <Check size={13} className="text-emerald-600" /> : <Copy size={13} />}
              {copiedLink ? 'Copied' : 'Link'}
            </button>
            <a
              href={`/${provider.slug}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-9 items-center justify-center gap-1 rounded-xl bg-ink text-xs font-semibold text-white hover:bg-stone-800"
            >
              Store <ExternalLink size={12} />
            </a>
          </div>
          <div className="flex items-center gap-2 border-t border-stone-100 pt-2">
            <div className="min-w-0 flex-1">
              <ScopedUserMenu
                placement="top-start"
                fullWidth
                fallbackEmail={email}
                onSignedOut={() => navigate('/admin/login')}
              />
            </div>
            <ThemeButton />
          </div>
        </div>
      </aside>

      {/* MAIN CONTENT AREA */}
      <div className="min-w-0 flex-1 pb-[calc(5rem+env(safe-area-inset-bottom))] lg:pb-12">
        {/* MOBILE TOP BAR */}
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-2 border-b border-stone-200/80 bg-white/95 px-3.5 backdrop-blur-xl lg:hidden">
          <div className="flex min-w-0 items-center gap-2">
            <span
              className="grid h-8 w-8 shrink-0 place-items-center overflow-hidden rounded-lg font-display text-sm text-white"
              style={{ backgroundColor: provider.accentColor || '#8b5e68' }}
            >
              {provider.logoUrl ? (
                <img src={provider.logoUrl} alt={provider.name} className="h-full w-full object-cover" />
              ) : (
                provider.name.charAt(0).toUpperCase()
              )}
            </span>
            <span className="truncate font-display text-base font-medium">{provider.name}</span>
            {can('manage_settings') && (
              <button
                type="button"
                onClick={() => navigate('/admin/upgrade')}
                aria-label="Pro Plan"
                className="hidden min-[420px]:inline-flex h-5 shrink-0 items-center gap-1 rounded border border-stone-200 bg-stone-100 px-1.5 text-[9.5px] font-semibold uppercase tracking-wider text-stone-600"
              >
                {isPro ? 'Pro' : 'Free'}
              </button>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <a
              href={`/${provider.slug}`}
              target="_blank"
              rel="noreferrer"
              aria-label="View store"
              className="grid h-9 w-9 place-items-center rounded-xl bg-ink text-white"
            >
              <ExternalLink size={15} />
            </a>
            <ThemeButton />
            <ScopedUserMenu
              fallbackEmail={email}
              onSignedOut={() => navigate('/admin/login')}
            />
          </div>
        </header>

        <main className="mx-auto max-w-6xl space-y-5 px-3.5 pt-4 sm:px-6 lg:px-8 lg:pt-6">
          {allAllowedTabIds.length === 0 && (
            <div className="surface-card p-8 text-center text-sm text-stone-600">
              No tabs enabled for {access?.roleName || 'your role'}.
            </div>
          )}

          {/* UNIFIED CATALOG SWITCHER */}
          {isCatalogTab && catalogTabs.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="inline-flex w-full rounded-2xl border border-stone-200 bg-white p-1 sm:w-auto">
                {catalogTabs.map(({ id, label, count, Icon }) => {
                  const active = tab === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => switchAdminTab(id)}
                      className={`flex flex-1 items-center justify-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold transition sm:flex-initial ${
                        active ? 'bg-ink text-white shadow-sm' : 'text-stone-600 hover:text-ink'
                      }`}
                    >
                      <Icon size={14} />
                      <span>{label}</span>
                      <span className={`rounded-full px-1.5 py-0.5 text-[10px] ${active ? 'bg-white/20 text-white' : 'bg-stone-100 text-stone-600'}`}>
                        {count}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* MOBILE "MORE" SUB-SWITCHER */}
          {isMoreTab && (
            <div className="space-y-2 lg:hidden">
              <div className="no-scrollbar flex gap-2 overflow-x-auto pb-0.5">
                {moreTabs.map(({ id, label, Icon }) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => switchAdminTab(id)}
                    className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-2 text-xs font-semibold transition ${
                      tab === id ? 'border-ink bg-ink text-white' : 'border-stone-200 bg-white text-stone-700'
                    }`}
                  >
                    <Icon size={13} /> {label}
                  </button>
                ))}
                {can('manage_settings') && (
                  <button
                    type="button"
                    onClick={() => navigate('/admin/upgrade')}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs font-medium text-stone-700"
                  >
                    <Crown size={12} className="text-stone-500" /> {isPro ? 'Zahya Pro' : 'Upgrade Pro'}
                  </button>
                )}
                {isSuperadmin && (
                  <button
                    type="button"
                    onClick={() => navigate('/superadmin')}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs font-medium text-stone-700"
                  >
                    <ShieldCheck size={13} /> Superadmin
                  </button>
                )}
                <button
                  type="button"
                  onClick={(e) => {
                    void navigator.clipboard.writeText(publicUrl);
                    triggerParticleBurst(e.currentTarget, { color: '#10b981' });
                    setCopiedLink(true);
                    setTimeout(() => setCopiedLink(false), 1800);
                  }}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-stone-200 bg-white px-3.5 py-2 text-xs font-semibold text-ink"
                >
                  {copiedLink ? <Check size={13} className="text-emerald-600" /> : <Copy size={13} />}
                  {copiedLink ? 'Copied' : 'Copy link'}
                </button>
                <button
                  type="button"
                  onClick={() => void logout()}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-stone-200 bg-white px-3.5 py-2 text-xs font-semibold text-stone-600"
                >
                  <LogOut size={13} /> Sign out
                </button>
              </div>
            </div>
          )}

          {tab === 'bookings' && canSchedule && (
            <AdminScheduleCalendar
              provider={provider}
              bookings={bookings}
              services={[...offers, ...services]}
              staffMembers={team}
              dmHandoffs={dmHandoffs}
              canManageBookings={can('manage_bookings')}
              syncStatus={{ syncing, lastSyncedAt }}
              onManualRefresh={() => void load({ silent: true })}
              onMutateBooking={mutateBooking}
              onCreateManualBooking={createManualBooking}
              onAssignStaff={assignBookingStaff}
              onResumeDmHandoff={resumeDmHandoff}
              onSendDmHandoffReply={sendDmHandoffReply}
              onRedeemQr={redeemQrToken}
              externalManualPrefill={externalManualPrefill}
              onConsumeExternalManualPrefill={() => setExternalManualPrefill(null)}
              onOpenCrmInbox={() => {
                setCrmSubTab('inbox');
                switchAdminTab('crm');
              }}
            />
          )}

          {tab === 'reviews' && <AdminReviewsTab adminFetch={adminFetch} />}

          {tab === 'crm' && (
            <AdminCrmTab
              provider={provider}
              services={services}
              offers={offers}
              teamMembers={team}
              canManageSettings={can('manage_settings')}
              canManageBookings={can('manage_bookings')}
              syncPulseKey={syncPulseKey}
              initialSubTab={crmSubTab}
              initialPlatform={crmPlatform}
              igCallback={igCallback}
              waCallback={waCallback}
              igSyncQuery={igSyncQuery}
              igRuleDraft={igRuleDraft}
              onClearIgRuleDraft={() => setIgRuleDraft(null)}
              onOpenUpgrade={(feature) =>
                navigate(feature ? `/admin/upgrade?feature=${encodeURIComponent(feature)}` : '/admin/upgrade')
              }
              adminFetch={adminFetch}
              onMutateBooking={mutateBooking}
              onCreateManualBooking={createManualBooking}
              onBookFromCrm={(prefill) => {
                setExternalManualPrefill({ ...prefill, nonce: Date.now() });
                switchAdminTab('bookings');
              }}
              onSaved={async (msg) => {
                setIgCallback(false);
                setWaCallback(false);
                setNotice(msg);
                broadcastLiveChange();
                await load({ silent: true });
              }}
              onError={setError}
              onNeedsHumanCountChange={setCrmNeedsHumanCount}
            />
          )}

          {tab === 'analytics' && canAnalytics && (
            <AdminAnalyticsTab
              provider={provider}
              isPro={isPro}
              adminFetch={adminFetch}
              onOpenUpgrade={() => navigate('/admin/upgrade?feature=analytics')}
              onSaved={async (msg) => {
                setNotice(msg);
                broadcastLiveChange();
                await load({ silent: true });
              }}
              onError={setError}
            />
          )}

          {tab === 'services' && can('manage_services') && (
            <ServicesTab
              provider={provider}
              services={services}
              staffMembers={team.filter((m) => m.isStaff && m.isActive)}
              adminFetch={adminFetch}
              uploadMedia={uploadMediaFile}
              onSaved={async (msg) => {
                setNotice(msg);
                broadcastLiveChange();
                await load({ silent: true });
              }}
              onError={setError}
            />
          )}

          {tab === 'offers' && can('manage_services') && (
            <AdminOffersTab
              provider={provider}
              offers={offers}
              services={services}
              staffMembers={team.filter((m) => m.isStaff && m.isActive)}
              adminFetch={adminFetch}
              uploadMedia={uploadMediaFile}
              onSaved={async (msg) => {
                setNotice(msg);
                broadcastLiveChange();
                await load({ silent: true });
              }}
              onError={setError}
              onLaunchIgPromo={(offer, triggerType) => {
                setIgRuleDraft({ offer, triggerType, nonce: Date.now() });
                setCrmSubTab('automation');
                setCrmPlatform('instagram');
                switchAdminTab('crm');
              }}
            />
          )}

          {tab === 'portfolio' && can('manage_portfolio') && (
            <PortfolioTab
              provider={provider}
              services={[...services, ...offers]}
              portfolio={portfolio}
              adminFetch={adminFetch}
              uploadMedia={uploadMediaFile}
              onSaved={async (msg) => {
                setNotice(msg);
                broadcastLiveChange();
                await load({ silent: true });
              }}
              onError={setError}
            />
          )}

          {tab === 'team' && can('manage_team') && (
            <AdminTeamTab
              storeName={provider.name}
              branches={provider.branches ?? []}
              roles={roles}
              team={team}
              adminFetch={adminFetch}
              uploadMedia={uploadMediaFile}
              onSaved={async (msg) => {
                setNotice(msg);
                broadcastLiveChange();
                await load({ silent: true });
              }}
              onError={setError}
            />
          )}

          {tab === 'ai' && can('manage_settings') && (
            <AiConnectPanel
              storeName={provider.name}
              mcpUrl={
                window.location.hostname === 'zahya.tech'
                  ? 'https://www.zahya.tech/mcp'
                  : `${window.location.origin}/mcp`
              }
            />
          )}

          {tab === 'settings' && can('manage_settings') && (
            <SettingsTab
              provider={provider}
              adminFetch={adminFetch}
              uploadMedia={uploadMediaFile}
              onSaved={async (msg) => {
                setNotice(msg);
                broadcastLiveChange();
                await load({ silent: true });
              }}
              onError={setError}
            />
          )}
        </main>
      </div>

      {/* MOBILE BOTTOM TAB BAR */}
      <nav
        aria-label="Mobile admin navigation"
        className="fixed inset-x-0 bottom-0 z-40 border-t border-stone-200 bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-xl lg:hidden"
      >
        <div className="mx-auto flex h-16 max-w-md items-center justify-around px-1">
          {canSchedule && (
            <button
              type="button"
              onClick={() => switchAdminTab('bookings')}
              className={`relative flex flex-1 flex-col items-center justify-center gap-0.5 py-1 text-[10px] font-semibold transition ${
                tab === 'bookings' ? 'text-ink' : 'text-stone-400'
              }`}
            >
              <CalendarDays size={20} strokeWidth={tab === 'bookings' ? 2.4 : 1.8} />
              <span>Schedule</span>
              {pendingReviewCount > 0 && (
                <span className="absolute top-1 end-[28%] h-2 w-2 rounded-full bg-amber-500 ring-2 ring-white" />
              )}
            </button>
          )}

          {catalogTabs.length > 0 && (
            <button
              type="button"
              onClick={() => switchAdminTab(isCatalogTab ? tab : catalogTabs[0].id)}
              className={`flex flex-1 flex-col items-center justify-center gap-0.5 py-1 text-[10px] font-semibold transition ${
                isCatalogTab ? 'text-ink' : 'text-stone-400'
              }`}
            >
              <Scissors size={20} strokeWidth={isCatalogTab ? 2.4 : 1.8} />
              <span>Catalog</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => switchAdminTab('reviews')}
            className={`flex flex-1 flex-col items-center justify-center gap-0.5 py-1 text-[10px] font-semibold transition ${
              tab === 'reviews' ? 'text-ink' : 'text-stone-400'
            }`}
          >
            <Star size={20} strokeWidth={tab === 'reviews' ? 2.4 : 1.8} />
            <span>Reviews</span>
          </button>

          {moreTabs.length > 0 && (
            <button
              type="button"
              onClick={() => switchAdminTab(isMoreTab ? tab : moreTabs[moreTabs.length - 1].id)}
              className={`flex flex-1 flex-col items-center justify-center gap-0.5 py-1 text-[10px] font-semibold transition ${
                isMoreTab ? 'text-ink' : 'text-stone-400'
              }`}
            >
              <MoreHorizontal size={20} strokeWidth={isMoreTab ? 2.4 : 1.8} />
              <span>More</span>
            </button>
          )}
        </div>
      </nav>

      {/* TOASTS */}
      {(notice || error) && (
        <div className="fixed bottom-20 end-4 z-50 flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2 lg:bottom-5 lg:end-5">
          {error && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-2xl border border-rose-300 bg-rose-50 px-4 py-3 text-xs font-semibold text-rose-950 shadow-lg"
            >
              <span className="flex-1">{error}</span>
              <button type="button" onClick={() => setError('')} aria-label="Dismiss error">
                <X size={14} />
              </button>
            </div>
          )}
          {notice && (
            <div
              role="status"
              className="flex items-start gap-2.5 rounded-2xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-xs font-semibold text-emerald-950 shadow-lg"
            >
              <Check size={15} className="mt-0.5 shrink-0 text-emerald-700" />
              <span className="flex-1">{notice}</span>
              <button type="button" onClick={() => setNotice('')} aria-label="Dismiss notice">
                <X size={14} />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function ServicesTab({
  provider,
  services,
  staffMembers,
  adminFetch,
  uploadMedia,
  onSaved,
  onError,
}: {
  provider: Provider;
  services: Service[];
  staffMembers: StoreTeamMember[];
  adminFetch: AuthedFetcher;
  uploadMedia: (f: File) => Promise<string>;
  onSaved: (msg: string) => Promise<void>;
  onError: (msg: string) => void;
}) {
  const [editing, setEditing] = useState<Service | null>(null);
  const [showForm, setShowForm] = useState(false);

  const [title, setTitle] = useState('');
  const [category, setCategory] = useState(provider.serviceCategories[0] || 'General');
  const [durationMinutes, setDurationMinutes] = useState(60);
  const [bufferMinutes, setBufferMinutes] = useState(0);
  const [currencyMode, setCurrencyMode] = useState<CurrencyMode>(provider.currencyMode);
  const [servicePrices, setServicePrices] = useState<Record<string, number>>({});
  const [depositAmount, setDepositAmount] = useState(0);
  const [imageUrl, setImageUrl] = useState('');
  const [description, setDescription] = useState('');
  const [staffIds, setStaffIds] = useState<string[]>([]);
  const [branchIds, setBranchIds] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const descRef = useRef<HTMLTextAreaElement | null>(null);

  const activeServiceCurrencies = useMemo(() => parseCurrencyMode(currencyMode, ['EGP']), [currencyMode]);

  function openNew() {
    setEditing(null);
    setTitle('');
    setCategory(provider.serviceCategories[0] || 'General');
    setDurationMinutes(60);
    setBufferMinutes(0);
    setCurrencyMode(provider.currencyMode);
    setServicePrices({});
    setDepositAmount(0);
    setImageUrl('');
    setDescription('');
    setStaffIds([]);
    setBranchIds([]);
    setShowForm(true);
  }

  function openEdit(svc: Service) {
    setEditing(svc);
    setTitle(svc.title);
    setCategory(svc.category);
    setDurationMinutes(svc.durationMinutes);
    setBufferMinutes(svc.bufferMinutes);
    setCurrencyMode(svc.currencyMode);
    setServicePrices({
      ...(svc.prices ?? {}),
      ...(svc.priceEgp > 0 ? { EGP: svc.priceEgp } : {}),
      ...(svc.priceSdg > 0 ? { SDG: svc.priceSdg } : {}),
    });
    setDepositAmount(svc.depositAmount);
    setImageUrl(svc.imageUrl);
    setDescription(svc.description);
    setStaffIds(svc.staffIds ?? []);
    setBranchIds(svc.branchIds ?? []);
    setShowForm(true);
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (saving || uploading) return;
    setSaving(true);
    onError('');
    try {
      const pricesPayload: Record<string, number> = {};
      for (const code of activeServiceCurrencies) {
        pricesPayload[code] = Math.max(0, Number(servicePrices[code]) || 0);
      }
      const payload = {
        title,
        category,
        durationMinutes,
        bufferMinutes,
        currencyMode,
        prices: pricesPayload,
        priceEgp: pricesPayload.EGP ?? 0,
        priceSdg: pricesPayload.SDG ?? 0,
        depositAmount,
        imageUrl,
        description,
        staffIds: staffIds.filter((id) => staffMembers.some((s) => s.id === id)),
        branchIds,
      };
      const res = await adminFetch(
        editing ? `/api/admin/services/${encodeURIComponent(editing.id)}` : '/api/admin/services',
        {
          method: editing ? 'PATCH' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
      );
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error || 'Could not save service.');
      setShowForm(false);
      await onSaved('Service saved!');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setSaving(false);
    }
  }

  async function toggleActive(svc: Service) {
    await adminFetch(`/api/admin/services/${encodeURIComponent(svc.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isActive: !svc.isActive }),
    });
    await onSaved(svc.isActive ? 'Service paused' : 'Service active');
  }

  async function remove(svc: Service) {
    await adminFetch(`/api/admin/services/${encodeURIComponent(svc.id)}`, { method: 'DELETE' });
    await onSaved('Service deleted');
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-display text-2xl font-medium">Services</h2>
        <button type="button" onClick={openNew} className="primary-button min-h-10 bg-ink px-4 text-xs">
          <Plus size={15} /> Add Service
        </button>
      </div>

      {showForm && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 p-0 backdrop-blur-[2px] sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setShowForm(false)}
        >
          <form
            onSubmit={save}
            onClick={(e) => e.stopPropagation()}
            className="grid max-h-[92vh] w-full max-w-2xl gap-4 overflow-y-auto rounded-t-3xl border border-stone-200 bg-white p-5 shadow-2xl sm:grid-cols-2 sm:rounded-3xl sm:p-6"
          >
            <div className="flex items-center justify-between gap-3 border-b border-stone-100 pb-3 sm:col-span-2">
              <h3 className="font-display text-xl font-medium">
                {editing ? editing.title : 'New Service'}
              </h3>
              <button type="button" onClick={() => setShowForm(false)} className="icon-button h-9 w-9" aria-label="Close">
                <X size={16} />
              </button>
            </div>

            <div>
              <label className="field-label">Title</label>
              <input required value={title} onChange={(e) => setTitle(e.target.value)} className="field-input" />
            </div>
            <div>
              <label className="field-label">Category</label>
              <input required value={category} onChange={(e) => setCategory(e.target.value)} className="field-input" />
            </div>

            <div className="sm:col-span-2">
              <label className="field-label">Currencies</label>
              <CurrencyPicker
                value={currencyMode}
                onChange={setCurrencyMode}
                extraSuggestedCodes={parseCurrencyMode(provider.currencyMode)}
              />
            </div>

            {activeServiceCurrencies.map((code) => (
              <div key={code}>
                <label className="field-label">Price ({code})</label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={servicePrices[code] ?? 0}
                  onChange={(e) => {
                    const nextVal = Number(e.target.value) || 0;
                    setServicePrices((prev) => ({ ...prev, [code]: nextVal }));
                  }}
                  className="field-input"
                />
              </div>
            ))}

            <div>
              <label className="field-label">Duration (min)</label>
              <input
                type="number"
                min="15"
                value={durationMinutes}
                onChange={(e) => setDurationMinutes(Number(e.target.value) || 60)}
                className="field-input"
              />
            </div>
            <div>
              <label className="field-label">Deposit ({activeServiceCurrencies[0] || 'EGP'} · 0 = {provider.depositPercent}%)</label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={depositAmount}
                onChange={(e) => setDepositAmount(Number(e.target.value) || 0)}
                className="field-input"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="field-label">Description</label>
              <FloatingSelectionToolbar
                textareaRef={descRef}
                value={description}
                onChangeValue={setDescription}
              />
              <textarea
                ref={descRef}
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="field-input"
              />
            </div>

            {staffMembers.length > 0 && (
              <div className="space-y-2 sm:col-span-2">
                <div className="flex items-center justify-between gap-2">
                  <label className="field-label mb-0">Assigned Staff</label>
                  <button
                    type="button"
                    onClick={() => setStaffIds([])}
                    className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                      staffIds.length === 0 ? 'border-ink bg-ink text-white' : 'border-stone-200 bg-white text-stone-700'
                    }`}
                  >
                    All ({staffMembers.length})
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {staffMembers.map((member) => {
                    const selected = staffIds.includes(member.id);
                    return (
                      <button
                        key={member.id}
                        type="button"
                        onClick={() =>
                          setStaffIds((cur) =>
                            cur.includes(member.id) ? cur.filter((x) => x !== member.id) : [...cur, member.id],
                          )
                        }
                        className={`inline-flex items-center gap-1 rounded-full border px-3 py-1.5 text-xs font-semibold ${
                          selected ? 'border-ink bg-ink text-white' : 'border-stone-200 bg-white text-stone-700'
                        }`}
                      >
                        {selected && <Check size={12} />}
                        {member.displayName}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {(provider.branches?.length ?? 0) > 1 && (
              <BranchScopePicker
                branches={provider.branches ?? []}
                value={branchIds}
                onChange={setBranchIds}
                label="Available Branches"
              />
            )}

            <div className="sm:col-span-2 flex flex-wrap items-center gap-3">
              {imageUrl && (
                <img
                  src={imageUrl}
                  alt={title || 'Service'}
                  className="h-12 w-12 shrink-0 rounded-xl border border-stone-200 object-cover"
                />
              )}
              <label className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-xl border border-stone-200 px-3.5 text-xs font-semibold hover:bg-stone-50">
                <Upload size={13} />
                <span>{uploading ? 'Uploading…' : 'Upload Photo'}</span>
                <input
                  type="file"
                  accept="image/*"
                  className="sr-only"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    setUploading(true);
                    void uploadMedia(file)
                      .then(setImageUrl)
                      .catch((err: unknown) => onError(err instanceof Error ? err.message : 'Upload failed'))
                      .finally(() => setUploading(false));
                  }}
                />
              </label>
              <input
                value={imageUrl}
                onChange={(e) => setImageUrl(e.target.value)}
                placeholder="Image URL…"
                className="field-input flex-1 text-xs"
              />
            </div>

            <div className="flex gap-2 border-t border-stone-100 pt-3 sm:col-span-2">
              <button type="submit" disabled={saving || uploading} className="primary-button flex-1 bg-ink sm:flex-initial">
                {saving ? 'Saving…' : 'Save Service'}
              </button>
              <button type="button" onClick={() => setShowForm(false)} className="secondary-button">
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}

      {services.length === 0 ? (
        <div className="surface-card p-10 text-center space-y-3">
          <Scissors size={28} className="mx-auto text-stone-300" />
          <p className="text-sm font-semibold text-ink">No services yet</p>
          <button type="button" onClick={openNew} className="primary-button bg-ink text-xs">
            <Plus size={14} /> Add Service
          </button>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {services.map((svc) => (
            <article key={svc.id} className="surface-card flex flex-col justify-between overflow-hidden">
              <div>
                <div className="relative aspect-[16/10] w-full overflow-hidden bg-stone-100">
                  {svc.imageUrl ? (
                    <img src={svc.imageUrl} alt={svc.title} className="h-full w-full object-cover" />
                  ) : (
                    <div className="grid h-full place-items-center text-xs font-semibold uppercase tracking-wide text-stone-400">
                      {svc.category}
                    </div>
                  )}
                  <span
                    className={`absolute top-2.5 end-2.5 inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10px] font-bold backdrop-blur-sm ${
                      svc.isActive ? 'bg-emerald-600/90 text-white' : 'bg-stone-800/80 text-white'
                    }`}
                  >
                    {svc.isActive ? 'Active' : 'Paused'}
                  </span>
                </div>
                <div className="p-4">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-stone-400">{svc.category}</p>
                  <h3 className="mt-0.5 font-display text-lg font-medium text-ink">{svc.title}</h3>
                  <p className="mt-1 text-xs font-semibold text-stone-600 tabular-nums">
                    {formatDurationLabel(svc.durationMinutes)} ·{' '}
                    {getServicePriceLines(provider, svc)
                      .map((l) => formatCurrency(l.amount, l.currency))
                      .join(' / ')}
                  </p>
                </div>
              </div>
              <div className="flex gap-2 border-t border-stone-100 px-4 py-3">
                <button
                  type="button"
                  onClick={() => openEdit(svc)}
                  className="inline-flex h-9 flex-1 items-center justify-center gap-1 rounded-xl border border-stone-200 text-xs font-semibold hover:bg-stone-50"
                >
                  <Pencil size={12} /> Edit
                </button>
                <button
                  type="button"
                  onClick={() => void toggleActive(svc)}
                  className="h-9 rounded-xl border border-stone-200 px-3 text-xs font-semibold hover:bg-stone-50"
                >
                  {svc.isActive ? 'Pause' : 'Resume'}
                </button>
                <HoldToConfirmButton
                  compact
                  ariaLabel="Hold to delete service"
                  icon={<Trash2 size={14} />}
                  onConfirm={() => remove(svc)}
                />
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}

function PortfolioTab({
  provider,
  services,
  portfolio,
  adminFetch,
  uploadMedia,
  onSaved,
  onError,
}: {
  provider: Provider;
  services: Service[];
  portfolio: PortfolioItem[];
  adminFetch: AuthedFetcher;
  uploadMedia: (f: File) => Promise<string>;
  onSaved: (msg: string) => Promise<void>;
  onError: (msg: string) => void;
}) {
  const [showModal, setShowModal] = useState(false);
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState(provider.serviceCategories[0] || 'General');
  const [imageUrl, setImageUrl] = useState('');
  const [featured, setFeatured] = useState(false);
  const [linkedIds, setLinkedIds] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [editIds, setEditIds] = useState<string[]>([]);
  const [pickedPhotoIds, setPickedPhotoIds] = useState<string[]>([]);
  const [batchLinkOpen, setBatchLinkOpen] = useState(false);
  const [batchServiceIds, setBatchServiceIds] = useState<string[]>([]);

  const pickedPhotos = portfolio.filter((p) => pickedPhotoIds.includes(p.id));

  async function saveBatchLinks() {
    if (pickedPhotoIds.length === 0) return;
    await Promise.all(
      pickedPhotoIds.map((pid) =>
        adminFetch(`/api/admin/portfolio/${encodeURIComponent(pid)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ serviceIds: batchServiceIds }),
        }),
      ),
    );
    setPickedPhotoIds([]);
    setBatchLinkOpen(false);
    setBatchServiceIds([]);
    await onSaved(`Updated ${pickedPhotoIds.length} photos!`);
  }

  const selectedServiceObjs = linkedIds
    .map((id) => services.find((s) => s.id === id))
    .filter((s): s is Service => Boolean(s));

  async function addPhoto(e: FormEvent) {
    e.preventDefault();
    if (saving || uploading) return;
    setSaving(true);
    onError('');
    try {
      const res = await adminFetch('/api/admin/portfolio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, category, imageUrl, featured, serviceIds: linkedIds }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error || 'Could not add photo.');
      setTitle('');
      setImageUrl('');
      setFeatured(false);
      setLinkedIds([]);
      setShowModal(false);
      await onSaved('Photo added!');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setSaving(false);
    }
  }

  async function saveEditLinks(item: PortfolioItem) {
    const res = await adminFetch(`/api/admin/portfolio/${encodeURIComponent(item.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ serviceIds: editIds }),
    });
    if (res.ok) {
      setEditId(null);
      await onSaved('Links updated!');
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-display text-2xl font-medium">Lookbook</h2>
        <button type="button" onClick={() => setShowModal(true)} className="primary-button min-h-10 bg-ink px-4 text-xs">
          <Plus size={15} /> Add Photo
        </button>
      </div>

      {showModal && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 p-0 backdrop-blur-[2px] sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setShowModal(false)}
        >
          <form
            onSubmit={addPhoto}
            onClick={(e) => e.stopPropagation()}
            className="grid max-h-[92vh] w-full max-w-lg gap-4 overflow-y-auto rounded-t-3xl border border-stone-200 bg-white p-5 shadow-2xl sm:rounded-3xl sm:p-6"
          >
            <div className="flex items-center justify-between border-b border-stone-100 pb-3">
              <h3 className="font-display text-xl font-medium">Add Photo</h3>
              <button type="button" onClick={() => setShowModal(false)} className="icon-button h-9 w-9" aria-label="Close">
                <X size={16} />
              </button>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="field-label">Title</label>
                <input required value={title} onChange={(e) => setTitle(e.target.value)} className="field-input" />
              </div>
              <div>
                <label className="field-label">Category</label>
                <input required value={category} onChange={(e) => setCategory(e.target.value)} className="field-input" />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              {imageUrl && (
                <img src={imageUrl} alt={title || 'Preview'} className="h-14 w-14 shrink-0 rounded-xl border border-stone-200 object-cover" />
              )}
              <label className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-xl bg-ink px-4 text-xs font-semibold text-white">
                <Upload size={13} />
                <span>{uploading ? 'Uploading…' : 'Upload'}</span>
                <input
                  type="file"
                  accept="image/*"
                  className="sr-only"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    setUploading(true);
                    void uploadMedia(file)
                      .then(setImageUrl)
                      .catch((err: unknown) => onError(err instanceof Error ? err.message : 'Upload failed'))
                      .finally(() => setUploading(false));
                  }}
                />
              </label>
              <input
                required
                value={imageUrl}
                onChange={(e) => setImageUrl(e.target.value)}
                placeholder="Image URL…"
                className="field-input flex-1 text-xs"
              />
            </div>

            {services.length > 0 && (
              <div className="space-y-2">
                <p className="flex items-center gap-1.5 text-xs font-semibold text-stone-700">
                  <Link2 size={13} className="text-emerald-700" /> Tap-to-book services
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {services.map((s) => {
                    const on = linkedIds.includes(s.id);
                    return (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() =>
                          setLinkedIds((cur) => (cur.includes(s.id) ? cur.filter((x) => x !== s.id) : [...cur, s.id]))
                        }
                        className={`rounded-full border px-3 py-1 text-xs font-semibold ${
                          on ? 'border-ink bg-ink text-white' : 'border-stone-200 bg-white text-stone-700'
                        }`}
                      >
                        {on && <Check size={11} className="inline me-1" />}
                        {s.title}
                      </button>
                    );
                  })}
                </div>
                {hasDisjointPortfolioCurrencies(provider, selectedServiceObjs) && (
                  <p className="text-[11px] font-semibold text-amber-800">Mixed currencies selected</p>
                )}
              </div>
            )}

            <ToggleSwitch checked={featured} onChange={setFeatured} label="Feature first" />

            <div className="flex gap-2 border-t border-stone-100 pt-3">
              <button type="submit" disabled={saving || uploading} className="primary-button flex-1 bg-ink">
                {saving ? 'Adding…' : 'Save Photo'}
              </button>
              <button type="button" onClick={() => setShowModal(false)} className="secondary-button">
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}

      {portfolio.length === 0 ? (
        <div className="surface-card p-10 text-center space-y-3">
          <Images size={28} className="mx-auto text-stone-300" />
          <p className="text-sm font-semibold text-ink">No photos yet</p>
          <button type="button" onClick={() => setShowModal(true)} className="primary-button bg-ink text-xs">
            <Plus size={14} /> Add Photo
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3">
          {portfolio.map((item) => {
            const linked = resolvePortfolioLinkedServices(item, services, true);
            return (
              <article key={item.id} className="surface-card overflow-hidden">
                <div className="relative aspect-square w-full overflow-hidden bg-stone-100">
                  <img src={item.imageUrl} alt={item.title} className="h-full w-full object-cover" />
                  <button
                    type="button"
                    aria-label={pickedPhotoIds.includes(item.id) ? 'Unselect photo' : 'Select photo'}
                    onClick={() =>
                      setPickedPhotoIds((cur) =>
                        cur.includes(item.id) ? cur.filter((x) => x !== item.id) : [...cur, item.id],
                      )
                    }
                    className={`absolute top-2.5 start-2.5 grid h-7 w-7 place-items-center rounded-full border-2 transition ${
                      pickedPhotoIds.includes(item.id)
                        ? 'border-white bg-ink text-white shadow-md scale-105'
                        : 'border-white/80 bg-black/35 text-transparent hover:bg-black/55'
                    }`}
                  >
                    <Check size={13} strokeWidth={3} />
                  </button>
                  <button
                    type="button"
                    aria-label="Toggle featured"
                    onClick={async () => {
                      await adminFetch(`/api/admin/portfolio/${encodeURIComponent(item.id)}`, {
                        method: 'PATCH',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ featured: !item.featured }),
                      });
                      await onSaved('Updated!');
                    }}
                    className={`absolute top-2.5 end-2.5 grid h-8 w-8 place-items-center rounded-full backdrop-blur-sm transition ${
                      item.featured ? 'bg-amber-400 text-amber-950' : 'bg-black/45 text-white hover:bg-black/65'
                    }`}
                  >
                    <Star size={14} fill={item.featured ? 'currentColor' : 'none'} />
                  </button>
                </div>
                <div className="space-y-2.5 p-3 sm:p-4">
                  <div>
                    <p className="truncate font-display text-base font-medium text-ink">{item.title}</p>
                    <p className="truncate text-[11px] text-stone-400">{item.category}</p>
                  </div>
                  {linked.length > 0 && (
                    <p className="inline-flex max-w-full items-center gap-1 truncate rounded-md border border-stone-200 bg-stone-50 px-2 py-0.5 text-[10px] font-medium text-stone-600">
                      <Link2 size={10} className="shrink-0" />
                      <span className="truncate">{linked.map((s) => s.title).join(' + ')}</span>
                    </p>
                  )}
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setEditId(editId === item.id ? null : item.id);
                        setEditIds(parsePortfolioServiceIds(item));
                      }}
                      className="h-8 flex-1 rounded-xl border border-stone-200 text-[11px] font-semibold hover:bg-stone-50"
                    >
                      <Link2 size={11} className="inline me-1" /> Link
                    </button>
                    <HoldToConfirmButton
                      compact
                      ariaLabel="Hold to delete photo"
                      icon={<Trash2 size={13} />}
                      className="h-8 min-w-[32px] px-2"
                      onConfirm={async () => {
                        await adminFetch(`/api/admin/portfolio/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
                        setPickedPhotoIds((cur) => cur.filter((x) => x !== item.id));
                        await onSaved('Deleted');
                      }}
                    />
                  </div>

                  {editId === item.id && (
                    <div className="space-y-2 border-t border-stone-100 pt-2.5">
                      <div className="flex flex-wrap gap-1">
                        {services.map((s) => {
                          const on = editIds.includes(s.id);
                          return (
                            <button
                              key={s.id}
                              type="button"
                              onClick={() =>
                                setEditIds((cur) => (cur.includes(s.id) ? cur.filter((x) => x !== s.id) : [...cur, s.id]))
                              }
                              className={`rounded-full border px-2.5 py-0.5 text-[10px] font-semibold ${
                                on ? 'border-ink bg-ink text-white' : 'border-stone-200 bg-stone-50'
                              }`}
                            >
                              {s.title}
                            </button>
                          );
                        })}
                      </div>
                      <button
                        type="button"
                        onClick={() => void saveEditLinks(item)}
                        className="w-full rounded-xl bg-ink py-1.5 text-[11px] font-semibold text-white"
                      >
                        Save
                      </button>
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* 10 Multi-Selection Stacking Batch Bar */}
      {pickedPhotos.length > 0 && (
        <div className="zahya-empty-rise fixed inset-x-3 bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-40 mx-auto max-w-md rounded-2xl bg-ink px-3.5 py-2.5 text-white shadow-2xl lg:bottom-6">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <StackedSelectionDeck
                items={pickedPhotos.map((p) => ({
                  id: p.id,
                  title: p.title,
                  imageUrl: p.imageUrl,
                }))}
              />
              <span className="text-xs font-semibold">
                {pickedPhotos.length} selected
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => setBatchLinkOpen((v) => !v)}
                className="inline-flex h-8 items-center gap-1 rounded-xl bg-white px-3 text-[11px] font-semibold text-ink hover:bg-stone-100"
              >
                <Link2 size={12} /> Link
              </button>
              <button
                type="button"
                onClick={() => {
                  setPickedPhotoIds([]);
                  setBatchLinkOpen(false);
                }}
                aria-label="Clear selection"
                className="grid h-8 w-8 place-items-center rounded-xl bg-white/15 text-white hover:bg-white/25"
              >
                <X size={14} />
              </button>
            </div>
          </div>
          {batchLinkOpen && (
            <div className="mt-2.5 space-y-2 border-t border-white/15 pt-2.5">
              <div className="flex flex-wrap gap-1.5">
                {services.map((s) => {
                  const on = batchServiceIds.includes(s.id);
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() =>
                        setBatchServiceIds((cur) =>
                          cur.includes(s.id) ? cur.filter((x) => x !== s.id) : [...cur, s.id],
                        )
                      }
                      className={`rounded-full border px-2.5 py-0.5 text-[10px] font-semibold ${
                        on ? 'border-white bg-white text-ink' : 'border-white/30 bg-white/10 text-white'
                      }`}
                    >
                      {s.title}
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                onClick={(e) => {
                  triggerParticleBurst(e.currentTarget, { color: '#10b981' });
                  void saveBatchLinks();
                }}
                className="w-full rounded-xl bg-emerald-500 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-600"
              >
                Apply to {pickedPhotos.length} photos
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

type SettingsSection = 'brand' | 'hours' | 'payments' | 'tracking';

function SettingsTab({
  provider,
  adminFetch,
  uploadMedia,
  onSaved,
  onError,
}: {
  provider: Provider;
  adminFetch: AuthedFetcher;
  uploadMedia: (f: File) => Promise<string>;
  onSaved: (msg: string) => Promise<void>;
  onError: (msg: string) => void;
}) {
  const [section, setSection] = useState<SettingsSection>('brand');
  const [name, setName] = useState(provider.name);
  const [tagline, setTagline] = useState(provider.tagline);
  const [logoUrl, setLogoUrl] = useState(provider.logoUrl);
  const [accentColor, setAccentColor] = useState(provider.accentColor);
  const [studioAddress, setStudioAddress] = useState(provider.studioAddress);
  const [studioMapsUrl, setStudioMapsUrl] = useState(provider.studioMapsUrl);
  const [branches, setBranches] = useState<StoreBranch[]>(() => provider.branches ?? []);
  const [whatsappNumber, setWhatsappNumber] = useState(provider.whatsappNumber);
  const [instagramHandle, setInstagramHandle] = useState(provider.instagramHandle);
  const [metaPixelId, setMetaPixelId] = useState(provider.metaPixelId || '');
  const [instapayHandle, setInstapayHandle] = useState(provider.instapayHandle);
  const [vodafoneCashNumber, setVodafoneCashNumber] = useState(provider.vodafoneCashNumber);
  const [bankakAccount, setBankakAccount] = useState(provider.bankakAccount);
  const [currencyMode, setCurrencyMode] = useState<CurrencyMode>(provider.currencyMode);
  const [depositPercent, setDepositPercent] = useState(provider.depositPercent);
  const [requireDepositReceipt, setRequireDepositReceipt] = useState(Boolean(provider.requireDepositReceipt));
  const [offersHomeService, setOffersHomeService] = useState(provider.offersHomeService);
  const [openHour, setOpenHour] = useState(provider.openHour);
  const [closeHour, setCloseHour] = useState(provider.closeHour);
  const [workingDays, setWorkingDays] = useState<string[]>(provider.workingDays);
  const [cancelRescueEnabled, setCancelRescueEnabled] = useState(provider.cancelRescueEnabled !== false);
  const [cancelRescueIncentive, setCancelRescueIncentive] = useState(provider.cancelRescueIncentive || '');
  const [copiedGreetingLang, setCopiedGreetingLang] = useState<'' | 'ar' | 'en'>('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setName(provider.name);
  }, [provider.id, provider.name, provider.slug]);

  const previewSlug =
    name.trim() === provider.name.trim() ? provider.slug : formatStoreSlugBase(name);

  const greetingSamples = buildStoreWhatsAppGreetingSamples(
    name || provider.name,
    `${window.location.origin}/${previewSlug}`,
  );

  async function save(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    onError('');
    try {
      const res = await adminFetch('/api/admin/provider', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          tagline,
          logoUrl,
          accentColor,
          studioAddress,
          studioMapsUrl,
          branches,
          whatsappNumber,
          instagramHandle,
          ...(isProviderProActive(provider) ? { metaPixelId } : {}),
          instapayHandle,
          vodafoneCashNumber,
          bankakAccount,
          currencyMode,
          depositPercent,
          requireDepositReceipt,
          offersHomeService,
          openHour,
          closeHour,
          workingDays,
          cancelRescueEnabled,
          cancelRescueIncentive,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error || 'Could not save settings.');
      await onSaved('Settings saved!');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-display text-2xl font-medium">Settings</h2>
        <button type="submit" disabled={saving} className="primary-button min-h-10 bg-ink px-5 text-xs">
          {saving ? 'Saving…' : 'Save Changes'}
        </button>
      </div>

      {/* Section Pill Switcher */}
      <div className="no-scrollbar flex gap-2 overflow-x-auto pb-0.5">
        {(
          [
            ['brand', 'Brand'],
            ['hours', 'Hours & Locations'],
            ['payments', 'Payments'],
            ['tracking', 'WhatsApp & Cancel Rescue'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setSection(id)}
            className={`shrink-0 rounded-full border px-4 py-2 text-xs font-semibold transition ${
              section === id ? 'border-ink bg-ink text-white' : 'border-stone-200 bg-white text-stone-600 hover:text-ink'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="surface-card p-5 sm:p-6">
        {section === 'brand' && (
          <div className="grid gap-5 sm:grid-cols-2">
            <div className="flex items-center gap-4 sm:col-span-2">
              <div
                className="grid h-16 w-16 shrink-0 place-items-center overflow-hidden rounded-2xl font-display text-2xl text-white"
                style={{ backgroundColor: accentColor || '#8b5e68' }}
              >
                {logoUrl ? <img src={logoUrl} alt={name} className="h-full w-full object-cover" /> : (name || 'Z').charAt(0).toUpperCase()}
              </div>
              <div className="flex flex-1 flex-wrap items-center gap-2">
                <label className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-xl border border-stone-200 bg-stone-50 px-3.5 text-xs font-semibold hover:bg-stone-100">
                  <Upload size={13} /> Upload Logo
                  <input
                    type="file"
                    accept="image/*"
                    className="sr-only"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      void uploadMedia(file).then(setLogoUrl).catch((err: unknown) => onError(err instanceof Error ? err.message : 'Upload failed'));
                    }}
                  />
                </label>
                <input value={logoUrl} onChange={(e) => setLogoUrl(e.target.value)} placeholder="Logo URL…" className="field-input flex-1 text-xs" />
              </div>
            </div>

            <div>
              <label className="field-label">Studio Name</label>
              <input required value={name} onChange={(e) => setName(e.target.value)} className="field-input" />
              <p className="mt-1 text-[11px] text-stone-500">
                Store link:{' '}
                <span className="font-mono font-medium text-ink">zahya.tech/{previewSlug}</span>
              </p>
            </div>

            <div>
              <label className="field-label">Tagline</label>
              <input value={tagline} onChange={(e) => setTagline(e.target.value)} placeholder="Short 1-line bio" className="field-input" />
            </div>

            <div className="sm:col-span-2 space-y-2">
              <label className="field-label">Accent Color</label>
              <div className="flex flex-wrap items-center gap-2.5">
                {ACCENT_PRESETS.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    aria-label={`Color ${hex}`}
                    onClick={() => setAccentColor(hex)}
                    className={`h-9 w-9 rounded-full border-2 transition ${
                      accentColor.toLowerCase() === hex ? 'scale-110 border-ink ring-2 ring-ink/20' : 'border-white shadow-sm'
                    }`}
                    style={{ backgroundColor: hex }}
                  />
                ))}
                <input
                  type="color"
                  value={accentColor}
                  onChange={(e) => setAccentColor(e.target.value)}
                  className="h-9 w-12 cursor-pointer rounded-lg border border-stone-200 bg-white p-0.5"
                />
              </div>
            </div>
          </div>
        )}

        {section === 'hours' && (
          <div className="grid gap-5 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label className="field-label">Working Days</label>
              <div className="flex flex-wrap gap-2">
                {DAYS_OF_WEEK.map((day) => {
                  const active = workingDays.includes(day);
                  return (
                    <button
                      key={day}
                      type="button"
                      onClick={() =>
                        setWorkingDays((cur) => (cur.includes(day) ? cur.filter((d) => d !== day) : [...cur, day]))
                      }
                      className={`rounded-full border px-3.5 py-1.5 text-xs font-semibold transition ${
                        active ? 'border-ink bg-ink text-white' : 'border-stone-200 bg-stone-50 text-stone-600'
                      }`}
                    >
                      {day.slice(0, 3)}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label className="field-label">Open Hour (0–22)</label>
              <input type="number" min="0" max="22" value={openHour} onChange={(e) => setOpenHour(Number(e.target.value) || 10)} className="field-input" />
            </div>
            <div>
              <label className="field-label">Close Hour (1–24)</label>
              <input type="number" min="1" max="24" value={closeHour} onChange={(e) => setCloseHour(Number(e.target.value) || 22)} className="field-input" />
            </div>

            <div>
              <label className="field-label">Address</label>
              <input value={studioAddress} onChange={(e) => setStudioAddress(e.target.value)} className="field-input" />
            </div>
            <div>
              <label className="field-label">Google Maps Link</label>
              <input
                value={studioMapsUrl}
                onChange={(e) => setStudioMapsUrl(e.target.value)}
                placeholder="https://maps.app.goo.gl/..."
                className="field-input"
              />
              <p className="mt-1 text-[11px] text-stone-500">
                Automatically added as a Google Maps button on confirmed QR Pass messages.
              </p>
            </div>

            <div>
              <label className="field-label">WhatsApp Number</label>
              <input value={whatsappNumber} onChange={(e) => setWhatsappNumber(e.target.value)} className="field-input" />
            </div>
            <div>
              <label className="field-label">Instagram Username</label>
              <input value={instagramHandle} onChange={(e) => setInstagramHandle(e.target.value)} className="field-input" />
            </div>

            <div className="sm:col-span-2">
              <ToggleSwitch
                checked={offersHomeService}
                onChange={setOffersHomeService}
                label="Accept home / on-site visits"
              />
            </div>

            <BranchesSettingsCard
              branches={branches}
              defaultOpenHour={openHour}
              defaultCloseHour={closeHour}
              defaultWorkingDays={workingDays}
              legacyStudioAddress={studioAddress}
              legacyStudioMapsUrl={studioMapsUrl}
              onChange={setBranches}
            />
          </div>
        )}

        {section === 'payments' && (
          <div className="grid gap-5 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label className="field-label">Accepted Currencies</label>
              <CurrencyPicker value={currencyMode} onChange={setCurrencyMode} />
            </div>

            <div>
              <label className="field-label">Default Deposit %</label>
              <input type="number" min="0" max="100" value={depositPercent} onChange={(e) => setDepositPercent(Number(e.target.value) || 0)} className="field-input" />
            </div>

            <div>
              <label className="field-label">InstaPay Handle</label>
              <input value={instapayHandle} onChange={(e) => setInstapayHandle(e.target.value)} className="field-input" />
            </div>
            <div>
              <label className="field-label">Vodafone Cash</label>
              <input value={vodafoneCashNumber} onChange={(e) => setVodafoneCashNumber(e.target.value)} className="field-input" />
            </div>
            <div>
              <label className="field-label">Bankak Account</label>
              <input value={bankakAccount} onChange={(e) => setBankakAccount(e.target.value)} className="field-input" />
            </div>

            <div className="sm:col-span-2">
              <ToggleSwitch
                checked={requireDepositReceipt}
                onChange={setRequireDepositReceipt}
                label="Require deposit receipt screenshot"
              />
            </div>
          </div>
        )}

        {section === 'tracking' && (
          <div className="space-y-6">
            {/* Store-Owner Cancel Rescue Incentive */}
            <div className="space-y-3 rounded-xl border border-stone-200 bg-stone-50/70 p-4">
              <div>
                <h3 className="text-sm font-semibold text-ink">Cancel Rescue Incentive</h3>
                <p className="mt-0.5 text-xs text-stone-500">
                  When a client taps <b>Cancel</b> on their Zahya WhatsApp reminder, Zahya automatically offers your chosen incentive to encourage them to reschedule instead.
                </p>
              </div>
              <ToggleSwitch
                checked={cancelRescueEnabled}
                onChange={setCancelRescueEnabled}
                label="Offer an incentive to save cancellations"
              />
              {cancelRescueEnabled && (
                <div className="space-y-2.5 pt-1">
                  <div className="flex flex-wrap gap-1.5">
                    {CANCEL_RESCUE_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => setCancelRescueIncentive(preset.text)}
                        className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                          cancelRescueIncentive === preset.text
                            ? 'border-ink bg-ink text-white'
                            : 'border-stone-200 bg-white text-stone-700 hover:border-ink'
                        }`}
                      >
                        {preset.labelEn}
                      </button>
                    ))}
                  </div>
                  <div>
                    <label className="field-label">Your Custom Reschedule Offer</label>
                    <input
                      dir="auto"
                      maxLength={220}
                      value={cancelRescueIncentive}
                      onChange={(e) => setCancelRescueIncentive(e.target.value)}
                      placeholder="e.g. 10% off if you reschedule to another day / خصم 10% عند تغيير الموعد"
                      className="field-input text-xs"
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Free WhatsApp Business Greeting Setup Guide */}
            <div className="space-y-3 rounded-xl border border-stone-200 bg-white p-4">
              <div>
                <h3 className="text-sm font-semibold text-ink">Free WhatsApp Business Greeting Message</h3>
                <p className="mt-0.5 text-xs text-stone-500">
                  No API setup needed — copy one of these greetings into your WhatsApp Business app (<b>Business Tools → Greeting Message</b>) so every new message gets your booking link, and Zahya&apos;s official WhatsApp handles QR Passes, Reminders &amp; Reviews automatically.
                </p>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-2 rounded-lg border border-stone-200 bg-stone-50/70 p-3">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-ink">Arabic Greeting</span>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard?.writeText(greetingSamples.ar);
                        setCopiedGreetingLang('ar');
                        setTimeout(() => setCopiedGreetingLang(''), 1800);
                      }}
                      className="inline-flex items-center gap-1 rounded-md border border-stone-200 bg-white px-2 py-1 text-[11px] font-semibold text-ink hover:bg-stone-100"
                    >
                      {copiedGreetingLang === 'ar' ? <Check size={11} /> : <Copy size={11} />}
                      {copiedGreetingLang === 'ar' ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                  <p dir="rtl" className="whitespace-pre-wrap text-[11.5px] leading-relaxed text-stone-700">
                    {greetingSamples.ar}
                  </p>
                </div>

                <div className="space-y-2 rounded-lg border border-stone-200 bg-stone-50/70 p-3">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-ink">English Greeting</span>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard?.writeText(greetingSamples.en);
                        setCopiedGreetingLang('en');
                        setTimeout(() => setCopiedGreetingLang(''), 1800);
                      }}
                      className="inline-flex items-center gap-1 rounded-md border border-stone-200 bg-white px-2 py-1 text-[11px] font-semibold text-ink hover:bg-stone-100"
                    >
                      {copiedGreetingLang === 'en' ? <Check size={11} /> : <Copy size={11} />}
                      {copiedGreetingLang === 'en' ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                  <p className="whitespace-pre-wrap text-[11.5px] leading-relaxed text-stone-700">
                    {greetingSamples.en}
                  </p>
                </div>
              </div>
            </div>

            <div className="max-w-md space-y-2">
              <label className="field-label flex items-center gap-2">
                <span>Meta Pixel ID (Optional)</span>
              </label>
              <input
                value={metaPixelId}
                onChange={(e) => setMetaPixelId(e.target.value.replace(/[^\d]/g, '').slice(0, 20))}
                disabled={!isProviderProActive(provider)}
                placeholder={isProviderProActive(provider) ? '123456789012345' : 'Active Plan Required'}
                className="field-input disabled:bg-stone-50 disabled:text-stone-400"
              />
            </div>
          </div>
        )}
      </div>
    </form>
  );
}
