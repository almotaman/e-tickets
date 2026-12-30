import {
  AlertTriangle,
  Bot,
  CalendarPlus,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  Copy,
  ExternalLink,
  Hand,
  Inbox,
  Link2,
  MessageSquareText,
  NotebookPen,
  PanelRight,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Tag,
  UserCheck,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  getActiveBranches,
  getEligibleStaffForBranch,
  isItemAvailableAtBranch,
} from '../../shared/branches.ts';
import {
  classifyCrmPipelineBucket,
  computeCrmPipelineCounts,
  type CrmPipelineTab,
} from '../../shared/crmPipeline.ts';
import {
  computeMultiServiceQuote,
  formatCurrency,
  getServicePriceLines,
  resolveAvailableCurrencyLines,
} from '../../shared/pricing.ts';
import { PRO_PLAN_PRICE_EGP, isProviderProActive } from '../../shared/proPlan.ts';
import { getEligibleStaffForServices } from '../../shared/staffAllocation.ts';
import type {
  CrmConversationItem,
  CrmInboxResponse,
  DmChannelPlatform,
  IgAutomationTriggerType,
  Provider,
  Service,
  StoreTeamMember,
} from '../../shared/types.ts';
import type {
  BookingMutationAction,
  ExternalManualBookingPrefill,
  ManualBookingConflict,
  ManualBookingInput,
  ManualBookingResult,
} from './AdminScheduleCalendar.tsx';
import { DmMessageEditorCard } from './DmMessageEditorCard.tsx';
import { IgGrowthPanel } from './IgGrowthPanel.tsx';
import { InstagramConnectCard } from './InstagramConnectCard.tsx';
import {
  AnimatedEmptyTransition,
  FloatingSelectionToolbar,
  SkeletonTransition,
  SwipeActionRow,
  triggerParticleBurst,
  useElasticOverscroll,
} from './MotionPrimitives.tsx';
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
    return { expired: false, urgent: false, label: '24h window pending' };
  }
  const expMs = Date.parse(windowExpiresAt);
  if (!Number.isFinite(expMs)) {
    return { expired: false, urgent: false, label: '24h window pending' };
  }
  const remMs = expMs - Date.now();
  if (remMs <= 0) {
    return {
      expired: true,
      urgent: true,
      label:
        platform === 'whatsapp'
          ? 'Window expired · Reply from phone app'
          : '24h DM window expired',
    };
  }
  const totalMins = Math.floor(remMs / 60_000);
  const hrs = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  return {
    expired: false,
    urgent: hrs < 3,
    label: hrs > 0 ? `${hrs}h ${mins}m left` : `${Math.max(1, mins)}m left`,
  };
}

function getCategoryBadgeInfo(item: CrmConversationItem): { label: string; dotClass: string } {
  if (item.categoryTag === 'complaint') {
    return { label: 'Complaint', dotClass: 'bg-rose-600' };
  }
  if (item.categoryTag === 'question') {
    return { label: 'Question', dotClass: 'bg-amber-500' };
  }
  if (item.categoryTag === 'no_reply') {
    return { label: 'No Reply', dotClass: 'bg-amber-600' };
  }
  if (
    item.handoffReason.toLowerCase().includes('phone app') ||
    item.handoffReason.toLowerCase().includes('whatsapp business app')
  ) {
    return { label: 'Phone App', dotClass: 'bg-emerald-600' };
  }
  if (item.queue === 'needs_human') {
    return { label: 'Needs Reply', dotClass: 'bg-rose-600' };
  }
  const bucket = classifyCrmPipelineBucket(item);
  if (bucket === 'pending') {
    return { label: 'Pending', dotClass: 'bg-amber-500' };
  }
  if (bucket === 'cancelled') {
    return { label: 'Cancelled', dotClass: 'bg-stone-400' };
  }
  if (bucket === 'booked') {
    return { label: 'Booked', dotClass: 'bg-emerald-600' };
  }
  if (item.queue === 'bot_active') {
    return { label: 'Automated', dotClass: 'bg-stone-400' };
  }
  return { label: 'Resolved', dotClass: 'bg-stone-400' };
}

function bookingStatusDotClass(status: string): string {
  if (status === 'confirmed' || status === 'checked_in') return 'bg-emerald-600';
  if (status === 'pending') return 'bg-amber-500';
  if (status === 'completed') return 'bg-stone-700';
  if (status === 'cancelled') return 'bg-stone-400';
  return 'bg-stone-400';
}

function cairoTodayYmd(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const pick = (type: string) => parts.find((p) => p.type === type)?.value ?? '01';
  return `${pick('year')}-${pick('month')}-${pick('day')}`;
}

type CrmRightPaneMode = 'closed' | 'details' | 'book';

