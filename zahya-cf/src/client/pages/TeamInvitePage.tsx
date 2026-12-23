import { Show, SignIn, UserButton, useAuth, useUser } from '@clerk/react';
import { ArrowRight, CheckCircle2, Shield, Sparkles, Users } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { STORE_PERMISSIONS } from '../../shared/staffAllocation.ts';
import type { PublicTeamInvitePreview } from '../../shared/types.ts';
import { fetchWithClerk } from '../lib/clerk.ts';

export function TeamInvitePage({ token, navigate }: { token: string; navigate: (to: string) => void }) {
  const { isLoaded, isSignedIn, getToken } = useAuth();
  const { user } = useUser();

  const [invite, setInvite] = useState<PublicTeamInvitePreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [accepting, setAccepting] = useState(false);
  const [acceptedStore, setAcceptedStore] = useState<{ storeName: string; roleName: string } | null>(null);

  const loadInvite = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(`/api/invites/${encodeURIComponent(token)}`, { cache: 'no-store' });
      const data = (await res.json().catch(() => ({}))) as { invite?: PublicTeamInvitePreview; error?: string };
      if (!res.ok || !data.invite) {
        throw new Error(data.error || 'Invite link not found or already used.');
      }
      setInvite(data.invite);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load team invite.');
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void loadInvite();
  }, [loadInvite]);

  async function acceptInvite() {
    if (accepting || !invite) return;
    setAccepting(true);
    setError('');
    try {
      const res = await fetchWithClerk(`/api/invites/${encodeURIComponent(token)}/accept`, getToken, {
        method: 'POST',
      });
      const data = (await res.json().catch(() => ({}))) as {
        accepted?: boolean;
        storeName?: string;
        roleName?: string;
        error?: string;
      };
      if (!res.ok || !data.accepted) {
        throw new Error(data.error || 'Could not accept invite.');
      }
      setAcceptedStore({
        storeName: data.storeName || invite.storeName,
        roleName: data.roleName || invite.roleName,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to accept invitation.');
    } finally {
      setAccepting(false);
    }
  }

  const signedInEmail = user?.primaryEmailAddress?.emailAddress || '';

  return (
    <main className="flex min-h-screen w-full items-center justify-center overflow-x-hidden bg-paper px-3.5 py-8 text-ink sm:px-5 sm:py-10">
      <div className="w-full min-w-0 max-w-lg rounded-2xl border border-stone-200 bg-white p-5 shadow-sm sm:p-8">
        <div className="flex items-center justify-between gap-3">
          <a
            href="/"
            onClick={(e) => {
              e.preventDefault();
              navigate('/');
            }}
            className="text-xs font-medium text-stone-500 hover:text-ink"
          >
            ← Back to Zahya
          </a>
          <Show when="signed-in">
            <UserButton />
          </Show>
        </div>

        {loading ? (
          <div className="mt-6 h-56 animate-pulse rounded-2xl bg-stone-100" />
        ) : acceptedStore ? (
          <div className="mt-6 space-y-5 rounded-2xl border border-emerald-200 bg-emerald-50/70 p-6 text-center">
            <CheckCircle2 size={34} className="mx-auto text-emerald-700" />
            <div className="space-y-1">
              <h1 className="font-display text-2xl font-medium text-emerald-950">
                Welcome to {acceptedStore.storeName}!
              </h1>
              <p className="text-xs text-emerald-900">
                You joined as <b>{acceptedStore.roleName}</b>. Open your studio dashboard to view bookings and tools allowed for your role.
              </p>
            </div>
            <button type="button" onClick={() => navigate('/admin')} className="primary-button w-full bg-ink">
              Open Team Dashboard <ArrowRight size={15} />
            </button>
          </div>
        ) : !invite ? (
          <div className="mt-6 space-y-4 rounded-2xl border border-rose-200 bg-rose-50 p-5 text-center">
            <p className="text-sm font-semibold text-rose-900">{error || 'Invite link expired or already accepted.'}</p>
            <p className="text-xs text-rose-800">
              Already joined earlier? Sign in directly at Business Login. Otherwise, ask the store owner for a new invite link.
            </p>
            <div className="flex flex-wrap justify-center gap-2 pt-1">
              <button type="button" onClick={() => navigate('/admin/login')} className="primary-button bg-ink text-xs">
                Open Business Login
              </button>
              <button
                type="button"
                onClick={() => navigate('/')}
                className="rounded-xl border border-stone-200 bg-white px-4 py-2 text-xs font-semibold text-ink hover:bg-stone-50"
              >
                Explore Zahya
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-4 space-y-5">
            <div className="flex items-center gap-3.5 rounded-2xl border border-stone-200 bg-stone-50 p-4">
              {invite.storeLogoUrl ? (
                <img
                  src={invite.storeLogoUrl}
                  alt={invite.storeName}
                  className="h-12 w-12 shrink-0 rounded-xl border border-stone-200 object-cover"
                />
              ) : (
                <div
                  className="grid h-12 w-12 shrink-0 place-items-center rounded-xl font-display text-lg font-medium text-white"
                  style={{ backgroundColor: invite.storeAccentColor || '#8b5e68' }}
                >
                  {invite.storeName.slice(0, 1).toUpperCase()}
                </div>
              )}
              <div className="min-w-0 flex-1">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-stone-500">Team Invitation</p>
                <h1 className="truncate font-display text-2xl font-medium text-ink">{invite.storeName}</h1>
              </div>
            </div>

            <div className="space-y-2.5 rounded-2xl border border-stone-200 bg-white p-4">
              <p className="text-sm font-medium text-ink">
                Hi <b>{invite.memberName}</b> — you are invited as <b>{invite.roleName}</b>
                {invite.specialty ? ` (${invite.specialty})` : ''}.
              </p>

              <div className="flex flex-wrap gap-1.5">
                {invite.isStaff && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-800">
                    <Sparkles size={11} /> Bookable Specialist
                  </span>
                )}
                {invite.permissions.map((permId) => {
                  const info = STORE_PERMISSIONS.find((p) => p.id === permId);
                  return (
                    <span
                      key={permId}
                      className="inline-flex items-center gap-1 rounded-full border border-stone-200 bg-stone-50 px-2.5 py-0.5 text-[11px] font-medium text-stone-700"
                    >
                      <Shield size={10} className="text-stone-500" />
                      {info?.label ?? permId}
                    </span>
                  );
                })}
              </div>
            </div>

            {invite.isPaused ? (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs font-semibold text-amber-900">
                This team profile is currently paused by the store owner. Ask them to enable it before joining.
              </div>
            ) : invite.alreadyJoined ? (
              <div className="space-y-3 rounded-xl border border-sky-200 bg-sky-50 p-4 text-xs text-sky-900">
                <p className="font-semibold">This invite has already been accepted.</p>
                <button type="button" onClick={() => navigate('/admin')} className="primary-button w-full bg-ink text-xs">
                  Go to Team Dashboard <ArrowRight size={14} />
                </button>
              </div>
            ) : !isLoaded ? (
              <div className="h-56 animate-pulse rounded-2xl bg-stone-100" />
            ) : !isSignedIn ? (
              <div className="space-y-3">
                <div className="flex items-center gap-2 rounded-xl border border-stone-200 bg-stone-50 px-3.5 py-2.5 text-xs font-medium text-stone-700">
                  <Users size={14} className="shrink-0 text-stone-500" />
                  <span>Sign in with Google or email below to activate your access</span>
                </div>
                <div className="flex w-full min-w-0 justify-center">
                  <SignIn
                    routing="hash"
                    fallbackRedirectUrl={window.location.pathname}
                    appearance={{
                      elements: {
                        rootBox: 'w-full max-w-full',
                        cardBox: 'w-full max-w-full shadow-none border border-stone-200',
                      },
                    }}
                  />
                </div>
              </div>
            ) : (
              <div className="space-y-3 rounded-2xl border border-stone-200 bg-stone-50 p-4">
                <p className="text-xs text-stone-700">
                  Signed in as <b>{signedInEmail || 'your Clerk account'}</b>
                </p>
                {error && (
                  <p role="alert" className="rounded-xl bg-rose-50 px-3 py-2.5 text-xs font-semibold text-rose-800">
                    {error}
                  </p>
                )}
                <button
                  type="button"
                  disabled={accepting}
                  onClick={() => void acceptInvite()}
                  className="primary-button w-full bg-ink"
                >
                  {accepting ? 'Joining studio…' : `Accept Invite & Open ${invite.storeName}`}
                  <ArrowRight size={15} />
                </button>
                <p className="text-[11px] text-stone-500">
                  Wrong account? Tap your profile icon at the top-right to switch accounts first.
                </p>
              </div>
            )}
          </div>
        )}
      </div>
    </main>
  );
}
