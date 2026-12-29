import { Moon, Sun } from 'lucide-react';
import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { flushSync } from 'react-dom';

type ViewTransitionDoc = Document & {
  startViewTransition?: (callback: () => void) => {
    ready: Promise<void>;
    finished: Promise<void>;
  };
};

export function ThemeButton() {
  const [dark, setDark] = useState(false);
  const btnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const saved = localStorage.getItem('zahya_cf_theme') === 'dark';
    setDark(saved);
    document.documentElement.dataset.theme = saved ? 'dark' : 'light';
  }, []);

  function applyTheme(next: boolean) {
    setDark(next);
    document.documentElement.dataset.theme = next ? 'dark' : 'light';
    try {
      localStorage.setItem('zahya_cf_theme', next ? 'dark' : 'light');
    } catch {
      // Ignore storage restrictions.
    }
  }

  function toggle(e: MouseEvent<HTMLButtonElement>) {
    const next = !dark;
    const doc = document as ViewTransitionDoc;
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    if (!doc.startViewTransition || reduced) {
      applyTheme(next);
      return;
    }

    const rect = btnRef.current?.getBoundingClientRect();
    const cx = rect ? rect.left + rect.width / 2 : e.clientX || window.innerWidth - 32;
    const cy = rect ? rect.top + rect.height / 2 : e.clientY || 28;
    const endRadius = Math.hypot(
      Math.max(cx, window.innerWidth - cx),
      Math.max(cy, window.innerHeight - cy),
    );

    document.documentElement.dataset.themeTransition = '1';
    const vt = doc.startViewTransition(() => {
      flushSync(() => {
        applyTheme(next);
      });
    });

    vt.ready
      .then(() => {
        document.documentElement.animate(
          {
            clipPath: [
              `circle(0px at ${cx}px ${cy}px)`,
              `circle(${endRadius}px at ${cx}px ${cy}px)`,
            ],
          },
          {
            duration: 420,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
            pseudoElement: '::view-transition-new(root)',
          },
        );
      })
      .catch(() => {});

    vt.finished
      .finally(() => {
        delete document.documentElement.dataset.themeTransition;
      })
      .catch(() => {});
  }

  return (
    <button
      ref={btnRef}
      type="button"
      onClick={toggle}
      aria-label={dark ? 'Switch to light theme' : 'Switch to dark theme'}
      className="icon-button h-9 w-9 transition-transform active:scale-90"
    >
      <span
        className="inline-flex transition-transform duration-300"
        style={{ transform: dark ? 'rotate(0deg)' : 'rotate(-15deg)' }}
      >
        {dark ? <Sun size={15} /> : <Moon size={15} />}
      </span>
    </button>
  );
}
