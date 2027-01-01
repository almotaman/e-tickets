import {
  Activity,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Clock,
  ExternalLink,
  Gauge,
  Play,
  Plus,
  RefreshCw,
  Save,
  Send,
  Sparkles,
} from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { META_TIER_OPTIONS } from '../../shared/centralWa.ts';
import type {
  CentralWaAutomationStep,
  CentralWaConfig,
  CentralWaDispatchLogItem,
  CentralWaLimitsSnapshot,
  CentralWaRemoteTemplate,
} from '../../shared/types.ts';
import { WhatsAppBrandIcon } from './PlatformIcons.tsx';

type AuthedFetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

interface CentralWaApiPayload {
  config: CentralWaConfig;
  limits: CentralWaLimitsSnapshot;
  recentDispatches: CentralWaDispatchLogItem[];
  availableAccounts: Array<{ id: string; displayName: string; phone: string; profileId: string }>;
}

function MeterBar({ used, limit }: { used: number; limit: number }) {
  const pct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  const barColor = pct >= 90 ? 'bg-rose-600' : pct >= 70 ? 'bg-amber-500' : 'bg-emerald-600';
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-stone-200">
      <div className={`h-full transition-all ${barColor}`} style={{ width: `${pct}%` }} />
    </div>
  );
}

