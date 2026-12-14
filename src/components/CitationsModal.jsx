import React from 'react';
import { ExternalLink, FileCheck2, X } from 'lucide-react';
import { CITATIONS } from '../data/pricing';

export default function CitationsModal({ isOpen, onClose, copy, lang }) {
  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="citations-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl rounded-2xl border border-white/10 bg-[#111119] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 p-5 sm:p-6 border-b border-white/10">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 rounded-lg bg-amber-500/10 border border-amber-500/20 p-2 text-amber-400">
              <FileCheck2 className="w-5 h-5" />
            </div>
            <div>
              <h3 id="citations-title" className="text-lg font-bold text-white">
                {copy.title}
              </h3>
              <p className="text-xs sm:text-sm text-slate-400 mt-1">{copy.subtitle}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={copy.close}
            className="rounded-lg p-1.5 text-slate-400 hover:text-white hover:bg-white/5 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="max-h-[65vh] overflow-y-auto divide-y divide-white/5 p-5 sm:p-6 space-y-3">
          {CITATIONS.map((item) => (
            <div
              key={item.id}
              className="pt-3 first:pt-0 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div className="space-y-1">
                <div className="text-sm font-semibold text-white">{item.name}</div>
                <div className="text-xs text-slate-400 leading-relaxed">
                  {item.benchmark[lang]}
                </div>
              </div>
              <a
                href={item.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 self-start sm:self-center shrink-0 rounded-lg border border-white/10 bg-white/5 hover:border-amber-500/40 hover:bg-amber-500/10 px-3 py-1.5 text-xs font-medium text-amber-400 transition-colors"
              >
                <span>{copy.visit}</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            </div>
          ))}
        </div>

        <div className="px-5 py-4 border-t border-white/10 bg-[#0D0D14] flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-white/10 bg-white/5 hover:bg-white/10 px-4 py-2 text-xs font-semibold text-white transition-colors"
          >
            {copy.close}
          </button>
        </div>
      </div>
    </div>
  );
}
