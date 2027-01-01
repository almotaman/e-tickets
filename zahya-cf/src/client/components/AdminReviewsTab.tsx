import { MessageSquareHeart, RefreshCw, Star } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { AdminReviewsResponse } from '../../shared/types.ts';

type AuthedFetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export function AdminReviewsTab({ adminFetch }: { adminFetch: AuthedFetcher }) {
  const [data, setData] = useState<AdminReviewsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<'all' | 'amazing' | 'fine' | 'feedback'>('all');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await adminFetch('/api/admin/reviews', { cache: 'no-store' });
      if (res.ok) {
        setData((await res.json()) as AdminReviewsResponse);
      }
    } finally {
      setLoading(false);
    }
  }, [adminFetch]);

  useEffect(() => {
    void load();
  }, [load]);

  const reviews = (data?.reviews ?? []).filter((r) => filter === 'all' || r.ratingBucket === filter);
  const summary = data?.summary ?? { total: 0, averageScore: 0, amazingCount: 0, fineCount: 0, feedbackCount: 0 };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-display text-2xl font-medium text-ink">Client Reviews &amp; Feedback</h2>
          <p className="text-xs text-stone-500">
            Collected automatically via Zahya WhatsApp after completed appointments.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-3 text-xs font-semibold text-ink hover:bg-stone-50"
        >
          <RefreshCw size={13} className={loading ? 'animate-spin' : ''} /> Refresh
        </button>
      </div>

      {/* Summary KPIs */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="surface-card p-4">
          <p className="text-[11px] font-medium text-stone-500">Average Rating</p>
          <p className="mt-1 flex items-center gap-1.5 font-display text-2xl font-medium text-ink tabular-nums">
            <Star size={18} className="fill-amber-500 text-amber-500" />
            {summary.total > 0 ? summary.averageScore.toFixed(1) : '—'}
          </p>
        </div>
        <div className="surface-card p-4">
          <p className="text-[11px] font-medium text-stone-500">Amazing (5★)</p>
          <p className="mt-1 font-display text-2xl font-medium text-ink tabular-nums">
            {summary.amazingCount}
          </p>
        </div>
        <div className="surface-card p-4">
          <p className="text-[11px] font-medium text-stone-500">Fine (3★)</p>
          <p className="mt-1 font-display text-2xl font-medium text-ink tabular-nums">
            {summary.fineCount}
          </p>
        </div>
        <div className="surface-card p-4">
          <p className="text-[11px] font-medium text-stone-500">Private Feedback</p>
          <p className="mt-1 font-display text-2xl font-medium text-ink tabular-nums">
            {summary.feedbackCount}
          </p>
        </div>
      </div>

      {/* Filter Pills */}
      <div className="flex flex-wrap gap-1.5">
        {(
          [
            ['all', `All (${summary.total})`],
            ['amazing', `Amazing (${summary.amazingCount})`],
            ['fine', `Fine (${summary.fineCount})`],
            ['feedback', `Needs Improvement (${summary.feedbackCount})`],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setFilter(id)}
            className={`rounded-full border px-3.5 py-1.5 text-xs font-semibold transition ${
              filter === id
                ? 'border-ink bg-ink text-white'
                : 'border-stone-200 bg-white text-stone-600 hover:text-ink'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Reviews List */}
      <div className="surface-card divide-y divide-stone-100">
        {loading && !data ? (
          <div className="space-y-3 p-5">
            <div className="h-14 animate-pulse rounded-lg bg-stone-100" />
            <div className="h-14 animate-pulse rounded-lg bg-stone-100" />
          </div>
        ) : reviews.length === 0 ? (
          <div className="p-10 text-center text-xs text-stone-500 space-y-1.5">
            <MessageSquareHeart size={24} className="mx-auto text-stone-300" />
            <p className="text-sm font-semibold text-ink">No client reviews yet</p>
            <p className="text-stone-400">
              After clients finish an appointment, Zahya automatically asks for their rating and feedback on WhatsApp.
            </p>
          </div>
        ) : (
          reviews.map((rev) => (
            <div key={rev.id} className="p-4 space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-ink">{rev.clientName || 'Client'}</span>
                  <span className="inline-flex items-center gap-1 rounded border border-stone-200 bg-stone-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-stone-700">
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        rev.ratingBucket === 'amazing'
                          ? 'bg-emerald-600'
                          : rev.ratingBucket === 'fine'
                            ? 'bg-amber-500'
                            : 'bg-rose-600'
                      }`}
                    />
                    {rev.ratingBucket === 'amazing'
                      ? 'Amazing (5★)'
                      : rev.ratingBucket === 'fine'
                        ? 'Fine (3★)'
                        : 'Needs Improvement'}
                  </span>
                </div>
                <span className="text-[11px] text-stone-400 tabular-nums">
                  {new Date(rev.createdAt).toLocaleDateString()}
                </span>
              </div>
              <p className="text-xs text-stone-500">{rev.serviceSummary}</p>
              {rev.commentText ? (
                <p dir="auto" className="rounded-lg border border-stone-200 bg-stone-50/70 p-2.5 text-xs text-ink">
                  {rev.commentText}
                </p>
              ) : (
                <p className="text-[11px] italic text-stone-400">
                  Rating received — awaiting optional written comment.
                </p>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
