/**
 * Bump this whenever the patient instructions, the gate prompt, the ledger prompt or the disclosure/trust
 * rules change, so harness results show improvements as a trend.
 */
export const PROMPT_VERSION = 'v1';

export const PROMPT_HISTORY: { version: string; date: string; change: string }[] = [
  { version: 'v1', date: '2026-11-28', change: 'First engine: gate + disclosure levels + trust rules + patient note per turn + ledger.' },
];
