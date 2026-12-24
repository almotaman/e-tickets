import { ShieldCheck, Sparkles, Ticket, UserPlus, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { hasClerkAuthCallbackInUrl, shouldShowSignupPrompt } from '../../shared/passUi.ts';
import { useScopedAuth } from '../lib/scopedAuth.tsx';

export function SignUpPromptModal({
  providerName,
  accentColor,
  lang = 'en',
  ready = true,
  scopeKey,
}: {
  providerName?: string;
  accentColor?: string;
  lang?: 'en' | 'ar';
  ready?: boolean;
  scopeKey: string;
}) {
  const { isLoaded, isSignedIn, openScopedSignUp, openScopedSignIn } = useScopedAuth();
  const [dismissed, setDismissed] = useState(false);

  // Reset dismissal when navigating to another page / storefront so signed-out visitors
  // are prompted on every fresh open of zahya.tech or a service provider page.
  useEffect(() => {
    setDismissed(false);
  }, [scopeKey]);

  const hasCallback =
    typeof window !== 'undefined' &&
    hasClerkAuthCallbackInUrl(window.location.search, window.location.hash);

  const visible = shouldShowSignupPrompt({
    isLoaded,
    isSignedIn,
    dismissed,
    hasClerkCallbackParam: hasCallback,
    pageReady: ready,
  });

  useEffect(() => {
    if (!visible) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDismissed(true);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [visible]);

  if (!visible) return null;

  const isAr = lang === 'ar';
  const redirectUrl =
    typeof window !== 'undefined'
      ? `${window.location.pathname}${window.location.search}` || '/'
      : '/';

  const handleOpenSignUp = () => {
    setDismissed(true);
    openScopedSignUp({ fallbackRedirectUrl: redirectUrl });
  };

  const handleOpenSignIn = () => {
    setDismissed(true);
    openScopedSignIn({ fallbackRedirectUrl: redirectUrl });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center p-3 sm:items-center sm:p-5"
      dir={isAr ? 'rtl' : 'ltr'}
    >
      <button
        type="button"
        aria-label={isAr ? 'إغلاق' : 'Close'}
        onClick={() => setDismissed(true)}
        className="absolute inset-0 bg-ink/55 backdrop-blur-[2px]"
      />
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="signup-prompt-heading"
        className="relative z-10 w-full max-w-md rounded-2xl border border-stone-200 bg-white p-5 text-start text-ink shadow-2xl sm:p-6"
      >
        <button
          type="button"
          onClick={() => setDismissed(true)}
          aria-label={isAr ? 'متابعة كضيف' : 'Dismiss'}
          className="icon-button absolute end-3.5 top-3.5 h-8 w-8"
        >
          <X size={15} />
        </button>

        <div className="pe-8">
          <p className="inline-flex items-center gap-1.5 rounded-full border border-stone-200 bg-stone-50 px-2.5 py-0.5 text-[11px] font-semibold text-stone-700">
            <Sparkles size={12} />
            {providerName
              ? isAr
                ? `${providerName} · زاهية`
                : `${providerName} · Zahya`
              : isAr
                ? 'حساب زاهية المجاني'
                : 'Free Zahya Account'}
          </p>
          <h2
            id="signup-prompt-heading"
            className="mt-2.5 font-display text-2xl font-medium leading-snug text-ink"
          >
            {providerName
              ? isAr
                ? `احفظ حجوزاتك في ${providerName}`
                : `Create your free account to book ${providerName}`
              : isAr
                ? 'سجّل حسابك المجاني على زاهية'
                : 'Create your free Zahya account'}
          </h2>
          <p className="mt-1.5 text-xs leading-relaxed text-stone-600 sm:text-sm">
            {isAr
              ? 'أنشئ حساباً في ثوانٍ لحفظ تذاكر الـ QR الخاصة بك، متابعة مواعيدك، وإعادة الحجز بسرعة بدون فقدان أي حجز.'
              : 'Sign up in seconds so you never lose a booking QR pass, can check My Bookings anytime, and check out faster.'}
          </p>
        </div>

        <ul className="mt-4 space-y-2 rounded-xl border border-stone-200 bg-stone-50/80 p-3 text-xs text-stone-700">
          <li className="flex items-center gap-2">
            <Ticket size={14} className="shrink-0 text-stone-500" />
            <span>
              {isAr
                ? 'حفظ تلقائي لجميع بطاقات الـ QR في تبويب حجوزاتي'
                : 'All QR passes & receipts saved in My Bookings'}
            </span>
          </li>
          <li className="flex items-center gap-2">
            <ShieldCheck size={14} className="shrink-0 text-stone-500" />
            <span>
              {isAr
                ? 'تعديل أو إلغاء وإعادة تفعيل الحجز بسهولة'
                : 'Manage, cancel, or check in with one tap'}
            </span>
          </li>
        </ul>

        <div className="mt-5 grid gap-2">
          <button
            type="button"
            onClick={handleOpenSignUp}
            style={accentColor ? { backgroundColor: accentColor } : undefined}
            className="primary-button w-full"
          >
            <UserPlus size={15} />
            <span>{isAr ? 'إنشاء حساب مجاني' : 'Create free account'}</span>
          </button>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={handleOpenSignIn}
              className="rounded-[10px] border border-stone-200 bg-white py-2.5 text-xs font-semibold text-ink transition-colors hover:bg-stone-50"
            >
              {isAr ? 'لدي حساب · دخول' : 'Sign in'}
            </button>
            <button
              type="button"
              onClick={() => setDismissed(true)}
              className="rounded-[10px] border border-stone-200 bg-stone-50 py-2.5 text-xs font-medium text-stone-600 transition-colors hover:bg-stone-100 hover:text-ink"
            >
              {isAr ? 'المتابعة كضيف' : 'Continue as guest'}
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
