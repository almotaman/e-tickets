import React from 'react';
import { ArrowRight, Globe, Sparkles } from 'lucide-react';
import { translations } from '../data/translations';

export default function LanguageSelector({ onSelect }) {
  const en = translations.en.langSelector;
  const ar = translations.ar.langSelector;

  return (
    <div className="min-h-screen bg-[#0A0A0F] text-slate-100 flex flex-col justify-between px-4 py-10 sm:px-6 lg:px-8 relative overflow-hidden">
      {/* Subtle architectural amber light */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-40 left-1/2 -translate-x-1/2 h-80 w-[36rem] rounded-full bg-amber-500/10 blur-[120px]"
      />

      <div className="max-w-3xl w-full mx-auto my-auto relative z-10">
        <div className="flex items-center justify-center gap-2 text-xs font-medium uppercase tracking-[0.2em] text-amber-400 mb-6">
          <Sparkles className="w-3.5 h-3.5" />
          <span>{en.eyebrow}</span>
        </div>

        <div className="text-center space-y-4 mb-10">
          <h1 className="text-3xl sm:text-5xl font-bold tracking-tight text-white">
            {en.title}
          </h1>
          <p className="text-xl sm:text-2xl font-arabic font-semibold text-amber-400/95" dir="rtl">
            {ar.title}
          </p>
          <p className="text-sm sm:text-base text-slate-400 max-w-xl mx-auto leading-relaxed">
            {en.subtitle}
          </p>
        </div>

        <div className="rounded-2xl border border-white/10 bg-[#111119]/90 backdrop-blur-md p-6 sm:p-8 shadow-2xl">
          <div className="flex items-center justify-center gap-2 text-xs font-medium text-slate-400 mb-6">
            <Globe className="w-4 h-4 text-amber-400" />
            <span>{en.choosePrompt}</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {/* Arabic Option */}
            <button
              type="button"
              onClick={() => onSelect('ar')}
              dir="rtl"
              className="group text-right rounded-xl border border-white/10 bg-[#181824]/70 hover:bg-[#1E1E2D] hover:border-amber-500/50 p-6 transition-all duration-200 focus:outline-none focus:ring-2 focus:ring-amber-500/60"
            >
              <div className="flex items-center justify-between mb-3">
                <span className="text-xs font-arabic font-semibold tracking-wide text-amber-400 bg-amber-500/10 border border-amber-500/20 px-2.5 py-1 rounded-md">
                  RTL · العربية
                </span>
                <ArrowRight className="w-4 h-4 text-slate-500 group-hover:text-amber-400 rotate-180 transition-colors" />
              </div>
              <div className="text-2xl font-arabic font-bold text-white mb-1">
                {en.arLabel}
              </div>
              <div className="text-sm font-arabic text-slate-400">
                {en.arSub}
              </div>
            </button>

            {/* English Option */}
            <button
              type="button"
              onClick={() => onSelect('en')}
              dir="ltr"
              className="group text-left rounded-xl border border-white/10 bg-[#181824]/70 hover:bg-[#1E1E2D] hover:border-amber-500/50 p-6 transition-all duration-200 focus:outline-none focus:ring-2 focus:ring-amber-500/60"
            >
              <div className="flex items-center justify-between mb-3">
                <span className="text-xs font-semibold tracking-wide text-amber-400 bg-amber-500/10 border border-amber-500/20 px-2.5 py-1 rounded-md">
                  LTR · EN
                </span>
                <ArrowRight className="w-4 h-4 text-slate-500 group-hover:text-amber-400 transition-colors" />
              </div>
              <div className="text-2xl font-bold text-white mb-1">
                {en.enLabel}
              </div>
              <div className="text-sm text-slate-400">
                {en.enSub}
              </div>
            </button>
          </div>
        </div>
      </div>

      <footer className="text-center text-xs text-slate-500 mt-8 relative z-10">
        Apple Wallet &amp; Google Wallet Event Pass Architecture · Khartoum Lights Bazaar
      </footer>
    </div>
  );
}
