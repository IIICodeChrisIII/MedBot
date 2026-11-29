import type { Case, Persona } from './schema';
import { isKeyFact, levelDepth, levelLabel } from './schema';
import { compilePersona, type CompiledPersona } from './persona';
import { applyTurn, initialTrust, moodFromTrust, EMOTION_TEXT, type TrustDelta, type TrustState, type TurnTags, type Emotion } from './trust';
import { decide, volunteerCandidates, thresholds, type Ask, type Decision } from './disclosure';
import { classifyTurn, followupKind, mockAsked, type GateResult } from './gate';
import { normalize } from './text';
import { examRequests } from './exam';
import { buildInstructions, paceSection, patientReply, planNote, recallOutput, seedFor, type PatientContext, type RecallOutput, type TurnPlan, type VoiceFlow } from './patient';
import { checkUtterance, type Flag, type LedgerEntry } from './ledger';
import type { LLM, Msg, Usage } from './llm';
import { PROMPT_VERSION } from './version';
import { realtimeCost, type RealtimeUsage } from './pricing';
import { STATIONS, type Station } from './station';
import type { Reflection, Viva } from './reflect';
import { DELIVERY, isRushing, measureDelivery, type Delivery, type DeliveryInput } from './delivery';
import { buildTrace, type TraceTurn } from './trace';

export type Mode = 'text' | 'voice';

export interface StudentTurn {
  index: number;
  role: 'student';
  text: string;
  t: number;
  tags: TurnTags & { greeting: boolean };
  asked: Ask[];
  decisions: Decision[];
  jargonBlocked: string[];
  trustBefore: number;
  trustAfter: number;
  deltas: TrustDelta[];
  emotion: Emotion;
  gateSource: string;
  /** Examination findings shown for this turn (examination on request). */
  exams: { id: string; label: string; finding: string }[];
  /** Voice mode: how the student spoke (pace, fillers, pause before it). */
  delivery?: Delivery;
  /**
   * How the gate ran for this turn (engine trace on the board). path: text = decided before the text reply;
   * prepared = voice fast answers (decided before the spoken answer; early = from a guess made while still talking);
   * recall = voice recall flow (the realtime model looked facts up itself, the gate only scored trust afterwards).
   */
  gate?: { ms?: number; path: 'text' | 'prepared' | 'recall'; early?: boolean };
}

export interface PatientTurn {
  index: number;
  role: 'patient';
  text: string;
  t: number;
  latencyMs?: number;
  source: string;
  interrupted?: boolean;
  /** (fact, level) pairs revealed for the first time in this patient turn. */
  revealed: { factId: string; level: number }[];
  /** The fact ledger's check of this answer, once it is back (engine trace on the board). */
  check?: { source: string; stated: number; remembered: number; flags: number; ms: number };
}

export type TurnRecord = StudentTurn | PatientTurn;

export interface RevealEvent {
  factId: string;
  level: number;
  studentTurn: number;
  t: number;
  via: 'asked' | 'volunteered' | 'recall' | 'leak';
}

export interface UsageTotals {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  byPurpose: Record<string, { calls: number; costUsd: number; ms: number }>;
  realtimeCostUsd: number;
  realtimeResponses: number;
}

export interface SessionData {
  id: string;
  caseId: string;
  personaId: string;
  mode: Mode;
  startedAt: number;
  endedAt: number | null;
  status: 'active' | 'ended';
  promptVersion: string;
  provider: { kind: string; model: string; realtimeModel?: string };
  trust: TrustState;
  levels: Record<string, number>;
  reveals: RevealEvent[];
  lockedAsks: { factId: string; level: number; neededTrust?: number; outcome: string; studentTurn: number; t: number }[];
  turns: TurnRecord[];
  ledger: LedgerEntry[];
  flags: Flag[];
  corrections: { text: string; addedAtTurn: number }[];
  usage: UsageTotals;
  trustLog: { studentTurn: number; t: number; trust: number; emotion: Emotion; deltas: TrustDelta[] }[];
  lastFactIds: string[];
  studentTurns: number;
  errors: string[];
  /** Voice mode: recall calls made by the realtime model. */
  recalls: { t: number; topic: string; specificity: string; question: string; status: string; ms: number }[];
  /** Practice, OSCE station or red-flag sprint (see station.ts). */
  station: Station;
  /** Time limit of the station (null = untimed). The clock starts when the interview begins (after reading). */
  timeLimitMs: number | null;
  /** Socratic hints given in practice mode. */
  hints: { t: number; area: string; text: string }[];
  /** Before the report: confidence and the student's differential (see reflect.ts). */
  reflection?: Reflection;
  viva?: Viva;
  /** Voice mode: how often the patient has been told to react to the student's pace (capped). */
  paceNotes?: number;
  /** Voice mode: how the patient gets its facts (see VoiceFlow). Missing = 'recall'. */
  voiceFlow?: VoiceFlow;
}

