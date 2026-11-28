import type { Case, Category } from './schema';
import type { SessionData } from './session';
import { sprintResult, STATIONS } from './station';

/**
 * A small, anonymous summary of one finished interview, for the learner profile (kept in the browser): how much of
 * each part of the history was covered, which red flags were found, and the review cards for the ones missed.
 * No transcript and no personal data.
 */

export const DOMAINS = ['symptoms', 'red_flags', 'past_history', 'medication', 'lifestyle', 'family', 'social', 'ice'] as const;
export type Domain = (typeof DOMAINS)[number];

export const DOMAIN_LABELS: Record<Domain, string> = {
  symptoms: 'The symptom in detail',
  red_flags: 'Red flags',
  past_history: 'Past illnesses',
  medication: 'Medicines and allergies',
  lifestyle: 'Smoking and alcohol',
  family: 'Family history',
  social: 'Work, home and impact',
  ice: 'Ideas, concerns, expectations',
};

const DOMAIN_OF: Record<Category, Domain> = {
  presenting_complaint: 'symptoms',
  site: 'symptoms',
  onset: 'symptoms',
  character: 'symptoms',
  radiation: 'symptoms',
  associated_symptoms: 'symptoms',
  time_course: 'symptoms',
  exacerbating_relieving: 'symptoms',
  severity: 'symptoms',
  past_history: 'past_history',
  medication: 'medication',
  allergies: 'medication',
  smoking: 'lifestyle',
  alcohol: 'lifestyle',
  family_history: 'family',
  social: 'social',
  ideas: 'ice',
  concerns: 'ice',
  expectations: 'ice',
};

export interface ReviewCard {
  /** caseId:factId, stable across sessions. */
  id: string;
  caseId: string;
  factId: string;
  /** Front: the situation. */
  prompt: string;
  /** Back: the question to ask, and why. */
  question: string;
  answer: string;
  why: string;
}

export interface Outcome {
  sessionId: string;
  caseId: string;
  personaId: string;
  station: SessionData['station'];
  patient: string;
  title: string;
  endedAt: number;
  durationMs: number;
  studentTurns: number;
  /** 0-1 per domain (partly found counts half); absent when the case has nothing in that domain. */
  domains: Partial<Record<Domain, number>>;
  factsFound: number;
  factsTotal: number;
  redFlags: { factId: string; label: string; found: boolean }[];
  hintsUsed: number;
  jargon: number;
  empathy: number;
  /** Red-flag sprint only. */
  sprint?: { found: number; total: number; bonus: number };
  cards: ReviewCard[];
  /** The station was finished within its time limit (or untimed). */
  inTime: boolean;
  /** At least one trust-gated level was unlocked. */
  trustUnlocked: boolean;
  /** This patient was generated for the learner's weak spots. */
  madeForYou: boolean;
}

export function buildOutcome(c: Case, d: SessionData): Outcome {
  const lv = (id: string) => d.levels[id] ?? 0;
  const score = (ids: { id: string; levels: unknown[] }[]) =>
    ids.length ? ids.reduce((a, f) => a + (lv(f.id) >= f.levels.length ? 1 : lv(f.id) > 0 ? 0.5 : 0), 0) / ids.length : undefined;
  const domains: Partial<Record<Domain, number>> = {};
  for (const dom of DOMAINS) {
    const facts = dom === 'red_flags' ? c.facts.filter((f) => f.redFlag) : c.facts.filter((f) => f.essential && DOMAIN_OF[f.category] === dom);
    const v = dom === 'red_flags' ? (facts.length ? facts.filter((f) => lv(f.id) > 0).length / facts.length : undefined) : score(facts);
    if (v !== undefined) domains[dom] = Math.round(v * 100) / 100;
  }
  const ess = c.facts.filter((f) => f.essential);
  const students = d.turns.filter((t) => t.role === 'student');
  const pc = c.facts.find((f) => f.category === 'presenting_complaint');
  const situation = `${c.profile.name.split(' ')[0]}, ${c.profile.age}: ${pc ? pc.truth.replace(/\.$/, '').toLowerCase() : c.title}.`;
  const cards: ReviewCard[] = c.facts
    .filter((f) => f.redFlag && lv(f.id) === 0)
    .map((f) => ({
      id: `${c.id}:${f.id}`,
      caseId: c.id,
      factId: f.id,
      prompt: situation,
      question: `Ask about ${f.topicLabel}.`,
      answer: f.levels[f.levels.length - 1]!.clinical,
      why: f.teach ?? 'A warning sign to check in every patient with this complaint.',
    }));
  const durationMs = (d.endedAt ?? Date.now()) - d.startedAt;
  return {
    sessionId: d.id,
    caseId: c.id,
    personaId: d.personaId,
    station: d.station,
    patient: `${c.profile.name}, ${c.profile.age}`,
    title: c.title,
    endedAt: d.endedAt ?? Date.now(),
    durationMs,
    studentTurns: d.studentTurns,
    domains,
    factsFound: ess.filter((f) => lv(f.id) >= f.levels.length).length,
    factsTotal: ess.length,
    redFlags: c.facts.filter((f) => f.redFlag).map((f) => ({ factId: f.id, label: f.boardLabel, found: lv(f.id) > 0 })),
    hintsUsed: d.hints.length,
    jargon: students.filter((t) => t.role === 'student' && t.tags.jargon.length > 0).length,
    empathy: students.filter((t) => t.role === 'student' && t.tags.empathy).length,
    ...(d.station === 'sprint' ? { sprint: (({ found, total, bonus }) => ({ found, total, bonus }))(sprintResult(c, d)) } : {}),
    cards,
    inTime: d.timeLimitMs == null || durationMs <= d.timeLimitMs + 5000 || STATIONS[d.station].limitMs == null,
    trustUnlocked: c.facts.some((f) => f.levels.some((l, i) => l.minTrust !== undefined && lv(f.id) >= i + 1)),
    madeForYou: c.focus.length > 0,
  };
}
