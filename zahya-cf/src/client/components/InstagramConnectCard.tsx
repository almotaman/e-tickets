import { Crown, Instagram, Lock, RefreshCw, Unplug } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { PRO_PLAN_PRICE_EGP } from '../../shared/proPlan.ts';
import type { InstagramConnectionStatus } from '../../shared/types.ts';

type AuthedFetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export function InstagramConnectCard({
  storeName,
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
  const effectiveIsPro = hqMode ? true : isPro;
  const [status, setStatus] = useState<InstagramConnectionStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const loadStatus = useCallback(
    async (sync = false) => {
      setLoading(true);
      try {
        const extra = sync && igSyncQuery ? `&${igSyncQuery}` : '';
        const res = await adminFetch(`${cleanApiBase}/status${sync ? `?sync=1${extra}` : ''}`, {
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
    [adminFetch, cleanApiBase, igSyncQuery],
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
        body: '{}',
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
        throw new Error(data.error || 'Could not start Instagram authorization.');
      }
      window.location.href = data.connectUrl;
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Instagram connection failed.');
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
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error || 'Could not disconnect Instagram.');
      await loadStatus(false);
      if (onStatusChanged) await onStatusChanged('Instagram disconnected.');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Disconnect failed.');
    } finally {
      setBusy(false);
    }
  }

  const isConnected = Boolean(status?.connected);

  return (
    <section className="rounded-2xl border border-stone-200 bg-white p-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-stone-200 bg-stone-50 text-ink">
            <Instagram size={18} />
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-xl font-medium">
                {hqMode ? 'Zahya Official Instagram' : 'Connect Instagram'}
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
                ? 'Automate merchant onboarding DMs, Comment-to-DM replies, Story Reply promos, and Ice Breakers directly from Zahya’s official Instagram account.'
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
            {effectiveIsPro ? <Instagram size={14} /> : <Lock size={14} />}
            {!effectiveIsPro
              ? `Upgrade to Connect Instagram (${PRO_PLAN_PRICE_EGP.toLocaleString('en-US')} EGP/mo)`
              : busy
                ? 'Opening…'
                : isConnected
                  ? 'Reconnect'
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
    </section>
  );
}
