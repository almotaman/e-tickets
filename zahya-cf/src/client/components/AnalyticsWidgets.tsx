import { RefreshCw } from 'lucide-react';
import { formatCurrency } from '../../shared/pricing.ts';
import type { AnalyticsRange } from '../../shared/analytics.ts';
import type {
  AnalyticsClickStat,
  AnalyticsExitStat,
  AnalyticsFunnelStep,
  AnalyticsSessionSummary,
  AnalyticsSourceStat,
} from '../../shared/types.ts';

export const ANALYTICS_RANGE_OPTIONS: Array<{ id: AnalyticsRange; label: string }> = [
  { id: 'today', label: 'Today' },
  { id: '7d', label: '7 Days' },
  { id: '30d', label: '30 Days' },
  { id: 'all', label: 'All Time' },
];

export function formatRevenueSummary(map: Record<string, number>): string {
  const entries = Object.entries(map).filter(([, v]) => v > 0);
  if (entries.length === 0) return '0 EGP';
  return entries.map(([ccy, amt]) => formatCurrency(amt, ccy)).join(' · ');
}

export function formatDurationCompact(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem > 0 ? `${min}m ${rem}s` : `${min}m`;
}

export function formatDeviceLabel(dev: string): string {
  if (dev === 'ig_webview') return 'Instagram In-App Browser';
  if (dev === 'mobile') return 'Mobile Browser';
  if (dev === 'desktop') return 'Desktop Browser';
  return dev || 'Unknown';
}

