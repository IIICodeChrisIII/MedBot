/**
 * Bump this whenever the patient instructions, the gate prompt, the ledger prompt or the disclosure/trust
 * rules change, so harness results show improvements as a trend.
 */
export const PROMPT_VERSION = 'v12';

export const PROMPT_HISTORY: { version: string; date: string; change: string }[] = [
  { version: 'v1', date: '2026-11-28', change: 'First engine: gate + disclosure levels + trust rules + patient note per turn + ledger.' },
  { version: 'v2', date: '2026-11-28', change: 'Ledger: approved understatements are not contradictions; corrections never reveal locked levels. Patient: stay vague, never deny. Anxious personas calmed by empathy more than by questions. Voice: fillers before recall.' },
  { version: 'v3', date: '2026-11-28', change: 'From the first harness run: frightened only on blunt scares (not routine "ever had a heart attack?"), jargon blocks only when the question needs the word, stricter repeat/jargon/lock notes, tighter leak markers, ledger and judge accept "not remembering" and plain negatives.' },
  { version: 'v4', date: '2026-11-28', change: 'Jargon blocks only the topic that needs the word (the rest of a multi-part question is answered); ledger ignores negated "inventions".' },
  { version: 'v5', date: '2026-11-28', change: 'Examination on request: findings cards from the case file; the patient only cooperates ("Go ahead."), the gate ignores exam requests.' },
  { version: 'v6', date: '2026-11-28', change: "Follow-up cues in the question make a turn a follow-up whatever the model judged (text gate and voice recall). Voice: \"What brings you in?\" must recall main_problem; recall silently (no preambles). A first question about a topic opens only one level unless it contains the fact's follow-up cues." },
  { version: 'v7', date: '2026-11-28', change: 'Ledger and judge: negatives are judged per sentence (curly apostrophes too), normal-function statements count as negatives, the profile counts as case data, correcting a leading question is in character.' },
  { version: 'v8', date: '2026-11-28', change: 'From a team test: the patient answers the question actually asked instead of reciting unlocked lines; no "not ready to say more"; questions about relatives map to family only; new daily-life impact facts; the judge now counts off-question answers.' },
  { version: 'v9', date: '2026-11-28', change: 'v8 improvised more: locked topics get an explicit brush-off line again (without "not ready"), no new health details (timings, amounts, ages) beyond the material, everyday-life details only for non-health small talk; tighter alcohol markers. Voice: questions about relatives recall family only; continue-session support.' },
  { version: 'v10', date: '2026-11-29', change: 'Voice: how the patient sounds (natural pauses, a breath or "hm", hesitation before held-back topics, softer about fears, no stage directions read aloud, no symptom acted out before the student has heard it); one voice per patient (marin / cedar).' },
  { version: 'v11', date: '2026-11-29', change: 'Voice: never talk about waiting, loading or "my side" while recall is on its way (seen live: "I\'m still waiting for that to come through on my side"); the ledger flags such lines as character breaks.' },
  { version: 'v12', date: '2026-11-29', change: 'Voice pre-recall (optional): the server decides what the patient may say before the answer, with the text-mode gate and rules, and hands it over as a NOTE FOR THIS TURN; the recall tool stays as a backup for topics the note misses. Saves one model pass per answer.' },
];
