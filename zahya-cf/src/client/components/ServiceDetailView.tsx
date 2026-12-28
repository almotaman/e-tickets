import {
  ArrowLeft,
  CalendarDays,
  Check,
  Clock3,
  Copy,
  Expand,
  Home,
  MapPin,
  MessageCircle,
  Receipt,
  Share2,
  Sparkles,
  UserCheck,
  X,
} from 'lucide-react';
import { useState } from 'react';
import { getCopy, type UiLang } from '../lib/i18n.ts';
import { computeOfferSavingsPercent, getOfferOriginalPriceForCurrency } from '../../shared/igGrowth.ts';
import {
  formatCurrency,
  formatDurationLabel,
  getServicePriceLines,
  resolveDepositForService,
} from '../../shared/pricing.ts';
import { bookingWhatsAppUrl } from '../../shared/whatsappMessage.ts';
import type { Provider, PublicStaffMember, Service } from '../../shared/types.ts';

function formatHourRange(openHour: number, closeHour: number): string {
  const fmt = (h: number) => `${String(h).padStart(2, '0')}:00`;
  return `${fmt(openHour)} – ${fmt(closeHour)}`;
}

export function ServiceDetailView({
  provider,
  service,
  lang,
  isSelected,
  eligibleStaff = [],
  selectedStaffId = 'any',
  onSelectStaff,
  onBack,
  onToggleSelect,
  onBookNow,
}: {
  provider: Provider;
  service: Service;
  lang: UiLang;
  isSelected: boolean;
  eligibleStaff?: PublicStaffMember[];
  selectedStaffId?: string;
  onSelectStaff?: (id: string) => void;
  onBack: () => void;
  onToggleSelect: () => void;
  onBookNow: () => void;
}) {
  const t = getCopy(lang);
  const [zoomOpen, setZoomOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  const lines = getServicePriceLines(provider, service);
  const mainLine = lines[0];
  const origMain = mainLine && service.itemType === 'offer' ? getOfferOriginalPriceForCurrency(service, mainLine.currency) : 0;
  const offerSavings = mainLine ? computeOfferSavingsPercent(mainLine.amount, origMain) : null;
  const depositAmount = mainLine
    ? resolveDepositForService(provider, service, mainLine.amount, mainLine.currency)
    : 0;
  const remainingAmount = mainLine ? Math.max(0, mainLine.amount - depositAmount) : 0;

  const waUrl = provider.whatsappNumber
    ? bookingWhatsAppUrl(
        provider.whatsappNumber,
        lang === 'ar'
          ? `أهلاً ${provider.name}، حابة أستفسر عن خدمة: ${service.title}`
          : `Hi ${provider.name}, I'd like to ask about: ${service.title}`,
      )
    : '';

  function copyLink() {
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(window.location.href).catch(() => {});
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  return (
    <section className="mx-auto max-w-6xl px-3.5 pb-12 pt-4 sm:px-8 sm:pt-7">
      {/* Top navigation & share */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 sm:mb-6">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3.5 py-2 text-xs font-semibold text-ink transition hover:bg-stone-50"
        >
          <ArrowLeft size={14} className="rtl:rotate-180" />
          <span>{t.backToServices}</span>
        </button>

        <button
          type="button"
          onClick={copyLink}
          className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3.5 py-2 text-xs font-semibold text-stone-700 transition hover:bg-stone-50"
        >
          {copied ? <Check size={14} className="text-emerald-600" /> : <Share2 size={14} />}
          <span>{copied ? t.copied : t.copyServiceLink}</span>
        </button>
      </div>

      {/* Main 2-column Detail Card */}
      <div className="grid gap-6 lg:grid-cols-12 lg:items-start">
        {/* Left: Full Uncropped Photo */}
        <div className="lg:col-span-7">
          <div className="overflow-hidden rounded-3xl border border-stone-200 bg-white p-2 sm:p-3">
            {service.imageUrl ? (
              <button
                type="button"
                onClick={() => setZoomOpen(true)}
                className="group block w-full overflow-hidden rounded-2xl bg-stone-50 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                aria-label={t.tapPhotoHint}
              >
                <img
                  src={service.imageUrl}
                  alt={service.title}
                  className="mx-auto max-h-[72vh] w-full object-contain transition duration-200 group-hover:scale-[1.01]"
                />
                <span className="flex items-center justify-center gap-1.5 border-t border-stone-200/70 bg-white px-3 py-2 text-[11px] font-medium text-stone-500 transition group-hover:text-ink">
                  <Expand size={12} /> {t.tapPhotoHint}
                </span>
              </button>
            ) : (
              <div className="grid aspect-[4/3] place-items-center rounded-2xl bg-stone-50 p-8 text-center">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wider text-stone-400">
                    {service.category}
                  </p>
                  <p className="mt-1 font-display text-2xl text-stone-600">{service.title}</p>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right: All Service Details & Booking Actions */}
        <div className="space-y-4 lg:col-span-5">
          <div className="rounded-3xl border border-stone-200 bg-white p-5 sm:p-6 space-y-5">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-block rounded-full border border-stone-200 bg-stone-50 px-3 py-1 text-xs font-semibold text-stone-700">
                  {service.badgeLabel || service.category}
                </span>
                {offerSavings !== null && (
                  <span className="inline-block rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-bold text-emerald-800">
                    -{offerSavings}%
                  </span>
                )}
                {service.itemType === 'offer' && service.validUntil && (
                  <span className="text-xs font-medium text-amber-800">
                    {lang === 'ar' ? `ساري حتى ${service.validUntil}` : `Valid until ${service.validUntil}`}
                  </span>
                )}
              </div>
              <h1 className="mt-3 font-display text-3xl font-medium tracking-tight text-ink sm:text-4xl">
                {service.title}
              </h1>
            </div>

            {/* Pricing & Deposit Box */}
            <div className="rounded-2xl border border-stone-200 bg-stone-50/70 p-4 space-y-2.5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="text-xs font-semibold text-stone-500">{t.total}</span>
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="font-display text-2xl font-medium text-ink tabular-nums">
                    {lines.map((l) => formatCurrency(l.amount, l.currency)).join(' / ')}
                  </span>
                  {origMain > 0 && mainLine && origMain > mainLine.amount && (
                    <span className="text-sm text-stone-400 line-through tabular-nums">
                      {formatCurrency(origMain, mainLine.currency)}
                    </span>
                  )}
                </div>
              </div>
              {mainLine && (
                <div className="grid grid-cols-2 gap-2 border-t border-stone-200/80 pt-2.5 text-xs">
                  <div>
                    <p className="text-stone-500">{t.deposit}</p>
                    <p className="mt-0.5 font-semibold text-ink tabular-nums">
                      {formatCurrency(depositAmount, mainLine.currency)}
                    </p>
                  </div>
                  <div>
                    <p className="text-stone-500">{t.balance}</p>
                    <p className="mt-0.5 font-semibold text-ink tabular-nums">
                      {formatCurrency(remainingAmount, mainLine.currency)}
                    </p>
                  </div>
                </div>
              )}
              {provider.requireDepositReceipt && depositAmount > 0 && (
                <p className="flex items-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] font-semibold text-amber-900">
                  <Receipt size={13} className="shrink-0" />
                  <span>{t.depositRuleRequired}</span>
                </p>
              )}
            </div>

            {/* Full Description */}
            <div className="space-y-1.5">
              <p className="text-xs font-semibold uppercase tracking-wider text-stone-500">
                {t.serviceDetailsLabel}
              </p>
              <p className="whitespace-pre-line text-sm leading-6 text-stone-700">
                {service.description || t.noDescription}
              </p>
            </div>

            {/* Time, Location & Hours Grid */}
            <div className="grid gap-2.5 sm:grid-cols-2">
              <div className="rounded-2xl border border-stone-200 bg-stone-50/50 p-3 text-xs">
                <p className="flex items-center gap-1.5 font-semibold text-stone-500">
                  <Clock3 size={13} /> {formatDurationLabel(service.durationMinutes)}
                </p>
                {service.bufferMinutes > 0 && (
                  <p className="mt-1 text-[11px] text-stone-500">
                    +{service.bufferMinutes}m {t.bufferTimeLabel}
                  </p>
                )}
              </div>

              <div className="rounded-2xl border border-stone-200 bg-stone-50/50 p-3 text-xs">
                <p className="flex items-center gap-1.5 font-semibold text-stone-500">
                  <CalendarDays size={13} /> {t.workingHoursLabel}
                </p>
                <p className="mt-1 font-medium text-ink">
                  {formatHourRange(provider.openHour, provider.closeHour)}
                </p>
              </div>

              {(provider.studioAddress || provider.offersHomeService) && (
                <div className="rounded-2xl border border-stone-200 bg-stone-50/50 p-3 text-xs sm:col-span-2">
                  <p className="flex items-center gap-1.5 font-semibold text-stone-500">
                    <MapPin size={13} /> {t.studioLocationLabel}
                  </p>
                  {provider.studioAddress && (
                    <p className="mt-1 font-medium text-ink">{provider.studioAddress}</p>
                  )}
                  <div className="mt-1.5 flex flex-wrap items-center gap-2">
                    {provider.offersHomeService && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-white px-2.5 py-0.5 text-[11px] font-medium text-stone-700 border border-stone-200">
                        <Home size={11} /> {t.homeOpt}
                      </span>
                    )}
                    {provider.studioMapsUrl && (
                      <a
                        href={provider.studioMapsUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="font-semibold text-ink underline"
                      >
                        {t.openMaps} ↗
                      </a>
                    )}
                  </div>
                </div>
              )}
            </div>

            {eligibleStaff.length > 0 && (
              <div className="space-y-2 rounded-2xl border border-stone-200 bg-stone-50/70 p-4">
                <p className="flex items-center gap-1.5 text-xs font-semibold text-ink">
                  <UserCheck size={13} /> {t.specialistLabel}
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => onSelectStaff?.('any')}
                    className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                      selectedStaffId === 'any' || !eligibleStaff.some((s) => s.id === selectedStaffId)
                        ? 'border-ink bg-ink text-white'
                        : 'border-stone-200 bg-white text-ink hover:bg-stone-50'
                    }`}
                  >
                    <Sparkles size={12} /> {t.anyAvailableStaff}
                  </button>
                  {eligibleStaff.map((staff) => {
                    const active = selectedStaffId === staff.id;
                    return (
                      <button
                        key={staff.id}
                        type="button"
                        onClick={() => onSelectStaff?.(staff.id)}
                        className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                          active
                            ? 'border-ink bg-ink text-white'
                            : 'border-stone-200 bg-white text-ink hover:bg-stone-50'
                        }`}
                      >
                        {staff.avatarUrl && (
                          <img
                            src={staff.avatarUrl}
                            alt={staff.displayName}
                            className="h-4 w-4 rounded-full object-cover"
                          />
                        )}
                        <span>{staff.displayName}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Action Buttons */}
            <div className="space-y-2.5 pt-1">
              <button
                type="button"
                onClick={onBookNow}
                className="primary-button w-full text-sm font-semibold"
              >
                {t.bookThisService}
              </button>

              <div className="grid gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={onToggleSelect}
                  className={`inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border px-4 py-2 text-xs font-semibold transition ${
                    isSelected
                      ? 'border-ink bg-ink text-white'
                      : 'border-stone-200 bg-white text-ink hover:bg-stone-50'
                  }`}
                >
                  {isSelected ? <Check size={14} /> : null}
                  <span>{isSelected ? t.addedToSelection : t.addToSelection}</span>
                </button>

                {waUrl ? (
                  <a
                    href={waUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-stone-200 bg-white px-4 py-2 text-xs font-semibold text-ink transition hover:bg-stone-50"
                  >
                    <MessageCircle size={14} className="text-emerald-600" />
                    <span>{t.askWhatsapp}</span>
                  </a>
                ) : (
                  <button
                    type="button"
                    onClick={copyLink}
                    className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-stone-200 bg-white px-4 py-2 text-xs font-semibold text-ink transition hover:bg-stone-50"
                  >
                    <Copy size={14} />
                    <span>{copied ? t.copied : t.copyServiceLink}</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Fullscreen Photo Lightbox */}
      {zoomOpen && service.imageUrl && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          onClick={() => setZoomOpen(false)}
        >
          <button
            type="button"
            onClick={() => setZoomOpen(false)}
            className="fixed end-4 top-4 inline-flex h-10 w-10 items-center justify-center rounded-full bg-white/95 text-ink shadow-lg hover:bg-white"
            aria-label={t.close}
          >
            <X size={20} />
          </button>
          <img
            src={service.imageUrl}
            alt={service.title}
            onClick={(e) => e.stopPropagation()}
            className="max-h-[90vh] max-w-full rounded-2xl object-contain shadow-2xl"
          />
        </div>
      )}
    </section>
  );
}
