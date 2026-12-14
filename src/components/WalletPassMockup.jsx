import React, { useState } from 'react';
import { Calendar, ExternalLink, MapPin, QrCode, RotateCw, Sparkles, Tag } from 'lucide-react';

function StaticPassQr() {
  // Crisp deterministic QR-style matrix SVG for realistic Apple/Google Wallet preview
  const cells = [
    1,1,1,1,1,1,1,0,1,0,1,1,1,1,1,1,1,
    1,0,0,0,0,0,1,0,0,1,1,0,0,0,0,0,1,
    1,0,1,1,1,0,1,0,1,0,1,0,1,1,1,0,1,
    1,0,1,1,1,0,1,0,1,1,1,0,1,1,1,0,1,
    1,0,1,1,1,0,1,0,0,1,1,0,1,1,1,0,1,
    1,0,0,0,0,0,1,0,1,0,1,0,0,0,0,0,1,
    1,1,1,1,1,1,1,0,1,0,1,1,1,1,1,1,1,
    0,0,0,0,0,0,0,0,1,1,0,0,0,0,0,0,0,
    1,1,0,1,1,0,1,1,0,1,1,0,1,0,1,1,0,
    0,1,1,0,0,1,0,1,1,0,0,1,0,1,0,0,1,
    1,1,1,1,1,1,1,0,0,1,1,0,1,1,1,0,1,
    1,0,0,0,0,0,1,0,1,0,0,1,0,0,1,1,0,
    1,0,1,1,1,0,1,0,1,1,1,0,1,1,0,1,1,
    1,0,1,1,1,0,1,0,0,0,1,1,0,0,1,0,0,
    1,0,1,1,1,0,1,0,1,1,0,1,1,1,0,1,1,
    1,0,0,0,0,0,1,0,0,1,0,0,1,0,1,0,1,
    1,1,1,1,1,1,1,0,1,0,1,1,0,1,1,1,1,
  ];
  const size = 17;

  return (
    <svg
      viewBox={`0 0 ${size} ${size}`}
      className="w-28 h-28 text-slate-950"
      aria-label="Digital Pass QR Code"
    >
      {cells.map((filled, idx) => {
        if (!filled) return null;
        const x = idx % size;
        const y = Math.floor(idx / size);
        return <rect key={idx} x={x} y={y} width={1} height={1} fill="currentColor" />;
      })}
    </svg>
  );
}

