import { useEffect, useState } from 'react';

/**
 * Hidden debug mode. Off by default, so the pitch shows only what a student needs. It brings back the team's
 * controls: model and prompt version, the cheaper voice model, offline mode, demo-key hints and the full proof
 * tables. Switch it on or off by typing "debug" anywhere outside a text field, or with ?debug=1 / ?debug=0 in the
 * address (before the #). The choice lives in localStorage ('medbot.debug').
 */
const KEY = 'medbot.debug';
const EVENT = 'medbot-debug';

export function debugOn(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

export function setDebug(on: boolean) {
  try {
    localStorage.setItem(KEY, on ? '1' : '0');
  } catch {
    /* private mode */
  }
  window.dispatchEvent(new Event(EVENT));
}

export function toggleDebug(): boolean {
  const next = !debugOn();
  setDebug(next);
  return next;
}

/** At start-up: ?debug=1 or ?debug=0 in the address switches the mode and is remembered. */
export function applyDebugFromUrl() {
  const v = new URLSearchParams(window.location.search).get('debug');
  if (v === null) return;
  setDebug(v !== '0' && v !== 'off' && v !== 'false');
}

/** Typing these letters in a row (outside text fields) toggles debug mode. */
export const DEBUG_WORD = 'debug';

/** Feeds key presses to the secret word; returns true when the word is complete. */
export function debugWordMatcher() {
  let typed = '';
  return (e: KeyboardEvent): boolean => {
    const t = e.target as HTMLElement | null;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return false;
    if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return false;
    typed = (typed + e.key.toLowerCase()).slice(-DEBUG_WORD.length);
    if (typed !== DEBUG_WORD) return false;
    typed = '';
    return true;
  };
}

/** Debug mode now; re-renders when it changes. */
export function useDebug(): boolean {
  const [on, set] = useState(debugOn);
  useEffect(() => {
    const sync = () => set(debugOn());
    window.addEventListener(EVENT, sync);
    return () => window.removeEventListener(EVENT, sync);
  }, []);
  return on;
}
