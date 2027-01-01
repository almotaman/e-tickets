import {
  Activity,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CreditCard,
  ExternalLink,
  Gauge,
  MessageSquareText,
  Pencil,
  Play,
  Plus,
  QrCode,
  RefreshCw,
  RotateCcw,
  Save,
  Send,
  Sparkles,
  Trash2,
  Unplug,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  DEFAULT_CENTRAL_WA_STEPS,
  META_TIER_OPTIONS,
  SAMPLE_TEMPLATE_VARS_AR,
  SAMPLE_TEMPLATE_VARS_EN,
} from '../../shared/centralWa.ts';
import type {
  CentralWaAutomationStep,
  CentralWaConfig,
  CentralWaDispatchLogItem,
  CentralWaLimitsSnapshot,
  CentralWaRemoteTemplate,
  CentralWaTemplateButton,
} from '../../shared/types.ts';
import { WhatsAppBrandIcon } from './PlatformIcons.tsx';

type AuthedFetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

interface CentralWaApiPayload {
  config: CentralWaConfig;
  limits: CentralWaLimitsSnapshot;
  recentDispatches: CentralWaDispatchLogItem[];
  availableAccounts: Array<{ id: string; displayName: string; phone: string; profileId: string }>;
}

const META_BILLING_URL = 'https://business.facebook.com/billing_hub/accounts';

const VARIABLE_CHIPS = [
  { token: '{{1}}', label: '+ Customer Name' },
  { token: '{{2}}', label: '+ Store Name' },
  { token: '{{3}}', label: '+ Service' },
  { token: '{{4}}', label: '+ Date' },
  { token: '{{5}}', label: '+ Time' },
] as const;

const STEP_COPY: Record<
  CentralWaAutomationStep['trigger'],
  { num: string; title: string; when: string }
> = {
  booking_pending: {
    num: '1',
    title: 'Booking Received',
    when: 'Sent right after a customer books (while pending review)',
  },
  booking_confirmed_qr: {
    num: '2',
    title: 'Confirmed + QR Pass',
    when: 'Sent automatically when the store confirms the booking',
  },
  appointment_reminder: {
    num: '3',
    title: 'Appointment Reminder',
    when: 'Sent before the appointment with Confirm / Reschedule / Cancel buttons',
  },
  post_visit_review: {
    num: '4',
    title: 'Post-Visit Review',
    when: 'Sent after the appointment ends to collect ratings & feedback',
  },
};

