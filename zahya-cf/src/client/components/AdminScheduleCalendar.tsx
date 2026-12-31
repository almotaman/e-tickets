import {
  AlertTriangle,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Copy,
  ExternalLink,
  Home,
  LayoutList,
  MapPin,
  MessageCircle,
  Play,
  Plus,
  QrCode,
  RefreshCw,
  RotateCcw,
  Send,
  Store,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { formatCancelledRemaining, isCancelledExpired } from '../../shared/bookingLifecycle.ts';
import {
  getActiveBranches,
  getEligibleStaffForBranch,
  resolveBookingLocationDisplay,
} from '../../shared/branches.ts';
import {
  computeMultiServiceQuote,
  formatCurrency,
  getServicePriceLines,
  resolveAvailableCurrencyLines,
} from '../../shared/pricing.ts';
import { getEligibleStaffForServices } from '../../shared/staffAllocation.ts';
import { bookingWhatsAppUrl, buildBookingWhatsAppMessage } from '../../shared/whatsappMessage.ts';
import type {
  Booking,
  DmChannelPlatform,
  DmHandoffThread,
  Provider,
  Service,
  StoreTeamMember,
} from '../../shared/types.ts';
import {
  AnimatedEmptyTransition,
  HoldToConfirmButton,
  triggerParticleBurst,
  useElasticOverscroll,
} from './MotionPrimitives.tsx';
import { AdminQrScanner, CheckedInQueuePanel, type QrRedeemResult } from './AdminQrScanner.tsx';
import { ChannelBrandIcon, InstagramBrandIcon, WhatsAppBrandIcon } from './PlatformIcons.tsx';

export interface ExternalManualBookingPrefill {
  nonce: number;
  clientName?: string;
  contact?: string;
  serviceIds?: string[];
  date?: string;
  time?: string;
  notes?: string;
  fromHandoffThreadId?: string;
}

export type CalendarViewMode = 'week' | 'day' | 'month' | 'list';
export type BookingMutationAction =
  | 'confirm'
  | 'reject_receipt'
  | 'cancel'
  | 'complete'
  | 'check_in'
  | 'reactivate'
  | 'delete';

export interface ManualBookingInput {
  clientName: string;
  clientWhatsapp: string;
  serviceIds: string[];
  bookingDate: string;
  startTime: string;
  staffMemberId: string;
  branchId?: string;
  currency?: string;
  locationMode: 'studio' | 'home';
  clientAddress: string;
  bookingStatus: 'confirmed' | 'pending';
  depositStatus: 'verified' | 'unpaid' | 'pending_review';
  generateQr: boolean;
  allowConflictOverride: boolean;
  notes: string;
  conversationId?: string;
}

export interface ManualBookingConflict {
  id: string;
  clientName: string;
  serviceSummary: string;
  startTime: string;
  endTime: string;
  staffMemberName: string;
}

export interface ManualBookingDmNotification {
  linked: boolean;
  sent: boolean;
  kind?: 'qr_confirmed' | 'pending_ack';
  reason?: string;
  platform?: DmChannelPlatform;
  checkInUrl?: string;
}

export interface ManualBookingResult {
  ok: boolean;
  error?: string;
  conflict?: boolean;
  conflicts?: ManualBookingConflict[];
  booking?: Booking;
  checkInUrl?: string;
  dmNotification?: ManualBookingDmNotification;
}

function isArchivedBooking(booking: Booking): boolean {
  return booking.bookingStatus === 'cancelled' || booking.bookingStatus === 'completed';
}

const HOUR_HEIGHT = 68;

const STATUS_THEMES = {
  waiting_deposit: {
    label: 'Waiting Deposit',
    card: 'border-stone-200 border-l-amber-500 bg-white text-ink hover:bg-stone-50',
    pill: 'border border-stone-200 bg-stone-50 text-stone-700',
    dot: 'bg-amber-500',
    swatch: 'border-amber-500 bg-white',
  },
  check_receipt: {
    label: 'Check Receipt',
    card: 'border-stone-200 border-l-sky-600 bg-white text-ink hover:bg-stone-50',
    pill: 'border border-stone-200 bg-stone-50 text-stone-700',
    dot: 'bg-sky-600',
    swatch: 'border-sky-600 bg-white',
  },
  receipt_rejected: {
    label: 'Receipt Rejected',
    card: 'border-stone-200 border-l-rose-600 bg-white text-ink hover:bg-stone-50',
    pill: 'border border-stone-200 bg-stone-50 text-stone-700',
    dot: 'bg-rose-600',
    swatch: 'border-rose-600 bg-white',
  },
  confirmed: {
    label: 'Confirmed',
    card: 'border-stone-200 border-l-emerald-600 bg-white text-ink hover:bg-stone-50',
    pill: 'border border-stone-200 bg-stone-50 text-stone-700',
    dot: 'bg-emerald-600',
    swatch: 'border-emerald-600 bg-white',
  },
  checked_in: {
    label: 'Checked In',
    card: 'border-stone-200 border-l-emerald-700 bg-white text-ink hover:bg-stone-50',
    pill: 'border border-stone-200 bg-stone-50 text-stone-700',
    dot: 'bg-emerald-700',
    swatch: 'border-emerald-700 bg-white',
  },
  completed: {
    label: 'Completed',
    card: 'border-stone-200 border-l-stone-700 bg-stone-50 text-stone-700 hover:bg-stone-100',
    pill: 'border border-stone-200 bg-stone-50 text-stone-700',
    dot: 'bg-stone-700',
    swatch: 'border-stone-700 bg-stone-50',
  },
  cancelled: {
    label: 'Cancelled',
    card: 'border-stone-200 border-l-stone-400 bg-stone-50 text-stone-500 opacity-75 hover:opacity-100',
    pill: 'border border-stone-200 bg-stone-100 text-stone-600',
    dot: 'bg-stone-400',
    swatch: 'border-stone-400 bg-stone-100',
  },
} as const;

export function getBookingTheme(booking: Booking) {
  if (booking.bookingStatus === 'cancelled') return STATUS_THEMES.cancelled;
  if (booking.bookingStatus === 'completed') return STATUS_THEMES.completed;
  if (booking.bookingStatus === 'checked_in' || booking.qrStatus === 'used') return STATUS_THEMES.checked_in;
  if (booking.bookingStatus === 'confirmed') return STATUS_THEMES.confirmed;
  if (booking.depositStatus === 'pending_review') return STATUS_THEMES.check_receipt;
  if (booking.depositStatus === 'rejected') return STATUS_THEMES.receipt_rejected;
  return STATUS_THEMES.waiting_deposit;
}

function cairoTodayInfo(): { date: string; minutes: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const pick = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  const hour = Number(pick('hour')) % 24;
  const minute = Number(pick('minute'));
  return {
    date: `${pick('year')}-${pick('month')}-${pick('day')}`,
    minutes: hour * 60 + minute,
  };
}

function parseYmd(dateStr: string): Date {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y || 2026, (m || 1) - 1, d || 1));
}

function formatYmd(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function shiftDate(dateStr: string, days: number): string {
  const d = parseYmd(dateStr);
  d.setUTCDate(d.getUTCDate() + days);
  return formatYmd(d);
}

function shiftMonth(dateStr: string, months: number): string {
  const d = parseYmd(dateStr);
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  return formatYmd(d);
}

function weekStartSaturday(dateStr: string): string {
  const d = parseYmd(dateStr);
  const offset = (d.getUTCDay() + 1) % 7; // Saturday = 0, Sunday = 1, ..., Friday = 6
  d.setUTCDate(d.getUTCDate() - offset);
  return formatYmd(d);
}

function buildMonthCells(dateStr: string): Array<{ date: string; inMonth: boolean }> {
  const first = parseYmd(dateStr);
  const targetMonth = first.getUTCMonth();
  first.setUTCDate(1);
  const start = weekStartSaturday(formatYmd(first));
  const cells: Array<{ date: string; inMonth: boolean }> = [];
  for (let i = 0; i < 42; i++) {
    const cellDate = shiftDate(start, i);
    const inMonth = parseYmd(cellDate).getUTCMonth() === targetMonth;
    cells.push({ date: cellDate, inMonth });
  }
  // Drop trailing 6th row if completely in next month
  if (cells.slice(35).every((c) => !c.inMonth)) {
    return cells.slice(0, 35);
  }
  return cells;
}

function formatDateLabel(dateStr: string, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat('en', { ...options, timeZone: 'UTC' }).format(parseYmd(dateStr));
}

function parseMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return 0;
  return Math.max(0, Math.min(24 * 60, h * 60 + m));
}

function formatHourLabel(hour: number): string {
  if (hour === 0 || hour === 24) return '12 AM';
  if (hour === 12) return '12 PM';
  return hour < 12 ? `${hour} AM` : `${hour - 12} PM`;
}

function isProviderWorkingDay(provider: Provider, dateStr: string): boolean {
  const names = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const dayName = names[parseYmd(dateStr).getUTCDay()];
  const normalized = provider.workingDays.map((w) => w.trim().toLowerCase());
  return normalized.includes(dayName.toLowerCase()) || normalized.includes(dayName.slice(0, 3).toLowerCase());
}

interface PositionedBooking {
  booking: Booking;
  startMin: number;
  endMin: number;
  lane: number;
  laneCount: number;
}

function layoutDayEvents(dayBookings: Booking[]): PositionedBooking[] {
  const sorted = [...dayBookings]
    .map((booking) => {
      const startMin = parseMinutes(booking.startTime);
      const rawEnd = parseMinutes(booking.endTime);
      const endMin = Math.max(startMin + 30, rawEnd);
      return { booking, startMin, endMin };
    })
    .sort((a, b) => a.startMin - b.startMin || b.endMin - a.endMin);

  const clusters: Array<Array<{ booking: Booking; startMin: number; endMin: number; lane: number }>> = [];
  let activeCluster: Array<{ booking: Booking; startMin: number; endMin: number; lane: number }> = [];
  let clusterEnd = -1;

  for (const item of sorted) {
    if (activeCluster.length > 0 && item.startMin >= clusterEnd) {
      clusters.push(activeCluster);
      activeCluster = [];
      clusterEnd = -1;
    }
    const usedLanes = new Set(
      activeCluster.filter((other) => other.endMin > item.startMin).map((other) => other.lane),
    );
    let lane = 0;
    while (usedLanes.has(lane)) lane++;
    activeCluster.push({ ...item, lane });
    clusterEnd = Math.max(clusterEnd, item.endMin);
  }
  if (activeCluster.length > 0) clusters.push(activeCluster);

  const result: PositionedBooking[] = [];
  for (const cluster of clusters) {
    const laneCount = Math.max(1, ...cluster.map((c) => c.lane + 1));
    for (const c of cluster) {
      result.push({ ...c, laneCount });
    }
  }
  return result;
}

