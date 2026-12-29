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
  Instagram,
  Link2,
  LogOut,
  MessageCircle,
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
  AdminScheduleCalendar,
  type BookingMutationAction,
  type ManualBookingConflict,
  type ManualBookingInput,
  type ManualBookingResult,
} from '../components/AdminScheduleCalendar.tsx';
import { AdminAnalyticsTab } from '../components/AdminAnalyticsTab.tsx';
import { AdminOffersTab } from '../components/AdminOffersTab.tsx';
import { AdminTeamTab } from '../components/AdminTeamTab.tsx';
import { AiConnectPanel } from '../components/AiConnectPanel.tsx';
import { CurrencyPicker } from '../components/CurrencyControls.tsx';
import { DmMessageEditorCard } from '../components/DmMessageEditorCard.tsx';
import { IgGrowthPanel } from '../components/IgGrowthPanel.tsx';
import { InstagramConnectCard } from '../components/InstagramConnectCard.tsx';
import { ScopedUserMenu } from '../components/ScopedAuthUi.tsx';
import { ThemeButton } from '../components/ThemeButton.tsx';
import { fetchWithClerk } from '../lib/clerk.ts';
import { useScopedAuth } from '../lib/scopedAuth.tsx';
import { DAYS_OF_WEEK } from '../lib/i18n.ts';
import { optimizeImageForUpload } from '../lib/optimizeImage.ts';
import {
  hasDisjointPortfolioCurrencies,
  parsePortfolioServiceIds,
  resolvePortfolioLinkedServices,
} from '../../shared/portfolioLinks.ts';
import { formatCurrency, formatDurationLabel, getServicePriceLines, parseCurrencyMode } from '../../shared/pricing.ts';
import { PRO_PLAN_PRICE_EGP, isProviderProActive } from '../../shared/proPlan.ts';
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
  | 'analytics'
  | 'services'
  | 'offers'
  | 'portfolio'
  | 'team'
  | 'instagram'
  | 'whatsapp'
  | 'ai'
  | 'settings';
type AuthedFetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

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
    if (q.get('wa') === 'connected' || q.get('tab') === 'whatsapp') return 'whatsapp';
    if (q.get('ig') === 'connected' || q.get('accountId') || q.get('profileId')) return 'instagram';
    const t = q.get('tab');
    if (
      t === 'services' ||
      t === 'offers' ||
      t === 'portfolio' ||
      t === 'team' ||
      t === 'instagram' ||
      t === 'whatsapp' ||
      t === 'ai' ||
      t === 'settings'
    ) {
      return t;
    }
    return 'bookings';
  });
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
        setServices(data.services);
        setOffers(data.offers ?? []);
        setPortfolio(data.portfolio);
        setBookings(data.bookings);
        syncVersionRef.current = typeof data.syncVersion === 'number' ? data.syncVersion : syncVersionRef.current;
        setLastSyncedAt(Date.now());

        if (seenBookingIdsRef.current === null) {
          seenBookingIdsRef.current = new Set(data.bookings.map((b) => b.id));
        } else {
          const added = data.bookings.filter((b) => !seenBookingIdsRef.current!.has(b.id));
          if (added.length > 0) {
            for (const b of added) seenBookingIdsRef.current.add(b.id);
            setNotice(
              added.length === 1
                ? `New booking from ${added[0].clientName} (${added[0].bookingDate} ${added[0].startTime})`
                : `${added.length} new bookings received!`,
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

  const hasActiveLiveChat = dmHandoffs.length > 0;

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
      setNotice(waCallback ? 'WhatsApp Business connected successfully!' : 'Instagram connected successfully!');
      const url = new URL(window.location.href);
      for (const k of ['ig', 'wa', 'profileId', 'accountId', 'username', 'status']) {
        url.searchParams.delete(k);
      }
      window.history.replaceState({}, '', url.pathname + url.search);
    }
  }, [igCallback, waCallback]);

  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(''), 4500);
    return () => window.clearTimeout(t);
  }, [notice]);

  const activeBookingsCount = bookings.filter(
    (b) => b.bookingStatus !== 'cancelled' && b.bookingStatus !== 'completed',
  ).length;

  const can = useCallback(
    (perm: StorePermission): boolean => {
      if (!access) return true;
      if (access.isOwner) return true;
      return access.permissions.includes(perm);
    },
    [access],
  );

  const availableTabs = useMemo(() => {
    const items: Array<[Tab, string, typeof CalendarDays]> = [];
    if (can('view_schedule') || can('manage_bookings')) {
      items.push(['bookings', `Schedule (${activeBookingsCount})`, CalendarDays]);
    }
    if (can('manage_settings')) {
      items.push(['analytics', 'Analytics', BarChart3]);
    }
    if (can('manage_services')) {
      items.push(['services', `Services (${services.length})`, Scissors]);
      items.push(['offers', `Offers (${offers.length})`, Gift]);
    }
    if (can('manage_portfolio')) {
      items.push(['portfolio', `Photos (${portfolio.length})`, Images]);
    }
    if (can('manage_team')) {
      items.push(['team', `Team (${team.length})`, Users]);
    }
    if (can('manage_settings')) {
      items.push(['instagram', 'Instagram', Instagram]);
      items.push(['whatsapp', 'WhatsApp', MessageCircle]);
      items.push(['ai', 'Connect AI', Bot]);
      items.push(['settings', 'Settings', Settings]);
    }
    return items;
  }, [activeBookingsCount, can, offers.length, portfolio.length, services.length, team.length]);

  useEffect(() => {
    if (availableTabs.length > 0 && !availableTabs.some(([id]) => id === tab)) {
      setTab(availableTabs[0][0]);
    }
  }, [availableTabs, tab]);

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
        <div className="w-full max-w-lg rounded-2xl border border-stone-200 bg-white p-6 shadow-sm sm:p-8 space-y-5">
          <div className="flex items-center justify-between">
            <a
              href="/"
              onClick={(e) => {
                e.preventDefault();
                navigate('/');
              }}
              className="text-xs font-medium text-stone-500 hover:text-ink"
            >
              ← Back to Zahya
            </a>
            <ScopedUserMenu />
          </div>
          <div>
            <h1 className="font-display text-3xl font-medium">No studio linked yet</h1>
            <p className="mt-1.5 text-sm text-stone-600">
              Signed in as <b>{user?.primaryEmailAddress?.emailAddress || 'Clerk account'}</b>. Only store owners can open a store admin dashboard.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => navigate('/signup')} className="primary-button bg-ink text-xs">
              <Store size={14} /> Create booking page
            </button>
            <button
              type="button"
              onClick={() => navigate('/my-bookings')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-stone-200 px-4 py-2 text-xs font-semibold text-ink hover:bg-stone-50"
            >
              <Ticket size={14} /> Open My Bookings (Customer)
            </button>
            <button
              type="button"
              onClick={() => void logout()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-stone-200 px-4 py-2 text-xs font-medium text-stone-600 hover:bg-stone-50"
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
      setNotice('Specialist assignment updated!');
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
          ? 'Marked completed & removed from schedule — time slot is now free!'
          : action === 'cancel'
            ? 'Booking cancelled & slot freed — kept for 48h in case you reactivate it.'
            : action === 'reactivate'
              ? 'Booking reactivated and placed back on the schedule!'
              : action === 'delete'
                ? 'Cancelled booking permanently deleted.'
                : 'Booking updated!';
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
      setNotice('AI DM booking assistant resumed for this thread!');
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
          error: data.error || `Failed to send DM reply (${res.status}).`,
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
        error: err instanceof Error ? err.message : 'Network error sending Instagram DM.',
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
      };
      if (!res.ok) {
        return {
          ok: false,
          error: data.error || `Could not create booking (${res.status}).`,
          conflict: Boolean(data.conflict),
          conflicts: data.conflicts ?? [],
        };
      }
      setNotice('Manual booking added to your calendar!');
      broadcastLiveChange();
      await load({ silent: true });
      return {
        ok: true,
        booking: data.booking,
        checkInUrl: data.checkInUrl || '',
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Network error creating manual booking.',
      };
    }
  }

  async function redeemQrToken(
    token: string,
  ): Promise<{ ok: boolean; booking?: Booking; error?: string }> {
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
      setNotice(`Checked in ${data.booking?.clientName || 'client'}!`);
      broadcastLiveChange();
      await load({ silent: true });
      return { ok: true, booking: data.booking };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Check-in failed.';
      setError(msg);
      return { ok: false, error: msg };
    }
  }

  const publicUrl = `${window.location.origin}/${provider.slug}`;

  return (
    <main className="min-h-screen bg-paper text-ink pb-16">
      <header className="border-b border-stone-200 bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-8">
          <div className="flex items-center gap-3">
            <span
              className="grid h-10 w-10 place-items-center overflow-hidden rounded-xl font-display text-lg text-white"
              style={{ backgroundColor: provider.accentColor || '#8b5e68' }}
            >
              {provider.logoUrl ? (
                <img src={provider.logoUrl} alt={provider.name} className="h-full w-full object-cover" />
              ) : (
                provider.name.charAt(0).toUpperCase()
              )}
            </span>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="font-display text-xl font-medium">{provider.name}</h1>
                {access && !access.isOwner && (
                  <span className="rounded-full bg-stone-100 px-2.5 py-0.5 text-[10px] font-bold text-stone-700">
                    {access.roleName}
                  </span>
                )}
              </div>
              <p className="text-xs text-stone-500">{email}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <ThemeButton />
            <ScopedUserMenu />
            {isSuperadmin && (
              <button
                type="button"
                onClick={() => navigate('/superadmin')}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 text-xs font-semibold text-amber-900 hover:bg-amber-100"
              >
                <ShieldCheck size={13} /> Superadmin
              </button>
            )}
            {can('manage_settings') && (
              <>
                <button
                  type="button"
                  onClick={() => navigate('/admin/upgrade')}
                  className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold ${
                    isProviderProActive(provider)
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                      : 'border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100'
                  }`}
                >
                  <Crown size={13} />
                  {isProviderProActive(provider)
                    ? 'Pro Active'
                    : `Upgrade Pro (${PRO_PLAN_PRICE_EGP.toLocaleString('en-US')} EGP)`}
                </button>
                <button
                  type="button"
                  onClick={() => setTab('ai')}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-stone-200 bg-stone-50 px-3 text-xs font-medium hover:bg-stone-100"
                >
                  <Bot size={13} /> Connect AI
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(publicUrl);
                setCopiedLink(true);
                setTimeout(() => setCopiedLink(false), 1800);
              }}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-stone-200 bg-stone-50 px-3 text-xs font-medium hover:bg-stone-100"
            >
              {copiedLink ? <Check size={13} /> : <Copy size={13} />}
              {copiedLink ? 'Copied link' : 'Copy store link'}
            </button>
            <a
              href={`/${provider.slug}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-ink px-3.5 text-xs font-medium text-white hover:bg-stone-800"
            >
              View store <ExternalLink size={12} />
            </a>
            <button
              type="button"
              onClick={() => void logout()}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-stone-200 px-3 text-xs font-medium text-stone-600 hover:bg-stone-50"
            >
              <LogOut size={13} /> Sign out
            </button>
          </div>
        </div>

        <div className="mx-auto flex max-w-6xl gap-1 overflow-x-auto px-4 sm:px-8">
          {availableTabs.map(([id, label, Icon]) => (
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
              <Icon size={14} /> {label}
            </button>
          ))}
        </div>
      </header>

      <div className="mx-auto max-w-6xl px-4 pt-6 sm:px-8">
        {availableTabs.length === 0 && (
          <div className="rounded-2xl border border-stone-200 bg-white p-8 text-center text-sm text-stone-600">
            Your team profile ({access?.roleName || 'Staff'}) has no admin tabs enabled right now. Ask your store owner to grant permissions in Team &amp; Roles.
          </div>
        )}

        {tab === 'bookings' && (can('view_schedule') || can('manage_bookings')) && (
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
          />
        )}

        {tab === 'analytics' && can('manage_settings') && (
          <AdminAnalyticsTab
            provider={provider}
            isPro={isProviderProActive(provider)}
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
              setTab('instagram');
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

        {tab === 'instagram' && can('manage_settings') && (
          <InstagramTab
            provider={provider}
            offers={offers}
            services={services}
            igRuleDraft={igRuleDraft}
            onClearIgRuleDraft={() => setIgRuleDraft(null)}
            igCallback={igCallback}
            igSyncQuery={igSyncQuery}
            onOpenUpgrade={() => navigate('/admin/upgrade?feature=instagram')}
            adminFetch={adminFetch}
            onSaved={async (msg) => {
              setIgCallback(false);
              setNotice(msg);
              broadcastLiveChange();
              await load({ silent: true });
            }}
            onError={setError}
          />
        )}

        {tab === 'whatsapp' && can('manage_settings') && (
          <WhatsAppTab
            provider={provider}
            waCallback={waCallback}
            waSyncQuery={igSyncQuery}
            onOpenUpgrade={() => navigate('/admin/upgrade?feature=whatsapp')}
            adminFetch={adminFetch}
            onSaved={async (msg) => {
              setWaCallback(false);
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
      </div>

      {(notice || error) && (
        <div className="fixed bottom-5 end-5 z-50 flex w-[min(26rem,calc(100vw-2.5rem))] flex-col gap-2">
          {error && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-xs font-semibold text-rose-950 shadow-lg"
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
              className="flex items-start gap-2.5 rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-xs font-semibold text-emerald-950 shadow-lg"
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
    </main>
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
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);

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
    await onSaved(svc.isActive ? 'Service paused.' : 'Service activated.');
  }

  async function remove(svc: Service) {
    await adminFetch(`/api/admin/services/${encodeURIComponent(svc.id)}`, { method: 'DELETE' });
    await onSaved('Service deleted.');
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h2 className="font-display text-2xl">Services Menu</h2>
        <button type="button" onClick={openNew} className="primary-button bg-ink text-xs">
          <Plus size={15} /> Add Service
        </button>
      </div>

      {showForm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-3 backdrop-blur-[2px] sm:p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setShowForm(false)}
        >
          <form
            onSubmit={save}
            onClick={(e) => e.stopPropagation()}
            className="grid max-h-[90vh] w-full max-w-2xl gap-4 overflow-y-auto rounded-2xl border border-stone-200 bg-white p-5 shadow-2xl sm:grid-cols-2 sm:p-6"
          >
            <div className="flex items-center justify-between gap-3 border-b border-stone-100 pb-3 sm:col-span-2">
              <h3 className="font-display text-2xl font-medium">
                {editing ? `Edit: ${editing.title}` : 'Add Service'}
              </h3>
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="rounded-lg border border-stone-200 p-1.5 text-stone-600 hover:bg-stone-100"
                aria-label="Close"
              >
                <X size={16} />
              </button>
            </div>

            <div>
              <label className="field-label">Service Title</label>
              <input required value={title} onChange={(e) => setTitle(e.target.value)} className="field-input" />
            </div>
            <div>
              <label className="field-label">Category</label>
              <input required value={category} onChange={(e) => setCategory(e.target.value)} className="field-input" />
            </div>

            <div className="sm:col-span-2">
              <label className="field-label">Currencies for this service</label>
              <CurrencyPicker
                value={currencyMode}
                onChange={setCurrencyMode}
                extraSuggestedCodes={parseCurrencyMode(provider.currencyMode)}
                helperText="Toggle currencies or add any world/custom currency code for this service."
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
              <label className="field-label">Duration (minutes)</label>
              <input
                type="number"
                min="15"
                value={durationMinutes}
                onChange={(e) => setDurationMinutes(Number(e.target.value) || 60)}
                className="field-input"
              />
            </div>
            <div>
              <label className="field-label">
                Deposit Amount ({activeServiceCurrencies[0] || 'EGP'} · 0 = store {provider.depositPercent}%)
              </label>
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
              <textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} className="field-input" />
            </div>

            {staffMembers.length > 0 && (
              <div className="space-y-2 rounded-xl border border-stone-200 bg-stone-50/70 p-3.5 sm:col-span-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="field-label mb-0">Staff for this service</label>
                  <button
                    type="button"
                    onClick={() => setStaffIds([])}
                    className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold ${
                      staffIds.length === 0
                        ? 'border-ink bg-ink text-white'
                        : 'border-stone-200 bg-white text-stone-700'
                    }`}
                  >
                    All active staff ({staffMembers.length})
                  </button>
                </div>
                <p className="text-[11px] text-stone-500">
                  Leave &ldquo;All active staff&rdquo; selected so any available specialist can perform it, or pick specific specialists below.
                </p>
                <div className="flex flex-wrap gap-2 pt-1">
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
                        className={`inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 text-xs font-medium ${
                          selected
                            ? 'border-ink bg-ink text-white'
                            : 'border-stone-200 bg-white text-stone-700 hover:bg-stone-50'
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

            <div className="sm:col-span-2 flex flex-wrap items-center gap-3">
              {imageUrl && (
                <img
                  src={imageUrl}
                  alt={title || 'Service'}
                  className="h-12 w-12 shrink-0 rounded-lg border border-stone-200 bg-stone-50 object-contain"
                />
              )}
              <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-stone-200 px-3 py-2 text-xs font-medium">
                <Upload size={13} />
                <span>{uploading ? 'Uploading…' : 'Upload image'}</span>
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
                placeholder="Or paste image URL…"
                className="field-input flex-1 text-xs"
              />
            </div>

            <div className="flex gap-2 border-t border-stone-100 pt-3 sm:col-span-2">
              <button type="submit" disabled={saving || uploading} className="primary-button bg-ink">
                {saving ? 'Saving…' : 'Save Service'}
              </button>
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="rounded-[10px] border border-stone-200 px-4 text-sm font-medium hover:bg-stone-50"
              >
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {services.map((svc) => (
          <article key={svc.id} className="flex flex-col justify-between rounded-2xl border border-stone-200 bg-white p-4">
            <div>
              {svc.imageUrl && (
                <img
                  src={svc.imageUrl}
                  alt={svc.title}
                  className="mb-3 aspect-[1.4/1] w-full rounded-xl bg-stone-50 object-contain p-1"
                />
              )}
              <span className="rounded bg-stone-100 px-2 py-0.5 text-[11px] font-medium">{svc.category}</span>
              <h3 className="mt-1.5 font-display text-lg">{svc.title}</h3>
              <p className="mt-1 text-xs text-stone-500">
                {formatDurationLabel(svc.durationMinutes)} ·{' '}
                {getServicePriceLines(provider, svc)
                  .map((l) => formatCurrency(l.amount, l.currency))
                  .join(' / ')}
              </p>
              {staffMembers.length > 0 && (
                <p className="mt-1 text-[11px] text-stone-500">
                  Staff:{' '}
                  {svc.staffIds?.length > 0
                    ? staffMembers
                        .filter((m) => svc.staffIds.includes(m.id))
                        .map((m) => m.displayName)
                        .join(', ') || 'None selected'
                    : `All active (${staffMembers.length})`}
                </p>
              )}
            </div>
            <div className="mt-4 flex gap-2 border-t border-stone-100 pt-3">
              <button
                type="button"
                onClick={() => openEdit(svc)}
                className="flex-1 rounded-lg border border-stone-200 py-1.5 text-xs font-medium hover:bg-stone-50"
              >
                <Pencil size={12} className="inline me-1" /> Edit
              </button>
              <button
                type="button"
                onClick={() => void toggleActive(svc)}
                className="rounded-lg border border-stone-200 px-3 py-1.5 text-xs font-medium"
              >
                {svc.isActive ? 'Pause' : 'Activate'}
              </button>
              <button
                type="button"
                onClick={() => void remove(svc)}
                className="rounded-lg border border-rose-200 px-2.5 py-1.5 text-xs text-rose-700 hover:bg-rose-50"
              >
                <Trash2 size={13} />
              </button>
            </div>
          </article>
        ))}
      </div>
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
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState(provider.serviceCategories[0] || 'General');
  const [imageUrl, setImageUrl] = useState('');
  const [featured, setFeatured] = useState(false);
  const [linkedIds, setLinkedIds] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [editIds, setEditIds] = useState<string[]>([]);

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
      await onSaved('Photo links updated!');
    }
  }

  return (
    <div className="space-y-6">
      <form onSubmit={addPhoto} className="grid gap-4 rounded-2xl border border-dashed border-stone-300 bg-white p-5 sm:grid-cols-2">
        <h2 className="font-display text-xl sm:col-span-2">Add Lookbook Photo</h2>
        <div>
          <label className="field-label">Photo Name</label>
          <input required value={title} onChange={(e) => setTitle(e.target.value)} className="field-input" />
        </div>
        <div>
          <label className="field-label">Category</label>
          <input required value={category} onChange={(e) => setCategory(e.target.value)} className="field-input" />
        </div>

        <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-ink px-4 py-2 text-xs font-medium text-white">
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
            required
            value={imageUrl}
            onChange={(e) => setImageUrl(e.target.value)}
            placeholder="Or paste image URL…"
            className="field-input flex-1 text-xs"
          />
        </div>

        <div className="rounded-xl border border-stone-200 bg-stone-50 p-3.5 sm:col-span-2">
          <p className="flex items-center gap-1.5 text-xs font-semibold text-stone-800">
            <Link2 size={13} className="text-emerald-700" /> Link services to this photo (optional — tap photo to book)
          </p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            {services.map((s) => {
              const on = linkedIds.includes(s.id);
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() =>
                    setLinkedIds((cur) => (cur.includes(s.id) ? cur.filter((x) => x !== s.id) : [...cur, s.id]))
                  }
                  className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${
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
            <p className="mt-2 text-xs text-amber-800">
              Warning: selected services do not share a common currency.
            </p>
          )}
        </div>

        <label className="flex items-center gap-2 text-xs sm:col-span-2">
          <input type="checkbox" checked={featured} onChange={(e) => setFeatured(e.target.checked)} />
          Show this photo first
        </label>

        <button type="submit" disabled={saving || uploading} className="primary-button bg-ink sm:col-span-2">
          {saving ? 'Adding…' : 'Add Photo'}
        </button>
      </form>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {portfolio.map((item) => {
          const linked = resolvePortfolioLinkedServices(item, services, true);
          return (
            <article key={item.id} className="overflow-hidden rounded-2xl border border-stone-200 bg-white">
              <img src={item.imageUrl} alt={item.title} className="aspect-square w-full object-cover" />
              <div className="p-4 space-y-2">
                <span className="rounded bg-stone-100 px-2 py-0.5 text-[11px] font-medium">{item.category}</span>
                <h3 className="font-display text-lg">{item.title}</h3>
                {linked.length > 0 ? (
                  <p className="inline-flex flex-wrap items-center gap-1 rounded bg-emerald-50 px-2 py-1 text-[11px] font-medium text-emerald-900">
                    <Link2 size={11} /> Click-to-book: {linked.map((s) => s.title).join(' + ')}
                  </p>
                ) : (
                  <p className="text-[11px] text-stone-500">View only (no linked service)</p>
                )}

                <div className="flex gap-2 pt-2">
                  <button
                    type="button"
                    onClick={async () => {
                      await adminFetch(`/api/admin/portfolio/${encodeURIComponent(item.id)}`, {
                        method: 'PATCH',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ featured: !item.featured }),
                      });
                      await onSaved('Updated featured status!');
                    }}
                    className={`rounded-lg border px-2.5 py-1.5 text-xs ${
                      item.featured ? 'border-amber-300 bg-amber-50 text-amber-900' : 'border-stone-200'
                    }`}
                  >
                    <Star size={12} fill={item.featured ? 'currentColor' : 'none'} className="inline" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditId(editId === item.id ? null : item.id);
                      setEditIds(parsePortfolioServiceIds(item));
                    }}
                    className="flex-1 rounded-lg border border-stone-200 py-1.5 text-xs font-medium"
                  >
                    Link services
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await adminFetch(`/api/admin/portfolio/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
                      await onSaved('Photo deleted.');
                    }}
                    className="rounded-lg border border-rose-200 px-2.5 py-1.5 text-xs text-rose-700"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>

                {editId === item.id && (
                  <div className="space-y-2 border-t border-stone-100 pt-3">
                    <div className="flex flex-wrap gap-1.5">
                      {services.map((s) => {
                        const on = editIds.includes(s.id);
                        return (
                          <button
                            key={s.id}
                            type="button"
                            onClick={() =>
                              setEditIds((cur) => (cur.includes(s.id) ? cur.filter((x) => x !== s.id) : [...cur, s.id]))
                            }
                            className={`rounded border px-2.5 py-1 text-[11px] font-medium ${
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
                      className="w-full rounded-lg bg-ink py-1.5 text-xs font-medium text-white"
                    >
                      Save Links
                    </button>
                  </div>
                )}
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}

function InstagramTab({
  provider,
  offers,
  services,
  igRuleDraft,
  onClearIgRuleDraft,
  igCallback,
  igSyncQuery,
  onOpenUpgrade,
  adminFetch,
  onSaved,
  onError,
}: {
  provider: Provider;
  offers: Service[];
  services: Service[];
  igRuleDraft: { offer: Service; triggerType: IgAutomationTriggerType; nonce: number } | null;
  onClearIgRuleDraft: () => void;
  igCallback: boolean;
  igSyncQuery: string;
  onOpenUpgrade: () => void;
  adminFetch: AuthedFetcher;
  onSaved: (msg: string) => Promise<void>;
  onError: (msg: string) => void;
}) {
  const [greetingFollowupMinutes, setGreetingFollowupMinutes] = useState(
    String(provider.greetingFollowupMinutes ?? 5),
  );
  const [savingDelay, setSavingDelay] = useState(false);

  async function saveDelay(e: FormEvent) {
    e.preventDefault();
    if (savingDelay) return;
    setSavingDelay(true);
    onError('');
    try {
      const minutes = Math.min(1440, Math.max(0, Math.round(Number(greetingFollowupMinutes) || 0)));
      const res = await adminFetch('/api/admin/provider', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ greetingFollowupMinutes: minutes }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error || 'Could not update DM alert delay.');
      await onSaved('Instagram DM follow-up delay updated!');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setSavingDelay(false);
    }
  }

  return (
    <div className="space-y-6">
      <InstagramConnectCard
        storeName={provider.name}
        platform="instagram"
        isPro={isProviderProActive(provider)}
        proExpiresAt={provider.proExpiresAt}
        onOpenUpgrade={onOpenUpgrade}
        adminFetch={adminFetch}
        igCallback={igCallback}
        igSyncQuery={igSyncQuery}
        onStatusChanged={onSaved}
        onError={onError}
      />

      <IgGrowthPanel
        provider={provider}
        offers={offers}
        services={services}
        isPro={isProviderProActive(provider)}
        initialRuleDraft={igRuleDraft}
        onClearInitialRuleDraft={onClearIgRuleDraft}
        onOpenUpgrade={onOpenUpgrade}
        adminFetch={adminFetch}
        onSaved={onSaved}
        onError={onError}
        autoMessagesExtra={
          <form onSubmit={saveDelay} className="border-t border-stone-200 pt-5 space-y-3 text-xs">
            <div>
              <label className="block text-sm font-semibold text-ink">
                Instagram DM no-reply handoff alert delay (minutes)
              </label>
              <p className="mt-1 text-xs leading-5 text-stone-600">
                When a client receives the greeting menu on Instagram DM and does not pick a service within this many minutes, Zahya alerts you in Schedule (set to 0 to turn off).
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <input
                type="number"
                min={0}
                max={1440}
                value={greetingFollowupMinutes}
                onChange={(e) => setGreetingFollowupMinutes(e.target.value)}
                className="w-32 rounded-lg border border-stone-200 bg-white px-3 py-2 text-ink"
              />
              <button type="submit" disabled={savingDelay} className="primary-button bg-ink text-xs">
                {savingDelay ? 'Saving…' : 'Save Alert Delay'}
              </button>
            </div>
          </form>
        }
      />
    </div>
  );
}

function WhatsAppTab({
  provider,
  waCallback,
  waSyncQuery,
  onOpenUpgrade,
  adminFetch,
  onSaved,
  onError,
}: {
  provider: Provider;
  waCallback: boolean;
  waSyncQuery: string;
  onOpenUpgrade: () => void;
  adminFetch: AuthedFetcher;
  onSaved: (msg: string) => Promise<void>;
  onError: (msg: string) => void;
}) {
  const [greetingFollowupMinutes, setGreetingFollowupMinutes] = useState(
    String(provider.greetingFollowupMinutes ?? 5),
  );
  const [savingDelay, setSavingDelay] = useState(false);

  async function saveDelay(e: FormEvent) {
    e.preventDefault();
    if (savingDelay) return;
    setSavingDelay(true);
    onError('');
    try {
      const minutes = Math.min(1440, Math.max(0, Math.round(Number(greetingFollowupMinutes) || 0)));
      const res = await adminFetch('/api/admin/provider', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ greetingFollowupMinutes: minutes }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error || 'Could not update DM alert delay.');
      await onSaved('WhatsApp follow-up delay updated!');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setSavingDelay(false);
    }
  }

  return (
    <div className="space-y-6">
      <InstagramConnectCard
        storeName={provider.name}
        platform="whatsapp"
        isPro={isProviderProActive(provider)}
        proExpiresAt={provider.proExpiresAt}
        onOpenUpgrade={onOpenUpgrade}
        adminFetch={adminFetch}
        igCallback={waCallback}
        igSyncQuery={waSyncQuery}
        onStatusChanged={onSaved}
        onError={onError}
      />

      <section className="rounded-2xl border border-stone-200 bg-white p-5 sm:p-6 space-y-3">
        <h3 className="font-display text-lg font-medium">How WhatsApp Business Automation Works</h3>
        <div className="grid gap-3 text-xs text-stone-600 sm:grid-cols-3">
          <div className="rounded-xl border border-stone-200 bg-stone-50/70 p-3.5 space-y-1">
            <p className="font-semibold text-ink">1. Full In-Chat Service Catalog</p>
            <p>
              Tapping <b>Book Now</b> opens your Zahya service cards with photos &amp; prices right inside WhatsApp, then walks clients through 30 open days, all time slots, name &amp; phone.
            </p>
          </div>
          <div className="rounded-xl border border-stone-200 bg-stone-50/70 p-3.5 space-y-1">
            <p className="font-semibold text-ink">2. Pending -&gt; Auto QR Photo</p>
            <p>
              Bookings land in Schedule as pending review (receipt upload supported right in chat). Once you confirm, Zahya sends their scannable <b>QR Check-In Photo</b> directly in WhatsApp!
            </p>
          </div>
          <div className="rounded-xl border border-stone-200 bg-stone-50/70 p-3.5 space-y-1">
            <p className="font-semibold text-ink">3. Keep Calls &amp; Phone App</p>
            <p>
              With Meta Coexistence QR onboarding, regular calls and manual WhatsApp Business chats on your phone continue working alongside Zahya.
            </p>
          </div>
        </div>
      </section>

      <section className="rounded-2xl border border-stone-200 bg-white p-5 sm:p-6 space-y-6">
        <DmMessageEditorCard
          embedded
          channel="whatsapp"
          adminFetch={adminFetch}
          onSaved={onSaved}
          onError={onError}
        />

        <form onSubmit={saveDelay} className="border-t border-stone-200 pt-5 space-y-3 text-xs">
          <div>
            <label className="block text-sm font-semibold text-ink">
              DM no-reply handoff alert delay (minutes)
            </label>
            <p className="mt-1 text-xs leading-5 text-stone-600">
              When a client receives the greeting menu and does not pick an option within this many minutes, Zahya alerts you in Schedule (set to 0 to turn off).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <input
              type="number"
              min={0}
              max={1440}
              value={greetingFollowupMinutes}
              onChange={(e) => setGreetingFollowupMinutes(e.target.value)}
              className="w-32 rounded-lg border border-stone-200 bg-white px-3 py-2 text-ink"
            />
            <button type="submit" disabled={savingDelay} className="primary-button bg-ink text-xs">
              {savingDelay ? 'Saving…' : 'Save Alert Delay'}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}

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
  const [name, setName] = useState(provider.name);
  const [tagline, setTagline] = useState(provider.tagline);
  const [logoUrl, setLogoUrl] = useState(provider.logoUrl);
  const [accentColor, setAccentColor] = useState(provider.accentColor);
  const [studioAddress, setStudioAddress] = useState(provider.studioAddress);
  const [studioMapsUrl, setStudioMapsUrl] = useState(provider.studioMapsUrl);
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
  const [saving, setSaving] = useState(false);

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
    <form onSubmit={save} className="grid gap-4 rounded-2xl border border-stone-200 bg-white p-6 sm:grid-cols-2">
      <div>
        <label className="field-label">Shop Name</label>
        <input required value={name} onChange={(e) => setName(e.target.value)} className="field-input" />
      </div>
      <div>
        <label className="field-label">Accent Color</label>
        <input type="color" value={accentColor} onChange={(e) => setAccentColor(e.target.value)} className="h-10 w-24 rounded border border-stone-200" />
      </div>
      <div className="sm:col-span-2">
        <label className="field-label">Tagline</label>
        <input value={tagline} onChange={(e) => setTagline(e.target.value)} className="field-input" />
      </div>
      <div className="sm:col-span-2 flex flex-wrap items-center gap-3">
        <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-stone-200 px-3 py-2 text-xs font-medium">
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

      <div>
        <label className="field-label">Studio Address</label>
        <input value={studioAddress} onChange={(e) => setStudioAddress(e.target.value)} className="field-input" />
      </div>
      <div>
        <label className="field-label">Google Maps Link</label>
        <input value={studioMapsUrl} onChange={(e) => setStudioMapsUrl(e.target.value)} className="field-input" />
      </div>
      <div>
        <label className="field-label">WhatsApp Number</label>
        <input value={whatsappNumber} onChange={(e) => setWhatsappNumber(e.target.value)} className="field-input" />
      </div>
      <div>
        <label className="field-label">Instagram Username</label>
        <input value={instagramHandle} onChange={(e) => setInstagramHandle(e.target.value)} className="field-input" />
      </div>
      <div>
        <label className="field-label">
          Meta Pixel ID {!isProviderProActive(provider) ? '(Pro)' : '(Optional)'}
        </label>
        <input
          value={metaPixelId}
          onChange={(e) => setMetaPixelId(e.target.value.replace(/[^\d]/g, '').slice(0, 20))}
          disabled={!isProviderProActive(provider)}
          placeholder={isProviderProActive(provider) ? '123456789012345' : 'Upgrade to Pro to enable'}
          className="field-input disabled:bg-stone-50 disabled:text-stone-400"
        />
      </div>
      <div>
        <label className="field-label">InstaPay Handle</label>
        <input value={instapayHandle} onChange={(e) => setInstapayHandle(e.target.value)} className="field-input" />
      </div>
      <div>
        <label className="field-label">Vodafone Cash Number</label>
        <input value={vodafoneCashNumber} onChange={(e) => setVodafoneCashNumber(e.target.value)} className="field-input" />
      </div>
      <div>
        <label className="field-label">Bankak Account</label>
        <input value={bankakAccount} onChange={(e) => setBankakAccount(e.target.value)} className="field-input" />
      </div>
      <div>
        <label className="field-label">Default Deposit %</label>
        <input type="number" min="0" max="100" value={depositPercent} onChange={(e) => setDepositPercent(Number(e.target.value) || 0)} className="field-input" />
      </div>
      <div className="sm:col-span-2">
        <label className="field-label">Accepted Store Currencies</label>
        <CurrencyPicker
          value={currencyMode}
          onChange={setCurrencyMode}
          helperText="Pick or add any currencies your studio accepts (e.g. EGP, SDG, USD, SAR, AED, EUR, GBP, TRY…)."
        />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="field-label">Open Hour (0-22)</label>
          <input type="number" min="0" max="22" value={openHour} onChange={(e) => setOpenHour(Number(e.target.value) || 10)} className="field-input" />
        </div>
        <div>
          <label className="field-label">Close Hour (1-24)</label>
          <input type="number" min="1" max="24" value={closeHour} onChange={(e) => setCloseHour(Number(e.target.value) || 22)} className="field-input" />
        </div>
      </div>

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
                className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${
                  active ? 'border-ink bg-ink text-white' : 'border-stone-200 bg-stone-50'
                }`}
              >
                {day}
              </button>
            );
          })}
        </div>
      </div>

      <label className="flex items-start gap-2.5 rounded-xl border border-stone-200 bg-stone-50/70 p-3 text-xs sm:col-span-2">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={requireDepositReceipt}
          onChange={(e) => setRequireDepositReceipt(e.target.checked)}
        />
        <span>
          <span className="block font-semibold text-ink">Require deposit receipt photo before booking</span>
          <span className="mt-0.5 block text-[11px] text-stone-600">
            Blocks unverified slot holds whenever a deposit is due — clients must upload a transfer screenshot to submit.
          </span>
        </span>
      </label>

      <label className="flex items-center gap-2 text-xs sm:col-span-2">
        <input type="checkbox" checked={offersHomeService} onChange={(e) => setOffersHomeService(e.target.checked)} />
        Accept on-site / home visit bookings
      </label>

      <button type="submit" disabled={saving} className="primary-button bg-ink sm:col-span-2">
        {saving ? 'Saving…' : 'Save Settings'}
      </button>
    </form>
  );
}