export default function WalletPassMockup({ copy }) {
  const [isBack, setIsBack] = useState(false);
  const [tier, setTier] = useState('general'); // 'general' | 'vip'
  const p = copy.passData;

  return (
    <div className="flex flex-col items-center">
      {/* Controls above pass */}
      <div className="flex flex-wrap items-center justify-center gap-2 mb-5">
        <div className="inline-flex rounded-lg border border-white/10 bg-[#111119] p-1">
          <button
            type="button"
            onClick={() => setIsBack(false)}
            className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
              !isBack
                ? 'bg-amber-500 text-slate-950 font-semibold'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            {copy.frontBtn}
          </button>
          <button
            type="button"
            onClick={() => setIsBack(true)}
            className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
              isBack
                ? 'bg-amber-500 text-slate-950 font-semibold'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            {copy.backBtn}
          </button>
        </div>

        <div className="inline-flex rounded-lg border border-white/10 bg-[#111119] p-1">
          <button
            type="button"
            onClick={() => setTier('general')}
            className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
              tier === 'general'
                ? 'bg-white/15 text-white'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            {copy.tierGeneral}
          </button>
          <button
            type="button"
            onClick={() => setTier('vip')}
            className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
              tier === 'vip'
                ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            {copy.tierVip}
          </button>
        </div>
      </div>

      {/* Interactive Wallet Pass Card */}
      <button
        type="button"
        onClick={() => setIsBack((prev) => !prev)}
        className="group w-full max-w-[340px] text-start focus:outline-none"
        aria-label={copy.flipHint}
      >
        <div
          className={`relative rounded-[22px] border transition-all duration-300 overflow-hidden shadow-2xl ${
            tier === 'vip'
              ? 'border-amber-400/50 bg-gradient-to-b from-[#1F1A12] via-[#14131A] to-[#0E0E14]'
              : 'border-white/15 bg-gradient-to-b from-[#171723] via-[#12121A] to-[#0D0D13]'
          }`}
        >
          {/* Wallet top bar */}
          <div className="flex items-center justify-between px-5 pt-4 pb-3 border-b border-white/10">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400">
                <Sparkles className="w-4 h-4" />
              </div>
              <div>
                <div className="text-xs font-bold tracking-wider text-white">
                  {p.eventTitle}
                </div>
                <div className="text-[11px] text-slate-400">{p.edition}</div>
              </div>
            </div>
            <span
              className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full border ${
                tier === 'vip'
                  ? 'bg-amber-500/20 text-amber-300 border-amber-400/40'
                  : 'bg-white/10 text-slate-200 border-white/15'
              }`}
            >
              {tier === 'vip' ? copy.tierVip : copy.tierGeneral}
            </span>
          </div>

          {!isBack ? (
            /* FRONT OF PASS */
            <div className="p-5 space-y-5">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    {p.dateLabel}
                  </div>
                  <div className="text-xs font-semibold text-white mt-0.5">{p.dateValue}</div>
                </div>
                <div>
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    {p.gateLabel}
                  </div>
                  <div className="text-xs font-semibold text-amber-300 mt-0.5">{p.gateValue}</div>
                </div>
              </div>

              <div className="border-t border-white/10 pt-4 flex items-center justify-between">
                <div>
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    {p.guestLabel}
                  </div>
                  <div className="text-sm font-bold text-white mt-0.5">{p.guestValue}</div>
                </div>
                <div className="text-[10px] font-mono text-slate-400">KL-2026-8841</div>
              </div>

              {/* QR Container */}
              <div className="flex flex-col items-center justify-center pt-1 pb-2">
                <div className="rounded-xl bg-white p-3 shadow-inner">
                  <StaticPassQr />
                </div>
                <div className="mt-3 flex items-center gap-1.5 text-[11px] text-slate-400 group-hover:text-amber-400 transition-colors">
                  <RotateCw className="w-3 h-3" />
                  <span>{copy.flipHint}</span>
                </div>
              </div>
            </div>
          ) : (
            /* BACK OF PASS */
            <div className="p-5 space-y-4">
              <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3.5 space-y-1.5">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-amber-400">
                  <Calendar className="w-3.5 h-3.5" />
                  <span>{p.backScheduleTitle}</span>
                </div>
                <p className="text-xs text-slate-300 leading-relaxed">{p.backScheduleText}</p>
              </div>

              <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3.5 space-y-1.5">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-200">
                  <MapPin className="w-3.5 h-3.5 text-amber-400" />
                  <span>{p.backMapTitle}</span>
                </div>
                <div className="inline-flex items-center gap-1 text-xs text-amber-400 underline underline-offset-4">
                  <span>{p.backMapLink}</span>
                  <ExternalLink className="w-3 h-3" />
                </div>
              </div>

              {/* Headline Sponsor Slot */}
              <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-3.5 space-y-1">
                <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-amber-300">
                  <Tag className="w-3 h-3" />
                  <span>{p.sponsorLabel}</span>
                </div>
                <div className="text-sm font-bold text-white">{p.sponsorTitle}</div>
                <div className="text-xs font-mono text-amber-200">{p.sponsorCode}</div>
              </div>

              <div className="flex items-center justify-center gap-1.5 pt-1 text-[11px] text-slate-400 group-hover:text-amber-400 transition-colors">
                <QrCode className="w-3 h-3" />
                <span>{copy.flipHint}</span>
              </div>
            </div>
          )}
        </div>
      </button>
    </div>
  );
}
