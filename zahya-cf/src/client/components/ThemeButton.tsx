import { Moon, Sun } from 'lucide-react';
import { useEffect, useState } from 'react';

export function ThemeButton() {
  const [dark, setDark] = useState(false);

  useEffect(() => {
    const saved = localStorage.getItem('zahya_cf_theme') === 'dark';
    setDark(saved);
    document.documentElement.dataset.theme = saved ? 'dark' : 'light';
  }, []);

  function toggle() {
    const next = !dark;
    setDark(next);
    document.documentElement.dataset.theme = next ? 'dark' : 'light';
    localStorage.setItem('zahya_cf_theme', next ? 'dark' : 'light');
  }

  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={dark ? 'Switch to light theme' : 'Switch to dark theme'}
      className="icon-button h-9 w-9"
    >
      {dark ? <Sun size={15} /> : <Moon size={15} />}
    </button>
  );
}
