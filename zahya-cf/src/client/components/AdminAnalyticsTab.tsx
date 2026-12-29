import { BarChart3, CheckCircle2, Crown, Lock, Sparkles, TrendingUp } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { LiveInputRequirements, SkeletonTransition } from './MotionPrimitives.tsx';
import { sanitizeMetaPixelId, type AnalyticsRange } from '../../shared/analytics.ts';
import { PRO_PLAN_PRICE_EGP } from '../../shared/proPlan.ts';
import { formatCurrency } from '../../shared/pricing.ts';
import type { AdminAnalyticsResponse, Provider } from '../../shared/types.ts';
import {
  AnalyticsClicksAndExitsGrid,
  AnalyticsFunnelCard,
  AnalyticsRangeBar,
  AnalyticsSessionJourneysCard,
  AnalyticsSourcesCard,
  formatDeviceLabel,
  formatRevenueSummary,
} from './AnalyticsWidgets.tsx';

type AuthedFetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export function AdminAnalyticsTab({
  provider,
  isPro,
  adminFetch,
  onOpenUpgrade,
  onSaved,
  onError,
}: {
  provider: Provider;
  isPro: boolean;
  adminFetch: AuthedFetcher;
  onOpenUpgrade: () => void;
  onSaved: (msg: string) => Promise<void>;
  onError: (msg: string) => void;
}) {
  const [range, setRange] = useState<AnalyticsRange>('7d');
  const [data, setData] = useState<AdminAnalyticsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [pixelInput, setPixelInput] = useState(provider.metaPixelId || '');
  const [savingPixel, setSavingPixel] = useState(false);
  const [pixelModalOpen, setPixelModalOpen] = useState(false);

  useEffect(() => {
    setPixelInput(provider.metaPixelId || '');
  }, [provider.metaPixelId]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await adminFetch(`/api/admin/analytics?range=${encodeURIComponent(range)}`, { cache: 'no-store' });
      const payload = (await res.json().catch(() => ({}))) as AdminAnalyticsResponse & { error?: string };
      if (!res.ok) throw new Error(payload.error || 'Could not load store analytics.');
      setData(payload);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to load analytics.');
    } finally {
      setLoading(false);
    }
  }, [adminFetch, onError, range]);

  useEffect(() => {
    void load();
  }, [load]);

  async function saveMetaPixel(e: FormEvent) {
    e.preventDefault();
    if (!isPro) {
      onOpenUpgrade();
      return;
    }
    const check = sanitizeMetaPixelId(pixelInput);
    if (!check.ok) {
      onError(check.error);
      return;
    }
    setSavingPixel(true);
    onError('');
    try {
      const res = await adminFetch('/api/admin/provider', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ metaPixelId: check.value }),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
      if (res.status === 402 || payload.code === 'pro_required') {
        onOpenUpgrade();
        return;
      }
      if (!res.ok) throw new Error(payload.error || 'Could not save Meta Pixel ID.');
      await onSaved(check.value ? 'Meta Pixel saved!' : 'Meta Pixel removed');
      setPixelModalOpen(false);
      await load();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to save Meta Pixel.');
    } finally {
      setSavingPixel(false);
    }
  }

  const maxDailyViews = Math.max(1, ...(data?.basic.dailySeries ?? []).map((d) => Math.max(d.views, d.bookings)));

  return (
    <div className="space-y-5">
      <AnalyticsRangeBar
        range={range}
        onChangeRange={setRange}
        loading={loading}
        onRefresh={() => void load()}
        extra={
          <button
            type="button"
            onClick={() => (isPro ? setPixelModalOpen(true) : onOpenUpgrade())}
            className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
              isPro && data?.metaPixelId
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                : 'border-stone-200 bg-white text-ink hover:bg-stone-50'
            }`}
          >
            {isPro ? (
              <span className={`h-2 w-2 rounded-full ${data?.metaPixelId ? 'bg-emerald-500' : 'bg-stone-300'}`} />
            ) : (
              <Lock size={12} className="text-amber-700" />
            )}
            <span>Meta Pixel</span>
          </button>
        }
      />

      {pixelModalOpen && isPro && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          onClick={() => setPixelModalOpen(false)}
        >
          <form
            onSubmit={saveMetaPixel}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm space-y-4 rounded-3xl border border-stone-200 bg-white p-6 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-xl font-medium">Meta Pixel</h3>
              <button
                type="button"
                onClick={() => setPixelModalOpen(false)}
                className="rounded-lg border border-stone-200 px-2.5 py-1 text-xs font-semibold hover:bg-stone-50"
              >
                Close
              </button>
            </div>
            <input
              value={pixelInput}
              onChange={(e) => setPixelInput(e.target.value.replace(/[^\d]/g, '').slice(0, 20))}
              placeholder="123456789012345"
              className="field-input text-xs"
            />
            <LiveInputRequirements
              compact
              items={[
                {
                  id: 'pixel_digits',
                  label: 'Digits only',
                  met: pixelInput.length > 0 && /^\d+$/.test(pixelInput),
                },
                {
                  id: 'pixel_len',
                  label: '10–20 digits',
                  met: pixelInput.length >= 10 && pixelInput.length <= 20,
                },
              ]}
            />
            <button type="submit" disabled={savingPixel} className="primary-button w-full bg-ink text-xs">
              {savingPixel ? 'Saving…' : 'Save Pixel ID'}
            </button>
          </form>
        </div>
      )}

      {/* FREE TIER: Basic Store Analytics */}
      <SkeletonTransition
        loading={loading && !data}
        skeleton={
          <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {[0, 1, 2, 3].map((idx) => (
              <div key={idx} className="rounded-2xl border border-stone-200 bg-white p-4 space-y-2.5">
                <div className="h-3 w-20 animate-pulse rounded bg-stone-200" />
                <div className="h-8 w-24 animate-pulse rounded bg-stone-200" />
                <div className="h-3 w-32 animate-pulse rounded bg-stone-100" />
              </div>
            ))}
          </section>
        }
      >
        <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-2xl border border-stone-200 bg-white p-4">
            <p className="text-xs font-medium text-stone-500">Store Views</p>
            <p className="mt-1.5 font-display text-3xl font-medium text-ink">
              {data ? data.basic.totalViews.toLocaleString('en-US') : '—'}
            </p>
            <p className="mt-1 text-[11px] text-stone-500">
              {data ? `${data.basic.uniqueVisitors.toLocaleString('en-US')} unique visitors` : 'Loading…'}
            </p>
          </div>

          <div className="rounded-2xl border border-stone-200 bg-white p-4">
            <p className="text-xs font-medium text-stone-500">Total Bookings</p>
            <p className="mt-1.5 font-display text-3xl font-medium text-ink">
              {data ? data.basic.totalBookings.toLocaleString('en-US') : '—'}
            </p>
            <p className="mt-1 text-[11px] text-stone-500">
              {data ? `${data.basic.confirmedBookings} confirmed · ${data.basic.cancelledBookings} cancelled` : 'Loading…'}
            </p>
          </div>

          <div className="rounded-2xl border border-stone-200 bg-white p-4">
            <p className="text-xs font-medium text-stone-500">Booking Conversion</p>
            <p className="mt-1.5 font-display text-3xl font-medium text-ink">
              {data ? `${data.basic.conversionRatePct}%` : '—'}
            </p>
            <p className="mt-1 text-[11px] text-stone-500">Visitors who completed a booking</p>
          </div>

          <div className="rounded-2xl border border-stone-200 bg-white p-4">
            <p className="text-xs font-medium text-stone-500">Store Revenue</p>
            <p className="mt-1.5 font-display text-2xl font-medium text-ink">
              {data ? formatRevenueSummary(data.basic.revenueByCurrency) : '—'}
            </p>
            <p className="mt-1 text-[11px] text-stone-500">Active &amp; completed bookings</p>
          </div>
        </section>
      </SkeletonTransition>

      {data && (
        <div className="grid gap-5 lg:grid-cols-12">
          <section className="rounded-2xl border border-stone-200 bg-white p-5 space-y-3 lg:col-span-7">
            <div className="flex items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-sm font-semibold text-ink">
                <BarChart3 size={15} /> Daily Views vs Bookings
              </h3>
              <span className="text-[11px] text-stone-500">{data.basic.dailySeries.length}d</span>
            </div>
            <div className="flex h-36 items-end gap-1.5 pt-2">
              {data.basic.dailySeries.map((day) => {
                const viewH = day.views > 0 ? Math.max(8, Math.round((day.views / maxDailyViews) * 100)) : 4;
                const bookH = day.bookings > 0 ? Math.max(8, Math.round((day.bookings / maxDailyViews) * 100)) : 0;
                return (
                  <div key={day.date} className="group flex flex-1 flex-col items-center gap-1" title={`${day.date}: ${day.views} views, ${day.bookings} bookings`}>
                    <div className="flex h-28 w-full items-end justify-center gap-0.5">
                      <div className="w-1/2 max-w-[12px] rounded-t bg-stone-300" style={{ height: `${viewH}%` }} />
                      {bookH > 0 && (
                        <div className="w-1/2 max-w-[12px] rounded-t bg-ink" style={{ height: `${bookH}%` }} />
                      )}
                    </div>
                    <span className="text-[9px] text-stone-400 tabular-nums">{day.date.slice(5)}</span>
                  </div>
                );
              })}
            </div>
            <div className="flex items-center gap-4 text-[11px] text-stone-500">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-stone-300" /> Views
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-ink" /> Bookings
              </span>
            </div>
          </section>

          <section className="rounded-2xl border border-stone-200 bg-white p-5 space-y-3 lg:col-span-5">
            <h3 className="flex items-center gap-1.5 text-sm font-semibold text-ink">
              <TrendingUp size={15} /> Top Booked Services &amp; Offers
            </h3>
            {data.basic.topBookedServices.length === 0 ? (
              <p className="rounded-xl bg-stone-50 p-4 text-xs text-stone-500">No bookings yet in this period.</p>
            ) : (
              <ul className="divide-y divide-stone-100 text-xs">
                {data.basic.topBookedServices.map((svc) => (
                  <li key={`${svc.title}-${svc.currency}`} className="flex items-center justify-between gap-2 py-2">
                    <span className="truncate font-medium text-ink">{svc.title}</span>
                    <span className="shrink-0 tabular-nums text-stone-600">
                      <b>{svc.count}×</b> · {formatCurrency(svc.revenue, svc.currency)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}

      {!isPro ? (
        <section className="rounded-2xl border border-amber-200 bg-gradient-to-br from-amber-50 via-white to-white p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-display text-xl font-medium text-ink">Funnel, Sources &amp; Pixel</h3>
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-bold text-amber-950">
                <Lock size={10} /> Pro · {PRO_PLAN_PRICE_EGP.toLocaleString('en-US')} EGP/mo
              </span>
            </div>
            <button type="button" onClick={onOpenUpgrade} className="primary-button min-h-10 bg-ink px-4 text-xs">
              <Crown size={14} /> Unlock Pro
            </button>
          </div>
        </section>
      ) : data?.proInsights ? (
        <>
          <div className="grid gap-5 lg:grid-cols-12">
            <div className="lg:col-span-7">
              <AnalyticsFunnelCard
                title="Booking Drop-Off Funnel (Where Visitors Leave)"
                subtitle="Distinct visitor sessions moving from Storefront Visit to Completed Booking."
                steps={data.proInsights.bookingFunnel}
              />
            </div>

            <section className="rounded-2xl border border-stone-200 bg-white p-5 space-y-4 lg:col-span-5">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-ink">Instagram Growth ROI</h3>
                  <p className="mt-0.5 text-xs text-stone-500">Bookings driven by IG DM, Story Replies &amp; Comment-to-DM</p>
                </div>
                <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-800">
                  {data.proInsights.igAutomationRoi.activeRules} active rules
                </span>
              </div>
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="rounded-xl bg-stone-50 p-3">
                  <p className="text-stone-500">Automation Triggers</p>
                  <p className="mt-1 text-xl font-bold text-ink">{data.proInsights.igAutomationRoi.ruleTriggers}</p>
                </div>
                <div className="rounded-xl bg-stone-50 p-3">
                  <p className="text-stone-500">IG Bookings</p>
                  <p className="mt-1 text-xl font-bold text-ink">{data.proInsights.igAutomationRoi.igBookings}</p>
                </div>
              </div>
              <div className="rounded-xl border border-stone-200 bg-stone-50/70 p-3 text-xs">
                <p className="text-stone-500">Revenue Attributed to Instagram</p>
                <p className="mt-1 text-base font-bold text-ink">
                  {formatRevenueSummary(data.proInsights.igAutomationRoi.igRevenueByCurrency)}
                </p>
              </div>
              <div className="grid grid-cols-2 gap-3 border-t border-stone-100 pt-3 text-xs">
                <div>
                  <p className="mb-1.5 font-semibold text-ink">Devices</p>
                  {data.proInsights.devices.slice(0, 3).map((d) => (
                    <p key={d.deviceType} className="flex justify-between text-[11px] text-stone-600 py-0.5">
                      <span>{formatDeviceLabel(d.deviceType)}</span>
                      <b>{d.sessions}</b>
                    </p>
                  ))}
                </div>
                <div>
                  <p className="mb-1.5 font-semibold text-ink">Top Cities</p>
                  {data.proInsights.locations.slice(0, 3).map((l) => (
                    <p key={l.label} className="flex justify-between text-[11px] text-stone-600 py-0.5">
                      <span className="truncate me-1">{l.label}</span>
                      <b>{l.sessions}</b>
                    </p>
                  ))}
                </div>
              </div>
            </section>
          </div>

          <AnalyticsSourcesCard
            title="Traffic Sources (Where Your Visitors Come From)"
            subtitle="First-touch attribution across Instagram Story Replies, Comment-to-DM, Bio links, Directory, WhatsApp, & campaigns."
            sources={data.proInsights.trafficSources}
          />

          <AnalyticsClicksAndExitsGrid
            clicksTitle="Most Clicked Services, Offers & CTAs"
            topClicks={data.proInsights.topClicks}
            exitsTitle="Where Visitors Leave Without Booking"
            exitSteps={data.proInsights.exitSteps}
          />

          <AnalyticsSessionJourneysCard
            title="Recent Visitor Journeys"
            subtitle="Step-by-step clickstream showing source, device, city, time spent, and final action."
            sessions={data.proInsights.recentSessions}
          />
        </>
      ) : null}
    </div>
  );
}
