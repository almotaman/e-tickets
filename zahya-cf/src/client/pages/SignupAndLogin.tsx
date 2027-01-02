import { ArrowRight, CheckCircle2, Store, Ticket } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { beginTrackedPage, trackZahyaEvent } from '../lib/tracking.ts';
import { ConnectedStepRail, LiveInputRequirements } from '../components/MotionPrimitives.tsx';
import { evaluateStudioSignupRequirements } from '../../shared/microinteractions.ts';
import { ScopedSignInCard, ScopedSignUpCard, ScopedUserMenu } from '../components/ScopedAuthUi.tsx';
import { CurrencyPicker } from '../components/CurrencyControls.tsx';
import { fetchWithClerk } from '../lib/clerk.ts';
import { BUSINESS_VERTICALS } from '../lib/i18n.ts';
import { formatStoreSlugBase } from '../../shared/slug.ts';
import { useScopedAuth } from '../lib/scopedAuth.tsx';
import type { CurrencyMode, Provider } from '../../shared/types.ts';

interface AuthMeResponse {
  signedIn: boolean;
  authSource: 'clerk' | 'none';
  clerkUserId: string | null;
  email: string;
  provider: Provider | null;
}

function useAuthMe() {
  const { isLoaded, isSignedIn, getToken, sessionId, user } = useScopedAuth();
  const [me, setMe] = useState<AuthMeResponse | null>(null);
  const [checking, setChecking] = useState(true);

  const refreshMe = useCallback(async () => {
    if (!isLoaded) return;
    setChecking(true);
    try {
      const res = await fetchWithClerk('/api/auth/me', getToken, { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as AuthMeResponse;
        setMe(data);
      } else {
        setMe(null);
      }
    } catch {
      setMe(null);
    } finally {
      setChecking(false);
    }
  }, [getToken, isLoaded, sessionId]);

  useEffect(() => {
    void refreshMe();
  }, [refreshMe, isSignedIn, sessionId]);

  return { isLoaded, isSignedIn, getToken, user, me, checking, refreshMe };
}

export function SignupPage({ navigate }: { navigate: (to: string) => void }) {
  const { isLoaded, isSignedIn, getToken, user, me, checking } = useAuthMe();
  const [name, setName] = useState('');
  const [whatsappNumber, setWhatsappNumber] = useState('');
  const [businessType, setBusinessType] = useState('salon');
  const [currencyMode, setCurrencyMode] = useState<CurrencyMode>('EGP');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    beginTrackedPage({
      scope: 'onboarding',
      eventType: 'signup_view',
      stepName: 'signup_start',
      targetLabel: 'Signup & Onboarding',
    });
  }, []);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await fetchWithClerk('/api/auth/onboarding', getToken, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, whatsappNumber, businessType, currencyMode }),
      });
      const data = (await res.json().catch(() => ({}))) as { provider?: { slug?: string }; error?: string };
      if (!res.ok) throw new Error(data.error || 'Could not create your booking page.');
      trackZahyaEvent({
        eventType: 'store_created',
        stepName: 'store_created',
        scope: 'onboarding',
        storeSlug: data.provider?.slug || '',
        targetLabel: name.trim(),
      });
      navigate('/admin');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Setup failed.');
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-screen w-full items-center justify-center overflow-x-hidden bg-paper px-3.5 py-8 text-ink sm:px-5 sm:py-10">
      <div className="w-full min-w-0 max-w-lg rounded-2xl border border-stone-200 bg-white p-4 shadow-sm sm:p-8">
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
          <ScopedUserMenu />
        </div>

        <h1 className="mt-3 font-display text-3xl font-medium">Create your booking page</h1>

        {!isLoaded || checking ? (
          <div className="mt-6 h-64 animate-pulse rounded-2xl bg-stone-100" />
        ) : me?.provider ? (
          <div className="mt-6 space-y-4 rounded-2xl border border-emerald-200 bg-emerald-50/70 p-5">
            <div className="flex items-start gap-2.5 text-emerald-900">
              <CheckCircle2 size={18} className="mt-0.5 shrink-0" />
              <div>
                <p className="text-sm font-semibold">You already own {me.provider.name}</p>
                <p className="mt-0.5 text-xs text-emerald-800">
                  Signed in as {me.email}. Jump straight into your store dashboard.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => navigate('/admin')}
                className="primary-button bg-ink text-xs"
              >
                Open Store Dashboard <ArrowRight size={14} />
              </button>
              <a
                href={`/${me.provider.slug}`}
                onClick={(e) => {
                  e.preventDefault();
                  navigate(`/${me.provider!.slug}`);
                }}
                className="rounded-xl border border-stone-200 bg-white px-4 py-2 text-xs font-semibold text-ink hover:bg-stone-50"
              >
                View Storefront
              </a>
            </div>
          </div>
        ) : !isSignedIn ? (
          <div className="mt-6 space-y-4">
            <ConnectedStepRail
              steps={[{ label: 'Account' }, { label: 'Launch Studio' }]}
              activeIndex={0}
            />
            <div className="flex w-full min-w-0 justify-center">
              <ScopedSignUpCard
                fallbackRedirectUrl="/signup"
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
          <>
            <div className="mt-5 space-y-3">
              <ConnectedStepRail
                steps={[{ label: 'Account' }, { label: 'Launch Studio' }]}
                activeIndex={1}
              />
              <LiveInputRequirements
                compact
                items={evaluateStudioSignupRequirements({ name, whatsappNumber, currencyMode })}
              />
            </div>

            <form onSubmit={onSubmit} className="mt-5 space-y-4">
              <div>
                <label className="field-label">Business Type</label>
                <select
                  value={businessType}
                  onChange={(e) => setBusinessType(e.target.value)}
                  className="field-input"
                >
                  {BUSINESS_VERTICALS.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.labelEn} — {v.labelAr}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="field-label">Business Name</label>
                <input
                  required
                  maxLength={80}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Noor Beauty Studio"
                  className="field-input"
                />
                {name.trim() && (
                  <p className="mt-1 text-[11px] text-stone-500">
                    Your link:{' '}
                    <span className="font-mono font-medium text-ink">
                      zahya.tech/{formatStoreSlugBase(name)}
                    </span>
                  </p>
                )}
              </div>

              <div>
                <label className="field-label">Accepted Currencies</label>
                <CurrencyPicker
                  value={currencyMode}
                  onChange={setCurrencyMode}
                  helperText="Select one or more currencies for your store — or add any custom currency code."
                />
              </div>

              <div>
                <label className="field-label">WhatsApp Business Number</label>
                <input
                  required
                  value={whatsappNumber}
                  onChange={(e) => setWhatsappNumber(e.target.value)}
                  placeholder="e.g. 01286667988"
                  className="field-input"
                />
              </div>

              {error && (
                <p role="alert" className="rounded-xl bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-800">
                  {error}
                </p>
              )}

              <button type="submit" disabled={busy} className="primary-button w-full bg-ink">
                {busy ? 'Creating store…' : 'Launch my store free'}
              </button>
            </form>
          </>
        )}

        <p className="mt-5 text-center text-xs text-stone-500">
          Already have a store?{' '}
          <a
            href="/admin/login"
            onClick={(e) => {
              e.preventDefault();
              navigate('/admin/login');
            }}
            className="font-semibold text-ink underline"
          >
            Sign in
          </a>
        </p>
      </div>
    </main>
  );
}

