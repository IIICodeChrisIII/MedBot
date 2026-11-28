/** Small text helpers shared by the offline gate, ledger and judge. Pure functions only. */

export function normalize(s: string): string {
  return ` ${s
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[^a-z0-9'\- ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()} `;
}

/**
 * True if the phrase occurs in the normalised text at a word start.
 * Phrases ending in a letter must also end at a word boundary unless they are stems (end with '*' or are
 * listed as stems by the caller). A phrase like "allerg" is treated as a stem automatically because it is
 * not a word on its own; to keep this simple we treat phrases of 5+ letters as prefix-matchable.
 */
export function hasPhrase(normText: string, phrase: string): boolean {
  const p = phrase.toLowerCase().trim();
  if (!p) return false;
  const np = normalize(p).trim();
  if (!np) return false;
  const idx = findAtWordStart(normText, np);
  if (idx < 0) return false;
  return true;
}

function findAtWordStart(normText: string, np: string): number {
  let from = 0;
  while (true) {
    const i = normText.indexOf(np, from);
    if (i < 0) return -1;
    const before = normText[i - 1];
    const after = normText[i + np.length];
    const startOk = before === ' ' || before === undefined || before === '-' || before === "'";
    // Allow simple inflections after the phrase (s, es, ed, ing, y) and prefix stems of 5+ letters.
    const rest = normText.slice(i + np.length, i + np.length + 4);
    const endOk =
      after === ' ' ||
      after === undefined ||
      after === '-' ||
      after === "'" ||
      /^(s|es|ed|ing|y|ly|d)\b/.test(rest) ||
      (np.length >= 5 && /[a-z]$/.test(np));
    if (startOk && endOk) return i;
    from = i + 1;
  }
}

export function countPhrases(normText: string, phrases: string[]): string[] {
  return phrases.filter((p) => hasPhrase(normText, p));
}

export function words(s: string): number {
  return s.trim().split(/\s+/).filter(Boolean).length;
}

export function fmtClock(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(s / 60);
  return `${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/** Deterministic pseudo-random pick, so mock runs are reproducible. */
export function pick<T>(items: T[], seed: number): T {
  if (items.length === 0) throw new Error('pick from empty list');
  const i = Math.abs(Math.floor(seed)) % items.length;
  return items[i]!;
}

export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