export function AnalyticsRangeBar({
  range,
  onChangeRange,
  loading,
  onRefresh,
  extra,
}: {
  range: AnalyticsRange;
  onChangeRange: (next: AnalyticsRange) => void;
  loading: boolean;
  onRefresh: () => void;
  extra?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="inline-flex flex-wrap rounded-xl border border-stone-200 bg-white p-1">
        {ANALYTICS_RANGE_OPTIONS.map((opt) => (
          <button
            key={opt.id}
            type="button"
            onClick={() => onChangeRange(opt.id)}
            className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              range === opt.id ? 'bg-ink text-white' : 'text-stone-600 hover:text-ink'
            }`}
          >
            {opt.label}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {extra}
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs font-semibold text-ink hover:bg-stone-50 disabled:opacity-60"
        >
          <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
          Refresh
        </button>
      </div>
    </div>
  );
}

export function AnalyticsFunnelCard({
  title,
  subtitle,
  steps,
}: {
  title: string;
  subtitle: string;
  steps: AnalyticsFunnelStep[];
}) {
  return (
    <section className="rounded-2xl border border-stone-200 bg-white p-5 space-y-4">
      <div>
        <h3 className="text-sm font-semibold text-ink">{title}</h3>
        <p className="mt-0.5 text-xs text-stone-500">{subtitle}</p>
      </div>
      <div className="space-y-3">
        {steps.map((step, idx) => (
          <div key={step.key} className="space-y-1">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-medium text-ink">
                <span className="me-1.5 inline-grid h-5 w-5 place-items-center rounded-full bg-stone-100 text-[10px] font-bold text-stone-700">
                  {idx + 1}
                </span>
                {step.label}
              </span>
              <div className="flex items-center gap-2 tabular-nums">
                <span className="font-semibold text-ink">{step.count.toLocaleString('en-US')}</span>
                <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[10px] font-semibold text-stone-700">
                  {step.pctOfStart}%
                </span>
                {idx > 0 && step.dropOffFromPrevPct > 0 && (
                  <span className="rounded-full bg-rose-50 px-2 py-0.5 text-[10px] font-semibold text-rose-700">
                    -{step.dropOffFromPrevPct}% left
                  </span>
                )}
              </div>
            </div>
            <div className="h-2.5 w-full overflow-hidden rounded-full bg-stone-100">
              <div
                className="h-full rounded-full bg-ink transition-all duration-300"
                style={{ width: `${Math.max(step.count > 0 ? 4 : 0, step.pctOfStart)}%` }}
              />
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

export function AnalyticsSourcesCard({
  title,
  subtitle,
  sources,
}: {
  title: string;
  subtitle: string;
  sources: AnalyticsSourceStat[];
}) {
  return (
    <section className="rounded-2xl border border-stone-200 bg-white p-5 space-y-4">
      <div>
        <h3 className="text-sm font-semibold text-ink">{title}</h3>
        <p className="mt-0.5 text-xs text-stone-500">{subtitle}</p>
      </div>
      {sources.length === 0 ? (
        <p className="rounded-xl bg-stone-50 p-4 text-xs text-stone-500">
          No traffic sources recorded yet for this date range.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-stone-200 text-[11px] text-stone-500">
                <th className="py-2 pe-3 font-semibold">Source</th>
                <th className="py-2 px-2 text-right font-semibold">Views</th>
                <th className="py-2 px-2 text-right font-semibold">Visitors</th>
                <th className="py-2 px-2 text-right font-semibold">Bookings</th>
                <th className="py-2 px-2 text-right font-semibold">Conv %</th>
                <th className="py-2 ps-2 text-right font-semibold">Revenue</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {sources.map((src) => (
                <tr key={src.sourceChannel} className="hover:bg-stone-50/70">
                  <td className="py-2.5 pe-3 font-medium text-ink">{src.label}</td>
                  <td className="py-2.5 px-2 text-right tabular-nums text-stone-700">{src.views}</td>
                  <td className="py-2.5 px-2 text-right tabular-nums text-stone-700">{src.visitors}</td>
                  <td className="py-2.5 px-2 text-right font-semibold tabular-nums text-ink">{src.bookings}</td>
                  <td className="py-2.5 px-2 text-right tabular-nums">
                    <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
                      {src.conversionPct}%
                    </span>
                  </td>
                  <td className="py-2.5 ps-2 text-right tabular-nums text-stone-700">
                    {formatRevenueSummary(src.revenueByCurrency)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function AnalyticsClicksAndExitsGrid({
  clicksTitle,
  topClicks,
  exitsTitle,
  exitSteps,
}: {
  clicksTitle: string;
  topClicks: AnalyticsClickStat[];
  exitsTitle: string;
  exitSteps: AnalyticsExitStat[];
}) {
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <section className="rounded-2xl border border-stone-200 bg-white p-5 space-y-3">
        <h3 className="text-sm font-semibold text-ink">{clicksTitle}</h3>
        {topClicks.length === 0 ? (
          <p className="rounded-xl bg-stone-50 p-4 text-xs text-stone-500">No click events tracked yet.</p>
        ) : (
          <ul className="divide-y divide-stone-100 text-xs">
            {topClicks.map((c, idx) => (
              <li key={`${c.eventType}-${c.targetLabel}-${idx}`} className="flex items-center justify-between gap-3 py-2">
                <span className="min-w-0 truncate font-medium text-ink">{c.targetLabel}</span>
                <span className="shrink-0 rounded-full bg-stone-100 px-2.5 py-0.5 text-[11px] font-semibold tabular-nums text-stone-800">
                  {c.clicks} clicks
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-2xl border border-stone-200 bg-white p-5 space-y-3">
        <h3 className="text-sm font-semibold text-ink">{exitsTitle}</h3>
        {exitSteps.length === 0 ? (
          <p className="rounded-xl bg-stone-50 p-4 text-xs text-stone-500">No exit drop-offs recorded yet.</p>
        ) : (
          <ul className="divide-y divide-stone-100 text-xs">
            {exitSteps.map((ex, idx) => (
              <li key={`${ex.stepName}-${ex.pagePath}-${idx}`} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div className="min-w-0">
                  <p className="truncate font-semibold text-ink">{ex.stepName}</p>
                  <p className="truncate text-[11px] text-stone-500">
                    {ex.pagePath} · avg {formatDurationCompact(ex.avgDurationMs)} · {ex.avgScrollPct}% scrolled
                  </p>
                </div>
                <span className="shrink-0 rounded-full bg-rose-50 px-2.5 py-0.5 text-[11px] font-semibold tabular-nums text-rose-800">
                  {ex.exits} left
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

export function AnalyticsSessionJourneysCard({
  title,
  subtitle,
  sessions,
  showStoreSlug = false,
}: {
  title: string;
  subtitle: string;
  sessions: AnalyticsSessionSummary[];
  showStoreSlug?: boolean;
}) {
  return (
    <section className="rounded-2xl border border-stone-200 bg-white p-5 space-y-4">
      <div>
        <h3 className="text-sm font-semibold text-ink">{title}</h3>
        <p className="mt-0.5 text-xs text-stone-500">{subtitle}</p>
      </div>
      {sessions.length === 0 ? (
        <p className="rounded-xl bg-stone-50 p-4 text-xs text-stone-500">No visitor journeys recorded yet.</p>
      ) : (
        <div className="space-y-3">
          {sessions.map((sess) => (
            <article key={sess.sessionId} className="rounded-xl border border-stone-200 bg-stone-50/60 p-3.5 text-xs space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="rounded-full bg-white px-2.5 py-0.5 font-semibold text-ink border border-stone-200">
                    {sess.sourceChannel}
                  </span>
                  {sess.utmCampaign && (
                    <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-indigo-800">
                      campaign: {sess.utmCampaign}
                    </span>
                  )}
                  {showStoreSlug && sess.storeSlug && (
                    <span className="rounded-full bg-stone-200/80 px-2 py-0.5 text-[10px] font-semibold text-stone-800">
                      /{sess.storeSlug}
                    </span>
                  )}
                  <span className="text-[11px] text-stone-500">
                    {formatDeviceLabel(sess.deviceType)}
                    {(sess.city || sess.country) ? ` · ${[sess.city, sess.country].filter(Boolean).join(', ')}` : ''}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-[11px] text-stone-500">
                    {formatDurationCompact(sess.totalDurationMs)} · {sess.maxScrollPct}% scroll
                  </span>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold ${
                      sess.converted ? 'bg-emerald-100 text-emerald-900' : 'bg-amber-100 text-amber-900'
                    }`}
                  >
                    {sess.converted ? 'Booked' : `Left at: ${sess.lastStep}`}
                  </span>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-stone-600">
                {sess.events.map((ev, i) => (
                  <span key={`${sess.sessionId}-${i}`} className="inline-flex items-center gap-1">
                    {i > 0 && <span className="text-stone-400">→</span>}
                    <span className="rounded-md bg-white px-2 py-0.5 border border-stone-200/80">
                      <span className="text-stone-400 me-1">+{ev.offsetSeconds}s</span>
                      <span className="font-medium text-ink">{ev.targetLabel || ev.stepName}</span>
                    </span>
                  </span>
                ))}
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