export function AdminLoginPage({ navigate }: { navigate: (to: string) => void }) {
  const { isLoaded, isSignedIn, me, checking } = useAuthMe();

  useEffect(() => {
    if (!checking && me?.provider) {
      navigate('/admin');
    }
  }, [checking, me?.provider, navigate]);

  return (
    <main className="flex min-h-screen w-full items-center justify-center overflow-x-hidden bg-paper px-3.5 py-8 text-ink sm:px-5 sm:py-10">
      <div className="w-full min-w-0 max-w-lg rounded-2xl border border-stone-200 bg-white p-4 shadow-sm sm:p-8">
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
          <ScopedUserMenu />
        </div>

        <h1 className="mt-3 font-display text-3xl font-medium">Business Login</h1>

        {!isLoaded || checking ? (
          <div className="mt-6 h-64 animate-pulse rounded-2xl bg-stone-100" />
        ) : isSignedIn && !me?.provider ? (
          <div className="mt-6 space-y-4">
            <div className="rounded-2xl border border-stone-200 bg-stone-50 p-5 space-y-3">
              <p className="text-sm font-semibold text-ink">
                No studio linked to {me?.email || 'your account'} yet
              </p>
              <p className="text-xs leading-5 text-stone-600">
                Launch a brand-new booking page in 1 minute, or view your customer appointments.
              </p>
              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => navigate('/signup')}
                  className="primary-button bg-ink text-xs"
                >
                  <Store size={14} /> Create booking page
                </button>
                <button
                  type="button"
                  onClick={() => navigate('/my-bookings')}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-4 py-2 text-xs font-semibold text-ink hover:bg-stone-50"
                >
                  <Ticket size={14} /> View My Bookings
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="mt-6 flex w-full min-w-0 justify-center">
            <ScopedSignInCard
              fallbackRedirectUrl="/admin"
              appearance={{
                elements: {
                  rootBox: 'w-full max-w-full',
                  cardBox: 'w-full max-w-full shadow-none border border-stone-200',
                },
              }}
            />
          </div>
        )}

        <p className="mt-5 text-center text-xs text-stone-500">
          New business?{' '}
          <a
            href="/signup"
            onClick={(e) => {
              e.preventDefault();
              navigate('/signup');
            }}
            className="font-semibold text-ink underline"
          >
            Create a free store
          </a>
        </p>
      </div>
    </main>
  );
}
