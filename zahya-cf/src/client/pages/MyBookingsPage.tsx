import { Show, UserButton } from '@clerk/react';
import { ArrowLeft } from 'lucide-react';
import { MyBookingsPanel } from '../components/MyBookingsPanel.tsx';
import { ThemeButton } from '../components/ThemeButton.tsx';

export function MyBookingsPage({ navigate }: { navigate: (to: string) => void }) {
  function handleBack() {
    if (window.history.length > 1) {
      window.history.back();
    } else {
      navigate('/');
    }
  }

  return (
    <main className="min-h-screen bg-paper pb-[calc(3rem+env(safe-area-inset-bottom))] text-ink">
      <header className="sticky top-0 z-30 border-b border-stone-200/80 bg-white/95 backdrop-blur-xl">
        <div className="mx-auto flex max-w-6xl flex-col gap-2.5 px-3.5 py-2.5 sm:px-8 sm:py-3.5 md:flex-row md:items-center md:justify-between">
          <div className="flex items-center justify-between gap-2.5">
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={handleBack}
                className="inline-flex h-9 items-center gap-1 whitespace-nowrap rounded-lg border border-stone-200 bg-white px-2.5 text-xs font-medium text-stone-700 hover:bg-stone-50"
              >
                <ArrowLeft size={14} /> Back
              </button>
              <a
                href="/"
                onClick={(e) => {
                  e.preventDefault();
                  navigate('/');
                }}
                className="font-display text-xl font-medium hover:opacity-80"
              >
                Zahya
              </a>
            </div>
            <div className="flex items-center gap-2 md:hidden">
              <ThemeButton />
              <Show when="signed-in">
                <UserButton />
              </Show>
            </div>
          </div>

          <div
            role="tablist"
            aria-label="Zahya view tabs"
            className="inline-flex w-full rounded-xl border border-stone-200 bg-stone-50 p-1 md:w-auto"
          >
            <button
              type="button"
              role="tab"
              aria-selected={false}
              onClick={() => navigate('/')}
              className="flex-1 whitespace-nowrap rounded-lg px-3.5 py-1.5 text-center text-xs font-medium text-stone-600 transition-colors hover:text-ink md:flex-initial"
            >
              Explore stores
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={true}
              className="flex-1 whitespace-nowrap rounded-lg bg-white px-3.5 py-1.5 text-center text-xs font-semibold text-ink shadow-sm md:flex-initial"
            >
              My bookings
            </button>
          </div>

          <div className="hidden items-center gap-2 md:flex">
            <ThemeButton />
            <Show when="signed-in">
              <UserButton />
            </Show>
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-5xl px-3.5 pt-5 sm:px-8 sm:pt-8">
        <MyBookingsPanel navigate={navigate} signInRedirectUrl="/my-bookings" />
      </div>
    </main>
  );
}
