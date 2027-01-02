import { Camera, CheckCircle2, Flashlight, RefreshCw, SwitchCamera, TriangleAlert, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { AnimatedEmptyTransition, SwipeActionRow, triggerParticleBurst } from './MotionPrimitives.tsx';
import { formatCurrency } from '../../shared/pricing.ts';
import type { Booking } from '../../shared/types.ts';

export interface QrRedeemResult {
  ok: boolean;
  booking?: Booking;
  error?: string;
}

interface BarcodeDetectorLike {
  detect(source: HTMLVideoElement): Promise<Array<{ rawValue?: string }>>;
}

declare global {
  interface Window {
    BarcodeDetector?: new (options?: { formats?: string[] }) => BarcodeDetectorLike;
  }
}

export function normalizeQrTokenInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    const segments = parsed.pathname.split('/').filter(Boolean);
    const idx = segments.lastIndexOf('check-in');
    if (idx >= 0 && segments[idx + 1]) return decodeURIComponent(segments[idx + 1]);
  } catch {
    // Raw token strings are not URLs.
  }
  if (trimmed.includes('/check-in/')) {
    return trimmed.split('/check-in/').pop()?.split(/[?#]/)[0]?.trim() ?? trimmed;
  }
  return trimmed.replace(/\/+$/, '');
}

function playScanTone() {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(1174.66, ctx.currentTime + 0.08);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.16);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.17);
    window.setTimeout(() => void ctx.close().catch(() => {}), 250);
  } catch {
    // Audio feedback is optional.
  }
}

function describeCameraError(err: unknown): string {
  const name = err instanceof DOMException ? err.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Camera permission was blocked. Allow camera access in your browser settings or paste the QR pass code below.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No camera found on this device. Paste the QR pass token or check-in link below.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Camera is currently in use by another app. Close the other camera app and tap Retry, or paste the code below.';
  }
  return 'Live camera scanner is unavailable here. Allow camera permission in Safari/Chrome or paste the QR pass code below.';
}