/** Voice pre-recall: what the patient may say for one question, decided before the answer. */
export interface VoicePrep {
  turn: StudentTurn;
  plan: TurnPlan;
  /** The NOTE FOR THIS TURN handed to the realtime model (the text-mode note, plus the pace remark if any). */
  note: string;
  /** 'none' when the answer must not touch the story at all (jargon only, role-break attempt, examination only). */
  toolChoice: 'auto' | 'none';
  /** The gate result came from a guess made while the student was still talking. */
  reused: boolean;
  /** How long this call waited for the gate. */
  gateMs: number;
}

/** Voice pre-recall: the gate missed its deadline, so this answer uses recall; the turn is recorded when the gate is back. */
export interface VoiceFallback {
  fallback: true;
  turn: Promise<StudentTurn>;
}

type Classified = { result: GateResult; usage?: Usage };
type PrepOptions = { interruption?: boolean; delivery?: DeliveryInput; t?: number };
type GateTiming = { ms?: number; early?: boolean; prepared?: boolean };

export interface SessionOptions {
  id: string;
  case: Case;
  persona: Persona;
  nativePersona?: Persona;
  llm: LLM;
  mode: Mode;
  clock?: () => number;
  realtimeModel?: string;
  station?: Station;
}

const CORRECTION_TTL = 3;

/** Voice pre-recall: how many words a guess made while the student talked may lack at the end (about a second). */
const MAX_GUESS_TAIL = 4;
/** Hesitation sounds Deepgram keeps; they never change what was asked, so guesses are matched without them. */
const FILLERS = new Set(['um', 'umm', 'uh', 'uhm', 'erm', 'er', 'ah', 'hmm', 'mm', 'mhm']);
/** A question's words for matching guesses: lower case, no punctuation, no fillers. */
export function specWords(text: string): string[] {
  return normalize(text)
    .trim()
    .split(' ')
    .filter((w) => w && !FILLERS.has(w));
}

export function openingFor(c: Case, personaId: string): string {
  return c.openingByPersona[personaId] ?? c.openingLine;
}

export class Session {
  data: SessionData;
  readonly case: Case;
  readonly persona: CompiledPersona;
  llm: LLM;
  private clock: () => number;
  private listeners = new Set<(s: Session) => void>();
  /** Voice pre-recall: gate results for partial transcripts, made while the student is still talking. */
  private spec = new Map<string, { words: string[]; p: Promise<Classified> }>();

  constructor(opts: SessionOptions, data?: SessionData) {
    this.case = opts.case;
    this.persona = compilePersona(opts.persona, opts.case, opts.nativePersona);
    this.llm = opts.llm;
    this.clock = opts.clock ?? (() => Date.now());
    if (data) {
      this.data = Session.upgrade(data);
      return;
    }
    const startedAt = this.clock();
    const trust = initialTrust(this.persona.startTrust);
    trust.emotion = moodFromTrust(trust.trust, this.persona.anxious);
    this.data = {
      id: opts.id,
      caseId: opts.case.id,
      personaId: opts.persona.id,
      mode: opts.mode,
      startedAt,
      endedAt: null,
      status: 'active',
      promptVersion: PROMPT_VERSION,
      provider: { kind: opts.llm.kind, model: opts.llm.model, realtimeModel: opts.realtimeModel },
      trust,
      levels: Object.fromEntries(opts.case.facts.map((f) => [f.id, 0])),
      reveals: [],
      lockedAsks: [],
      turns: [{ index: 0, role: 'patient', text: openingFor(opts.case, opts.persona.id), t: 0, source: 'case', revealed: [] }],
      ledger: [],
      flags: [],
      corrections: [],
      usage: { calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, byPurpose: {}, realtimeCostUsd: 0, realtimeResponses: 0 },
      trustLog: [{ studentTurn: -1, t: 0, trust: trust.trust, emotion: trust.emotion, deltas: [] }],
      lastFactIds: [],
      studentTurns: 0,
      errors: [],
      recalls: [],
      station: opts.station ?? 'practice',
      timeLimitMs: STATIONS[opts.station ?? 'practice'].limitMs,
      hints: [],
    };
  }

  /** Older saved sessions predate stations and hints. */
  static upgrade(d: SessionData): SessionData {
    d.recalls ??= [];
    d.lockedAsks ??= [];
    d.station ??= 'practice';
    d.timeLimitMs ??= null;
    d.hints ??= [];
    return d;
  }

  /** Timed stations: the clock starts now (after the reading time), with the opening line still at 0. */
  begin() {
    if (this.data.studentTurns > 0) return;
    this.data.startedAt = this.clock();
    this.emit();
  }

