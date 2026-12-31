import { CalendarDays, CheckCircle2, Clock3, ExternalLink, MapPin, MessageCircle, XCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { HoldToConfirmButton } from '../components/MotionPrimitives.tsx';
import { DownloadQrButton, GuestQrWarningFlag, QrCodeBox } from '../components/QrCodeBox.tsx';
import { readSavedLang } from '../lib/i18n.ts';
import { useScopedAuth } from '../lib/scopedAuth.tsx';
import {
  CANCELLATION_REASON_CHIPS,
  canClientCancelBookingStatus,
  formatCancelledRemaining,
} from '../../shared/bookingLifecycle.ts';
import { resolveBookingLocationDisplay } from '../../shared/branches.ts';
import { shouldShowGuestQrWarning } from '../../shared/passUi.ts';
import { formatCurrency } from '../../shared/pricing.ts';
import { bookingWhatsAppUrl, buildBookingWhatsAppMessage } from '../../shared/whatsappMessage.ts';
import type { Booking, Provider } from '../../shared/types.ts';

export function CheckInPassPage({
  token,
  navigate,
}: {
  token: string;
  navigate: (to: string) => void;
}) {
  const { isLoaded: authLoaded, isSignedIn } = useScopedAuth();
  const [lang] = useState(() => readSavedLang());
  const [booking, setBooking] = useState<Booking | null>(null);
  const [provider, setProvider] = useState<Provider | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showCancelForm, setShowCancelForm] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState('');

  useEffect(() => {
    fetch(`/api/check-in/${encodeURIComponent(token)}`)
      .then(async (r) => {
        const data = (await r.json().catch(() => ({}))) as {
          booking?: Booking;
          provider?: Provider;
          error?: string;
        };
        if (!r.ok || !data.booking) throw new Error(data.error || 'Pass not found.');
        setBooking(data.booking);
        setProvider(data.provider ?? null);
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Unable to load pass.'))
      .finally(() => setLoading(false));
  }, [token]);

  if (loading) {
    return (
      <main className="grid min-h-screen place-items-center bg-paper p-6 text-ink">
        <div className="h-72 w-full max-w-sm animate-pulse rounded-2xl bg-white" />
      </main>
    );
  }

  if (error || !booking) {
    return (
      <main className="grid min-h-screen place-items-center bg-paper p-6 text-center text-ink">
        <div className="max-w-sm rounded-2xl border border-stone-200 bg-white p-7">
          <h1 className="font-display text-2xl">Pass unavailable</h1>
          <p className="mt-2 text-sm text-stone-600">{error || 'Invalid QR check-in token.'}</p>
          <button type="button" onClick={() => navigate('/')} className="primary-button mt-5 bg-ink">
            Back to Zahya
          </button>
        </div>
      </main>
    );
  }

  const isTerminal = booking.bookingStatus === 'completed' || booking.bookingStatus === 'cancelled';
  const isGuest = shouldShowGuestQrWarning({ isLoaded: authLoaded, isSignedIn });
  const isAr = lang === 'ar';

  async function submitClientCancel() {
    if (!booking || cancelling) return;
    setCancelling(true);
    setCancelError('');
    try {
      const res = await fetch(`/api/check-in/${encodeURIComponent(token)}/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: cancelReason }),
      });
      const data = (await res.json().catch(() => ({}))) as { booking?: Booking; error?: string };
      if (!res.ok || !data.booking) throw new Error(data.error || 'Could not cancel booking.');
      setBooking(data.booking);
      setShowCancelForm(false);
    } catch (err) {
      setCancelError(err instanceof Error ? err.message : 'Cancellation failed.');
    } finally {
      setCancelling(false);
    }
  }

  return (
    <main className="grid min-h-screen place-items-center bg-paper px-4 py-10 text-ink">
      <div className="w-full max-w-md rounded-2xl border border-stone-200 bg-white p-6 text-center shadow-sm sm:p-8">
        <p className="eyebrow">{provider?.name || 'Booking Pass'}</p>
        <h1 className="mt-2 font-display text-2xl">{booking.serviceSummary}</h1>
        <p className="mt-1 text-sm text-stone-500">{booking.clientName}</p>

        {isTerminal ? (
          <div
            className={`mt-5 rounded-xl border p-4 text-xs font-semibold space-y-1.5 ${
              booking.bookingStatus === 'completed'
                ? 'border-indigo-200 bg-indigo-50 text-indigo-900'
                : 'border-rose-200 bg-rose-50 text-rose-900'
            }`}
          >
            <p>
              {booking.bookingStatus === 'completed'
                ? 'Appointment completed — thank you for visiting! This QR pass is now closed.'
                : 'This booking was cancelled and the time slot is now freed. The studio can still review your feedback or reactivate it for 48 hours.'}
            </p>
            {booking.bookingStatus === 'cancelled' && booking.cancellationReason && (
              <p className="font-normal text-rose-800">
                Feedback shared: &ldquo;{booking.cancellationReason}&rdquo;
              </p>
            )}
            {booking.bookingStatus === 'cancelled' && booking.cancelledAt && (
              <p className="text-[11px] font-medium opacity-80">
                {formatCancelledRemaining(booking.cancelledAt)}
              </p>
            )}
          </div>
        ) : (
          <div className="mt-5 space-y-3">
            <div className="qr-surface inline-flex justify-center rounded-xl border border-stone-100 p-2.5">
              <QrCodeBox value={booking.qrToken} size={184} />
            </div>
            <p className="font-mono text-[11px] text-stone-500">{booking.qrToken}</p>
            <DownloadQrButton
              value={booking.qrToken}
              storeName={provider?.name}
              serviceSummary={booking.serviceSummary}
              dateTimeLine={`${booking.bookingDate} · ${booking.startTime}–${booking.endTime}`}
              qrToken={booking.qrToken}
              lang={lang}
            />
            <p className="text-xs text-stone-500">
              {booking.bookingStatus === 'checked_in' || booking.qrStatus === 'used'
                ? isAr
                  ? 'تم تسجيل الوصول في الاستوديو'
                  : 'Checked in at the studio'
                : isAr
                  ? 'أبرز رمز الـ QR هذا عند الوصول لتسجيل الدخول'
                  : 'Show this QR code when you arrive for check-in'}
            </p>
            {isGuest && <GuestQrWarningFlag lang={lang} />}
          </div>
        )}

        {(() => {
          const loc = resolveBookingLocationDisplay(booking, provider);
          return (
            <>
              <div className="mt-5 space-y-2 rounded-xl bg-stone-50 p-4 text-left text-xs text-stone-700">
                <p className="flex items-center gap-2">
                  <CalendarDays size={14} /> {booking.bookingDate}
                </p>
                <p className="flex items-center gap-2">
                  <Clock3 size={14} /> {booking.startTime} – {booking.endTime}
                </p>
                <p className="flex items-center gap-2">
                  <MapPin size={14} />{' '}
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span>{loc.fullLabel}</span>
                    {loc.mapsUrl && (
                      <a
                        href={loc.mapsUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-0.5 font-semibold text-ink underline"
                      >
                        Maps <ExternalLink size={10} />
                      </a>
                    )}
                  </span>
                </p>
                <p className="flex items-center justify-between border-t border-stone-200 pt-2">
                  <span>Status:</span>
                  <span className="inline-flex items-center gap-1 font-semibold uppercase">
                    <CheckCircle2 size={13} /> {booking.bookingStatus} · {booking.qrStatus}
                  </span>
                </p>
                <p className="flex items-center justify-between">
                  <span>Total / Deposit:</span>
                  <span className="font-semibold">
                    {formatCurrency(booking.totalPrice, booking.currency)} /{' '}
                    {formatCurrency(booking.depositRequired, booking.currency)}
                  </span>
                </p>
              </div>

              {loc.mapsUrl && !isTerminal && (
                <div className="mt-3">
                  <a
                    href={loc.mapsUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-stone-200 bg-white px-4 py-2.5 text-xs font-semibold text-ink transition hover:bg-stone-50"
                  >
                    <MapPin size={14} />
                    <span>{isAr ? 'فتح الموقع على خرائط Google' : 'Open Location in Google Maps'}</span>
                    <ExternalLink size={12} className="text-stone-500" />
                  </a>
                </div>
              )}
            </>
          );
        })()}

        {canClientCancelBookingStatus(booking.bookingStatus) && !showCancelForm && (
          <div className="mt-4">
            <button
              type="button"
              onClick={() => setShowCancelForm(true)}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-rose-200 px-4 py-2.5 text-xs font-semibold text-rose-700 hover:bg-rose-50"
            >
              <XCircle size={14} /> Cancel Booking
            </button>
          </div>
        )}

        {showCancelForm && canClientCancelBookingStatus(booking.bookingStatus) && (
          <div className="mt-4 space-y-3 rounded-xl border border-rose-200 bg-rose-50/40 p-4 text-left">
            <p className="text-xs font-semibold text-ink">
              Reason or feedback (optional — studio keeps it for 2 days)
            </p>
            <div className="flex flex-wrap gap-1.5">
              {CANCELLATION_REASON_CHIPS.map((chip) => {
                const active = cancelReason === chip.en;
                return (
                  <button
                    key={chip.id}
                    type="button"
                    onClick={() => setCancelReason(active ? '' : chip.en)}
                    className={`rounded-lg border px-2 py-1 text-[11px] font-medium ${
                      active ? 'border-ink bg-ink text-white' : 'border-stone-200 bg-white text-stone-700'
                    }`}
                  >
                    {chip.en}
                  </button>
                );
              })}
            </div>
            <textarea
              rows={2}
              maxLength={400}
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              placeholder="Write a note if you want the studio to reschedule or reactivate later…"
              className="field-input resize-none text-xs"
            />
            {cancelError && (
              <p role="alert" className="text-xs font-semibold text-rose-800">
                {cancelError}
              </p>
            )}
            <div className="flex gap-2">
              <HoldToConfirmButton
                disabled={cancelling}
                label={isAr ? 'اضغط مطولاً للإلغاء' : 'Hold to cancel'}
                holdingLabel={isAr ? 'إلغاء' : 'Hold'}
                onConfirm={() => submitClientCancel()}
                className="flex-1"
              />
              <button
                type="button"
                disabled={cancelling}
                onClick={() => setShowCancelForm(false)}
                className="rounded-xl border border-stone-200 bg-white px-3 text-xs font-medium text-ink"
              >
                Keep
              </button>
            </div>
          </div>
        )}

        {booking.bookingStatus === 'cancelled' && provider && (
          <a
            href={bookingWhatsAppUrl(
              provider.whatsappNumber,
              buildBookingWhatsAppMessage(booking, booking.serviceSummary, provider, 'clientToProvider'),
            )}
            target="_blank"
            rel="noreferrer"
            className="primary-button mt-4 w-full text-xs"
          >
            <MessageCircle size={14} /> Message {provider.name} to Reactivate
          </a>
        )}

        <div className="mt-5 flex flex-wrap items-center justify-center gap-3 text-xs font-medium">
          <button
            type="button"
            onClick={() => (window.history.length > 1 ? window.history.back() : navigate(provider?.slug ? `/${provider.slug}?tab=bookings` : '/?tab=bookings'))}
            className="rounded-lg border border-stone-200 px-3 py-1.5 text-stone-700 hover:bg-stone-50"
          >
            ← Back
          </button>
          {provider?.slug && (
            <button
              type="button"
              onClick={() => navigate(`/${provider.slug}`)}
              className="text-stone-600 underline"
            >
              Visit {provider.name}
            </button>
          )}
        </div>
      </div>
    </main>
  );
}
