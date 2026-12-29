import { ArrowUpRight, Bot, Check, Copy } from 'lucide-react';
import { useState } from 'react';
import { ConnectedStepRail, triggerParticleBurst } from './MotionPrimitives.tsx';
import { buildAiConnectTargets, type AiProviderId } from '../../shared/aiConnect.ts';

function ClaudeLogo() {
  return (
    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-[#D97757]/15 text-[#D97757]">
      <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" aria-hidden="true">
        <g stroke="currentColor" strokeWidth="2.1" strokeLinecap="round">
          <line x1="12" y1="2.5" x2="12" y2="7.2" />
          <line x1="12" y1="16.8" x2="12" y2="21.5" />
          <line x1="2.5" y1="12" x2="7.2" y2="12" />
          <line x1="16.8" y1="12" x2="21.5" y2="12" />
          <line x1="5.3" y1="5.3" x2="8.6" y2="8.6" />
          <line x1="15.4" y1="15.4" x2="18.7" y2="18.7" />
          <line x1="18.7" y1="5.3" x2="15.4" y2="8.6" />
          <line x1="8.6" y1="15.4" x2="5.3" y2="18.7" />
        </g>
        <circle cx="12" cy="12" r="2.2" fill="currentColor" />
      </svg>
    </span>
  );
}

function ChatGptLogo() {
  return (
    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-[#10A37F]/15 text-[#10A37F]">
      <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" aria-hidden="true">
        <path
          d="M12 2.8a4.3 4.3 0 0 1 3.9 2.5 4.3 4.3 0 0 1 4.4 5.7 4.3 4.3 0 0 1-1.6 6.8 4.3 4.3 0 0 1-6.7 3.4 4.3 4.3 0 0 1-6.7-3.4A4.3 4.3 0 0 1 3.7 11a4.3 4.3 0 0 1 4.4-5.7A4.3 4.3 0 0 1 12 2.8Z"
          stroke="currentColor"
          strokeWidth="1.75"
        />
        <polygon points="12,8.4 15.1,10.2 15.1,13.8 12,15.6 8.9,13.8 8.9,10.2" stroke="currentColor" strokeWidth="1.6" />
      </svg>
    </span>
  );
}

function GeminiLogo() {
  return (
    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-sky-500/15">
      <svg viewBox="0 0 24 24" className="h-5 w-5" aria-hidden="true">
        <defs>
          <linearGradient id="zahyaGeminiGrad" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#4285F4" />
            <stop offset="55%" stopColor="#9B72CB" />
            <stop offset="100%" stopColor="#D96570" />
          </linearGradient>
        </defs>
        <path
          fill="url(#zahyaGeminiGrad)"
          d="M12 2C12 7.52 16.48 12 22 12C16.48 12 12 16.48 12 22C12 16.48 7.52 12 2 12C7.52 12 12 7.52 12 2Z"
        />
      </svg>
    </span>
  );
}

function renderBrandLogo(id: AiProviderId) {
  if (id === 'claude') return <ClaudeLogo />;
  if (id === 'chatgpt') return <ChatGptLogo />;
  return <GeminiLogo />;
}

export function AiConnectPanel({
  storeName,
  mcpUrl,
}: {
  storeName: string;
  mcpUrl: string;
}) {
  const [selectedAi, setSelectedAi] = useState<AiProviderId>('claude');
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedPrompt, setCopiedPrompt] = useState<string | null>(null);
  const [openedApp, setOpenedApp] = useState(false);

  const activeStepIdx = copiedPrompt ? 2 : openedApp ? 1 : copiedLink ? 1 : 0;

  const targets = buildAiConnectTargets(mcpUrl, storeName);
  const current = targets.find((t) => t.id === selectedAi) ?? targets[0];

  function copyText(text: string, onDone: () => void) {
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).catch(() => {});
    }
    onDone();
  }

  function handleCopyLink() {
    copyText(mcpUrl, () => {
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    });
  }

  return (
    <section id="connect-ai" className="rounded-2xl border border-stone-200 bg-white p-5 sm:p-6 space-y-5">
      <div className="flex items-center gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-stone-100 text-ink">
          <Bot size={18} />
        </span>
        <h2 className="font-display text-2xl font-medium">Connect AI</h2>
      </div>

      <div className="grid gap-2.5 sm:grid-cols-3" role="tablist" aria-label="Choose AI assistant">
        {targets.map((target) => {
          const active = target.id === current.id;
          return (
            <button
              key={target.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setSelectedAi(target.id)}
              className={`flex items-center gap-3 rounded-2xl border p-3.5 text-left transition ${
                active
                  ? 'border-ink bg-ink text-white shadow-sm'
                  : 'border-stone-200 bg-stone-50/70 text-ink hover:border-stone-400 hover:bg-white'
              }`}
            >
              {renderBrandLogo(target.id)}
              <div className="min-w-0">
                <p className="font-display text-base font-medium leading-tight">{target.name}</p>
                <p className={`mt-0.5 truncate text-[11px] ${active ? 'text-stone-300' : 'text-stone-500'}`}>
                  {target.tagline}
                </p>
              </div>
            </button>
          );
        })}
      </div>

      <div className="space-y-3 rounded-2xl border border-stone-200 bg-stone-50/60 p-4 sm:p-5">
        <ConnectedStepRail
          activeIndex={activeStepIdx}
          steps={[
            { label: 'Copy link' },
            { label: `Open ${current.name}` },
            { label: 'Try prompt' },
          ]}
          className="pb-1"
        />
        {/* Step 1 */}
        <div className="flex flex-col gap-3 rounded-xl border border-stone-200 bg-white p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3 min-w-0">
            <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-ink text-xs font-bold text-white">
              1
            </span>
            <div className="min-w-0 space-y-1">
              <p className="text-sm font-semibold text-ink">{current.steps[0].title}</p>
              <p className="text-xs text-stone-600">{current.steps[0].detail}</p>
              <p className="truncate rounded-lg bg-stone-100 px-2.5 py-1.5 font-mono text-[11px] text-stone-700">
                {mcpUrl}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={(e) => {
              triggerParticleBurst(e.currentTarget, { color: '#10b981' });
              handleCopyLink();
            }}
            className={`inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl px-4 py-2.5 text-xs font-semibold transition ${
              copiedLink
                ? 'bg-emerald-600 text-white'
                : 'border border-stone-300 bg-white text-ink hover:bg-stone-100'
            }`}
          >
            {copiedLink ? <Check size={14} /> : <Copy size={14} />}
            {copiedLink ? 'Copied!' : 'Copy Link'}
          </button>
        </div>

        {/* Step 2 */}
        <div className="flex flex-col gap-3 rounded-xl border border-stone-200 bg-white p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-ink text-xs font-bold text-white">
              2
            </span>
            <div className="space-y-1">
              <p className="text-sm font-semibold text-ink">{current.steps[1].title}</p>
              <p className="text-xs leading-5 text-stone-600">{current.steps[1].detail}</p>
            </div>
          </div>
          <a
            href={current.href}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => {
              setOpenedApp(true);
              handleCopyLink();
            }}
            className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-ink px-4 py-2.5 text-xs font-semibold text-white hover:bg-stone-800"
          >
            {current.openButtonLabel} <ArrowUpRight size={14} />
          </a>
        </div>

        {/* Step 3 */}
        <div className="flex items-start gap-3 rounded-xl border border-stone-200 bg-white p-4">
          <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-ink text-xs font-bold text-white">
            3
          </span>
          <div className="min-w-0 flex-1 space-y-2">
            <p className="text-sm font-semibold text-ink">{current.steps[2].title}</p>
            <p className="text-xs leading-5 text-stone-600">{current.steps[2].detail}</p>
            <div className="flex flex-wrap gap-2 pt-0.5">
              {current.samplePrompts.map((prompt) => {
                const isCopied = copiedPrompt === prompt;
                return (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() =>
                      copyText(prompt, () => {
                        setCopiedPrompt(prompt);
                        setTimeout(() => setCopiedPrompt(null), 1800);
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-full border border-stone-200 bg-stone-50 px-3 py-1.5 text-[11px] font-medium text-stone-700 hover:border-stone-400 hover:bg-white"
                  >
                    {isCopied ? <Check size={12} className="text-emerald-600" /> : <Copy size={12} />}
                    <span>&ldquo;{prompt}&rdquo;</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