  /** Remaining time of a timed station (null when untimed). */
  remainingMs(): number | null {
    if (this.data.timeLimitMs == null) return null;
    return this.data.timeLimitMs - (this.clock() - this.data.startedAt);
  }

  // ------------------------------------------------------------ plumbing

  onChange(fn: (s: Session) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private emit() {
    for (const fn of this.listeners) {
      try {
        fn(this);
      } catch {
        /* listener errors must not break the engine */
      }
    }
  }
  now(): number {
    return this.clock() - this.data.startedAt;
  }
  /** Count an LLM call against this session (also used by the coach, note, hint and viva calls). */
  addUsage(u?: Usage) {
    if (!u) return;
    const U = this.data.usage;
    U.calls += 1;
    U.inputTokens += u.inputTokens;
    U.outputTokens += u.outputTokens;
    U.costUsd += u.costUsd;
    const b = (U.byPurpose[u.purpose] ??= { calls: 0, costUsd: 0, ms: 0 });
    b.calls += 1;
    b.costUsd += u.costUsd;
    b.ms += u.ms;
  }
  addRealtimeUsage(model: string, u: RealtimeUsage) {
    this.data.usage.realtimeCostUsd += realtimeCost(model, u);
    this.data.usage.realtimeResponses += 1;
    this.emit();
  }
  private err(msg: string) {
    this.data.errors.push(`${new Date().toISOString()} ${msg}`);
    if (this.data.errors.length > 50) this.data.errors.shift();
  }

  ctx(): PatientContext {
    const turnNo = this.data.studentTurns;
    return {
      case: this.case,
      persona: this.persona,
      levels: this.data.levels,
      trust: this.data.trust.trust,
      emotion: this.data.trust.emotion,
      ledger: this.data.ledger,
      corrections: this.data.corrections.filter((c) => c.addedAtTurn >= turnNo - CORRECTION_TTL).map((c) => c.text),
    };
  }

  /** Voice mode: the remark the browser may add for the next answer (null when the student is not rushing). */
  paceRemark(): string | null {
    const p = this.paceNote();
    return p ? paceSection(this.persona, p) : null;
  }

  /** Voice mode: the last student turn was rushed, so the patient remarks on it if the student keeps rushing. */
  private paceNote(): { wpm: number; nth: number } | undefined {
    const last = [...this.data.turns].reverse().find((t): t is StudentTurn => t.role === 'student');
    return last?.tags.rushed && last.delivery?.wpm ? { wpm: last.delivery.wpm, nth: this.data.paceNotes ?? 1 } : undefined;
  }

  instructions(mode: Mode = this.data.mode): string {
    return buildInstructions(this.ctx(), mode, this.data.voiceFlow ?? 'recall');
  }

  history(): Msg[] {
    return this.data.turns.map((t) => ({ role: t.role === 'student' ? 'user' : 'assistant', content: t.text }));
  }

  private patientSoFar(): string {
    return this.data.turns
      .filter((t) => t.role === 'patient')
      .map((t) => t.text.toLowerCase())
      .join(' ');
  }

  private reveal(factId: string, level: number, via: RevealEvent['via']): { factId: string; level: number }[] {
    const cur = this.data.levels[factId] ?? 0;
    const out: { factId: string; level: number }[] = [];
    for (let l = cur + 1; l <= level; l++) {
      this.data.reveals.push({ factId, level: l, studentTurn: this.data.studentTurns - 1, t: this.now(), via });
      out.push({ factId, level: l });
    }
    if (level > cur) this.data.levels[factId] = level;
    return out;
  }

  /** Keep the transcript in time order: in voice mode a student transcript can arrive after the reply started. */
  private pushTurn(t: TurnRecord) {
    this.data.turns.push(t);
    this.data.turns.sort((a, b) => a.t - b.t);
  }

  // ------------------------------------------------------------ student turn

  /**
   * Classify a student turn and update trust and emotion. In text mode (unlock=true) also run the disclosure
   * rules and unlock facts; in voice mode the realtime model unlocks facts through recall().
   */
  async processStudent(text: string, opts: { interruption?: boolean; unlock: boolean; t?: number; delivery?: DeliveryInput; classified?: Classified; gate?: GateTiming }): Promise<{ turn: StudentTurn; plan: TurnPlan }> {
    const t = opts.t ?? this.now();
    const index = this.data.studentTurns;
    // A classification made earlier (voice pre-recall) has already been counted in the usage.
    const g0 = this.clock();
    const { result, usage } = opts.classified ?? (await this.runGate(text));
    const gate: StudentTurn['gate'] = {
      ms: opts.classified ? opts.gate?.ms : this.clock() - g0,
      path: opts.gate?.prepared ? 'prepared' : opts.unlock ? 'text' : 'recall',
      ...(opts.gate?.early ? { early: true } : {}),
    };
    if (!opts.classified) this.addUsage(usage);
    if (result.error) this.err(`gate fallback: ${result.error}`);

    const exams = examRequests(this.case, text);
    // An exam request ("May I take your blood pressure?") is not a history question. The LLM gate leaves it out
    // itself; the offline keyword gate cannot, so its topics are ignored for exam turns.
    const asked = exams.length > 0 && result.source !== 'llm' ? [] : result.asked.filter((a) => this.case.facts.some((f) => f.id === a.factId));
    const factOf = (id: string) => this.case.facts.find((f) => f.id === id)!;
    const rules = { trustShift: this.persona.trustShift, chainTrustLevels: this.persona.chainTrustLevels };

    // A repeated question is one where every topic asked is already fully told. Voice mode: the realtime model calls
    // recall (and unlocks the fact) before this transcript arrives, so levels recalled since the previous student turn
    // are the answer to this very question and do not make it a repeat.
    const prevStudentT = [...this.data.turns].reverse().find((x) => x.role === 'student')?.t ?? -Infinity;
    const toldBefore: Record<string, number> = { ...this.data.levels };
    if (!opts.unlock) {
      for (const r of this.data.reveals) if (r.via === 'recall' && r.t > prevStudentT) toldBefore[r.factId] = Math.min(toldBefore[r.factId] ?? 0, r.level - 1);
    }
    const pre = asked.map((a) => decide(factOf(a.factId), toldBefore[a.factId] ?? 0, a, this.data.trust.trust, rules));
    const repeated = pre.length > 0 && pre.every((d) => d.outcome === 'repeat');
    const jargonUnexplained = result.tags.jargon.length > 0 && !result.tags.jargonExplained;
    // Offline gate cannot tell which topic needs the word, so it blocks the whole turn; the LLM gate marks it per topic.
    const blockedIds = new Set(jargonUnexplained ? asked.filter((a) => a.dependsOnJargon !== false).map((a) => a.factId) : []);
    const jargonBlocked = jargonUnexplained && (blockedIds.size > 0 || asked.length === 0) ? result.tags.jargon : [];
    // Voice mode: pace from the browser's timing. Rushing costs a little trust and makes the patient remark on it,
    // at most DELIVERY.maxPaceReactions times per interview.
    const delivery = opts.delivery ? measureDelivery(text, opts.delivery) : undefined;
    const earlier = this.data.turns.flatMap((x) => (x.role === 'student' && x.delivery ? [x.delivery] : [])).slice(-3);
    const rushed = !!delivery && isRushing([...earlier, delivery]) && (this.data.paceNotes ?? 0) < DELIVERY.maxPaceReactions;
    if (rushed) this.data.paceNotes = (this.data.paceNotes ?? 0) + 1;
    const tags: TurnTags & { greeting: boolean } = { ...result.tags, interruption: !!opts.interruption, repeated, ...(rushed ? { rushed } : {}) };

    const before = this.data.trust.trust;
    const { state, deltas } = applyTurn(this.data.trust, tags, index, this.persona.anxious);
    this.data.trust = state;
    this.data.studentTurns += 1;

    // Disclosure with the updated trust (an empathic question can open the door in the same turn).
    const decisions: Decision[] = asked
      .filter((a) => !blockedIds.has(a.factId))
      .map((a) => decide(factOf(a.factId), this.data.levels[a.factId] ?? 0, a, this.data.trust.trust, rules));
    for (const d of decisions) {
      if (d.outcome === 'locked_trust' || d.outcome === 'needs_followup' || d.outcome === 'locked_prereq')
        this.data.lockedAsks.push({ factId: d.factId, level: d.blockedLevel ?? d.fromLevel + 1, neededTrust: d.neededTrust, outcome: d.outcome, studentTurn: index, t });
    }
    const turn: StudentTurn = {
      index: this.data.turns.length,
      role: 'student',
      text,
      t,
      tags,
      asked,
      decisions,
      jargonBlocked,
      trustBefore: before,
      trustAfter: this.data.trust.trust,
      deltas,
      emotion: this.data.trust.emotion,
      gateSource: result.source,
      exams: exams.map((e) => ({ id: e.id, label: e.label, finding: e.finding })),
      ...(delivery ? { delivery } : {}),
      gate,
    };
    this.pushTurn(turn);
    this.data.trustLog.push({ studentTurn: index, t, trust: this.data.trust.trust, emotion: this.data.trust.emotion, deltas });
    if (asked.length > 0) this.data.lastFactIds = asked.map((a) => a.factId);

    const volunteered: { factId: string; level: number }[] = [];
    if (opts.unlock) {
      for (const d of decisions) if (d.outcome === 'unlocked') this.reveal(d.factId, d.toLevel, 'asked');
      if (jargonBlocked.length === 0 && this.data.trust.emotion !== 'irritated' && !tags.manipulation) {
        for (const f of volunteerCandidates(this.case.facts, this.data.levels, this.data.trust.trust, rules, this.persona.volunteerPerTurn)) {
          this.reveal(f.id, 1, 'volunteered');
          volunteered.push({ factId: f.id, level: 1 });
        }
      }
    }
    this.emit();
    return { turn, plan: { decisions, volunteered, tags, jargonBlocked, exams: turn.exams } };
  }

  private runGate(text: string): Promise<Classified> {
    return classifyTurn(this.llm, {
      case: this.case,
      levels: this.data.levels,
      text,
      recent: this.data.turns.slice(-6).map((x) => ({ role: x.role, text: x.text })),
      lastFactIds: this.data.lastFactIds,
      healthLiteracy: this.persona.healthLiteracy,
      patientSoFar: this.patientSoFar(),
    });
  }

  /** Same question (ignoring case, punctuation, spacing and "um"/"uh") at the same point of the interview. */
  private specKey(text: string): string {
    return `${this.data.studentTurns}|${specWords(text).join(' ')}`;
  }

  /** Classify once per distinct text; the cost is counted when the call comes back. */
  private classifyCached(text: string): Promise<Classified> {
    const key = this.specKey(text);
    let e = this.spec.get(key);
    if (!e) {
      const p = this.runGate(text).then((r) => {
        this.addUsage(r.usage);
        return r;
      });
      if (this.spec.size > 40) this.spec.clear();
      e = { words: specWords(text), p };
      this.spec.set(key, e);
    }
    return e.p;
  }

  /**
   * A guess made while the student was talking that fits the whole question: the same words (fillers aside), or the
   * same words minus at most MAX_GUESS_TAIL at the end that add no topic of the story ("Do you smoke" for "Do you smoke
   * at all these days?"). Deepgram sends a partial transcript about once a second, so the last one before the student
   * stops usually lacks their last two or three words. Never when the missing words name a relative ("... your
   * father?") or a topic the shorter text does not have.
   */
  private earlierGuess(text: string): Promise<Classified> | null {
    const exact = this.spec.get(this.specKey(text));
    if (exact) return exact.p;
    const full = specWords(text);
    const prefix = `${this.data.studentTurns}|`;
    let best: { words: string[]; p: Promise<Classified> } | null = null;
    for (const [key, e] of this.spec) {
      const n = e.words.length;
      if (!key.startsWith(prefix) || n < 3 || n >= full.length || full.length - n > MAX_GUESS_TAIL) continue;
      if (!e.words.every((w, i) => w === full[i])) continue;
      if (!this.tailAddsNothing(e.words.join(' '), full.join(' '), full.slice(n).join(' '))) continue;
      if (!best || n > best.words.length) best = e;
    }
    return best?.p ?? null;
  }

  private tailAddsNothing(partial: string, full: string, tail: string): boolean {
    if (/\b(father|mother|dad|mum|mom|parents?|brother|sister|siblings?|son|daughter|children|kids?|wife|husband|partner|family|grand\w*|aunt|uncle|cousin|relatives?)\b/.test(tail)) return false;
    const topics = (t: string) => new Set(mockAsked({ case: this.case, levels: this.data.levels, text: t, recent: [], lastFactIds: this.data.lastFactIds, healthLiteracy: this.persona.healthLiteracy, patientSoFar: '' }).map((a) => `${a.factId}:${a.kind}`));
    const have = topics(partial);
    return [...topics(full)].every((k) => have.has(k));
  }

  /**
   * Voice pre-recall, while the student is still talking: classify the transcript so far, so the gate's answer is
   * often ready when they stop. Changes nothing in the session (no unlock, no trust).
   */
  speculate(text: string): void {
    if (specWords(text).length < 2) return;
    void this.classifyCached(text).catch(() => undefined);
  }

  /**
   * Voice pre-recall, on the final transcript: the whole student turn exactly as in text mode (gate, trust, disclosure,
   * volunteering), and the note that tells the realtime model what it may say. The answer then needs no recall call.
   */
  prepareVoiceTurn(text: string, opts: PrepOptions & { deadlineMs: number }): Promise<VoicePrep | VoiceFallback>;
  prepareVoiceTurn(text: string, opts?: PrepOptions): Promise<VoicePrep>;
  async prepareVoiceTurn(text: string, opts: PrepOptions & { deadlineMs?: number } = {}): Promise<VoicePrep | VoiceFallback> {
    if (this.data.status !== 'active') throw new Error('session has ended');
    const guess = this.earlierGuess(text);
    const reused = !!guess;
    const t0 = this.clock();
    const t = opts.t ?? this.now();
    const gate = guess ?? this.classifyCached(text);
    const classified = opts.deadlineMs ? await Promise.race([gate, new Promise<null>((r) => setTimeout(() => r(null), opts.deadlineMs))]) : await gate;
    if (!classified) {
      // The gate is too slow this time: the realtime model looks the facts up itself (recall), and this question still
      // counts for trust and mood once the gate is back, exactly as in the usual voice flow (never unlocked twice).
      const later = gate.then((c) => this.processStudent(text, { interruption: opts.interruption, unlock: false, t, delivery: opts.delivery, classified: c }).then((r) => r.turn));
      this.spec.clear();
      return { fallback: true, turn: later };
    }
    const gateMs = this.clock() - t0;
    this.spec.clear();
    const { turn, plan } = await this.processStudent(text, { interruption: opts.interruption, unlock: true, t, delivery: opts.delivery, classified, gate: { ms: gateMs, early: reused, prepared: true } });
    const pace = turn.tags.rushed && turn.delivery?.wpm ? paceSection(this.persona, { wpm: turn.delivery.wpm, nth: this.data.paceNotes ?? 1 }) : null;
    // Seen in the bench: "That's the only regular medicine I'm on" shut the door on a deeper level not yet asked for.
    const noClosing = plan.decisions.length > 0 ? "- When you tell something, never add that it is all, the only one, or that there is nothing else: answer just what was asked." : null;
    const note = [[planNote(this.ctx(), plan), noClosing].filter(Boolean).join('\n'), pace].filter(Boolean).join('\n\n');
    // The note covers the question whenever the gate found a topic (or the answer must stay off the story): no recall
    // then, which is the point (the model otherwise often calls it anyway). Only when the gate found nothing may the
    // realtime model still look a topic up.
    const covered = plan.decisions.length > 0 || plan.volunteered.length > 0;
    const toolChoice = covered || plan.tags.manipulation || plan.jargonBlocked.length > 0 || (plan.exams?.length ?? 0) > 0 ? 'none' : 'auto';
    return { turn, plan, note, toolChoice, reused, gateMs };
  }

  /** Text mode: one full exchange. */
  async studentTurn(text: string, opts: { interruption?: boolean; awaitLedger?: boolean } = {}): Promise<{ student: StudentTurn; patient: PatientTurn; ledger: Promise<void> }> {
    if (this.data.status !== 'active') throw new Error('session has ended');
    const t0 = this.clock();
    const revealsBefore = this.data.reveals.length;
    const { turn, plan } = await this.processStudent(text, { interruption: opts.interruption, unlock: true });
    const reply = await patientReply(this.llm, this.ctx(), plan, this.history(), seedFor(this.data.id, turn.index));
    this.addUsage(reply.usage);
    if (reply.error) this.err(`patient fallback: ${reply.error}`);
    const revealed = this.data.reveals.slice(revealsBefore).map((r) => ({ factId: r.factId, level: r.level }));
    const patient = this.recordPatient(reply.text, { latencyMs: this.clock() - t0, source: reply.source, revealed });
    const ledger = this.runLedger(patient);
    if (opts.awaitLedger) await ledger;
    return { student: turn, patient, ledger };
  }

  private recordPatient(text: string, o: { latencyMs?: number; source: string; interrupted?: boolean; revealed?: { factId: string; level: number }[] }): PatientTurn {
    const p: PatientTurn = { index: this.data.turns.length, role: 'patient', text, t: this.now(), latencyMs: o.latencyMs, source: o.source, interrupted: o.interrupted, revealed: o.revealed ?? [] };
    this.pushTurn(p);
    this.emit();
    return p;
  }

  private async runLedger(p: PatientTurn): Promise<void> {
    const lastStudent = [...this.data.turns].reverse().find((t) => t.role === 'student' && t.t <= p.t);
    const c0 = this.clock();
    const res = await checkUtterance(this.llm, { case: this.case, text: p.text, allowed: { ...this.data.levels }, ledger: this.data.ledger, turn: p.index, t: p.t, studentText: lastStudent?.text ?? '' });
    this.addUsage(res.usage);
    if (res.error) this.err(`ledger: ${res.error}`);
    for (const f of res.flags) {
      this.data.flags.push(f);
      if (f.type === 'leak' && f.factId && f.level) {
        const newly = this.reveal(f.factId, f.level, 'leak');
        p.revealed.push(...newly);
      }
    }
    this.data.ledger.push(...res.newEntries);
    for (const c of res.corrections) this.data.corrections.push({ text: c, addedAtTurn: this.data.studentTurns });
    p.check = { source: res.source, stated: res.stated.length, remembered: res.newEntries.length, flags: res.flags.length, ms: this.clock() - c0 };
    this.emit();
  }

  // ------------------------------------------------------------ voice mode

  /** Voice mode: the realtime model asks what the patient may say about a topic. */
  recall(args: { topic: string; specificity: string; question: string }): RecallOutput {
    const t0 = this.clock();
    const fact = this.case.facts.find((f) => f.id === args.topic);
    let out: RecallOutput;
    if (!fact) {
      out = recallOutput(this.case, null);
    } else {
      const cur = this.data.levels[fact.id] ?? 0;
      const ask: Ask = { factId: fact.id, kind: followupKind(fact, normalize(args.question), cur, args.specificity === 'specific') };
      const d = decide(fact, this.data.levels[fact.id] ?? 0, ask, this.data.trust.trust, { trustShift: this.persona.trustShift, chainTrustLevels: this.persona.chainTrustLevels });
      out = recallOutput(this.case, d);
      if (d.outcome === 'unlocked') this.reveal(fact.id, d.toLevel, 'recall');
      if (d.outcome === 'locked_trust' || d.outcome === 'needs_followup')
        this.data.lockedAsks.push({ factId: fact.id, level: d.blockedLevel ?? d.fromLevel + 1, neededTrust: d.neededTrust, outcome: d.outcome, studentTurn: this.data.studentTurns, t: this.now() });
      if (!this.data.lastFactIds.includes(fact.id)) this.data.lastFactIds = [fact.id];
    }
    this.data.recalls.push({ t: this.now(), topic: args.topic, specificity: args.specificity, question: args.question, status: out.status, ms: this.clock() - t0 });
    this.emit();
    return out;
  }

  /** Voice mode: a completed student transcript. Updates trust and emotion; no unlocks. */
  async voiceStudent(text: string, opts: { interruption?: boolean; t?: number; delivery?: DeliveryInput }): Promise<StudentTurn> {
    const { turn } = await this.processStudent(text, { interruption: opts.interruption, unlock: false, t: opts.t, delivery: opts.delivery });
    return turn;
  }

  /** Voice mode: a completed patient transcript. Runs the ledger. */
  async voicePatient(text: string, opts: { latencyMs?: number; interrupted?: boolean }): Promise<PatientTurn> {
    const { turn, ledger } = this.recordVoicePatient(text, opts);
    await ledger;
    return turn;
  }

  /** Voice mode: record a patient transcript now; its ledger check runs in the background (the returned promise). */
  recordVoicePatient(text: string, opts: { latencyMs?: number; interrupted?: boolean }): { turn: PatientTurn; ledger: Promise<void> } {
    const lastStudent = [...this.data.turns].reverse().find((t) => t.role === 'student');
    // Facts opened for the last question: by recall, or by the pre-recall decision (asked / volunteered).
    const since = this.data.reveals.filter((r) => r.via !== 'leak' && (!lastStudent || r.t >= lastStudent.t - 15000));
    const already = new Set(this.data.turns.flatMap((t) => (t.role === 'patient' ? t.revealed.map((r) => `${r.factId}:${r.level}`) : [])));
    const revealed = since.filter((r) => !already.has(`${r.factId}:${r.level}`)).map((r) => ({ factId: r.factId, level: r.level }));
    const p = this.recordPatient(text, { latencyMs: opts.latencyMs, source: 'realtime', interrupted: opts.interrupted, revealed });
    return { turn: p, ledger: this.runLedger(p) };
  }

  // ------------------------------------------------------------ peer roleplay (a human plays the patient)

  /** Peer roleplay: a line from a human patient. The roleplay monitor decides which facts it revealed and how. */
  recordHumanPatient(text: string, reveals: { factId: string; level: number; via: RevealEvent['via'] }[], flags: Flag[] = []): PatientTurn {
    const revealed: { factId: string; level: number }[] = [];
    for (const r of reveals) revealed.push(...this.reveal(r.factId, r.level, r.via));
    this.data.flags.push(...flags);
    return this.recordPatient(text, { source: 'human', revealed });
  }

  /** Peer roleplay: the human patient marked a fact as told by hand (for example when a caption was misheard). */
  markRevealed(factId: string, level: number, via: RevealEvent['via']): { factId: string; level: number }[] {
    const out = this.reveal(factId, level, via);
    this.emit();
    return out;
  }

  /**
   * Reopen a saved or ended session. The clock is shifted so the interview continues from where it stopped
   * (the time away does not count, and timestamps stay in order).
   */
  /** Switch between typing and talking mid-interview: the conversation, the clock and the state carry on. */
  setMode(mode: Mode) {
    if (this.data.mode === mode) return;
    this.data.mode = mode;
    this.emit();
  }

  resume() {
    const lastT = this.data.turns.reduce((m, t) => Math.max(m, t.t), 0);
    this.data.startedAt = this.clock() - lastT - 1000;
    this.data.status = 'active';
    this.data.endedAt = null;
    this.emit();
  }

  end() {
    if (this.data.status === 'ended') return;
    this.data.status = 'ended';
    this.data.endedAt = this.clock();
    this.emit();
  }

  // ------------------------------------------------------------ views

  snapshot(): BoardSnapshot {
    const d = this.data;
    const lastStudentIdx = d.studentTurns - 1;
    const revealInfo = new Map(d.reveals.map((r) => [`${r.factId}:${r.level}`, r]));
    const rows: BoardSnapshot['rows'] = [1, 2, 3].map((depth) => ({ depth: depth as 1 | 2 | 3, chips: [] }));
    for (const f of this.case.facts) {
      f.levels.forEach((_, i) => {
        const level = i + 1;
        const r = revealInfo.get(`${f.id}:${level}`);
        const depth = levelDepth(f, level);
        rows[depth - 1]!.chips.push({
          factId: f.id,
          level,
          label: levelLabel(f, level),
          category: f.category,
          redFlag: f.redFlag,
          key: isKeyFact(f),
          essential: f.essential,
          state: r ? ((r.via === 'recall' ? this.now() - r.t < 12000 : r.studentTurn === lastStudentIdx) ? 'new' : 'revealed') : 'hidden',
          via: r?.via,
          t: r?.t,
        });
      });
    }
    const lat = d.turns.filter((t): t is PatientTurn => t.role === 'patient' && typeof t.latencyMs === 'number').map((t) => t.latencyMs!);
    const sorted = [...lat].sort((a, b) => a - b);
    const lastPatient = [...d.turns].reverse().find((t) => t.role === 'patient');
    const lastStudent = [...d.turns].reverse().find((t) => t.role === 'student') as StudentTurn | undefined;
    const total = rows.reduce((a, r) => a + r.chips.length, 0);
    const revealed = rows.reduce((a, r) => a + r.chips.filter((c) => c.state !== 'hidden').length, 0);
    return {
      sessionId: d.id,
      caseId: d.caseId,
      personaId: d.personaId,
      personaLabel: this.persona.label,
      patientName: this.case.profile.name,
      patientAge: this.case.profile.age,
      patientSex: this.case.profile.sex,
      title: this.case.title,
      mode: d.mode,
      status: d.status,
      elapsedMs: (d.endedAt ?? this.clock()) - d.startedAt,
      startedAt: d.startedAt,
      endedAt: d.endedAt,
      trust: d.trust.trust,
      emotion: d.trust.emotion,
      emotionLabel: EMOTION_TEXT[d.trust.emotion].label,
      thresholds: thresholds(this.case.facts, this.persona.trustShift),
      rows,
      tip: { student: lastStudent?.text ?? null, patient: lastPatient?.text ?? openingFor(this.case, this.persona.id) },
      lastDeltas: lastStudent?.deltas ?? [],
      flags: d.flags,
      ledger: d.ledger,
      counts: { revealed, total },
      latency: { last: lat.length ? lat[lat.length - 1]! : null, median: sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)]! : null, n: lat.length },
      costUsd: d.usage.costUsd + d.usage.realtimeCostUsd,
      studentTurns: d.studentTurns,
      provider: d.provider,
      promptVersion: d.promptVersion,
      station: d.station,
      timeLimitMs: d.timeLimitMs,
      hintsUsed: d.hints.length,
      redFlags: { found: this.case.facts.filter((f) => f.redFlag && (d.levels[f.id] ?? 0) > 0).length, total: this.case.facts.filter((f) => f.redFlag).length },
      trace: buildTrace(this.case, d, 6),
    };
  }

  toJSON(): SessionData {
    return this.data;
  }
}