export function SuperadminCentralWaTab({
  apiFetch,
  onNotice,
  onError,
}: {
  apiFetch: AuthedFetcher;
  onNotice: (msg: string) => void;
  onError: (msg: string) => void;
}) {
  const [data, setData] = useState<CentralWaApiPayload | null>(null);
  const [draft, setDraft] = useState<CentralWaConfig | null>(null);
  const [templates, setTemplates] = useState<CentralWaRemoteTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [syncingTpl, setSyncingTpl] = useState(false);
  const [seedingDefaults, setSeedingDefaults] = useState(false);
  const [runningCron, setRunningCron] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [subSection, setSubSection] = useState<'limits' | 'sequence' | 'templates' | 'flows'>('limits');

  // Create custom template form
  const [newTplName, setNewTplName] = useState('');
  const [newTplLang, setNewTplLang] = useState<'ar' | 'en'>('ar');
  const [newTplCategory, setNewTplCategory] = useState<'UTILITY' | 'MARKETING'>('UTILITY');
  const [newTplBody, setNewTplBody] = useState('');
  const [creatingTpl, setCreatingTpl] = useState(false);

  // Test send bar
  const [testPhone, setTestPhone] = useState('');
  const [testTplName, setTestTplName] = useState('zahya_qr_confirm');
  const [testTplLang, setTestTplLang] = useState<'ar' | 'en'>('ar');
  const [sendingTest, setSendingTest] = useState(false);

  const loadAll = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!opts?.silent) setLoading(true);
      try {
        const res = await apiFetch('/api/superadmin/central-wa', { cache: 'no-store' });
        if (!res.ok) throw new Error('Could not load Central WhatsApp Studio.');
        const payload = (await res.json()) as CentralWaApiPayload;
        setData(payload);
        setDraft(payload.config);
      } catch (err) {
        onError(err instanceof Error ? err.message : 'Load failed.');
      } finally {
        setLoading(false);
      }
    },
    [apiFetch, onError],
  );

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const syncTemplates = useCallback(async () => {
    setSyncingTpl(true);
    onError('');
    try {
      const res = await apiFetch('/api/superadmin/central-wa/templates', { cache: 'no-store' });
      const payload = (await res.json().catch(() => ({}))) as {
        templates?: CentralWaRemoteTemplate[];
        error?: string;
      };
      if (!res.ok) throw new Error(payload.error || 'Could not sync templates from Meta.');
      setTemplates(payload.templates ?? []);
      onNotice(`Synced ${payload.templates?.length ?? 0} Meta templates via Zernio.`);
      await loadAll({ silent: true });
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Template sync failed.');
    } finally {
      setSyncingTpl(false);
    }
  }, [apiFetch, loadAll, onError, onNotice]);

  async function saveConfig(nextConfig?: CentralWaConfig) {
    const target = nextConfig ?? draft;
    if (!target || saving) return;
    setSaving(true);
    onError('');
    try {
      const res = await apiFetch('/api/superadmin/central-wa/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(target),
      });
      const payload = (await res.json().catch(() => ({}))) as { config?: CentralWaConfig; error?: string };
      if (!res.ok) throw new Error(payload.error || 'Save failed.');
      if (payload.config) setDraft(payload.config);
      onNotice('Central WhatsApp settings & sequence saved!');
      await loadAll({ silent: true });
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setSaving(false);
    }
  }

  async function handleConnectNumber() {
    setConnecting(true);
    onError('');
    try {
      const res = await apiFetch('/api/superadmin/central-wa/connect', { method: 'POST' });
      const payload = (await res.json().catch(() => ({}))) as { authUrl?: string; error?: string };
      if (!res.ok || !payload.authUrl) throw new Error(payload.error || 'Could not open Zernio connect URL.');
      window.open(payload.authUrl, '_blank', 'noopener,noreferrer');
      onNotice('Opened Meta Cloud API Embedded Signup in a new tab. Refresh once finished.');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Connect failed.');
    } finally {
      setConnecting(false);
    }
  }

  async function handleSeedDefaultTemplates() {
    setSeedingDefaults(true);
    onError('');
    try {
      const res = await apiFetch('/api/superadmin/central-wa/templates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'seed_defaults' }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        results?: Array<{ name: string; ok: boolean; error?: string }>;
        error?: string;
      };
      if (!res.ok) throw new Error(payload.error || 'Could not submit templates.');
      const okCount = (payload.results ?? []).filter((r) => r.ok).length;
      onNotice(`Submitted ${okCount}/${payload.results?.length ?? 0} default Zahya Utility templates to Meta!`);
      await syncTemplates();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Seed failed.');
    } finally {
      setSeedingDefaults(false);
    }
  }

  async function handleCreateCustomTemplate(e: FormEvent) {
    e.preventDefault();
    if (creatingTpl || !newTplName.trim() || !newTplBody.trim()) return;
    setCreatingTpl(true);
    onError('');
    try {
      const res = await apiFetch('/api/superadmin/central-wa/templates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newTplName,
          language: newTplLang,
          category: newTplCategory,
          bodyText: newTplBody,
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as { status?: string; error?: string };
      if (!res.ok) throw new Error(payload.error || 'Template submission failed.');
      setNewTplName('');
      setNewTplBody('');
      onNotice(`Template submitted to Meta (${payload.status || 'PENDING'}).`);
      await syncTemplates();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Create failed.');
    } finally {
      setCreatingTpl(false);
    }
  }

  async function handleRunCronNow() {
    setRunningCron(true);
    onError('');
    try {
      const res = await apiFetch('/api/superadmin/central-wa/run-cron', { method: 'POST' });
      const payload = (await res.json().catch(() => ({}))) as {
        checked?: number;
        sent?: number;
        subrequests?: number;
        skippedReason?: string;
        error?: string;
      };
      if (!res.ok) throw new Error(payload.error || 'Cron run failed.');
      onNotice(
        payload.skippedReason
          ? `Skipped: ${payload.skippedReason}`
          : `Cron complete — checked ${payload.checked ?? 0} bookings, sent ${payload.sent ?? 0} messages (${payload.subrequests ?? 0} subrequests).`,
      );
      await loadAll({ silent: true });
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Run failed.');
    } finally {
      setRunningCron(false);
    }
  }

  async function handleTestSend(e: FormEvent) {
    e.preventDefault();
    if (sendingTest || !testPhone.trim() || !testTplName.trim()) return;
    setSendingTest(true);
    onError('');
    try {
      const res = await apiFetch('/api/superadmin/central-wa/test-send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: testPhone, templateName: testTplName, language: testTplLang }),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(payload.error || 'Test send failed.');
      onNotice(`Test template "${testTplName}" sent to ${testPhone}!`);
      await loadAll({ silent: true });
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Test send failed.');
    } finally {
      setSendingTest(false);
    }
  }

  function moveStep(idx: number, dir: -1 | 1) {
    if (!draft) return;
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= draft.steps.length) return;
    const copy = [...draft.steps];
    const [moved] = copy.splice(idx, 1);
    copy.splice(nextIdx, 0, moved);
    setDraft({ ...draft, steps: copy.map((s, i) => ({ ...s, sortOrder: i })) });
  }

  function updateStep(idx: number, patch: Partial<CentralWaAutomationStep>) {
    if (!draft) return;
    const copy = draft.steps.map((s, i) => (i === idx ? { ...s, ...patch } : s));
    setDraft({ ...draft, steps: copy });
  }

  if (loading || !data || !draft) {
    return (
      <div className="space-y-4">
        <div className="h-28 animate-pulse rounded-2xl bg-white" />
        <div className="h-64 animate-pulse rounded-2xl bg-white" />
      </div>
    );
  }

  const { limits, recentDispatches, availableAccounts } = data;

  return (
    <div className="space-y-5">
      {/* Top Central Number Connection & Master Switch */}
      <section className="surface-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="grid h-9 w-9 place-items-center rounded-xl border border-stone-200 bg-stone-50">
              <WhatsAppBrandIcon size={18} />
            </span>
            <div>
              <h2 className="font-display text-lg font-medium text-ink">
                Zahya Central WhatsApp Engine
              </h2>
              <p className="text-xs text-stone-500">
                One dedicated Cloud API number sending QR Passes, Reminders, Cancel-Rescue &amp; Reviews for all Pro/Trial stores.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-stone-200 bg-stone-50 px-3 py-1.5 text-xs font-semibold text-ink">
              <input
                type="checkbox"
                checked={draft.enabled}
                onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
              />
              <span>{draft.enabled ? 'Engine Active' : 'Engine Paused'}</span>
            </label>
            <button
              type="button"
              disabled={connecting}
              onClick={() => void handleConnectNumber()}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-3 text-xs font-semibold text-ink hover:bg-stone-50 disabled:opacity-50"
            >
              <ExternalLink size={13} />
              {connecting ? 'Opening…' : 'Connect Dedicated SIM'}
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void saveConfig()}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-ink px-3.5 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
            >
              <Save size={13} />
              {saving ? 'Saving…' : 'Save Changes'}
            </button>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label className="field-label">Zernio WhatsApp Account ID</label>
            {availableAccounts.length > 0 ? (
              <select
                value={draft.zernioAccountId}
                onChange={(e) => {
                  const found = availableAccounts.find((a) => a.id === e.target.value);
                  setDraft({
                    ...draft,
                    zernioAccountId: e.target.value,
                    phoneDisplay: found?.phone || draft.phoneDisplay,
                    zernioProfileId: found?.profileId || draft.zernioProfileId,
                  });
                }}
                className="field-input text-xs"
              >
                <option value="">Select connected WhatsApp…</option>
                {availableAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.displayName} ({a.phone || a.id.slice(0, 10)})
                  </option>
                ))}
              </select>
            ) : (
              <input
                value={draft.zernioAccountId}
                onChange={(e) => setDraft({ ...draft, zernioAccountId: e.target.value })}
                placeholder="Paste Zernio WhatsApp accountId"
                className="field-input text-xs"
              />
            )}
          </div>

          <div>
            <label className="field-label">Meta Daily Unique Tier</label>
            <select
              value={draft.metaDailyTier}
              onChange={(e) => setDraft({ ...draft, metaDailyTier: Number(e.target.value) || 250 })}
              className="field-input text-xs"
            >
              {META_TIER_OPTIONS.map((t) => (
                <option key={t} value={t}>
                  {t.toLocaleString()} unique customers / 24h
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="field-label">Cloudflare Workers Plan</label>
            <select
              value={draft.cfPaidPlan ? 'paid' : 'free'}
              onChange={(e) => setDraft({ ...draft, cfPaidPlan: e.target.value === 'paid' })}
              className="field-input text-xs"
            >
              <option value="free">Free (50 subrequests/run)</option>
              <option value="paid">Paid $5/mo (10,000/run)</option>
            </select>
          </div>

          <div>
            <label className="field-label">USD → EGP Rate (for cost view)</label>
            <input
              type="number"
              min="1"
              max="500"
              step="0.5"
              value={draft.usdToEgp}
              onChange={(e) => setDraft({ ...draft, usdToEgp: Number(e.target.value) || 50 })}
              className="field-input text-xs"
            />
          </div>
        </div>
      </section>

      {/* Sub-Navigation Pills */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-lg border border-stone-200 bg-stone-100 p-0.5 text-xs">
          {(
            [
              ['limits', 'Limits & Spend Tracker', Gauge],
              ['sequence', 'Automation Sequence & Timers', Clock],
              ['templates', 'Meta Templates Sync', Sparkles],
              ['flows', 'Free 24h Rescue & Reviews', Activity],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => setSubSection(id)}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-semibold transition ${
                subSection === id ? 'bg-white text-ink shadow-xs' : 'text-stone-600 hover:text-ink'
              }`}
            >
              <Icon size={13} />
              <span>{label}</span>
            </button>
          ))}
        </div>

        <button
          type="button"
          disabled={runningCron}
          onClick={() => void handleRunCronNow()}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-3 text-xs font-semibold text-ink hover:bg-stone-50 disabled:opacity-50"
        >
          <Play size={12} />
          {runningCron ? 'Running Cron…' : 'Run Due Reminders Now'}
        </button>
      </div>

      {/* SECTION 1: LIVE PLATFORM LIMITS & COST TRACKER */}
      {subSection === 'limits' && (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {/* Meta Daily Limit */}
            <div className="surface-card p-4 space-y-2">
              <div className="flex items-center justify-between text-xs font-semibold text-ink">
                <span>Meta 24h Unique Tier</span>
                <span className="tabular-nums text-stone-500">
                  {limits.meta.todayUniqueRecipients} / {limits.meta.dailyTier.toLocaleString()}
                </span>
              </div>
              <MeterBar used={limits.meta.todayUniqueRecipients} limit={limits.meta.dailyTier} />
              <p className="text-[11px] text-stone-500">
                30d delivered: <b>{limits.meta.rolling30dDelivered.toLocaleString()}</b> / 2,000 for auto-tier upgrade.
              </p>
              <p className="text-[11px] text-stone-600">
                Month spend: <b>${limits.meta.monthEstimatedUsd.toFixed(2)}</b> (~{limits.meta.monthEstimatedEgp} EGP)
              </p>
            </div>

            {/* Zernio Monthly & Per-Min Rate */}
            <div className="surface-card p-4 space-y-2">
              <div className="flex items-center justify-between text-xs font-semibold text-ink">
                <span>Zernio Outbound / Mo</span>
                <span className="tabular-nums text-stone-500">
                  {limits.zernio.monthTotalOutbound.toLocaleString()} / {limits.zernio.freeMonthlyLimit.toLocaleString()}
                </span>
              </div>
              <MeterBar used={limits.zernio.monthTotalOutbound} limit={limits.zernio.freeMonthlyLimit} />
              <p className="text-[11px] text-stone-500">
                Live API rate: <b>{limits.zernio.rateRemaining} / {limits.zernio.rateLimit}</b> req/min left
              </p>
              <p className="text-[11px] text-stone-600">
                Projected overage: <b>${limits.zernio.projectedOverageUsd}</b> ($1 / 10k above free)
              </p>
            </div>

            {/* Cloudflare Cron Subrequests */}
            <div className="surface-card p-4 space-y-2">
              <div className="flex items-center justify-between text-xs font-semibold text-ink">
                <span>Cloudflare Cron Run</span>
                <span className="tabular-nums text-stone-500">
                  {limits.cloudflare.lastCronSubrequests} / {limits.cloudflare.cronSubrequestLimit.toLocaleString()}
                </span>
              </div>
              <MeterBar
                used={limits.cloudflare.lastCronSubrequests}
                limit={limits.cloudflare.cronSubrequestLimit}
              />
              <p className="text-[11px] text-stone-500">
                Plan: <b>{limits.cloudflare.paidPlan ? 'Workers Paid ($5/mo)' : 'Workers Free'}</b> (15m cron)
              </p>
              <p className="text-[11px] text-stone-600">
                Last run: {limits.cloudflare.lastCronAt ? new Date(limits.cloudflare.lastCronAt).toLocaleString() : 'Not run yet'} ({limits.cloudflare.lastCronSent} sent)
              </p>
            </div>

            {/* Clerk MRUs & Breakdown */}
            <div className="surface-card p-4 space-y-2">
              <div className="flex items-center justify-between text-xs font-semibold text-ink">
                <span>Clerk Auth MRUs</span>
                <span className="tabular-nums text-stone-500">
                  {limits.clerk.storeAccountsCount} / {limits.clerk.freeMruLimit.toLocaleString()}
                </span>
              </div>
              <MeterBar used={limits.clerk.storeAccountsCount} limit={limits.clerk.freeMruLimit} />
              <p className="text-[11px] text-stone-500">
                Utility: <b>{limits.meta.monthUtilityCount}</b> · Marketing: <b>{limits.meta.monthMarketingCount}</b>
              </p>
              <p className="text-[11px] text-emerald-700 font-medium">
                Free 24h replies saved: <b>{limits.meta.monthFreeRepliesCount}</b> ($0.00)
              </p>
            </div>
          </div>

          {/* Per-Store Monthly Cost Breakdown */}
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="surface-card p-4 space-y-3">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-stone-500">
                This Month Usage &amp; Cost by Store
              </h3>
              {limits.storeUsage.length === 0 ? (
                <p className="py-4 text-xs text-stone-400">No central WhatsApp messages dispatched yet this month.</p>
              ) : (
                <div className="divide-y divide-stone-100 text-xs">
                  {limits.storeUsage.map((row) => (
                    <div key={row.storeSlug} className="flex items-center justify-between py-2">
                      <div>
                        <p className="font-semibold text-ink">{row.storeName}</p>
                        <p className="text-[11px] text-stone-400">/{row.storeSlug}</p>
                      </div>
                      <div className="text-right tabular-nums">
                        <p className="font-semibold text-ink">{row.sentCount} msgs</p>
                        <p className="text-[11px] text-stone-500">
                          ${row.estimatedUsd.toFixed(3)} · ~{row.estimatedEgp} EGP
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="surface-card p-4 space-y-3">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-stone-500">
                Recent Central Dispatches
              </h3>
              {recentDispatches.length === 0 ? (
                <p className="py-4 text-xs text-stone-400">No dispatches logged yet.</p>
              ) : (
                <div className="max-h-72 divide-y divide-stone-100 overflow-y-auto text-xs">
                  {recentDispatches.map((d) => (
                    <div key={d.id} className="flex items-center justify-between gap-2 py-2">
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-ink">
                          {d.templateName || d.stepId} → {d.recipientPhone}
                        </p>
                        <p className="text-[10.5px] text-stone-500">
                          /{d.storeSlug || 'system'} · {d.category} · {d.countryCode}
                          {d.errorText ? ` · ${d.errorText}` : ''}
                        </p>
                      </div>
                      <span className="inline-flex shrink-0 items-center gap-1 rounded border border-stone-200 bg-stone-50 px-1.5 py-0.5 text-[10px] font-medium capitalize text-stone-700">
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            d.status === 'sent'
                              ? 'bg-emerald-600'
                              : d.status === 'skipped'
                                ? 'bg-amber-500'
                                : 'bg-rose-600'
                          }`}
                        />
                        {d.status}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* SECTION 2: VISUAL SEQUENCE & TIMERS */}
      {subSection === 'sequence' && (
        <section className="surface-card p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-display text-base font-medium text-ink">
                Automated Customer Journey Sequence
              </h3>
              <p className="text-xs text-stone-500">
                Order your automated steps, map each step to an approved Meta Utility template, and choose exact timing offsets.
              </p>
            </div>
            <button
              type="button"
              disabled={saving}
              onClick={() => void saveConfig()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-ink px-3 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
            >
              <Save size={12} /> Save Sequence
            </button>
          </div>

          <div className="space-y-2.5">
            {draft.steps.map((step, idx) => (
              <div
                key={step.id}
                className="flex flex-col gap-3 rounded-xl border border-stone-200 bg-stone-50/60 p-3.5 sm:flex-row sm:items-center"
              >
                <div className="flex items-center gap-2">
                  <div className="flex flex-col gap-0.5">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => moveStep(idx, -1)}
                      className="rounded border border-stone-200 bg-white p-1 text-stone-600 hover:text-ink disabled:opacity-30"
                      aria-label="Move up"
                    >
                      <ArrowUp size={11} />
                    </button>
                    <button
                      type="button"
                      disabled={idx === draft.steps.length - 1}
                      onClick={() => moveStep(idx, 1)}
                      className="rounded border border-stone-200 bg-white p-1 text-stone-600 hover:text-ink disabled:opacity-30"
                      aria-label="Move down"
                    >
                      <ArrowDown size={11} />
                    </button>
                  </div>
                  <label className="flex items-center gap-2 text-xs font-semibold text-ink">
                    <input
                      type="checkbox"
                      checked={step.enabled}
                      onChange={(e) => updateStep(idx, { enabled: e.target.checked })}
                    />
                    <span>{step.label}</span>
                  </label>
                </div>

                <div className="grid flex-1 gap-2 sm:grid-cols-3">
                  <div>
                    <label className="mb-0.5 block text-[10.5px] font-medium text-stone-500">
                      Meta Template Name
                    </label>
                    <input
                      value={step.templateName}
                      onChange={(e) => updateStep(idx, { templateName: e.target.value })}
                      className="h-8 w-full rounded-lg border border-stone-200 bg-white px-2 text-xs text-ink"
                    />
                  </div>
                  <div>
                    <label className="mb-0.5 block text-[10.5px] font-medium text-stone-500">
                      Language
                    </label>
                    <select
                      value={step.templateLang}
                      onChange={(e) =>
                        updateStep(idx, { templateLang: e.target.value === 'en' ? 'en' : 'ar' })
                      }
                      className="h-8 w-full rounded-lg border border-stone-200 bg-white px-2 text-xs text-ink"
                    >
                      <option value="ar">Arabic (ar)</option>
                      <option value="en">English (en)</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-0.5 block text-[10.5px] font-medium text-stone-500">
                      {step.trigger === 'appointment_reminder'
                        ? 'Hours Before Appointment'
                        : step.trigger === 'post_visit_review'
                          ? 'Hours After Appointment End'
                          : 'Delay (Minutes)'}
                    </label>
                    {step.trigger === 'appointment_reminder' || step.trigger === 'post_visit_review' ? (
                      <input
                        type="number"
                        min="1"
                        max="168"
                        value={Math.max(1, Math.round(step.offsetMinutes / 60))}
                        onChange={(e) =>
                          updateStep(idx, { offsetMinutes: Math.max(1, Number(e.target.value) || 1) * 60 })
                        }
                        className="h-8 w-full rounded-lg border border-stone-200 bg-white px-2 text-xs text-ink"
                      />
                    ) : (
                      <input
                        type="number"
                        min="0"
                        max="1440"
                        value={step.offsetMinutes}
                        onChange={(e) =>
                          updateStep(idx, { offsetMinutes: Math.max(0, Number(e.target.value) || 0) })
                        }
                        className="h-8 w-full rounded-lg border border-stone-200 bg-white px-2 text-xs text-ink"
                      />
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* SECTION 3: META TEMPLATES SYNC & CREATOR */}
      {subSection === 'templates' && (
        <div className="space-y-4">
          <section className="surface-card p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="font-display text-base font-medium text-ink">
                  Synced Meta Templates (via Zernio v2)
                </h3>
                <p className="text-xs text-stone-500">
                  Submit all 4 default Zahya Utility templates in one click or create custom templates directly from Superadmin.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={seedingDefaults}
                  onClick={() => void handleSeedDefaultTemplates()}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-ink px-3 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
                >
                  <Sparkles size={12} />
                  {seedingDefaults ? 'Submitting…' : 'Submit 4 Default Zahya Templates'}
                </button>
                <button
                  type="button"
                  disabled={syncingTpl}
                  onClick={() => void syncTemplates()}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-3 text-xs font-semibold text-ink hover:bg-stone-50 disabled:opacity-50"
                >
                  <RefreshCw size={12} className={syncingTpl ? 'animate-spin' : ''} />
                  Sync from Meta
                </button>
              </div>
            </div>

            {templates.length === 0 ? (
              <p className="rounded-lg border border-stone-200 bg-stone-50 p-4 text-xs text-stone-500">
                Click <b>Sync from Meta</b> to load templates from your connected Zahya WhatsApp account, or click <b>Submit 4 Default Zahya Templates</b> to create them right away.
              </p>
            ) : (
              <div className="grid gap-2.5 sm:grid-cols-2">
                {templates.map((tpl) => (
                  <div key={tpl.id} className="rounded-xl border border-stone-200 bg-stone-50/50 p-3 space-y-1.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-ink">{tpl.name}</span>
                      <span className="inline-flex items-center gap-1 rounded border border-stone-200 bg-white px-1.5 py-0.5 text-[10px] font-semibold">
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            tpl.status === 'APPROVED'
                              ? 'bg-emerald-600'
                              : tpl.status === 'REJECTED'
                                ? 'bg-rose-600'
                                : 'bg-amber-500'
                          }`}
                        />
                        {tpl.status} · {tpl.category} · {tpl.language}
                      </span>
                    </div>
                    {tpl.bodyText && (
                      <p dir="auto" className="whitespace-pre-wrap text-[11px] text-stone-600">
                        {tpl.bodyText}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>

          <div className="grid gap-4 lg:grid-cols-2">
            <form onSubmit={handleCreateCustomTemplate} className="surface-card p-4 space-y-3 text-xs">
              <h4 className="font-semibold text-ink">Create Custom Meta Template</h4>
              <div className="grid gap-2 sm:grid-cols-3">
                <input
                  required
                  value={newTplName}
                  onChange={(e) => setNewTplName(e.target.value)}
                  placeholder="template_name"
                  className="field-input h-8 text-xs sm:col-span-1"
                />
                <select
                  value={newTplLang}
                  onChange={(e) => setNewTplLang(e.target.value === 'en' ? 'en' : 'ar')}
                  className="field-input h-8 text-xs"
                >
                  <option value="ar">Arabic (ar)</option>
                  <option value="en">English (en)</option>
                </select>
                <select
                  value={newTplCategory}
                  onChange={(e) =>
                    setNewTplCategory(e.target.value === 'MARKETING' ? 'MARKETING' : 'UTILITY')
                  }
                  className="field-input h-8 text-xs"
                >
                  <option value="UTILITY">UTILITY ($0.0036)</option>
                  <option value="MARKETING">MARKETING ($0.0644)</option>
                </select>
              </div>
              <textarea
                required
                rows={3}
                dir="auto"
                value={newTplBody}
                onChange={(e) => setNewTplBody(e.target.value)}
                placeholder="Template body using {{1}}, {{2}} variables…"
                className="field-input text-xs"
              />
              <button
                type="submit"
                disabled={creatingTpl}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-ink px-3 font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
              >
                <Plus size={12} /> {creatingTpl ? 'Submitting…' : 'Submit to Meta'}
              </button>
            </form>

            <form onSubmit={handleTestSend} className="surface-card p-4 space-y-3 text-xs">
              <h4 className="font-semibold text-ink">Send Test Template</h4>
              <p className="text-[11px] text-stone-500">
                Verify delivery to your own phone before turning the central engine live.
              </p>
              <div className="grid gap-2 sm:grid-cols-2">
                <input
                  required
                  value={testPhone}
                  onChange={(e) => setTestPhone(e.target.value)}
                  placeholder="+2010..."
                  className="field-input h-8 text-xs"
                />
                <input
                  required
                  value={testTplName}
                  onChange={(e) => setTestTplName(e.target.value)}
                  placeholder="zahya_qr_confirm"
                  className="field-input h-8 text-xs"
                />
              </div>
              <div className="flex items-center gap-2">
                <select
                  value={testTplLang}
                  onChange={(e) => setTestTplLang(e.target.value === 'en' ? 'en' : 'ar')}
                  className="field-input h-8 w-32 text-xs"
                >
                  <option value="ar">ar</option>
                  <option value="en">en</option>
                </select>
                <button
                  type="submit"
                  disabled={sendingTest}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-ink px-3 font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
                >
                  <Send size={12} /> {sendingTest ? 'Sending…' : 'Send Test'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* SECTION 4: FREE 24H INTERACTIVE FLOWS (CANCEL RESCUE + BRANCHED REVIEWS) */}
      {subSection === 'flows' && (
        <section className="surface-card p-5 space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-display text-base font-medium text-ink">
                Free 24-Hour Interactive Flows ($0.00 Meta Cost)
              </h3>
              <p className="text-xs text-stone-500">
                Triggered automatically after a client taps a Quick Reply button. <b>{'{incentive}'}</b> is pulled from each store owner&apos;s own Cancel Rescue setting.
              </p>
            </div>
            <button
              type="button"
              disabled={saving}
              onClick={() => void saveConfig()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-ink px-3 font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
            >
              <CheckCircle2 size={12} /> Save Flow Replies
            </button>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="field-label">Cancel Rescue Offer (Arabic) — uses {'{store_name}'} &amp; {'{incentive}'}</label>
              <textarea
                rows={4}
                dir="rtl"
                value={draft.flows.cancelRescueOfferAr}
                onChange={(e) =>
                  setDraft({ ...draft, flows: { ...draft.flows, cancelRescueOfferAr: e.target.value } })
                }
                className="field-input text-xs"
              />
            </div>
            <div>
              <label className="field-label">Cancel Rescue Offer (English) — uses {'{store_name}'} &amp; {'{incentive}'}</label>
              <textarea
                rows={4}
                value={draft.flows.cancelRescueOfferEn}
                onChange={(e) =>
                  setDraft({ ...draft, flows: { ...draft.flows, cancelRescueOfferEn: e.target.value } })
                }
                className="field-input text-xs"
              />
            </div>

            <div>
              <label className="field-label">Review: ⭐ Amazing Follow-up (Arabic)</label>
              <textarea
                rows={3}
                dir="rtl"
                value={draft.flows.reviewAmazingFollowupAr}
                onChange={(e) =>
                  setDraft({ ...draft, flows: { ...draft.flows, reviewAmazingFollowupAr: e.target.value } })
                }
                className="field-input text-xs"
              />
            </div>
            <div>
              <label className="field-label">Review: 👌 Fine Follow-up (Arabic)</label>
              <textarea
                rows={3}
                dir="rtl"
                value={draft.flows.reviewFineFollowupAr}
                onChange={(e) =>
                  setDraft({ ...draft, flows: { ...draft.flows, reviewFineFollowupAr: e.target.value } })
                }
                className="field-input text-xs"
              />
            </div>
            <div>
              <label className="field-label">Review: 💬 Needs Improvement Follow-up (Arabic)</label>
              <textarea
                rows={3}
                dir="rtl"
                value={draft.flows.reviewFeedbackFollowupAr}
                onChange={(e) =>
                  setDraft({ ...draft, flows: { ...draft.flows, reviewFeedbackFollowupAr: e.target.value } })
                }
                className="field-input text-xs"
              />
            </div>
            <div>
              <label className="field-label">Review Saved Thank-You (Arabic)</label>
              <textarea
                rows={3}
                dir="rtl"
                value={draft.flows.reviewSavedThanksAr}
                onChange={(e) =>
                  setDraft({ ...draft, flows: { ...draft.flows, reviewSavedThanksAr: e.target.value } })
                }
                className="field-input text-xs"
              />
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
