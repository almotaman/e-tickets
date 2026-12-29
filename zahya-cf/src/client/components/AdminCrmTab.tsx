import {
  Bot,
  CalendarPlus,
  Check,
  CheckCircle2,
  Clock,
  Crown,
  ExternalLink,
  Hand,
  Inbox,
  Link2,
  Lock,
  MessageSquareText,
  NotebookPen,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Settings2,
  ShieldAlert,
  Sparkles,
  Tag,
  UserCheck,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { formatCurrency } from '../../shared/pricing.ts';
import { PRO_PLAN_PRICE_EGP, isProviderProActive } from '../../shared/proPlan.ts';
import type {
  CrmConversationItem,
  CrmInboxQueue,
  CrmInboxResponse,
  DmChannelPlatform,
  IgAutomationTriggerType,
  Provider,
  Service,
  StoreTeamMember,
} from '../../shared/types.ts';
import type { BookingMutationAction, ExternalManualBookingPrefill } from './AdminScheduleCalendar.tsx';
import { DmMessageEditorCard } from './DmMessageEditorCard.tsx';
import { IgGrowthPanel } from './IgGrowthPanel.tsx';
import { InstagramConnectCard } from './InstagramConnectCard.tsx';
import {
  ChannelAvatarWithBadge,
  ChannelBrandIcon,
  InstagramBrandIcon,
  WhatsAppBrandIcon,
} from './PlatformIcons.tsx';

export type CrmSubTab = 'inbox' | 'connections' | 'automation';

type AuthedFetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const PRESET_CRM_TAGS = ['VIP', 'Urgent', 'Receipt Pending', 'Follow Up', 'Reschedule'];

const QUICK_REPLY_SNIPPETS: Array<{ label: string; text: string }> = [
  { label: 'Asking phone', text: 'Could you please share your WhatsApp / phone number so we can confirm your appointment?' },
  { label: 'Receipt received', text: 'Thank you! We received your receipt and our team is reviewing it now.' },
  { label: 'Confirm arrival', text: 'Your appointment is all set! Show your QR Check-In Pass when you arrive.' },
];

function formatRelativeTimeShort(iso: string): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return 'now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d`;
  return new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function describeWindowCountdown(
  windowExpiresAt: string,
  platform?: DmChannelPlatform,
): { expired: boolean; urgent: boolean; label: string } {
  if (!windowExpiresAt) {
    return { expired: false, urgent: false, label: '24h window tracking pending' };
  }
  const expMs = Date.parse(windowExpiresAt);
  if (!Number.isFinite(expMs)) {
    return { expired: false, urgent: false, label: '24h window tracking pending' };
  }
  const remMs = expMs - Date.now();
  if (remMs <= 0) {
    return {
      expired: true,
      urgent: true,
      label:
        platform === 'whatsapp'
          ? '24h API window expired · Reply from WhatsApp Phone App'
          : '24h DM window expired · Wait for client message',
    };
  }
  const totalMins = Math.floor(remMs / 60_000);
  const hrs = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  return {
    expired: false,
    urgent: hrs < 3,
    label: hrs > 0 ? `${hrs}h ${mins}m left to reply` : `${Math.max(1, mins)}m left to reply`,
  };
}

function getCategoryBadgeInfo(item: CrmConversationItem): { label: string; className: string } {
  if (item.categoryTag === 'complaint') {
    return { label: 'Complaint', className: 'border-rose-200 bg-rose-50 text-rose-800' };
  }
  if (item.categoryTag === 'question') {
    return { label: 'Question', className: 'border-amber-200 bg-amber-50 text-amber-900' };
  }
  if (item.categoryTag === 'no_reply') {
    return { label: 'No Reply Alert', className: 'border-orange-200 bg-orange-50 text-orange-900' };
  }
  if (item.handoffReason.toLowerCase().includes('phone app') || item.handoffReason.toLowerCase().includes('whatsapp business app')) {
    return { label: 'Phone App Reply', className: 'border-emerald-200 bg-emerald-50 text-emerald-800' };
  }
  if (item.queue === 'needs_human') {
    return { label: 'Staff Active', className: 'border-rose-200 bg-rose-50 text-rose-800' };
  }
  if (item.queue === 'bot_active') {
    return { label: 'Bot Handling · Leave Alone', className: 'border-emerald-200 bg-emerald-50 text-emerald-800' };
  }
  if (item.categoryTag === 'booked') {
    return { label: 'Booked', className: 'border-sky-200 bg-sky-50 text-sky-800' };
  }
  return { label: 'Resolved', className: 'border-stone-200 bg-stone-100 text-stone-700' };
}

export function AdminCrmTab({
  provider,
  services,
  offers,
  teamMembers,
  canManageSettings,
  canManageBookings,
  syncPulseKey,
  initialSubTab = 'inbox',
  initialPlatform = 'whatsapp',
  igCallback,
  waCallback,
  igSyncQuery,
  igRuleDraft,
  onClearIgRuleDraft,
  onOpenUpgrade,
  adminFetch,
  onMutateBooking,
  onBookFromCrm,
  onSaved,
  onError,
  onNeedsHumanCountChange,
}: {
  provider: Provider;
  services: Service[];
  offers: Service[];
  teamMembers: StoreTeamMember[];
  canManageSettings: boolean;
  canManageBookings: boolean;
  syncPulseKey: number;
  initialSubTab?: CrmSubTab;
  initialPlatform?: DmChannelPlatform;
  igCallback: boolean;
  waCallback: boolean;
  igSyncQuery: string;
  igRuleDraft: { offer: Service; triggerType: IgAutomationTriggerType; nonce: number } | null;
  onClearIgRuleDraft: () => void;
  onOpenUpgrade: (feature?: string) => void;
  adminFetch: AuthedFetcher;
  onMutateBooking: (id: string, action: BookingMutationAction) => Promise<void>;
  onBookFromCrm: (prefill: Omit<ExternalManualBookingPrefill, 'nonce'>) => void;
  onSaved: (msg: string) => Promise<void>;
  onError: (msg: string) => void;
  onNeedsHumanCountChange?: (count: number) => void;
}) {
  const isPro = isProviderProActive(provider);

  const [subTab, setSubTab] = useState<CrmSubTab>(() => {
    if (!canManageSettings && initialSubTab !== 'inbox') return 'inbox';
    return initialSubTab;
  });
  const [setupChannel, setSetupChannel] = useState<DmChannelPlatform>(initialPlatform);

  useEffect(() => {
    if (canManageSettings) {
      setSubTab(initialSubTab);
      setSetupChannel(initialPlatform);
    }
  }, [canManageSettings, initialPlatform, initialSubTab]);

  useEffect(() => {
    if (igRuleDraft && canManageSettings) {
      setSubTab('automation');
      setSetupChannel('instagram');
    }
  }, [canManageSettings, igRuleDraft]);

  // Shared delay configuration state per platform section
  const [greetingFollowupMinutes, setGreetingFollowupMinutes] = useState(
    String(provider.greetingFollowupMinutes ?? 5),
  );
  const [savingDelay, setSavingDelay] = useState(false);

  async function saveDelay(e: FormEvent, label: string) {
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
      await onSaved(`${label} follow-up delay updated!`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setSavingDelay(false);
    }
  }

  // CRM Inbox state
  const [inboxData, setInboxData] = useState<CrmInboxResponse | null>(null);
  const [inboxLoading, setInboxLoading] = useState(false);
  const [queueFilter, setQueueFilter] = useState<CrmInboxQueue>('all');
  const [platformFilter, setPlatformFilter] = useState<'all' | DmChannelPlatform>('all');
  const [assigneeFilter, setAssigneeFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [composerMode, setComposerMode] = useState<'reply' | 'note'>('reply');
  const [draftText, setDraftText] = useState('');
  const [sendingMsg, setSendingMsg] = useState(false);
  const [actionBusy, setActionBusy] = useState('');
  const [composerFeedback, setComposerFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [customTagInput, setCustomTagInput] = useState('');
  const [confirmingBookingId, setConfirmingBookingId] = useState('');

  const messagesScrollRef = useRef<HTMLDivElement | null>(null);

  const loadInbox = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!isPro) {
        setInboxLoading(false);
        return;
      }
      if (!opts?.silent) setInboxLoading(true);
      try {
        const params = new URLSearchParams();
        if (queueFilter !== 'all') params.set('queue', queueFilter);
        if (platformFilter !== 'all') params.set('platform', platformFilter);
        if (assigneeFilter) params.set('assignee', assigneeFilter);
        if (searchQuery.trim()) params.set('search', searchQuery.trim());
        const res = await adminFetch(`/api/admin/crm/inbox?${params.toString()}`, {
          cache: 'no-store',
        });
        if (!res.ok) {
          if (res.status !== 402 && !opts?.silent) {
            const errJson = (await res.json().catch(() => ({}))) as { error?: string };
            onError(errJson.error || 'Could not load CRM inbox.');
          }
          return;
        }
        const data = (await res.json()) as CrmInboxResponse;
        setInboxData(data);
        onNeedsHumanCountChange?.(data.counts.needsHuman);
        setSelectedId((cur) => {
          if (cur && data.conversations.some((c) => c.id === cur)) return cur;
          const firstNeedsHuman = data.conversations.find((c) => c.queue === 'needs_human');
          return firstNeedsHuman?.id ?? data.conversations[0]?.id ?? '';
        });
      } catch {
        // Keep last state cleanly on transient error.
      } finally {
        if (!opts?.silent) setInboxLoading(false);
      }
    },
    [adminFetch, assigneeFilter, isPro, onError, onNeedsHumanCountChange, platformFilter, queueFilter, searchQuery],
  );

  useEffect(() => {
    if (subTab === 'inbox') {
      void loadInbox();
    }
  }, [loadInbox, subTab, syncPulseKey]);

  const conversations = useMemo(() => inboxData?.conversations ?? [], [inboxData]);
  const selected = useMemo(
    () => conversations.find((c) => c.id === selectedId) ?? conversations[0] ?? null,
    [conversations, selectedId],
  );

  const selectedMessageKey = selected?.recentMessages?.length
    ? `${selected.id}:${selected.recentMessages.length}:${selected.recentMessages[selected.recentMessages.length - 1]?.id}`
    : selected?.id ?? '';

  useEffect(() => {
    const el = messagesScrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [selectedMessageKey]);

  const handleSelectThread = async (item: CrmConversationItem) => {
    setSelectedId(item.id);
    setComposerFeedback(null);
    if (item.unreadCount > 0) {
      setInboxData((cur) =>
        cur
          ? {
              ...cur,
              counts: { ...cur.counts, unreadTotal: Math.max(0, cur.counts.unreadTotal - item.unreadCount) },
              conversations: cur.conversations.map((c) =>
                c.id === item.id ? { ...c, unreadCount: 0 } : c,
              ),
            }
          : cur,
      );
      await adminFetch(`/api/admin/crm/inbox/${encodeURIComponent(item.id)}/read`, {
        method: 'POST',
      }).catch(() => {});
    }
  };

  const applyUpdatedConversation = (updated: CrmConversationItem | undefined) => {
    if (!updated) return;
    setInboxData((cur) => {
      if (!cur) return cur;
      const exists = cur.conversations.some((c) => c.id === updated.id);
      const nextConvos = exists
        ? cur.conversations.map((c) => (c.id === updated.id ? updated : c))
        : [updated, ...cur.conversations];
      return { ...cur, conversations: nextConvos };
    });
  };

  async function runThreadAction(
    convoId: string,
    endpoint: 'takeover' | 'resume' | 'resolve',
    bodyObj?: Record<string, unknown>,
    successMsg?: string,
  ) {
    if (actionBusy) return;
    setActionBusy(endpoint);
    setComposerFeedback(null);
    try {
      const res = await adminFetch(`/api/admin/crm/inbox/${encodeURIComponent(convoId)}/${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyObj ?? {}),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        conversation?: CrmConversationItem;
      };
      if (!res.ok) throw new Error(data.error || `Failed to run ${endpoint}.`);
      applyUpdatedConversation(data.conversation);
      if (successMsg) setComposerFeedback({ kind: 'ok', text: successMsg });
      void loadInbox({ silent: true });
    } catch (err) {
      setComposerFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Action failed.',
      });
    } finally {
      setActionBusy('');
    }
  }

  async function handleAssignPatch(
    convoId: string,
    patch: { assignedTeamMemberId?: string; tags?: string[] },
  ) {
    try {
      const res = await adminFetch(`/api/admin/crm/inbox/${encodeURIComponent(convoId)}/assign`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        conversation?: CrmConversationItem;
      };
      if (!res.ok) throw new Error(data.error || 'Could not update chat assignment.');
      applyUpdatedConversation(data.conversation);
      void loadInbox({ silent: true });
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Update failed.');
    }
  }

  async function handleComposerSubmit(e: FormEvent) {
    e.preventDefault();
    if (!selected || sendingMsg || !draftText.trim()) return;
    setSendingMsg(true);
    setComposerFeedback(null);
    const cleanText = draftText.trim();
    try {
      const endpoint = composerMode === 'note' ? 'note' : 'reply';
      const res = await adminFetch(
        `/api/admin/crm/inbox/${encodeURIComponent(selected.id)}/${endpoint}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: cleanText }),
        },
      );
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        conversation?: CrmConversationItem;
      };
      if (!res.ok) throw new Error(data.error || 'Failed to send message.');
      setDraftText('');
      applyUpdatedConversation(data.conversation);
      setComposerFeedback({
        kind: 'ok',
        text:
          composerMode === 'note'
            ? 'Private internal note added (visible to staff only).'
            : `Sent on ${selected.platform === 'whatsapp' ? 'WhatsApp' : 'Instagram DM'} · AI stays paused until resumed.`,
      });
      void loadInbox({ silent: true });
    } catch (err) {
      setComposerFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Send failed.',
      });
    } finally {
      setSendingMsg(false);
    }
  }

  const activeStaffOptions = useMemo(
    () => teamMembers.filter((m) => m.isActive),
    [teamMembers],
  );

  const counts = inboxData?.counts ?? {
    needsHuman: 0,
    botActive: 0,
    bookedResolved: 0,
    all: 0,
    unreadTotal: 0,
    whatsappCount: 0,
    instagramCount: 0,
  };

  return (
    <div className="space-y-5">
      {/* Unified CRM Top Header & Organized Sub-Tabs */}
      <section className="rounded-2xl border border-stone-200 bg-white p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="flex -space-x-2 pt-0.5">
              <span className="rounded-xl bg-white p-1 shadow-sm ring-1 ring-stone-200">
                <WhatsAppBrandIcon size={22} />
              </span>
              <span className="rounded-xl bg-white p-1 shadow-sm ring-1 ring-stone-200">
                <InstagramBrandIcon size={22} />
              </span>
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-xl font-medium text-ink">CRM &amp; Messaging Hub</h2>
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${
                    isPro
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                      : 'border-amber-300 bg-amber-50 text-amber-900'
                  }`}
                >
                  {isPro ? <Crown size={11} /> : <Lock size={11} />}
                  {isPro ? 'Pro · Shared Team Access' : `Zahya Pro · ${PRO_PLAN_PRICE_EGP.toLocaleString('en-US')} EGP/mo`}
                </span>
              </div>
              <p className="mt-0.5 text-xs text-stone-600">
                Manage Instagram &amp; WhatsApp chats together — clear labels show which chats need staff vs. which ones automation is handling.
              </p>
            </div>
          </div>

          {/* Connected Channel Status Pills */}
          {inboxData?.connectedChannels && (
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-stone-200 bg-stone-50 px-2.5 py-1 font-medium text-ink">
                <WhatsAppBrandIcon size={14} />
                <span>WhatsApp:</span>
                <b className={inboxData.connectedChannels.whatsapp.connected ? 'text-emerald-700' : 'text-stone-500'}>
                  {inboxData.connectedChannels.whatsapp.connected
                    ? inboxData.connectedChannels.whatsapp.igHandle || 'Connected'
                    : 'Not connected'}
                </b>
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-stone-200 bg-stone-50 px-2.5 py-1 font-medium text-ink">
                <InstagramBrandIcon size={14} />
                <span>Instagram:</span>
                <b className={inboxData.connectedChannels.instagram.connected ? 'text-emerald-700' : 'text-stone-500'}>
                  {inboxData.connectedChannels.instagram.connected
                    ? inboxData.connectedChannels.instagram.igHandle || 'Connected'
                    : 'Not connected'}
                </b>
              </span>
            </div>
          )}
        </div>

        {/* CRM Sub-Tab Navigation */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-stone-100 pt-3">
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setSubTab('inbox')}
              className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
                subTab === 'inbox'
                  ? 'bg-ink text-white shadow-sm'
                  : 'border border-stone-200 bg-stone-50 text-stone-700 hover:bg-stone-100'
              }`}
            >
              <Inbox size={14} />
              <span>Unified Inbox</span>
              {counts.needsHuman > 0 && (
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                    subTab === 'inbox' ? 'bg-rose-500 text-white' : 'bg-rose-100 text-rose-800'
                  }`}
                >
                  {counts.needsHuman} needs staff
                </span>
              )}
            </button>

            {canManageSettings && (
              <>
                <button
                  type="button"
                  onClick={() => setSubTab('connections')}
                  className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
                    subTab === 'connections'
                      ? 'bg-ink text-white shadow-sm'
                      : 'border border-stone-200 bg-stone-50 text-stone-700 hover:bg-stone-100'
                  }`}
                >
                  <Link2 size={14} />
                  <span>Connected Accounts &amp; Quotas</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSubTab('automation')}
                  className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
                    subTab === 'automation'
                      ? 'bg-ink text-white shadow-sm'
                      : 'border border-stone-200 bg-stone-50 text-stone-700 hover:bg-stone-100'
                  }`}
                >
                  <MessageSquareText size={14} />
                  <span>Messages &amp; Automation</span>
                </button>
              </>
            )}
          </div>

          {subTab === 'inbox' && isPro && (
            <button
              type="button"
              onClick={() => void loadInbox()}
              disabled={inboxLoading}
              className="inline-flex items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50 disabled:opacity-50"
            >
              <RefreshCw size={13} className={inboxLoading ? 'animate-spin' : ''} /> Sync Inbox
            </button>
          )}
        </div>
      </section>

      {/* SUB-TAB 1: UNIFIED CRM INBOX */}
      {subTab === 'inbox' && !isPro && (
        <section className="rounded-2xl border border-amber-300 bg-gradient-to-br from-amber-50 via-white to-stone-50 p-6 sm:p-8 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="max-w-xl space-y-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-300 bg-amber-100 px-3 py-1 text-[11px] font-bold text-amber-950">
                <Crown size={12} /> Zahya Pro CRM Feature · All Team Staff Included
              </span>
              <h3 className="font-display text-2xl font-medium text-ink">
                One Team Inbox for Instagram &amp; WhatsApp
              </h3>
              <p className="text-sm leading-6 text-stone-600">
                Give your whole team a shared inbox where urgent client questions, complaints, and mobile phone replies stand out immediately — while active bot bookings stay clearly locked with an &ldquo;AI Handling · Leave Alone&rdquo; shield.
              </p>
            </div>
            {canManageSettings ? (
              <button
                type="button"
                onClick={() => onOpenUpgrade('crm')}
                className="primary-button bg-ink px-5 py-2.5 text-xs"
              >
                <Sparkles size={14} /> Upgrade to Zahya Pro ({PRO_PLAN_PRICE_EGP.toLocaleString('en-US')} EGP/mo)
              </button>
            ) : (
              <div className="rounded-xl border border-amber-200 bg-white px-4 py-3 text-xs text-stone-700">
                Ask your studio owner to activate <b>Zahya Pro</b> so all staff members can use the CRM Inbox.
              </div>
            )}
          </div>

          <div className="grid gap-3 sm:grid-cols-3 text-xs">
            <div className="rounded-xl border border-stone-200 bg-white p-4 space-y-1.5">
              <div className="flex items-center gap-2 font-semibold text-ink">
                <WhatsAppBrandIcon size={18} />
                <InstagramBrandIcon size={18} />
                <span>Unified Channel Badges</span>
              </div>
              <p className="text-stone-600">
                See real WhatsApp and Instagram icons on every chat, plus mobile phone Coexistence replies synced automatically.
              </p>
            </div>
            <div className="rounded-xl border border-stone-200 bg-white p-4 space-y-1.5">
              <div className="flex items-center gap-1.5 font-semibold text-ink">
                <Bot size={16} className="text-emerald-700" />
                <span>Clear AI vs. Human Triage</span>
              </div>
              <p className="text-stone-600">
                Staff know at a glance which chats are <b>Needs Staff</b> vs. <b>Bot Handling</b> so nobody interrupts live booking flows.
              </p>
            </div>
            <div className="rounded-xl border border-stone-200 bg-white p-4 space-y-1.5">
              <div className="flex items-center gap-1.5 font-semibold text-ink">
                <UserCheck size={16} className="text-sky-700" />
                <span>Staff Assignment &amp; Notes</span>
              </div>
              <p className="text-stone-600">
                Assign conversations to team members, add private staff notes, confirm receipts, and send QR passes in one click.
              </p>
            </div>
          </div>
        </section>
      )}

      {subTab === 'inbox' && isPro && (
        <div className="space-y-4">
          {/* Queue Triage + Channel Filter Bar */}
          <div className="rounded-2xl border border-stone-200 bg-white p-3.5 sm:p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              {/* Triage Queues */}
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => setQueueFilter('needs_human')}
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                    queueFilter === 'needs_human'
                      ? 'border-rose-600 bg-rose-600 text-white'
                      : 'border-rose-200 bg-rose-50/70 text-rose-900 hover:bg-rose-100'
                  }`}
                >
                  <Hand size={13} />
                  <span>Needs Staff</span>
                  <span className="rounded-full bg-black/15 px-1.5 py-0.5 text-[10px] font-bold">
                    {counts.needsHuman}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setQueueFilter('bot_active')}
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                    queueFilter === 'bot_active'
                      ? 'border-emerald-700 bg-emerald-700 text-white'
                      : 'border-emerald-200 bg-emerald-50/70 text-emerald-900 hover:bg-emerald-100'
                  }`}
                >
                  <Bot size={13} />
                  <span>Bot Handling (Leave Alone)</span>
                  <span className="rounded-full bg-black/15 px-1.5 py-0.5 text-[10px] font-bold">
                    {counts.botActive}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setQueueFilter('booked_resolved')}
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                    queueFilter === 'booked_resolved'
                      ? 'border-sky-700 bg-sky-700 text-white'
                      : 'border-sky-200 bg-sky-50/70 text-sky-900 hover:bg-sky-100'
                  }`}
                >
                  <CheckCircle2 size={13} />
                  <span>Booked / Done</span>
                  <span className="rounded-full bg-black/15 px-1.5 py-0.5 text-[10px] font-bold">
                    {counts.bookedResolved}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setQueueFilter('all')}
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                    queueFilter === 'all'
                      ? 'border-ink bg-ink text-white'
                      : 'border-stone-200 bg-stone-50 text-stone-700 hover:bg-stone-100'
                  }`}
                >
                  <span>All ({counts.all})</span>
                </button>
              </div>

              {/* Channel Filter Chips with Real Icons */}
              <div className="inline-flex rounded-xl border border-stone-200 bg-stone-50 p-1 text-xs">
                <button
                  type="button"
                  onClick={() => setPlatformFilter('all')}
                  className={`rounded-lg px-2.5 py-1 font-semibold transition ${
                    platformFilter === 'all' ? 'bg-ink text-white shadow-sm' : 'text-stone-600 hover:text-ink'
                  }`}
                >
                  All
                </button>
                <button
                  type="button"
                  onClick={() => setPlatformFilter('whatsapp')}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 font-semibold transition ${
                    platformFilter === 'whatsapp'
                      ? 'bg-emerald-600 text-white shadow-sm'
                      : 'text-stone-700 hover:bg-white'
                  }`}
                >
                  <WhatsAppBrandIcon size={14} /> WhatsApp ({counts.whatsappCount})
                </button>
                <button
                  type="button"
                  onClick={() => setPlatformFilter('instagram')}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 font-semibold transition ${
                    platformFilter === 'instagram'
                      ? 'bg-pink-600 text-white shadow-sm'
                      : 'text-stone-700 hover:bg-white'
                  }`}
                >
                  <InstagramBrandIcon size={14} /> Instagram ({counts.instagramCount})
                </button>
              </div>
            </div>

            {/* Search & Staff Assignee Filter */}
            <div className="grid gap-2 sm:grid-cols-[1fr_220px]">
              <div className="relative">
                <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-stone-400" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search client name, @username, phone number, message, booking ID, or tag…"
                  className="w-full rounded-xl border border-stone-200 bg-stone-50/70 py-2 pl-9 pr-3 text-xs text-ink placeholder:text-stone-400 focus:border-ink focus:bg-white focus:outline-none"
                />
              </div>
              <select
                value={assigneeFilter}
                onChange={(e) => setAssigneeFilter(e.target.value)}
                className="rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs font-medium text-ink"
              >
                <option value="">All staff members</option>
                <option value="__unassigned__">Unassigned only</option>
                {activeStaffOptions.map((m) => (
                  <option key={m.id} value={m.id}>
                    Assigned: {m.displayName}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* 3-Pane Split Workspace */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-[310px_minmax(0,1fr)_270px]">
            {/* LEFT PANE: CONVERSATIONS LIST */}
            <div className="rounded-2xl border border-stone-200 bg-white overflow-hidden flex flex-col max-h-[680px]">
              <div className="border-b border-stone-100 bg-stone-50/70 px-3.5 py-2.5 flex items-center justify-between text-[11px] font-semibold text-stone-600">
                <span>Conversations ({conversations.length})</span>
                {counts.unreadTotal > 0 && (
                  <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-bold text-rose-800">
                    {counts.unreadTotal} unread
                  </span>
                )}
              </div>

              {inboxLoading && conversations.length === 0 ? (
                <div className="p-4 space-y-2.5">
                  <div className="h-16 animate-pulse rounded-xl bg-stone-100" />
                  <div className="h-16 animate-pulse rounded-xl bg-stone-100" />
                  <div className="h-16 animate-pulse rounded-xl bg-stone-100" />
                </div>
              ) : conversations.length === 0 ? (
                <div className="p-6 text-center text-xs text-stone-500 space-y-2">
                  <Inbox size={24} className="mx-auto text-stone-300" />
                  <p className="font-medium text-ink">No conversations match these filters</p>
                  <p>
                    Connect WhatsApp or Instagram in <b>Connected Accounts</b>, or switch queue tabs above.
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-stone-100 overflow-y-auto flex-1">
                  {conversations.map((item) => {
                    const isSelected = selected?.id === item.id;
                    const badge = getCategoryBadgeInfo(item);
                    const subHandle =
                      item.platform === 'whatsapp'
                        ? item.senderUsername || item.senderId
                        : item.senderUsername
                          ? `@${item.senderUsername.replace(/^@+/, '')}`
                          : item.senderId;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => void handleSelectThread(item)}
                        className={`w-full text-left p-3 transition flex items-start gap-2.5 border-l-4 ${
                          isSelected
                            ? 'border-l-ink bg-stone-50'
                            : item.queue === 'needs_human'
                              ? 'border-l-rose-400 hover:bg-rose-50/30'
                              : item.queue === 'bot_active'
                                ? 'border-l-emerald-400 hover:bg-emerald-50/20'
                                : 'border-l-transparent hover:bg-stone-50'
                        }`}
                      >
                        <ChannelAvatarWithBadge name={item.senderName} platform={item.platform} size="sm" />
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="truncate text-xs font-semibold text-ink">{item.senderName}</span>
                            <div className="flex items-center gap-1 shrink-0">
                              {item.unreadCount > 0 && (
                                <span className="grid h-4 min-w-[16px] place-items-center rounded-full bg-rose-600 px-1 text-[10px] font-bold text-white">
                                  {item.unreadCount}
                                </span>
                              )}
                              <span className="text-[10px] text-stone-400">
                                {formatRelativeTimeShort(item.lastMessageAt)}
                              </span>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-1">
                            <span className={`rounded-full border px-1.5 py-0.5 text-[10px] font-semibold ${badge.className}`}>
                              {badge.label}
                            </span>
                            {item.assignedStaffName && (
                              <span className="rounded-full border border-stone-200 bg-white px-1.5 py-0.5 text-[10px] font-medium text-stone-600">
                                → {item.assignedStaffName}
                              </span>
                            )}
                          </div>

                          <p className="truncate text-[11px] text-stone-600">
                            {item.lastMessageText || item.journeyStageLabel}
                          </p>
                          {subHandle && (
                            <p className="truncate text-[10px] text-stone-400">{subHandle}</p>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* CENTER PANE: LIVE CONVERSATION & SAFE COMPOSER */}
            <div className="rounded-2xl border border-stone-200 bg-white flex flex-col max-h-[680px] min-h-[460px] overflow-hidden">
              {!selected ? (
                <div className="grid flex-1 place-items-center p-8 text-center text-xs text-stone-500">
                  <div className="space-y-2 max-w-xs">
                    <ChannelBrandIcon platform="whatsapp" size={28} className="mx-auto" />
                    <p className="text-sm font-semibold text-ink">Select a conversation</p>
                    <p>
                      Chats tagged <b className="text-rose-700">Needs Staff</b> are waiting for your team. Chats tagged <b className="text-emerald-700">Bot Handling</b> run automatically.
                    </p>
                  </div>
                </div>
              ) : (
                (() => {
                  const windowStatus = describeWindowCountdown(selected.windowExpiresAt, selected.platform);
                  const badge = getCategoryBadgeInfo(selected);
                  const isBotActive = selected.queue === 'bot_active';
                  const msgs = selected.recentMessages ?? [];
                  return (
                    <>
                      {/* Thread Header */}
                      <div className="border-b border-stone-200 bg-stone-50/60 px-4 py-3 flex flex-wrap items-center justify-between gap-2.5">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <ChannelAvatarWithBadge
                            name={selected.senderName}
                            platform={selected.platform}
                            size="sm"
                          />
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate text-sm font-semibold text-ink">
                                {selected.senderName}
                              </span>
                              <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${badge.className}`}>
                                {badge.label}
                              </span>
                            </div>
                            <p className="truncate text-[11px] text-stone-500">
                              {selected.platform === 'whatsapp' ? 'WhatsApp Business' : 'Instagram DM'}
                              {selected.senderUsername
                                ? ` · ${selected.platform === 'whatsapp' ? selected.senderUsername : `@${selected.senderUsername.replace(/^@+/, '')}`}`
                                : selected.senderId
                                  ? ` · ${selected.senderId}`
                                  : ''}
                            </p>
                          </div>
                        </div>

                        {/* Actions & 24h Clock */}
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[10px] font-semibold ${
                              windowStatus.expired
                                ? 'border-rose-200 bg-rose-50 text-rose-800'
                                : windowStatus.urgent
                                  ? 'border-amber-200 bg-amber-50 text-amber-900'
                                  : 'border-emerald-200 bg-emerald-50 text-emerald-800'
                            }`}
                          >
                            <Clock size={11} /> {windowStatus.label}
                          </span>

                          {isBotActive ? (
                            <button
                              type="button"
                              disabled={Boolean(actionBusy)}
                              onClick={() =>
                                void runThreadAction(
                                  selected.id,
                                  'takeover',
                                  undefined,
                                  'AI paused — you have taken over this conversation.',
                                )
                              }
                              className="inline-flex items-center gap-1 rounded-xl border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[11px] font-semibold text-amber-950 hover:bg-amber-100 disabled:opacity-50"
                            >
                              <Hand size={12} /> Take Over Chat
                            </button>
                          ) : selected.queue === 'needs_human' ? (
                            <>
                              <button
                                type="button"
                                disabled={Boolean(actionBusy)}
                                onClick={() =>
                                  void runThreadAction(
                                    selected.id,
                                    'resume',
                                    undefined,
                                    'Automation resumed for this chat.',
                                  )
                                }
                                className="inline-flex items-center gap-1 rounded-xl border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
                              >
                                <Bot size={12} /> Resume AI
                              </button>
                              <button
                                type="button"
                                disabled={Boolean(actionBusy)}
                                onClick={() =>
                                  void runThreadAction(
                                    selected.id,
                                    'resolve',
                                    { resolved: true },
                                    'Conversation marked resolved.',
                                  )
                                }
                                className="inline-flex items-center gap-1 rounded-xl border border-stone-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-ink hover:bg-stone-100 disabled:opacity-50"
                              >
                                <Check size={12} /> Mark Done
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              disabled={Boolean(actionBusy)}
                              onClick={() =>
                                void runThreadAction(
                                  selected.id,
                                  'resolve',
                                  { resolved: false },
                                  'Conversation reopened for staff follow-up.',
                                )
                              }
                              className="inline-flex items-center gap-1 rounded-xl border border-stone-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-ink hover:bg-stone-100 disabled:opacity-50"
                            >
                              <RotateCcw size={12} /> Reopen
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Bot Guard / Handoff Reason Banner */}
                      {isBotActive ? (
                        <div className="border-b border-emerald-200 bg-emerald-50/70 px-4 py-2 text-[11px] text-emerald-950 flex flex-wrap items-center justify-between gap-2">
                          <span>
                            🤖 <b>Automation is actively handling this client</b> ({selected.journeyStageLabel}). Leave alone unless they get stuck.
                          </span>
                          <button
                            type="button"
                            onClick={() => void runThreadAction(selected.id, 'takeover')}
                            className="font-bold underline hover:no-underline"
                          >
                            Take Over Now
                          </button>
                        </div>
                      ) : selected.handoffReason ? (
                        <div className="border-b border-amber-200 bg-amber-50/70 px-4 py-2 text-[11px] text-amber-950">
                          <b>Reason in staff queue:</b> {selected.handoffReason}
                        </div>
                      ) : null}

                      {/* Timeline */}
                      <div ref={messagesScrollRef} className="flex-1 overflow-y-auto p-4 space-y-2.5 bg-stone-50/40">
                        {msgs.length === 0 ? (
                          <p className="py-10 text-center text-xs text-stone-400">
                            No messages recorded in this thread yet.
                          </p>
                        ) : (
                          msgs.map((msg) => {
                            if (msg.senderRole === 'note') {
                              return (
                                <div key={msg.id} className="flex justify-center">
                                  <div className="max-w-[85%] rounded-xl border border-dashed border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950 space-y-0.5">
                                    <div className="flex items-center gap-1.5 text-[10px] font-bold text-amber-800">
                                      <NotebookPen size={11} />
                                      <span>Private Note · {msg.senderName}</span>
                                      <span className="font-normal text-amber-700/80">
                                        {formatRelativeTimeShort(msg.createdAt)}
                                      </span>
                                    </div>
                                    <p className="whitespace-pre-wrap break-words leading-5">{msg.bodyText}</p>
                                  </div>
                                </div>
                              );
                            }

                            const isInbound = msg.direction === 'inbound';
                            const isPhoneApp = msg.senderRole === 'phone_app';
                            const isBot = msg.senderRole === 'bot';
                            return (
                              <div
                                key={msg.id}
                                className={`flex flex-col ${isInbound ? 'items-start' : 'items-end'}`}
                              >
                                <div
                                  className={`max-w-[84%] rounded-2xl px-3.5 py-2 text-xs shadow-xs ${
                                    isInbound
                                      ? 'rounded-tl-sm border border-stone-200 bg-white text-ink'
                                      : isBot
                                        ? 'rounded-tr-sm border border-stone-200 bg-stone-100 text-stone-800'
                                        : isPhoneApp
                                          ? 'rounded-tr-sm border border-emerald-200 bg-emerald-50 text-emerald-950'
                                          : 'rounded-tr-sm bg-ink text-white'
                                  }`}
                                >
                                  <div
                                    className={`mb-0.5 flex items-center gap-1.5 text-[10px] font-semibold ${
                                      isInbound || isBot || isPhoneApp ? 'text-stone-500' : 'text-stone-300'
                                    }`}
                                  >
                                    {isPhoneApp && <ChannelBrandIcon platform={selected.platform} size={11} />}
                                    <span>
                                      {isInbound
                                        ? selected.senderName
                                        : isBot
                                          ? '🤖 Zahya AI'
                                          : isPhoneApp
                                            ? `${selected.platform === 'whatsapp' ? 'WhatsApp' : 'Instagram'} Phone App`
                                            : msg.senderName || 'Staff'}
                                    </span>
                                    <span className="font-normal opacity-75">
                                      {formatRelativeTimeShort(msg.createdAt)}
                                    </span>
                                  </div>
                                  <p className="whitespace-pre-wrap break-words leading-5">{msg.bodyText}</p>
                                </div>
                              </div>
                            );
                          })
                        )}
                      </div>

                      {/* Composer */}
                      <form onSubmit={handleComposerSubmit} className="border-t border-stone-200 bg-white p-3 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="inline-flex rounded-xl border border-stone-200 bg-stone-50 p-0.5 text-[11px]">
                            <button
                              type="button"
                              onClick={() => setComposerMode('reply')}
                              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 font-semibold transition ${
                                composerMode === 'reply' ? 'bg-ink text-white' : 'text-stone-600 hover:text-ink'
                              }`}
                            >
                              <ChannelBrandIcon platform={selected.platform} size={13} />
                              <span>Reply to Client</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setComposerMode('note')}
                              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 font-semibold transition ${
                                composerMode === 'note'
                                  ? 'bg-amber-500 text-white'
                                  : 'text-stone-600 hover:text-ink'
                              }`}
                            >
                              <NotebookPen size={12} /> Internal Staff Note
                            </button>
                          </div>

                          {composerMode === 'reply' && !isBotActive && (
                            <div className="flex flex-wrap gap-1">
                              {QUICK_REPLY_SNIPPETS.map((snip) => (
                                <button
                                  key={snip.label}
                                  type="button"
                                  onClick={() =>
                                    setDraftText((cur) => (cur ? `${cur}\n${snip.text}` : snip.text))
                                  }
                                  className="rounded-lg border border-stone-200 bg-stone-50 px-2 py-0.5 text-[10px] font-medium text-stone-700 hover:bg-stone-100"
                                >
                                  + {snip.label}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>

                        {composerMode === 'reply' && isBotActive ? (
                          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50/70 px-3 py-2.5 text-xs text-emerald-950">
                            <span className="flex items-center gap-1.5">
                              <ShieldAlert size={14} className="shrink-0 text-emerald-700" />
                              Reply locked while automation handles this client (you can still write an <b>Internal Note</b>).
                            </span>
                            <button
                              type="button"
                              onClick={() => void runThreadAction(selected.id, 'takeover')}
                              className="rounded-lg bg-ink px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-stone-800"
                            >
                              Take Over to Reply
                            </button>
                          </div>
                        ) : (
                          <div className="flex gap-2">
                            <textarea
                              rows={2}
                              value={draftText}
                              onChange={(e) => setDraftText(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' && !e.shiftKey) {
                                  e.preventDefault();
                                  if (draftText.trim() && !sendingMsg) {
                                    void handleComposerSubmit(e as unknown as FormEvent);
                                  }
                                }
                              }}
                              placeholder={
                                composerMode === 'note'
                                  ? 'Write a private note for your team (client never sees this)…'
                                  : `Reply live on ${selected.platform === 'whatsapp' ? 'WhatsApp' : 'Instagram DM'}…`
                              }
                              className={`flex-1 resize-none rounded-xl border px-3 py-2 text-xs text-ink focus:outline-none ${
                                composerMode === 'note'
                                  ? 'border-amber-300 bg-amber-50/40 focus:border-amber-500'
                                  : 'border-stone-200 bg-stone-50/60 focus:border-ink focus:bg-white'
                              }`}
                            />
                            <button
                              type="submit"
                              disabled={sendingMsg || !draftText.trim()}
                              className={`inline-flex items-center gap-1.5 self-end rounded-xl px-4 py-2.5 text-xs font-semibold text-white disabled:opacity-50 ${
                                composerMode === 'note' ? 'bg-amber-600 hover:bg-amber-700' : 'bg-ink hover:bg-stone-800'
                              }`}
                            >
                              <Send size={13} />
                              {sendingMsg ? 'Sending…' : composerMode === 'note' ? 'Save Note' : 'Send'}
                            </button>
                          </div>
                        )}

                        {composerFeedback && (
                          <p
                            className={`text-[11px] font-medium ${
                              composerFeedback.kind === 'err' ? 'text-rose-700' : 'text-emerald-700'
                            }`}
                          >
                            {composerFeedback.text}
                          </p>
                        )}
                      </form>
                    </>
                  );
                })()
              )}
            </div>

            {/* RIGHT PANE: CUSTOMER & BOOKING INSPECTOR */}
            <aside className="rounded-2xl border border-stone-200 bg-white p-4 space-y-4 max-h-[680px] overflow-y-auto">
              {!selected ? (
                <p className="text-xs text-stone-400 text-center py-6">
                  Select a thread to view client details, assign staff, manage tags, or confirm bookings.
                </p>
              ) : (
                <>
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <ChannelBrandIcon platform={selected.platform} size={16} />
                      <h3 className="text-xs font-bold uppercase tracking-wide text-stone-500">
                        Client Details
                      </h3>
                    </div>
                    <p className="text-sm font-semibold text-ink">{selected.senderName}</p>
                    <p className="text-xs text-stone-500">
                      {selected.platform === 'whatsapp'
                        ? selected.senderUsername || selected.senderId
                        : selected.senderUsername
                          ? `@${selected.senderUsername.replace(/^@+/, '')}`
                          : selected.senderId}
                    </p>
                    <p className="text-[11px] text-stone-600 pt-1">
                      Stage: <b className="text-ink">{selected.journeyStageLabel}</b>
                    </p>
                  </div>

                  {/* Staff Assignment */}
                  <div className="border-t border-stone-100 pt-3 space-y-1.5">
                    <label className="flex items-center gap-1.5 text-[11px] font-semibold text-stone-700">
                      <UserCheck size={13} /> Assign to Staff Member
                    </label>
                    <select
                      value={selected.assignedTeamMemberId}
                      onChange={(e) =>
                        void handleAssignPatch(selected.id, { assignedTeamMemberId: e.target.value })
                      }
                      className="w-full rounded-xl border border-stone-200 bg-stone-50 px-2.5 py-1.5 text-xs text-ink"
                    >
                      <option value="">Unassigned</option>
                      {activeStaffOptions.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.displayName} ({m.roleName})
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Custom Labels / Tags */}
                  <div className="border-t border-stone-100 pt-3 space-y-2">
                    <p className="flex items-center gap-1.5 text-[11px] font-semibold text-stone-700">
                      <Tag size={13} /> Chat Labels
                    </p>
                    {selected.crmTags.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {selected.crmTags.map((t) => (
                          <span
                            key={t}
                            className="inline-flex items-center gap-1 rounded-full border border-stone-300 bg-stone-100 px-2 py-0.5 text-[10px] font-semibold text-ink"
                          >
                            {t}
                            <button
                              type="button"
                              onClick={() =>
                                void handleAssignPatch(selected.id, {
                                  tags: selected.crmTags.filter((x) => x !== t),
                                })
                              }
                              aria-label={`Remove tag ${t}`}
                              className="text-stone-500 hover:text-rose-700"
                            >
                              <X size={10} />
                            </button>
                          </span>
                        ))}
                      </div>
                    )}
                    <div className="flex flex-wrap gap-1">
                      {PRESET_CRM_TAGS.filter((t) => !selected.crmTags.includes(t)).map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() =>
                            void handleAssignPatch(selected.id, {
                              tags: [...selected.crmTags, preset],
                            })
                          }
                          className="rounded-full border border-dashed border-stone-300 px-2 py-0.5 text-[10px] text-stone-600 hover:border-ink hover:text-ink"
                        >
                          + {preset}
                        </button>
                      ))}
                    </div>
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const val = customTagInput.trim();
                        if (!val) return;
                        setCustomTagInput('');
                        void handleAssignPatch(selected.id, {
                          tags: [...selected.crmTags, val],
                        });
                      }}
                      className="flex gap-1"
                    >
                      <input
                        value={customTagInput}
                        onChange={(e) => setCustomTagInput(e.target.value)}
                        placeholder="Custom label…"
                        maxLength={28}
                        className="min-w-0 flex-1 rounded-lg border border-stone-200 px-2.5 py-1 text-[11px] text-ink"
                      />
                      <button
                        type="submit"
                        disabled={!customTagInput.trim()}
                        className="rounded-lg border border-stone-200 bg-stone-50 px-2.5 py-1 text-[11px] font-semibold text-ink hover:bg-stone-100 disabled:opacity-40"
                      >
                        Add
                      </button>
                    </form>
                  </div>

                  {/* Linked Booking Card */}
                  <div className="border-t border-stone-100 pt-3 space-y-2.5">
                    <p className="text-[11px] font-bold uppercase tracking-wide text-stone-500">
                      Booking &amp; Quick Actions
                    </p>

                    {selected.linkedBooking ? (
                      <div className="rounded-xl border border-stone-200 bg-stone-50/70 p-3 space-y-2 text-xs">
                        <div className="flex items-start justify-between gap-2">
                          <span className="font-semibold text-ink">{selected.linkedBooking.serviceSummary}</span>
                          <span className="rounded-full border border-stone-200 bg-white px-2 py-0.5 text-[10px] font-semibold capitalize text-ink">
                            {selected.linkedBooking.bookingStatus}
                          </span>
                        </div>
                        <p className="text-[11px] text-stone-600">
                          {selected.linkedBooking.bookingDate} · {selected.linkedBooking.startTime}–{selected.linkedBooking.endTime}
                        </p>
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="font-medium text-ink">
                            {formatCurrency(selected.linkedBooking.totalPrice, selected.linkedBooking.currency)}
                          </span>
                          <span className="text-stone-500 capitalize">
                            Deposit: {selected.linkedBooking.depositStatus.replace('_', ' ')}
                          </span>
                        </div>

                        {selected.linkedBooking.bookingStatus === 'pending' && canManageBookings && (
                          <button
                            type="button"
                            disabled={confirmingBookingId === selected.linkedBooking.id}
                            onClick={async () => {
                              setConfirmingBookingId(selected.linkedBooking!.id);
                              try {
                                await onMutateBooking(selected.linkedBooking!.id, 'confirm');
                                await loadInbox({ silent: true });
                              } finally {
                                setConfirmingBookingId('');
                              }
                            }}
                            className="w-full rounded-lg bg-emerald-700 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                          >
                            {confirmingBookingId === selected.linkedBooking.id
                              ? 'Confirming & Sending QR…'
                              : 'Confirm & Send QR Pass'}
                          </button>
                        )}

                        {selected.linkedBooking.qrToken && (
                          <a
                            href={`/check-in/${encodeURIComponent(selected.linkedBooking.qrToken)}`}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex w-full items-center justify-center gap-1 rounded-lg border border-stone-200 bg-white py-1.5 text-[11px] font-semibold text-ink hover:bg-stone-50"
                          >
                            <ExternalLink size={11} /> View QR Check-In Pass
                          </a>
                        )}
                      </div>
                    ) : (
                      <p className="text-[11px] text-stone-500">
                        No booking linked to this client yet.
                      </p>
                    )}

                    {canManageBookings && (
                      <button
                        type="button"
                        onClick={() => {
                          const contact =
                            selected.platform === 'whatsapp'
                              ? selected.senderUsername || selected.senderId
                              : selected.senderUsername
                                ? `@${selected.senderUsername.replace(/^@+/, '')}`
                                : `ig:${selected.senderId}`;
                          onBookFromCrm({
                            clientName: selected.senderName,
                            contact,
                            serviceIds: selected.draftServiceId
                              ? selected.draftServiceId.split(',').map((s) => s.trim()).filter(Boolean)
                              : [],
                            date: selected.draftDate || undefined,
                            time: selected.draftTime || undefined,
                            notes: `Booked from CRM (${selected.platform === 'whatsapp' ? 'WhatsApp' : 'Instagram'}: ${contact})`,
                            fromHandoffThreadId: selected.id,
                          });
                        }}
                        className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-ink px-3 py-2 text-xs font-semibold text-white hover:bg-stone-800"
                      >
                        <CalendarPlus size={13} /> Book Appointment for Client
                      </button>
                    )}
                  </div>
                </>
              )}
            </aside>
          </div>
        </div>
      )}

      {/* SUB-TAB 2: CONNECTED PLATFORMS & 1,000 WHATSAPP QUOTA COUNTER */}
      {subTab === 'connections' && canManageSettings && (
        <div className="space-y-6">
          <InstagramConnectCard
            storeName={provider.name}
            platform="whatsapp"
            isPro={isPro}
            proExpiresAt={provider.proExpiresAt}
            onOpenUpgrade={() => onOpenUpgrade('whatsapp')}
            adminFetch={adminFetch}
            igCallback={waCallback}
            igSyncQuery={igSyncQuery}
            onStatusChanged={async (msg) => {
              await onSaved(msg);
              void loadInbox({ silent: true });
            }}
            onError={onError}
          />

          <InstagramConnectCard
            storeName={provider.name}
            platform="instagram"
            isPro={isPro}
            proExpiresAt={provider.proExpiresAt}
            onOpenUpgrade={() => onOpenUpgrade('instagram')}
            adminFetch={adminFetch}
            igCallback={igCallback}
            igSyncQuery={igSyncQuery}
            onStatusChanged={async (msg) => {
              await onSaved(msg);
              void loadInbox({ silent: true });
            }}
            onError={onError}
          />
        </div>
      )}

      {/* SUB-TAB 3: ORGANIZED AUTOMATION & MESSAGE TEMPLATES */}
      {subTab === 'automation' && canManageSettings && (
        <div className="space-y-5">
          {/* Clean Platform Switcher */}
          <div className="rounded-2xl border border-stone-200 bg-white p-3.5 sm:p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-stone-700">
              <Settings2 size={15} />
              <span>Choose platform to customize automated replies &amp; rules:</span>
            </div>
            <div className="inline-flex rounded-xl border border-stone-200 bg-stone-50 p-1">
              <button
                type="button"
                onClick={() => setSetupChannel('whatsapp')}
                className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition ${
                  setupChannel === 'whatsapp'
                    ? 'bg-emerald-700 text-white shadow-sm'
                    : 'text-stone-700 hover:bg-white'
                }`}
              >
                <WhatsAppBrandIcon size={16} /> WhatsApp Flow &amp; Replies
              </button>
              <button
                type="button"
                onClick={() => setSetupChannel('instagram')}
                className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition ${
                  setupChannel === 'instagram'
                    ? 'bg-pink-600 text-white shadow-sm'
                    : 'text-stone-700 hover:bg-white'
                }`}
              >
                <InstagramBrandIcon size={16} /> Instagram DM &amp; Growth
              </button>
            </div>
          </div>

          {setupChannel === 'whatsapp' ? (
            <div className="space-y-6">
              <section className="rounded-2xl border border-stone-200 bg-white p-5 sm:p-6 space-y-3">
                <h3 className="flex items-center gap-2 font-display text-lg font-medium">
                  <WhatsAppBrandIcon size={20} /> How WhatsApp Business Automation Works
                </h3>
                <div className="grid gap-3 text-xs text-stone-600 sm:grid-cols-3">
                  <div className="rounded-xl border border-stone-200 bg-stone-50/70 p-3.5 space-y-1">
                    <p className="font-semibold text-ink">1. 3 Green Buttons → Direct Booking</p>
                    <p>
                      Clients get 3 WhatsApp Quick Reply buttons (<b>Book Now</b> opens your Zahya booking page, plus <b>Questions</b> and <b>Cancel / Reschedule</b>).
                    </p>
                  </div>
                  <div className="rounded-xl border border-stone-200 bg-stone-50/70 p-3.5 space-y-1">
                    <p className="font-semibold text-ink">2. Auto Submission &amp; QR Button</p>
                    <p>
                      When a client submits a booking or sends a receipt, they get confirmation right in WhatsApp — and once approved, Zahya sends their <b>Open QR Pass</b> button.
                    </p>
                  </div>
                  <div className="rounded-xl border border-stone-200 bg-stone-50/70 p-3.5 space-y-1">
                    <p className="font-semibold text-ink">3. Mobile Phone Coexistence</p>
                    <p>
                      Replies typed from your WhatsApp Business phone app sync right into the CRM Inbox and pause the bot automatically so staff never clash with AI.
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

                <form onSubmit={(e) => void saveDelay(e, 'WhatsApp')} className="border-t border-stone-200 pt-5 space-y-3 text-xs">
                  <div>
                    <label className="block text-sm font-semibold text-ink">
                      WhatsApp no-reply handoff alert delay (minutes)
                    </label>
                    <p className="mt-1 text-xs leading-5 text-stone-600">
                      When a client receives the greeting menu and does not pick an option within this many minutes, Zahya flags them in <b>CRM → Needs Staff</b> (set to 0 to turn off).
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
          ) : (
            <IgGrowthPanel
              provider={provider}
              offers={offers}
              services={services}
              isPro={isPro}
              initialRuleDraft={igRuleDraft}
              onClearInitialRuleDraft={onClearIgRuleDraft}
              onOpenUpgrade={() => onOpenUpgrade('instagram')}
              adminFetch={adminFetch}
              onSaved={onSaved}
              onError={onError}
              autoMessagesExtra={
                <form onSubmit={(e) => void saveDelay(e, 'Instagram DM')} className="border-t border-stone-200 pt-5 space-y-3 text-xs">
                  <div>
                    <label className="block text-sm font-semibold text-ink">
                      Instagram DM no-reply handoff alert delay (minutes)
                    </label>
                    <p className="mt-1 text-xs leading-5 text-stone-600">
                      When a client receives the greeting menu on Instagram DM and does not pick an option within this many minutes, Zahya flags them in <b>CRM → Needs Staff</b> (set to 0 to turn off).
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
          )}
        </div>
      )}
    </div>
  );
}