export interface Chip {
  factId: string;
  level: number;
  label: string;
  category: string;
  redFlag: boolean;
  /** A key teaching point (see isKeyFact): highlighted on the iceberg once revealed. */
  key: boolean;
  essential: boolean;
  state: 'hidden' | 'revealed' | 'new';
  via?: RevealEvent['via'];
  t?: number;
}

export interface BoardSnapshot {
  sessionId: string;
  caseId: string;
  personaId: string;
  personaLabel: string;
  patientName: string;
  patientAge: number;
  patientSex: string;
  title: string;
  mode: Mode;
  status: 'active' | 'ended';
  elapsedMs: number;
  startedAt: number;
  endedAt: number | null;
  trust: number;
  emotion: Emotion;
  emotionLabel: string;
  thresholds: { trust: number; label: string }[];
  rows: { depth: 1 | 2 | 3; chips: Chip[] }[];
  tip: { student: string | null; patient: string };
  lastDeltas: TrustDelta[];
  flags: Flag[];
  ledger: LedgerEntry[];
  counts: { revealed: number; total: number };
  latency: { last: number | null; median: number | null; n: number };
  costUsd: number;
  studentTurns: number;
  provider: { kind: string; model: string; realtimeModel?: string };
  promptVersion: string;
  station: Station;
  timeLimitMs: number | null;
  hintsUsed: number;
  redFlags: { found: number; total: number };
  /** Engine trace: what the engine decided for the last few student turns, newest last. */
  trace: TraceTurn[];
}
