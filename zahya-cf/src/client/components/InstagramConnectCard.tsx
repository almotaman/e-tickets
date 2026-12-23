import { Instagram, RefreshCw, Unplug } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { InstagramConnectionStatus } from '../../shared/types.ts';

type AuthedFetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export function InstagramConnectCard({
  storeName,
  adminFetch,
  igCallback = false,
  igSyncQuery = '',
  onStatusChanged,
  onError,
}: {
  storeName: string;
  adminFetch: AuthedFetcher;
  igCallback?: boolean;
  igSyncQuery?: string;
  onStatusChanged?: (msg: string) => Promise<void>;
  onError: (msg: string) => void;
}) {
  const [status, setStatus] = useState<InstagramConnectionStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const loadStatus = useCallback(
    async (sync = false) => {
      setLoading(true);
      try {
        const extra = sync && igSyncQuery ? `&${igSyncQuery}` : '';
        const res = await adminFetch(`/api/integrations/zernio/status${sync ? `?sync=1${extra}` : ''}`, {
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
    [adminFetch],
  );

  useEffect(() => {
    void loadStatus(igCallback);
  }, [igCallback, loadStatus]);

  async function handleConnect() {
    if (busy) return;
    setBusy(true);
    onError('');
    try {
      const res = await adminFetch('/api/integrations/zernio/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      const data = (await res.json().catch(() => ({}))) as { connectUrl?: string; error?: string };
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
      const res = await adminFetch('/api/integrations/zernio/disconnect', {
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
              <h2 className="font-display text-xl font-medium">Connect Instagram</h2>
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
            </div>
            <p className="mt-1 text-xs leading-5 text-stone-600">
              Reply automatically to customer DMs for <b>{storeName}</b> with your live services, open slots, and instant booking links.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={loading || busy}
            onClick={() => void loadStatus(true)}
            className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-stone-200 px-3 text-xs font-medium text-stone-700 hover:bg-stone-50 disabled:opacity-50"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} /> Refresh
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => void handleConnect()}
            className="primary-button min-h-10 bg-ink px-4 py-2 text-xs"
          >
            <Instagram size={14} />
            {busy ? 'Opening…' : isConnected ? 'Reconnect' : 'Connect Instagram'}
          </button>

          {(isConnected || status?.status === 'connecting') && (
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
