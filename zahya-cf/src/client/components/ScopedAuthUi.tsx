import { SignIn, SignUp } from '@clerk/react';
import type { SessionResource } from '@clerk/shared/types';
import { Check, ChevronDown, LogOut, UserPlus } from 'lucide-react';
import { useEffect, useRef, useState, type ComponentProps } from 'react';
import { authScopeLabel } from '../../shared/authScope.ts';
import { useScopedAuth } from '../lib/scopedAuth.tsx';

function sessionDisplay(session: SessionResource): { name: string; email: string; imageUrl: string; initial: string } {
  const name =
    session.user?.fullName ||
    [session.user?.firstName, session.user?.lastName].filter(Boolean).join(' ') ||
    session.user?.primaryEmailAddress?.emailAddress ||
    session.publicUserData?.identifier ||
    'Account';
  const email =
    session.user?.primaryEmailAddress?.emailAddress ||
    session.publicUserData?.identifier ||
    '';
  const imageUrl = session.user?.imageUrl || session.publicUserData?.imageUrl || '';
  const initial = (name || email || 'U').trim().charAt(0).toUpperCase();
  return { name, email, imageUrl, initial };
}

export function ScopedUserMenu({
  lang = 'en',
  placement = 'bottom-end',
  fullWidth = false,
  fallbackEmail = '',
  onSignedOut,
}: {
  lang?: 'en' | 'ar';
  placement?: 'bottom-end' | 'bottom-start' | 'top-start' | 'top-end';
  fullWidth?: boolean;
  fallbackEmail?: string;
  onSignedOut?: () => void;
}) {
  const {
    scope,
    isSignedIn,
    session,
    user,
    email,
    otherBrowserSessions,
    signOutScope,
    selectSessionForScope,
    openScopedSignIn,
  } = useScopedAuth();
  const [open, setOpen] = useState(false);
  const [busyOut, setBusyOut] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  if (!isSignedIn || !session) return null;

  const isAr = lang === 'ar';
  const effectiveEmail = email || fallbackEmail || '';
  const displayName = user?.fullName || user?.firstName || effectiveEmail || (isAr ? 'حسابي' : 'Account');
  const avatarUrl = user?.imageUrl || session.publicUserData?.imageUrl || '';
  const initial = (displayName || 'U').trim().charAt(0).toUpperCase();
  const scopeText = authScopeLabel(scope, lang);

  const placementClass =
    placement === 'top-start'
      ? 'bottom-full start-0 mb-2'
      : placement === 'top-end'
        ? 'bottom-full end-0 mb-2'
        : placement === 'bottom-start'
          ? 'top-full start-0 mt-2'
          : 'top-full end-0 mt-2';

  return (
    <div
      ref={rootRef}
      className={fullWidth ? 'relative block w-full text-start' : 'relative inline-block text-start'}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label={isAr ? 'قائمة الحساب' : 'Account menu'}
        className={
          fullWidth
            ? 'flex h-10 w-full min-w-0 items-center justify-between gap-2 rounded-xl border border-stone-200 bg-white px-2.5 text-xs font-medium text-ink transition hover:border-stone-300 hover:bg-stone-50'
            : 'inline-flex h-9 items-center gap-1.5 rounded-full border border-stone-200 bg-white px-1.5 pe-2.5 text-xs font-medium text-ink transition hover:border-stone-300'
        }
      >
        <span className="flex min-w-0 items-center gap-2">
          {avatarUrl ? (
            <img src={avatarUrl} alt={displayName} className="h-6 w-6 shrink-0 rounded-full object-cover" />
          ) : (
            <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-ink text-[11px] font-bold text-white">
              {initial}
            </span>
          )}
          <span className={fullWidth ? 'truncate text-start' : 'hidden max-w-[115px] truncate sm:inline'}>
            {effectiveEmail || displayName}
          </span>
        </span>
        <ChevronDown
          size={13}
          className={`shrink-0 text-stone-500 transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {open && (
        <div
          dir={isAr ? 'rtl' : 'ltr'}
          className={`absolute z-[70] w-72 max-w-[calc(100vw-1.5rem)] rounded-2xl border border-stone-200 bg-white p-2 text-ink shadow-xl ${placementClass}`}
        >
          <div className="rounded-xl bg-stone-50 px-3 py-2.5">
            <p className="text-[10px] font-bold uppercase tracking-wider text-stone-500">{scopeText}</p>
            <p className="mt-0.5 truncate text-xs font-semibold text-ink">{displayName}</p>
            {effectiveEmail && (
              <p className="mt-0.5 break-all text-[11px] text-stone-500">{effectiveEmail}</p>
            )}
          </div>

          {otherBrowserSessions.length > 0 && (
            <div className="mt-2 border-t border-stone-100 pt-2">
              <p className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-stone-400">
                {isAr ? 'التبديل في هذا القسم فقط' : 'Switch account (this section only)'}
              </p>
              <div className="max-h-40 space-y-1 overflow-y-auto">
                {otherBrowserSessions.map((other) => {
                  const info = sessionDisplay(other);
                  return (
                    <button
                      key={other.id}
                      type="button"
                      onClick={() => {
                        selectSessionForScope(other.id);
                        setOpen(false);
                      }}
                      className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-start text-xs hover:bg-stone-50"
                    >
                      {info.imageUrl ? (
                        <img src={info.imageUrl} alt={info.name} className="h-6 w-6 shrink-0 rounded-full object-cover" />
                      ) : (
                        <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-stone-200 text-[10px] font-bold text-stone-700">
                          {info.initial}
                        </span>
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-semibold text-ink">{info.email || info.name}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="mt-2 space-y-1 border-t border-stone-100 pt-2">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                openScopedSignIn();
              }}
              className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-start text-xs font-medium text-stone-700 hover:bg-stone-50 hover:text-ink"
            >
              <UserPlus size={14} />
              <span>{isAr ? 'إضافة أو دخول بحساب آخر' : 'Add / use another account'}</span>
            </button>
            <button
              type="button"
              disabled={busyOut}
              onClick={async () => {
                setBusyOut(true);
                try {
                  await signOutScope();
                  setOpen(false);
                  onSignedOut?.();
                } finally {
                  setBusyOut(false);
                }
              }}
              className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-start text-xs font-semibold text-rose-700 hover:bg-rose-50"
            >
              <LogOut size={14} />
              <span>{isAr ? 'تسجيل الخروج من هذا القسم فقط' : 'Sign out (this section only)'}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function OtherBrowserSessionsPicker({ lang = 'en' }: { lang?: 'en' | 'ar' }) {
  const { scope, otherBrowserSessions, selectSessionForScope } = useScopedAuth();
  if (otherBrowserSessions.length === 0) return null;

  const isAr = lang === 'ar';
  const scopeText = authScopeLabel(scope, lang);

  return (
    <div
      dir={isAr ? 'rtl' : 'ltr'}
      className="w-full rounded-xl border border-stone-200 bg-stone-50 p-3 text-start"
    >
      <p className="text-[11px] font-semibold text-stone-700">
        {isAr
          ? `حسابات مسجلة في المتصفح (اختر واحداً لـ ${scopeText} فقط، أو سجّل بحساب جديد أدناه):`
          : `Signed in elsewhere in this browser — pick one for ${scopeText} only, or sign in separately below:`}
      </p>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {otherBrowserSessions.map((sess) => {
          const info = sessionDisplay(sess);
          return (
            <button
              key={sess.id}
              type="button"
              onClick={() => selectSessionForScope(sess.id)}
              className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-ink transition hover:border-ink"
            >
              {info.imageUrl ? (
                <img src={info.imageUrl} alt={info.name} className="h-4 w-4 shrink-0 rounded-full object-cover" />
              ) : (
                <Check size={12} className="shrink-0 text-emerald-700" />
              )}
              <span className="truncate">{info.email || info.name}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function ScopedSignInCard({
  fallbackRedirectUrl,
  appearance,
  lang = 'en',
  showExistingAccounts = true,
}: {
  fallbackRedirectUrl?: string;
  appearance?: ComponentProps<typeof SignIn>['appearance'];
  lang?: 'en' | 'ar';
  showExistingAccounts?: boolean;
}) {
  const { isLoaded, isSignedIn, armAuthAttempt } = useScopedAuth();

  useEffect(() => {
    if (isLoaded && !isSignedIn && typeof document !== 'undefined' && !document.hidden) {
      armAuthAttempt(false);
    }
  }, [armAuthAttempt, isLoaded, isSignedIn]);

  return (
    <div className="w-full space-y-3">
      {showExistingAccounts && <OtherBrowserSessionsPicker lang={lang} />}
      <div
        className="flex w-full min-w-0 justify-center"
        onPointerDownCapture={() => armAuthAttempt(true)}
        onFocusCapture={() => armAuthAttempt(true)}
        onKeyDownCapture={() => armAuthAttempt(true)}
      >
        <SignIn
          routing="hash"
          fallbackRedirectUrl={fallbackRedirectUrl}
          appearance={appearance}
        />
      </div>
    </div>
  );
}

export function ScopedSignUpCard({
  fallbackRedirectUrl,
  appearance,
  lang = 'en',
  showExistingAccounts = true,
}: {
  fallbackRedirectUrl?: string;
  appearance?: ComponentProps<typeof SignUp>['appearance'];
  lang?: 'en' | 'ar';
  showExistingAccounts?: boolean;
}) {
  const { isLoaded, isSignedIn, armAuthAttempt } = useScopedAuth();

  useEffect(() => {
    if (isLoaded && !isSignedIn && typeof document !== 'undefined' && !document.hidden) {
      armAuthAttempt(false);
    }
  }, [armAuthAttempt, isLoaded, isSignedIn]);

  return (
    <div className="w-full space-y-3">
      {showExistingAccounts && <OtherBrowserSessionsPicker lang={lang} />}
      <div
        className="flex w-full min-w-0 justify-center"
        onPointerDownCapture={() => armAuthAttempt(true)}
        onFocusCapture={() => armAuthAttempt(true)}
        onKeyDownCapture={() => armAuthAttempt(true)}
      >
        <SignUp
          routing="hash"
          fallbackRedirectUrl={fallbackRedirectUrl}
          appearance={appearance}
        />
      </div>
    </div>
  );
}
