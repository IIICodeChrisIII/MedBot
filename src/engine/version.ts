/**
 * Bump this whenever the patient instructions, the gate prompt, the ledger prompt or the disclosure/trust
 * rules change, so harness results show improvements as a trend.
 */
export const PROMPT_VERSION = 'v2';

export const PROMPT_HISTORY: { version: string; date: string; change: string }[] = [
  { version: 'v1', date: '2026-11-28', change: 'First engine: gate + disclosure levels + trust rules + patient note per turn + ledger.' },
  { version: 'v2', date: '2026-11-28', change: 'Ledger: approved understatements are not contradictions; corrections never reveal locked levels. Patient: stay vague, never deny. Anxious personas calmed by empathy more than by questions. Voice: fillers before recall.' },
];
