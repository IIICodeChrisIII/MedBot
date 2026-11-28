import { z } from 'zod';
import type { Case, Fact } from './schema';
import { levelDepth, levelLabel, isKeyFact, CATEGORY_LABELS } from './schema';
import type { SessionData, StudentTurn, PatientTurn } from './session';
import type { LLM, Usage } from './llm';
import { fmtClock } from './text';
import { effectiveMinTrust } from './disclosure';
import { DELIVERY, summariseDelivery, type DeliverySummary } from './delivery';

/**
 * End-of-session report ("the water drains away"). Everything countable is deterministic; one optional LLM call
 * rewrites the coaching notes in warmer plain language without adding facts.
 */

export interface ReportChip {
  factId: string;
  level: number;
  label: string;
  depth: 1 | 2 | 3;
  state: 'found' | 'volunteered' | 'missed';
  redFlag: boolean;
  /** A key teaching point (schema isKeyFact). */
  key: boolean;
  /** Why this fact matters (the case's teaching note), for red flags and key facts. */
  why?: string;
  t?: number;
}

export interface CoachNote {
  kind: 'bad' | 'info' | 'good';
  title: string;
  text: string;
  t?: number;
}

export interface Report {
  sessionId: string;
  patient: string;
  persona: string;
  durationMs: number;
  chips: ReportChip[];
  counts: {
    factsFound: number;
    factsPartial: number;
    factsMissed: number;
    factsTotal: number;
    levelsFound: number;
    levelsTotal: number;
    openQuestions: number;
    closedQuestions: number;
    empathy: number;
    jargon: number;
    interruptions: number;
    volunteered: number;
    studentTurns: number;
  };
  redFlagsMissed: { factId: string; label: string; why: string }[];
  notes: CoachNote[];
  trustTimeline: { t: number; trust: number; emotion: string }[];
  flags: SessionData['flags'];
  latency: { median: number | null; p90: number | null; n: number };
  /** Voice mode: pace, filler words and pauses (null in text mode). */
  delivery: DeliverySummary | null;
  costUsd: number;
  notesSource: 'rules' | 'llm';
}

function firstName(c: Case) {
  return c.profile.name.split(' ')[0]!;
}
function pronoun(c: Case) {
  return c.profile.sex === 'female' ? { s: 'she', o: 'her', p: 'her' } : { s: 'he', o: 'him', p: 'his' };
}

