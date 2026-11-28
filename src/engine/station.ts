import type { Case } from './schema';
import type { SessionData } from './session';

/**
 * Interview formats. Practice is untimed and allows hints. An OSCE station is what students sit in exams: read the
 * door note for 60 seconds, then 8 minutes with the patient. The red-flag sprint is a 3-minute drill: find every
 * safety question; finishing early earns a time bonus.
 */

export type Station = 'practice' | 'osce' | 'sprint';

export const STATIONS: Record<Station, { label: string; limitMs: number | null; readingMs: number; hints: boolean; description: string }> = {
  practice: { label: 'Practice', limitMs: null, readingMs: 0, hints: true, description: 'No clock. Hints if you get stuck (each costs a little XP).' },
  osce: { label: 'OSCE station', limitMs: 8 * 60_000, readingMs: 60_000, hints: false, description: 'Read the door note for 60 seconds, then 8 minutes with the patient. No hints.' },
  sprint: { label: 'Red-flag sprint', limitMs: 3 * 60_000, readingMs: 0, hints: false, description: 'Three minutes: find every warning sign. Finish early for a bonus.' },
};

export function isStation(x: unknown): x is Station {
  return x === 'practice' || x === 'osce' || x === 'sprint';
}

/** The door note shown during OSCE reading time: who, where, and the task. No hidden facts. */
export function doorNote(c: Case): { patient: string; setting: string; task: string } {
  const p = c.profile;
  return {
    patient: `${p.name}, ${p.age}`,
    setting: p.setting.split('.')[0]! + '.',
    task: 'Take a focused history. You will not need to examine the patient unless you choose to. Explain what you are doing as you go.',
  };
}

export interface SprintResult {
  found: number;
  total: number;
  score: number;
  /** 0-20 extra XP when every red flag was found, more for finishing early. */
  bonus: number;
  elapsedMs: number;
}

export function sprintResult(c: Case, d: SessionData): SprintResult {
  const flags = c.facts.filter((f) => f.redFlag);
  const found = flags.filter((f) => (d.levels[f.id] ?? 0) > 0).length;
  const lastFlag = d.reveals.filter((r) => flags.some((f) => f.id === r.factId)).reduce((m, r) => Math.max(m, r.t), 0);
  const elapsedMs = found === flags.length && flags.length ? lastFlag : (d.endedAt ?? Date.now()) - d.startedAt;
  const limit = STATIONS.sprint.limitMs!;
  const bonus = flags.length && found === flags.length ? Math.max(0, Math.floor((20 * (limit - Math.min(limit, elapsedMs))) / limit)) : 0;
  return { found, total: flags.length, score: flags.length ? Math.round((100 * found) / flags.length) : 0, bonus, elapsedMs };
}
