import { useEffect, useState } from 'react';

/**
 * Light paper / dark ECG theme. The choice lives on <html data-theme> and in localStorage ('frank.theme'); without a
 * saved choice the system setting decides. Every change fires a 'medbot-theme' window event, so the F10 shortcut and
 * the top-bar button always agree.
 */
export type Theme = 'light' | 'dark';
const KEY = 'frank.theme';
export const THEME_EVENT = 'medbot-theme';

function systemDark(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;
}

export function getEffectiveTheme(): Theme {
  const t = document.documentElement.dataset.theme;
  if (t === 'light' || t === 'dark') return t;
  return systemDark() ? 'dark' : 'light';
}

export function setTheme(t: Theme) {
  document.documentElement.dataset.theme = t;
  try {
    localStorage.setItem(KEY, t);
  } catch {
    /* private mode: the choice lasts for this page only */
  }
  window.dispatchEvent(new CustomEvent<Theme>(THEME_EVENT, { detail: t }));
}

export function toggleTheme(): Theme {
  const next: Theme = getEffectiveTheme() === 'dark' ? 'light' : 'dark';
  setTheme(next);
  return next;
}

/** At start-up: apply the saved choice, if any. */
export function applySavedTheme() {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(KEY);
  } catch {
    /* ignore */
  }
  if (saved === 'light' || saved === 'dark') document.documentElement.dataset.theme = saved;
}

/** The theme in effect now; re-renders on F10, the top-bar button, or a system change (when nothing is saved). */
export function useTheme(): Theme {
  const [theme, set] = useState<Theme>(() => getEffectiveTheme());
  useEffect(() => {
    const sync = () => set(getEffectiveTheme());
    window.addEventListener(THEME_EVENT, sync);
    const mq = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;
    mq?.addEventListener('change', sync);
    return () => {
      window.removeEventListener(THEME_EVENT, sync);
      mq?.removeEventListener('change', sync);
    };
  }, []);
  return theme;
}