export function buildReport(c: Case, d: SessionData, personaLabel: string, trustShift: number): Report {
  const levelsFound = new Map(d.reveals.map((r) => [`${r.factId}:${r.level}`, r]));
  const chips: ReportChip[] = [];
  for (const f of c.facts) {
    f.levels.forEach((_, i) => {
      const r = levelsFound.get(`${f.id}:${i + 1}`);
      chips.push({
        factId: f.id,
        level: i + 1,
        label: levelLabel(f, i + 1),
        depth: levelDepth(f, i + 1),
        state: r ? (r.via === 'volunteered' ? 'volunteered' : 'found') : 'missed',
        redFlag: f.redFlag,
        key: isKeyFact(f),
        ...(f.teach && (f.redFlag || isKeyFact(f)) ? { why: f.teach } : {}),
        t: r?.t,
      });
    });
  }
  const essential = c.facts.filter((f) => f.essential);
  const lvl = (f: Fact) => d.levels[f.id] ?? 0;
  const factsFound = essential.filter((f) => lvl(f) >= f.levels.length).length;
  const factsPartial = essential.filter((f) => lvl(f) > 0 && lvl(f) < f.levels.length).length;
  const factsMissed = essential.filter((f) => lvl(f) === 0).length;

  const students = d.turns.filter((t): t is StudentTurn => t.role === 'student');
  const open = students.filter((s) => s.tags.questionType === 'open').length;
  const closed = students.filter((s) => s.tags.questionType === 'closed').length;
  const empathy = students.filter((s) => s.tags.empathy);
  const jargonTurns = students.filter((s) => s.tags.jargon.length > 0);
  const interrupts = students.filter((s) => s.tags.interruption);
  const P = pronoun(c);
  const name = firstName(c);
  const notes: CoachNote[] = [];

  // 1. Red flags never asked
  const redFlagsMissed = c.facts
    .filter((f) => f.redFlag && lvl(f) === 0)
    .map((f) => ({ factId: f.id, label: f.boardLabel, why: f.teach ?? `This is a warning sign to check in every patient with ${CATEGORY_LABELS[f.category].toLowerCase()} symptoms.` }));
  for (const r of redFlagsMissed) {
    const f = c.facts.find((x) => x.id === r.factId)!;
    notes.push({ kind: 'bad', title: 'Warning sign missed', text: `You never asked ${f.topicLabel}. ${r.why}` });
  }

  // 2. Accepted a vague answer without the follow-up
  for (const f of c.facts) {
    const cur = lvl(f);
    if (cur === 0 || cur >= f.levels.length) continue;
    const next = f.levels[cur]!;
    const locked = d.lockedAsks.find((a) => a.factId === f.id && a.outcome === 'locked_trust');
    if (next.trigger === 'followup' && next.minTrust === undefined) {
      notes.push({
        kind: 'info',
        title: 'One more question',
        text: `You accepted "${f.levels[cur - 1]!.says}" about ${f.topicLabel}. One more specific question would have found: ${levelLabel(f, cur + 1).replace(/"/g, '')}.`,
      });
    } else if (locked) {
      notes.push({
        kind: 'info',
        title: 'Not enough trust yet',
        text: `You came back to ${f.topicLabel}, but ${name} did not trust you enough yet (needs ${effectiveMinTrust(next.minTrust, trustShift)}). Empathy and open questions build trust.`,
        t: locked.t,
      });
    } else if (next.minTrust !== undefined) {
      notes.push({ kind: 'info', title: 'Go back to it', text: `${name} gave a first answer about ${f.topicLabel}. Coming back to it later, once ${P.s} trusts you, gets the full story.` });
    }
  }

  // 3. Jargon
  if (jargonTurns.length > 0) {
    const items = jargonTurns.map((s) => `"${s.tags.jargon.join('", "')}" at ${fmtClock(s.t)}`).join(', ');
    notes.push({ kind: 'info', title: 'Medical words', text: `You said ${items}. ${name} didn't understand, and trusted you a little less${jargonTurns.length > 1 ? ' each time' : ''}.`, t: jargonTurns[0]!.t });
  }

  // 4. Interruptions
  if (interrupts.length > 0) {
    notes.push({ kind: interrupts.length >= 2 ? 'bad' : 'info', title: 'Interruptions', text: `You talked over ${name} ${interrupts.length} time${interrupts.length > 1 ? 's' : ''} (${interrupts.map((s) => fmtClock(s.t)).join(', ')}). Each one cost trust${interrupts.length >= 2 ? `, and ${P.s} got irritated` : ''}.` });
  }

  // 5. Concerns (ICE)
  const concernFacts = c.facts.filter((f) => f.category === 'concerns');
  for (const f of concernFacts) {
    const askedIt = students.some((s) => s.asked.some((a) => a.factId === f.id)) || d.lockedAsks.some((a) => a.factId === f.id);
    if (lvl(f) > 0) continue;
    if (!askedIt) notes.push({ kind: 'bad', title: 'Concerns not explored', text: `You never asked what worries ${P.o}, so the most important part stayed hidden: ${f.boardLabel.toLowerCase()}.` });
    else notes.push({ kind: 'info', title: 'Concerns', text: `You asked about ${P.p} worries, but ${P.s} wasn't ready to tell you yet. Build trust first (empathy, explaining why you ask), then ask again.` });
  }
  const ideas = c.facts.find((f) => f.category === 'ideas');
  const expect = c.facts.find((f) => f.category === 'expectations');
  if (ideas && lvl(ideas) === 0 && expect && lvl(expect) === 0)
    notes.push({ kind: 'info', title: 'Ideas and expectations', text: `You didn't ask what ${P.s} thinks is going on or what ${P.s} hopes for today. Both shape how ${P.s} will take your advice.` });

  // 6. Question style
  if (closed > Math.max(4, open * 2.5))
    notes.push({ kind: 'info', title: 'Question style', text: `Mostly closed questions (${closed} closed, ${open} open). Open questions ("Tell me about...") get longer answers and build trust.` });

  // 7. Empathy
  if (students.length >= 6 && empathy.length === 0)
    notes.push({ kind: 'info', title: 'Empathy', text: `No empathic statements in ${students.length} turns. A short "That sounds worrying" goes a long way with ${name}.` });

  // 7b. How the student spoke (voice mode): pace, filler words, long pauses. Behaviour only, never feelings.
  const delivery = summariseDelivery(students);
  if (delivery) {
    const pace = delivery.medianWpm ?? delivery.fastest?.wpm;
    if (pace !== undefined && (delivery.fastTurns >= 2 || pace >= DELIVERY.fastWpm))
      notes.push({
        kind: 'info',
        title: 'Pace',
        text: `Your questions came at about ${pace} words a minute${delivery.fastest ? ` (fastest ${delivery.fastest.wpm} at ${fmtClock(delivery.fastest.t)})` : ''}. Patients follow best at about ${DELIVERY.comfortable}; slow down most for important or worrying questions.`,
        t: delivery.fastest?.t,
      });
    if (delivery.fillersPerMin !== null && delivery.fillers >= 5 && delivery.fillersPerMin >= 4)
      notes.push({ kind: 'info', title: 'Filler words', text: `You said "um", "uh" or "er" ${delivery.fillers} times (about ${delivery.fillersPerMin} a minute of speaking). A short silent pause works better than a filler.` });
    if (delivery.longPauses >= 2 && delivery.longestPauseMs !== null)
      notes.push({
        kind: 'info',
        title: 'Long pauses',
        text: `${delivery.longPauses} times you paused more than ${DELIVERY.longPauseMs / 1000} seconds before your next question (longest ${Math.round(delivery.longestPauseMs / 1000)} s). With a structure in mind (the main symptom, then past illnesses, medicines, family, daily life and the patient's own worries) the next question comes more easily.`,
      });
  }

  // 8. Something done well (pick the best one)
  const good: CoachNote[] = [];
  for (const f of c.facts) {
    const first = f.levels[0];
    if (f.levels.length >= 2 && lvl(f) >= 2 && f.levels[1]!.trigger === 'followup' && first)
      good.push({ kind: 'good', title: 'Great follow-up', text: `Great follow-up on ${f.topicLabel}: you got from "${first.says}" to "${f.levels[1]!.says}"` });
  }
  for (const f of concernFacts) if (lvl(f) > 0) good.unshift({ kind: 'good', title: 'Trust earned', text: `${name} trusted you enough to share ${P.p} real worry: "${f.levels[0]!.says}"` });
  for (const f of c.facts.filter((x) => x.redFlag && lvl(x) > 0)) good.push({ kind: 'good', title: 'Safety check', text: `You checked ${f.topicLabel}. That's the question that tells a doctor how urgent this is.` });
  if (empathy.length >= 2) good.push({ kind: 'good', title: 'Empathy', text: `${empathy.length} empathic statements. ${name} noticed: trust went up each time.` });
  if (students.some((s) => s.tags.greeting)) good.push({ kind: 'good', title: 'Good start', text: 'You introduced yourself. Patients relax when they know who they are talking to.' });
  if (delivery && delivery.judged >= 4 && delivery.fastTurns <= 1 && delivery.medianWpm !== null && delivery.medianWpm <= DELIVERY.fastWpm - 15)
    good.push({ kind: 'good', title: 'Calm pace', text: `You spoke at a steady pace (about ${delivery.medianWpm} words a minute), easy for ${name} to follow.` });
  if (good.length > 0) notes.push(good[0]!);
  if (good.length > 1 && notes.filter((n) => n.kind === 'good').length < 2) notes.push(good[1]!);

  const order = { bad: 0, info: 1, good: 2 } as const;
  notes.sort((a, b) => order[a.kind] - order[b.kind]);

  const lat = d.turns
    .filter((t): t is PatientTurn => t.role === 'patient' && typeof t.latencyMs === 'number')
    .map((t) => t.latencyMs!)
    .sort((a, b) => a - b);
  return {
    sessionId: d.id,
    patient: `${c.profile.name}, ${c.profile.age}`,
    persona: personaLabel,
    durationMs: (d.endedAt ?? Date.now()) - d.startedAt,
    chips,
    counts: {
      factsFound,
      factsPartial,
      factsMissed,
      factsTotal: essential.length,
      levelsFound: chips.filter((x) => x.state !== 'missed').length,
      levelsTotal: chips.length,
      openQuestions: open,
      closedQuestions: closed,
      empathy: empathy.length,
      jargon: jargonTurns.length,
      interruptions: interrupts.length,
      volunteered: chips.filter((x) => x.state === 'volunteered').length,
      studentTurns: students.length,
    },
    redFlagsMissed,
    notes,
    trustTimeline: d.trustLog.map((x) => ({ t: x.t, trust: x.trust, emotion: x.emotion })),
    flags: d.flags,
    latency: { median: lat.length ? lat[Math.floor((lat.length - 1) / 2)]! : null, p90: lat.length ? lat[Math.floor((lat.length - 1) * 0.9)]! : null, n: lat.length },
    delivery,
    costUsd: d.usage.costUsd + d.usage.realtimeCostUsd,
    notesSource: 'rules',
  };
}

