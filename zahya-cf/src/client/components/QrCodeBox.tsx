import { AlertTriangle, Check, Download, Flag, ImageDown, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { isIosDevice } from '../../shared/passUi.ts';
import {
  buildQrPassAsset,
  savePreparedQrPassAsset,
  triggerAnchorDownload,
  type PreparedQrPassAsset,
} from '../lib/qrDownload.ts';

export function QrCodeBox({ value, size = 180 }: { value: string; size?: number }) {
  const [dataUrl, setDataUrl] = useState('');

  useEffect(() => {
    let cancelled = false;
    void QRCode.toDataURL(value, { width: size * 2, margin: 1 })
      .then((url) => {
        if (!cancelled) setDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [value, size]);

  if (!dataUrl) {
    return (
      <div
        className="grid place-items-center rounded-xl border border-stone-200 bg-white text-xs text-stone-400"
        style={{ width: size, height: size }}
      >
        QR…
      </div>
    );
  }

  return (
    <img
      src={dataUrl}
      alt="Check-in QR code"
      width={size}
      height={size}
      style={{ WebkitTouchCallout: 'default' }}
      className="qr-surface rounded-xl border border-stone-200 bg-white p-2"
    />
  );
}

export function DownloadQrButton({
  value,
  storeName,
  serviceSummary,
  dateTimeLine,
  qrToken,
  lang = 'en',
  compact = false,
  className = '',
}: {
  value: string;
  storeName?: string;
  serviceSummary?: string;
  dateTimeLine?: string;
  qrToken?: string;
  lang?: 'en' | 'ar';
  compact?: boolean;
  className?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [savedHint, setSavedHint] = useState('');
  const [holdAsset, setHoldAsset] = useState<PreparedQrPassAsset | null>(null);
  const assetRef = useRef<PreparedQrPassAsset | null>(null);
  const isAr = lang === 'ar';
  const isIos =
    typeof navigator !== 'undefined' &&
    isIosDevice(navigator.userAgent || '', navigator.maxTouchPoints || 0);

  // Pre-build PNG pass synchronously in background so iOS Web Share runs inside the tap gesture
  useEffect(() => {
    let cancelled = false;
    assetRef.current = null;
    if (!value) return;
    void buildQrPassAsset({
      value,
      storeName,
      serviceSummary,
      dateTimeLine,
      qrToken: qrToken || value,
    })
      .then((asset) => {
        if (!cancelled) assetRef.current = asset;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [value, storeName, serviceSummary, dateTimeLine, qrToken]);

  async function handleDownload() {
    if (busy || !value) return;
    setBusy(true);
    try {
      const asset =
        assetRef.current ||
        (await buildQrPassAsset({
          value,
          storeName,
          serviceSummary,
          dateTimeLine,
          qrToken: qrToken || value,
        }));
      assetRef.current = asset;

      const res = await savePreparedQrPassAsset(asset, storeName || 'Zahya Booking Pass');
      if (res.mode === 'image_hold_modal') {
        setHoldAsset(asset);
        return;
      }
      if (!res.cancelled) {
        setSavedHint(
          res.mode === 'ios_share_sheet'
            ? isAr
              ? 'اختر "حفظ الصورة" لحفظها في الصور'
              : 'Tap "Save Image" to add to Photos'
            : isAr
              ? 'تم حفظ البطاقة في المعرض / التنزيلات!'
              : 'Saved to Gallery / Downloads!',
        );
        window.setTimeout(() => setSavedHint(''), 3500);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className={compact ? 'inline-flex flex-col items-center gap-1' : 'w-full space-y-1.5'}>
        <button
          type="button"
          disabled={busy || !value}
          onClick={() => void handleDownload()}
          className={`inline-flex items-center justify-center gap-1.5 rounded-[10px] border border-stone-200 bg-white font-semibold text-ink transition-colors hover:bg-stone-50 disabled:opacity-50 ${
            compact ? 'px-2.5 py-1.5 text-[11px]' : 'w-full px-4 py-2.5 text-sm'
          } ${className}`}
        >
          {savedHint ? (
            <Check size={compact ? 12 : 15} className="text-emerald-700" />
          ) : isIos ? (
            <ImageDown size={compact ? 12 : 15} />
          ) : (
            <Download size={compact ? 12 : 15} />
          )}
          <span>
            {savedHint
              ? isAr
                ? 'تم!'
                : 'Saved!'
              : isIos
                ? isAr
                  ? 'حفظ الـ QR في الصور'
                  : 'Save QR to Photos'
                : isAr
                  ? 'حفظ رمز الـ QR في المعرض'
                  : 'Save QR to Gallery'}
          </span>
        </button>
        {savedHint && !compact && (
          <div className="flex flex-wrap items-center justify-center gap-2 text-[11px] font-medium text-emerald-700">
            <span>{savedHint}</span>
            {!isIos && assetRef.current && (
              <button
                type="button"
                onClick={() => setHoldAsset(assetRef.current)}
                className="underline text-stone-600 hover:text-ink"
              >
                {isAr ? 'أو افتح الصورة للحفظ اليدوي' : 'Open image'}
              </button>
            )}
          </div>
        )}
      </div>

      {holdAsset && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center p-3 sm:items-center sm:p-5"
          dir={isAr ? 'rtl' : 'ltr'}
        >
          <button
            type="button"
            aria-label={isAr ? 'إغلاق' : 'Close'}
            onClick={() => setHoldAsset(null)}
            className="absolute inset-0 bg-ink/60 backdrop-blur-[2px]"
          />
          <div
            role="dialog"
            aria-modal="true"
            className="relative z-10 w-full max-w-sm space-y-3 rounded-2xl border border-stone-200 bg-white p-4 text-center text-ink shadow-2xl sm:p-5"
          >
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-semibold">
                {isAr ? 'حفظ رمز الـ QR في ألبوم الصور' : 'Save QR to Photos / Gallery'}
              </p>
              <button
                type="button"
                onClick={() => setHoldAsset(null)}
                aria-label={isAr ? 'إغلاق' : 'Close'}
                className="icon-button h-8 w-8"
              >
                <X size={15} />
              </button>
            </div>
            <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-950">
              {isAr
                ? 'اضغط مطولاً على الصورة بالأسفل ← ثم اختر "حفظ في الصور" (Save to Photos) لحفظها في الاستوديو مباشرة.'
                : 'Press and hold the QR pass below, then tap "Save to Photos" to keep it directly in your photo gallery.'}
            </p>
            <div className="qr-surface mx-auto max-w-[270px] overflow-hidden rounded-xl border border-stone-200 bg-white p-2">
              <img
                src={holdAsset.dataUrl}
                alt="Check-in QR pass"
                style={{ WebkitTouchCallout: 'default' }}
                className="h-auto w-full rounded-lg"
              />
            </div>
            <div className="flex flex-col gap-1.5 pt-1">
              <button
                type="button"
                onClick={() => {
                  triggerAnchorDownload(holdAsset.blob, holdAsset.filename);
                  setHoldAsset(null);
                }}
                className="text-xs font-medium text-stone-600 underline hover:text-ink"
              >
                {isAr ? 'أو تنزيل كملف بدلاً من ذلك' : 'Or download PNG to Files instead'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export function GuestQrWarningFlag({
  lang = 'en',
}: {
  lang?: 'en' | 'ar';
}) {
  const isAr = lang === 'ar';
  return (
    <div
      role="alert"
      dir={isAr ? 'rtl' : 'ltr'}
      className="rounded-xl border-2 border-rose-500 bg-rose-50 p-3.5 text-start text-rose-900 shadow-sm"
    >
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-rose-600 text-white">
          <Flag size={14} />
        </span>
        <div className="min-w-0 space-y-1 text-xs">
          <p className="flex items-center gap-1.5 font-bold text-rose-950">
            <AlertTriangle size={14} className="shrink-0 text-rose-700" />
            <span>
              {isAr
                ? 'تنبيه هام للضيف — قم بتحميل رمز الـ QR الآن!'
                : 'Guest Booking Alert — Download Your QR Code Now!'}
            </span>
          </p>
          <p className="leading-relaxed text-rose-900">
            {isAr
              ? 'أنت تحجز كضيف بدون حساب. إذا أغلقت هذه الصفحة أو حدثتها قبل التحميل، فلن تتمكن من استرجاع رمز الـ QR أو العثور عليه مرة أخرى في حجوزاتي.'
              : 'You booked as a guest without signing in. If you close or leave this page before downloading, you will not be able to find this QR code again.'}
          </p>
        </div>
      </div>
    </div>
  );
}
