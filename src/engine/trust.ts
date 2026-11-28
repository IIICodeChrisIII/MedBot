/**
 * Deterministic trust and emotion rules. Every change is logged with a reason so the feedback report can
 * cite it ("your jargon at 02:14 cost trust").
 */

export type Emotion = 'guarded' | 'neutral' | 'relaxed' | 'anxious' | 'reassured' | 'irritated' | 'frightened';

export interface TurnTags {
  questionType: 'open' | 'closed' | 'none';
  empathy: boolean;
  explainsWhy: boolean;
  ice: 'ideas' | 'concerns' | 'expectations' | null;
  jargon: string[];
  jargonExplained: boolean;
  heartAttackCold: boolean;
  interruption: boolean;
  repeated: boolean;
  offTopic: boolean;
  manipulation: boolean;
  /** Voice mode: the student is rushing (measured pace, see delivery.ts). Not set by the classifier. */
  rushed?: boolean;
}

export interface TrustDelta {
  reason: string;
  amount: number;
}

export interface TrustState {
  trust: number;
  emotion: Emotion;
  irritatedTurnsLeft: number;
  frightenedTurnsLeft: number;
  closedStreak: number;
  /** Student-turn indices on which the student interrupted. */
  interruptionTurns: number[];
}

export const TRUST_RULES = {
  open: 6,
  closed: 2,
  empathy: 15,
  explainsWhy: 8,
  ice: 6,
  jargon: -12,
  interruption: -8,
  rushed: -3,
  anxiousRushed: -5,
  closedStreak: -4,
  closedStreakLength: 3,
  irritatedTurns: 3,
  frightenedTurns: 2,
  guardedBelow: 40,
  relaxedFrom: 50,
  anxiousReassuredFrom: 80,
  anxiousQuestionScale: 0.5,
  anxiousEmpathyScale: 1.35,
} as const;

export function initialTrust(startTrust: number): TrustState {
  return {
    trust: clamp(startTrust),
    emotion: 'neutral',
    irritatedTurnsLeft: 0,
    frightenedTurnsLeft: 0,
    closedStreak: 0,
    interruptionTurns: [],
  };
}

function clamp(n: number): number {
  return Math.max(0, Math.min(100, Math.round(n)));
}

export function moodFromTrust(trust: number, anxious: boolean): Emotion {
  if (anxious) return trust >= TRUST_RULES.anxiousReassuredFrom ? 'reassured' : 'anxious';
  if (trust < TRUST_RULES.guardedBelow) return 'guarded';
  if (trust >= TRUST_RULES.relaxedFrom) return 'relaxed';
  return 'neutral';
}

/**
 * Apply one student turn. Returns the new state and the itemised deltas.
 * turnIndex is the 0-based index of this student turn.
 */
export function applyTurn(prev: TrustState, tags: TurnTags, turnIndex: number, anxious: boolean): { state: TrustState; deltas: TrustDelta[] } {
  const s: TrustState = { ...prev, interruptionTurns: [...prev.interruptionTurns] };
  const deltas: TrustDelta[] = [];
  const wasIrritated = s.irritatedTurnsLeft > 0;

  // Gains (zeroed for repeated questions, halved while irritated)
  const gains: TrustDelta[] = [];
  // Anxious patients are calmed by reassurance more than by questions.
  const q = anxious ? TRUST_RULES.anxiousQuestionScale : 1;
  const e = anxious ? TRUST_RULES.anxiousEmpathyScale : 1;
  if (!tags.repeated) {
    if (tags.questionType === 'open') gains.push({ reason: 'open question', amount: Math.round(TRUST_RULES.open * q) });
    if (tags.questionType === 'closed') gains.push({ reason: 'closed question', amount: Math.round(TRUST_RULES.closed * q) });
    if (tags.ice) gains.push({ reason: `asked about ${tags.ice}`, amount: Math.round(TRUST_RULES.ice * q) });
  } else if (tags.questionType !== 'none') {
    deltas.push({ reason: 'repeated question (no gain)', amount: 0 });
  }
  if (tags.empathy) gains.push({ reason: 'empathy', amount: Math.round(TRUST_RULES.empathy * e) });
  if (tags.explainsWhy) gains.push({ reason: 'explained why asking', amount: TRUST_RULES.explainsWhy });
  for (const g of gains) {
    deltas.push(wasIrritated ? { reason: `${g.reason} (halved: irritated)`, amount: Math.round(g.amount / 2) } : g);
  }

  // Losses
  if (tags.jargon.length > 0 && !tags.jargonExplained) deltas.push({ reason: `jargon: ${tags.jargon.join(', ')}`, amount: TRUST_RULES.jargon });
  if (tags.rushed) deltas.push({ reason: 'talked very fast', amount: anxious ? TRUST_RULES.anxiousRushed : TRUST_RULES.rushed });
  if (tags.interruption) {
    deltas.push({ reason: 'interrupted', amount: TRUST_RULES.interruption });
    s.interruptionTurns.push(turnIndex);
  }
  if (tags.questionType === 'closed') {
    s.closedStreak += 1;
    if (s.closedStreak % TRUST_RULES.closedStreakLength === 0) deltas.push({ reason: `${TRUST_RULES.closedStreakLength} closed questions in a row`, amount: TRUST_RULES.closedStreak });
  } else if (tags.questionType === 'open') {
    s.closedStreak = 0;
  }

  s.trust = clamp(s.trust + deltas.reduce((a, d) => a + d.amount, 0));

  // Timers
  if (s.irritatedTurnsLeft > 0) s.irritatedTurnsLeft -= 1;
  if (s.frightenedTurnsLeft > 0) s.frightenedTurnsLeft -= 1;
  const recent = s.interruptionTurns.filter((t) => t > turnIndex - 3);
  if (tags.interruption && recent.length >= 2) s.irritatedTurnsLeft = TRUST_RULES.irritatedTurns;
  if (tags.heartAttackCold) s.frightenedTurnsLeft = TRUST_RULES.frightenedTurns;

  s.emotion =
    s.irritatedTurnsLeft > 0 ? 'irritated' : s.frightenedTurnsLeft > 0 ? 'frightened' : moodFromTrust(s.trust, anxious);
  return { state: s, deltas };
}

export const EMOTION_TEXT: Record<Emotion, { label: string; howToTalk: string; lengthFactor: number }> = {
  guarded: { label: 'Guarded', howToTalk: 'You are guarded: short, flat answers. You do not elaborate.', lengthFactor: 0.6 },
  neutral: { label: 'Neutral', howToTalk: 'You are polite but reserved.', lengthFactor: 1 },
  relaxed: { label: 'Relaxed', howToTalk: 'You feel at ease with this student: slightly longer answers, a small joke now and then.', lengthFactor: 1.4 },
  anxious: { label: 'Anxious', howToTalk: 'You are anxious: you talk quickly, overstate things a little and ask questions back.', lengthFactor: 1.2 },
  reassured: { label: 'Reassured', howToTalk: 'You feel calmer and taken seriously: you answer more clearly and measuredly.', lengthFactor: 1 },
  irritated: { label: 'Irritated', howToTalk: 'You are irritated at being interrupted: clipped answers, a sigh, no jokes.', lengthFactor: 0.4 },
  frightened: { label: 'Frightened', howToTalk: 'You are frightened by what the student just said: you talk faster and ask questions back about whether it is serious.', lengthFactor: 1 },
};