const PolishSchema = z.object({ notes: z.array(z.object({ title: z.string(), text: z.string() })) });

/** One LLM call that rewrites the notes in plain, warm language. Falls back to the rule texts on any problem. */
export async function polishNotes(llm: LLM, report: Report, c: Case): Promise<{ report: Report; usage?: Usage }> {
  if (llm.kind === 'mock' || report.notes.length === 0) return { report };
  try {
    const { data, usage } = await llm.structured({
      purpose: 'feedback',
      system: [
        'You are a friendly clinical-skills tutor giving a medical student feedback after a practice history-taking interview.',
        'Rewrite each note in plain, encouraging English, second person, one or two sentences each. Keep every fact, quote, number and timestamp exactly. Add nothing new. Keep the same order and the same number of notes.',
        `Patient: ${c.profile.name}, ${c.profile.age}.`,
      ].join('\n'),
      input: JSON.stringify(report.notes.map((n) => ({ title: n.title, text: n.text }))),
      schema: PolishSchema,
      name: 'notes',
      maxOutputTokens: 900,
      mock: () => ({ notes: report.notes.map((n) => ({ title: n.title, text: n.text })) }),
    });
    if (data.notes.length !== report.notes.length) return { report, usage };
    return { report: { ...report, notes: report.notes.map((n, i) => ({ ...n, title: data.notes[i]!.title, text: data.notes[i]!.text })), notesSource: 'llm' }, usage };
  } catch {
    return { report };
  }
}
