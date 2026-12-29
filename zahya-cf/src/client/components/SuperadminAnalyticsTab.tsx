import { Activity, Crown, Store, TrendingUp, Users } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { AnalyticsRange } from '../../shared/analytics.ts';
import type { SuperadminAnalyticsResponse, SuperadminStoreSummary } from '../../shared/types.ts';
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

export function SuperadminAnalyticsTab({
  stores,
  authedFetch,
  onError,
}: {
  stores: SuperadminStoreSummary[];
  authedFetch: AuthedFetcher;
  onError: (msg: string) => void;
}) {
  const [range, setRange] = useState<AnalyticsRange>('30d');
  const [storeSlug, setStoreSlug] = useState('');
  const [data, setData] = useState<SuperadminAnalyticsResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ range });
      if (storeSlug) qs.set('storeSlug', storeSlug);
      const res = await authedFetch(`/api/superadmin/analytics?${qs.toString()}`, { cache: 'no-store' });
      const payload = (await res.json().catch(() => ({}))) as SuperadminAnalyticsResponse & { error?: string };
      if (!res.ok) throw new Error(payload.error || 'Could not load platform analytics.');
      setData(payload);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Analytics load failed.');
    } finally {
      setLoading(false);
    }
  }, [authedFetch, onError, range, storeSlug]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-6">
      <AnalyticsRangeBar
        range={range}
        onChangeRange={setRange}
        loading={loading}
        onRefresh={() => void load()}
        extra={
          <select
            value={storeSlug}
            onChange={(e) => setStoreSlug(e.target.value)}
            aria-label="Filter analytics by store"
            className="rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs font-medium text-ink"
          >
            <option value="">All Platform &amp; Stores</option>
            {stores.map((s) => (
              <option key={s.id} value={s.slug}>
                {s.name} (/{s.slug})
              </option>
            ))}
          </select>
        }
      />

      {/* Business Executive KPIs */}
      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-2xl border border-stone-200 bg-white p-5">
          <p className="flex items-center gap-1.5 text-xs font-semibold text-stone-500">
            <Users size={13} /> Platform Traffic
          </p>
          <p className="mt-2 font-display text-3xl font-medium text-ink">
            {data ? data.kpis.totalViews.toLocaleString('en-US') : '—'}
          </p>
          <p className="mt-1 text-xs text-stone-500">
            {data ? `${data.kpis.uniqueVisitors.toLocaleString('en-US')} unique visitors` : 'Loading…'}
          </p>
        </div>

        <div className="rounded-2xl border border-stone-200 bg-white p-5">
          <p className="flex items-center gap-1.5 text-xs font-semibold text-stone-500">
            <Store size={13} /> New Store Signups
          </p>
          <p className="mt-2 font-display text-3xl font-medium text-ink">
            {data ? data.kpis.storeSignups.toLocaleString('en-US') : '—'}
          </p>
          <p className="mt-1 text-xs text-stone-500">Created within selected window</p>
        </div>

        <div className="rounded-2xl border border-stone-200 bg-white p-5">
          <p className="flex items-center gap-1.5 text-xs font-semibold text-stone-500">
            <TrendingUp size={13} /> Storefront Bookings
          </p>
          <p className="mt-2 font-display text-3xl font-medium text-ink">
            {data ? data.kpis.totalBookings.toLocaleString('en-US') : '—'}
          </p>
          <p className="mt-1 text-xs text-stone-500">
            {data ? `${data.kpis.completedBookingsRatePct}% visitor → booking rate` : 'Loading…'}
          </p>
        </div>

        <div className="rounded-2xl border border-stone-200 bg-white p-5">
          <p className="flex items-center gap-1.5 text-xs font-semibold text-stone-500">
            <Crown size={13} /> SaaS &amp; GMV Snapshot
          </p>
          <p className="mt-2 font-display text-2xl font-medium text-ink">
            {data ? `${data.kpis.estimatedMonthlyProEgp.toLocaleString('en-US')} EGP/mo` : '—'}
          </p>
          <p className="mt-1 text-xs text-stone-500">
            {data
              ? `${data.kpis.activeProStores} Pro stores · GMV ${formatRevenueSummary(data.kpis.gmvByCurrency)}`
              : 'Loading…'}
          </p>
        </div>
      </section>

      {data && (
        <>
          <div className="grid gap-5 lg:grid-cols-2">
            <AnalyticsFunnelCard
              title="Merchant Acquisition & Onboarding Funnel"
              subtitle="Exact steps from landing on Zahya to creating a store, connecting IG & upgrading to Pro."
              steps={data.saasOnboardingFunnel}
            />
            <AnalyticsFunnelCard
              title="End-Customer Platform Booking Funnel"
              subtitle="Combined conversion funnel across Zahya store pages (showing where shoppers leave)."
              steps={data.platformCustomerFunnel}
            />
          </div>

          <AnalyticsSourcesCard
            title="Where Users & Store Owners Come From"
            subtitle="Full first-party attribution across IG Stories, DMs, Bio links, Bazaar QR flyers, WhatsApp & Direct."
            sources={data.trafficSources}
          />

          <div className="grid gap-5 lg:grid-cols-12">
            <section className="rounded-2xl border border-stone-200 bg-white p-5 space-y-3 lg:col-span-7">
              <h3 className="flex items-center gap-1.5 text-sm font-semibold text-ink">
                <Activity size={15} /> UTM Campaign Tracking
              </h3>
              {data.utmCampaigns.length === 0 ? (
                <p className="rounded-xl bg-stone-50 p-4 text-xs text-stone-500">
                  Add <code className="rounded bg-white px-1">?utm_source=...&amp;utm_campaign=...</code> to ads or QR flyers to compare campaigns here.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-stone-200 text-[11px] text-stone-500">
                        <th className="py-2 pe-2 font-semibold">Campaign</th>
                        <th className="py-2 px-2 font-semibold">Source</th>
                        <th className="py-2 px-2 text-right font-semibold">Views</th>
                        <th className="py-2 px-2 text-right font-semibold">Signups</th>
                        <th className="py-2 ps-2 text-right font-semibold">Bookings</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100">
                      {data.utmCampaigns.map((c, idx) => (
                        <tr key={`${c.campaign}-${c.source}-${idx}`}>
                          <td className="py-2 pe-2 font-semibold text-ink">{c.campaign}</td>
                          <td className="py-2 px-2 text-stone-600">{c.source}</td>
                          <td className="py-2 px-2 text-right tabular-nums">{c.views}</td>
                          <td className="py-2 px-2 text-right tabular-nums">{c.signups}</td>
                          <td className="py-2 ps-2 text-right font-semibold tabular-nums">{c.bookings}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section className="rounded-2xl border border-stone-200 bg-white p-5 space-y-4 lg:col-span-5">
              <div>
                <h3 className="text-sm font-semibold text-ink">Devices &amp; Top Cities</h3>
                <p className="text-xs text-stone-500">Cloudflare edge geo + browser detection</p>
              </div>
              <div className="grid grid-cols-2 gap-4 text-xs">
                <div>
                  <p className="mb-1.5 font-semibold text-ink">Browsers</p>
                  {data.devices.map((d) => (
                    <p key={d.deviceType} className="flex justify-between py-1 text-stone-600">
                      <span>{formatDeviceLabel(d.deviceType)}</span>
                      <b>{d.sessions}</b>
                    </p>
                  ))}
                </div>
                <div>
                  <p className="mb-1.5 font-semibold text-ink">Locations</p>
                  {data.locations.slice(0, 6).map((l) => (
                    <p key={l.label} className="flex justify-between py-1 text-stone-600">
                      <span className="truncate me-1">{l.label}</span>
                      <b>{l.sessions}</b>
                    </p>
                  ))}
                </div>
              </div>
            </section>
          </div>

          <section className="rounded-2xl border border-stone-200 bg-white p-5 space-y-3">
            <h3 className="text-sm font-semibold text-ink">Store-by-Store Performance &amp; Top Drop-Off Step</h3>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-stone-200 text-[11px] text-stone-500">
                    <th className="py-2 pe-3 font-semibold">Store</th>
                    <th className="py-2 px-2 font-semibold">Plan</th>
                    <th className="py-2 px-2 text-right font-semibold">Views</th>
                    <th className="py-2 px-2 text-right font-semibold">Booking Starts</th>
                    <th className="py-2 px-2 text-right font-semibold">Bookings</th>
                    <th className="py-2 px-2 text-right font-semibold">Conv %</th>
                    <th className="py-2 ps-3 font-semibold">Top Exit Step</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {data.storeBreakdown.map((st) => (
                    <tr key={st.slug} className="hover:bg-stone-50/70">
                      <td className="py-2.5 pe-3">
                        <p className="font-semibold text-ink">{st.name}</p>
                        <p className="text-[11px] text-stone-500">/{st.slug}</p>
                      </td>
                      <td className="py-2.5 px-2">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                            st.planTier === 'pro' ? 'bg-amber-100 text-amber-900' : 'bg-stone-100 text-stone-600'
                          }`}
                        >
                          {st.planTier}
                        </span>
                      </td>
                      <td className="py-2.5 px-2 text-right tabular-nums">{st.views}</td>
                      <td className="py-2.5 px-2 text-right tabular-nums">{st.bookingStarts}</td>
                      <td className="py-2.5 px-2 text-right font-semibold tabular-nums text-ink">{st.bookings}</td>
                      <td className="py-2.5 px-2 text-right tabular-nums">{st.conversionPct}%</td>
                      <td className="py-2.5 ps-3 text-stone-600">{st.topExitStep}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <AnalyticsClicksAndExitsGrid
            clicksTitle="Platform Click Hotspots"
            topClicks={data.clickHotspots}
            exitsTitle="Platform Exit & Abandonment Hotspots"
            exitSteps={data.exitHotspots}
          />

          <AnalyticsSessionJourneysCard
            title="Live Visitor Session Inspector"
            subtitle="Full pixel clickstream: where they came from, every step/click with timestamps, and exact exit point."
            sessions={data.recentSessions}
            showStoreSlug
          />
        </>
      )}
    </div>
  );
}
