import { Check, Copy, ExternalLink, Instagram, MessageSquareText, Sparkles } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { resolveZahyaHqTargetUrl } from '../../shared/zahyaHq.ts';
import type { DmHandoffThread, Provider, Service } from '../../shared/types.ts';
import { LiveDmChatCard } from './AdminScheduleCalendar.tsx';
import { IgGrowthPanel } from './IgGrowthPanel.tsx';
import { InstagramConnectCard } from './InstagramConnectCard.tsx';

type AuthedFetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

interface SuperadminIgOverviewResponse {
  hqProvider: Provider;
  hqDestinations: Service[];
  handoffs: DmHandoffThread[];
}

export function SuperadminInstagramTab({
  authedFetch,
  igCallback,
  igSyncQuery,
  onClearIgCallback,
  onNotice,
  onError,
}: {
  authedFetch: AuthedFetcher;
  igCallback: boolean;
  igSyncQuery: string;
  onClearIgCallback: () => void;
  onNotice: (msg: string) => void;
  onError: (msg: string) => void;
}) {
  const [overview, setOverview] = useState<SuperadminIgOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [copiedId, setCopiedId] = useState('');
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [sendingThreadId, setSendingThreadId] = useState('');
  const [resumingThreadId, setResumingThreadId] = useState('');
  const [replyFeedback, setReplyFeedback] = useState<
    Record<string, { kind: 'success' | 'error'; text: string }>
  >({});

  const loadHqOverview = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!opts?.silent) setLoading(true);
      try {
        const res = await authedFetch('/api/superadmin/ig/overview', { cache: 'no-store' });
        if (!res.ok) {
          const payload = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(payload.error || 'Could not load Zahya HQ Instagram workspace.');
        }
        const json = (await res.json()) as SuperadminIgOverviewResponse;
        setOverview(json);
      } catch (err) {
        if (!opts?.silent) {
          onError(err instanceof Error ? err.message : 'Failed to load Zahya HQ Instagram.');
        }
      } finally {
        if (!opts?.silent) setLoading(false);
      }
    },
    [authedFetch, onError],
  );

  useEffect(() => {
    void loadHqOverview();
  }, [loadHqOverview]);

  // Live 3s refresh for incoming onboarding DM chats while visible
  useEffect(() => {
    const id = window.setInterval(() => {
      if (!document.hidden) {
        void loadHqOverview({ silent: true });
      }
    }, 3_000);
    return () => window.clearInterval(id);
  }, [loadHqOverview]);

  const offers = useMemo(
    () => (overview?.hqDestinations ?? []).filter((d) => d.itemType === 'offer'),
    [overview?.hqDestinations],
  );
  const services = useMemo(
    () => (overview?.hqDestinations ?? []).filter((d) => d.itemType !== 'offer'),
    [overview?.hqDestinations],
  );
  const handoffs = overview?.handoffs ?? [];

  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://www.zahya.tech';
  const trackedLinks = useMemo(
    () => [
      {
        id: 'hq_create_store',
        label: 'Free Signup Link',
        url: resolveZahyaHqTargetUrl(origin, 'hq_create_store', 'ig_dm'),
      },
      {
        id: 'hq_pro_plan',
        label: 'Zahya Pro Upgrade Link',
        url: resolveZahyaHqTargetUrl(origin, 'hq_pro_plan', 'ig_dm'),
      },
      {
        id: 'hq_browse_directory',
        label: 'Live Stores Demo Link',
        url: resolveZahyaHqTargetUrl(origin, 'hq_browse_directory', 'ig_dm'),
      },
    ],
    [origin],
  );

  async function copyTrackedLink(id: string, url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((cur) => (cur === id ? '' : cur)), 1800);
    } catch {
      onError('Could not copy link to clipboard.');
    }
  }

  function appendSnippetToDraft(threadId: string, snippet: string) {
    setReplyDrafts((prev) => {
      const current = prev[threadId] ?? '';
      const next = current ? `${current.trimEnd()}\n${snippet}` : snippet;
      return { ...prev, [threadId]: next.slice(0, 900) };
    });
  }

  async function sendHqDmReply(threadId: string, message: string) {
    setSendingThreadId(threadId);
    setReplyFeedback((prev) => {
      const next = { ...prev };
      delete next[threadId];
      return next;
    });
    try {
      const res = await authedFetch(
        `/api/superadmin/ig/dm-handoffs/${encodeURIComponent(threadId)}/reply`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message }),
        },
      );
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setReplyFeedback((prev) => ({
          ...prev,
          [threadId]: {
            kind: 'error',
            text: data.error || 'Could not send Instagram DM.',
          },
        }));
        return;
      }
      setReplyDrafts((prev) => ({ ...prev, [threadId]: '' }));
      setReplyFeedback((prev) => ({
        ...prev,
        [threadId]: {
          kind: 'success',
          text: 'Sent via Instagram DM · AI stays paused.',
        },
      }));
      await loadHqOverview({ silent: true });
    } catch (err) {
      setReplyFeedback((prev) => ({
        ...prev,
        [threadId]: {
          kind: 'error',
          text: err instanceof Error ? err.message : 'Failed to send reply.',
        },
      }));
    } finally {
      setSendingThreadId('');
    }
  }

  async function resumeHqAi(threadId: string) {
    setResumingThreadId(threadId);
    try {
      const res = await authedFetch(
        `/api/superadmin/ig/dm-handoffs/${encodeURIComponent(threadId)}/resume`,
        { method: 'POST' },
      );
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error || 'Could not resume AI.');
      onNotice('AI onboarding resumed for this lead.');
      await loadHqOverview({ silent: true });
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Resume failed.');
    } finally {
      setResumingThreadId('');
    }
  }

  return (
    <div className="space-y-6">
      <InstagramConnectCard
        storeName="Zahya HQ"
        isPro
        hqMode
        apiBase="/api/superadmin/ig/zernio"
        adminFetch={authedFetch}
        igCallback={igCallback}
        igSyncQuery={igSyncQuery}
        onStatusChanged={async (msg) => {
          onClearIgCallback();
          onNotice(msg);
          await loadHqOverview({ silent: true });
        }}
        onError={onError}
      />

      {/* Quick Tracked SaaS Funnel Links */}
      <section className="rounded-2xl border border-stone-200 bg-white p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="flex items-center gap-1.5 text-sm font-semibold text-ink">
              <Sparkles size={14} className="text-amber-600" /> Tracked Zahya Onboarding Links (Pixel UTM Ready)
            </h3>
            <p className="text-xs text-stone-500">
              Every DM, Story reply, and Comment rule automatically links business owners to these tracked URLs so conversions show in Superadmin Analytics.
            </p>
          </div>
        </div>
        <div className="grid gap-2.5 md:grid-cols-3">
          {trackedLinks.map((item) => (
            <div
              key={item.id}
              className="flex items-center justify-between gap-2 rounded-xl border border-stone-200 bg-stone-50/70 px-3 py-2"
            >
              <div className="min-w-0">
                <p className="text-xs font-semibold text-ink">{item.label}</p>
                <p className="truncate font-mono text-[10.5px] text-stone-500">{item.url}</p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() => void copyTrackedLink(item.id, item.url)}
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 text-[11px] font-medium text-ink hover:bg-stone-100"
                >
                  {copiedId === item.id ? <Check size={12} className="text-emerald-600" /> : <Copy size={12} />}
                  {copiedId === item.id ? 'Copied' : 'Copy'}
                </button>
                <a
                  href={item.url}
                  target="_blank"
                  rel="noreferrer"
                  className="grid h-8 w-8 place-items-center rounded-lg border border-stone-200 bg-white text-stone-600 hover:text-ink"
                  aria-label={`Open ${item.label}`}
                >
                  <ExternalLink size={12} />
                </a>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Live Onboarding Leads Chat */}
      <section className="rounded-2xl border border-stone-200 bg-white p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-2 font-display text-xl font-medium">
              <MessageSquareText size={18} /> Live Onboarding Leads Inbox ({handoffs.length})
            </h3>
            <p className="text-xs text-stone-500">
              When a business owner taps &ldquo;Talk to Team&rdquo; or asks a sales question on @zahya, chat back and forth live here and insert tracked signup/Pro links in 1 click.
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-800">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-600 animate-pulse" />
            Auto-syncing every 3s
          </span>
        </div>

        {loading && !overview ? (
          <div className="h-32 animate-pulse rounded-xl bg-stone-100" />
        ) : handoffs.length === 0 ? (
          <div className="rounded-xl border border-dashed border-stone-200 bg-stone-50/70 p-6 text-center space-y-1.5">
            <p className="inline-flex items-center gap-1.5 text-xs font-semibold text-stone-700">
              <Instagram size={14} /> No active sales handoffs yet
            </p>
            <p className="text-xs text-stone-500">
              Leads asking sales questions or tapping &ldquo;Talk to Team&rdquo; in Instagram DMs will appear live right here.
            </p>
          </div>
        ) : (
          <div className="grid gap-4 lg:grid-cols-2">
            {handoffs.map((thread) => (
              <LiveDmChatCard
                key={thread.id}
                thread={thread}
                draft={replyDrafts[thread.id] ?? ''}
                isSending={sendingThreadId === thread.id}
                isResuming={resumingThreadId === thread.id}
                feedback={replyFeedback[thread.id]}
                canManageBookings={false}
                quickSnippets={[
                  {
                    label: '+ Insert Free Signup Link',
                    onInsert: () =>
                      appendSnippetToDraft(
                        thread.id,
                        resolveZahyaHqTargetUrl(origin, 'hq_create_store', 'ig_dm'),
                      ),
                  },
                  {
                    label: '+ Insert Pro Link',
                    onInsert: () =>
                      appendSnippetToDraft(
                        thread.id,
                        resolveZahyaHqTargetUrl(origin, 'hq_pro_plan', 'ig_dm'),
                      ),
                  },
                ]}
                onDraftChange={(val) => {
                  setReplyDrafts((prev) => ({ ...prev, [thread.id]: val }));
                  setReplyFeedback((prev) => {
                    if (prev[thread.id]?.kind !== 'success') return prev;
                    const next = { ...prev };
                    delete next[thread.id];
                    return next;
                  });
                }}
                onClearFeedback={() =>
                  setReplyFeedback((prev) => {
                    const next = { ...prev };
                    delete next[thread.id];
                    return next;
                  })
                }
                onSend={(message) => sendHqDmReply(thread.id, message)}
                onResume={() => void resumeHqAi(thread.id)}
              />
            ))}
          </div>
        )}
      </section>

      {overview?.hqProvider && (
        <IgGrowthPanel
          provider={overview.hqProvider}
          offers={offers}
          services={services}
          isPro
          hqMode
          apiBase="/api/superadmin/ig/growth"
          dmTemplatesApiBase="/api/superadmin/ig/dm-templates"
          onOpenUpgrade={() => {}}
          adminFetch={authedFetch}
          onSaved={async (msg) => {
            onNotice(msg);
            await loadHqOverview({ silent: true });
          }}
          onError={onError}
        />
      )}
    </div>
  );
}
