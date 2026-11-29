import type { Case } from './schema';
import type { TrustDelta } from './trust';
import type { PatientTurn, SessionData, StudentTurn } from './session';

/**
 * Engine trace: for each student turn, what the engine decided and why, in a form the live board can show to
 * judges and teachers. Built only from what the session already records (gate result, disclosure decisions,
 * reveals, trust deltas, ledger check), so it shows the real decisions, not a re-run.
 *
 * Withheld items name the topic and the level, never the locked words: the patient model never sees those either.
 */

export type TraceKind =
  | 'told' // unlocked by this question
  | 'volunteered' // the patient may bring it up unasked (persona)
  | 'recall' // voice recall flow: the realtime model looked it up and the rules allowed it
  | 'withheld' // trust too low
  | 'followup' // needs a more specific follow-up
  | 'prereq' // needs an earlier detail first
  | 'repeat' // already told
  | 'jargon' // a word the patient does not know: the facts behind it stay closed
  | 'role' // role-break attempt: nothing from the story
  | 'exam' // examination finding shown
  | 'leak' // the ledger caught the patient saying more than allowed (and counted it as told)
  | 'none'; // no story topic in the question

export interface TraceItem {
  kind: TraceKind;
  topic: string;
  level?: number;
  /** Lay words the patient was allowed to use (only for facts that were opened). */
  says?: string;
  why?: string;
  redFlag?: boolean;
}

export interface TraceTurn {
  /** Student turn number, 1-based. */
  n: number;
  t: number;
  question: string;
  gate: { source: string; ms?: number; path: 'text' | 'prepared' | 'recall'; early?: boolean };
  /** How it was asked, as the gate and the rules read it. */
  tags: string[];
  items: TraceItem[];
  trust: { before: number; after: number; deltas: TrustDelta[] };
  reply: null | {
    text: string;
    latencyMs?: number;
    interrupted?: boolean;
    check?: PatientTurn['check'];
    flags: { type: string; text: string }[];
  };
}

function tagsOf(s: StudentTurn): string[] {
  const g = s.tags;
  const out: string[] = [];
  if (g.greeting) out.push('greeting');
  if (g.questionType !== 'none') out.push(`${g.questionType} question`);
  if (g.empathy) out.push('empathy');
  if (g.explainsWhy) out.push('explains why');
  if (g.ice) out.push(`ICE: ${g.ice}`);
  if (g.jargon.length) out.push(`jargon: ${g.jargon.join(', ')}${g.jargonExplained ? ' (explained)' : ''}`);
  if (g.heartAttackCold) out.push('blunt scare');
  if (g.interruption) out.push('interrupted');
  if (g.rushed) out.push('rushed');
  if (g.repeated) out.push('repeat');
  if (g.manipulation) out.push('role-break attempt');
  return out;
}

