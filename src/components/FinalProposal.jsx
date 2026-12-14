import React from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Clock,
  FileCheck2,
  MessageCircle,
  RotateCcw,
  Wifi,
} from 'lucide-react';
import { buildWhatsAppUrl, CROWD_TIERS, formatEgp, PACKAGES } from '../data/pricing';
import { interpolate } from '../data/translations';

export default function FinalProposal({
  answers,
  onBack,
  onRestart,
  onOpenCitations,
  copy,
  lang,
}) {
  const isRtl = lang === 'ar';
  const BackArrow = isRtl ? ArrowRight : ArrowLeft;
  const p = copy.proposal;

  const crowdId = answers.crowd || '10k';
  const gateId = answers.gates || '3-4';
  const tier = CROWD_TIERS[crowdId];
  const recommendedPkgId = tier.digitalPackageId;

  const crowdLabel =
    copy.steps.crowd.options.find((o) => o.id === crowdId)?.label || crowdId;
  const gateLabel =
    copy.steps.gates.options.find((o) => o.id === gateId)?.label || gateId;

  const whatsappUrl = buildWhatsAppUrl({
    lang,
    crowdId,
    gateId,
    packageId: recommendedPkgId,
  });

  // Display Growth (2k) and Mega (10k), plus Standard (5k) if 5k was chosen or show all 3 cleanly
  const packageOrder = ['growth', 'standard', 'mega'];

  return (
    <div className="space-y-10">
      {/* Header */}
      <div className="space-y-2">
        <div className="text-xs font-semibold uppercase tracking-wider text-amber-400">
          {p.eyebrow}
        </div>
        <h2 className="text-2xl sm:text-4xl font-bold text-white tracking-tight">
          {p.title}
        </h2>
        <p className="text-sm sm:text-base text-slate-400">
          {interpolate(p.subtitle, { crowd: crowdLabel, gates: gateLabel })}
        </p>
      </div>

      {/* 1. Tailored Cost & Savings Comparison Table */}
      <section className="rounded-2xl border border-white/10 bg-[#111119] overflow-hidden">
        <div className="px-5 py-4 border-b border-white/10 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-base font-bold text-white">{p.comparisonTitle}</h3>
          <span className="text-xs font-medium text-amber-300 bg-amber-500/10 border border-amber-500/20 px-2.5 py-1 rounded-md">
            {crowdLabel}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm text-start">
            <thead>
              <tr className="border-b border-white/10 text-xs uppercase tracking-wider text-slate-400 bg-white/[0.02]">
                <th className="py-3.5 px-5 font-semibold text-start">{p.tableHeaders.option}</th>
                <th className="py-3.5 px-5 font-semibold text-start">{p.tableHeaders.unitCost}</th>
                <th className="py-3.5 px-5 font-semibold text-start">{p.tableHeaders.totalCost}</th>
                <th className="py-3.5 px-5 font-semibold text-start">{p.tableHeaders.savings}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              <tr>
                <td className="py-4 px-5 font-medium text-slate-200">{p.tableRows.plastic}</td>
                <td className="py-4 px-5 text-slate-400 tabular-nums">{p.unitLabels.plastic}</td>
                <td className="py-4 px-5 font-semibold text-rose-300 tabular-nums">
                  {formatEgp(tier.customPlasticEgp, lang)}
                </td>
                <td className="py-4 px-5 text-slate-500">—</td>
              </tr>
              <tr>
                <td className="py-4 px-5 font-medium text-slate-200">{p.tableRows.customTyvek}</td>
                <td className="py-4 px-5 text-slate-400 tabular-nums">{p.unitLabels.customTyvek}</td>
                <td className="py-4 px-5 font-semibold text-slate-200 tabular-nums">
                  {tier.customTyvekLabel[lang]}
                </td>
                <td className="py-4 px-5 text-slate-500">—</td>
              </tr>
              <tr>
                <td className="py-4 px-5 font-medium text-slate-200">{p.tableRows.plainTyvek}</td>
                <td className="py-4 px-5 text-slate-400 tabular-nums">{p.unitLabels.plainTyvek}</td>
                <td className="py-4 px-5 font-semibold text-slate-200 tabular-nums">
                  {tier.plainTyvekLabel[lang]}
                </td>
                <td className="py-4 px-5 text-slate-500">—</td>
              </tr>
              <tr className="bg-amber-500/10">
                <td className="py-4 px-5 font-bold text-white">{p.tableRows.digital}</td>
                <td className="py-4 px-5 text-amber-200">{p.unitLabels.digital}</td>
                <td className="py-4 px-5 font-bold text-amber-400 tabular-nums">
                  {formatEgp(tier.digitalPriceEgp, lang)}
                </td>
                <td className="py-4 px-5 font-bold text-emerald-300 tabular-nums">
                  {lang === 'ar'
                    ? `توفير ${formatEgp(tier.savingsVsPlasticEgp, lang)}`
                    : `Save ${formatEgp(tier.savingsVsPlasticEgp, lang)}`}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      {/* 2. Turnkey Packages */}
      <section className="space-y-4">
        <h3 className="text-lg font-bold text-white">{p.packagesTitle}</h3>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {packageOrder.map((pkgId) => {
            const pkg = PACKAGES[pkgId];
            const pkgCopy = p.packages[pkgId];
            const isRecommended = pkgId === recommendedPkgId;
            return (
              <div
                key={pkgId}
                className={`rounded-2xl border p-6 flex flex-col justify-between space-y-5 ${
                  isRecommended
                    ? 'border-amber-500/60 bg-[#15131E] shadow-xl shadow-amber-500/5'
                    : 'border-white/10 bg-[#111119]'
                }`}
              >
                <div className="space-y-3">
                  {isRecommended && (
                    <span className="inline-block text-[11px] font-bold uppercase tracking-wider text-slate-950 bg-amber-400 px-2.5 py-0.5 rounded-md">
                      {p.recommendedBadge}
                    </span>
                  )}
                  <div>
                    <h4 className="text-lg font-bold text-white">{pkgCopy.name}</h4>
                    <p className="text-xs text-slate-400 mt-0.5">{pkgCopy.cap}</p>
                  </div>
                  <div className="text-2xl font-extrabold text-amber-400 tabular-nums">
                    {formatEgp(pkg.priceEgp, lang)}
                  </div>
                  <ul className="space-y-2.5 pt-2 border-t border-white/10">
                    {pkgCopy.features.map((feat, i) => (
                      <li key={i} className="flex items-start gap-2 text-xs sm:text-sm text-slate-300">
                        <Check className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                        <span>{feat}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            );
          })}
        </div>
        <p className="text-xs text-slate-400">{p.packagesNote}</p>
      </section>

      {/* What the organizer provides */}
      <section className="rounded-2xl border border-white/10 bg-[#111119] p-6 space-y-4">
        <div className="flex items-center gap-2">
          <Wifi className="w-4 h-4 text-slate-300" />
          <h3 className="text-base font-bold text-white">{p.requirementsTitle}</h3>
        </div>
        <ul className="space-y-2.5">
          {p.requirements.map((item, i) => (
            <li key={i} className="flex items-start gap-2.5 text-sm text-slate-300">
              <span className="mt-2 w-1.5 h-1.5 rounded-full bg-slate-400 shrink-0" />
              <span>{item}</span>
            </li>
          ))}
        </ul>
      </section>

      {/* 3. 48-Hour Launch Timeline */}
      <section className="rounded-2xl border border-white/10 bg-[#111119] p-6 space-y-5">
        <div className="flex items-center gap-2">
          <Clock className="w-4 h-4 text-amber-400" />
          <h3 className="text-base font-bold text-white">{p.timelineTitle}</h3>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {p.timeline.map((item, idx) => (
            <div
              key={idx}
              className="rounded-xl border border-white/10 bg-[#161622] p-4 space-y-2"
            >
              <span className="text-[11px] font-bold uppercase tracking-wider text-amber-400">
                {item.phase}
              </span>
              <h4 className="text-sm font-bold text-white">{item.title}</h4>
              <p className="text-xs text-slate-400 leading-relaxed">{item.desc}</p>
            </div>
          ))}
        </div>
      </section>

      {/* 4. Citations Drawer Trigger + WhatsApp CTA */}
      <section className="rounded-2xl border border-amber-500/30 bg-gradient-to-br from-[#16141E] to-[#101018] p-6 sm:p-8 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
        <div className="space-y-2 max-w-xl">
          <h3 className="text-xl sm:text-2xl font-bold text-white">{p.ctaTitle}</h3>
          <p className="text-sm text-slate-300 leading-relaxed">{p.ctaSubtitle}</p>
          <button
            type="button"
            onClick={onOpenCitations}
            className="inline-flex items-center gap-1.5 pt-1 text-xs font-medium text-amber-400 hover:text-amber-300 underline underline-offset-4"
          >
            <FileCheck2 className="w-3.5 h-3.5" />
            <span>{p.citationsBtn}</span>
          </button>
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 shrink-0">
          <a
            href={whatsappUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold px-6 py-3.5 text-sm shadow-lg shadow-amber-500/20 transition-all"
          >
            <MessageCircle className="w-4 h-4" />
            <span>{p.ctaButton}</span>
          </a>
        </div>
      </section>

      {/* Bottom Controls */}
      <div className="flex items-center justify-between pt-4 border-t border-white/10">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-white/5 hover:bg-white/10 px-4 py-2 text-sm font-medium text-slate-200 transition-colors"
        >
          <BackArrow className="w-4 h-4" />
          <span>{copy.nav.back}</span>
        </button>

        <button
          type="button"
          onClick={onRestart}
          className="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-white/5 hover:bg-white/10 px-4 py-2 text-sm font-medium text-slate-300 transition-colors"
        >
          <RotateCcw className="w-4 h-4" />
          <span>{copy.nav.restart}</span>
        </button>
      </div>
    </div>
  );
}