export function CheckedInQueuePanel({
  bookings,
  highlightBookingId,
  onMarkCompleted,
  onSelectBooking,
  canManageBookings = true,
}: {
  bookings: Booking[];
  highlightBookingId?: string;
  onMarkCompleted?: (bookingId: string) => Promise<void>;
  onSelectBooking?: (bookingId: string) => void;
  canManageBookings?: boolean;
}) {
  const [completingId, setCompletingId] = useState('');
  const [showCaughtUp, setShowCaughtUp] = useState(false);
  const prevLenRef = useRef(bookings.length);

  useEffect(() => {
    const prev = prevLenRef.current;
    prevLenRef.current = bookings.length;
    if (prev > 0 && bookings.length === 0) {
      setShowCaughtUp(true);
      const t = window.setTimeout(() => setShowCaughtUp(false), 2400);
      return () => window.clearTimeout(t);
    }
    if (bookings.length > 0) setShowCaughtUp(false);
  }, [bookings.length]);

  if (bookings.length === 0 && !showCaughtUp) return null;

  async function handleComplete(bookingId: string, sourceEl?: HTMLElement | null) {
    if (!onMarkCompleted || completingId) return;
    if (sourceEl) triggerParticleBurst(sourceEl, { color: '#10b981' });
    setCompletingId(bookingId);
    try {
      await onMarkCompleted(bookingId);
    } finally {
      setCompletingId('');
    }
  }

  return (
    <AnimatedEmptyTransition
      count={bookings.length}
      empty={
        <div className="flex items-center justify-center gap-2 rounded-2xl border border-emerald-200 bg-emerald-50/80 px-4 py-3 text-xs font-semibold text-emerald-900">
          <CheckCircle2 size={15} className="text-emerald-600" />
          <span>You&apos;re all caught up — checked-in queue clear</span>
        </div>
      }
    >
      <div className="rounded-2xl border border-emerald-200 bg-emerald-50/70 p-3 space-y-2">
        <div className="flex items-center gap-2 text-xs font-bold text-emerald-950">
          <CheckCircle2 size={14} className="shrink-0 text-emerald-700" />
          <span>Checked-In ({bookings.length})</span>
        </div>

        <div className="space-y-1.5">
          {bookings.map((bk, idx) => {
            const isHighlighted = Boolean(highlightBookingId && highlightBookingId === bk.id);
            const isCompleting = completingId === bk.id;
            return (
              <SwipeActionRow
                key={bk.id}
                actionLabel="Complete"
                actionIcon={<CheckCircle2 size={14} />}
                actionTone="emerald"
                disabled={!onMarkCompleted || !canManageBookings || Boolean(completingId)}
                onAction={() => void handleComplete(bk.id)}
                className={`rounded-xl border bg-white ${
                  isHighlighted ? 'border-emerald-400 ring-1 ring-emerald-200' : 'border-emerald-100'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-emerald-100 text-[11px] font-bold text-emerald-900 tabular-nums">
                      {idx + 1}
                    </span>
                    <div className="min-w-0">
                      <button
                        type="button"
                        onClick={() => onSelectBooking?.(bk.id)}
                        className="truncate font-semibold text-ink hover:underline"
                      >
                        {bk.clientName || 'Client'}
                      </button>
                      <p className="truncate text-[11px] text-stone-500 tabular-nums">
                        {bk.serviceSummary} · {bk.startTime}–{bk.endTime}
                        {bk.staffMemberName ? ` · ${bk.staffMemberName}` : ''}
                      </p>
                    </div>
                  </div>

                  {onMarkCompleted && canManageBookings && (
                    <button
                      type="button"
                      disabled={Boolean(completingId)}
                      onClick={(e) => void handleComplete(bk.id, e.currentTarget)}
                      className="shrink-0 rounded-xl bg-ink px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
                    >
                      {isCompleting ? 'Saving…' : 'Complete'}
                    </button>
                  )}
                </div>
              </SwipeActionRow>
            );
          })}
        </div>
      </div>
    </AnimatedEmptyTransition>
  );
}

export function AdminQrScanner({
  onRedeemQr,
  onMarkCompleted,
  onClose,
  checkedInBookings = [],
  onSelectBooking,
  canManageBookings = true,
}: {
  onRedeemQr: (token: string) => Promise<QrRedeemResult>;
  onMarkCompleted?: (bookingId: string) => Promise<void>;
  onClose?: () => void;
  checkedInBookings?: Booking[];
  onSelectBooking?: (bookingId: string) => void;
  canManageBookings?: boolean;
}) {
  const [cameraActive, setCameraActive] = useState(true);
  const [cameraStatus, setCameraStatus] = useState<'starting' | 'scanning' | 'error' | 'idle'>('starting');
  const [cameraError, setCameraError] = useState('');
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [cameraIndex, setCameraIndex] = useState(0);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [manualInput, setManualInput] = useState('');
  const [redeeming, setRedeeming] = useState(false);
  const [completing, setCompleting] = useState(false);
  const [result, setResult] = useState<QrRedeemResult | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanTimerRef = useRef<number | undefined>(undefined);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastScannedRef = useRef<{ token: string; at: number }>({ token: '', at: 0 });
  const redeemingRef = useRef(false);
  const onRedeemQrRef = useRef(onRedeemQr);
  onRedeemQrRef.current = onRedeemQr;
  const camerasRef = useRef(cameras);
  camerasRef.current = cameras;

  const stopStream = useCallback(() => {
    if (scanTimerRef.current !== undefined) {
      window.clearTimeout(scanTimerRef.current);
      scanTimerRef.current = undefined;
    }
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setTorchOn(false);
    setTorchSupported(false);
  }, []);

  const submitToken = useCallback(
    async (raw: string, fromCamera = false) => {
      const token = normalizeQrTokenInput(raw);
      if (!token || redeemingRef.current) return;

      const now = Date.now();
      if (fromCamera && lastScannedRef.current.token === token && now - lastScannedRef.current.at < 2500) {
        return;
      }
      lastScannedRef.current = { token, at: now };

      if (fromCamera) {
        playScanTone();
        navigator.vibrate?.(80);
      }

      redeemingRef.current = true;
      setRedeeming(true);
      try {
        const res = await onRedeemQrRef.current(token);
        setResult(res);
        if (res.ok) {
          setManualInput('');
          if (fromCamera) {
            setCameraActive(false);
            setCameraStatus('idle');
            stopStream();
          }
        }
      } finally {
        redeemingRef.current = false;
        setRedeeming(false);
      }
    },
    [stopStream],
  );
  const submitTokenRef = useRef(submitToken);
  submitTokenRef.current = submitToken;

  useEffect(() => {
    if (!cameraActive) {
      stopStream();
      setCameraStatus('idle');
      return;
    }

    let cancelled = false;
    setCameraError('');
    setCameraStatus('starting');

    void (async () => {
      try {
        const getUserMedia = navigator.mediaDevices?.getUserMedia?.bind(navigator.mediaDevices);
        if (!getUserMedia) throw new DOMException('Camera unavailable', 'NotSupportedError');

        const chosenDeviceId = camerasRef.current[cameraIndex]?.deviceId;
        let stream: MediaStream;
        try {
          stream = await getUserMedia({
            video: chosenDeviceId
              ? { deviceId: { exact: chosenDeviceId }, width: { ideal: 1280 }, height: { ideal: 720 } }
              : { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
            audio: false,
          });
        } catch (err) {
          if (err instanceof DOMException && (err.name === 'OverconstrainedError' || err.name === 'NotFoundError')) {
            stream = await getUserMedia({ video: true, audio: false });
          } else {
            throw err;
          }
        }

        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        streamRef.current = stream;
        const track = stream.getVideoTracks()[0];
        if (track && typeof track.getCapabilities === 'function') {
          const caps = track.getCapabilities() as MediaTrackCapabilities & {
            torch?: boolean;
            focusMode?: string[];
          };
          setTorchSupported(Boolean(caps.torch));
          if (Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) {
            void track
              .applyConstraints({ advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet] })
              .catch(() => {});
          }
        }

        if (navigator.mediaDevices?.enumerateDevices) {
          void navigator.mediaDevices
            .enumerateDevices()
            .then((all) => {
              if (!cancelled) {
                setCameras(all.filter((d) => d.kind === 'videoinput'));
              }
            })
            .catch(() => {});
        }

        const videoEl = videoRef.current;
        if (!videoEl) throw new Error('Video preview element missing.');
        videoEl.srcObject = stream;
        await videoEl.play();
        if (cancelled) return;

        setCameraStatus('scanning');

        let detector: BarcodeDetectorLike | null = null;
        if (typeof window.BarcodeDetector === 'function') {
          try {
            detector = new window.BarcodeDetector({ formats: ['qr_code'] });
          } catch {
            detector = null;
          }
        }

        let decodeWithJsQr: ((data: Uint8ClampedArray, width: number, height: number) => { data: string } | null) | null =
          null;
        if (!detector) {
          const mod = await import('jsqr');
          decodeWithJsQr = mod.default;
        }

        const scanFrame = async () => {
          if (cancelled || !videoRef.current || !streamRef.current) return;
          const v = videoRef.current;

          if (v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0 && !redeemingRef.current) {
            try {
              if (detector) {
                const hits = await detector.detect(v);
                const value = hits.find((h) => h.rawValue?.trim())?.rawValue;
                if (value) {
                  await submitTokenRef.current(value, true);
                  if (cancelled) return;
                }
              } else if (decodeWithJsQr) {
                const scale = Math.min(1, 640 / Math.max(v.videoWidth, v.videoHeight));
                const w = Math.max(160, Math.round(v.videoWidth * scale));
                const h = Math.max(160, Math.round(v.videoHeight * scale));
                if (!canvasRef.current) canvasRef.current = document.createElement('canvas');
                const canvas = canvasRef.current;
                if (canvas.width !== w) canvas.width = w;
                if (canvas.height !== h) canvas.height = h;
                const ctx = canvas.getContext('2d', { willReadFrequently: true });
                if (ctx) {
                  ctx.drawImage(v, 0, 0, w, h);
                  const img = ctx.getImageData(0, 0, w, h);
                  const code = decodeWithJsQr(img.data, w, h);
                  if (code?.data) {
                    await submitTokenRef.current(code.data, true);
                    if (cancelled) return;
                  }
                }
              }
            } catch {
              // Ignore single-frame decode failures while scanning.
            }
          }

          if (!cancelled) {
            scanTimerRef.current = window.setTimeout(() => void scanFrame(), 120);
          }
        };

        void scanFrame();
      } catch (err) {
        if (cancelled) return;
        setCameraError(describeCameraError(err));
        setCameraStatus('error');
        setCameraActive(false);
        stopStream();
      }
    })();

    return () => {
      cancelled = true;
      stopStream();
    };
  }, [cameraActive, cameraIndex, stopStream]);

  async function toggleTorch() {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({ advanced: [{ torch: next } as MediaTrackConstraintSet] });
      setTorchOn(next);
    } catch {
      setTorchSupported(false);
    }
  }

  async function handleManualSubmit(e: FormEvent) {
    e.preventDefault();
    await submitToken(manualInput, false);
  }

  async function handleCompleteScanned(bookingId: string) {
    if (!onMarkCompleted || completing) return;
    setCompleting(true);
    try {
      await onMarkCompleted(bookingId);
      setResult(null);
      setCameraActive(true);
    } finally {
      setCompleting(false);
    }
  }

  return (
    <div className="rounded-2xl border border-stone-200 bg-white p-4 shadow-sm space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="grid h-8 w-8 place-items-center rounded-lg bg-ink text-white">
            <Camera size={15} />
          </span>
          <div>
            <h3 className="text-sm font-semibold text-ink">Check-In QR Scanner</h3>
            <p className="text-[11px] text-stone-500">
              {cameraStatus === 'scanning'
                ? 'Point camera at client pass QR code'
                : cameraStatus === 'starting'
                  ? 'Opening camera…'
                  : 'Camera paused — scan or enter pass code below'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {torchSupported && cameraActive && (
            <button
              type="button"
              onClick={() => void toggleTorch()}
              className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                torchOn ? 'border-amber-400 bg-amber-50 text-amber-900' : 'border-stone-200 bg-stone-50 text-stone-700 hover:bg-stone-100'
              }`}
            >
              <Flashlight size={13} /> {torchOn ? 'Light on' : 'Flash'}
            </button>
          )}
          {cameras.length > 1 && cameraActive && (
            <button
              type="button"
              onClick={() => setCameraIndex((i) => (i + 1) % cameras.length)}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-stone-200 bg-stone-50 px-2.5 text-xs font-medium text-stone-700 hover:bg-stone-100"
            >
              <SwitchCamera size={13} /> Flip
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setResult(null);
              setCameraError('');
              setCameraActive((v) => !v);
            }}
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-stone-200 bg-stone-50 px-2.5 text-xs font-semibold text-ink hover:bg-stone-100"
          >
            <Camera size={13} /> {cameraActive ? 'Pause camera' : 'Open camera'}
          </button>
          {onClose && (
            <button
              type="button"
              onClick={() => {
                stopStream();
                onClose();
              }}
              aria-label="Close scanner"
              className="icon-button h-8 w-8"
            >
              <X size={15} />
            </button>
          )}
        </div>
      </div>

      {cameraActive && (
        <div className="relative mx-auto max-w-md overflow-hidden rounded-xl bg-stone-950">
          <video ref={videoRef} muted playsInline autoPlay className="aspect-[4/3] w-full object-cover" />
          {/* Viewfinder corner reticle */}
          <div className="pointer-events-none absolute inset-0 grid place-items-center">
            <div className="relative h-44 w-44">
              <span className="absolute start-0 top-0 h-7 w-7 rounded-ss-lg border-s-4 border-t-4 border-white/90" />
              <span className="absolute end-0 top-0 h-7 w-7 rounded-se-lg border-e-4 border-t-4 border-white/90" />
              <span className="absolute bottom-0 start-0 h-7 w-7 rounded-es-lg border-b-4 border-s-4 border-white/90" />
              <span className="absolute bottom-0 end-0 h-7 w-7 rounded-ee-lg border-b-4 border-e-4 border-white/90" />
              <span className="absolute inset-x-3 top-1/2 h-[2px] -translate-y-1/2 animate-pulse bg-emerald-400/80 shadow-[0_0_8px_rgba(52,211,153,0.9)]" />
            </div>
          </div>
          <span className="absolute bottom-2.5 start-1/2 -translate-x-1/2 rounded-full bg-black/65 px-3 py-1 text-[11px] font-medium text-white backdrop-blur-xs">
            {redeeming ? 'Verifying pass…' : cameraStatus === 'starting' ? 'Starting camera…' : 'Align QR pass inside frame'}
          </span>
        </div>
      )}

      {cameraError && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950">
          <span className="flex items-center gap-2">
            <TriangleAlert size={14} className="shrink-0" />
            {cameraError}
          </span>
          <button
            type="button"
            onClick={() => {
              setCameraError('');
              setCameraActive(true);
            }}
            className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-amber-950"
          >
            <RefreshCw size={11} /> Retry
          </button>
        </div>
      )}

      {result && (
        <div
          role="status"
          className={`rounded-xl border p-4 text-xs space-y-2.5 ${
            result.ok
              ? 'border-emerald-300 bg-emerald-50 text-emerald-950'
              : 'border-rose-300 bg-rose-50 text-rose-950'
          }`}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 font-semibold">
              {result.ok ? <CheckCircle2 size={16} className="text-emerald-700" /> : <TriangleAlert size={16} className="text-rose-700" />}
              <span>
                {result.ok
                  ? `Checked in ${result.booking?.clientName || 'client'}!`
                  : result.error || 'Could not redeem QR pass.'}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                setResult(null);
                setCameraActive(true);
              }}
              className="rounded-lg border border-current/20 bg-white/80 px-2.5 py-1 text-[11px] font-semibold hover:bg-white"
            >
              Scan next
            </button>
          </div>

          {result.booking && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white/80 px-3 py-2 text-ink">
              <div>
                <p className="font-semibold">{result.booking.serviceSummary}</p>
                <p className="text-[11px] text-stone-600 tabular-nums">
                  {result.booking.bookingDate} ({result.booking.startTime}–{result.booking.endTime}) · Deposit{' '}
                  {formatCurrency(result.booking.depositRequired, result.booking.currency)} (
                  <b className={result.booking.depositStatus === 'verified' ? 'text-emerald-700' : 'text-amber-700'}>
                    {result.booking.depositStatus}
                  </b>
                  )
                </p>
              </div>
              {onMarkCompleted && result.booking.bookingStatus === 'checked_in' && (
                <button
                  type="button"
                  disabled={completing}
                  onClick={() => void handleCompleteScanned(result.booking!.id)}
                  className="rounded-lg bg-indigo-700 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-indigo-800 disabled:opacity-50"
                >
                  {completing ? 'Completing…' : 'Mark Completed & Free Slot'}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {checkedInBookings.length > 0 && (
        <CheckedInQueuePanel
          bookings={checkedInBookings}
          highlightBookingId={result?.ok ? result.booking?.id : undefined}
          onMarkCompleted={onMarkCompleted}
          onSelectBooking={onSelectBooking}
          canManageBookings={canManageBookings}
        />
      )}

      <form onSubmit={handleManualSubmit} className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <input
          value={manualInput}
          onChange={(e) => setManualInput(e.target.value)}
          placeholder="Or paste QR token (qr_...) or /check-in/ link..."
          className="field-input py-2 text-xs"
        />
        <button
          type="submit"
          disabled={redeeming || !manualInput.trim()}
          className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-ink px-4 text-xs font-semibold text-white disabled:opacity-50"
        >
          {redeeming ? 'Checking…' : 'Verify & Check In'}
        </button>
      </form>
    </div>
  );
}
