import {
  ArrowLeft,
  Check,
  CheckCircle2,
  Clock3,
  Copy,
  Crown,
  Instagram,
  MessageCircle,
  ShieldCheck,
  Upload,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { ConnectedStepRail, triggerParticleBurst } from '../components/MotionPrimitives.tsx';
import { ScopedUserMenu } from '../components/ScopedAuthUi.tsx';
import { ThemeButton } from '../components/ThemeButton.tsx';
import { fetchWithClerk } from '../lib/clerk.ts';
import { beginTrackedPage, trackZahyaEvent } from '../lib/tracking.ts';
import { optimizeImageForUpload } from '../lib/optimizeImage.ts';
import { useScopedAuth } from '../lib/scopedAuth.tsx';
import {
  DEFAULT_PRO_BILLING_SETTINGS,
  PRO_PAYMENT_METHODS,
  PRO_PLAN_PRICE_EGP,
  hasPaymentMethodConfigured,
  proPaymentMethodLabel,
} from '../../shared/proPlan.ts';
import type {
  ProBillingSettings,
  ProPaymentMethod,
  ProUpgradeRequest,
} from '../../shared/types.ts';

interface ProUpgradeStatusPayload {
  planTier: 'free' | 'pro';
  proExpiresAt: string;
  isProActive: boolean;
  priceEgp: number;
  paymentSettings: ProBillingSettings;
  requests: ProUpgradeRequest[];
}

export function ProUpgradePage({ navigate }: { navigate: (to: string) => void }) {
  const { isLoaded, isSignedIn, getToken } = useScopedAuth();
  const [data, setData] = useState<ProUpgradeStatusPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [paymentMethod, setPaymentMethod] = useState<ProPaymentMethod>('instapay');
  const [senderReference, setSenderReference] = useState('');
  const [notes, setNotes] = useState('');
  const [receiptUrl, setReceiptUrl] = useState('');
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [copiedKey, setCopiedKey] = useState('');

  const featureHint = useMemo(
    () => new URLSearchParams(window.location.search).get('feature') || '',
    [],
  );

  const adminFetch = useCallback(
    (input: RequestInfo | URL, init?: RequestInit) => fetchWithClerk(input, getToken, init),
    [getToken],
  );

  const loadUpgradeState = useCallback(async () => {
    if (!isLoaded) return;
    if (!isSignedIn) {
      navigate('/admin/login');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const res = await adminFetch('/api/admin/pro-upgrade', { cache: 'no-store' });
      if (res.status === 401) {
        navigate('/admin/login');
        return;
      }
      const payload = (await res.json().catch(() => ({}))) as ProUpgradeStatusPayload & {
        error?: string;
      };
      if (!res.ok) {
        throw new Error(payload.error || 'Could not load Zahya Pro plan details.');
      }
      setData(payload);
      const configuredFirst = PRO_PAYMENT_METHODS.find((m) =>
        hasPaymentMethodConfigured(payload.paymentSettings, m),
      );
      if (configuredFirst) {
        setPaymentMethod(configuredFirst);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load plan details.');
    } finally {
      setLoading(false);
    }
  }, [adminFetch, isLoaded, isSignedIn, navigate]);

  useEffect(() => {
    beginTrackedPage({
      scope: 'upgrade',
      eventType: 'upgrade_view',
      stepName: 'upgrade_view',
      targetLabel: featureHint || 'pro_upgrade',
    });
  }, [featureHint]);

  useEffect(() => {
    void loadUpgradeState();
  }, [loadUpgradeState]);

  async function uploadReceipt(rawFile: File) {
    setUploading(true);
    setError('');
    try {
      const file = await optimizeImageForUpload(rawFile);
      const fd = new FormData();
      fd.set('file', file, file.name);
      const res = await adminFetch('/api/admin/media', { method: 'POST', body: fd });
      const payload = (await res.json().catch(() => ({}))) as { imageUrl?: string; error?: string };
      if (!res.ok || !payload.imageUrl) {
        throw new Error(payload.error || 'Could not upload receipt screenshot.');
      }
      setReceiptUrl(payload.imageUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Receipt upload failed.');
    } finally {
      setUploading(false);
    }
  }

  async function submitUpgrade(e: FormEvent) {
    e.preventDefault();
    if (submitting || uploading) return;
    if (!receiptUrl) {
      setError('Upload your payment receipt screenshot before submitting.');
      return;
    }
    setSubmitting(true);
    setError('');
    setNotice('');
    try {
      const res = await adminFetch('/api/admin/pro-upgrade/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          paymentMethod,
          receiptUrl,
          senderReference,
          notes,
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        throw new Error(payload.error || 'Could not submit upgrade request.');
      }
      trackZahyaEvent({
        eventType: 'upgrade_submit',
        stepName: 'upgrade_submit',
        scope: 'upgrade',
        targetLabel: paymentMethod,
      });
      setReceiptUrl('');
      setSenderReference('');
      setNotes('');
      setNotice(
        'Receipt submitted! Our team will verify your transfer and unlock Zahya Pro for your store.',
      );
      await loadUpgradeState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Submission failed.');
    } finally {
      setSubmitting(false);
    }
  }

  function copyValue(key: string, val: string, target?: HTMLElement | null) {
    if (!val) return;
    void navigator.clipboard.writeText(val);
    if (target) triggerParticleBurst(target, { color: '#10b981' });
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey(''), 1800);
  }

  if (!isLoaded || loading) {
    return (
      <main className="mx-auto max-w-4xl space-y-4 bg-paper p-6">
        <div className="h-16 animate-pulse rounded-2xl bg-white" />
        <div className="h-72 animate-pulse rounded-2xl bg-white" />
      </main>
    );
  }

  const settings = data?.paymentSettings ?? DEFAULT_PRO_BILLING_SETTINGS;
  const priceEgp = data?.priceEgp || PRO_PLAN_PRICE_EGP;
  const isProActive = Boolean(data?.isProActive);
  const latestRequest = data?.requests?.[0] ?? null;
  const anyMethodConfigured = PRO_PAYMENT_METHODS.some((m) =>
    hasPaymentMethodConfigured(settings, m),
  );
  const selectedMethodConfigured = hasPaymentMethodConfigured(settings, paymentMethod);

  return (
    <main className="min-h-screen bg-paper pb-16 text-ink">
      <header className="border-b border-stone-200 bg-white">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-8">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => navigate('/admin')}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-stone-200 bg-stone-50 px-3 text-xs font-semibold text-ink hover:bg-stone-100"
            >
              <ArrowLeft size={14} /> Back to Admin
            </button>
            <div>
              <h1 className="font-display text-xl font-medium">Zahya Pro</h1>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <ThemeButton />
            <ScopedUserMenu />
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-4xl space-y-5 px-4 pt-6 sm:px-8">
        <ConnectedStepRail
          steps={[{ label: 'Transfer' }, { label: 'Upload Receipt' }, { label: 'Pro Active' }]}
          activeIndex={isProActive ? 2 : receiptUrl || latestRequest?.status === 'pending' ? 1 : 0}
        />
        {(featureHint === 'instagram' || featureHint === 'whatsapp') && !isProActive && (
          <div className="flex items-start gap-3 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950">
            {featureHint === 'whatsapp' ? (
              <MessageCircle size={18} className="mt-0.5 shrink-0 text-amber-800" />
            ) : (
              <Instagram size={18} className="mt-0.5 shrink-0 text-amber-800" />
            )}
            <div>
              <p className="font-semibold">
                {featureHint === 'whatsapp' ? 'WhatsApp Business Automation' : 'Instagram Auto-DM Connect'} requires Zahya Pro ({priceEgp.toLocaleString('en-US')} EGP / month)
              </p>
              <p className="mt-0.5 text-amber-900">
                Complete your monthly transfer below and upload the screenshot. Once verified in Superadmin, {featureHint === 'whatsapp' ? 'WhatsApp Connect' : 'Instagram Connect'} unlocks automatically.
              </p>
            </div>
          </div>
        )}

        {/* Plan Overview Card */}
        <section className="flex flex-col justify-between gap-4 rounded-2xl border border-stone-200 bg-white p-5 sm:flex-row sm:items-center sm:p-6">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-amber-900">
                <Crown size={12} /> Zahya Pro
              </span>
              <span
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                  isProActive
                    ? 'bg-emerald-100 text-emerald-800'
                    : latestRequest?.status === 'pending'
                      ? 'bg-amber-100 text-amber-900'
                      : 'bg-stone-100 text-stone-700'
                }`}
              >
                {isProActive
                  ? `Active${data?.proExpiresAt ? ` until ${data.proExpiresAt.slice(0, 10)}` : ''}`
                  : latestRequest?.status === 'pending'
                    ? 'Receipt Pending Verification'
                    : 'Free Plan'}
              </span>
            </div>
            <h2 className="font-display text-2xl font-medium">
              {priceEgp.toLocaleString('en-US')} EGP{' '}
              <span className="font-sans text-sm font-normal text-stone-500">/ mo</span>
            </h2>
            <div className="flex flex-wrap gap-1.5 pt-1 text-[11px] font-semibold text-stone-700">
              <span className="rounded-full bg-stone-100 px-2.5 py-0.5">WhatsApp &amp; IG Automation</span>
              <span className="rounded-full bg-stone-100 px-2.5 py-0.5">Unified CRM Inbox</span>
              <span className="rounded-full bg-stone-100 px-2.5 py-0.5">Comment &amp; Story DM</span>
              <span className="rounded-full bg-stone-100 px-2.5 py-0.5">Meta Pixel &amp; Funnel</span>
            </div>
          </div>

          {isProActive && (
            <button
              type="button"
              onClick={() => navigate(featureHint === 'whatsapp' ? '/admin?tab=whatsapp' : '/admin?tab=instagram')}
              className="primary-button shrink-0 bg-ink text-xs"
            >
              {featureHint === 'whatsapp' ? <MessageCircle size={14} /> : <Instagram size={14} />}
              {featureHint === 'whatsapp' ? 'Open WhatsApp Connect' : 'Open Instagram Connect'}
            </button>
          )}
        </section>

        {/* Active / Pending / Rejected Status Banner */}
        {isProActive && (
          <div className="flex items-start gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-xs text-emerald-900">
            <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-emerald-700" />
            <div>
              <p className="font-semibold">Your store is verified on Zahya Pro</p>
              <p className="mt-0.5">
                Go to Admin → Instagram or WhatsApp to connect your channels. You can also upload a renewal receipt here anytime to extend another 30 days.
              </p>
            </div>
          </div>
        )}

        {latestRequest && latestRequest.status === 'pending' && (
          <div className="flex flex-col gap-3 rounded-2xl border border-amber-300 bg-amber-50/70 p-4 text-xs text-amber-950 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3">
              <Clock3 size={18} className="mt-0.5 shrink-0 text-amber-800" />
              <div className="space-y-1">
                <p className="font-semibold">
                  Payment receipt pending verification ({proPaymentMethodLabel(latestRequest.paymentMethod)} ·{' '}
                  {latestRequest.amountEgp.toLocaleString('en-US')} EGP)
                </p>
                <p className="text-amber-900">
                  Submitted on {latestRequest.createdAt.slice(0, 16).replace('T', ' ')}
                  {latestRequest.senderReference ? ` · Ref: ${latestRequest.senderReference}` : ''}. Uploading a new receipt below will replace this submission.
                </p>
              </div>
            </div>
            {latestRequest.receiptUrl && (
              <a
                href={latestRequest.receiptUrl}
                target="_blank"
                rel="noreferrer"
                className="shrink-0 overflow-hidden rounded-xl border border-amber-300 bg-white"
              >
                <img
                  src={latestRequest.receiptUrl}
                  alt="Submitted Pro receipt"
                  className="h-16 w-16 object-cover"
                />
              </a>
            )}
          </div>
        )}

        {latestRequest && latestRequest.status === 'rejected' && (
          <div className="flex items-start gap-3 rounded-2xl border border-rose-300 bg-rose-50 p-4 text-xs text-rose-900">
            <XCircle size={18} className="mt-0.5 shrink-0 text-rose-700" />
            <div className="space-y-1">
              <p className="font-semibold">Your previous Pro receipt was not approved</p>
              {latestRequest.reviewNote && <p>Reason: &ldquo;{latestRequest.reviewNote}&rdquo;</p>}
              <p>Please check the transfer details below and upload a clear receipt screenshot.</p>
            </div>
          </div>
        )}

        {/* Payment Method & Receipt Upload Form */}
        <form onSubmit={submitUpgrade} className="space-y-5 rounded-2xl border border-stone-200 bg-white p-5 sm:p-6">
          <div>
            <h3 className="font-display text-xl font-medium">1. Choose transfer method &amp; pay {priceEgp.toLocaleString('en-US')} EGP</h3>
            <p className="mt-0.5 text-xs text-stone-500">
              Send {priceEgp.toLocaleString('en-US')} EGP to one of Zahya&apos;s official payout accounts below.
            </p>
          </div>

          {!anyMethodConfigured && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-950">
              Zahya payment handles are not set up in Superadmin yet. Ask the platform admin to enter InstaPay, Vodafone Cash, or Bankak details in Superadmin → Pro Upgrades.
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-3">
            {PRO_PAYMENT_METHODS.map((method) => {
              const configured = hasPaymentMethodConfigured(settings, method);
              const active = paymentMethod === method;
              const accountValue =
                method === 'instapay'
                  ? settings.instapayHandle
                  : method === 'vodafone_cash'
                    ? settings.vodafoneCashNumber
                    : settings.bankakAccount;
              const subLabel =
                method === 'bankak' && settings.bankakAccountName
                  ? settings.bankakAccountName
                  : '';

              return (
                <div
                  key={method}
                  role="button"
                  tabIndex={0}
                  onClick={() => setPaymentMethod(method)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setPaymentMethod(method);
                    }
                  }}
                  className={`cursor-pointer rounded-xl border p-3.5 transition ${
                    active
                      ? 'border-ink bg-stone-50 ring-1 ring-ink'
                      : 'border-stone-200 bg-white hover:border-stone-300'
                  } ${!configured ? 'opacity-65' : ''}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-ink">{proPaymentMethodLabel(method)}</span>
                    <span
                      className={`h-3.5 w-3.5 rounded-full border ${
                        active ? 'border-ink bg-ink' : 'border-stone-300 bg-white'
                      }`}
                    />
                  </div>
                  {configured ? (
                    <div className="mt-2 space-y-1">
                      <p className="break-all font-mono text-xs font-semibold text-ink">{accountValue}</p>
                      {subLabel && <p className="text-[11px] text-stone-500">{subLabel}</p>}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          copyValue(method, accountValue, e.currentTarget);
                        }}
                        className="mt-1 inline-flex items-center gap-1 rounded-md border border-stone-200 bg-white px-2 py-1 text-[10px] font-semibold text-stone-700 hover:bg-stone-50"
                      >
                        {copiedKey === method ? <Check size={10} /> : <Copy size={10} />}
                        {copiedKey === method ? 'Copied!' : 'Copy'}
                      </button>
                    </div>
                  ) : (
                    <p className="mt-2 text-[11px] text-stone-400">Not configured yet</p>
                  )}
                </div>
              );
            })}
          </div>

          {settings.paymentNotes && (
            <p className="rounded-xl border border-stone-200 bg-stone-50 px-3.5 py-2.5 text-xs text-stone-700">
              <b>Note from Zahya:</b> {settings.paymentNotes}
            </p>
          )}

          <div className="space-y-4 border-t border-stone-100 pt-4">
            <div>
              <h3 className="font-display text-xl font-medium">2. Upload your transfer receipt</h3>
              <p className="mt-0.5 text-xs text-stone-500">
                Upload a clear screenshot from {proPaymentMethodLabel(paymentMethod)} showing the amount ({priceEgp.toLocaleString('en-US')} EGP).
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-4">
              <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-stone-300 bg-stone-50 px-4 py-2.5 text-xs font-semibold text-ink hover:bg-stone-100">
                <Upload size={14} />
                <span>{uploading ? 'Uploading screenshot…' : receiptUrl ? 'Change Receipt Image' : 'Upload Receipt Screenshot'}</span>
                <input
                  type="file"
                  accept="image/*"
                  disabled={uploading || submitting}
                  className="sr-only"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void uploadReceipt(f);
                  }}
                />
              </label>

              {receiptUrl && (
                <div className="flex items-center gap-2.5">
                  <img
                    src={receiptUrl}
                    alt="Uploaded receipt preview"
                    className="h-16 w-16 rounded-xl border border-stone-200 object-cover"
                  />
                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                    <Check size={14} /> Screenshot ready
                  </span>
                </div>
              )}
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="field-label">Sender Phone / InstaPay / Reference (optional)</label>
                <input
                  value={senderReference}
                  onChange={(e) => setSenderReference(e.target.value)}
                  maxLength={120}
                  placeholder="e.g. 0128... or sender@instapay"
                  className="field-input text-xs"
                />
              </div>
              <div>
                <label className="field-label">Note for verification (optional)</label>
                <input
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  maxLength={350}
                  placeholder="Transfer time or sender name"
                  className="field-input text-xs"
                />
              </div>
            </div>

            {error && (
              <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-800">
                {error}
              </p>
            )}
            {notice && (
              <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-semibold text-emerald-800">
                {notice}
              </p>
            )}

            <button
              type="submit"
              disabled={submitting || uploading || !receiptUrl || !selectedMethodConfigured}
              className="primary-button w-full bg-ink text-xs"
            >
              <ShieldCheck size={15} />
              {submitting
                ? 'Submitting Receipt…'
                : isProActive
                  ? 'Submit Renewal Receipt (30 Days)'
                  : 'Submit Receipt & Request Pro Unlock'}
            </button>
          </div>
        </form>
      </div>
    </main>
  );
}
