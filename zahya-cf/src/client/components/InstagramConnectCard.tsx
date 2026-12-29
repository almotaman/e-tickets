import { Crown, Instagram, Lock, MessageCircle, RefreshCw, Unplug } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { PRO_PLAN_PRICE_EGP } from '../../shared/proPlan.ts';
import type { DmChannelPlatform, InstagramConnectionStatus } from '../../shared/types.ts';

type AuthedFetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export function InstagramConnectCard({
  storeName,
  platform = 'instagram',
  isPro = false,
  proExpiresAt = '',
  onOpenUpgrade,
  adminFetch,
  igCallback = false,
  igSyncQuery = '',
  apiBase = '/api/integrations/zernio',
  hqMode = false,
  onStatusChanged,
  onError,
}: {
  storeName: string;
  platform?: DmChannelPlatform;
  isPro?: boolean;
  proExpiresAt?: string;
  onOpenUpgrade?: () => void;
  adminFetch: AuthedFetcher;
  igCallback?: boolean;
  igSyncQuery?: string;
  apiBase?: string;
  hqMode?: boolean;
  onStatusChanged?: (msg: string) => Promise<void>;
  onError: (msg: string) => void;
}) {
  const cleanApiBase = apiBase.replace(/\/+$/, '');
  const isWhatsapp = platform === 'whatsapp';
  const platName = isWhatsapp ? 'WhatsApp' : 'Instagram';
  const effectiveIsPro = hqMode ? true : isPro;
  const [status, setStatus] = useState<InstagramConnectionStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const loadStatus = useCallback(
    async (sync = false) => {
      setLoading(true);
      try {
        const params = new URLSearchParams();
        params.set('platform', platform);
        if (sync) params.set('sync', '1');
        const extra = sync && igSyncQuery ? `&${igSyncQuery}` : '';
        const res = await adminFetch(`${cleanApiBase}/status?${params.toString()}${extra}`, {
          cache: 'no-store',
        });
        if (res.ok) {
          const data = (await res.json()) as InstagramConnectionStatus;
          setStatus(data);
        }
      } catch {
        // Keep last state cleanly on transient error.
      } finally {
        setLoading(false);
      }
    },
    [adminFetch, cleanApiBase, igSyncQuery, platform],
  );

  useEffect(() => {
    void loadStatus(igCallback);
  }, [igCallback, loadStatus]);

  async function handleConnect() {
    if (!effectiveIsPro) {
      onOpenUpgrade?.();
      return;
    }
    if (busy) return;
    setBusy(true);
    onError('');
    try {
      const res = await adminFetch(`${cleanApiBase}/connect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ platform }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        connectUrl?: string;
        code?: string;
        error?: string;
      };
      if (res.status === 402 || data.code === 'pro_required') {
        onOpenUpgrade?.();
        return;
      }
      if (!res.ok || !data.connectUrl) {
        throw new Error(data.error || `Could not start ${platName} authorization.`);
      }
      window.location.href = data.connectUrl;
    } catch (err) {
      onError(err instanceof Error ? err.message : `${platName} connection failed.`);
      setBusy(false);
    }
  }

  async function handleDisconnect() {
    if (busy) return;
    setBusy(true);
    onError('');
    try {
      const res = await adminFetch(`${cleanApiBase}/disconnect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ platform }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error || `Could not disconnect ${platName}.`);
      await loadStatus(false);
      if (onStatusChanged) await onStatusChanged(`${platName} disconnected.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Disconnect failed.');
    } finally {
      setBusy(false);
    }
  }

  const isConnected = Boolean(status?.connected);
  const quota = isWhatsapp ? status?.whatsappQuota : undefined;
  const quotaLimit = Math.max(1, quota?.monthlyLimit ?? 1000);
  const quotaUsed = Math.max(0, quota?.usedCount ?? 0);
  const quotaRemaining = Math.max(0, quota?.remainingCount ?? quotaLimit);
  const quotaOverage = Math.max(0, quota?.overageCount ?? 0);
  const quotaPct = Math.min(100, Math.round((quotaUsed / quotaLimit) * 1000) / 10);
  const quotaTierState: 'healthy' | 'warning' | 'critical' =
    quotaRemaining === 0 ? 'critical' : quotaRemaining <= 200 ? 'warning' : 'healthy';
  const resetDateLabel = (() => {
    if (!quota?.resetsAt) return '';
    const d = new Date(quota.resetsAt);
    return Number.isNaN(d.getTime())
      ? ''
      : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  })();
  const syncedLabel = (() => {
    if (!quota?.syncedAt) return '';
    const d = new Date(quota.syncedAt);
    return Number.isNaN(d.getTime())
      ? ''
      : d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
  })();

  return (
    <section className="rounded-2xl border border-stone-200 bg-white p-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-stone-200 bg-stone-50 text-ink">
            {isWhatsapp ? <MessageCircle size={18} /> : <Instagram size={18} />}
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-xl font-medium">
                {hqMode
                  ? `Zahya Official ${platName}`
                  : isWhatsapp
                    ? 'Connect WhatsApp Business'
                    : 'Connect Instagram'}
              </h2>
              <span
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${
                  effectiveIsPro
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                    : 'border-amber-300 bg-amber-50 text-amber-900'
                }`}
              >
                {effectiveIsPro ? <Crown size={11} /> : <Lock size={11} />}
                {hqMode
                  ? 'Official HQ Slot'
                  : effectiveIsPro
                    ? `Pro Active${proExpiresAt ? ` · until ${proExpiresAt.slice(0, 10)}` : ''}`
                    : `Pro · ${PRO_PLAN_PRICE_EGP.toLocaleString('en-US')} EGP/mo`}
              </span>
              {effectiveIsPro && (
                <span
                  className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                    loading
                      ? 'border-stone-200 bg-stone-50 text-stone-500'
                      : isConnected
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                        : 'border-stone-200 bg-stone-50 text-stone-600'
                  }`}
                >
                  {loading
                    ? 'Checking…'
                    : isConnected
                      ? `Connected${status?.igHandle ? ` · ${status.igHandle}` : ''}`
                      : status?.status === 'connecting'
                        ? 'Authorization pending'
                        : 'Not connected'}
                </span>
              )}
            </div>
            <p className="mt-1 text-xs leading-5 text-stone-600">
              {hqMode
                ? `Automate merchant onboarding messages and interactive menus directly from Zahya’s official ${platName} account.`
                : isWhatsapp
                  ? (
                    <>
                      Link your existing WhatsApp Business app via Coexistence QR for <b>{storeName}</b>. Customers keep calling and texting your usual number while Zahya automates 3-button menus, cancel/reschedule, and QR passes.
                      {!effectiveIsPro && (
                        <span className="ml-1 font-semibold text-amber-900">
                          Upgrade to Zahya Pro ({PRO_PLAN_PRICE_EGP.toLocaleString('en-US')} EGP/month) and submit your receipt to unlock (includes Meta&apos;s 1,000 free monthly service messages counter).
                        </span>
                      )}
                    </>
                  )
                  : (
                    <>
                      Automate DMs, Comment-to-DM replies, Story Reply Offer promos, and Instagram Ice Breakers for <b>{storeName}</b>.
                      {!effectiveIsPro && (
                        <span className="ml-1 font-semibold text-amber-900">
                          Upgrade to Zahya Pro ({PRO_PLAN_PRICE_EGP.toLocaleString('en-US')} EGP/month) and submit your receipt to unlock.
                        </span>
                      )}
                    </>
                  )}
            </p>
            {isWhatsapp && !isConnected && effectiveIsPro && (
              <p className="mt-1.5 rounded-lg border border-emerald-200 bg-emerald-50/70 px-2.5 py-1.5 text-[11px] leading-4 text-emerald-950">
                Requires the <b>WhatsApp Business mobile app (v2.24.17+)</b> and a Meta Business Portfolio. When onboarding opens, scan the QR code shown inside Meta&apos;s window from your WhatsApp Business phone app.
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {effectiveIsPro && (
            <button
              type="button"
              disabled={loading || busy}
              onClick={() => void loadStatus(true)}
              className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-stone-200 px-3 text-xs font-medium text-stone-700 hover:bg-stone-50 disabled:opacity-50"
            >
              <RefreshCw size={13} className={loading ? 'animate-spin' : ''} /> Refresh
            </button>
          )}

          <button
            type="button"
            disabled={busy}
            onClick={() => void handleConnect()}
            className="primary-button min-h-10 bg-ink px-4 py-2 text-xs"
          >
            {effectiveIsPro ? (isWhatsapp ? <MessageCircle size={14} /> : <Instagram size={14} />) : <Lock size={14} />}
            {!effectiveIsPro
              ? `Upgrade to Connect ${platName} (${PRO_PLAN_PRICE_EGP.toLocaleString('en-US')} EGP/mo)`
              : busy
                ? 'Opening…'
                : isConnected
                  ? 'Reconnect'
                  : isWhatsapp
                    ? 'Connect WhatsApp (QR)'
                    : 'Connect Instagram'}
          </button>

          {effectiveIsPro && (isConnected || status?.status === 'connecting') && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleDisconnect()}
              className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 text-xs font-semibold text-rose-800 hover:bg-rose-100 disabled:opacity-50"
            >
              <Unplug size={13} /> Disconnect
            </button>
          )}
        </div>
      </div>

      {isWhatsapp && effectiveIsPro && (
        <div
          className={`rounded-xl border p-4 space-y-2.5 ${
            quotaTierState === 'critical'
              ? 'border-rose-200 bg-rose-50/60'
              : quotaTierState === 'warning'
                ? 'border-amber-200 bg-amber-50/60'
                : 'border-stone-200 bg-stone-50/70'
          }`}
        >
          {!quota ? (
            <p className="text-xs text-stone-500">
              {loading ? 'Loading monthly 1,000 service message counter…' : 'Monthly counter ready once refreshed.'}
            </p>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold text-ink">
                    Monthly Free WhatsApp Replies ({quota.periodMonth})
                  </span>
                  {resetDateLabel && (
                    <span className="rounded-full border border-stone-200 bg-white px-2 py-0.5 text-[10px] font-medium text-stone-600">
                      Resets {resetDateLabel}
                    </span>
                  )}
                  {quota.qualityRating && (
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                        quota.qualityRating === 'GREEN'
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                          : quota.qualityRating === 'YELLOW'
                            ? 'border-amber-200 bg-amber-50 text-amber-900'
                            : quota.qualityRating === 'RED'
                              ? 'border-rose-200 bg-rose-50 text-rose-800'
                              : 'border-stone-200 bg-white text-stone-600'
                      }`}
                    >
                      Quality: {quota.qualityRating}
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-medium text-stone-600">
                    <b>{quotaUsed.toLocaleString('en-US')}</b> / {quotaLimit.toLocaleString('en-US')} used ({quotaPct}%)
                  </span>
                  <span
                    className={`rounded-full border px-2.5 py-0.5 text-xs font-bold ${
                      quotaTierState === 'critical'
                        ? 'border-rose-300 bg-rose-100 text-rose-900'
                        : quotaTierState === 'warning'
                          ? 'border-amber-300 bg-amber-100 text-amber-950'
                          : 'border-emerald-300 bg-emerald-100 text-emerald-900'
                    }`}
                  >
                    {quotaOverage > 0
                      ? `0 left · +${quotaOverage.toLocaleString('en-US')} over 1,000`
                      : `${quotaRemaining.toLocaleString('en-US')} left`}
                  </span>
                </div>
              </div>

              <div
                className="h-2.5 w-full overflow-hidden rounded-full bg-stone-200"
                role="progressbar"
                aria-valuenow={Math.min(quotaLimit, quotaUsed)}
                aria-valuemin={0}
                aria-valuemax={quotaLimit}
                aria-label="Monthly WhatsApp 1,000 free replies usage"
              >
                <div
                  className={`h-full rounded-full transition-all duration-300 ${
                    quotaTierState === 'critical'
                      ? 'bg-rose-600'
                      : quotaTierState === 'warning'
                        ? 'bg-amber-500'
                        : 'bg-emerald-600'
                  }`}
                  style={{ width: `${quotaPct}%` }}
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-stone-600">
                <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span>
                    Zahya sent: <b className="text-ink">{quota.zahyaLoggedUsed.toLocaleString('en-US')}</b>
                  </span>
                  <span>·</span>
                  <span>
                    Active chats: <b className="text-ink">{quota.activeConversationsMonth.toLocaleString('en-US')}</b>
                  </span>
                  {quota.metaReportedUsed !== null ? (
                    <>
                      <span>·</span>
                      <span>
                        Meta analytics: <b className="text-ink">{quota.metaReportedUsed.toLocaleString('en-US')}</b>
                      </span>
                    </>
                  ) : (
                    <>
                      <span>·</span>
                      <span>Tracked live from Zahya dispatches</span>
                    </>
                  )}
                  {quota.metaCost > 0 && (
                    <>
                      <span>·</span>
                      <span>
                        Est. Meta fee: <b className="text-ink">{quota.metaCost} {quota.metaCurrency || 'USD'}</b>
                      </span>
                    </>
                  )}
                </span>
                {syncedLabel && <span className="text-stone-500">Meta synced {syncedLabel}</span>}
              </div>

              {quotaTierState !== 'healthy' ? (
                <p
                  className={`text-[11px] leading-4 font-medium ${
                    quotaTierState === 'critical' ? 'text-rose-900' : 'text-amber-900'
                  }`}
                >
                  {quotaTierState === 'critical'
                    ? 'You have used all 1,000 free monthly service replies. Make sure a valid card is added in Meta Business Suite so Meta continues delivering automated replies.'
                    : 'Approaching Meta’s 1,000 free monthly replies limit. Add/verify a payment method in Meta Business Suite before hitting 1,000 to prevent delivery pauses.'}
                </p>
              ) : (
                <p className="text-[11px] leading-4 text-stone-500">
                  Meta grants 1,000 free service replies per calendar month per WhatsApp Business number inside 24-hour customer windows (incoming client messages &amp; mobile app replies stay free).
                </p>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
