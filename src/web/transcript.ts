import type { TurnView } from './api';
import type { LiveItem } from './voice';

export interface Row {
  key: string;
  role: 'student' | 'patient';
  text: string;
  /** Still arriving (shown in grey). */
  partial?: boolean;
  failed?: boolean;
  latencyMs?: number;
  exams?: TurnView['exams'];
}

/**
 * Saved turns first, then the live captions the server has not saved yet. A live caption disappears only once
 * its saved copy is in the list, so nothing blinks out in between, and nothing shows twice.
 * `liveBase`: the first turn index saved during this voice connection (older turns cannot be twins).
 */
export function transcriptRows(turns: TurnView[], live: LiveItem[], liveBase: number): Row[] {
  const rows: Row[] = turns.map((t) => ({ key: `t${t.index}`, role: t.role, text: t.text, latencyMs: t.latencyMs, exams: t.exams }));
  const saved = new Set(turns.map((t) => t.index));
  const claimed = new Set<number>();
  for (const i of live) {
    if (i.serverIndex != null && saved.has(i.serverIndex)) {
      claimed.add(i.serverIndex);
      continue;
    }
    // The saved copy can arrive a moment before the client learns its index: match it by text.
    const twin = i.final ? turns.find((t) => t.index >= liveBase && !claimed.has(t.index) && t.role === i.role && t.text === i.text) : undefined;
    if (twin) {
      claimed.add(twin.index);
      continue;
    }
    rows.push({ key: `l${i.id}`, role: i.role, text: i.text, partial: !i.final, failed: i.failed });
  }
  return rows;
}