export function AdminScheduleCalendar({
  provider,
  bookings,
  services = [],
  staffMembers = [],
  dmHandoffs = [],
  canManageBookings = true,
  syncStatus,
  onManualRefresh,
  onMutateBooking,
  onCreateManualBooking,
  onAssignStaff,
  onResumeDmHandoff,
  onSendDmHandoffReply,
  onRedeemQr,
  externalManualPrefill,
  onConsumeExternalManualPrefill,
  onOpenCrmInbox,
}: {
  provider: Provider;
  bookings: Booking[];
  services?: Service[];
  staffMembers?: StoreTeamMember[];
  dmHandoffs?: DmHandoffThread[];
  canManageBookings?: boolean;
  syncStatus: { syncing: boolean; lastSyncedAt: number | null };
  onManualRefresh: () => void;
  onMutateBooking: (id: string, action: BookingMutationAction) => Promise<void>;
  onCreateManualBooking?: (input: ManualBookingInput) => Promise<ManualBookingResult>;
  onAssignStaff?: (bookingId: string, staffMemberId: string) => Promise<void>;
  onResumeDmHandoff?: (threadId: string) => Promise<void>;
  onSendDmHandoffReply?: (
    threadId: string,
    message: string,
  ) => Promise<{ ok: boolean; error?: string; thread?: DmHandoffThread }>;
  onRedeemQr: (token: string) => Promise<QrRedeemResult>;
  externalManualPrefill?: ExternalManualBookingPrefill | null;
  onConsumeExternalManualPrefill?: () => void;
  onOpenCrmInbox?: () => void;
}) {
  const [cairoNow, setCairoNow] = useState(cairoTodayInfo);
  const [view, setView] = useState<CalendarViewMode>(() =>
    typeof window !== 'undefined' && window.innerWidth < 640 ? 'day' : 'week',
  );
  const [cursorDate, setCursorDate] = useState(() => cairoTodayInfo().date);
  const [showHistory, setShowHistory] = useState(false);
  const [staffFilter, setStaffFilter] = useState('all');
  const [branchFilter, setBranchFilter] = useState('all');
  const [listFilter, setListFilter] = useState<'all' | 'pending' | 'confirmed' | 'checked_in' | 'completed' | 'cancelled'>('all');
  const [showQrScanner, setShowQrScanner] = useState(false);
  const [showCancelledRecovery, setShowCancelledRecovery] = useState(false);
  const [resumingThreadId, setResumingThreadId] = useState('');
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [sendingThreadId, setSendingThreadId] = useState('');
  const [replyFeedback, setReplyFeedback] = useState<
    Record<string, { kind: 'success' | 'error'; text: string }>
  >({});
  const [selectedBookingId, setSelectedBookingId] = useState<string | null>(null);
  const [busyBookingId, setBusyBookingId] = useState('');
  const listScrollRef = useElasticOverscroll<HTMLDivElement>();

  const checkedInQueue = useMemo(
    () =>
      bookings
        .filter((b) => b.bookingStatus === 'checked_in')
        .sort(
          (a, b) =>
            a.bookingDate.localeCompare(b.bookingDate) ||
            a.startTime.localeCompare(b.startTime) ||
            a.createdAt.localeCompare(b.createdAt),
        ),
    [bookings],
  );

  // Manual Booking modal state
  const [manualModalOpen, setManualModalOpen] = useState(false);
  const [manualClientName, setManualClientName] = useState('');
  const [manualContact, setManualContact] = useState('');
  const [manualServiceIds, setManualServiceIds] = useState<string[]>([]);
  const [manualDate, setManualDate] = useState(() => cairoTodayInfo().date);
  const [manualTime, setManualTime] = useState('12:00');
  const [manualStaffId, setManualStaffId] = useState('any');
  const [manualBranchId, setManualBranchId] = useState('');
  const [manualCurrency, setManualCurrency] = useState('');
  const [manualLocationMode, setManualLocationMode] = useState<'studio' | 'home'>('studio');
  const [manualAddress, setManualAddress] = useState('');
  const [manualBookingStatus, setManualBookingStatus] = useState<'confirmed' | 'pending'>('confirmed');
  const [manualDepositStatus, setManualDepositStatus] = useState<'verified' | 'unpaid' | 'pending_review'>('unpaid');
  const [manualGenerateQr, setManualGenerateQr] = useState(true);
  const [manualNotes, setManualNotes] = useState('');
  const [manualAllowOverride, setManualAllowOverride] = useState(false);
  const [manualSubmitting, setManualSubmitting] = useState(false);
  const [manualError, setManualError] = useState('');
  const [manualConflicts, setManualConflicts] = useState<ManualBookingConflict[]>([]);
  const [manualCreatedResult, setManualCreatedResult] = useState<{
    checkInUrl: string;
    clientName: string;
    fromHandoffThreadId?: string;
  } | null>(null);
  const [manualFromThreadId, setManualFromThreadId] = useState<string>('');
  const [sendingQrToChat, setSendingQrToChat] = useState(false);
  const [sentQrToChat, setSentQrToChat] = useState(false);
  const [copiedManualQr, setCopiedManualQr] = useState(false);

  const lastExternalPrefillNonceRef = useRef<number>(0);
  useEffect(() => {
    if (!externalManualPrefill || externalManualPrefill.nonce === lastExternalPrefillNonceRef.current) return;
    lastExternalPrefillNonceRef.current = externalManualPrefill.nonce;
    openManualModal(externalManualPrefill);
    onConsumeExternalManualPrefill?.();
  });

  const activeBranches = useMemo(() => getActiveBranches(provider), [provider]);
  const primaryBranchId = activeBranches[0]?.id || '';

  const matchesBranchFilter = (b: Booking) => {
    if (branchFilter === 'all' || activeBranches.length <= 1) return true;
    const bid = (b.branchId || '').trim();
    if (bid) return bid === branchFilter;
    return branchFilter === primaryBranchId;
  };

  const activeServices = useMemo(
    () => services.filter((s) => s.isActive),
    [services],
  );

  const manualSelectedServices = useMemo(
    () => activeServices.filter((s) => manualServiceIds.includes(s.id)),
    [activeServices, manualServiceIds],
  );

  const manualCurrencyLines = useMemo(
    () => resolveAvailableCurrencyLines(provider, manualSelectedServices),
    [provider, manualSelectedServices],
  );

  const manualQuote = useMemo(() => {
    if (manualSelectedServices.length === 0) return null;
    try {
      const picked = manualCurrencyLines.some((l) => l.currency === manualCurrency)
        ? manualCurrency
        : manualCurrencyLines[0]?.currency;
      return computeMultiServiceQuote(provider, manualSelectedServices, picked);
    } catch {
      return null;
    }
  }, [provider, manualSelectedServices, manualCurrencyLines, manualCurrency]);

  function openManualModal(prefill?: {
    clientName?: string;
    contact?: string;
    serviceIds?: string[];
    date?: string;
    time?: string;
    notes?: string;
    fromHandoffThreadId?: string;
  }) {
    const fallbackService = activeServices[0] ? [activeServices[0].id] : [];
    const preIds = (prefill?.serviceIds ?? []).filter((id) =>
      activeServices.some((s) => s.id === id),
    );
    setManualClientName(prefill?.clientName ?? '');
    setManualContact(prefill?.contact ?? '');
    setManualServiceIds(preIds.length > 0 ? preIds : fallbackService);
    setManualDate(prefill?.date || cursorDate || cairoNow.date);
    setManualTime(prefill?.time || '12:00');
    setManualStaffId('any');
    setManualBranchId(
      branchFilter !== 'all' && activeBranches.some((b) => b.id === branchFilter)
        ? branchFilter
        : activeBranches[0]?.id || '',
    );
    setManualCurrency('');
    setManualLocationMode('studio');
    setManualAddress('');
    setManualBookingStatus('confirmed');
    setManualDepositStatus('unpaid');
    setManualGenerateQr(true);
    setManualNotes(prefill?.notes ?? '');
    setManualAllowOverride(false);
    setManualError('');
    setManualConflicts([]);
    setManualFromThreadId(prefill?.fromHandoffThreadId ?? '');
    setManualCreatedResult(null);
    setSendingQrToChat(false);
    setSentQrToChat(false);
    setCopiedManualQr(false);
    setManualModalOpen(true);
  }

  async function handleSubmitManualBooking(e: React.FormEvent) {
    e.preventDefault();
    if (!onCreateManualBooking) return;
    if (!manualClientName.trim()) {
      setManualError('Enter the client name.');
      return;
    }
    if (manualServiceIds.length === 0) {
      setManualError('Select at least one service.');
      return;
    }
    setManualSubmitting(true);
    setManualError('');
    try {
      const res = await onCreateManualBooking({
        clientName: manualClientName.trim(),
        clientWhatsapp: manualContact.trim(),
        serviceIds: manualServiceIds,
        bookingDate: manualDate,
        startTime: manualTime,
        staffMemberId: manualStaffId,
        ...(manualLocationMode === 'studio' && manualBranchId ? { branchId: manualBranchId } : {}),
        currency: manualQuote?.currency,
        locationMode: manualLocationMode,
        clientAddress: manualAddress.trim(),
        bookingStatus: manualBookingStatus,
        depositStatus: manualDepositStatus,
        generateQr: manualGenerateQr,
        allowConflictOverride: manualAllowOverride,
        notes: manualNotes.trim(),
        ...(manualFromThreadId ? { conversationId: manualFromThreadId } : {}),
      });
      if (!res.ok) {
        setManualConflicts(res.conflict ? (res.conflicts ?? []) : []);
        setManualError(res.error || 'Could not create manual booking.');
        return;
      }
      setManualConflicts([]);
      if (res.dmNotification?.sent) {
        setSentQrToChat(true);
      }
      if (res.booking?.bookingDate) {
        setCursorDate(res.booking.bookingDate);
      }
      if (res.checkInUrl) {
        setManualCreatedResult({
          checkInUrl: res.checkInUrl,
          clientName: manualClientName.trim(),
          fromHandoffThreadId: manualFromThreadId || undefined,
        });
      } else {
        setManualModalOpen(false);
      }
    } finally {
      setManualSubmitting(false);
    }
  }

  const activeStaff = useMemo(
    () => staffMembers.filter((m) => m.isStaff && m.isActive),
    [staffMembers],
  );

  // Keep Cairo "Now" red indicator line live every minute
  useEffect(() => {
    const id = window.setInterval(() => setCairoNow(cairoTodayInfo()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  const selectedBooking = useMemo(
    () => (selectedBookingId ? bookings.find((b) => b.id === selectedBookingId) ?? null : null),
    [bookings, selectedBookingId],
  );

  const visibleCalendarBookings = useMemo(
    () =>
      bookings.filter((b) => {
        if (!showHistory && isArchivedBooking(b)) return false;
        if (staffFilter !== 'all' && b.staffMemberId !== staffFilter) return false;
        if (!matchesBranchFilter(b)) return false;
        return true;
      }),
    [bookings, showHistory, staffFilter, branchFilter, activeBranches, primaryBranchId],
  );

  const needsReviewBookings = useMemo(
    () =>
      bookings
        .filter((b) => b.bookingStatus === 'pending')
        .sort((a, b) => a.bookingDate.localeCompare(b.bookingDate) || a.startTime.localeCompare(b.startTime)),
    [bookings],
  );

  const recentCancelledBookings = useMemo(
    () =>
      bookings
        .filter((b) => b.bookingStatus === 'cancelled' && !isCancelledExpired(b.cancelledAt))
        .sort((a, b) => (b.cancelledAt || b.createdAt).localeCompare(a.cancelledAt || a.createdAt)),
    [bookings],
  );

  const todayBookings = useMemo(
    () => bookings.filter((b) => b.bookingDate === cairoNow.date && !isArchivedBooking(b)),
    [bookings, cairoNow.date],
  );

  const nextUpcomingBooking = useMemo(
    () =>
      bookings
        .filter((b) => !isArchivedBooking(b) && b.bookingDate >= cairoNow.date)
        .sort((a, b) => a.bookingDate.localeCompare(b.bookingDate) || a.startTime.localeCompare(b.startTime))[0] ??
      bookings
        .filter((b) => !isArchivedBooking(b))
        .sort((a, b) => b.bookingDate.localeCompare(a.bookingDate))[0],
    [bookings, cairoNow.date],
  );

  const activeRangeDates = useMemo(() => {
    if (view === 'day') return [cursorDate];
    if (view === 'week') {
      const start = weekStartSaturday(cursorDate);
      return Array.from({ length: 7 }, (_, i) => shiftDate(start, i));
    }
    return [];
  }, [cursorDate, view]);

  // Expand timeline hour range cleanly around provider hours and any bookings in visible range
  const { startHour, endHour } = useMemo(() => {
    let minH = Math.min(provider.openHour ?? 10, 9);
    let maxH = Math.max(provider.closeHour ?? 22, 21);
    const rangeSet = new Set(activeRangeDates);
    for (const b of visibleCalendarBookings) {
      if (rangeSet.size > 0 && !rangeSet.has(b.bookingDate)) continue;
      minH = Math.min(minH, Math.floor(parseMinutes(b.startTime) / 60));
      maxH = Math.max(maxH, Math.ceil(parseMinutes(b.endTime) / 60));
    }
    return {
      startHour: Math.max(0, minH),
      endHour: Math.min(24, Math.max(minH + 4, maxH)),
    };
  }, [activeRangeDates, provider.closeHour, provider.openHour, visibleCalendarBookings]);

  const hours = useMemo(
    () => Array.from({ length: endHour - startHour }, (_, i) => startHour + i),
    [startHour, endHour],
  );

  const rangeBookingsCount = useMemo(() => {
    if (activeRangeDates.length === 0) return visibleCalendarBookings.length;
    const set = new Set(activeRangeDates);
    return visibleCalendarBookings.filter((b) => set.has(b.bookingDate)).length;
  }, [activeRangeDates, visibleCalendarBookings]);

  const monthCells = useMemo(() => (view === 'month' ? buildMonthCells(cursorDate) : []), [cursorDate, view]);

  const listFiltered = useMemo(() => {
    return bookings
      .filter((b) => {
        if (staffFilter !== 'all' && b.staffMemberId !== staffFilter) return false;
        if (!matchesBranchFilter(b)) return false;
        if (listFilter === 'all') return showHistory || !isArchivedBooking(b);
        return b.bookingStatus === listFilter;
      })
      .sort((a, b) => a.bookingDate.localeCompare(b.bookingDate) || a.startTime.localeCompare(b.startTime));
  }, [bookings, listFilter, showHistory, staffFilter, branchFilter, activeBranches, primaryBranchId]);

  function navigatePeriod(dir: -1 | 1) {
    if (view === 'day') setCursorDate((d) => shiftDate(d, dir));
    else if (view === 'week') setCursorDate((d) => shiftDate(d, dir * 7));
    else if (view === 'month') setCursorDate((d) => shiftMonth(d, dir));
  }

  async function handleAction(id: string, action: BookingMutationAction) {
    setBusyBookingId(id);
    try {
      await onMutateBooking(id, action);
      if (action === 'complete' || action === 'cancel' || action === 'reactivate' || action === 'delete') {
        setSelectedBookingId(null);
      }
    } finally {
      setBusyBookingId('');
    }
  }

  const rangeTitle =
    view === 'day'
      ? formatDateLabel(cursorDate, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
      : view === 'week'
        ? `${formatDateLabel(activeRangeDates[0], { month: 'short', day: 'numeric' })} – ${formatDateLabel(activeRangeDates[6], { month: 'short', day: 'numeric', year: 'numeric' })}`
        : formatDateLabel(cursorDate, { month: 'long', year: 'numeric' });

  const lastSyncLabel = syncStatus.lastSyncedAt
    ? new Date(syncStatus.lastSyncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : 'Connecting…';

  return (
    <section className="space-y-3.5">
      {/* 1. Unified Command Header */}
      <div className="surface-card flex flex-col gap-3 p-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center gap-1">
            <button
              type="button"
              aria-label="Previous"
              onClick={() => navigatePeriod(-1)}
              className="icon-button h-9 w-9"
            >
              <ChevronLeft size={16} />
            </button>
            <button
              type="button"
              onClick={() => setCursorDate(cairoNow.date)}
              className="h-9 rounded-xl border border-stone-200 bg-white px-3 text-xs font-semibold text-ink hover:bg-stone-50"
            >
              Today
            </button>
            <button
              type="button"
              aria-label="Next"
              onClick={() => navigatePeriod(1)}
              className="icon-button h-9 w-9"
            >
              <ChevronRight size={16} />
            </button>
          </div>

          <h2 className="ms-1 font-display text-lg font-medium text-ink tabular-nums sm:text-xl">
            {view === 'list' ? `Bookings (${listFiltered.length})` : rangeTitle}
          </h2>

          <button
            type="button"
            onClick={onManualRefresh}
            title={`Live sync · ${lastSyncLabel}`}
            aria-label="Sync now"
            className="status-tag h-7 px-2 hover:bg-stone-100"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-600" />
            <RefreshCw size={10} className={syncStatus.syncing ? 'animate-spin' : ''} />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            className="inline-flex flex-1 rounded-xl border border-stone-200 bg-stone-50 p-0.5 sm:flex-initial"
            role="group"
            aria-label="Calendar view"
          >
            {(
              [
                ['day', 'Day'],
                ['week', 'Week'],
                ['month', 'Month'],
                ['list', 'List'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setView(id)}
                className={`inline-flex flex-1 items-center justify-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors sm:flex-initial sm:px-3 ${
                  view === id ? 'bg-ink text-white shadow-sm' : 'text-stone-600 hover:text-ink'
                }`}
              >
                {id === 'list' && <LayoutList size={12} />}
                {label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setShowQrScanner((v) => !v)}
              className={`inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold transition-colors ${
                showQrScanner
                  ? 'border-ink bg-ink text-white'
                  : 'border-stone-200 bg-white text-ink hover:bg-stone-50'
              }`}
            >
              <QrCode size={14} />
              <span className="hidden sm:inline">{showQrScanner ? 'Close QR' : 'Scan QR'}</span>
            </button>

            {canManageBookings && onCreateManualBooking && (
              <button
                type="button"
                onClick={() => openManualModal()}
                className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl bg-ink px-3.5 text-xs font-semibold text-white transition-colors hover:bg-stone-800"
              >
                <Plus size={14} /> Book
              </button>
            )}
          </div>
        </div>
      </div>

      {/* 2. Compact Status Pills & Quick Filters */}
      <div className="no-scrollbar flex items-center gap-2 overflow-x-auto pb-0.5 sm:flex-wrap">
        <button
          type="button"
          onClick={() => {
            if (needsReviewBookings[0]) {
              setSelectedBookingId(needsReviewBookings[0].id);
            } else {
              setView('list');
              setListFilter('pending');
            }
          }}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs font-medium text-ink transition hover:bg-stone-50"
        >
          {needsReviewBookings.length > 0 && <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />}
          <span>Review</span>
          <span className="count-chip">{needsReviewBookings.length}</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setCursorDate(cairoNow.date);
            setView('day');
          }}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs font-medium text-ink hover:bg-stone-50"
        >
          <span>Today</span>
          <span className="count-chip">{todayBookings.length}</span>
        </button>

        {dmHandoffs.length > 0 && onOpenCrmInbox && (
          <button
            type="button"
            onClick={onOpenCrmInbox}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs font-medium text-ink hover:bg-stone-50"
          >
            {dmHandoffs.some((h) => h.platform === 'whatsapp') ? (
              <WhatsAppBrandIcon size={13} />
            ) : (
              <InstagramBrandIcon size={13} />
            )}
            <span>CRM</span>
            <span className="count-chip">{dmHandoffs.length}</span>
          </button>
        )}

        {recentCancelledBookings.length > 0 && (
          <button
            type="button"
            onClick={() => setShowCancelledRecovery((v) => !v)}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
              showCancelledRecovery
                ? 'border-ink bg-ink text-white'
                : 'border-stone-200 bg-white text-ink hover:bg-stone-50'
            }`}
          >
            {!showCancelledRecovery && <span className="h-1.5 w-1.5 rounded-full bg-rose-600" />}
            <span>Cancelled 48h</span>
            <span
              className={`inline-flex items-center justify-center rounded px-1.5 py-0.5 text-[10.5px] font-semibold tabular-nums ${
                showCancelledRecovery ? 'bg-white/20 text-white' : 'bg-stone-100 text-stone-600'
              }`}
            >
              {recentCancelledBookings.length}
            </span>
          </button>
        )}

        <div className="ms-auto flex shrink-0 items-center gap-1.5">
          {view !== 'list' && (
            <input
              type="date"
              aria-label="Jump to date"
              value={cursorDate}
              onChange={(e) => e.target.value && setCursorDate(e.target.value)}
              className="h-8 rounded-full border border-stone-200 bg-white px-2.5 text-[11px] font-medium text-ink tabular-nums"
            />
          )}

          {activeBranches.length > 1 && (
            <select
              aria-label="Filter by branch"
              value={branchFilter}
              onChange={(e) => setBranchFilter(e.target.value)}
              className="h-8 max-w-[165px] rounded-full border border-stone-200 bg-white px-2.5 text-[11px] font-semibold text-ink"
            >
              <option value="all">All branches ({activeBranches.length})</option>
              {activeBranches.map((br) => (
                <option key={br.id} value={br.id}>
                  {br.name}
                </option>
              ))}
            </select>
          )}

          {activeStaff.length > 0 && (
            <select
              aria-label="Filter by staff"
              value={staffFilter}
              onChange={(e) => setStaffFilter(e.target.value)}
              className="h-8 rounded-full border border-stone-200 bg-white px-2.5 text-[11px] font-semibold text-ink"
            >
              <option value="all">All staff</option>
              {activeStaff.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.displayName}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={() => setShowHistory((v) => !v)}
            className={`h-8 shrink-0 rounded-full border px-3 text-[11px] font-semibold transition ${
              showHistory
                ? 'border-ink bg-ink text-white'
                : 'border-stone-200 bg-white text-stone-600 hover:text-ink'
            }`}
          >
            History
          </button>
        </div>
      </div>

      {showQrScanner ? (
        <AdminQrScanner
          onRedeemQr={onRedeemQr}
          checkedInBookings={checkedInQueue}
          canManageBookings={canManageBookings}
          onSelectBooking={(bookingId) => setSelectedBookingId(bookingId)}
          onMarkCompleted={async (bookingId) => {
            await onMutateBooking(bookingId, 'complete');
          }}
          onClose={() => setShowQrScanner(false)}
        />
      ) : (
        checkedInQueue.length > 0 && (
          <CheckedInQueuePanel
            bookings={checkedInQueue}
            canManageBookings={canManageBookings}
            onSelectBooking={(bookingId) => setSelectedBookingId(bookingId)}
            onMarkCompleted={async (bookingId) => {
              await onMutateBooking(bookingId, 'complete');
            }}
          />
        )
      )}

      {dmHandoffs.length > 0 && !onOpenCrmInbox && (
        <div className="rounded-2xl border border-amber-300 bg-amber-50/60 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="flex items-center gap-1.5 text-xs font-semibold text-amber-950">
              <InstagramBrandIcon size={14} /> Live DM Chats ({dmHandoffs.length})
            </p>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            {dmHandoffs.map((thread) => (
              <LiveDmChatCard
                key={thread.id}
                thread={thread}
                draft={replyDrafts[thread.id] ?? ''}
                isSending={sendingThreadId === thread.id}
                isResuming={resumingThreadId === thread.id}
                feedback={replyFeedback[thread.id]}
                canManageBookings={canManageBookings}
                onDraftChange={(val) => {
                  setReplyDrafts((prev) => ({ ...prev, [thread.id]: val }));
                  setReplyFeedback((prev) => {
                    if (prev[thread.id]?.kind !== 'success') return prev;
                    const next = { ...prev };
                    delete next[thread.id];
                    return next;
                  });
                }}
                onClearFeedback={() =>
                  setReplyFeedback((prev) => {
                    const next = { ...prev };
                    delete next[thread.id];
                    return next;
                  })
                }
                onSend={
                  onSendDmHandoffReply
                    ? async (message: string) => {
                        setSendingThreadId(thread.id);
                        setReplyFeedback((prev) => {
                          const next = { ...prev };
                          delete next[thread.id];
                          return next;
                        });
                        try {
                          const res = await onSendDmHandoffReply(thread.id, message);
                          if (res.ok) {
                            setReplyDrafts((prev) => ({ ...prev, [thread.id]: '' }));
                            setReplyFeedback((prev) => ({
                              ...prev,
                              [thread.id]: {
                                kind: 'success',
                                text: 'Sent · AI paused',
                              },
                            }));
                          } else {
                            setReplyFeedback((prev) => ({
                              ...prev,
                              [thread.id]: {
                                kind: 'error',
                                text: res.error || 'Could not send DM.',
                              },
                            }));
                          }
                        } finally {
                          setSendingThreadId('');
                        }
                      }
                    : undefined
                }
                onResume={
                  onResumeDmHandoff
                    ? () => {
                        setResumingThreadId(thread.id);
                        void onResumeDmHandoff(thread.id).finally(() => setResumingThreadId(''));
                      }
                    : undefined
                }
                onBook={
                  onCreateManualBooking
                    ? () => {
                        const handleLabel = thread.senderUsername
                          ? `@${thread.senderUsername.replace(/^@+/, '')}`
                          : '';
                        openManualModal({
                          clientName: thread.senderName || handleLabel || 'Instagram Client',
                          contact: handleLabel || `ig:${thread.senderId}`,
                          serviceIds: thread.draftServiceId ? [thread.draftServiceId] : [],
                          date: thread.draftDate || cairoNow.date,
                          time: thread.draftTime || '12:00',
                          notes: `Booked manually from DM (${handleLabel || thread.senderId})`,
                          fromHandoffThreadId: thread.id,
                        });
                      }
                    : undefined
                }
              />
            ))}
          </div>
        </div>
      )}

      {showCancelledRecovery && recentCancelledBookings.length > 0 && (
        <div className="rounded-2xl border border-rose-200 bg-rose-50/40 p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-bold text-rose-900">
              Cancelled ({recentCancelledBookings.length}) · 48h Window
            </p>
            <button
              type="button"
              onClick={() => setShowCancelledRecovery(false)}
              className="grid h-7 w-7 place-items-center rounded-lg border border-rose-200 bg-white text-rose-900 hover:bg-rose-50"
              aria-label="Close"
            >
              <X size={14} />
            </button>
          </div>
          <div className="grid gap-2.5 sm:grid-cols-2">
            {recentCancelledBookings.map((b) => {
              const remaining = formatCancelledRemaining(b.cancelledAt);
              const busy = busyBookingId === b.id;
              return (
                <div
                  key={b.id}
                  className="flex flex-col justify-between gap-2.5 rounded-xl border border-stone-200 bg-white p-3.5 text-xs"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="font-display text-base font-medium text-ink">{b.clientName}</span>
                      {remaining && (
                        <span className="rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[10px] font-semibold text-rose-800">
                          {remaining}
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-stone-600 tabular-nums">
                      {b.serviceSummary} · {b.bookingDate} ({b.startTime}–{b.endTime})
                    </p>
                    {b.cancellationReason && (
                      <p className="rounded-lg border border-stone-200 bg-stone-50 px-2.5 py-1.5 text-[11px] text-stone-700">
                        &ldquo;{b.cancellationReason}&rdquo;
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    <a
                      href={bookingWhatsAppUrl(
                        b.clientWhatsapp,
                        buildBookingWhatsAppMessage(b, b.serviceSummary, provider, 'providerToClient'),
                      )}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-800 hover:brightness-95"
                    >
                      <MessageCircle size={12} /> WhatsApp
                    </a>
                    {canManageBookings && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleAction(b.id, 'reactivate')}
                        className="inline-flex items-center gap-1 rounded-lg bg-ink px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
                      >
                        <RotateCcw size={12} /> Reactivate
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setSelectedBookingId(b.id)}
                      className="rounded-lg border border-stone-200 px-2.5 py-1.5 text-[11px] font-medium text-stone-700 hover:bg-stone-50"
                    >
                      Details
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Compact color legend dots */}
      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 px-1 text-[10px] font-semibold text-stone-500">
        {(
          [
            STATUS_THEMES.waiting_deposit,
            STATUS_THEMES.check_receipt,
            STATUS_THEMES.confirmed,
            STATUS_THEMES.checked_in,
            ...(showHistory ? [STATUS_THEMES.completed, STATUS_THEMES.cancelled] : []),
          ] as const
        ).map((t) => (
          <span key={t.label} className="inline-flex items-center gap-1">
            <span className={`h-2 w-2 rounded-full border ${t.swatch}`} />
            {t.label}
          </span>
        ))}
        <span className="ms-auto hidden items-center gap-2.5 sm:inline-flex">
          <span className="inline-flex items-center gap-1">
            <Store size={11} /> Studio
          </span>
          <span className="inline-flex items-center gap-1 text-violet-700">
            <Home size={11} /> Home
          </span>
        </span>
      </div>

      {/* Empty range quick-jump helper */}
      {(view === 'day' || view === 'week') && rangeBookingsCount === 0 && nextUpcomingBooking && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-stone-200 bg-white px-4 py-3 text-xs text-stone-600">
          <span>No appointments scheduled in this {view}.</span>
          <button
            type="button"
            onClick={() => setCursorDate(nextUpcomingBooking.bookingDate)}
            className="rounded-lg bg-emerald-700 px-3.5 py-1.5 font-semibold text-white hover:bg-emerald-800"
          >
            Jump to next booking ({formatDateLabel(nextUpcomingBooking.bookingDate, { month: 'short', day: 'numeric' })})
          </button>
        </div>
      )}

      {/* 4A. GOOGLE CALENDAR TIME-GRID (WEEK & DAY VIEWS) */}
      {(view === 'week' || view === 'day') && (
        <div className="overflow-x-auto rounded-2xl border border-stone-200 bg-white shadow-sm">
          <div className={view === 'week' ? 'min-w-[820px]' : 'w-full'}>
            {/* Sticky Day Columns Header */}
            <div
              className="grid border-b border-stone-200 bg-stone-50/90"
              style={{
                gridTemplateColumns:
                  view === 'week' ? '64px repeat(7, minmax(0, 1fr))' : '64px minmax(0, 1fr)',
              }}
            >
              <div className="flex items-end justify-center border-e border-stone-200 pb-2 text-[10px] font-semibold text-stone-400">
                Cairo
              </div>
              {activeRangeDates.map((day) => {
                const isToday = day === cairoNow.date;
                const openDay = isProviderWorkingDay(provider, day);
                const dayCount = visibleCalendarBookings.filter((b) => b.bookingDate === day).length;
                return (
                  <button
                    key={day}
                    type="button"
                    onClick={() => {
                      setCursorDate(day);
                      if (view === 'week') setView('day');
                    }}
                    className={`flex flex-col items-center justify-center gap-0.5 border-e border-stone-200 py-2.5 text-center transition-colors last:border-e-0 hover:bg-stone-100/70 ${
                      !openDay ? 'bg-stone-100/60' : ''
                    }`}
                  >
                    <span className="text-[11px] font-semibold uppercase tracking-wide text-stone-500">
                      {formatDateLabel(day, { weekday: 'short' })}
                    </span>
                    <span
                      className={`grid h-8 w-8 place-items-center rounded-full text-sm font-semibold tabular-nums ${
                        isToday ? 'bg-ink text-white' : 'text-ink'
                      }`}
                    >
                      {formatDateLabel(day, { day: 'numeric' })}
                    </span>
                    <div className="flex items-center gap-1">
                      {!openDay && (
                        <span className="rounded bg-stone-200 px-1.5 py-0.5 text-[9px] font-semibold text-stone-600">
                          Off
                        </span>
                      )}
                      {dayCount > 0 && (
                        <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-800 tabular-nums">
                          {dayCount}
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Hourly Time Grid */}
            <div
              className="relative grid"
              style={{
                height: `${hours.length * HOUR_HEIGHT}px`,
                gridTemplateColumns:
                  view === 'week' ? '64px repeat(7, minmax(0, 1fr))' : '64px minmax(0, 1fr)',
              }}
            >
              {/* Left Hour Axis */}
              <div className="relative border-e border-stone-200 bg-white">
                {hours.map((hr, idx) => (
                  <div
                    key={hr}
                    className="relative text-end pe-2 text-[11px] font-medium text-stone-400 tabular-nums"
                    style={{ height: `${HOUR_HEIGHT}px` }}
                  >
                    {idx > 0 && (
                      <span className="relative -top-2">{formatHourLabel(hr)}</span>
                    )}
                  </div>
                ))}
              </div>

              {/* Day Columns */}
              {activeRangeDates.map((day) => {
                const isToday = day === cairoNow.date;
                const openDay = isProviderWorkingDay(provider, day);
                const dayEvents = layoutDayEvents(
                  visibleCalendarBookings.filter((b) => b.bookingDate === day),
                );
                const nowOffsetPx = ((cairoNow.minutes - startHour * 60) / 60) * HOUR_HEIGHT;
                const showNowLine =
                  isToday && cairoNow.minutes >= startHour * 60 && cairoNow.minutes <= endHour * 60;

                return (
                  <div
                    key={day}
                    className={`relative border-e border-stone-200 last:border-e-0 ${
                      !openDay ? 'bg-stone-50/70' : ''
                    }`}
                  >
                    {/* Hourly & half-hourly rows + off-hour tint */}
                    {hours.map((hr) => {
                      const isOffHour =
                        !openDay || hr < provider.openHour || hr >= provider.closeHour;
                      return (
                        <div
                          key={hr}
                          className={`relative border-b border-stone-200/80 ${
                            isOffHour ? 'bg-stone-100/45' : ''
                          }`}
                          style={{ height: `${HOUR_HEIGHT}px` }}
                        >
                          <div className="pointer-events-none absolute inset-x-0 top-1/2 border-t border-dashed border-stone-200/50" />
                        </div>
                      );
                    })}

                    {/* Google Calendar-style Current Time "Now" Line */}
                    {showNowLine && (
                      <div
                        className="pointer-events-none absolute inset-x-0 z-20 flex items-center"
                        style={{ top: `${nowOffsetPx}px` }}
                      >
                        <span className="-ms-1.5 h-2.5 w-2.5 rounded-full bg-rose-600" />
                        <span className="h-[2px] flex-1 bg-rose-600" />
                      </div>
                    )}

                    {/* Positioned Event Blocks */}
                    {dayEvents.map(({ booking, startMin, endMin, lane, laneCount }) => {
                      const theme = getBookingTheme(booking);
                      const topPx = Math.max(2, ((startMin - startHour * 60) / 60) * HOUR_HEIGHT + 1);
                      const heightPx = Math.max(34, ((endMin - startMin) / 60) * HOUR_HEIGHT - 3);
                      const widthPct = 100 / laneCount;
                      const leftPct = lane * widthPct;
                      const compact = heightPx < 54;

                      return (
                        <button
                          key={booking.id}
                          type="button"
                          onClick={() => setSelectedBookingId(booking.id)}
                          style={{
                            top: `${topPx}px`,
                            height: `${heightPx}px`,
                            left: `calc(${leftPct}% + 3px)`,
                            width: `calc(${widthPct}% - 6px)`,
                          }}
                          className={`absolute z-10 overflow-hidden rounded-lg border border-l-4 px-2 py-1 text-start shadow-sm transition-all ${theme.card}`}
                        >
                          <div className="flex items-center justify-between gap-1 text-[10px] font-semibold tabular-nums">
                            <span className="truncate">
                              {booking.startTime}–{booking.endTime}
                            </span>
                            {booking.locationMode === 'home' ? (
                              <Home size={10} className="shrink-0 text-violet-700" />
                            ) : (
                              <Store size={10} className="shrink-0 opacity-65" />
                            )}
                          </div>
                          <p className="truncate text-xs font-bold leading-tight">
                            {booking.clientName}
                          </p>
                          {!compact && (
                            <p className="truncate text-[10px] opacity-85">
                              {booking.serviceSummary}
                              {booking.staffMemberName ? ` · ${booking.staffMemberName}` : ''}
                            </p>
                          )}
                          {heightPx >= 76 && (
                            <span className="mt-1 inline-flex items-center gap-1 rounded bg-white/80 px-1.5 py-0.5 text-[9px] font-semibold">
                              <span className={`h-1.5 w-1.5 rounded-full ${theme.dot}`} />
                              {theme.label}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* 4B. GOOGLE CALENDAR MONTH GRID VIEW */}
      {view === 'month' && (
        <div className="overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-sm">
          <div className="grid grid-cols-7 border-b border-stone-200 bg-stone-50 text-center text-[11px] font-semibold uppercase tracking-wide text-stone-500">
            {['Sat', 'Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri'].map((d) => (
              <div key={d} className="border-e border-stone-200 py-2.5 last:border-e-0">
                {d}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-7">
            {monthCells.map(({ date, inMonth }) => {
              const isToday = date === cairoNow.date;
              const openDay = isProviderWorkingDay(provider, date);
              const dayBookings = visibleCalendarBookings
                .filter((b) => b.bookingDate === date)
                .sort((a, b) => a.startTime.localeCompare(b.startTime));

              return (
                <div
                  key={date}
                  className={`min-h-28 border-b border-e border-stone-200 p-1.5 last:border-e-0 sm:min-h-32 sm:p-2 ${
                    !inMonth ? 'bg-stone-50/70 opacity-60' : !openDay ? 'bg-stone-50/40' : 'bg-white'
                  }`}
                >
                  <div className="mb-1 flex items-center justify-between">
                    <button
                      type="button"
                      onClick={() => {
                        setCursorDate(date);
                        setView('day');
                      }}
                      className={`grid h-6 w-6 place-items-center rounded-full text-xs font-semibold tabular-nums transition-colors hover:bg-stone-100 ${
                        isToday ? 'bg-ink text-white hover:bg-ink' : 'text-ink'
                      }`}
                    >
                      {formatDateLabel(date, { day: 'numeric' })}
                    </button>
                    {!openDay && (
                      <span className="text-[9px] font-semibold uppercase text-stone-400">Off</span>
                    )}
                  </div>

                  <div className="space-y-1">
                    {dayBookings.slice(0, 3).map((b) => {
                      const theme = getBookingTheme(b);
                      return (
                        <button
                          key={b.id}
                          type="button"
                          onClick={() => setSelectedBookingId(b.id)}
                          className={`flex w-full items-center gap-1 rounded border border-l-2 px-1.5 py-0.5 text-start text-[10px] font-medium ${theme.card}`}
                        >
                          <span className="shrink-0 font-semibold tabular-nums">{b.startTime}</span>
                          <span className="truncate">{b.clientName}</span>
                        </button>
                      );
                    })}
                    {dayBookings.length > 3 && (
                      <button
                        type="button"
                        onClick={() => {
                          setCursorDate(date);
                          setView('day');
                        }}
                        className="w-full rounded px-1.5 py-0.5 text-start text-[10px] font-semibold text-stone-600 hover:bg-stone-100"
                      >
                        +{dayBookings.length - 3} more
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 4C. FILTERABLE LIST VIEW */}
      {view === 'list' && (
        <div ref={listScrollRef} className="space-y-4 overflow-y-auto">
          <div className="flex flex-wrap gap-2">
            {(
              [
                ['all', 'All'],
                ['pending', 'Pending'],
                ['confirmed', 'Confirmed'],
                ['checked_in', 'Checked In'],
                ['completed', 'Completed'],
                ['cancelled', 'Cancelled'],
              ] as const
            ).map(([f, label]) => (
              <button
                key={f}
                type="button"
                onClick={() => setListFilter(f)}
                className={`filter-pill ${listFilter === f ? 'filter-pill-active' : ''}`}
              >
                {label}
              </button>
            ))}
          </div>

          <AnimatedEmptyTransition
            count={listFiltered.length}
            empty={
              <div className="rounded-2xl border border-stone-200 bg-white p-10 text-center text-sm text-stone-500">
                No bookings in this view yet.
              </div>
            }
          >
            <div className="grid gap-4 sm:grid-cols-2">
              {listFiltered.map((b) => {
                const theme = getBookingTheme(b);
                return (
                  <article
                    key={b.id}
                    className="rounded-2xl border border-stone-200 bg-white p-5 space-y-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h3 className="font-display text-lg font-medium">{b.clientName}</h3>
                        <p className="text-xs text-stone-500 tabular-nums">
                          {b.serviceSummary} · {b.bookingDate} ({b.startTime}–{b.endTime})
                        </p>
                      </div>
                      <span className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-semibold ${theme.pill}`}>
                        <span className={`h-1.5 w-1.5 rounded-full ${theme.dot}`} />
                        {theme.label}
                      </span>
                    </div>

                    <div className="rounded-xl bg-stone-50 p-3 text-xs space-y-1">
                      <p>
                        Total: <b>{formatCurrency(b.totalPrice, b.currency)}</b> · Deposit:{' '}
                        <b>{formatCurrency(b.depositRequired, b.currency)}</b> ({b.depositStatus})
                      </p>
                      {b.staffMemberName && (
                        <p className="flex items-center gap-1 font-medium text-stone-700">
                          <UserCheck size={12} /> Specialist: <b>{b.staffMemberName}</b>{' '}
                          {b.staffAssignmentMode === 'auto' ? '(Auto-balanced)' : '(Requested)'}
                        </p>
                      )}
                      <p>WhatsApp: {b.clientWhatsapp}</p>
                      {b.locationMode === 'home' && <p>Address: {b.clientAddress}</p>}
                      {b.bookingStatus === 'cancelled' && (
                        <div className="mt-1 space-y-1 rounded-lg border border-rose-200 bg-rose-50/70 p-2 text-[11px] text-rose-900">
                          <div className="flex flex-wrap items-center justify-between gap-1 font-semibold">
                            <span>
                              {b.cancelledBy === 'client' ? 'Cancelled by Client' : 'Cancelled'}
                            </span>
                            {b.cancelledAt && <span>{formatCancelledRemaining(b.cancelledAt)}</span>}
                          </div>
                          {b.cancellationReason && <p>Feedback: &ldquo;{b.cancellationReason}&rdquo;</p>}
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setSelectedBookingId(b.id)}
                        className="rounded-lg bg-ink px-3 py-1.5 text-xs font-medium text-white hover:bg-stone-800"
                      >
                        Open Details {b.receiptUrl ? '& Receipt' : ''}
                      </button>
                      {canManageBookings && b.bookingStatus === 'cancelled' && (
                        <button
                          type="button"
                          disabled={busyBookingId === b.id}
                          onClick={() => void handleAction(b.id, 'reactivate')}
                          className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-800 disabled:opacity-50"
                        >
                          <RotateCcw size={12} /> Reactivate
                        </button>
                      )}
                      {canManageBookings && b.bookingStatus === 'pending' && (
                        <button
                          type="button"
                          disabled={busyBookingId === b.id}
                          onClick={() => void handleAction(b.id, 'confirm')}
                          className="rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-800"
                        >
                          Confirm
                        </button>
                      )}
                      <a
                        href={bookingWhatsAppUrl(
                          b.clientWhatsapp,
                          buildBookingWhatsAppMessage(b, b.serviceSummary, provider, 'providerToClient'),
                        )}
                        target="_blank"
                        rel="noreferrer"
                        className="rounded-lg border border-stone-200 px-3 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50"
                      >
                        WhatsApp
                      </a>
                    </div>
                  </article>
                );
              })}
            </div>
          </AnimatedEmptyTransition>
        </div>
      )}

      {/* 5. BOOKING DETAIL & RECEIPT REVIEW MODAL */}
      {selectedBooking && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <button
            type="button"
            aria-label="Close booking details"
            onClick={() => setSelectedBookingId(null)}
            className="absolute inset-0 bg-ink/55 backdrop-blur-[2px]"
          />
          <div
            role="dialog"
            aria-modal="true"
            className="relative z-10 max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-stone-200 bg-white p-6 shadow-2xl space-y-4"
          >
            {(() => {
              const theme = getBookingTheme(selectedBooking);
              const busy = busyBookingId === selectedBooking.id;
              return (
                <>
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <span className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-0.5 text-[11px] font-semibold ${theme.pill}`}>
                        <span className={`h-2 w-2 rounded-full ${theme.dot}`} />
                        {theme.label}
                      </span>
                      {selectedBooking.bookingStatus === 'cancelled' && selectedBooking.cancelledAt && (
                        <span className="ms-2 inline-flex items-center rounded-md border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-800">
                          {formatCancelledRemaining(selectedBooking.cancelledAt)}
                        </span>
                      )}
                      <h3 className="mt-2 font-display text-2xl font-medium text-ink">
                        {selectedBooking.clientName}
                      </h3>
                      <p className="text-xs text-stone-500">{selectedBooking.serviceSummary}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSelectedBookingId(null)}
                      aria-label="Close"
                      className="icon-button h-9 w-9"
                    >
                      <X size={16} />
                    </button>
                  </div>

                  <div className="grid gap-2 rounded-xl bg-stone-50 p-4 text-xs text-stone-700">
                    <p className="flex items-center gap-2 font-medium">
                      <CalendarDays size={14} />
                      {formatDateLabel(selectedBooking.bookingDate, {
                        weekday: 'long',
                        month: 'long',
                        day: 'numeric',
                        year: 'numeric',
                      })}
                    </p>
                    <p className="flex items-center gap-2 font-medium tabular-nums">
                      <Clock3 size={14} />
                      {selectedBooking.startTime} – {selectedBooking.endTime}
                    </p>
                    <p className="flex items-center gap-2">
                      <MapPin size={14} />
                      {(() => {
                        const loc = resolveBookingLocationDisplay(selectedBooking, provider);
                        return (
                          <span className="flex flex-wrap items-center gap-1.5">
                            <span>{loc.fullLabel}</span>
                            {loc.mapsUrl && (
                              <a
                                href={loc.mapsUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-0.5 text-[11px] font-semibold underline"
                              >
                                Maps <ExternalLink size={10} />
                              </a>
                            )}
                          </span>
                        );
                      })()}
                    </p>
                    <div className="mt-1 flex flex-wrap items-center justify-between gap-2 border-t border-stone-200 pt-2">
                      <span>
                        Total: <b>{formatCurrency(selectedBooking.totalPrice, selectedBooking.currency)}</b>
                      </span>
                      <span>
                        Deposit: <b>{formatCurrency(selectedBooking.depositRequired, selectedBooking.currency)}</b> (
                        {selectedBooking.depositStatus})
                      </span>
                    </div>
                    <p>WhatsApp: {selectedBooking.clientWhatsapp}</p>
                    {(selectedBooking.staffMemberName || activeStaff.length > 0) && (
                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-stone-200 pt-2">
                        <span className="flex items-center gap-1.5 font-medium">
                          <UserCheck size={13} />
                          Specialist:{' '}
                          <b>{selectedBooking.staffMemberName || 'Unassigned'}</b>
                          {selectedBooking.staffMemberName && (
                            <span className="text-[11px] text-stone-500">
                              ({selectedBooking.staffAssignmentMode === 'auto' ? 'Auto-balanced' : 'Requested'})
                            </span>
                          )}
                        </span>
                        {canManageBookings && onAssignStaff && activeStaff.length > 0 && (
                          <select
                            aria-label="Reassign specialist"
                            disabled={busy}
                            value={selectedBooking.staffMemberId}
                            onChange={(e) => {
                              setBusyBookingId(selectedBooking.id);
                              void onAssignStaff(selectedBooking.id, e.target.value).finally(() =>
                                setBusyBookingId(''),
                              );
                            }}
                            className="rounded-lg border border-stone-200 bg-white px-2.5 py-1 text-xs font-medium text-ink"
                          >
                            <option value="">Unassigned</option>
                            {activeStaff.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.displayName}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>
                    )}
                    {selectedBooking.notes && <p>Notes: {selectedBooking.notes}</p>}
                  </div>

                  {selectedBooking.receiptUrl && (
                    <div className="space-y-2 rounded-xl border border-stone-200 p-3">
                      <div className="flex items-center justify-between text-xs font-semibold text-stone-700">
                        <span>Uploaded Payment Receipt</span>
                        <a
                          href={selectedBooking.receiptUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 underline"
                        >
                          Open full <ExternalLink size={11} />
                        </a>
                      </div>
                      <a href={selectedBooking.receiptUrl} target="_blank" rel="noreferrer" className="block">
                        <img
                          src={selectedBooking.receiptUrl}
                          alt="Deposit receipt"
                          className="max-h-56 w-full rounded-lg bg-stone-100 object-contain"
                        />
                      </a>
                    </div>
                  )}

                  <div className="flex flex-wrap gap-2 pt-1">
                    {canManageBookings && selectedBooking.bookingStatus === 'pending' && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={(e) => {
                          triggerParticleBurst(e.currentTarget, { color: '#10b981' });
                          void handleAction(selectedBooking.id, 'confirm');
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                      >
                        <Check size={14} />
                        {selectedBooking.receiptUrl ? 'Approve Receipt & Confirm' : 'Confirm Booking'}
                      </button>
                    )}

                    {canManageBookings &&
                      selectedBooking.receiptUrl &&
                      selectedBooking.depositStatus === 'pending_review' &&
                      selectedBooking.bookingStatus === 'pending' && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleAction(selectedBooking.id, 'reject_receipt')}
                          className="rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                        >
                          Reject Receipt
                        </button>
                      )}

                    {selectedBooking.bookingStatus === 'confirmed' && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleAction(selectedBooking.id, 'check_in')}
                        className="rounded-lg bg-teal-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
                      >
                        Mark Checked In
                      </button>
                    )}

                    {canManageBookings &&
                      (selectedBooking.bookingStatus === 'confirmed' ||
                        selectedBooking.bookingStatus === 'checked_in') && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={(e) => {
                            triggerParticleBurst(e.currentTarget, { color: '#6366f1' });
                            void handleAction(selectedBooking.id, 'complete');
                          }}
                          className="rounded-lg bg-indigo-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-800 disabled:opacity-50"
                        >
                          Mark Completed
                        </button>
                      )}

                    {canManageBookings &&
                      selectedBooking.bookingStatus !== 'cancelled' &&
                      selectedBooking.bookingStatus !== 'completed' && (
                        <HoldToConfirmButton
                          disabled={busy}
                          label="Hold to cancel"
                          holdingLabel="Cancelling"
                          onConfirm={() => handleAction(selectedBooking.id, 'cancel')}
                        />
                      )}

                    {canManageBookings && selectedBooking.bookingStatus === 'cancelled' && (
                      <>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={(e) => {
                            triggerParticleBurst(e.currentTarget, { color: '#10b981' });
                            void handleAction(selectedBooking.id, 'reactivate');
                          }}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                        >
                          <RotateCcw size={13} /> Reactivate Booking
                        </button>
                        <HoldToConfirmButton
                          disabled={busy}
                          label="Hold to delete"
                          holdingLabel="Deleting"
                          icon={<Trash2 size={13} />}
                          onConfirm={() => handleAction(selectedBooking.id, 'delete')}
                        />
                      </>
                    )}

                    <a
                      href={bookingWhatsAppUrl(
                        selectedBooking.clientWhatsapp,
                        buildBookingWhatsAppMessage(
                          selectedBooking,
                          selectedBooking.serviceSummary,
                          provider,
                          'providerToClient',
                        ),
                      )}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 px-3.5 py-2 text-xs font-semibold text-ink hover:bg-stone-50"
                    >
                      <MessageCircle size={13} /> WhatsApp
                    </a>

                    {selectedBooking.qrToken.startsWith('qr_') && (
                        <a
                          href={`/check-in/${encodeURIComponent(selectedBooking.qrToken)}`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 px-3.5 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50"
                        >
                          <QrCode size={13} /> QR Pass
                        </a>
                      )}
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      )}

      {/* 6. MANUAL BOOKING MODAL */}
      {manualModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <button
            type="button"
            aria-label="Close manual booking"
            onClick={() => setManualModalOpen(false)}
            className="absolute inset-0 bg-ink/55 backdrop-blur-[2px]"
          />
          <div
            role="dialog"
            aria-modal="true"
            className="relative z-10 max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-stone-200 bg-white p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-display text-2xl font-medium text-ink">Manual Booking</h3>
                <p className="text-xs text-stone-500">
                  Add a walk-in, Instagram DM, or phone appointment directly to {provider.name}&apos;s calendar.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setManualModalOpen(false)}
                aria-label="Close"
                className="icon-button h-9 w-9"
              >
                <X size={16} />
              </button>
            </div>

            {manualCreatedResult ? (
              <div className="space-y-4 rounded-2xl border border-emerald-200 bg-emerald-50/70 p-4 text-xs">
                <div className="flex items-center gap-2 text-sm font-semibold text-emerald-950">
                  <Check size={16} className="text-emerald-700" />
                  Booking created for {manualCreatedResult.clientName}
                </div>
                {manualCreatedResult.checkInUrl && (
                  <div className="space-y-2">
                    <p className="text-[11px] font-medium text-emerald-900">
                      Shareable QR Check-In Pass Link:
                    </p>
                    <div className="flex items-center gap-2">
                      <input
                        readOnly
                        value={manualCreatedResult.checkInUrl}
                        className="w-full rounded-lg border border-emerald-200 bg-white px-2.5 py-1.5 font-mono text-[11px] text-ink"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard?.writeText(manualCreatedResult.checkInUrl);
                          setCopiedManualQr(true);
                        }}
                        className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-emerald-700 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-800"
                      >
                        <Copy size={12} /> {copiedManualQr ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                  </div>
                )}
                <div className="flex flex-wrap justify-end gap-2">
                  {manualCreatedResult.checkInUrl &&
                    manualCreatedResult.fromHandoffThreadId &&
                    onSendDmHandoffReply && (
                      <button
                        type="button"
                        disabled={sendingQrToChat || sentQrToChat}
                        onClick={() => {
                          setSendingQrToChat(true);
                          const msg = `Your booking is confirmed! Open your QR Check-In Pass here:\n${manualCreatedResult.checkInUrl}`;
                          void onSendDmHandoffReply(
                            manualCreatedResult.fromHandoffThreadId!,
                            msg,
                          )
                            .then((r) => {
                              if (r.ok) setSentQrToChat(true);
                            })
                            .finally(() => setSendingQrToChat(false));
                        }}
                        className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-white hover:brightness-90 disabled:opacity-60"
                      >
                        <Send size={12} />
                        {sentQrToChat
                          ? 'Sent QR in IG Chat'
                          : sendingQrToChat
                            ? 'Sending…'
                            : 'Send QR to IG Chat'}
                      </button>
                    )}
                  {manualCreatedResult.checkInUrl && (
                    <a
                      href={manualCreatedResult.checkInUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-ink hover:bg-stone-50"
                    >
                      <ExternalLink size={12} /> Open QR Pass
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => setManualModalOpen(false)}
                    className="rounded-lg bg-ink px-4 py-1.5 text-xs font-semibold text-white hover:bg-stone-800"
                  >
                    Done
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleSubmitManualBooking} className="space-y-3.5 text-xs">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block font-medium text-stone-700">Client Name *</label>
                    <input
                      required
                      value={manualClientName}
                      onChange={(e) => setManualClientName(e.target.value)}
                      placeholder="Nora / @client_ig"
                      className="w-full rounded-xl border border-stone-200 px-3 py-2 text-ink"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block font-medium text-stone-700">IG @Username or Phone</label>
                    <input
                      value={manualContact}
                      onChange={(e) => setManualContact(e.target.value)}
                      placeholder="@alk.hal2276 or +201..."
                      className="w-full rounded-xl border border-stone-200 px-3 py-2 text-ink"
                    />
                  </div>
                </div>

                <div>
                  <label className="mb-1.5 block font-medium text-stone-700">Services *</label>
                  {activeServices.length === 0 ? (
                    <p className="rounded-xl border border-stone-200 bg-stone-50 p-3 text-stone-500">
                      Add at least one active service in the Services tab first.
                    </p>
                  ) : (
                    <div className="max-h-36 space-y-1.5 overflow-y-auto rounded-xl border border-stone-200 bg-stone-50/60 p-2">
                      {activeServices.map((svc) => {
                        const checked = manualServiceIds.includes(svc.id);
                        return (
                          <label
                            key={svc.id}
                            className={`flex cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 transition ${
                              checked
                                ? 'border-ink bg-white font-semibold text-ink'
                                : 'border-transparent hover:bg-white/70 text-stone-700'
                            }`}
                          >
                            <span className="flex items-center gap-2">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={(e) => {
                                  setManualConflicts([]);
                                  setManualAllowOverride(false);
                                  setManualServiceIds((prev) =>
                                    e.target.checked
                                      ? [...prev, svc.id]
                                      : prev.filter((id) => id !== svc.id),
                                  );
                                }}
                              />
                              <span>{svc.title}</span>
                            </span>
                            <span className="text-[11px] text-stone-500 tabular-nums">
                              {(() => {
                                const priceLines = getServicePriceLines(provider, svc).filter((l) => l.amount > 0);
                                return priceLines.length > 0
                                  ? priceLines.map((l) => formatCurrency(l.amount, l.currency)).join(' / ')
                                  : 'Quoted';
                              })()}{' '}
                              · {svc.durationMinutes}m
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>

                {manualCurrencyLines.length > 1 && (
                  <div className="flex flex-wrap items-center gap-2 rounded-xl border border-stone-200 bg-white px-3 py-2 text-[11px]">
                    <span className="font-medium text-stone-600">Currency:</span>
                    {manualCurrencyLines.map((line) => (
                      <button
                        key={line.currency}
                        type="button"
                        onClick={() => setManualCurrency(line.currency)}
                        className={`rounded-lg px-2.5 py-1 font-semibold transition ${
                          manualQuote?.currency === line.currency
                            ? 'bg-ink text-white'
                            : 'border border-stone-200 bg-stone-50 text-stone-700 hover:bg-stone-100'
                        }`}
                      >
                        {line.currency}
                      </button>
                    ))}
                  </div>
                )}

                {manualQuote && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-stone-200 bg-stone-50 px-3 py-2 text-[11px] text-stone-700">
                    <span>
                      Duration: <b>{manualQuote.totalDurationMinutes}m</b>
                    </span>
                    <span>
                      Total: <b>{formatCurrency(manualQuote.totalPrice, manualQuote.currency)}</b> · Deposit:{' '}
                      <b>{formatCurrency(manualQuote.depositRequired, manualQuote.currency)}</b>
                    </span>
                  </div>
                )}

                <div className="grid gap-3 sm:grid-cols-3">
                  <div>
                    <label className="mb-1 block font-medium text-stone-700">Date *</label>
                    <input
                      type="date"
                      required
                      value={manualDate}
                      onChange={(e) => {
                        setManualDate(e.target.value);
                        setManualConflicts([]);
                        setManualAllowOverride(false);
                      }}
                      className="w-full rounded-xl border border-stone-200 px-3 py-2 text-ink"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block font-medium text-stone-700">Start Time *</label>
                    <input
                      type="time"
                      required
                      value={manualTime}
                      onChange={(e) => {
                        setManualTime(e.target.value);
                        setManualConflicts([]);
                        setManualAllowOverride(false);
                      }}
                      className="w-full rounded-xl border border-stone-200 px-3 py-2 text-ink"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block font-medium text-stone-700">Specialist</label>
                    <select
                      value={manualStaffId}
                      onChange={(e) => {
                        setManualStaffId(e.target.value);
                        setManualConflicts([]);
                        setManualAllowOverride(false);
                      }}
                      className="w-full rounded-xl border border-stone-200 bg-white px-2.5 py-2 text-ink"
                    >
                      <option value="any">Any Available (Auto)</option>
                      {getEligibleStaffForServices(
                        manualLocationMode === 'studio' && manualBranchId
                          ? getEligibleStaffForBranch(activeStaff, manualBranchId)
                          : activeStaff,
                        manualSelectedServices,
                      ).map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.displayName}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block font-medium text-stone-700">Booking Status</label>
                    <select
                      value={manualBookingStatus}
                      onChange={(e) =>
                        setManualBookingStatus(e.target.value === 'pending' ? 'pending' : 'confirmed')
                      }
                      className="w-full rounded-xl border border-stone-200 bg-white px-2.5 py-2 text-ink"
                    >
                      <option value="confirmed">Confirmed</option>
                      <option value="pending">Pending</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block font-medium text-stone-700">Deposit Status</label>
                    <select
                      value={manualDepositStatus}
                      onChange={(e) => {
                        const v = e.target.value;
                        setManualDepositStatus(
                          v === 'verified' || v === 'pending_review' ? v : 'unpaid',
                        );
                      }}
                      className="w-full rounded-xl border border-stone-200 bg-white px-2.5 py-2 text-ink"
                    >
                      <option value="unpaid">Unpaid / Collect later</option>
                      <option value="verified">Deposit Verified / Paid</option>
                      <option value="pending_review">Pending Review</option>
                    </select>
                  </div>
                </div>

                {(provider.offersHomeService || activeBranches.length > 1) && (
                  <div className="grid gap-3 sm:grid-cols-2">
                    {provider.offersHomeService && (
                      <div>
                        <label className="mb-1 block font-medium text-stone-700">Location</label>
                        <select
                          value={manualLocationMode}
                          onChange={(e) =>
                            setManualLocationMode(e.target.value === 'home' ? 'home' : 'studio')
                          }
                          className="w-full rounded-xl border border-stone-200 bg-white px-2.5 py-2 text-ink"
                        >
                          <option value="studio">At Studio</option>
                          <option value="home">Home Visit</option>
                        </select>
                      </div>
                    )}
                    {manualLocationMode === 'studio' && activeBranches.length > 1 && (
                      <div>
                        <label className="mb-1 block font-medium text-stone-700">Branch</label>
                        <select
                          value={manualBranchId}
                          onChange={(e) => {
                            setManualBranchId(e.target.value);
                            setManualStaffId('any');
                            setManualConflicts([]);
                            setManualAllowOverride(false);
                          }}
                          className="w-full rounded-xl border border-stone-200 bg-white px-2.5 py-2 text-ink"
                        >
                          {activeBranches.map((br) => (
                            <option key={br.id} value={br.id}>
                              {br.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                    {manualLocationMode === 'home' && (
                      <div>
                        <label className="mb-1 block font-medium text-stone-700">Client Address</label>
                        <input
                          value={manualAddress}
                          onChange={(e) => setManualAddress(e.target.value)}
                          placeholder="Street, building, floor..."
                          className="w-full rounded-xl border border-stone-200 px-3 py-2 text-ink"
                        />
                      </div>
                    )}
                  </div>
                )}

                <div className="grid gap-3 sm:grid-cols-2 items-center">
                  <label className="flex items-center gap-2 font-medium text-stone-700">
                    <input
                      type="checkbox"
                      checked={manualGenerateQr}
                      onChange={(e) => setManualGenerateQr(e.target.checked)}
                    />
                    Generate QR check-in pass link
                  </label>
                  <input
                    value={manualNotes}
                    onChange={(e) => setManualNotes(e.target.value)}
                    placeholder="Optional notes..."
                    className="w-full rounded-xl border border-stone-200 px-3 py-2 text-ink"
                  />
                </div>

                {manualConflicts.length > 0 && (
                  <div className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-amber-950">
                    <div className="flex items-center gap-1.5 font-semibold">
                      <AlertTriangle size={14} className="text-amber-700" />
                      Slot conflict detected on {manualDate} at {manualTime}
                    </div>
                    <ul className="space-y-1 pl-4 text-[11px] list-disc">
                      {manualConflicts.map((c) => (
                        <li key={c.id}>
                          <b>{c.clientName}</b> · {c.serviceSummary} ({c.startTime}–{c.endTime}
                          {c.staffMemberName ? ` · ${c.staffMemberName}` : ''})
                        </li>
                      ))}
                    </ul>
                    <label className="flex items-center gap-2 pt-1 font-semibold text-amber-950">
                      <input
                        type="checkbox"
                        checked={manualAllowOverride}
                        onChange={(e) => setManualAllowOverride(e.target.checked)}
                      />
                      Override slot conflict and book anyway
                    </label>
                  </div>
                )}

                {manualError && manualConflicts.length === 0 && (
                  <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-rose-800">
                    {manualError}
                  </div>
                )}

                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setManualModalOpen(false)}
                    className="rounded-xl border border-stone-200 px-4 py-2 font-semibold text-stone-700 hover:bg-stone-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={manualSubmitting || activeServices.length === 0}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-ink px-4 py-2 font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
                  >
                    <Plus size={14} />
                    {manualSubmitting
                      ? 'Saving…'
                      : manualConflicts.length > 0 && manualAllowOverride
                        ? 'Override & Save Booking'
                        : 'Save Manual Booking'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

export function LiveDmChatCard({
  thread,
  draft,
  isSending,
  isResuming,
  feedback,
  canManageBookings,
  quickSnippets,
  onDraftChange,
  onClearFeedback,
  onSend,
  onResume,
  onBook,
}: {
  thread: DmHandoffThread;
  draft: string;
  isSending: boolean;
  isResuming: boolean;
  feedback?: { kind: 'success' | 'error'; text: string };
  canManageBookings: boolean;
  quickSnippets?: Array<{ label: string; onInsert: () => void }>;
  onDraftChange: (val: string) => void;
  onClearFeedback: () => void;
  onSend?: (message: string) => Promise<void>;
  onResume?: () => void;
  onBook?: () => void;
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pinnedBottomRef = useRef(true);
  const prevMsgCountRef = useRef(0);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [unseenBelow, setUnseenBelow] = useState(0);
  const lastInboundIdRef = useRef<string | null>(null);
  const onClearFeedbackRef = useRef(onClearFeedback);
  onClearFeedbackRef.current = onClearFeedback;

  const messages = useMemo(
    () =>
      thread.recentMessages && thread.recentMessages.length > 0
        ? thread.recentMessages
        : thread.lastMessageText
          ? [
              {
                id: `${thread.id}_fallback`,
                direction: 'inbound' as const,
                senderRole: 'client' as const,
                senderName: thread.senderName,
                bodyText: thread.lastMessageText,
                createdAt: thread.lastMessageAt,
              },
            ]
          : [],
    [thread.id, thread.lastMessageAt, thread.lastMessageText, thread.recentMessages, thread.senderName],
  );

  const lastMessage = messages.length > 0 ? messages[messages.length - 1] : null;
  const lastMessageKey = lastMessage ? `${messages.length}:${lastMessage.id}` : '';
  const latestInbound = useMemo(
    () => [...messages].reverse().find((m) => m.direction === 'inbound') ?? null,
    [messages],
  );

  const jumpToBottom = (behavior: ScrollBehavior = 'auto') => {
    const el = scrollRef.current;
    if (!el) return;
    pinnedBottomRef.current = true;
    setShowScrollBottom(false);
    setUnseenBelow(0);
    if (behavior === 'smooth') {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    } else {
      el.scrollTop = el.scrollHeight;
    }
  };

  // Auto-scroll when already near bottom or when outbound reply is sent; otherwise show down arrow badge
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (prevMsgCountRef.current === 0 || pinnedBottomRef.current || lastMessage?.direction === 'outbound') {
      jumpToBottom(prevMsgCountRef.current === 0 ? 'auto' : 'smooth');
    } else if (messages.length > prevMsgCountRef.current) {
      setShowScrollBottom(true);
      setUnseenBelow((c) => c + (messages.length - prevMsgCountRef.current));
    }
    prevMsgCountRef.current = messages.length;
  }, [lastMessageKey, lastMessage?.direction, messages.length]);

  // Clear old "Sent via Instagram DM" status notice when a fresh client message arrives
  useEffect(() => {
    const latestId = latestInbound?.id ?? null;
    if (lastInboundIdRef.current !== null && latestId && latestId !== lastInboundIdRef.current) {
      onClearFeedbackRef.current();
    }
    lastInboundIdRef.current = latestId;
  }, [latestInbound?.id]);

  const handleLabel = thread.senderUsername ? `@${thread.senderUsername.replace(/^@+/, '')}` : '';

  const submitDraft = () => {
    if (!onSend || isSending || isResuming) return;
    const trimmed = draft.trim();
    if (!trimmed) return;
    void onSend(trimmed);
  };

  return (
    <div
      className={`flex flex-col justify-between gap-3 rounded-xl border bg-white p-3.5 text-xs ${
        thread.alertType === 'greeting_no_reply'
          ? 'border-rose-300 ring-1 ring-rose-100'
          : 'border-stone-200'
      }`}
    >
      <div className="space-y-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-display text-base font-medium text-ink">
                {thread.senderName}
              </span>
              {handleLabel && (
                <span className="font-mono text-[11px] font-medium text-indigo-700">
                  {handleLabel}
                </span>
              )}
            </div>
            <p className="font-mono text-[10px] text-stone-500">Sender ID: {thread.senderId}</p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                thread.platform === 'whatsapp'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : 'border-indigo-200 bg-indigo-50 text-indigo-800'
              }`}
            >
              <ChannelBrandIcon platform={thread.platform} size={11} />
              {thread.platform === 'whatsapp' ? 'WhatsApp' : 'Instagram'}
            </span>
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-600 animate-pulse" />
              Live Chat
            </span>
            {thread.alertType === 'greeting_no_reply' ? (
              <span className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-2 py-0.5 text-[10px] font-semibold text-rose-900">
                <AlertTriangle size={10} /> No Reply After Greeting
              </span>
            ) : (
              <span className="rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-900">
                AI Paused
              </span>
            )}
          </div>
        </div>

        {thread.handoffReason && (
          <p className="text-[11px] font-medium text-stone-500" dir="auto">
            Flagged: &ldquo;{thread.handoffReason}&rdquo;
          </p>
        )}

        <div className="relative">
          <div
            ref={scrollRef}
            onScroll={() => {
              const el = scrollRef.current;
              if (!el) return;
              const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 48;
              pinnedBottomRef.current = nearBottom;
              setShowScrollBottom(!nearBottom);
              if (nearBottom) setUnseenBelow(0);
            }}
            className="h-72 space-y-2 overflow-y-auto rounded-xl border border-stone-200 bg-stone-50/80 p-3"
          >
            {messages.length === 0 ? (
              <p className="py-12 text-center text-[11px] text-stone-400">
                Waiting for client message...
              </p>
            ) : (
              messages.map((msg) => {
                const isOutbound = msg.direction === 'outbound';
                const roleLabel =
                  msg.senderRole === 'staff'
                    ? `Staff · ${msg.senderName || 'Team'}`
                    : msg.senderRole === 'bot'
                      ? 'Zahya AI'
                      : thread.senderName || handleLabel || 'Client';
                const timeLabel = (() => {
                  if (!msg.createdAt) return '';
                  const dt = new Date(msg.createdAt);
                  if (Number.isNaN(dt.getTime())) return '';
                  return dt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
                })();
                return (
                  <div
                    key={msg.id}
                    className={`flex flex-col ${isOutbound ? 'items-end' : 'items-start'}`}
                  >
                    <div
                      className={`max-w-[90%] rounded-xl px-3 py-2 text-[11.5px] leading-relaxed whitespace-pre-wrap ${
                        msg.senderRole === 'staff'
                          ? 'bg-ink text-white shadow-sm'
                          : msg.senderRole === 'bot'
                            ? 'border border-stone-200 bg-stone-100 text-stone-700'
                            : 'border border-stone-200 bg-white text-ink shadow-xs'
                      }`}
                      dir="auto"
                    >
                      <p>{msg.bodyText}</p>
                    </div>
                    <span className="mt-0.5 px-1 text-[10px] text-stone-400">
                      {roleLabel}
                      {timeLabel ? ` · ${timeLabel}` : ''}
                    </span>
                  </div>
                );
              })
            )}
          </div>
          {showScrollBottom && (
            <button
              type="button"
              onClick={() => jumpToBottom('smooth')}
              aria-label="Scroll to latest messages"
              title="Jump to bottom"
              className="absolute bottom-2.5 right-3 z-10 flex h-8 w-8 items-center justify-center rounded-full border border-stone-200 bg-white text-ink shadow-md transition hover:bg-stone-50 active:scale-95"
            >
              <ChevronDown size={16} />
              {unseenBelow > 0 && (
                <span className="absolute -right-1 -top-1 grid h-4 min-w-[16px] place-items-center rounded-full bg-emerald-600 px-1 text-[9.5px] font-bold text-white tabular-nums">
                  {unseenBelow > 99 ? '99+' : unseenBelow}
                </span>
              )}
            </button>
          )}
        </div>
      </div>

      <form
        className="space-y-2 pt-0.5"
        onSubmit={(e) => {
          e.preventDefault();
          submitDraft();
        }}
      >
        {onSend && quickSnippets && quickSnippets.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {quickSnippets.map((snip) => (
              <button
                key={snip.label}
                type="button"
                disabled={isSending || isResuming}
                onClick={snip.onInsert}
                className="inline-flex items-center gap-1 rounded-lg border border-stone-200 bg-stone-50 px-2 py-1 text-[10.5px] font-medium text-stone-700 hover:border-ink hover:bg-stone-100 disabled:opacity-50"
              >
                {snip.label}
              </button>
            ))}
          </div>
        )}
        {onSend && (
          <textarea
            rows={2}
            maxLength={900}
            value={draft}
            disabled={isSending || isResuming}
            onChange={(e) => onDraftChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                submitDraft();
              }
            }}
            placeholder="Chat live on Instagram DM… (Enter to send, Shift+Enter for new line)"
            dir="auto"
            className="field-input resize-none py-2 text-xs leading-snug"
          />
        )}

        {feedback && (
          <p
            role="status"
            className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-medium ${
              feedback.kind === 'error'
                ? 'border-rose-200 bg-rose-50 text-rose-800'
                : 'border-emerald-200 bg-emerald-50 text-emerald-800'
            }`}
          >
            {feedback.text}
          </p>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[10px] text-stone-400">
            {onSend ? `${draft.length}/900` : ''}
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {onSend && (
              <button
                type="submit"
                disabled={isSending || isResuming || !draft.trim()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-[11px] font-semibold text-white hover:brightness-90 disabled:opacity-50"
              >
                <Send size={11} />
                {isSending ? 'Sending…' : 'Send DM'}
              </button>
            )}
            {canManageBookings && onBook && (
              <button
                type="button"
                onClick={onBook}
                className="inline-flex items-center gap-1 rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-ink hover:bg-stone-50"
              >
                <Plus size={11} /> Book Client
              </button>
            )}
            {onResume && (
              <button
                type="button"
                disabled={isResuming || isSending}
                onClick={onResume}
                className="inline-flex items-center gap-1.5 rounded-lg bg-ink px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
              >
                <Play size={11} />
                {isResuming ? 'Resuming…' : 'Resume AI'}
              </button>
            )}
          </div>
        </div>
      </form>
    </div>
  );
}