function CrmInlineBookingPanel({
  conversation,
  provider,
  services,
  offers,
  teamMembers,
  windowExpired,
  onCreateManualBooking,
  onBookingCreated,
  onClose,
}: {
  conversation: CrmConversationItem;
  provider: Provider;
  services: Service[];
  offers: Service[];
  teamMembers: StoreTeamMember[];
  windowExpired: boolean;
  onCreateManualBooking: (input: ManualBookingInput) => Promise<ManualBookingResult>;
  onBookingCreated: (res: ManualBookingResult) => Promise<void>;
  onClose: () => void;
}) {
  const activeBranches = useMemo(() => getActiveBranches(provider), [provider]);
  const defaultContact = useMemo(() => {
    if (conversation.platform === 'whatsapp') {
      return conversation.senderUsername || conversation.senderId || '';
    }
    if (conversation.senderUsername) {
      return `@${conversation.senderUsername.replace(/^@+/, '')}`;
    }
    return '';
  }, [conversation.platform, conversation.senderId, conversation.senderUsername]);

  const allBookableItems = useMemo(() => {
    const seen = new Set<string>();
    const out: Array<{ svc: Service; isOffer: boolean }> = [];
    for (const s of services) {
      if (s.isActive === false || seen.has(s.id)) continue;
      seen.add(s.id);
      out.push({ svc: s, isOffer: s.itemType === 'offer' });
    }
    for (const o of offers) {
      if (o.isActive === false || seen.has(o.id)) continue;
      seen.add(o.id);
      out.push({ svc: o, isOffer: true });
    }
    return out;
  }, [offers, services]);

  const [locationMode, setLocationMode] = useState<'studio' | 'home'>('studio');
  const [branchId, setBranchId] = useState<string>(() => activeBranches[0]?.id ?? '');
  const visibleItems = useMemo(() => {
    if (locationMode !== 'studio' || !branchId || activeBranches.length <= 1) {
      return allBookableItems;
    }
    return allBookableItems.filter((item) => isItemAvailableAtBranch(item.svc, branchId));
  }, [activeBranches.length, allBookableItems, branchId, locationMode]);

  const [clientName, setClientName] = useState(() => conversation.senderName || '');
  const [clientContact, setClientContact] = useState(() => defaultContact);
  const [selectedServiceIds, setSelectedServiceIds] = useState<string[]>(() => {
    const draftIds = conversation.draftServiceId
      ? conversation.draftServiceId
          .split(',')
          .map((id) => id.trim())
          .filter((id) => allBookableItems.some((item) => item.svc.id === id))
      : [];
    if (draftIds.length > 0) return draftIds;
    return allBookableItems[0] ? [allBookableItems[0].svc.id] : [];
  });
  const [bookingDate, setBookingDate] = useState(() =>
    /^\d{4}-\d{2}-\d{2}$/.test(conversation.draftDate || '')
      ? conversation.draftDate
      : cairoTodayYmd(),
  );
  const [startTime, setStartTime] = useState(() =>
    /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(conversation.draftTime || '')
      ? conversation.draftTime
      : '12:00',
  );
  const [currency, setCurrency] = useState('');
  const [clientAddress, setClientAddress] = useState('');
  const [bookingStatus, setBookingStatus] = useState<'confirmed' | 'pending'>('confirmed');
  const [depositStatus, setDepositStatus] = useState<'verified' | 'unpaid' | 'pending_review'>('unpaid');
  const [generateQr, setGenerateQr] = useState(true);
  const [notes, setNotes] = useState('');
  const [allowOverride, setAllowOverride] = useState(false);
  const [conflicts, setConflicts] = useState<ManualBookingConflict[]>([]);
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [savedResult, setSavedResult] = useState<ManualBookingResult | null>(null);
  const [copiedQr, setCopiedQr] = useState(false);

  const selectedServices = useMemo(
    () =>
      selectedServiceIds
        .map((id) => visibleItems.find((item) => item.svc.id === id)?.svc ?? allBookableItems.find((item) => item.svc.id === id)?.svc)
        .filter((s): s is Service => Boolean(s)),
    [allBookableItems, selectedServiceIds, visibleItems],
  );

  const activeBookableStaff = useMemo(
    () => teamMembers.filter((m) => m.isStaff && m.isActive),
    [teamMembers],
  );
  const eligibleStaff = useMemo(
    () =>
      getEligibleStaffForServices(
        locationMode === 'studio' && branchId
          ? getEligibleStaffForBranch(activeBookableStaff, branchId)
          : activeBookableStaff,
        selectedServices,
      ),
    [activeBookableStaff, branchId, locationMode, selectedServices],
  );
  const [staffMemberId, setStaffMemberId] = useState<string>(() => {
    if (
      conversation.assignedTeamMemberId &&
      teamMembers.some((m) => m.id === conversation.assignedTeamMemberId && m.isStaff && m.isActive)
    ) {
      return conversation.assignedTeamMemberId;
    }
    return 'any';
  });

  useEffect(() => {
    if (staffMemberId !== 'any' && !eligibleStaff.some((s) => s.id === staffMemberId)) {
      setStaffMemberId('any');
    }
  }, [eligibleStaff, staffMemberId]);

  const currencyLines = useMemo(
    () =>
      selectedServices.length > 0
        ? resolveAvailableCurrencyLines(provider, selectedServices)
        : [],
    [provider, selectedServices],
  );

  const quote = useMemo(() => {
    if (selectedServices.length === 0) return null;
    try {
      return computeMultiServiceQuote(provider, selectedServices, currency || undefined);
    } catch {
      return null;
    }
  }, [currency, provider, selectedServices]);

  const channelLabel = conversation.platform === 'whatsapp' ? 'WhatsApp' : 'Instagram';

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (submitting) return;
    if (!clientName.trim()) {
      setFormError('Enter the client name.');
      return;
    }
    if (selectedServiceIds.length === 0) {
      setFormError('Select at least one service.');
      return;
    }
    if (locationMode === 'home' && !clientAddress.trim()) {
      setFormError('Enter the client address for a home visit.');
      return;
    }
    setSubmitting(true);
    setFormError('');
    try {
      const res = await onCreateManualBooking({
        clientName: clientName.trim(),
        clientWhatsapp: clientContact.trim(),
        serviceIds: selectedServiceIds,
        bookingDate,
        startTime,
        staffMemberId,
        ...(locationMode === 'studio' && branchId ? { branchId } : {}),
        currency: quote?.currency,
        locationMode,
        clientAddress: clientAddress.trim(),
        bookingStatus,
        depositStatus,
        generateQr,
        allowConflictOverride: allowOverride,
        notes:
          notes.trim() ||
          `Booked from CRM (${channelLabel}${clientContact.trim() ? `: ${clientContact.trim()}` : ''})`,
        conversationId: conversation.id,
      });
      if (!res.ok) {
        setConflicts(res.conflict ? (res.conflicts ?? []) : []);
        setFormError(res.error || 'Could not create booking.');
        return;
      }
      setConflicts([]);
      setSavedResult(res);
      setCopiedQr(false);
      await onBookingCreated(res);
    } finally {
      setSubmitting(false);
    }
  }

  if (savedResult?.ok) {
    const dmRes = savedResult.dmNotification;
    const sentAuto = Boolean(dmRes?.sent);
    const bk = savedResult.booking;
    return (
      <div className="space-y-3 text-xs">
        <div className="space-y-1.5 rounded-lg border border-stone-200 bg-stone-50 p-3">
          <div className="flex items-center gap-1.5 font-semibold text-ink">
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${
                sentAuto ? 'bg-emerald-600' : 'bg-amber-500'
              }`}
            />
            <span>
              {sentAuto
                ? dmRes?.kind === 'qr_confirmed'
                  ? `Booked & QR Pass sent on ${channelLabel}`
                  : `Booked & confirmation notice sent on ${channelLabel}`
                : dmRes?.reason === 'window_expired'
                  ? 'Booked & linked (24h window expired)'
                  : 'Booking saved & linked to chat'}
            </span>
          </div>
          <p className="text-[11px] leading-relaxed text-stone-600">
            {sentAuto
              ? `The automated ${
                  dmRes?.kind === 'qr_confirmed' ? 'confirmation and QR Check-In Pass' : 'pending booking acknowledgement'
                } was delivered directly into ${conversation.senderName}'s ${channelLabel} chat.`
              : dmRes?.reason === 'window_expired'
                ? `More than 24 hours passed since ${conversation.senderName}'s last message, so automatic DM delivery was skipped. Copy the QR Pass link below if needed.`
                : 'The appointment is now linked to this conversation and visible on your schedule.'}
          </p>
        </div>

        {bk && (
          <div className="space-y-1 rounded-lg border border-stone-200 bg-white p-3">
            <div className="flex items-start justify-between gap-2">
              <span className="font-semibold text-ink">{bk.serviceSummary}</span>
              <span className="inline-flex shrink-0 items-center gap-1 rounded border border-stone-200 bg-stone-50 px-1.5 py-0.5 text-[10px] font-medium capitalize text-stone-700">
                <span className={`h-[5px] w-[5px] rounded-full ${bookingStatusDotClass(bk.bookingStatus)}`} />
                {bk.bookingStatus}
              </span>
            </div>
            <p className="text-[11px] text-stone-600 tabular-nums">
              {bk.bookingDate} · {bk.startTime}–{bk.endTime}
              {bk.branchName ? ` · ${bk.branchName}` : ''}
            </p>
            <p className="text-[11px] font-medium text-ink tabular-nums">
              {formatCurrency(bk.totalPrice, bk.currency)}
              {bk.staffMemberName ? ` · ${bk.staffMemberName}` : ''}
            </p>
          </div>
        )}

        {savedResult.checkInUrl && (
          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard?.writeText(savedResult.checkInUrl || '');
                setCopiedQr(true);
              }}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-stone-200 bg-white px-2.5 py-2 text-[11px] font-semibold text-ink hover:bg-stone-50"
            >
              {copiedQr ? <Check size={12} /> : <Copy size={12} />}
              {copiedQr ? 'Copied Link' : 'Copy QR Link'}
            </button>
            <a
              href={savedResult.checkInUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center justify-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 py-2 text-[11px] font-semibold text-ink hover:bg-stone-50"
            >
              QR Pass <ExternalLink size={11} />
            </a>
          </div>
        )}

        <div className="flex gap-2 pt-1">
          <button
            type="button"
            onClick={() => {
              setSavedResult(null);
              setAllowOverride(false);
              setConflicts([]);
              setFormError('');
            }}
            className="flex-1 rounded-lg border border-stone-200 bg-white py-2 text-[11px] font-semibold text-stone-700 hover:bg-stone-50"
          >
            Book Another
          </button>
          <button
            type="button"
            onClick={onClose}
            className="flex-1 rounded-lg bg-ink py-2 text-[11px] font-semibold text-white hover:bg-stone-800"
          >
            Done
          </button>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-3 text-xs">
      {/* 24h Window Auto-Dispatch Notice */}
      <div className="flex items-start gap-2 rounded-lg border border-stone-200 bg-stone-50 px-2.5 py-2 text-[11px] text-stone-700">
        <span
          className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${
            windowExpired ? 'bg-amber-500' : 'bg-emerald-600'
          }`}
        />
        <span>
          {windowExpired
            ? `24h ${channelLabel} window expired — booking will save & link with a copyable QR link.`
            : bookingStatus === 'confirmed' && generateQr
              ? `Inside 24h window — Confirmation & QR Pass send automatically on ${channelLabel}.`
              : bookingStatus === 'confirmed'
                ? `Inside 24h window — Confirmation message sends automatically on ${channelLabel}.`
                : `Inside 24h window — Pending booking notice sends automatically on ${channelLabel}.`}
        </span>
      </div>

      {/* Client Name & Contact */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-1">
        <div>
          <label className="mb-1 block text-[11px] font-medium text-stone-600">Client name *</label>
          <input
            required
            dir="auto"
            value={clientName}
            onChange={(e) => setClientName(e.target.value)}
            placeholder="Client name"
            className="h-8 w-full rounded-lg border border-stone-200 bg-white px-2.5 text-xs text-ink focus:border-ink focus:outline-none"
          />
        </div>
        <div>
          <label className="mb-1 block text-[11px] font-medium text-stone-600">
            {conversation.platform === 'whatsapp' ? 'Phone / WhatsApp' : 'Phone or @handle'}
          </label>
          <input
            value={clientContact}
            onChange={(e) => setClientContact(e.target.value)}
            placeholder={conversation.platform === 'whatsapp' ? '+201...' : '@username or phone'}
            className="h-8 w-full rounded-lg border border-stone-200 bg-white px-2.5 text-xs text-ink focus:border-ink focus:outline-none"
          />
        </div>
      </div>

      {/* Location & Branch (when applicable) */}
      {(provider.offersHomeService || activeBranches.length > 1) && (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {provider.offersHomeService && (
            <div>
              <label className="mb-1 block text-[11px] font-medium text-stone-600">Location</label>
              <select
                value={locationMode}
                onChange={(e) => setLocationMode(e.target.value === 'home' ? 'home' : 'studio')}
                className="h-8 w-full rounded-lg border border-stone-200 bg-white px-2 text-xs text-ink"
              >
                <option value="studio">At Studio</option>
                <option value="home">Home Visit</option>
              </select>
            </div>
          )}
          {locationMode === 'studio' && activeBranches.length > 1 && (
            <div className={provider.offersHomeService ? '' : 'sm:col-span-2'}>
              <label className="mb-1 block text-[11px] font-medium text-stone-600">Branch</label>
              <select
                value={branchId}
                onChange={(e) => {
                  const nextBranchId = e.target.value;
                  setBranchId(nextBranchId);
                  setConflicts([]);
                  setAllowOverride(false);
                  setSelectedServiceIds((prev) => {
                    const kept = prev.filter((id) => {
                      const found = allBookableItems.find((x) => x.svc.id === id);
                      return found ? isItemAvailableAtBranch(found.svc, nextBranchId) : false;
                    });
                    if (kept.length > 0) return kept;
                    const firstForBranch = allBookableItems.find((x) =>
                      isItemAvailableAtBranch(x.svc, nextBranchId),
                    );
                    return firstForBranch ? [firstForBranch.svc.id] : [];
                  });
                }}
                className="h-8 w-full rounded-lg border border-stone-200 bg-white px-2 text-xs text-ink"
              >
                {activeBranches.map((br) => (
                  <option key={br.id} value={br.id}>
                    {br.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          {locationMode === 'home' && (
            <div className="sm:col-span-2">
              <label className="mb-1 block text-[11px] font-medium text-stone-600">Client address *</label>
              <input
                required
                dir="auto"
                value={clientAddress}
                onChange={(e) => setClientAddress(e.target.value)}
                placeholder="Street, building, floor…"
                className="h-8 w-full rounded-lg border border-stone-200 bg-white px-2.5 text-xs text-ink focus:border-ink focus:outline-none"
              />
            </div>
          )}
        </div>
      )}

      {/* Services & Offers Checklist */}
      <div>
        <div className="mb-1 flex items-center justify-between">
          <label className="text-[11px] font-medium text-stone-600">Services *</label>
          {selectedServiceIds.length > 0 && (
            <span className="text-[10.5px] font-medium text-stone-500">
              {selectedServiceIds.length} selected
            </span>
          )}
        </div>
        {visibleItems.length === 0 ? (
          <p className="rounded-lg border border-stone-200 bg-stone-50 p-2.5 text-[11px] text-stone-500">
            No active services available for this selection.
          </p>
        ) : (
          <div className="max-h-36 space-y-1 overflow-y-auto rounded-lg border border-stone-200 bg-stone-50/70 p-1.5">
            {visibleItems.map(({ svc, isOffer }) => {
              const checked = selectedServiceIds.includes(svc.id);
              const priceLines = getServicePriceLines(provider, svc).filter((l) => l.amount > 0);
              const priceText =
                priceLines.length > 0
                  ? priceLines.map((l) => formatCurrency(l.amount, l.currency)).join(' / ')
                  : 'Quoted';
              return (
                <label
                  key={svc.id}
                  className={`flex cursor-pointer items-center justify-between gap-2 rounded-md border px-2 py-1.5 transition ${
                    checked
                      ? 'border-ink bg-white font-semibold text-ink'
                      : 'border-transparent text-stone-700 hover:bg-white/70'
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        setConflicts([]);
                        setAllowOverride(false);
                        setSelectedServiceIds((prev) =>
                          e.target.checked ? [...prev, svc.id] : prev.filter((id) => id !== svc.id),
                        );
                      }}
                    />
                    <span dir="auto" className="truncate text-[11.5px]">
                      {svc.title}
                    </span>
                    {isOffer && (
                      <span className="shrink-0 rounded border border-stone-200 bg-stone-100 px-1 py-0.2 text-[9.5px] font-medium text-stone-600">
                        Offer
                      </span>
                    )}
                  </span>
                  <span className="shrink-0 text-[10.5px] text-stone-500 tabular-nums">
                    {priceText} · {svc.durationMinutes}m
                  </span>
                </label>
              );
            })}
          </div>
        )}
      </div>

      {currencyLines.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-[11px]">
          <span className="font-medium text-stone-600">Currency:</span>
          {currencyLines.map((line) => (
            <button
              key={line.currency}
              type="button"
              onClick={() => setCurrency(line.currency)}
              className={`rounded-md px-2 py-0.5 font-semibold transition ${
                quote?.currency === line.currency
                  ? 'bg-ink text-white'
                  : 'border border-stone-200 bg-stone-50 text-stone-700 hover:bg-stone-100'
              }`}
            >
              {line.currency}
            </button>
          ))}
        </div>
      )}

      {quote && (
        <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-lg border border-stone-200 bg-stone-50 px-2.5 py-1.5 text-[11px] text-stone-700 tabular-nums">
          <span>
            <b>{quote.totalDurationMinutes}m</b>
          </span>
          <span>
            Total <b>{formatCurrency(quote.totalPrice, quote.currency)}</b>
            {quote.depositRequired > 0
              ? ` · Dep ${formatCurrency(quote.depositRequired, quote.currency)}`
              : ''}
          </span>
        </div>
      )}

      {/* Date, Time & Specialist */}
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="mb-1 block text-[11px] font-medium text-stone-600">Date *</label>
          <input
            type="date"
            required
            value={bookingDate}
            onChange={(e) => {
              setBookingDate(e.target.value);
              setConflicts([]);
              setAllowOverride(false);
            }}
            className="h-8 w-full rounded-lg border border-stone-200 bg-white px-2 text-xs text-ink"
          />
        </div>
        <div>
          <label className="mb-1 block text-[11px] font-medium text-stone-600">Start time *</label>
          <input
            type="time"
            required
            value={startTime}
            onChange={(e) => {
              setStartTime(e.target.value);
              setConflicts([]);
              setAllowOverride(false);
            }}
            className="h-8 w-full rounded-lg border border-stone-200 bg-white px-2 text-xs text-ink"
          />
        </div>
      </div>

      <div>
        <label className="mb-1 block text-[11px] font-medium text-stone-600">Specialist</label>
        <select
          value={staffMemberId}
          onChange={(e) => {
            setStaffMemberId(e.target.value);
            setConflicts([]);
            setAllowOverride(false);
          }}
          className="h-8 w-full rounded-lg border border-stone-200 bg-white px-2 text-xs text-ink"
        >
          <option value="any">Any Available (Auto)</option>
          {eligibleStaff.map((s) => (
            <option key={s.id} value={s.id}>
              {s.displayName}
            </option>
          ))}
        </select>
      </div>

      {/* Status & Deposit */}
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="mb-1 block text-[11px] font-medium text-stone-600">Status</label>
          <select
            value={bookingStatus}
            onChange={(e) => setBookingStatus(e.target.value === 'pending' ? 'pending' : 'confirmed')}
            className="h-8 w-full rounded-lg border border-stone-200 bg-white px-2 text-xs text-ink"
          >
            <option value="confirmed">Confirmed</option>
            <option value="pending">Pending</option>
          </select>
        </div>
        <div>
          <label className="mb-1 block text-[11px] font-medium text-stone-600">Deposit</label>
          <select
            value={depositStatus}
            onChange={(e) => {
              const v = e.target.value;
              setDepositStatus(v === 'verified' || v === 'pending_review' ? v : 'unpaid');
            }}
            className="h-8 w-full rounded-lg border border-stone-200 bg-white px-2 text-xs text-ink"
          >
            <option value="unpaid">Unpaid / Later</option>
            <option value="verified">Verified / Paid</option>
            <option value="pending_review">Pending Review</option>
          </select>
        </div>
      </div>

      <div className="space-y-2">
        <label className="flex items-center gap-2 text-[11px] font-medium text-stone-700">
          <input
            type="checkbox"
            checked={generateQr}
            onChange={(e) => setGenerateQr(e.target.checked)}
          />
          <span>Generate QR Check-In Pass</span>
        </label>
        <input
          dir="auto"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Optional booking notes…"
          className="h-8 w-full rounded-lg border border-stone-200 bg-white px-2.5 text-xs text-ink focus:border-ink focus:outline-none"
        />
      </div>

      {conflicts.length > 0 && (
        <div className="space-y-1.5 rounded-lg border border-amber-300 bg-amber-50 p-2.5 text-[11px] text-amber-950">
          <div className="flex items-center gap-1.5 font-semibold">
            <AlertTriangle size={13} className="shrink-0 text-amber-700" />
            <span>
              Slot conflict on {bookingDate} at {startTime}
            </span>
          </div>
          <ul className="list-disc space-y-0.5 pl-4 text-[10.5px]">
            {conflicts.map((c) => (
              <li key={c.id}>
                <b>{c.clientName}</b> · {c.serviceSummary} ({c.startTime}–{c.endTime}
                {c.staffMemberName ? ` · ${c.staffMemberName}` : ''})
              </li>
            ))}
          </ul>
          <label className="flex items-center gap-1.5 pt-0.5 font-semibold">
            <input
              type="checkbox"
              checked={allowOverride}
              onChange={(e) => setAllowOverride(e.target.checked)}
            />
            <span>Override conflict and book anyway</span>
          </label>
        </div>
      )}

      {formError && conflicts.length === 0 && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-2 text-[11px] text-rose-800">
          {formError}
        </div>
      )}

      <div className="flex gap-2 pt-0.5">
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg border border-stone-200 bg-white px-3 py-2 text-[11px] font-semibold text-stone-700 hover:bg-stone-50"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={submitting || visibleItems.length === 0}
          className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-ink px-3 py-2 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
        >
          <CalendarPlus size={13} />
          {submitting
            ? 'Booking…'
            : conflicts.length > 0 && allowOverride
              ? 'Override & Book'
              : !windowExpired
                ? bookingStatus === 'confirmed' && generateQr
                  ? 'Save & Send QR Pass'
                  : 'Save & Notify Client'
                : 'Save Booking'}
        </button>
      </div>
    </form>
  );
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
  onCreateManualBooking,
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
  onCreateManualBooking?: (input: ManualBookingInput) => Promise<ManualBookingResult>;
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
  const [pipelineTab, setPipelineTab] = useState<CrmPipelineTab>('all');
  const didAutoPickTabRef = useRef(false);
  const [platformFilter, setPlatformFilter] = useState<'all' | DmChannelPlatform>('all');
  const [assigneeFilter, setAssigneeFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [mobilePane, setMobilePane] = useState<'list' | 'chat'>('list');
  const [mobileSheetMode, setMobileSheetMode] = useState<CrmRightPaneMode>('closed');
  const [desktopRightMode, setDesktopRightMode] = useState<CrmRightPaneMode>('closed');
  const [showSnippets, setShowSnippets] = useState(false);
  const [showLabelPicker, setShowLabelPicker] = useState(false);
  const [composerMode, setComposerMode] = useState<'reply' | 'note'>('reply');
  const [draftText, setDraftText] = useState('');
  const [sendingMsg, setSendingMsg] = useState(false);
  const [actionBusy, setActionBusy] = useState('');
  const [composerFeedback, setComposerFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [customTagInput, setCustomTagInput] = useState('');
  const [confirmingBookingId, setConfirmingBookingId] = useState('');
  const [showScrollBottomBtn, setShowScrollBottomBtn] = useState(false);
  const [unseenBelowCount, setUnseenBelowCount] = useState(0);

  const messagesScrollRef = useElasticOverscroll<HTMLDivElement>();
  const convosScrollRef = useElasticOverscroll<HTMLDivElement>();
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const isPinnedToBottomRef = useRef(true);
  const prevThreadIdRef = useRef('');
  const prevMsgCountRef = useRef(0);
  const prevLastMsgIdRef = useRef('');

  const loadInbox = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!isPro) {
        setInboxLoading(false);
        return;
      }
      if (!opts?.silent) setInboxLoading(true);
      try {
        const params = new URLSearchParams();
        if (platformFilter !== 'all') params.set('platform', platformFilter);
        if (assigneeFilter) params.set('assignee', assigneeFilter);
        if (searchQuery.trim()) params.set('search', searchQuery.trim());
        const qs = params.toString();
        const res = await adminFetch(`/api/admin/crm/inbox${qs ? `?${qs}` : ''}`, {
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

        if (!didAutoPickTabRef.current && data.conversations.length > 0) {
          didAutoPickTabRef.current = true;
          const pc = computeCrmPipelineCounts(data.conversations);
          const smartDefault: CrmPipelineTab =
            pc.questions > 0
              ? 'questions'
              : pc.pending > 0
                ? 'pending'
                : pc.booked > 0
                  ? 'booked'
                  : 'all';
          setPipelineTab(smartDefault);
        }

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
    [adminFetch, assigneeFilter, isPro, onError, onNeedsHumanCountChange, platformFilter, searchQuery],
  );

  useEffect(() => {
    if (subTab === 'inbox') {
      void loadInbox();
    }
  }, [loadInbox, subTab, syncPulseKey]);

  const allConversations = useMemo(() => inboxData?.conversations ?? [], [inboxData]);
  const pipelineCounts = useMemo(
    () => computeCrmPipelineCounts(allConversations),
    [allConversations],
  );
  const conversations = useMemo(
    () =>
      pipelineTab === 'all'
        ? allConversations
        : allConversations.filter((c) => classifyCrmPipelineBucket(c) === pipelineTab),
    [allConversations, pipelineTab],
  );
  const selected = useMemo(
    () =>
      conversations.find((c) => c.id === selectedId) ??
      conversations[0] ??
      null,
    [conversations, selectedId],
  );

  const scrollToChatBottom = useCallback(
    (behavior: ScrollBehavior = 'auto') => {
      const el = messagesScrollRef.current;
      if (!el) return;
      isPinnedToBottomRef.current = true;
      setShowScrollBottomBtn(false);
      setUnseenBelowCount(0);
      if (behavior === 'smooth') {
        el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
      } else {
        el.scrollTop = el.scrollHeight;
      }
    },
    [messagesScrollRef],
  );

  const handleMessagesScroll = useCallback(() => {
    const el = messagesScrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distanceFromBottom <= 56;
    isPinnedToBottomRef.current = nearBottom;
    setShowScrollBottomBtn(!nearBottom);
    if (nearBottom) {
      setUnseenBelowCount(0);
    }
  }, [messagesScrollRef]);

  const selectedThreadId = selected?.id ?? '';
  const selectedMessages = selected?.recentMessages ?? [];
  const lastThreadMsg =
    selectedMessages.length > 0 ? selectedMessages[selectedMessages.length - 1] : null;
  const lastThreadMsgId = lastThreadMsg?.id ?? '';

  useEffect(() => {
    if (!selectedThreadId) {
      prevThreadIdRef.current = '';
      prevMsgCountRef.current = 0;
      prevLastMsgIdRef.current = '';
      setShowScrollBottomBtn(false);
      setUnseenBelowCount(0);
      return;
    }

    if (prevThreadIdRef.current !== selectedThreadId) {
      prevThreadIdRef.current = selectedThreadId;
      prevMsgCountRef.current = selectedMessages.length;
      prevLastMsgIdRef.current = lastThreadMsgId;
      scrollToChatBottom('auto');
      const raf = window.requestAnimationFrame(() => scrollToChatBottom('auto'));
      return () => window.cancelAnimationFrame(raf);
    }

    if (lastThreadMsgId && lastThreadMsgId !== prevLastMsgIdRef.current) {
      const added = Math.max(1, selectedMessages.length - prevMsgCountRef.current);
      const isOutbound = lastThreadMsg?.direction === 'outbound';
      prevMsgCountRef.current = selectedMessages.length;
      prevLastMsgIdRef.current = lastThreadMsgId;
      if (isOutbound || isPinnedToBottomRef.current) {
        const raf = window.requestAnimationFrame(() => scrollToChatBottom('smooth'));
        return () => window.cancelAnimationFrame(raf);
      }
      setShowScrollBottomBtn(true);
      setUnseenBelowCount((c) => c + added);
      return;
    }

    prevMsgCountRef.current = selectedMessages.length;
  }, [
    lastThreadMsg?.direction,
    lastThreadMsgId,
    scrollToChatBottom,
    selectedMessages.length,
    selectedThreadId,
  ]);

  // Keep chat anchored to bottom when opening/closing the right side panel wraps message bubbles
  useEffect(() => {
    const el = messagesScrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (isPinnedToBottomRef.current) {
        el.scrollTop = el.scrollHeight;
        setShowScrollBottomBtn(false);
      } else {
        const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 56;
        setShowScrollBottomBtn(!nearBottom);
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [messagesScrollRef, selectedThreadId]);

  const openBookPanelForSelected = useCallback(
    (target: CrmConversationItem) => {
      if (!onCreateManualBooking) {
        const contact =
          target.platform === 'whatsapp'
            ? target.senderUsername || target.senderId
            : target.senderUsername
              ? `@${target.senderUsername.replace(/^@+/, '')}`
              : `ig:${target.senderId}`;
        onBookFromCrm({
          clientName: target.senderName,
          contact,
          serviceIds: target.draftServiceId
            ? target.draftServiceId.split(',').map((s) => s.trim()).filter(Boolean)
            : [],
          date: target.draftDate || undefined,
          time: target.draftTime || undefined,
          notes: `Booked from CRM (${target.platform === 'whatsapp' ? 'WhatsApp' : 'Instagram'}: ${contact})`,
          fromHandoffThreadId: target.id,
        });
        return;
      }
      if (typeof window !== 'undefined' && window.innerWidth < 1024) {
        setMobileSheetMode('book');
      } else {
        setDesktopRightMode((cur) => (cur === 'book' ? 'closed' : 'book'));
      }
    },
    [onBookFromCrm, onCreateManualBooking],
  );

  const handleSelectThread = async (item: CrmConversationItem) => {
    setSelectedId(item.id);
    setMobilePane('chat');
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
            ? 'Internal note saved.'
            : `Sent on ${selected.platform === 'whatsapp' ? 'WhatsApp' : 'Instagram'}.`,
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

  const pipelineTabs: Array<{
    id: CrmPipelineTab;
    label: string;
    count: number;
    dotClass?: string;
  }> = [
    {
      id: 'questions',
      label: 'Questions',
      count: pipelineCounts.questions,
      dotClass: pipelineCounts.questions > 0 ? 'bg-rose-600' : undefined,
    },
    {
      id: 'pending',
      label: 'Pending',
      count: pipelineCounts.pending,
      dotClass: pipelineCounts.pending > 0 ? 'bg-amber-500' : undefined,
    },
    { id: 'booked', label: 'Booked', count: pipelineCounts.booked },
    { id: 'cancelled', label: 'Cancelled', count: pipelineCounts.cancelled },
    { id: 'bot', label: 'Bot', count: pipelineCounts.bot },
    { id: 'all', label: 'All', count: pipelineCounts.all },
  ];

  return (
    <div className="space-y-4">
      {/* Top CRM Sub-Tab Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-lg border border-stone-200 bg-stone-100 p-0.5">
          <button
            type="button"
            onClick={() => setSubTab('inbox')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition ${
              subTab === 'inbox'
                ? 'bg-white text-ink shadow-xs'
                : 'text-stone-600 hover:text-ink'
            }`}
          >
            <Inbox size={14} />
            <span>Inbox</span>
            {counts.needsHuman > 0 && (
              <span className="count-chip gap-1">
                <span className="h-[5px] w-[5px] rounded-full bg-rose-600" />
                {counts.needsHuman}
              </span>
            )}
          </button>

          {canManageSettings && (
            <>
              <button
                type="button"
                onClick={() => setSubTab('connections')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                  subTab === 'connections'
                    ? 'bg-white text-ink shadow-xs'
                    : 'text-stone-600 hover:text-ink'
                }`}
              >
                <Link2 size={14} />
                <span>Channels</span>
              </button>
              <button
                type="button"
                onClick={() => setSubTab('automation')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                  subTab === 'automation'
                    ? 'bg-white text-ink shadow-xs'
                    : 'text-stone-600 hover:text-ink'
                }`}
              >
                <MessageSquareText size={14} />
                <span>Automation</span>
              </button>
            </>
          )}
        </div>

        <div className="flex items-center gap-2">
          {inboxData?.connectedChannels && (
            <div className="hidden items-center gap-1.5 sm:flex">
              <span
                title={inboxData.connectedChannels.whatsapp.connected ? 'WhatsApp Connected' : 'WhatsApp Off'}
                className="status-tag"
              >
                <WhatsAppBrandIcon size={13} />
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    inboxData.connectedChannels.whatsapp.connected ? 'bg-emerald-600' : 'bg-stone-300'
                  }`}
                />
              </span>
              <span
                title={inboxData.connectedChannels.instagram.connected ? 'Instagram Connected' : 'Instagram Off'}
                className="status-tag"
              >
                <InstagramBrandIcon size={13} />
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    inboxData.connectedChannels.instagram.connected ? 'bg-emerald-600' : 'bg-stone-300'
                  }`}
                />
              </span>
            </div>
          )}

          {subTab === 'inbox' && isPro && (
            <button
              type="button"
              onClick={() => void loadInbox()}
              disabled={inboxLoading}
              aria-label="Sync Inbox"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-2.5 text-xs font-medium text-stone-700 hover:bg-stone-50 disabled:opacity-50"
            >
              <RefreshCw size={13} className={inboxLoading ? 'animate-spin' : ''} />
              <span className="hidden sm:inline">Sync</span>
            </button>
          )}
        </div>
      </div>

      {/* SUB-TAB 1: UNIFIED CRM INBOX (NON-PRO PAYWALL) */}
      {subTab === 'inbox' && !isPro && (
        <section className="surface-card p-6 sm:p-8 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="max-w-xl space-y-2">
              <span className="status-tag">
                <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                Pro Feature · All Staff Included
              </span>
              <h3 className="font-display text-2xl font-medium text-ink">
                Shared Inbox for WhatsApp &amp; Instagram
              </h3>
              <p className="text-sm leading-6 text-stone-600">
                Keep questions, pending receipts, confirmed bookings, and active automated chats separated so your team always knows which threads need a reply.
              </p>
            </div>
            {canManageSettings ? (
              <button
                type="button"
                onClick={() => onOpenUpgrade('crm')}
                className="primary-button bg-ink px-5 py-2.5 text-xs"
              >
                Upgrade to Pro ({PRO_PLAN_PRICE_EGP.toLocaleString('en-US')} EGP/mo)
              </button>
            ) : (
              <div className="rounded-lg border border-stone-200 bg-stone-50 px-4 py-3 text-xs text-stone-700">
                Ask your studio owner to activate <b>Zahya Pro</b> to unlock the CRM Inbox.
              </div>
            )}
          </div>

          <div className="grid gap-3 sm:grid-cols-3 text-xs">
            <div className="rounded-xl border border-stone-200 bg-stone-50/60 p-4 space-y-1.5">
              <div className="flex items-center gap-2 font-semibold text-ink">
                <WhatsAppBrandIcon size={16} />
                <InstagramBrandIcon size={16} />
                <span>Unified Channels</span>
              </div>
              <p className="text-stone-600">
                Manage WhatsApp Business and Instagram DMs side by side with synced phone-app replies.
              </p>
            </div>
            <div className="rounded-xl border border-stone-200 bg-stone-50/60 p-4 space-y-1.5">
              <div className="flex items-center gap-1.5 font-semibold text-ink">
                <Bot size={15} className="text-stone-600" />
                <span>Separated Queues</span>
              </div>
              <p className="text-stone-600">
                Questions, pending bookings, confirmed appointments, cancellations, and bot chats each have their own tab.
              </p>
            </div>
            <div className="rounded-xl border border-stone-200 bg-stone-50/60 p-4 space-y-1.5">
              <div className="flex items-center gap-1.5 font-semibold text-ink">
                <UserCheck size={15} className="text-stone-600" />
                <span>Assignment &amp; Notes</span>
              </div>
              <p className="text-stone-600">
                Assign staff, add private notes, confirm receipts, and send QR passes without leaving the thread.
              </p>
            </div>
          </div>
        </section>
      )}

      {/* SUB-TAB 1: UNIFIED CRM INBOX (ACTIVE) */}
      {subTab === 'inbox' && isPro && (
        <div className="space-y-3">
          {/* Separated Pipeline Tabs + Single-Row Filter Bar */}
          <div className="surface-card overflow-hidden">
            <div
              role="tablist"
              aria-label="CRM conversation pipeline"
              className="no-scrollbar flex items-center gap-1 overflow-x-auto border-b border-stone-200 px-3 sm:px-4"
            >
              {pipelineTabs.map((tab) => {
                const active = pipelineTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => {
                      didAutoPickTabRef.current = true;
                      setPipelineTab(tab.id);
                    }}
                    className={`relative inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2.5 text-xs font-medium whitespace-nowrap transition ${
                      active
                        ? 'border-ink text-ink font-semibold'
                        : 'border-transparent text-stone-500 hover:text-ink'
                    }`}
                  >
                    {tab.dotClass && <span className={`h-[5px] w-[5px] rounded-full ${tab.dotClass}`} />}
                    <span>{tab.label}</span>
                    <span className="count-chip">{tab.count}</span>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-col gap-2 p-2.5 sm:flex-row sm:items-center sm:px-3.5">
              <div className="relative min-w-0 flex-1">
                <Search
                  size={13}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-stone-400"
                />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search name, @handle, phone, message, or tag…"
                  className="h-9 w-full rounded-lg border border-stone-200 bg-stone-50/70 pl-8 pr-3 text-xs text-ink placeholder:text-stone-400 focus:border-ink focus:bg-white focus:outline-none"
                />
              </div>

              <div className="flex items-center gap-2">
                <div className="inline-flex h-9 shrink-0 items-center rounded-lg border border-stone-200 bg-stone-100 p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setPlatformFilter('all')}
                    className={`h-full rounded-md px-2.5 font-medium transition ${
                      platformFilter === 'all'
                        ? 'bg-white text-ink shadow-xs'
                        : 'text-stone-600 hover:text-ink'
                    }`}
                  >
                    All
                  </button>
                  <button
                    type="button"
                    onClick={() => setPlatformFilter('whatsapp')}
                    aria-label="WhatsApp"
                    className={`inline-flex h-full items-center gap-1.5 rounded-md px-2.5 font-medium transition ${
                      platformFilter === 'whatsapp'
                        ? 'bg-white text-ink shadow-xs'
                        : 'text-stone-600 hover:text-ink'
                    }`}
                  >
                    <WhatsAppBrandIcon size={13} />
                    <span className="hidden sm:inline">{counts.whatsappCount}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPlatformFilter('instagram')}
                    aria-label="Instagram"
                    className={`inline-flex h-full items-center gap-1.5 rounded-md px-2.5 font-medium transition ${
                      platformFilter === 'instagram'
                        ? 'bg-white text-ink shadow-xs'
                        : 'text-stone-600 hover:text-ink'
                    }`}
                  >
                    <InstagramBrandIcon size={13} />
                    <span className="hidden sm:inline">{counts.instagramCount}</span>
                  </button>
                </div>

                <select
                  value={assigneeFilter}
                  onChange={(e) => setAssigneeFilter(e.target.value)}
                  aria-label="Filter by assigned staff member"
                  className="h-9 min-w-[130px] rounded-lg border border-stone-200 bg-white px-2.5 text-xs font-medium text-ink"
                >
                  <option value="">All staff</option>
                  <option value="__unassigned__">Unassigned</option>
                  {activeStaffOptions.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.displayName}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {/* Split Workspace (Wide Chat Thread; Side-by-Side Book for Client / Details Inspector) */}
          <div
            className={`grid grid-cols-1 gap-3 ${
              desktopRightMode === 'book'
                ? 'lg:grid-cols-[255px_minmax(0,1fr)_360px]'
                : desktopRightMode === 'details'
                  ? 'lg:grid-cols-[275px_minmax(0,1fr)_275px]'
                  : 'lg:grid-cols-[300px_minmax(0,1fr)]'
            }`}
          >
            {/* LEFT PANE: CLEAN 2-LINE CONVERSATIONS LIST */}
            <div
              className={`${
                mobilePane === 'chat' ? 'hidden lg:flex' : 'flex'
              } surface-card overflow-hidden flex-col max-h-[680px]`}
            >
              <div className="flex items-center justify-between border-b border-stone-100 px-3.5 py-2 text-[11px] font-medium text-stone-500">
                <span>{conversations.length} conversations</span>
                {counts.unreadTotal > 0 && (
                  <span className="count-chip">{counts.unreadTotal} unread</span>
                )}
              </div>

              <SkeletonTransition
                loading={inboxLoading && allConversations.length === 0}
                skeleton={
                  <div className="space-y-2 p-3">
                    <div className="h-14 animate-pulse rounded-lg bg-stone-100" />
                    <div className="h-14 animate-pulse rounded-lg bg-stone-100" />
                    <div className="h-14 animate-pulse rounded-lg bg-stone-100" />
                  </div>
                }
                className="flex-1 min-h-0"
              >
                <AnimatedEmptyTransition
                  count={conversations.length}
                  className="flex-1 min-h-0 flex flex-col"
                  empty={
                    <div className="p-8 text-center text-xs text-stone-500 space-y-1.5">
                      <CheckCircle2 size={22} className="mx-auto text-stone-400" />
                      <p className="font-semibold text-ink">No conversations here</p>
                      <p className="text-[11px] text-stone-400">
                        Try another tab or clear your filters.
                      </p>
                    </div>
                  }
                >
                  <div ref={convosScrollRef} className="divide-y divide-stone-100 overflow-y-auto flex-1">
                    {conversations.map((item) => {
                      const isSelected = selected?.id === item.id;
                      const badge = getCategoryBadgeInfo(item);
                      return (
                        <SwipeActionRow
                          key={item.id}
                          actionLabel={
                            item.queue === 'needs_human'
                              ? 'Done'
                              : item.queue === 'booked_resolved'
                                ? 'Reopen'
                                : 'Take'
                          }
                          actionIcon={
                            item.queue === 'needs_human' ? (
                              <Check size={14} />
                            ) : item.queue === 'booked_resolved' ? (
                              <RotateCcw size={13} />
                            ) : (
                              <Hand size={13} />
                            )
                          }
                          actionTone={item.queue === 'needs_human' ? 'emerald' : 'ink'}
                          actionWidthPx={76}
                          onAction={() => {
                            if (item.queue === 'needs_human') {
                              void runThreadAction(item.id, 'resolve', { resolved: true }, 'Conversation resolved.');
                            } else if (item.queue === 'booked_resolved') {
                              void runThreadAction(item.id, 'resolve', { resolved: false }, 'Conversation reopened.');
                            } else {
                              void runThreadAction(item.id, 'takeover', undefined, 'AI paused — you took over.');
                            }
                          }}
                          className="bg-white"
                        >
                          <button
                            type="button"
                            onClick={() => void handleSelectThread(item)}
                            className={`flex w-full items-center gap-2.5 border-l-2 px-3 py-2.5 text-start transition ${
                              isSelected
                                ? 'border-l-ink bg-stone-100/70'
                                : 'border-l-transparent bg-white hover:bg-stone-50'
                            }`}
                          >
                            <ChannelAvatarWithBadge
                              name={item.senderName}
                              platform={item.platform}
                              size="sm"
                            />
                            <div className="min-w-0 flex-1 space-y-0.5">
                              {/* Line 1: Name + unread + time */}
                              <div className="flex items-center justify-between gap-2">
                                <span
                                  dir="auto"
                                  style={{ unicodeBidi: 'plaintext' }}
                                  className="truncate text-xs font-semibold text-ink"
                                >
                                  {item.senderName}
                                </span>
                                <div className="flex shrink-0 items-center gap-1.5">
                                  {item.unreadCount > 0 && (
                                    <span className="grid h-4 min-w-[16px] place-items-center rounded bg-ink px-1 text-[10px] font-semibold text-white tabular-nums">
                                      {item.unreadCount}
                                    </span>
                                  )}
                                  <span className="text-[10.5px] text-stone-400 tabular-nums">
                                    {formatRelativeTimeShort(item.lastMessageAt)}
                                  </span>
                                </div>
                              </div>

                              {/* Line 2: Last message preview + compact status tag */}
                              <div className="flex items-center justify-between gap-2">
                                <p
                                  dir="auto"
                                  style={{ unicodeBidi: 'plaintext' }}
                                  className="min-w-0 flex-1 truncate text-[11px] text-stone-500"
                                >
                                  {item.lastMessageText || item.journeyStageLabel}
                                </p>
                                <span className="inline-flex shrink-0 items-center gap-1 rounded border border-stone-200 bg-stone-50 px-1.5 py-0.5 text-[10px] font-medium text-stone-600">
                                  <span className={`h-[5px] w-[5px] rounded-full ${badge.dotClass}`} />
                                  {badge.label}
                                </span>
                              </div>
                            </div>
                          </button>
                        </SwipeActionRow>
                      );
                    })}
                  </div>
                </AnimatedEmptyTransition>
              </SkeletonTransition>
            </div>

            {/* CENTER PANE: WIDE CONVERSATION THREAD */}
            <div
              className={`${
                mobilePane === 'list' ? 'hidden lg:flex' : 'flex'
              } surface-card flex-col max-h-[75dvh] min-h-[480px] overflow-hidden lg:max-h-[680px]`}
            >
              {!selected ? (
                <div className="grid flex-1 place-items-center p-8 text-center text-xs text-stone-500">
                  <div className="max-w-xs space-y-1.5">
                    <Inbox size={24} className="mx-auto text-stone-300" />
                    <p className="text-sm font-semibold text-ink">Select a conversation</p>
                    <p className="text-stone-500">
                      Choose a thread from the list to reply, add internal notes, or manage the linked booking.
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
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 bg-white px-3.5 py-2.5 sm:px-4">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <button
                            type="button"
                            onClick={() => setMobilePane('list')}
                            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-stone-200 bg-white px-2 text-[11px] font-medium text-ink lg:hidden"
                          >
                            ← Chats
                          </button>
                          <ChannelAvatarWithBadge
                            name={selected.senderName}
                            platform={selected.platform}
                            size="sm"
                          />
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                dir="auto"
                                style={{ unicodeBidi: 'plaintext' }}
                                className="truncate text-sm font-semibold text-ink"
                              >
                                {selected.senderName}
                              </span>
                              <span className="inline-flex items-center gap-1 rounded-md border border-stone-200 bg-stone-50 px-1.5 py-0.5 text-[10px] font-medium text-stone-700">
                                <span className={`h-[5px] w-[5px] rounded-full ${badge.dotClass}`} />
                                {badge.label}
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-x-2 text-[11px] text-stone-500">
                              <span className="truncate">
                                {selected.platform === 'whatsapp' ? 'WhatsApp' : 'Instagram'}
                                {selected.senderUsername
                                  ? ` · ${
                                      selected.platform === 'whatsapp'
                                        ? selected.senderUsername
                                        : `@${selected.senderUsername.replace(/^@+/, '')}`
                                    }`
                                  : selected.senderId
                                    ? ` · ${selected.senderId}`
                                    : ''}
                              </span>
                              <span className="inline-flex items-center gap-1 text-stone-500">
                                <Clock size={10} className="text-stone-400" />
                                {windowStatus.expired ? (
                                  <span className="inline-flex items-center gap-1 text-stone-700 font-medium">
                                    <span className="h-[5px] w-[5px] rounded-full bg-rose-600" />
                                    {windowStatus.label}
                                  </span>
                                ) : windowStatus.urgent ? (
                                  <span className="inline-flex items-center gap-1 text-stone-700 font-medium">
                                    <span className="h-[5px] w-[5px] rounded-full bg-amber-500" />
                                    {windowStatus.label}
                                  </span>
                                ) : (
                                  <span>{windowStatus.label}</span>
                                )}
                              </span>
                            </div>
                          </div>
                        </div>

                        {/* Actions & Details Toggle */}
                        <div className="flex flex-wrap items-center gap-1.5">
                          {isBotActive ? (
                            <button
                              type="button"
                              disabled={Boolean(actionBusy)}
                              onClick={() =>
                                void runThreadAction(
                                  selected.id,
                                  'takeover',
                                  undefined,
                                  'Automation paused — you took over.',
                                )
                              }
                              className="inline-flex h-8 items-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 text-[11px] font-medium text-ink hover:bg-stone-50 disabled:opacity-50"
                            >
                              <Hand size={12} /> Take Over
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
                                    'Automation resumed.',
                                  )
                                }
                                className="inline-flex h-8 items-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 text-[11px] font-medium text-ink hover:bg-stone-50 disabled:opacity-50"
                              >
                                <Bot size={12} /> Resume Bot
                              </button>
                              <button
                                type="button"
                                disabled={Boolean(actionBusy)}
                                onClick={(e) => {
                                  triggerParticleBurst(e.currentTarget, { color: '#10b981' });
                                  void runThreadAction(
                                    selected.id,
                                    'resolve',
                                    { resolved: true },
                                    'Conversation resolved.',
                                  );
                                }}
                                className="inline-flex h-8 items-center gap-1 rounded-lg bg-ink px-2.5 text-[11px] font-medium text-white hover:bg-stone-800 disabled:opacity-50"
                              >
                                <Check size={12} /> Resolve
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
                                  'Conversation reopened.',
                                )
                              }
                              className="inline-flex h-8 items-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 text-[11px] font-medium text-ink hover:bg-stone-50 disabled:opacity-50"
                            >
                              <RotateCcw size={12} /> Reopen
                            </button>
                          )}

                          {canManageBookings && (
                            <button
                              type="button"
                              onClick={() => openBookPanelForSelected(selected)}
                              aria-pressed={desktopRightMode === 'book' || mobileSheetMode === 'book'}
                              className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-[11px] font-semibold transition ${
                                desktopRightMode === 'book' || mobileSheetMode === 'book'
                                  ? 'border-ink bg-ink text-white'
                                  : 'border-stone-200 bg-white text-ink hover:bg-stone-50'
                              }`}
                            >
                              <CalendarPlus size={12} />
                              <span>Book for Client</span>
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() =>
                              setDesktopRightMode((cur) => (cur === 'details' ? 'closed' : 'details'))
                            }
                            aria-pressed={desktopRightMode === 'details'}
                            className={`hidden h-8 items-center gap-1 rounded-lg border px-2.5 text-[11px] font-medium transition lg:inline-flex ${
                              desktopRightMode === 'details'
                                ? 'border-ink bg-ink text-white'
                                : 'border-stone-200 bg-white text-stone-700 hover:bg-stone-50'
                            }`}
                          >
                            <PanelRight size={13} /> Details
                          </button>

                          <button
                            type="button"
                            onClick={() => setMobileSheetMode('details')}
                            className="inline-flex h-8 items-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 text-[11px] font-medium text-ink lg:hidden"
                          >
                            <PanelRight size={13} /> Details
                          </button>
                        </div>
                      </div>

                      {/* Compact 1-Line Linked Booking Bar */}
                      {selected.linkedBooking && (
                        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-100 bg-stone-50/70 px-4 py-1.5 text-[11px]">
                          <div className="flex flex-wrap items-center gap-2 min-w-0">
                            <span className="font-semibold text-ink truncate">
                              {selected.linkedBooking.serviceSummary}
                            </span>
                            <span className="text-stone-500 tabular-nums">
                              {selected.linkedBooking.bookingDate} · {selected.linkedBooking.startTime}–{selected.linkedBooking.endTime}
                              {selected.linkedBooking.branchName ? ` · ${selected.linkedBooking.branchName}` : ''}
                            </span>
                            <span className="inline-flex items-center gap-1 rounded border border-stone-200 bg-white px-1.5 py-0.5 text-[10px] font-medium capitalize text-stone-700">
                              <span
                                className={`h-[5px] w-[5px] rounded-full ${bookingStatusDotClass(
                                  selected.linkedBooking.bookingStatus,
                                )}`}
                              />
                              {selected.linkedBooking.bookingStatus.replace('_', ' ')}
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            {selected.linkedBooking.bookingStatus === 'pending' && canManageBookings && (
                              <button
                                type="button"
                                disabled={confirmingBookingId === selected.linkedBooking.id}
                                onClick={async (e) => {
                                  triggerParticleBurst(e.currentTarget, { color: '#10b981' });
                                  setConfirmingBookingId(selected.linkedBooking!.id);
                                  try {
                                    await onMutateBooking(selected.linkedBooking!.id, 'confirm');
                                    await loadInbox({ silent: true });
                                  } finally {
                                    setConfirmingBookingId('');
                                  }
                                }}
                                className="rounded-md bg-ink px-2 py-1 text-[10.5px] font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
                              >
                                {confirmingBookingId === selected.linkedBooking.id
                                  ? 'Confirming…'
                                  : 'Confirm & Send QR'}
                              </button>
                            )}
                            {selected.linkedBooking.qrToken && (
                              <a
                                href={`/check-in/${encodeURIComponent(selected.linkedBooking.qrToken)}`}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 rounded-md border border-stone-200 bg-white px-2 py-0.5 text-[10.5px] font-medium text-stone-700 hover:text-ink"
                              >
                                QR Pass <ExternalLink size={10} />
                              </a>
                            )}
                          </div>
                        </div>
                      )}

                      {/* Subtle Bot / Handoff Context Strip */}
                      {isBotActive ? (
                        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 bg-stone-50 px-4 py-1.5 text-[11px] text-stone-600">
                          <span>
                            Automated flow active ({selected.journeyStageLabel}).
                          </span>
                          <button
                            type="button"
                            onClick={() => void runThreadAction(selected.id, 'takeover')}
                            className="font-semibold text-ink underline hover:no-underline"
                          >
                            Take over
                          </button>
                        </div>
                      ) : selected.handoffReason ? (
                        <div className="border-b border-stone-200 bg-stone-50 px-4 py-1.5 text-[11px] text-stone-600">
                          <span className="font-semibold text-ink">Reason:</span> {selected.handoffReason}
                        </div>
                      ) : null}

                      {/* Message Timeline + Floating WhatsApp/Instagram Scroll-to-Bottom Arrow */}
                      <div className="relative flex min-h-0 flex-1 flex-col">
                        <div
                          ref={messagesScrollRef}
                          onScroll={handleMessagesScroll}
                          className="flex-1 space-y-2.5 overflow-y-auto bg-stone-50/40 p-4"
                        >
                          {msgs.length === 0 ? (
                            <p className="py-10 text-center text-xs text-stone-400">
                              No messages recorded in this thread yet.
                            </p>
                          ) : (
                            msgs.map((msg) => {
                              if (msg.senderRole === 'note') {
                                return (
                                  <div key={msg.id} className="flex justify-center">
                                    <div className="max-w-[85%] space-y-0.5 rounded-lg border border-dashed border-stone-300 bg-stone-100 px-3 py-2 text-xs text-stone-800">
                                      <div className="flex items-center gap-1.5 text-[10px] font-semibold text-stone-600">
                                        <NotebookPen size={11} />
                                        <span>Private Note · {msg.senderName}</span>
                                        <span className="font-normal text-stone-400">
                                          {formatRelativeTimeShort(msg.createdAt)}
                                        </span>
                                      </div>
                                      <p
                                        dir="auto"
                                        style={{ unicodeBidi: 'plaintext' }}
                                        className="whitespace-pre-wrap break-words leading-5"
                                      >
                                        {msg.bodyText}
                                      </p>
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
                                    className={`max-w-[80%] rounded-xl px-3.5 py-2 text-xs ${
                                      isInbound
                                        ? 'border border-stone-200 bg-white text-ink'
                                        : isBot
                                          ? 'border border-stone-200 bg-stone-100 text-stone-800'
                                          : isPhoneApp
                                            ? 'border border-stone-300 bg-stone-50 text-ink'
                                            : 'bg-ink text-white'
                                    }`}
                                  >
                                    <div
                                      className={`mb-0.5 flex items-center gap-1.5 text-[10px] font-medium ${
                                        isInbound || isBot || isPhoneApp
                                          ? 'text-stone-500'
                                          : 'text-stone-300'
                                      }`}
                                    >
                                      {isPhoneApp && <ChannelBrandIcon platform={selected.platform} size={11} />}
                                      <span>
                                        {isInbound
                                          ? selected.senderName
                                          : isBot
                                            ? 'Automated'
                                            : isPhoneApp
                                              ? 'Phone App'
                                              : msg.senderName || 'Staff'}
                                      </span>
                                      <span className="font-normal opacity-75">
                                        {formatRelativeTimeShort(msg.createdAt)}
                                      </span>
                                    </div>
                                    <p
                                      dir="auto"
                                      style={{ unicodeBidi: 'plaintext' }}
                                      className="whitespace-pre-wrap break-words leading-5"
                                    >
                                      {msg.bodyText}
                                    </p>
                                  </div>
                                </div>
                              );
                            })
                          )}
                        </div>

                        {showScrollBottomBtn && (
                          <button
                            type="button"
                            onClick={() => scrollToChatBottom('smooth')}
                            aria-label="Scroll to latest messages"
                            title="Jump to latest messages"
                            className="absolute bottom-3 right-4 z-10 flex h-9 w-9 items-center justify-center rounded-full border border-stone-200 bg-white text-ink shadow-md transition hover:bg-stone-50 active:scale-95"
                          >
                            <ChevronDown size={18} />
                            {unseenBelowCount > 0 && (
                              <span className="absolute -right-1 -top-1.5 grid h-4 min-w-[16px] place-items-center rounded-full bg-emerald-600 px-1 text-[10px] font-bold text-white tabular-nums">
                                {unseenBelowCount > 99 ? '99+' : unseenBelowCount}
                              </span>
                            )}
                          </button>
                        )}
                      </div>

                      {/* Clean Composer */}
                      <form onSubmit={handleComposerSubmit} className="space-y-2 border-t border-stone-200 bg-white p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="inline-flex rounded-lg border border-stone-200 bg-stone-100 p-0.5 text-[11px]">
                            <button
                              type="button"
                              onClick={() => setComposerMode('reply')}
                              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition ${
                                composerMode === 'reply'
                                  ? 'bg-white text-ink shadow-xs font-semibold'
                                  : 'text-stone-600 hover:text-ink'
                              }`}
                            >
                              <ChannelBrandIcon platform={selected.platform} size={12} />
                              <span>Reply</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setComposerMode('note')}
                              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition ${
                                composerMode === 'note'
                                  ? 'bg-white text-ink shadow-xs font-semibold'
                                  : 'text-stone-600 hover:text-ink'
                              }`}
                            >
                              <NotebookPen size={12} /> Private Note
                            </button>
                          </div>

                          {composerMode === 'reply' && !isBotActive && (
                            <button
                              type="button"
                              onClick={() => setShowSnippets((v) => !v)}
                              className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[10.5px] font-medium transition ${
                                showSnippets
                                  ? 'border-ink bg-stone-100 text-ink'
                                  : 'border-stone-200 bg-white text-stone-600 hover:text-ink'
                              }`}
                            >
                              <Plus size={11} /> Snippets
                            </button>
                          )}
                        </div>

                        {composerMode === 'reply' && !isBotActive && showSnippets && (
                          <div className="flex flex-wrap gap-1.5">
                            {QUICK_REPLY_SNIPPETS.map((snip) => (
                              <button
                                key={snip.label}
                                type="button"
                                onClick={() => {
                                  setDraftText((cur) => (cur ? `${cur}\n${snip.text}` : snip.text));
                                  setShowSnippets(false);
                                }}
                                className="rounded-md border border-stone-200 bg-stone-50 px-2.5 py-1 text-[11px] font-medium text-stone-700 hover:bg-stone-100"
                              >
                                {snip.label}
                              </button>
                            ))}
                          </div>
                        )}

                        {composerMode === 'reply' && isBotActive ? (
                          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-stone-200 bg-stone-50 px-3 py-2 text-xs text-stone-600">
                            <span>
                              Replies are paused while automation handles this chat. You can still leave a <b>Private Note</b>.
                            </span>
                            <button
                              type="button"
                              onClick={() => void runThreadAction(selected.id, 'takeover')}
                              className="rounded-md bg-ink px-3 py-1 text-[11px] font-semibold text-white hover:bg-stone-800"
                            >
                              Take Over
                            </button>
                          </div>
                        ) : (
                          <div className="relative flex gap-2">
                            <FloatingSelectionToolbar
                              textareaRef={composerRef}
                              value={draftText}
                              onChangeValue={setDraftText}
                            />
                            <textarea
                              ref={composerRef}
                              rows={2}
                              dir="auto"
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
                                  ? 'Write a private team note…'
                                  : `Message ${selected.senderName}…`
                              }
                              className="flex-1 resize-none rounded-lg border border-stone-200 bg-stone-50/60 px-3 py-2 text-xs text-ink focus:border-ink focus:bg-white focus:outline-none"
                            />
                            <button
                              type="submit"
                              disabled={sendingMsg || !draftText.trim()}
                              className="inline-flex items-center gap-1.5 self-end rounded-lg bg-ink px-4 py-2 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-45"
                            >
                              <Send size={13} />
                              {sendingMsg ? 'Sending…' : composerMode === 'note' ? 'Save' : 'Send'}
                            </button>
                          </div>
                        )}

                        {composerFeedback && (
                          <p
                            className={`text-[11px] font-medium ${
                              composerFeedback.kind === 'err' ? 'text-rose-700' : 'text-stone-600'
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

            {/* MOBILE SHEET BACKDROP */}
            {mobileSheetMode !== 'closed' && (
              <div
                className="fixed inset-0 z-40 bg-black/35 lg:hidden"
                onClick={() => setMobileSheetMode('closed')}
              />
            )}

            {/* RIGHT PANE: SIDE-BY-SIDE BOOK FOR CLIENT / DETAILS INSPECTOR */}
            <aside
              className={`${
                mobileSheetMode !== 'closed'
                  ? 'fixed inset-x-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-50 block max-h-[84dvh] shadow-2xl'
                  : desktopRightMode !== 'closed'
                    ? 'hidden lg:block lg:max-h-[680px]'
                    : 'hidden'
              } surface-card space-y-3.5 overflow-y-auto p-4`}
            >
              {(() => {
                const activeRightMode: 'details' | 'book' =
                  mobileSheetMode !== 'closed'
                    ? mobileSheetMode === 'book' && canManageBookings && onCreateManualBooking
                      ? 'book'
                      : 'details'
                    : desktopRightMode === 'book' && canManageBookings && onCreateManualBooking
                      ? 'book'
                      : 'details';

                const setRightMode = (mode: 'details' | 'book') => {
                  if (mobileSheetMode !== 'closed') {
                    setMobileSheetMode(mode);
                  } else {
                    setDesktopRightMode(mode);
                  }
                };

                const closeRightPane = () => {
                  setMobileSheetMode('closed');
                  setDesktopRightMode('closed');
                };

                return (
                  <>
                    <div className="flex items-center justify-between gap-2 border-b border-stone-100 pb-2">
                      {canManageBookings && onCreateManualBooking ? (
                        <div className="inline-flex rounded-lg border border-stone-200 bg-stone-100 p-0.5 text-[11px]">
                          <button
                            type="button"
                            onClick={() => setRightMode('book')}
                            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-semibold transition ${
                              activeRightMode === 'book'
                                ? 'bg-white text-ink shadow-xs'
                                : 'text-stone-600 hover:text-ink'
                            }`}
                          >
                            <CalendarPlus size={12} /> Book for Client
                          </button>
                          <button
                            type="button"
                            onClick={() => setRightMode('details')}
                            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-semibold transition ${
                              activeRightMode === 'details'
                                ? 'bg-white text-ink shadow-xs'
                                : 'text-stone-600 hover:text-ink'
                            }`}
                          >
                            <PanelRight size={12} /> Details
                          </button>
                        </div>
                      ) : (
                        <span className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                          Details
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={closeRightPane}
                        className="grid h-7 w-7 shrink-0 place-items-center rounded-md border border-stone-200 text-stone-600 hover:bg-stone-50 hover:text-ink"
                        aria-label="Close side panel"
                      >
                        <X size={13} />
                      </button>
                    </div>

                    {!selected ? (
                      <p className="py-6 text-center text-xs text-stone-400">
                        Select a conversation first.
                      </p>
                    ) : activeRightMode === 'book' && canManageBookings && onCreateManualBooking ? (
                      <CrmInlineBookingPanel
                        key={selected.id}
                        conversation={selected}
                        provider={provider}
                        services={services}
                        offers={offers}
                        teamMembers={teamMembers}
                        windowExpired={describeWindowCountdown(selected.windowExpiresAt, selected.platform).expired}
                        onCreateManualBooking={onCreateManualBooking}
                        onBookingCreated={async (res) => {
                          const targetConvoId = selected.id;
                          setSelectedId(targetConvoId);
                          if (pipelineTab !== 'all') {
                            const nextBucket: CrmPipelineTab =
                              res.booking?.bookingStatus === 'pending' ? 'pending' : 'booked';
                            setPipelineTab(nextBucket);
                          }
                          await loadInbox({ silent: true });
                          window.requestAnimationFrame(() => scrollToChatBottom('smooth'));
                        }}
                        onClose={closeRightPane}
                      />
                    ) : (
                      <>
                        <div className="space-y-1">
                          <div className="flex items-center gap-2">
                            <ChannelBrandIcon platform={selected.platform} size={15} />
                            <p
                              dir="auto"
                              style={{ unicodeBidi: 'plaintext' }}
                              className="truncate text-sm font-semibold text-ink"
                            >
                              {selected.senderName}
                            </p>
                          </div>
                          <p className="text-xs text-stone-500">
                            {selected.platform === 'whatsapp'
                              ? selected.senderUsername || selected.senderId
                              : selected.senderUsername
                                ? `@${selected.senderUsername.replace(/^@+/, '')}`
                                : selected.senderId}
                          </p>
                          <p className="pt-0.5 text-[11px] text-stone-500">
                            Stage: <span className="font-medium text-ink">{selected.journeyStageLabel}</span>
                          </p>
                        </div>

                        {/* Staff Assignment */}
                        <div className="space-y-1.5 border-t border-stone-100 pt-3">
                          <label className="flex items-center gap-1.5 text-[11px] font-medium text-stone-600">
                            <UserCheck size={12} /> Assigned staff
                          </label>
                          <select
                            value={selected.assignedTeamMemberId}
                            onChange={(e) =>
                              void handleAssignPatch(selected.id, { assignedTeamMemberId: e.target.value })
                            }
                            className="h-9 w-full rounded-lg border border-stone-200 bg-stone-50 px-2.5 text-xs text-ink"
                          >
                            <option value="">Unassigned</option>
                            {activeStaffOptions.map((m) => (
                              <option key={m.id} value={m.id}>
                                {m.displayName} ({m.roleName})
                              </option>
                            ))}
                          </select>
                        </div>

                        {/* Labels / Tags */}
                        <div className="space-y-2 border-t border-stone-100 pt-3">
                          <div className="flex items-center justify-between gap-2">
                            <span className="flex items-center gap-1.5 text-[11px] font-medium text-stone-600">
                              <Tag size={12} /> Labels
                            </span>
                            <button
                              type="button"
                              onClick={() => setShowLabelPicker((v) => !v)}
                              className="text-[11px] font-medium text-stone-600 hover:text-ink"
                            >
                              {showLabelPicker ? 'Done' : '+ Add label'}
                            </button>
                          </div>

                          {selected.crmTags.length > 0 ? (
                            <div className="flex flex-wrap gap-1.5">
                              {selected.crmTags.map((t) => (
                                <span
                                  key={t}
                                  className="inline-flex items-center gap-1 rounded-md border border-stone-200 bg-stone-50 px-2 py-0.5 text-[11px] font-medium text-stone-700"
                                >
                                  {t}
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleAssignPatch(selected.id, {
                                        tags: selected.crmTags.filter((x) => x !== t),
                                      })
                                    }
                                    aria-label={`Remove label ${t}`}
                                    className="text-stone-400 hover:text-ink"
                                  >
                                    <X size={10} />
                                  </button>
                                </span>
                              ))}
                            </div>
                          ) : !showLabelPicker ? (
                            <p className="text-[11px] text-stone-400">No labels added.</p>
                          ) : null}

                          {showLabelPicker && (
                            <div className="space-y-2 rounded-lg border border-stone-200 bg-stone-50/70 p-2.5">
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
                                    className="rounded-md border border-stone-200 bg-white px-2 py-0.5 text-[10.5px] font-medium text-stone-700 hover:border-ink hover:text-ink"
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
                                  className="h-8 min-w-0 flex-1 rounded-md border border-stone-200 bg-white px-2.5 text-[11px] text-ink"
                                />
                                <button
                                  type="submit"
                                  disabled={!customTagInput.trim()}
                                  className="h-8 rounded-md bg-ink px-2.5 text-[11px] font-semibold text-white disabled:opacity-40"
                                >
                                  Add
                                </button>
                              </form>
                            </div>
                          )}
                        </div>

                        {/* Linked Booking Summary */}
                        <div className="space-y-2.5 border-t border-stone-100 pt-3">
                          <p className="text-[11px] font-medium text-stone-600">Booking</p>

                          {selected.linkedBooking ? (
                            <div className="space-y-2 rounded-lg border border-stone-200 bg-stone-50/70 p-3 text-xs">
                              <div className="flex items-start justify-between gap-2">
                                <span className="font-semibold text-ink">
                                  {selected.linkedBooking.serviceSummary}
                                </span>
                                <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-stone-200 bg-white px-1.5 py-0.5 text-[10px] font-medium capitalize text-stone-700">
                                  <span
                                    className={`h-[5px] w-[5px] rounded-full ${bookingStatusDotClass(
                                      selected.linkedBooking.bookingStatus,
                                    )}`}
                                  />
                                  {selected.linkedBooking.bookingStatus.replace('_', ' ')}
                                </span>
                              </div>
                              <p className="text-[11px] text-stone-600 tabular-nums">
                                {selected.linkedBooking.bookingDate} · {selected.linkedBooking.startTime}–{selected.linkedBooking.endTime}
                                {selected.linkedBooking.branchName ? ` · ${selected.linkedBooking.branchName}` : ''}
                              </p>
                              <div className="flex items-center justify-between text-[11px]">
                                <span className="font-medium text-ink tabular-nums">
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
                                  onClick={async (e) => {
                                    triggerParticleBurst(e.currentTarget, { color: '#10b981' });
                                    setConfirmingBookingId(selected.linkedBooking!.id);
                                    try {
                                      await onMutateBooking(selected.linkedBooking!.id, 'confirm');
                                      await loadInbox({ silent: true });
                                    } finally {
                                      setConfirmingBookingId('');
                                    }
                                  }}
                                  className="w-full rounded-lg bg-ink py-1.5 text-[11px] font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
                                >
                                  {confirmingBookingId === selected.linkedBooking.id
                                    ? 'Confirming…'
                                    : 'Confirm & Send QR'}
                                </button>
                              )}

                              {selected.linkedBooking.qrToken && (
                                <a
                                  href={`/check-in/${encodeURIComponent(selected.linkedBooking.qrToken)}`}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex w-full items-center justify-center gap-1 rounded-lg border border-stone-200 bg-white py-1.5 text-[11px] font-medium text-ink hover:bg-stone-50"
                                >
                                  <ExternalLink size={11} /> View QR Pass
                                </a>
                              )}
                            </div>
                          ) : (
                            <p className="text-[11px] text-stone-400">No linked booking yet.</p>
                          )}

                          {canManageBookings && (
                            <button
                              type="button"
                              onClick={() => {
                                if (onCreateManualBooking) {
                                  setRightMode('book');
                                } else {
                                  openBookPanelForSelected(selected);
                                }
                              }}
                              className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-ink px-3 py-2 text-xs font-semibold text-white hover:bg-stone-800"
                            >
                              <CalendarPlus size={13} /> Book for Client
                            </button>
                          )}
                        </div>
                      </>
                    )}
                  </>
                );
              })()}
            </aside>
          </div>
        </div>
      )}

      {/* SUB-TAB 2: CONNECTED PLATFORMS & 1,000 WHATSAPP QUOTA COUNTER */}
      {subTab === 'connections' && canManageSettings && (
        <div className="space-y-5">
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
          <div className="inline-flex w-full rounded-lg border border-stone-200 bg-stone-100 p-0.5 sm:w-auto">
            <button
              type="button"
              onClick={() => setSetupChannel('whatsapp')}
              className={`inline-flex flex-1 items-center justify-center gap-2 rounded-md px-4 py-1.5 text-xs font-semibold transition sm:flex-initial ${
                setupChannel === 'whatsapp'
                  ? 'bg-white text-ink shadow-xs'
                  : 'text-stone-600 hover:text-ink'
              }`}
            >
              <WhatsAppBrandIcon size={15} /> WhatsApp
            </button>
            <button
              type="button"
              onClick={() => setSetupChannel('instagram')}
              className={`inline-flex flex-1 items-center justify-center gap-2 rounded-md px-4 py-1.5 text-xs font-semibold transition sm:flex-initial ${
                setupChannel === 'instagram'
                  ? 'bg-white text-ink shadow-xs'
                  : 'text-stone-600 hover:text-ink'
              }`}
            >
              <InstagramBrandIcon size={15} /> Instagram
            </button>
          </div>

          {setupChannel === 'whatsapp' ? (
            <section className="surface-card p-4 sm:p-6 space-y-5">
              <DmMessageEditorCard
                embedded
                channel="whatsapp"
                adminFetch={adminFetch}
                onSaved={onSaved}
                onError={onError}
              />

              <form
                onSubmit={(e) => void saveDelay(e, 'WhatsApp')}
                className="flex flex-wrap items-center justify-between gap-3 border-t border-stone-100 pt-4 text-xs"
              >
                <span className="font-medium text-ink">No-reply alert delay (minutes)</span>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min={0}
                    max={1440}
                    value={greetingFollowupMinutes}
                    onChange={(e) => setGreetingFollowupMinutes(e.target.value)}
                    className="h-9 w-24 rounded-lg border border-stone-200 bg-white px-3 text-ink tabular-nums"
                  />
                  <button
                    type="submit"
                    disabled={savingDelay}
                    className="primary-button min-h-9 bg-ink px-4 text-xs"
                  >
                    {savingDelay ? 'Saving…' : 'Save'}
                  </button>
                </div>
              </form>
            </section>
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
                <form
                  onSubmit={(e) => void saveDelay(e, 'Instagram DM')}
                  className="flex flex-wrap items-center justify-between gap-3 border-t border-stone-100 pt-4 text-xs"
                >
                  <span className="font-medium text-ink">No-reply alert delay (minutes)</span>
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      min={0}
                      max={1440}
                      value={greetingFollowupMinutes}
                      onChange={(e) => setGreetingFollowupMinutes(e.target.value)}
                      className="h-9 w-24 rounded-lg border border-stone-200 bg-white px-3 text-ink tabular-nums"
                    />
                    <button
                      type="submit"
                      disabled={savingDelay}
                      className="primary-button min-h-9 bg-ink px-4 text-xs"
                    >
                      {savingDelay ? 'Saving…' : 'Save'}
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
