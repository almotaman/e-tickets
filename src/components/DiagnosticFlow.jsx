import React from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Database,
  Printer,
  ShieldCheck,
  Sparkles,
  Tag,
  Users,
  Wifi,
} from 'lucide-react';
import { CROWD_TIERS, formatEgp, PACKAGES } from '../data/pricing';
import { interpolate } from '../data/translations';
import WalletPassMockup from './WalletPassMockup';

export default function DiagnosticFlow({
  stepIndex,
  answers,
  onSelectAnswer,
  onNext,
  onBack,
  copy,
  lang,
}) {
  const isRtl = lang === 'ar';
  const NextArrow = isRtl ? ArrowLeft : ArrowRight;
  const BackArrow = isRtl ? ArrowRight : ArrowLeft;

  const stepKeys = ['crowd', 'gates', 'leadTime', 'data', 'preview'];
  const currentKey = stepKeys[stepIndex];
  const stepCopy = copy.steps[currentKey];
  const selectedValue = answers[currentKey];

  const canProceed = currentKey === 'preview' || Boolean(selectedValue);

  const renderReveal = () => {
    if (!selectedValue) {
      return (
        <div className="rounded-xl border border-dashed border-white/15 bg-white/[0.02] p-6 text-center text-sm text-slate-400">
          {copy.labels.selectHint}
        </div>
      );
    }

    if (currentKey === 'crowd') {
      const tier = CROWD_TIERS[selectedValue];
      const pkg = PACKAGES[tier.digitalPackageId];
      return (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Pain Point Card */}
          <div className="rounded-xl border border-rose-500/25 bg-[#151015] p-5 sm:p-6 space-y-4">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-rose-400">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{copy.labels.painPoint}</span>
            </div>

            <div className="space-y-3">
              <div className="rounded-lg border border-white/10 bg-black/25 p-3.5 flex items-center justify-between gap-3">
                <span className="text-xs sm:text-sm text-slate-300">{stepCopy.pain.plasticLabel}</span>
                <span className="text-sm sm:text-base font-bold text-rose-300 tabular-nums shrink-0">
                  {formatEgp(tier.customPlasticEgp, lang)}
                </span>
              </div>

              <div className="rounded-lg border border-white/10 bg-black/25 p-3.5 flex items-center justify-between gap-3">
                <span className="text-xs sm:text-sm text-slate-300">{stepCopy.pain.customTyvekLabel}</span>
                <span className="text-sm font-semibold text-slate-200 tabular-nums shrink-0">
                  {tier.customTyvekLabel[lang]}
                </span>
              </div>

              <div className="rounded-lg border border-white/10 bg-black/25 p-3.5 flex items-center justify-between gap-3">
                <span className="text-xs sm:text-sm text-slate-300">{stepCopy.pain.plainTyvekLabel}</span>
                <span className="text-sm font-semibold text-slate-200 tabular-nums shrink-0">
                  {tier.plainTyvekLabel[lang]}
                </span>
              </div>
            </div>

            <p className="text-xs text-slate-400 leading-relaxed">{stepCopy.pain.note}</p>
          </div>

          {/* Solution Card */}
          <div className="rounded-xl border border-amber-500/30 bg-[#14131B] p-5 sm:p-6 flex flex-col justify-between space-y-4">
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-amber-400">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{copy.labels.solution}</span>
                </div>
                <span className="text-[11px] font-semibold text-emerald-300 bg-emerald-500/15 border border-emerald-500/30 px-2.5 py-0.5 rounded-full tabular-nums">
                  {interpolate(stepCopy.solution.savingsBadge, {
                    savings: formatEgp(tier.savingsVsPlasticEgp, lang),
                  })}
                </span>
              </div>

              <h3 className="text-xl font-bold text-white tabular-nums">
                {interpolate(stepCopy.solution.headline, {
                  price: formatEgp(pkg.priceEgp, lang),
                })}
              </h3>

              <p className="text-sm text-slate-300 leading-relaxed">
                {interpolate(stepCopy.solution.body, {
                  capacity: new Intl.NumberFormat('en-US').format(pkg.capacity),
                })}
              </p>
            </div>

            <div className="pt-3 border-t border-white/10 flex items-center gap-2 text-xs text-amber-300/90">
              <Users className="w-4 h-4 shrink-0" />
              <span>
                {lang === 'ar'
                  ? 'صفر مخزون راكد · صفر مصاريف طباعة إضافية'
                  : 'Zero wasted leftover stock · Zero print overages'}
              </span>
            </div>
          </div>
        </div>
      );
    }

    if (currentKey === 'gates') {
      const selectedOption = stepCopy.options.find((o) => o.id === selectedValue);
      return (
        <div className="space-y-4">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="rounded-xl border border-rose-500/25 bg-[#151015] p-5 sm:p-6 space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-rose-400">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{copy.labels.painPoint}</span>
            </div>
            <h3 className="text-lg font-bold text-white">{stepCopy.pain.headline}</h3>
            <p className="text-sm text-slate-300 leading-relaxed">{stepCopy.pain.body}</p>
          </div>

          <div className="rounded-xl border border-amber-500/30 bg-[#14131B] p-5 sm:p-6 space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-amber-400">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span>{copy.labels.solution}</span>
            </div>
            <h3 className="text-lg font-bold text-white">
              {interpolate(stepCopy.solution.headline, {
                gates: selectedOption ? selectedOption.label : selectedValue,
              })}
            </h3>
            <p className="text-sm text-slate-300 leading-relaxed">{stepCopy.solution.body}</p>
          </div>
        </div>

          {/* Honest requirement: organizer provides gate connectivity */}
          <div className="rounded-xl border border-white/15 bg-white/[0.03] p-5 flex items-start gap-3">
            <Wifi className="w-5 h-5 text-slate-300 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <h4 className="text-sm font-bold text-white">{stepCopy.requirement.title}</h4>
              <p className="text-sm text-slate-400 leading-relaxed">{stepCopy.requirement.body}</p>
            </div>
          </div>
        </div>
      );
    }

    if (currentKey === 'leadTime') {
      return (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="rounded-xl border border-rose-500/25 bg-[#151015] p-5 sm:p-6 space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-rose-400">
              <Printer className="w-4 h-4 shrink-0" />
              <span>{copy.labels.painPoint}</span>
            </div>
            <h3 className="text-lg font-bold text-white">{stepCopy.pain.headline}</h3>
            <p className="text-sm text-slate-300 leading-relaxed">{stepCopy.pain.body}</p>
          </div>

          <div className="rounded-xl border border-amber-500/30 bg-[#14131B] p-5 sm:p-6 space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-amber-400">
              <Sparkles className="w-4 h-4 shrink-0" />
              <span>{copy.labels.solution}</span>
            </div>
            <h3 className="text-lg font-bold text-white">{stepCopy.solution.headline}</h3>
            <p className="text-sm text-slate-300 leading-relaxed">{stepCopy.solution.body}</p>
          </div>
        </div>
      );
    }

    if (currentKey === 'data') {
      return (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="rounded-xl border border-rose-500/25 bg-[#151015] p-5 sm:p-6 space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-rose-400">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{copy.labels.painPoint}</span>
            </div>
            <h3 className="text-lg font-bold text-white">{stepCopy.pain.headline}</h3>
            <p className="text-sm text-slate-300 leading-relaxed">{stepCopy.pain.body}</p>
          </div>

          <div className="rounded-xl border border-amber-500/30 bg-[#14131B] p-5 sm:p-6 space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-amber-400">
              <Database className="w-4 h-4 shrink-0" />
              <span>{copy.labels.solution}</span>
            </div>
            <h3 className="text-lg font-bold text-white">{stepCopy.solution.headline}</h3>
            <p className="text-sm text-slate-300 leading-relaxed">{stepCopy.solution.body}</p>
          </div>
        </div>
      );
    }

    return null;
  };

  return (
    <div className="space-y-8">
      {/* Question Header */}
      <div className="space-y-2">
        <div className="text-xs font-semibold uppercase tracking-wider text-amber-400">
          {stepCopy.title}
        </div>
        <h2 className="text-2xl sm:text-3xl font-bold text-white tracking-tight">
          {stepCopy.question}
        </h2>
        {stepCopy.subtitle && (
          <p className="text-sm sm:text-base text-slate-400 max-w-2xl leading-relaxed">
            {stepCopy.subtitle}
          </p>
        )}
      </div>

      {/* Step 5 vs Steps 1-4 */}
      {currentKey === 'preview' ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
          <div className="lg:col-span-6">
            <WalletPassMockup copy={stepCopy} />
          </div>
          <div className="lg:col-span-6 space-y-4">
            <div className="rounded-2xl border border-amber-500/30 bg-[#14131B] p-6 space-y-3">
              <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-amber-400 bg-amber-500/10 border border-amber-500/20 px-3 py-1 rounded-full">
                <Tag className="w-3.5 h-3.5" />
                <span>
                  {lang === 'ar' ? 'عائد الرعاية المباشر' : 'Sponsor Monetization'}
                </span>
              </div>
              <h3 className="text-xl font-bold text-white">
                {stepCopy.sponsorCalloutTitle}
              </h3>
              <p className="text-sm text-slate-300 leading-relaxed">
                {stepCopy.sponsorCalloutBody}
              </p>
            </div>
          </div>
        </div>
      ) : (
        <>
          {/* Option Cards */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
            {stepCopy.options.map((opt) => {
              const isSelected = selectedValue === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onSelectAnswer(currentKey, opt.id)}
                  className={`text-start rounded-xl border p-5 transition-all duration-150 focus:outline-none focus:ring-2 focus:ring-amber-500/60 ${
                    isSelected
                      ? 'border-amber-500 bg-amber-500/10 shadow-lg shadow-amber-500/5'
                      : 'border-white/10 bg-[#111119] hover:border-white/25 hover:bg-[#171722]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2 mb-2">
                    <span className="text-base font-bold text-white leading-snug">
                      {opt.label}
                    </span>
                    <span
                      className={`mt-0.5 w-4 h-4 rounded-full border shrink-0 flex items-center justify-center ${
                        isSelected
                          ? 'border-amber-400 bg-amber-400'
                          : 'border-white/25'
                      }`}
                    >
                      {isSelected && <span className="w-1.5 h-1.5 rounded-full bg-slate-950" />}
                    </span>
                  </div>
                  <div className="text-xs text-slate-400">{opt.meta}</div>
                </button>
              );
            })}
          </div>

          {/* Live Pain Point vs Solution Reveal */}
          {renderReveal()}
        </>
      )}

      {/* Footer Navigation */}
      <div className="flex items-center justify-between pt-4 border-t border-white/10">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-white/5 hover:bg-white/10 px-4 py-2.5 text-sm font-medium text-slate-200 transition-colors"
        >
          <BackArrow className="w-4 h-4" />
          <span>{copy.nav.back}</span>
        </button>

        <button
          type="button"
          onClick={onNext}
          disabled={!canProceed}
          className={`inline-flex items-center gap-2 rounded-lg px-5 py-2.5 text-sm font-semibold transition-all ${
            canProceed
              ? 'bg-amber-500 hover:bg-amber-400 text-slate-950 shadow-lg shadow-amber-500/15'
              : 'bg-white/10 text-slate-500 cursor-not-allowed'
          }`}
        >
          <span>{stepIndex === 4 ? copy.nav.viewProposal : copy.nav.next}</span>
          <NextArrow className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
