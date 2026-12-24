import { CalendarDays, Clock3, ExternalLink, MapPin, RefreshCw, Sparkles, Store, Ticket, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { DownloadQrButton, QrCodeBox } from './QrCodeBox.tsx';
import { ScopedSignInCard } from './ScopedAuthUi.tsx';
import { fetchWithClerk } from '../lib/clerk.ts';
import { useScopedAuth } from '../lib/scopedAuth.tsx';
import {
  CANCELLATION_REASON_CHIPS,
  canClientCancelBookingStatus,
  formatCancelledRemaining,
} from '../../shared/bookingLifecycle.ts';
import { formatCurrency } from '../../shared/pricing.ts';
import type { Booking } from '../../shared/types.ts';

function statusBadge(bookingStatus: Booking['bookingStatus']) {
  if (bookingStatus === 'confirmed') return 'bg-emerald-50 text-emerald-800 border-emerald-200';
  if (bookingStatus === 'checked_in') return 'bg-sky-50 text-sky-800 border-sky-200';
  if (bookingStatus === 'completed') return 'bg-stone-100 text-stone-700 border-stone-200';
  if (bookingStatus === 'cancelled') return 'bg-rose-50 text-rose-800 border-rose-200';
  return 'bg-amber-50 text-amber-900 border-amber-200';
}

function depositBadge(depositStatus: Booking['depositStatus']) {
  if (depositStatus === 'verified') return 'text-emerald-700';
  if (depositStatus === 'rejected') return 'text-rose-700';
  if (depositStatus === 'pending_review') return 'text-amber-700';
  return 'text-stone-500';
}

export function MyBookingsPanel({
  navigate,
  lang = 'en',
  currentProviderSlug,
  currentProviderName,
  onBackToContext,
  signInRedirectUrl,
}: {
  navigate: (to: string) => void;
  lang?: 'en' | 'ar';
  currentProviderSlug?: string;
  currentProviderName?: string;
  onBackToContext?: () => void;
  signInRedirectUrl?: string;
}) {
  const { isLoaded, isSignedIn, getToken, user, sessionId, openScopedSignIn } = useScopedAuth();
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [scope, setScope] = useState<'all' | 'this_store'>('all');
  const [cancelTarget, setCancelTarget] = useState<Booking | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelling, setCancelling] = useState(false);

  const isAr = lang === 'ar';

  const loadBookings = useCallback(async () => {
    if (!isLoaded || !isSignedIn) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const res = await fetchWithClerk('/api/me/bookings', getToken, { cache: 'no-store' });
      const data = (await res.json().catch(() => ({}))) as { bookings?: Booking[]; error?: string };
      if (!res.ok) throw new Error(data.error || 'Could not load your bookings.');
      setBookings(data.bookings ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load your bookings.');
    } finally {
      setLoading(false);
    }
  }, [getToken, isLoaded, isSignedIn, sessionId]);

  useEffect(() => {
    void loadBookings();
  }, [loadBookings]);

  const scopedBookings = useMemo(() => {
    if (!currentProviderSlug || scope === 'all') return bookings;
    return bookings.filter((b) => b.providerSlug === currentProviderSlug);
  }, [bookings, currentProviderSlug, scope]);

  const thisStoreCount = useMemo(() => {
    if (!currentProviderSlug) return 0;
    return bookings.filter((b) => b.providerSlug === currentProviderSlug).length;
  }, [bookings, currentProviderSlug]);

  const upcoming = scopedBookings.filter(
    (b) => b.bookingStatus !== 'completed' && b.bookingStatus !== 'cancelled',
  );
  const past = scopedBookings.filter(
    (b) => b.bookingStatus === 'completed' || b.bookingStatus === 'cancelled',
  );

  async function confirmCancelBooking() {
    if (!cancelTarget || cancelling) return;
    setCancelling(true);
    setError('');
    try {
      const res = await fetchWithClerk(`/api/bookings/${encodeURIComponent(cancelTarget.id)}/cancel`, getToken, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: cancelReason, qrToken: cancelTarget.qrToken }),
      });
      const data = (await res.json().catch(() => ({}))) as { booking?: Booking; error?: string };
      if (!res.ok || !data.booking) throw new Error(data.error || 'Could not cancel booking.');
      setBookings((cur) => cur.map((b) => (b.id === data.booking!.id ? { ...b, ...data.booking! } : b)));
      setNotice(
        isAr
          ? 'تم إلغاء الحجز وتحرير الموعد. سيحتفظ المتجر بطلبك وملاحظاتك لمدة 48 ساعة في حال رغبت في إعادة التفعيل.'
          : 'Booking cancelled and time slot freed. The studio keeps it for 48 hours in case you want to reactivate it.',
      );
      setCancelTarget(null);
      setCancelReason('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Cancellation failed.');
    } finally {
      setCancelling(false);
    }
  }

  const openProvider = (slug?: string) => {
    if (!slug) return;
    if (currentProviderSlug && slug === currentProviderSlug && onBackToContext) {
      onBackToContext();
      return;
    }
    navigate(`/${slug}`);
  };

  if (!isLoaded) {
    return (
      <div className="space-y-4">
        <div className="h-24 animate-pulse rounded-2xl border border-stone-200 bg-white" />
        <div className="h-44 animate-pulse rounded-2xl border border-stone-200 bg-white" />
      </div>
    );
  }

  return (
    <>
      {!isSignedIn ? (
        <section className="mx-auto grid w-full max-w-4xl grid-cols-1 items-center gap-6 overflow-hidden rounded-2xl border border-stone-200/80 bg-white p-4 sm:gap-8 sm:p-8 lg:grid-cols-[minmax(0,1fr)_auto]">
          <div className="min-w-0">
            <p className="eyebrow">{isAr ? 'سجل الحجوزات ورموز الدخول' : 'Order & QR Pass History'}</p>
            <h2 className="mt-2 font-display text-2xl font-medium leading-tight sm:mt-3 sm:text-4xl">
              {isAr
                ? 'احتفظ بكل حجوزاتك وبطاقات الدخول في مكان واحد.'
                : 'Keep every booking & check-in pass in one place.'}
            </h2>
            <p className="mt-3 text-sm leading-6 text-stone-600">
              {isAr
                ? 'سجّل دخولك لعرض حجوزاتك القادمة، حالة تأكيد العربون، الإيصالات، ورموز QR عبر كل متاجر زاهية. الحجز كضيف متاح دائماً.'
                : 'Sign in to view your upcoming appointments, deposit verification status, receipts, and instant check-in QR passes across every Zahya store. Booking as a guest always remains available too.'}
            </p>
            <div className="mt-4 flex flex-wrap gap-2.5 sm:hidden">
              <button
                type="button"
                onClick={() => openScopedSignIn({ fallbackRedirectUrl: signInRedirectUrl || '/?tab=bookings' })}
                className="primary-button w-full bg-ink"
              >
                {isAr ? 'تسجيل الدخول لعرض حجوزاتي' : 'Sign in to view bookings'}
              </button>
            </div>
            {onBackToContext && (
              <button
                type="button"
                onClick={onBackToContext}
                className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-stone-200 px-3.5 py-2.5 text-xs font-semibold text-ink hover:bg-stone-50 sm:mt-4 sm:w-auto sm:py-2"
              >
                <Store size={13} />
                {currentProviderName
                  ? isAr
                    ? `العودة إلى ${currentProviderName}`
                    : `Back to ${currentProviderName}`
                  : isAr
                    ? 'العودة لتصفح المتاجر'
                    : 'Back to browsing'}
              </button>
            )}
          </div>
          <div className="hidden min-w-0 justify-center sm:flex sm:w-full sm:max-w-md">
            <ScopedSignInCard
              lang={lang}
              fallbackRedirectUrl={signInRedirectUrl || '/?tab=bookings'}
            />
          </div>
        </section>
      ) : (
        <>
        <div className="mb-5 flex flex-col gap-3 rounded-2xl border border-stone-200 bg-white p-4 sm:mb-6 sm:flex-row sm:items-center sm:justify-between sm:px-5">
          <div className="flex items-center justify-between gap-2 min-w-0">
            <div className="min-w-0">
              <p className="text-xs text-stone-500">{isAr ? 'مسجل كـ' : 'Signed in as'}</p>
              <p className="truncate text-sm font-semibold text-ink">
                {user?.fullName || user?.primaryEmailAddress?.emailAddress || 'Customer'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void loadBookings()}
              className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-stone-200 px-3 text-xs font-medium text-stone-700 hover:bg-stone-50 sm:hidden"
            >
              <RefreshCw size={13} /> {isAr ? 'تحديث' : 'Refresh'}
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {currentProviderSlug && bookings.length > 0 && (
              <div className="inline-flex w-full rounded-lg border border-stone-200 bg-stone-50 p-0.5 text-xs sm:w-auto">
                <button
                  type="button"
                  onClick={() => setScope('all')}
                  className={`flex-1 whitespace-nowrap rounded-md px-2.5 py-1.5 font-medium transition-colors sm:flex-initial sm:py-1 ${
                    scope === 'all' ? 'bg-white text-ink shadow-sm' : 'text-stone-600 hover:text-ink'
                  }`}
                >
                  {isAr ? `كل المتاجر (${bookings.length})` : `All stores (${bookings.length})`}
                </button>
                <button
                  type="button"
                  onClick={() => setScope('this_store')}
                  className={`flex-1 whitespace-nowrap rounded-md px-2.5 py-1.5 font-medium transition-colors sm:flex-initial sm:py-1 ${
                    scope === 'this_store' ? 'bg-white text-ink shadow-sm' : 'text-stone-600 hover:text-ink'
                  }`}
                >
                  {isAr ? `هذا المتجر (${thisStoreCount})` : `This store (${thisStoreCount})`}
                </button>
              </div>
            )}
            <button
              type="button"
              onClick={() => void loadBookings()}
              className="hidden h-9 items-center gap-1.5 rounded-lg border border-stone-200 px-3 text-xs font-medium text-stone-700 hover:bg-stone-50 sm:inline-flex"
            >
              <RefreshCw size={13} /> {isAr ? 'تحديث' : 'Refresh'}
            </button>
          </div>
        </div>

        {error && (
          <p role="alert" className="mb-5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-semibold text-rose-800">
            {error}
          </p>
        )}

        {notice && (
          <p className="mb-5 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-semibold text-emerald-900">
            {notice}
          </p>
        )}

        {loading ? (
          <div className="space-y-4">
            <div className="h-44 animate-pulse rounded-2xl border border-stone-200 bg-white" />
            <div className="h-36 animate-pulse rounded-2xl border border-stone-200 bg-white" />
          </div>
        ) : scopedBookings.length === 0 ? (
          <div className="rounded-2xl border border-stone-200 bg-white p-10 text-center">
            <Ticket size={28} className="mx-auto text-stone-400" />
            <h2 className="mt-3 font-display text-2xl font-medium">
              {scope === 'this_store' && currentProviderName
                ? isAr
                  ? `لا توجد حجوزات في ${currentProviderName} بعد`
                  : `No bookings at ${currentProviderName} yet`
                : isAr
                  ? 'لا توجد حجوزات بعد'
                  : 'No bookings yet'}
            </h2>
            <p className="mx-auto mt-1.5 max-w-md text-sm text-stone-600">
              {isAr
                ? 'عند الحجز وأنت مسجل دخولك، سيظهر الإيصال وحالة العربون وبطاقة الدخول QR هنا تلقائياً.'
                : 'When you reserve a slot while signed in, your booking receipt, deposit status, and QR check-in pass will appear right here automatically.'}
            </p>
            <div className="mt-5 flex flex-wrap justify-center gap-2">
              {scope === 'this_store' && bookings.length > 0 && (
                <button
                  type="button"
                  onClick={() => setScope('all')}
                  className="rounded-[10px] border border-stone-200 bg-white px-4 py-2.5 text-sm font-medium text-ink hover:bg-stone-50"
                >
                  {isAr ? `عرض كل حجوزاتي (${bookings.length})` : `Show all stores (${bookings.length})`}
                </button>
              )}
              <button
                type="button"
                onClick={() => (onBackToContext ? onBackToContext() : navigate('/'))}
                className="primary-button bg-ink"
              >
                {currentProviderName
                  ? isAr
                    ? `استعرض خدمات ${currentProviderName}`
                    : `Browse ${currentProviderName}`
                  : isAr
                    ? 'تصفح المتاجر والاستوديوهات'
                    : 'Browse studios & stores'}
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-8">
            {upcoming.length > 0 && (
              <section className="space-y-4">
                <h2 className="flex items-center gap-2 font-display text-2xl font-medium">
                  <Sparkles size={18} className="text-stone-500" />{' '}
                  {isAr ? `الحجوزات القادمة والنشطة (${upcoming.length})` : `Upcoming & Active (${upcoming.length})`}
                </h2>
                <div className="grid gap-4">
                  {upcoming.map((b) => {
                    const passPath = `/check-in/${encodeURIComponent(b.qrToken)}`;
                    const passUrl = `${window.location.origin}${passPath}`;
                    const isSameStore = Boolean(currentProviderSlug && b.providerSlug === currentProviderSlug);
                    return (
                      <article
                        key={b.id}
                        className="flex flex-col justify-between gap-4 rounded-2xl border border-stone-200 bg-white p-4 sm:flex-row sm:items-center sm:gap-5 sm:p-5"
                      >
                        <div className="min-w-0 flex-1 space-y-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-display text-xl font-medium text-ink">
                              {b.providerName || 'Zahya Studio'}
                            </span>
                            <span
                              className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold uppercase ${statusBadge(b.bookingStatus)}`}
                            >
                              {b.bookingStatus.replace('_', ' ')}
                            </span>
                            {isSameStore && (
                              <span className="rounded-md bg-stone-100 px-2 py-0.5 text-[10px] font-semibold text-stone-600">
                                {isAr ? 'هذا المتجر' : 'This store'}
                              </span>
                            )}
                          </div>
                          <p className="text-sm font-medium text-stone-800">{b.serviceSummary}</p>
                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-stone-600">
                            <span className="inline-flex items-center gap-1">
                              <CalendarDays size={13} /> {b.bookingDate}
                            </span>
                            <span className="inline-flex items-center gap-1">
                              <Clock3 size={13} /> {b.startTime}–{b.endTime}
                            </span>
                            <span className="inline-flex items-center gap-1">
                              <MapPin size={13} />{' '}
                              {b.locationMode === 'home'
                                ? b.clientAddress || (isAr ? 'زيارة منزلية' : 'On-site visit')
                                : isAr
                                  ? 'في الاستوديو'
                                  : 'At studio'}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 text-xs">
                            <span>
                              {isAr ? 'الإجمالي:' : 'Total:'}{' '}
                              <b>{formatCurrency(b.totalPrice, b.currency)}</b>
                            </span>
                            <span>
                              {isAr ? 'العربون:' : 'Deposit:'}{' '}
                              <b>{formatCurrency(b.depositRequired, b.currency)}</b>{' '}
                              <span className={`font-semibold ${depositBadge(b.depositStatus)}`}>
                                ({b.depositStatus.replace('_', ' ')})
                              </span>
                            </span>
                            {b.receiptUrl && (
                              <a
                                href={b.receiptUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="font-semibold text-ink underline underline-offset-2"
                              >
                                {isAr ? 'عرض الإيصال' : 'View receipt'}
                              </a>
                            )}
                          </div>
                          <div className="flex flex-wrap gap-2 pt-2">
                            <a
                              href={passPath}
                              onClick={(e) => {
                                e.preventDefault();
                                navigate(passPath);
                              }}
                              className="inline-flex min-h-10 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-ink px-3 py-2 text-xs font-medium text-white hover:bg-stone-800 sm:flex-initial"
                            >
                              {isAr ? 'فتح بطاقة الدخول' : 'Open pass page'} <ExternalLink size={12} />
                            </a>
                            {b.providerSlug && (
                              <button
                                type="button"
                                onClick={() => openProvider(b.providerSlug)}
                                className="inline-flex min-h-10 flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-lg border border-stone-200 px-3 py-2 text-xs font-medium text-stone-700 hover:bg-stone-50 sm:flex-initial"
                              >
                                {isSameStore
                                  ? isAr
                                    ? 'العودة للخدمات'
                                    : 'Back to store'
                                  : isAr
                                    ? 'زيارة المتجر'
                                    : 'Visit store'}
                              </button>
                            )}
                            {canClientCancelBookingStatus(b.bookingStatus) && (
                              <button
                                type="button"
                                onClick={() => {
                                  setCancelTarget(b);
                                  setCancelReason('');
                                }}
                                className="inline-flex min-h-10 items-center justify-center gap-1 whitespace-nowrap rounded-lg border border-rose-200 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-50"
                              >
                                {isAr ? 'إلغاء الحجز' : 'Cancel Booking'}
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="qr-surface flex shrink-0 flex-col items-center gap-1.5 self-center rounded-xl border border-stone-100 p-2 sm:border-0 sm:p-0">
                          <QrCodeBox value={passUrl} size={118} />
                          <span className="font-mono text-[10px] text-stone-500">{b.qrToken}</span>
                          <DownloadQrButton
                            value={passUrl}
                            storeName={b.providerName}
                            serviceSummary={b.serviceSummary}
                            dateTimeLine={`${b.bookingDate} · ${b.startTime}–${b.endTime}`}
                            qrToken={b.qrToken}
                            lang={lang}
                            compact
                          />
                        </div>
                      </article>
                    );
                  })}
                </div>
              </section>
            )}

            {past.length > 0 && (
              <section className="space-y-3">
                <h2 className="font-display text-xl font-medium text-stone-700">
                  {isAr ? `الحجوزات السابقة (${past.length})` : `Past Bookings (${past.length})`}
                </h2>
                <div className="grid gap-3 sm:grid-cols-2">
                  {past.map((b) => (
                    <article
                      key={b.id}
                      className="space-y-1.5 rounded-2xl border border-stone-200 bg-white/80 p-4 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-display text-base font-medium text-ink">
                          {b.providerName || 'Zahya Studio'}
                        </span>
                        <span
                          className={`rounded-md border px-2 py-0.5 text-[10px] font-semibold uppercase ${statusBadge(b.bookingStatus)}`}
                        >
                          {b.bookingStatus.replace('_', ' ')}
                        </span>
                      </div>
                      <p className="font-medium text-stone-800">{b.serviceSummary}</p>
                      <p className="text-stone-500">
                        {b.bookingDate} · {b.startTime}–{b.endTime} · {formatCurrency(b.totalPrice, b.currency)}
                      </p>
                      {b.bookingStatus === 'cancelled' && (
                        <div className="space-y-1 rounded-xl border border-stone-200 bg-stone-50 p-2.5 text-[11px] text-stone-600">
                          {b.cancellationReason && (
                            <p>
                              <b>{isAr ? 'سبب الإلغاء:' : 'Feedback:'}</b> {b.cancellationReason}
                            </p>
                          )}
                          {b.cancelledAt && (
                            <p className="text-stone-500">
                              {isAr
                                ? 'محفوظ لدى المتجر لمدة 48 ساعة للتواصل أو إعادة التفعيل.'
                                : `Visible to studio for 48h (${formatCancelledRemaining(b.cancelledAt)}).`}
                            </p>
                          )}
                        </div>
                      )}
                      {b.providerSlug && (
                        <button
                          type="button"
                          onClick={() => openProvider(b.providerSlug)}
                          className="inline-block pt-1 font-semibold text-ink underline underline-offset-2"
                        >
                          {isAr ? 'احجز مجدداً ←' : 'Book again →'}
                        </button>
                      )}
                    </article>
                  ))}
                </div>
              </section>
            )}
          </div>
        )}
      </>
      )}

      {cancelTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-3 backdrop-blur-[2px] sm:p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => !cancelling && setCancelTarget(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md space-y-4 rounded-2xl border border-stone-200 bg-white p-5 shadow-2xl sm:p-6"
          >
            <div className="flex items-start justify-between gap-2 border-b border-stone-100 pb-3">
              <div>
                <h3 className="font-display text-2xl font-medium">
                  {isAr ? 'إلغاء الحجز' : 'Cancel Booking'}
                </h3>
                <p className="mt-0.5 text-xs text-stone-500">
                  {cancelTarget.serviceSummary} · {cancelTarget.bookingDate} ({cancelTarget.startTime})
                </p>
              </div>
              <button
                type="button"
                disabled={cancelling}
                onClick={() => setCancelTarget(null)}
                className="rounded-lg border border-stone-200 p-1.5 text-stone-600 hover:bg-stone-100"
              >
                <X size={16} />
              </button>
            </div>

            <div className="space-y-2">
              <p className="text-xs font-semibold text-stone-700">
                {isAr ? 'شاركنا السبب أو أي ملاحظة (اختياري):' : 'Share feedback or reason (optional):'}
              </p>
              <div className="flex flex-wrap gap-1.5">
                {CANCELLATION_REASON_CHIPS.map((chip) => {
                  const text = isAr ? chip.ar : chip.en;
                  const active = cancelReason === text;
                  return (
                    <button
                      key={chip.id}
                      type="button"
                      onClick={() => setCancelReason(active ? '' : text)}
                      className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                        active
                          ? 'border-ink bg-ink text-white'
                          : 'border-stone-200 bg-stone-50 text-stone-700 hover:bg-stone-100'
                      }`}
                    >
                      {text}
                    </button>
                  );
                })}
              </div>
              <textarea
                rows={3}
                maxLength={400}
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder={
                  isAr
                    ? 'اكتب ملاحظتك للمتجر هنا… (سيراها المتجر لمدة يومين في حال رغبت في التعديل أو التفعيل)'
                    : 'Tell the studio why (saved for 2 days in case they contact you to reschedule or reactivate)…'
                }
                className="field-input resize-none text-xs"
              />
            </div>

            <p className="rounded-xl bg-stone-50 px-3 py-2 text-[11px] text-stone-600">
              {isAr
                ? 'سيتم تحرير الموعد فوراً. يحتفظ المتجر بالحجز لمدة يومين للتواصل معك أو إعادة تفعيله ثم يُحذف تلقائياً.'
                : 'Your slot becomes available immediately. The studio keeps the cancelled booking for 2 days before automatic deletion.'}
            </p>

            <div className="flex gap-2 border-t border-stone-100 pt-3">
              <button
                type="button"
                disabled={cancelling}
                onClick={() => void confirmCancelBooking()}
                className="primary-button flex-1 bg-rose-700 hover:bg-rose-800"
              >
                {cancelling
                  ? isAr
                    ? 'جاري الإلغاء…'
                    : 'Cancelling…'
                  : isAr
                    ? 'تأكيد إلغاء الحجز'
                    : 'Confirm Cancel'}
              </button>
              <button
                type="button"
                disabled={cancelling}
                onClick={() => setCancelTarget(null)}
                className="rounded-[10px] border border-stone-200 px-4 text-sm font-medium hover:bg-stone-50"
              >
                {isAr ? 'تراجع' : 'Keep'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
