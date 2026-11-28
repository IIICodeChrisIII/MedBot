/**
 * How the student spoke (voice mode only): pace, filler words, and the pause before each question.
 *
 * These are measurements of behaviour, used for the patient's reaction and for coaching. We never label how the
 * student feels: inferring a student's emotions from their voice is an emotion-recognition system in education,
 * which the EU AI Act prohibits (Art. 5(1)(f)). "You spoke at 210 words a minute" is fine; "you were nervous" is not.
 *
 * The browser measures how long the student was speaking (first to last voiced moment of the utterance, from its own
 * microphone level) and the silence before it; the words come from the transcript.
 *
 * Pace is judged in syllables a second (the usual measure of speaking rate), so long medical words do not count as
 * fast talking, and shown as words a minute at an average word length (1.4 syllables). Inside one sentence relaxed
 * conversational speech runs at about 4 to 5.5 syllables a second, which is 170 to 235 "words a minute" here (the
 * familiar 150 includes the pauses between sentences). Calibrated on spoken test questions: calm 4.6, rushed 6.4 and
 * 7.2, hesitant 2.9 syllables a second.
 */

export const DELIVERY = {
  /** Syllables per word used to turn syllables a second into words a minute. */
  syllablesPerWord: 1.4,
  /** About 6.1 syllables a second: from here a patient struggles to follow. */
  fastWpm: 260,
  /** About 6.9 syllables a second: one question this fast is enough for the patient to react. */
  veryFastWpm: 295,
  /** Shorter turns are not judged: a quick "And since when?" is no sign of rushing. */
  minWords: 8,
  minSpeechMs: 2000,
  /** A silence this long before the student speaks counts as a long pause. */
  longPauseMs: 8000,
  /** The patient remarks on the pace at most this often per interview. */
  maxPaceReactions: 2,
  /** Pace a patient follows easily (for the coaching note), in the same words-a-minute measure. */
  comfortable: '170 to 230',
} as const;

export interface DeliveryInput {
  /** From the first to the last voiced moment of the utterance. */
  speechMs?: number;
  /** Silence between the end of the patient's answer and the student starting to speak. */
  gapMs?: number;
}

export interface Delivery {
  words: number;
  syllables: number;
  speechMs?: number;
  /** Words a minute at an average word length (from syllables a second), when the turn was long enough to judge. */
  wpm?: number;
  fillers: number;
  gapMs?: number;
  fast: boolean;
}

/** Classic hesitation sounds only ("um", "uh", "erm", "er", German "äh"); not "hm" or "mm-hmm", which can be listening. */
const FILLER = /(?<![\p{L}-])(u+m+|u+h+m*|e+r+m+|e+r+|ä+h+m*)(?![\p{L}-])/giu;

export function fillerCount(text: string): number {
  return (text.match(FILLER) ?? []).length;
}

export function wordCount(text: string): number {
  return text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

/** Rough English syllable count: vowel groups, minus a silent final e; numbers count two per digit group. */
export function syllableCount(text: string): number {
  let n = 0;
  for (const raw of text.toLowerCase().split(/\s+/)) {
    n += (raw.match(/\d+/g) ?? []).length * 2;
    let w = raw.replace(/[^a-zäöüß]/g, '');
    if (!w) continue;
    if (w.length <= 3) {
      n += 1;
      continue;
    }
    w = w.replace(/(?:[^laeiouy]es|[^laeiouy]ed|[^laeiouy]e)$/, (m) => m[0]!).replace(/^y/, '');
    n += Math.max(1, (w.match(/[aeiouyäöü]+/g) ?? []).length);
  }
  return n;
}

function inRange(v: unknown, min: number, max: number): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? Math.round(v) : undefined;
}

export function measureDelivery(text: string, input: DeliveryInput = {}): Delivery {
  const words = wordCount(text);
  const syllables = syllableCount(text);
  const speechMs = inRange(input.speechMs, 200, 120_000);
  const gapMs = inRange(input.gapMs, 0, 600_000);
  const judged = speechMs !== undefined && words >= DELIVERY.minWords && speechMs >= DELIVERY.minSpeechMs;
  const wpm = judged ? Math.round(syllables / DELIVERY.syllablesPerWord / (speechMs / 60_000)) : undefined;
  return { words, syllables, speechMs, wpm, fillers: fillerCount(text), gapMs, fast: wpm !== undefined && wpm >= DELIVERY.fastWpm };
}

/**
 * Is the student rushing? The newest judged turn is very fast, or fast after another fast one among the two before.
 * `recent` holds the deliveries of the latest turns, oldest first (unjudged turns are skipped).
 */
export function isRushing(recent: Delivery[]): boolean {
  const judged = recent.filter((d) => d.wpm !== undefined);
  const last = judged[judged.length - 1];
  if (!last?.fast) return false;
  if (last.wpm! >= DELIVERY.veryFastWpm) return true;
  return judged.slice(-3, -1).some((d) => d.fast);
}

export interface DeliverySummary {
  /** Turns long enough to judge the pace. */
  judged: number;
  medianWpm: number | null;
  fastest: { wpm: number; t: number } | null;
  fastTurns: number;
  fillers: number;
  /** Per minute of the student's own speaking. */
  fillersPerMin: number | null;
  speechMs: number;
  longPauses: number;
  longestPauseMs: number | null;
}

/** Over a whole interview (null when nothing was measured, as in text mode). */
export function summariseDelivery(turns: { t: number; delivery?: Delivery }[]): DeliverySummary | null {
  const measured = turns.filter((x): x is { t: number; delivery: Delivery } => !!x.delivery && x.delivery.speechMs !== undefined);
  if (measured.length === 0) return null;
  const judged = measured.filter((x) => x.delivery.wpm !== undefined);
  const wpms = judged.map((x) => x.delivery.wpm!).sort((a, b) => a - b);
  const top = judged.reduce<{ wpm: number; t: number } | null>((m, x) => (!m || x.delivery.wpm! > m.wpm ? { wpm: x.delivery.wpm!, t: x.t } : m), null);
  const speechMs = measured.reduce((a, x) => a + (x.delivery.speechMs ?? 0), 0);
  const fillers = measured.reduce((a, x) => a + x.delivery.fillers, 0);
  const gaps = measured.map((x) => x.delivery.gapMs).filter((g): g is number => g !== undefined);
  return {
    judged: judged.length,
    medianWpm: wpms.length ? wpms[Math.floor((wpms.length - 1) / 2)]! : null,
    fastest: top,
    fastTurns: judged.filter((x) => x.delivery.fast).length,
    fillers,
    fillersPerMin: speechMs >= 20_000 ? Math.round((fillers / (speechMs / 60_000)) * 10) / 10 : null,
    speechMs,
    longPauses: gaps.filter((g) => g >= DELIVERY.longPauseMs).length,
    longestPauseMs: gaps.length ? Math.max(...gaps) : null,
  };
}