function renderPreviewText(text: string, lang: 'ar' | 'en'): string {
  const samples = lang === 'en' ? SAMPLE_TEMPLATE_VARS_EN : SAMPLE_TEMPLATE_VARS_AR;
  return (text || '').replace(/\{\{(\d+)\}\}/g, (_, n: string) => {
    const idx = Number(n) - 1;
    return samples[idx] ?? `{{${n}}}`;
  });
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

function MetaStatusBadge({ status }: { status: string | null }) {
  if (!status) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-stone-200 bg-stone-100 px-2.5 py-0.5 text-[10.5px] font-semibold text-stone-600">
        <span className="h-1.5 w-1.5 rounded-full bg-stone-400" />
        Not Submitted Yet
      </span>
    );
  }
  const upper = status.toUpperCase();
  if (upper === 'APPROVED') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[10.5px] font-semibold text-emerald-800">
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-600" />
        Approved &amp; Ready
      </span>
    );
  }
  if (upper === 'REJECTED') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-200 bg-rose-50 px-2.5 py-0.5 text-[10.5px] font-semibold text-rose-800">
        <span className="h-1.5 w-1.5 rounded-full bg-rose-600" />
        Rejected by Meta
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-[10.5px] font-semibold text-amber-800">
      <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
      Under Review (~2 min)
    </span>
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
  const [submittingStepId, setSubmittingStepId] = useState('');
  const [deletingTplKey, setDeletingTplKey] = useState('');
  const [runningCron, setRunningCron] = useState(false);
  const [connectingMode, setConnectingMode] = useState<'api' | 'business_app' | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);
  const [activeTab, setActiveTab] = useState<'messages' | 'replies' | 'limits'>('messages');
  const [editingStepId, setEditingStepId] = useState<string | null>(null);
  const [showExtraTemplates, setShowExtraTemplates] = useState(false);

  // Create extra custom template form
  const [newTplName, setNewTplName] = useState('');
  const [newTplLang, setNewTplLang] = useState<'ar' | 'en'>('ar');
  const [newTplCategory, setNewTplCategory] = useState<'UTILITY' | 'MARKETING'>('UTILITY');
  const [newTplBody, setNewTplBody] = useState('');
  const [creatingTpl, setCreatingTpl] = useState(false);

  // Quick test send bar
  const [testPhone, setTestPhone] = useState('');
  const [testTplName, setTestTplName] = useState('zahya_qr_confirm');
  const [sendingTest, setSendingTest] = useState(false);

  const loadAll = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!opts?.silent) setLoading(true);
      try {
        const res = await apiFetch('/api/superadmin/central-wa', { cache: 'no-store' });
        if (!res.ok) throw new Error('Could not load WhatsApp Studio.');
        const payload = (await res.json()) as CentralWaApiPayload;
        setData(payload);
        setDraft(payload.config);
        return payload;
      } catch (err) {
        onError(err instanceof Error ? err.message : 'Load failed.');
        return null;
      } finally {
        setLoading(false);
      }
    },
    [apiFetch, onError],
  );

  const syncTemplates = useCallback(
    async (opts?: { silent?: boolean }) => {
      setSyncingTpl(true);
      if (!opts?.silent) onError('');
      try {
        const res = await apiFetch('/api/superadmin/central-wa/templates', { cache: 'no-store' });
        const payload = (await res.json().catch(() => ({}))) as {
          templates?: CentralWaRemoteTemplate[];
          error?: string;
        };
        if (!res.ok) {
          if (!opts?.silent) throw new Error(payload.error || 'Could not load template statuses.');
          return;
        }
        setTemplates(payload.templates ?? []);
        if (!opts?.silent) {
          onNotice(`Refreshed ${payload.templates?.length ?? 0} Meta template statuses.`);
        }
      } catch (err) {
        if (!opts?.silent) onError(err instanceof Error ? err.message : 'Refresh failed.');
      } finally {
        setSyncingTpl(false);
      }
    },
    [apiFetch, onError, onNotice],
  );

  // Initial load + automatic WhatsApp OAuth callback sync
  useEffect(() => {
    let cancelled = false;
    async function init() {
      const q = new URLSearchParams(window.location.search);
      const oauthErr = q.get('error_message') || q.get('error');
      const isWaReturn =
        q.get('wa') === 'connected' ||
        q.get('connected') === 'whatsapp' ||
        (q.get('tab') === 'whatsapp' && Boolean(q.get('accountId') || q.get('profileId')));

      if (oauthErr && q.get('tab') === 'whatsapp') {
        onError(`WhatsApp connection was not completed: ${oauthErr}`);
        const cleanUrl = new URL(window.location.href);
        for (const k of ['error', 'error_message', 'error_reason', 'platform', 'stage', 'request_id', 'wa', 'connected', 'accountId', 'profileId', 'username']) {
          cleanUrl.searchParams.delete(k);
        }
        window.history.replaceState({}, '', cleanUrl.pathname + cleanUrl.search);
      } else if (isWaReturn) {
        const accountId = q.get('accountId') || '';
        const profileId = q.get('profileId') || '';
        const username = q.get('username') || '';
        try {
          const syncRes = await apiFetch('/api/superadmin/central-wa/sync-connection', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ accountId, profileId, username }),
          });
          if (syncRes.ok) {
            onNotice('Zahya WhatsApp number connected!');
          }
        } catch {
          // Will still load current state below
        }
        const cleanUrl = new URL(window.location.href);
        for (const k of ['wa', 'connected', 'platform', 'accountId', 'profileId', 'username', 'status', 'request_id', 'stage', 'connect_token', 'accountNotice']) {
          cleanUrl.searchParams.delete(k);
        }
        cleanUrl.searchParams.set('tab', 'whatsapp');
        window.history.replaceState({}, '', cleanUrl.pathname + cleanUrl.search);
      }

      if (cancelled) return;
      const loaded = await loadAll();
      if (!cancelled && loaded?.config.zernioAccountId) {
        await syncTemplates({ silent: true });
      }
    }
    void init();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const saveConfig = useCallback(
    async (patchOrFull?: Partial<CentralWaConfig>, message = 'Settings saved!') => {
      const target = patchOrFull ? { ...(draft ?? {}), ...patchOrFull } : draft;
      if (!target || saving) return;
      setSaving(true);
      onError('');
      try {
        const res = await apiFetch('/api/superadmin/central-wa/config', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(target),
        });
        const payload = (await res.json().catch(() => ({}))) as {
          config?: CentralWaConfig;
          error?: string;
        };
        if (!res.ok) throw new Error(payload.error || 'Could not save settings.');
        if (payload.config) setDraft(payload.config);
        onNotice(message);
        await loadAll({ silent: true });
      } catch (err) {
        onError(err instanceof Error ? err.message : 'Save failed.');
      } finally {
        setSaving(false);
      }
    },
    [apiFetch, draft, loadAll, onError, onNotice, saving],
  );

  async function handleConnectNumber(onboarding: 'api' | 'business_app') {
    if (connectingMode) return;
    setConnectingMode(onboarding);
    onError('');
    try {
      const res = await apiFetch('/api/superadmin/central-wa/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ onboarding }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        authUrl?: string;
        alreadyConnected?: boolean;
        config?: CentralWaConfig;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(payload.error || 'Could not start WhatsApp connection.');
      }
      if (payload.alreadyConnected && payload.config) {
        setDraft(payload.config);
        onNotice('Existing Zahya WhatsApp number reconnected!');
        await loadAll({ silent: true });
        await syncTemplates({ silent: true });
        setConnectingMode(null);
        return;
      }
      if (!payload.authUrl) {
        throw new Error('Connection URL was empty. Please try again.');
      }
      // Same-tab navigation avoids browser popup blockers after async fetch
      window.location.href = payload.authUrl;
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Connect failed.');
      setConnectingMode(null);
    }
  }

  async function handleUseDetectedAccount(acc: { id: string; phone: string; profileId: string; displayName: string }) {
    onError('');
    try {
      const res = await apiFetch('/api/superadmin/central-wa/sync-connection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId: acc.id, profileId: acc.profileId, username: acc.phone }),
      });
      const payload = (await res.json().catch(() => ({}))) as { config?: CentralWaConfig; error?: string };
      if (!res.ok) throw new Error(payload.error || 'Could not link number.');
      if (payload.config) setDraft(payload.config);
      onNotice(`Linked ${acc.displayName || acc.phone}!`);
      await loadAll({ silent: true });
      await syncTemplates({ silent: true });
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Link failed.');
    }
  }

  async function handleDisconnect() {
    if (disconnecting) return;
    if (!window.confirm('Disconnect this WhatsApp number from Zahya Central Automation?')) return;
    setDisconnecting(true);
    onError('');
    try {
      const res = await apiFetch('/api/superadmin/central-wa/disconnect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ unlinkRemote: false }),
      });
      const payload = (await res.json().catch(() => ({}))) as { config?: CentralWaConfig; error?: string };
      if (!res.ok) throw new Error(payload.error || 'Disconnect failed.');
      if (payload.config) setDraft(payload.config);
      setTemplates([]);
      onNotice('WhatsApp number disconnected.');
      await loadAll({ silent: true });
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Disconnect failed.');
    } finally {
      setDisconnecting(false);
    }
  }

  async function handleSubmitAllDefaults() {
    if (!draft?.zernioAccountId) {
      onError('Connect your WhatsApp number first (Step 1 above).');
      return;
    }
    setSeedingDefaults(true);
    onError('');
    try {
      // Save current edits first so server submits latest text/buttons
      await apiFetch('/api/superadmin/central-wa/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(draft),
      });
      const res = await apiFetch('/api/superadmin/central-wa/templates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'seed_defaults' }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        results?: Array<{ name: string; ok: boolean; error?: string }>;
        config?: CentralWaConfig;
        error?: string;
      };
      if (!res.ok) throw new Error(payload.error || 'Could not submit templates.');
      if (payload.config) setDraft(payload.config);
      const okCount = (payload.results ?? []).filter((r) => r.ok).length;
      const failed = (payload.results ?? []).filter((r) => !r.ok);
      if (failed.length > 0) {
        onError(`Submitted ${okCount}/${payload.results?.length ?? 4}. Issue: ${failed[0].name} — ${failed[0].error || 'failed'}`);
      } else {
        onNotice(`All ${okCount} messages submitted to Meta! Approval usually takes 1–3 minutes.`);
      }
      await syncTemplates({ silent: true });
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Submit failed.');
    } finally {
      setSeedingDefaults(false);
    }
  }

  async function handleSubmitSingleStep(step: CentralWaAutomationStep) {
    if (!draft?.zernioAccountId) {
      onError('Connect your WhatsApp number first (Step 1 above).');
      return;
    }
    setSubmittingStepId(step.id);
    onError('');
    try {
      const res = await apiFetch('/api/superadmin/central-wa/templates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'upsert_step',
          stepId: step.id,
          templateName: step.templateName,
          templateLang: step.templateLang,
          bodyText: step.bodyText || '',
          buttons: step.buttons ?? [],
          offsetMinutes: step.offsetMinutes,
          enabled: step.enabled,
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        templateName?: string;
        status?: string;
        action?: 'created' | 'updated' | 'versioned';
        config?: CentralWaConfig;
        error?: string;
      };
      if (!res.ok || !payload.ok) throw new Error(payload.error || 'Could not submit message to Meta.');
      if (payload.config) setDraft(payload.config);
      setEditingStepId(null);
      const actionNote =
        payload.action === 'versioned'
          ? `Submitted new version "${payload.templateName}" to Meta (${payload.status || 'PENDING'}).`
          : payload.action === 'updated'
            ? `Updated "${payload.templateName}" on Meta (${payload.status || 'PENDING'}).`
            : `Submitted "${payload.templateName}" to Meta (${payload.status || 'PENDING'}).`;
      onNotice(actionNote);
      await syncTemplates({ silent: true });
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Template submit failed.');
    } finally {
      setSubmittingStepId('');
    }
  }

  async function handleCreateExtraTemplate(e: FormEvent) {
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
      const payload = (await res.json().catch(() => ({}))) as { name?: string; status?: string; error?: string };
      if (!res.ok) throw new Error(payload.error || 'Template submission failed.');
      setNewTplName('');
      setNewTplBody('');
      onNotice(`Submitted "${payload.name || newTplName}" (${payload.status || 'PENDING'}).`);
      await syncTemplates({ silent: true });
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Create failed.');
    } finally {
      setCreatingTpl(false);
    }
  }

  async function handleDeleteTemplate(tpl: CentralWaRemoteTemplate) {
    const key = `${tpl.name}_${tpl.language}`;
    if (deletingTplKey || !window.confirm(`Delete "${tpl.name}" (${tpl.language}) from Meta?`)) return;
    setDeletingTplKey(key);
    onError('');
    try {
      const res = await apiFetch(
        `/api/superadmin/central-wa/templates?name=${encodeURIComponent(tpl.name)}&language=${encodeURIComponent(tpl.language)}`,
        { method: 'DELETE' },
      );
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(payload.error || 'Delete failed.');
      onNotice(`Deleted "${tpl.name}".`);
      await syncTemplates({ silent: true });
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Delete failed.');
    } finally {
      setDeletingTplKey('');
    }
  }

  async function handleTestSend(e: FormEvent) {
    e.preventDefault();
    if (sendingTest || !testPhone.trim() || !testTplName) return;
    setSendingTest(true);
    onError('');
    try {
      const matched = draft?.steps.find((s) => s.templateName === testTplName);
      const res = await apiFetch('/api/superadmin/central-wa/test-send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phone: testPhone,
          templateName: testTplName,
          language: matched?.templateLang || 'ar',
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(payload.error || 'Test send failed.');
      onNotice(`Test message "${testTplName}" sent to ${testPhone}!`);
      await loadAll({ silent: true });
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Test send failed.');
    } finally {
      setSendingTest(false);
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
      if (!res.ok) throw new Error(payload.error || 'Run failed.');
      onNotice(
        payload.skippedReason
          ? `Skipped: ${payload.skippedReason}`
          : `Checked ${payload.checked ?? 0} bookings, sent ${payload.sent ?? 0} reminders.`,
      );
      await loadAll({ silent: true });
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Run failed.');
    } finally {
      setRunningCron(false);
    }
  }

  function updateStep(stepId: string, patch: Partial<CentralWaAutomationStep>) {
    if (!draft) return;
    setDraft({
      ...draft,
      steps: draft.steps.map((s) => (s.id === stepId ? { ...s, ...patch } : s)),
    });
  }

  function updateStepButton(step: CentralWaAutomationStep, btnIdx: number, patch: Partial<CentralWaTemplateButton>) {
    const nextBtns = (step.buttons ?? []).map((b, i) => (i === btnIdx ? { ...b, ...patch } : b));
    updateStep(step.id, { buttons: nextBtns });
  }

  function insertTokenIntoStep(step: CentralWaAutomationStep, token: string) {
    const cur = step.bodyText || '';
    updateStep(step.id, { bodyText: `${cur}${cur && !cur.endsWith(' ') && !cur.endsWith('\n') ? ' ' : ''}${token}` });
  }

  const extraTemplates = useMemo(() => {
    const stepNames = new Set((draft?.steps ?? []).map((s) => s.templateName));
    return templates.filter((t) => !stepNames.has(t.name));
  }, [draft?.steps, templates]);

  if (loading || !data || !draft) {
    return (
      <div className="space-y-4">
        <div className="h-32 animate-pulse rounded-2xl bg-white" />
        <div className="h-72 animate-pulse rounded-2xl bg-white" />
      </div>
    );
  }

  const { limits, recentDispatches, availableAccounts } = data;
  const isConnected = Boolean(draft.zernioAccountId);

  return (
    <div className="space-y-5">
      {/* STEP 1: CONNECT & CONTROL ZAHYA'S WHATSAPP NUMBER */}
      <section className="rounded-2xl border border-stone-200 bg-white p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-stone-200 bg-stone-50">
              <WhatsAppBrandIcon size={20} />
            </span>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-lg font-medium text-ink">
                  {isConnected
                    ? `Connected: ${draft.phoneDisplay || draft.zernioAccountId.slice(0, 14)}`
                    : 'Step 1 — Connect Zahya’s WhatsApp Number'}
                </h2>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-stone-200 bg-stone-50 px-2.5 py-0.5 text-[10.5px] font-semibold text-stone-700">
                  <span
                    className={`h-2 w-2 rounded-full ${
                      isConnected
                        ? draft.enabled
                          ? 'bg-emerald-600'
                          : 'bg-amber-500'
                        : 'bg-stone-300'
                    }`}
                  />
                  {!isConnected ? 'Not Connected' : draft.enabled ? 'Automation ON' : 'Paused'}
                </span>
              </div>
              <p className="mt-0.5 text-xs text-stone-500">
                {isConnected
                  ? 'One dedicated number sends QR Passes, Reminders, Cancel-Rescue & Reviews for all active stores.'
                  : 'Connect once here. The only thing you ever need in Meta is adding your payment card.'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isConnected && (
              <button
                type="button"
                disabled={saving}
                onClick={() =>
                  void saveConfig(
                    { enabled: !draft.enabled },
                    !draft.enabled ? 'Central WhatsApp Automation turned ON!' : 'Automation paused.',
                  )
                }
                className={`inline-flex h-9 items-center gap-2 rounded-xl px-3.5 text-xs font-semibold transition ${
                  draft.enabled
                    ? 'border border-emerald-200 bg-emerald-50 text-emerald-900 hover:bg-emerald-100'
                    : 'bg-ink text-white hover:bg-stone-800'
                }`}
              >
                <span className={`h-2 w-2 rounded-full ${draft.enabled ? 'bg-emerald-600' : 'bg-stone-400'}`} />
                {draft.enabled ? 'ON — Click to Pause' : 'Turn Automation ON'}
              </button>
            )}

            <button
              type="button"
              disabled={connectingMode !== null}
              onClick={() => void handleConnectNumber('api')}
              className={`inline-flex h-9 items-center gap-1.5 rounded-xl px-3.5 text-xs font-semibold transition disabled:opacity-50 ${
                isConnected
                  ? 'border border-stone-200 bg-white text-ink hover:bg-stone-50'
                  : 'bg-ink text-white hover:bg-stone-800'
              }`}
            >
              <ExternalLink size={13} />
              {connectingMode === 'api'
                ? 'Opening…'
                : isConnected
                  ? 'Change Number'
                  : 'Connect WhatsApp Number'}
            </button>

            {!isConnected && (
              <button
                type="button"
                disabled={connectingMode !== null}
                onClick={() => void handleConnectNumber('business_app')}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 text-xs font-semibold text-ink hover:bg-stone-50 disabled:opacity-50"
              >
                <QrCode size={13} />
                {connectingMode === 'business_app' ? 'Opening…' : 'Connect Business App QR'}
              </button>
            )}

            {isConnected && (
              <button
                type="button"
                disabled={disconnecting}
                onClick={() => void handleDisconnect()}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 text-xs font-semibold text-stone-600 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200 disabled:opacity-50"
              >
                <Unplug size={13} />
                {disconnecting ? 'Disconnecting…' : 'Disconnect'}
              </button>
            )}

            <a
              href={META_BILLING_URL}
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-stone-200 bg-stone-50 px-3 text-xs font-semibold text-stone-700 hover:bg-stone-100 hover:text-ink"
            >
              <CreditCard size={13} />
              Meta Billing Card ↗
            </a>
          </div>
        </div>

        {/* One-click picker if already authorized on Zernio */}
        {!isConnected && availableAccounts.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50/70 p-3">
            <span className="text-xs font-semibold text-emerald-900">Already found on your account:</span>
            {availableAccounts.map((acc) => (
              <button
                key={acc.id}
                type="button"
                onClick={() => void handleUseDetectedAccount(acc)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-white px-3 py-1.5 text-xs font-semibold text-ink hover:bg-emerald-100"
              >
                <CheckCircle2 size={13} className="text-emerald-600" />
                Use {acc.displayName} {acc.phone ? `(${acc.phone})` : ''}
              </button>
            ))}
          </div>
        )}

        {/* Inline Quick Test Send Bar when connected */}
        {isConnected && (
          <form
            onSubmit={handleTestSend}
            className="flex flex-wrap items-center gap-2 rounded-xl border border-stone-200 bg-stone-50/80 p-3"
          >
            <span className="text-xs font-semibold text-ink">Quick Test:</span>
            <input
              required
              value={testPhone}
              onChange={(e) => setTestPhone(e.target.value)}
              placeholder="Your WhatsApp e.g. 01012345678"
              className="h-8 flex-1 min-w-[190px] rounded-lg border border-stone-200 bg-white px-2.5 text-xs text-ink outline-none focus:border-ink"
            />
            <select
              value={testTplName}
              onChange={(e) => setTestTplName(e.target.value)}
              className="h-8 rounded-lg border border-stone-200 bg-white px-2.5 text-xs text-ink"
            >
              {draft.steps.map((s) => (
                <option key={s.id} value={s.templateName}>
                  {STEP_COPY[s.trigger]?.num}. {STEP_COPY[s.trigger]?.title} ({s.templateName})
                </option>
              ))}
              {extraTemplates.map((t) => (
                <option key={t.id} value={t.name}>
                  Extra: {t.name} ({t.language})
                </option>
              ))}
            </select>
            <button
              type="submit"
              disabled={sendingTest}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-ink px-3 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
            >
              <Send size={12} />
              {sendingTest ? 'Sending…' : 'Send Test'}
            </button>
          </form>
        )}
      </section>

      {/* SIMPLE 3-TAB BAR */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex flex-wrap rounded-xl border border-stone-200 bg-stone-100 p-1 text-xs">
          {(
            [
              ['messages', '1. Messages & Templates', MessageSquareText],
              ['replies', '2. Free 24h Replies', Activity],
              ['limits', '3. Spend & Limits', Gauge],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => setActiveTab(id)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 font-semibold transition ${
                activeTab === id ? 'bg-white text-ink shadow-xs' : 'text-stone-600 hover:text-ink'
              }`}
            >
              <Icon size={13} />
              <span>{label}</span>
            </button>
          ))}
        </div>

        {activeTab === 'messages' && isConnected && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={syncingTpl}
              onClick={() => void syncTemplates()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-3 text-xs font-semibold text-ink hover:bg-stone-50 disabled:opacity-50"
            >
              <RefreshCw size={12} className={syncingTpl ? 'animate-spin' : ''} />
              Refresh Status
            </button>
            <button
              type="button"
              disabled={seedingDefaults}
              onClick={() => void handleSubmitAllDefaults()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-ink px-3.5 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
            >
              <Sparkles size={12} />
              {seedingDefaults ? 'Submitting…' : 'Submit All 4 Messages to Meta'}
            </button>
          </div>
        )}
      </div>

      {/* TAB 1: UNIFIED 4-STEP MESSAGES & TEMPLATES */}
      {activeTab === 'messages' && (
        <div className="space-y-4">
          <p className="text-xs text-stone-500">
            Edit any message below and click <b>Save &amp; Submit to Meta</b>. Meta usually approves Utility messages in 1–3 minutes.
          </p>

          <div className="grid gap-4 lg:grid-cols-2">
            {draft.steps.map((step) => {
              const info = STEP_COPY[step.trigger];
              const remoteMatch = templates.find(
                (t) =>
                  t.name === step.templateName &&
                  (t.language === step.templateLang || t.language.startsWith(`${step.templateLang}_`)),
              );
              const isEditing = editingStepId === step.id;
              const isSubmitting = submittingStepId === step.id;
              const bodyText = step.bodyText || DEFAULT_CENTRAL_WA_STEPS.find((d) => d.trigger === step.trigger)?.bodyText || '';
              const buttons = step.buttons ?? DEFAULT_CENTRAL_WA_STEPS.find((d) => d.trigger === step.trigger)?.buttons ?? [];

              return (
                <article
                  key={step.id}
                  className="flex flex-col rounded-2xl border border-stone-200 bg-white p-4 space-y-3"
                >
                  {/* Card Header */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-ink text-xs font-bold text-white">
                        {info.num}
                      </span>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-sm font-semibold text-ink">{info.title}</h3>
                          <MetaStatusBadge status={remoteMatch?.status ?? null} />
                        </div>
                        <p className="mt-0.5 text-[11px] text-stone-500">{info.when}</p>
                      </div>
                    </div>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={step.enabled}
                      onClick={() => {
                        const nextSteps = draft.steps.map((s) =>
                          s.id === step.id ? { ...s, enabled: !s.enabled } : s,
                        );
                        setDraft({ ...draft, steps: nextSteps });
                        void saveConfig(
                          { steps: nextSteps },
                          `${info.title} ${!step.enabled ? 'enabled' : 'paused'}.`,
                        );
                      }}
                      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                        step.enabled ? 'bg-emerald-600' : 'bg-stone-300'
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                          step.enabled ? 'translate-x-6' : 'translate-x-1'
                        }`}
                      />
                    </button>
                  </div>

                  {/* Inline timing for Reminder / Review */}
                  {(step.trigger === 'appointment_reminder' || step.trigger === 'post_visit_review') && (
                    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-stone-200 bg-stone-50 px-3 py-2 text-xs text-stone-700">
                      <span>{step.trigger === 'appointment_reminder' ? 'Send' : 'Send'}</span>
                      <input
                        type="number"
                        min={1}
                        max={168}
                        value={Math.max(1, Math.round(step.offsetMinutes / 60))}
                        onChange={(e) =>
                          updateStep(step.id, {
                            offsetMinutes: Math.max(1, Number(e.target.value) || 1) * 60,
                          })
                        }
                        className="h-7 w-16 rounded-lg border border-stone-200 bg-white px-2 text-center font-semibold text-ink"
                      />
                      <span>
                        {step.trigger === 'appointment_reminder'
                          ? 'hours before appointment'
                          : 'hours after appointment ends'}
                      </span>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void saveConfig({ steps: draft.steps }, `${info.title} timing saved.`)}
                        className="ms-auto rounded-md border border-stone-200 bg-white px-2 py-1 text-[11px] font-semibold text-ink hover:bg-stone-100"
                      >
                        Save Timing
                      </button>
                    </div>
                  )}

                  {/* WhatsApp Preview Bubble */}
                  {!isEditing && (
                    <div className="rounded-xl border border-stone-200 bg-[#efeae2] p-3 space-y-2">
                      <div className="rounded-xl bg-white p-3 shadow-xs space-y-2">
                        <p
                          dir="auto"
                          className="whitespace-pre-wrap text-xs leading-relaxed text-ink"
                        >
                          {renderPreviewText(bodyText, step.templateLang)}
                        </p>
                        {buttons.length > 0 && (
                          <div className="divide-y divide-stone-100 border-t border-stone-100 pt-1">
                            {buttons.map((btn, i) => (
                              <div
                                key={`${step.id}_btn_${i}`}
                                className="py-1.5 text-center text-xs font-semibold text-emerald-700"
                              >
                                {btn.type === 'url' ? `↗ ${btn.text}` : btn.text}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                      <p className="font-mono text-[10px] text-stone-500">
                        Template: {step.templateName} · {step.templateLang.toUpperCase()}
                      </p>
                    </div>
                  )}

                  {/* Inline Editor */}
                  {isEditing && (
                    <div className="space-y-3 rounded-xl border border-stone-200 bg-stone-50 p-3 text-xs">
                      <div className="grid gap-2 sm:grid-cols-2">
                        <div>
                          <label className="mb-1 block text-[10.5px] font-semibold text-stone-500">
                            Language
                          </label>
                          <select
                            value={step.templateLang}
                            onChange={(e) =>
                              updateStep(step.id, {
                                templateLang: e.target.value === 'en' ? 'en' : 'ar',
                              })
                            }
                            className="h-8 w-full rounded-lg border border-stone-200 bg-white px-2 text-xs text-ink"
                          >
                            <option value="ar">Arabic (ar)</option>
                            <option value="en">English (en)</option>
                          </select>
                        </div>
                        <div>
                          <label className="mb-1 block text-[10.5px] font-semibold text-stone-500">
                            Template ID (auto-managed)
                          </label>
                          <input
                            value={step.templateName}
                            onChange={(e) => updateStep(step.id, { templateName: e.target.value })}
                            className="h-8 w-full rounded-lg border border-stone-200 bg-white px-2 font-mono text-[11px] text-ink"
                          />
                        </div>
                      </div>

                      <div>
                        <div className="mb-1 flex flex-wrap items-center gap-1">
                          <span className="text-[10.5px] font-semibold text-stone-500 me-1">Insert:</span>
                          {VARIABLE_CHIPS.map((chip) => (
                            <button
                              key={chip.token}
                              type="button"
                              onClick={() => insertTokenIntoStep(step, chip.token)}
                              className="rounded-md border border-stone-200 bg-white px-2 py-0.5 text-[10.5px] font-medium text-ink hover:bg-stone-100"
                            >
                              {chip.label}
                            </button>
                          ))}
                        </div>
                        <textarea
                          rows={4}
                          dir="auto"
                          value={bodyText}
                          onChange={(e) => updateStep(step.id, { bodyText: e.target.value })}
                          className="w-full rounded-lg border border-stone-200 bg-white p-2.5 text-xs text-ink outline-none focus:border-ink"
                        />
                      </div>

                      {buttons.length > 0 && (
                        <div className="space-y-2">
                          <label className="block text-[10.5px] font-semibold text-stone-500">
                            Button Labels (max 25 chars each)
                          </label>
                          {buttons.map((btn, i) => (
                            <div key={`${step.id}_ebtn_${i}`} className="flex items-center gap-2">
                              <span className="w-16 shrink-0 text-[10px] font-semibold uppercase text-stone-400">
                                {btn.type === 'url' ? 'Link Btn' : `Btn ${i + 1}`}
                              </span>
                              <input
                                value={btn.text}
                                maxLength={25}
                                onChange={(e) =>
                                  updateStepButton(step, i, { text: e.target.value })
                                }
                                className="h-8 flex-1 rounded-lg border border-stone-200 bg-white px-2 text-xs text-ink"
                              />
                            </div>
                          ))}
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => {
                            const def = DEFAULT_CENTRAL_WA_STEPS.find((d) => d.trigger === step.trigger);
                            if (def) {
                              updateStep(step.id, {
                                templateLang: def.templateLang,
                                bodyText: def.bodyText,
                                buttons: (def.buttons ?? []).map((b) => ({ ...b })),
                              });
                            }
                          }}
                          className="inline-flex h-8 items-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 text-xs font-medium text-stone-600 hover:text-ink"
                        >
                          <RotateCcw size={12} /> Reset Default
                        </button>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setEditingStepId(null)}
                            className="h-8 rounded-lg border border-stone-200 bg-white px-3 text-xs font-semibold text-stone-600 hover:bg-stone-100"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={isSubmitting}
                            onClick={() => void handleSubmitSingleStep(step)}
                            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-ink px-3.5 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
                          >
                            <Save size={12} />
                            {isSubmitting ? 'Submitting…' : 'Save & Submit to Meta'}
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Card Actions Footer */}
                  {!isEditing && (
                    <div className="mt-auto flex flex-wrap items-center justify-between gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setEditingStepId(step.id)}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-3 text-xs font-semibold text-ink hover:bg-stone-50"
                      >
                        <Pencil size={12} /> Edit Message &amp; Buttons
                      </button>
                      {isConnected && (
                        <button
                          type="button"
                          disabled={isSubmitting}
                          onClick={() => void handleSubmitSingleStep(step)}
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-stone-100 px-3 text-xs font-semibold text-ink hover:bg-stone-200 disabled:opacity-50"
                        >
                          <Sparkles size={12} />
                          {isSubmitting
                            ? 'Submitting…'
                            : remoteMatch
                              ? 'Resubmit to Meta'
                              : 'Submit to Meta'}
                        </button>
                      )}
                    </div>
                  )}
                </article>
              );
            })}
          </div>

          {/* Collapsible Extra / Synced Meta Templates */}
          <section className="rounded-2xl border border-stone-200 bg-white">
            <button
              type="button"
              onClick={() => setShowExtraTemplates((v) => !v)}
              className="flex w-full items-center justify-between px-5 py-3.5 text-start text-xs font-semibold text-ink hover:bg-stone-50 rounded-2xl"
            >
              <span>Extra / Synced Meta Templates ({extraTemplates.length})</span>
              {showExtraTemplates ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
            </button>
            {showExtraTemplates && (
              <div className="space-y-4 border-t border-stone-100 p-5 text-xs">
                {extraTemplates.length > 0 && (
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    {extraTemplates.map((tpl) => {
                      const key = `${tpl.name}_${tpl.language}`;
                      return (
                        <div
                          key={tpl.id}
                          className="flex flex-col justify-between gap-2 rounded-xl border border-stone-200 bg-stone-50 p-3"
                        >
                          <div className="space-y-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono font-semibold text-ink">{tpl.name}</span>
                              <MetaStatusBadge status={tpl.status} />
                            </div>
                            <p className="text-[10.5px] text-stone-500">
                              {tpl.category} · {tpl.language}
                            </p>
                            {tpl.bodyText && (
                              <p dir="auto" className="whitespace-pre-wrap text-[11px] text-stone-700">
                                {tpl.bodyText}
                              </p>
                            )}
                          </div>
                          <div className="flex justify-end">
                            <button
                              type="button"
                              disabled={deletingTplKey === key}
                              onClick={() => void handleDeleteTemplate(tpl)}
                              className="inline-flex items-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                            >
                              <Trash2 size={11} /> Delete
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                <form onSubmit={handleCreateExtraTemplate} className="space-y-3 rounded-xl border border-stone-200 bg-stone-50/70 p-4">
                  <h4 className="font-semibold text-ink">Create Extra Template</h4>
                  <div className="grid gap-2 sm:grid-cols-3">
                    <input
                      required
                      value={newTplName}
                      onChange={(e) => setNewTplName(e.target.value)}
                      placeholder="template_name"
                      className="h-8 rounded-lg border border-stone-200 bg-white px-2.5 text-xs text-ink"
                    />
                    <select
                      value={newTplLang}
                      onChange={(e) => setNewTplLang(e.target.value === 'en' ? 'en' : 'ar')}
                      className="h-8 rounded-lg border border-stone-200 bg-white px-2.5 text-xs text-ink"
                    >
                      <option value="ar">Arabic (ar)</option>
                      <option value="en">English (en)</option>
                    </select>
                    <select
                      value={newTplCategory}
                      onChange={(e) =>
                        setNewTplCategory(e.target.value === 'MARKETING' ? 'MARKETING' : 'UTILITY')
                      }
                      className="h-8 rounded-lg border border-stone-200 bg-white px-2.5 text-xs text-ink"
                    >
                      <option value="UTILITY">Utility ($0.0036)</option>
                      <option value="MARKETING">Marketing ($0.0644)</option>
                    </select>
                  </div>
                  <textarea
                    required
                    rows={3}
                    dir="auto"
                    value={newTplBody}
                    onChange={(e) => setNewTplBody(e.target.value)}
                    placeholder="Message body using {{1}}, {{2}} variables…"
                    className="w-full rounded-lg border border-stone-200 bg-white p-2.5 text-xs text-ink"
                  />
                  <button
                    type="submit"
                    disabled={creatingTpl || !isConnected}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-ink px-3 font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
                  >
                    <Plus size={12} /> {creatingTpl ? 'Submitting…' : 'Submit Extra Template'}
                  </button>
                </form>
              </div>
            )}
          </section>
        </div>
      )}

      {/* TAB 2: FREE 24H REPLIES (CANCEL RESCUE + REVIEWS) */}
      {activeTab === 'replies' && (
        <section className="rounded-2xl border border-stone-200 bg-white p-5 space-y-5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-display text-base font-medium text-ink">
                Free 24-Hour Follow-up Replies ($0.00 Meta Cost)
              </h3>
              <p className="text-xs text-stone-500">
                Sent free whenever a customer taps a button. <b>{'{incentive}'}</b> automatically uses each store owner&apos;s own Cancel Rescue offer.
              </p>
            </div>
            <button
              type="button"
              disabled={saving}
              onClick={() => void saveConfig({ flows: draft.flows }, 'Free 24h replies saved!')}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-ink px-4 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
            >
              <Save size={13} /> Save Replies
            </button>
          </div>

          <div className="space-y-4">
            <div className="rounded-xl border border-stone-200 bg-stone-50/70 p-4 space-y-3">
              <h4 className="font-semibold text-ink">When customer taps Cancel → Store&apos;s Cancel Rescue Offer</h4>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="field-label">Arabic — uses {'{store_name}'} &amp; {'{incentive}'}</label>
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
                  <label className="field-label">English — uses {'{store_name}'} &amp; {'{incentive}'}</label>
                  <textarea
                    rows={4}
                    value={draft.flows.cancelRescueOfferEn}
                    onChange={(e) =>
                      setDraft({ ...draft, flows: { ...draft.flows, cancelRescueOfferEn: e.target.value } })
                    }
                    className="field-input text-xs"
                  />
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-stone-200 bg-stone-50/70 p-4 space-y-3">
              <h4 className="font-semibold text-ink">When customer taps Amazing / Fine / Feedback → Review Follow-up</h4>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="field-label">Amazing Follow-up (Arabic)</label>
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
                  <label className="field-label">Fine Follow-up (Arabic)</label>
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
                  <label className="field-label">Needs Improvement Follow-up (Arabic)</label>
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
            </div>

            <div className="rounded-xl border border-stone-200 bg-stone-50/70 p-4 space-y-3">
              <h4 className="font-semibold text-ink">When customer taps Confirm Arrival</h4>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="field-label">Arabic</label>
                  <textarea
                    rows={2}
                    dir="rtl"
                    value={draft.flows.confirmThanksAr}
                    onChange={(e) =>
                      setDraft({ ...draft, flows: { ...draft.flows, confirmThanksAr: e.target.value } })
                    }
                    className="field-input text-xs"
                  />
                </div>
                <div>
                  <label className="field-label">English</label>
                  <textarea
                    rows={2}
                    value={draft.flows.confirmThanksEn}
                    onChange={(e) =>
                      setDraft({ ...draft, flows: { ...draft.flows, confirmThanksEn: e.target.value } })
                    }
                    className="field-input text-xs"
                  />
                </div>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* TAB 3: SPEND, LIMITS & PLATFORM SETTINGS */}
      {activeTab === 'limits' && (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-2xl border border-stone-200 bg-white p-4 space-y-2">
              <div className="flex items-center justify-between text-xs font-semibold text-ink">
                <span>Meta 24h Unique Tier</span>
                <span className="tabular-nums text-stone-500">
                  {limits.meta.todayUniqueRecipients} / {limits.meta.dailyTier.toLocaleString()}
                </span>
              </div>
              <MeterBar used={limits.meta.todayUniqueRecipients} limit={limits.meta.dailyTier} />
              <p className="text-[11px] text-stone-500">
                Month spend: <b>${limits.meta.monthEstimatedUsd.toFixed(2)}</b> (~{limits.meta.monthEstimatedEgp} EGP)
              </p>
            </div>

            <div className="rounded-2xl border border-stone-200 bg-white p-4 space-y-2">
              <div className="flex items-center justify-between text-xs font-semibold text-ink">
                <span>Zernio Outbound / Mo</span>
                <span className="tabular-nums text-stone-500">
                  {limits.zernio.monthTotalOutbound.toLocaleString()} / {limits.zernio.freeMonthlyLimit.toLocaleString()}
                </span>
              </div>
              <MeterBar used={limits.zernio.monthTotalOutbound} limit={limits.zernio.freeMonthlyLimit} />
              <p className="text-[11px] text-stone-500">
                API rate: <b>{limits.zernio.rateRemaining} / {limits.zernio.rateLimit}</b> req/min
              </p>
            </div>

            <div className="rounded-2xl border border-stone-200 bg-white p-4 space-y-2">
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
              <button
                type="button"
                disabled={runningCron}
                onClick={() => void handleRunCronNow()}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-ink underline hover:text-stone-600 disabled:opacity-50"
              >
                <Play size={10} /> {runningCron ? 'Running…' : 'Run Due Reminders Now'}
              </button>
            </div>

            <div className="rounded-2xl border border-stone-200 bg-white p-4 space-y-2">
              <div className="flex items-center justify-between text-xs font-semibold text-ink">
                <span>Clerk Auth MRUs</span>
                <span className="tabular-nums text-stone-500">
                  {limits.clerk.storeAccountsCount} / {limits.clerk.freeMruLimit.toLocaleString()}
                </span>
              </div>
              <MeterBar used={limits.clerk.storeAccountsCount} limit={limits.clerk.freeMruLimit} />
              <p className="text-[11px] font-medium text-emerald-700">
                Free 24h replies: <b>{limits.meta.monthFreeRepliesCount}</b> ($0.00)
              </p>
            </div>
          </div>

          <section className="rounded-2xl border border-stone-200 bg-white p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-stone-500">
                Platform Settings
              </h3>
              <button
                type="button"
                disabled={saving}
                onClick={() =>
                  void saveConfig(
                    {
                      metaDailyTier: draft.metaDailyTier,
                      cfPaidPlan: draft.cfPaidPlan,
                      usdToEgp: draft.usdToEgp,
                    },
                    'Platform limits updated!',
                  )
                }
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-ink px-3 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
              >
                <Save size={12} /> Save Settings
              </button>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <label className="field-label">Meta Daily Unique Tier</label>
                <select
                  value={draft.metaDailyTier}
                  onChange={(e) => setDraft({ ...draft, metaDailyTier: Number(e.target.value) || 250 })}
                  className="field-input text-xs"
                >
                  {META_TIER_OPTIONS.map((t) => (
                    <option key={t} value={t}>
                      {t.toLocaleString()} customers / 24h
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
                <label className="field-label">USD → EGP Rate</label>
                <input
                  type="number"
                  min={1}
                  max={500}
                  step={0.5}
                  value={draft.usdToEgp}
                  onChange={(e) => setDraft({ ...draft, usdToEgp: Number(e.target.value) || 50 })}
                  className="field-input text-xs"
                />
              </div>
            </div>
          </section>

          <div className="grid gap-4 lg:grid-cols-2">
            <div className="rounded-2xl border border-stone-200 bg-white p-4 space-y-3">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-stone-500">
                This Month Cost by Store
              </h3>
              {limits.storeUsage.length === 0 ? (
                <p className="py-4 text-xs text-stone-400">No messages sent yet this month.</p>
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

            <div className="rounded-2xl border border-stone-200 bg-white p-4 space-y-3">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-stone-500">
                Recent Message Log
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
                          /{d.storeSlug || 'system'} · {d.countryCode}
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
    </div>
  );
}