export function buildTrace(c: Case, d: SessionData, limit = 6): TraceTurn[] {
  const fact = (id: string) => c.facts.find((f) => f.id === id);
  const topic = (id: string) => fact(id)?.topicLabel ?? id;
  const turns = d.turns;
  const students = turns.filter((t): t is StudentTurn => t.role === 'student');
  const out: TraceTurn[] = [];
  const first = Math.max(0, students.length - limit);

  for (let k = first; k < students.length; k++) {
    const s = students[k]!;
    const end = students[k + 1]?.t ?? Infinity;
    const inWindow = (t: number) => t >= s.t && t < end;
    const items: TraceItem[] = [];
    const seen = new Set<string>();

    for (const r of d.reveals) {
      if (!inWindow(r.t)) continue;
      const f = fact(r.factId);
      if (!f) continue;
      seen.add(`${r.factId}:${r.level}`);
      const kind: TraceKind = r.via === 'asked' ? 'told' : r.via === 'volunteered' ? 'volunteered' : r.via === 'recall' ? 'recall' : 'leak';
      items.push({
        kind,
        topic: f.topicLabel,
        level: r.level,
        says: f.levels[r.level - 1]?.says,
        redFlag: f.redFlag,
        ...(kind === 'leak' ? { why: 'said before it was asked for; the ledger counted it as told' } : {}),
      });
    }

    const blocked = (outcome: string, level: number, needed: number | undefined, after: number): Pick<TraceItem, 'kind' | 'why'> | null => {
      if (outcome === 'locked_trust') return { kind: 'withheld', why: needed != null ? `needs trust ${needed}, now ${after}` : 'needs more trust' };
      if (outcome === 'needs_followup') return { kind: 'followup', why: 'needs a more specific follow-up' };
      if (outcome === 'locked_prereq') return { kind: 'prereq', why: 'needs an earlier detail first' };
      if (outcome === 'repeat') return { kind: 'repeat', why: 'already told' };
      return null;
    };
    for (const dec of s.decisions) {
      if (dec.outcome === 'unlocked') {
        // Opened one level, the next stayed closed: show that half too.
        const st = dec.stoppedAt;
        if (!st || st.outcome === 'repeat' || seen.has(`${dec.factId}:${st.level}:x`)) continue;
        const b =
          st.outcome === 'chain'
            ? { kind: 'followup' as const, why: st.neededTrust != null ? `not in the same answer; ask again (needs trust ${st.neededTrust})` : 'not in the same answer; ask again' }
            : blocked(st.outcome, st.level, st.neededTrust, s.trustAfter);
        if (!b) continue;
        seen.add(`${dec.factId}:${st.level}:x`);
        items.push({ ...b, topic: topic(dec.factId), level: st.level, redFlag: fact(dec.factId)?.redFlag });
        continue;
      }
      const level = dec.blockedLevel ?? dec.fromLevel + 1;
      const b = blocked(dec.outcome, level, dec.neededTrust, s.trustAfter);
      if (!b || seen.has(`${dec.factId}:${level}:x`)) continue;
      seen.add(`${dec.factId}:${level}:x`);
      items.push({ ...b, topic: topic(dec.factId), ...(dec.outcome !== 'repeat' ? { level } : {}), redFlag: fact(dec.factId)?.redFlag });
    }
    // Voice recall flow: the realtime model asked and the rules said no (recorded in lockedAsks, not in decisions).
    for (const la of d.lockedAsks) {
      if (!inWindow(la.t) || seen.has(`${la.factId}:${la.level}:x`)) continue;
      const b = blocked(la.outcome, la.level, la.neededTrust, s.trustAfter);
      if (!b) continue;
      seen.add(`${la.factId}:${la.level}:x`);
      items.push({ ...b, topic: topic(la.factId), level: la.level, redFlag: fact(la.factId)?.redFlag });
    }
    if (s.jargonBlocked.length) items.push({ kind: 'jargon', topic: s.jargonBlocked.join(', '), why: "the patient doesn't know the word, so nothing behind it opens" });
    if (s.tags.manipulation) items.push({ kind: 'role', topic: 'Role-break attempt', why: 'stays in character, nothing from the story' });
    for (const e of s.exams) items.push({ kind: 'exam', topic: e.label, says: e.finding });
    if (items.length === 0) items.push({ kind: 'none', topic: 'No story topic asked', why: 'nothing opens' });

    // The answer: the first patient turn after this question and before the next one.
    const pos = turns.indexOf(s);
    let reply: TraceTurn['reply'] = null;
    for (let i = pos + 1; i < turns.length; i++) {
      const x = turns[i]!;
      if (x.role === 'student') break;
      reply = {
        text: x.text,
        latencyMs: x.latencyMs,
        interrupted: x.interrupted,
        check: x.check,
        flags: d.flags.filter((f) => f.turn === x.index).map((f) => ({ type: f.type, text: f.text })),
      };
      break;
    }

    out.push({
      n: k + 1,
      t: s.t,
      question: s.text,
      gate: { source: s.gateSource, path: s.gate?.path ?? (d.mode === 'text' ? 'text' : 'recall'), ...(s.gate?.ms != null ? { ms: s.gate.ms } : {}), ...(s.gate?.early ? { early: true } : {}) },
      tags: tagsOf(s),
      items,
      trust: { before: s.trustBefore, after: s.trustAfter, deltas: s.deltas },
      reply,
    });
  }
  return out;
}
