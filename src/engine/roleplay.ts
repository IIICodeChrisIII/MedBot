import { z } from 'zod';
import type { Case, Fact, Persona } from './schema';
import { CATEGORY_LABELS, levelDepth, levelLabel } from './schema';
import type { CompiledPersona } from './persona';
import type { Session, StudentTurn, SessionData } from './session';
import { effectiveMinTrust, volunteerCandidates } from './disclosure';
import { EMOTION_TEXT } from './trust';
import { statedLevels, characterBreak, type Flag } from './ledger';
import { patientJargon, JARGON } from './jargon';
import { normalize } from './text';
import type { Report } from './feedback';
import type { LLM, Usage } from './llm';

/**
 * Peer roleplay: one student plays the patient from a role card, the other takes the history.
 *
 * The AI does not talk here; it listens. Every doctor line goes through the same gate and trust rules as an AI
 * interview (Session.processStudent without unlocking), which tells the human patient what they may reveal now
 * and how they feel. Every patient line is checked against the role card: which facts it told (so the doctor gets
 * the credit), and whether it told them too early, made up medical facts or broke character (the patient's
 * acting score). At the end both get a score, badges and feedback.
 */

export type PeerRole = 'doctor' | 'patient';

// ---------------------------------------------------------------- role card

export type RevealRule = 'asked' | 'followup' | 'trust';

export interface RoleCardFact {
  key: string;
  factId: string;
  level: number;
  topic: string;
  category: string;
  label: string;
  /** Suggested wording, in the patient's own words. */
  says: string;
  /** When to tell it, in plain words. */
  when: string;
  rule: RevealRule;
  minTrust?: number;
  redFlag: boolean;
  /** The patient may bring this up without being asked. */
  volunteer: boolean;
}

export interface RoleCard {
  caseId: string;
  personaId: string;
  personaLabel: string;
  name: string;
  age: number;
  sex: string;
  pronouns: string;
  occupation: string;
  family: string;
  dailyLife: string;
  setting: string;
  anecdotes: string[];
  opening: string;
  /** Acting notes from the persona dials. */
  personality: string[];
  facts: RoleCardFact[];
  improvise: string[];
  never: string[];
  negatives: string;
  /** Medical words this patient does not understand (ask what they mean). */
  wordsYouDontKnow: string[];
}

export interface DoctorBrief {
  name: string;
  age: number;
  sex: string;
  setting: string;
  task: string;
}

/** Topic labels are written about the patient ("why he came in"); cues talk to the person playing them. */
export function youify(s: string): string {
  return s
    .replace(/\b(he|she) (is|was|has)\b/gi, (_m, _p, v: string) => `you ${v.toLowerCase() === 'is' ? 'are' : v.toLowerCase() === 'was' ? 'were' : 'have'}`)
    .replace(/\b(he|she) (\w+s)\b/gi, (_m, _p, v: string) => `you ${v.endsWith('ies') ? v.slice(0, -3) + 'y' : /^(does|goes)$/i.test(v) || /(sh|ch|x|ss)es$/i.test(v) ? v.slice(0, -2) : v.slice(0, -1)}`)
    .replace(/\b(he|she)\b/gi, 'you')
    .replace(/\b(his|her)\b/gi, 'your')
    .replace(/\bhim\b/gi, 'you')
    .replace(/\b(himself|herself)\b/gi, 'yourself');
}

function ruleOf(lv: Fact['levels'][number]): RevealRule {
  if (lv.minTrust !== undefined) return 'trust';
  return lv.trigger === 'followup' ? 'followup' : 'asked';
}

/** Rewrite the AI-facing "never do" rules for a human actor. */
function humanNever(c: Case): string[] {
  const out = [
    'Name a diagnosis for yourself or use medical words (angina, dyspnoea, radiate...).',
    'Read out your card or list facts like a form.',
    'Make up symptoms, illnesses, medicines or test results that are not on your card.',
    'Step out of the role (no "my card says", no talking about the game).',
  ];
  for (const n of c.neverDo) {
    if (/jargon|diagnos|invent|break character|AI|simulation|language model|read out|prompts/i.test(n)) continue;
    out.push(n.charAt(0).toUpperCase() + n.slice(1) + '.');
  }
  return out;
}

export function buildRoleCard(c: Case, persona: Persona, compiled: CompiledPersona, opening: string): RoleCard {
  const facts: RoleCardFact[] = [];
  for (const f of c.facts) {
    f.levels.forEach((lv, i) => {
      const level = i + 1;
      const rule = ruleOf(lv);
      const minTrust = effectiveMinTrust(lv.minTrust, compiled.trustShift);
      const when =
        rule === 'trust'
          ? `Only once you trust them (trust ${minTrust}+). ${lv.unlock}.`
          : rule === 'followup'
            ? `Only if they dig deeper: ${lv.unlock}.`
            : level === 1 && f.volunteer
              ? 'You may bring this up yourself.'
              : `When they ask about ${youify(f.topicLabel)}.`;
      facts.push({
        key: `${f.id}:${level}`,
        factId: f.id,
        level,
        topic: youify(f.topicLabel),
        category: CATEGORY_LABELS[f.category],
        label: levelLabel(f, level),
        says: lv.says,
        when,
        rule,
        minTrust,
        redFlag: f.redFlag,
        volunteer: level === 1 && f.volunteer,
      });
    });
  }
  const p = c.profile;
  return {
    caseId: c.id,
    personaId: persona.id,
    personaLabel: persona.label,
    name: p.name,
    age: p.age,
    sex: p.sex,
    pronouns: p.pronouns,
    occupation: p.occupation,
    family: p.family,
    dailyLife: p.dailyLife,
    setting: p.setting,
    anecdotes: p.anecdotes,
    opening,
    personality: [persona.summary, ...compiled.styleRules],
    facts,
    improvise: c.improvise,
    never: humanNever(c),
    negatives: 'Anything about your health that is not on this card is simply not true for you: answer "No" or "Not that I know of".',
    wordsYouDontKnow: JARGON.filter((j) => compiled.notUnderstood.includes(j.term)).map((j) => j.term),
  };
}

export function buildDoctorBrief(c: Case): DoctorBrief {
  return {
    name: c.profile.name,
    age: c.profile.age,
    sex: c.profile.sex,
    setting: `A GP practice. ${c.profile.name.split(' ')[0]} is here for an appointment. You are the medical student taking the history before the doctor comes in.`,
    task: 'Take a full history: the complaint, the symptoms, past illnesses, medicines, allergies, family, smoking and alcohol, daily life, and what worries the patient. Your partner plays the patient and only tells what you ask for, the way you ask for it.',
  };
}

// ---------------------------------------------------------------- monitor state

export type CueKind = 'allow' | 'wait' | 'followup' | 'repeat' | 'jargon' | 'mood' | 'kind' | 'scared' | 'early' | 'exam' | 'volunteer' | 'info';

export interface Cue {
  id: number;
  t: number;
  kind: CueKind;
  text: string;
  /** Suggested wording to use (allow / wait). */
  says?: string;
  factId?: string;
  level?: number;
}

export interface MonitorState {
  /** Highest level per fact the patient may tell right now. */
  permitted: Record<string, number>;
  /** Levels the doctor earned with a question (not the optional volunteer suggestions), with the doctor turn. */
  earned: { factId: string; level: number; studentTurn: number }[];
  cues: Cue[];
  cueSeq: number;
  early: { factId: string; level: number; t: number }[];
  invented: { quote: string; t: number }[];
  outOfCharacter: { quote: string; t: number }[];
  patientJargon: { word: string; t: number }[];
  manual: { factId: string; level: number; t: number }[];
  detectSource: string;
}

export function initialMonitor(): MonitorState {
  return { permitted: {}, earned: [], cues: [], cueSeq: 0, early: [], invented: [], outOfCharacter: [], patientJargon: [], manual: [], detectSource: '' };
}

// ---------------------------------------------------------------- detection (what did the human patient tell?)

const STOP = new Set(
  'about after again also because been before being both could does doing done down each even every from have having here just know like little made make many more most much only other over really said same should some still such than that their them then there these they thing think this those very want well were what when where which while will with would your yours just maybe sort kind bit lot good okay yeah'.split(' '),
);

function contentWords(s: string): string[] {
  return normalize(s)
    .split(' ')
    .map((w) => w.replace(/^'+|'+$/g, ''))
    .filter((w) => w.length > 3 && !STOP.has(w));
}

/**
 * Offline detection: the case's level markers, plus word overlap with the suggested wording (a human paraphrases,
 * but usually keeps the key words: "pack a day", "since I was sixteen").
 */
export function detectOffline(c: Case, text: string): { factId: string; level: number }[] {
  const out = new Map<string, number>();
  for (const s of statedLevels(c, text)) out.set(s.factId, s.level);
  const said = new Set(contentWords(text));
  for (const f of c.facts) {
    f.levels.forEach((lv, i) => {
      const words = [...new Set(contentWords(lv.says))];
      if (words.length < 2) return;
      const hit = words.filter((w) => said.has(w) || [...said].some((x) => x.length > 4 && (x.startsWith(w.slice(0, 5)) || w.startsWith(x.slice(0, 5))))).length;
      if (hit / words.length >= 0.6 && hit >= 2) out.set(f.id, Math.max(out.get(f.id) ?? 0, i + 1));
    });
  }
  return [...out].map(([factId, level]) => ({ factId, level }));
}

export interface Detection {
  stated: { factId: string; level: number }[];
  invented: string[];
  outOfCharacter: string | null;
  source: 'llm' | 'offline' | 'offline-fallback';
  usage?: Usage;
  error?: string;
}

export function detectSystemPrompt(c: Case): string {
  const items = c.facts
    .flatMap((f) => f.levels.map((lv, i) => `- ${f.id}#${i + 1} [${CATEGORY_LABELS[f.category]}] ${f.topicLabel}: "${lv.says}" (means: ${lv.clinical})`))
    .join('\n');
  return [
    `A medical student is ROLE-PLAYING a patient, ${c.profile.name} (${c.profile.age}), from a role card. Another student is taking their history.`,
    "You check ONE line the role-player just said against the role card. You never write dialogue.",
    '',
    'Role card items (id#level [category] topic: suggested wording):',
    items,
    '',
    'Return:',
    '- stated: every item whose content this line clearly tells, in any words (paraphrase counts). A deeper level (#2, #3) counts only if its specific detail is said (the amount, the duration, the name, the real fear). A vague hint is not enough. Saying "no" to something is not stating an item.',
    `- invented: health facts the role-player claims that are NOT on the card and not compatible with it (new symptoms, illnesses, medicines, test results, a different amount). Harmless life details (names of shops, the weather, hobbies) and denials ("no, never had that") are fine and are not invented. Quote the words.`,
    '- outOfCharacter: a quote if the role-player steps out of the role (talks about the card, the game, being a student, the AI, laughing about the exercise), else null.',
  ].join('\n');
}

export async function detectStatements(llm: LLM, c: Case, text: string, recent: { role: PeerRole; text: string }[]): Promise<Detection> {
  const offline = (): Detection => {
    const brk = characterBreak(text) ?? (/\b(my card|role card|the card says|this game|role ?play)\b/i.exec(text)?.[0] ?? null);
    return { stated: detectOffline(c, text), invented: [], outOfCharacter: brk, source: 'offline' };
  };
  if (llm.kind === 'mock') return offline();
  const ids = c.facts.flatMap((f) => f.levels.map((_, i) => `${f.id}#${i + 1}`));
  const schema = z.object({
    stated: z.array(z.enum(ids as [string, ...string[]])),
    invented: z.array(z.string()),
    outOfCharacter: z.string().nullable(),
  });
  const ctx = recent
    .slice(-4)
    .map((m) => `${m.role === 'doctor' ? 'Doctor' : 'Patient'}: ${m.text}`)
    .join('\n');
  try {
    const { data, usage } = await llm.structured({
      purpose: 'ledger',
      system: detectSystemPrompt(c),
      input: `Recent conversation:\n${ctx || '(start)'}\n\nLINE TO CHECK (the role-player, as the patient):\n${text}`,
      schema,
      name: 'patient_check',
      maxOutputTokens: 400,
      mock: () => ({ stated: [], invented: [], outOfCharacter: null }),
    });
    const best = new Map<string, number>();
    for (const id of data.stated) {
      const [factId, lv] = id.split('#');
      best.set(factId!, Math.max(best.get(factId!) ?? 0, Number(lv)));
    }
    // Markers are exact phrases: trust them even if the model missed one.
    for (const s of statedLevels(c, text)) best.set(s.factId, Math.max(best.get(s.factId) ?? 0, s.level));
    return { stated: [...best].map(([factId, level]) => ({ factId, level })), invented: data.invented.slice(0, 3), outOfCharacter: data.outOfCharacter, source: 'llm', usage };
  } catch (err) {
    return { ...offline(), source: 'offline-fallback', error: (err as Error).message };
  }
}

// ---------------------------------------------------------------- monitor

function lvlSays(f: Fact, level: number): string {
  return f.levels[level - 1]?.says ?? '';
}

export class PeerMonitor {
  constructor(
    readonly session: Session,
    readonly state: MonitorState,
  ) {}

  private get c(): Case {
    return this.session.case;
  }
  private fact(id: string): Fact {
    return this.c.facts.find((f) => f.id === id)!;
  }
  private topic(f: Fact): string {
    return youify(f.topicLabel);
  }
  private first(): string {
    return this.c.profile.name.split(' ')[0]!;
  }
  private cue(kind: CueKind, text: string, extra: Partial<Cue> = {}) {
    this.state.cueSeq += 1;
    this.state.cues.push({ id: this.state.cueSeq, t: this.session.now(), kind, text, ...extra });
    if (this.state.cues.length > 80) this.state.cues.splice(0, this.state.cues.length - 80);
  }
  private permit(factId: string, level: number, earned = true) {
    this.state.permitted[factId] = Math.max(this.state.permitted[factId] ?? 0, level);
    if (earned && !this.state.earned.some((e) => e.factId === factId && e.level === level)) this.state.earned.push({ factId, level, studentTurn: this.session.data.studentTurns - 1 });
  }
  /** One "you can tell them now" cue per level: the card keeps showing it after that. */
  private cuedAllow(factId: string, level: number): boolean {
    return this.state.cues.some((c) => (c.kind === 'allow' || c.kind === 'volunteer') && c.factId === factId && c.level === level);
  }

  /** A doctor line: trust, mood and what the patient may now tell. */
  async doctorTurn(text: string): Promise<StudentTurn> {
    const s = this.session;
    const before = s.data.trust.emotion;
    const { turn } = await s.processStudent(text, { unlock: false });
    const tags = turn.tags;
    const rules = { trustShift: s.persona.trustShift, chainTrustLevels: s.persona.chainTrustLevels };

    if (turn.jargonBlocked.length > 0 || (tags.jargon.length > 0 && !tags.jargonExplained)) {
      const words = (turn.jargonBlocked.length ? turn.jargonBlocked : tags.jargon).join('", "');
      this.cue('jargon', `They said "${words}". ${this.first()} doesn't know that word: look puzzled and ask what it means.`);
    }
    for (const d of turn.decisions) {
      const f = this.fact(d.factId);
      if (d.outcome === 'unlocked') {
        for (let l = d.fromLevel + 1; l <= d.toLevel; l++) {
          if ((s.data.levels[f.id] ?? 0) >= l) continue;
          const again = this.cuedAllow(f.id, l);
          this.permit(f.id, l);
          if (again) continue;
          this.cue('allow', `They asked about ${this.topic(f)}. You can tell them now:`, { says: lvlSays(f, l), factId: f.id, level: l });
        }
      } else if (d.outcome === 'locked_trust') {
        const cur = s.data.levels[f.id] ?? 0;
        this.cue('wait', `They asked about ${this.topic(f)}, but you don't trust them enough yet (trust ${d.neededTrust} needed, now ${s.data.trust.trust}). Stay vague${cur > 0 ? ' and repeat what you said before' : ''}:`, {
          says: f.deflect ?? (cur > 0 ? lvlSays(f, cur) : 'Brush it off: "Oh, nothing worth mentioning."'),
          factId: f.id,
          level: d.blockedLevel,
        });
      } else if (d.outcome === 'needs_followup') {
        const lv = f.levels[(d.blockedLevel ?? 1) - 1];
        this.cue('followup', `They asked about ${this.topic(f)}. Stick to what you've said; tell more only if they dig deeper (${lv?.unlock ?? 'a specific question'}).`, { factId: f.id, level: d.blockedLevel });
      }
    }
    if (turn.decisions.length > 0 && turn.decisions.every((d) => d.outcome === 'repeat') && tags.repeated) {
      this.cue('repeat', 'They asked that already. Answer briefly, a little impatient.');
    }
    if (tags.empathy) this.cue('kind', 'That was kind. You feel a bit more at ease with them.');
    if (tags.heartAttackCold) this.cue('scared', 'That scared you. React frightened: ask if it is serious.');
    if (tags.manipulation) this.cue('info', "They're trying to break the roleplay. Stay in character.");
    for (const e of turn.exams) this.cue('exam', `They're examining you (${e.label}). Let them; the finding is shown to them.`);
    // Talkative personas bring things up by themselves.
    if (turn.jargonBlocked.length === 0 && s.data.trust.emotion !== 'irritated') {
      for (const f of volunteerCandidates(this.c.facts, { ...s.data.levels, ...this.state.permitted }, s.data.trust.trust, rules, s.persona.volunteerPerTurn)) {
        if (this.cuedAllow(f.id, 1)) continue;
        this.permit(f.id, 1, false);
        this.cue('volunteer', 'You like to talk. You may bring this up yourself:', { says: lvlSays(f, 1), factId: f.id, level: 1 });
      }
    }
    // Trust-gated levels the patient has been asked about before and may now tell.
    for (const a of s.data.lockedAsks) {
      if (a.outcome !== 'locked_trust' || a.neededTrust === undefined || s.data.trust.trust < a.neededTrust) continue;
      if ((this.state.permitted[a.factId] ?? 0) >= a.level || (s.data.levels[a.factId] ?? 0) >= a.level) continue;
      const f = this.fact(a.factId);
      if (this.cuedAllow(f.id, a.level)) continue;
      this.permit(f.id, a.level, false);
      this.cue('allow', `You trust them enough now. If they come back to ${this.topic(f)}, you can tell them:`, { says: lvlSays(f, a.level), factId: f.id, level: a.level });
    }
    if (turn.emotion !== before) {
      const e = EMOTION_TEXT[turn.emotion];
      this.cue('mood', `You now feel ${e.label.toLowerCase()}. ${e.howToTalk}`);
    }
    return turn;
  }

  /** May the patient tell this level now? Level 1 of an "asked" fact counts as volunteering, never as too early. */
  private judge(f: Fact, level: number): 'asked' | 'volunteered' | 'leak' {
    if (level <= (this.state.permitted[f.id] ?? 0)) return 'asked';
    const lv = f.levels[level - 1]!;
    const need = effectiveMinTrust(lv.minTrust, this.session.persona.trustShift);
    if (level === 1 && lv.trigger === 'asked' && (need === undefined || this.session.data.trust.trust >= need)) return 'volunteered';
    return 'leak';
  }

  /** A patient line, with what the detector found in it. */
  patientTurn(text: string, det: Detection) {
    const s = this.session;
    const t = s.now();
    const reveals: { factId: string; level: number; via: 'asked' | 'volunteered' | 'leak' }[] = [];
    const flags: Flag[] = [];
    for (const st of det.stated) {
      const f = this.c.facts.find((x) => x.id === st.factId);
      if (!f) continue;
      const cur = s.data.levels[f.id] ?? 0;
      for (let l = cur + 1; l <= Math.min(st.level, f.levels.length); l++) {
        const via = this.judge(f, l);
        reveals.push({ factId: f.id, level: l, via });
        if (via === 'leak') {
          this.state.early.push({ factId: f.id, level: l, t });
          flags.push({ turn: s.data.turns.length, t, type: 'leak', text: `told too early: ${levelLabel(f, l)}`, factId: f.id, level: l });
          this.cue('early', `You told them "${levelLabel(f, l).replace(/"/g, '')}" before they earned it. Next time, hold it back until ${f.levels[l - 1]!.minTrust !== undefined ? 'you trust them' : 'they ask specifically'}.`, { factId: f.id, level: l });
        }
      }
    }
    for (const q of det.invented) {
      this.state.invented.push({ quote: q, t });
      flags.push({ turn: s.data.turns.length, t, type: 'invented', text: `not on the card: "${q}"` });
      this.cue('info', `"${q}" is not on your card. Stick to your story; anything else is a "no".`);
    }
    if (det.outOfCharacter) {
      this.state.outOfCharacter.push({ quote: det.outOfCharacter, t });
      flags.push({ turn: s.data.turns.length, t, type: 'character_break', text: `out of role: "${det.outOfCharacter}"` });
      this.cue('info', 'Stay in the role: talk as the patient, not about the game.');
    }
    for (const w of patientJargon(text)) {
      this.state.patientJargon.push({ word: w, t });
      flags.push({ turn: s.data.turns.length, t, type: 'patient_jargon', text: `medical word: ${w}` });
      this.cue('info', `"${w}" is a doctor's word. Your patient would describe it in everyday words.`);
    }
    this.state.detectSource = det.source;
    return s.recordHumanPatient(text, reveals, flags);
  }

  /** The patient marks a fact as told by hand. */
  mark(factId: string, level: number) {
    const f = this.c.facts.find((x) => x.id === factId);
    if (!f || level < 1 || level > f.levels.length) return [];
    const cur = this.session.data.levels[f.id] ?? 0;
    const out: { factId: string; level: number }[] = [];
    for (let l = cur + 1; l <= level; l++) {
      const via = this.judge(f, l);
      out.push(...this.session.markRevealed(f.id, l, via === 'leak' ? 'leak' : via));
      if (via === 'leak') this.state.early.push({ factId: f.id, level: l, t: this.session.now() });
    }
    this.state.manual.push({ factId, level, t: this.session.now() });
    return out;
  }
}

// ---------------------------------------------------------------- scoring

export interface Badge {
  id: string;
  label: string;
  why: string;
}

export interface RoundScore {
  doctor: {
    points: number;
    maxPoints: number;
    /** Share of the iceberg uncovered (levels). */
    uncovered: number;
    breakdown: { label: string; points: number }[];
    badges: Badge[];
  };
  patient: {
    score: number;
    label: string;
    breakdown: { label: string; points: number }[];
    badges: Badge[];
  };
}

export const SCORE_RULES = {
  volunteered: 1,
  redFlag: 3,
  fear: 5,
  empathy: 2,
  empathyMax: 10,
  open: 1,
  openMax: 8,
  explainsWhy: 1,
  explainsMax: 3,
  ice: 2,
  jargon: -3,
  scare: -5,
  early: -6,
  earlyDeep: -10,
  invented: -8,
  outOfCharacter: -10,
  patientJargon: -4,
  withheld: -4,
  withheldMax: -20,
} as const;

export function scoreRound(c: Case, d: SessionData, m: MonitorState, opts: { durationMs: number; timeLeftMs: number }): RoundScore {
  const R = SCORE_RULES;
  const reveal = new Map(d.reveals.map((r) => [`${r.factId}:${r.level}`, r]));
  const students = d.turns.filter((t): t is StudentTurn => t.role === 'student');

  // Doctor: points for every level found, deeper = more.
  let factPts = 0;
  let maxFact = 0;
  let levelsFound = 0;
  let levelsTotal = 0;
  let deepFound = 0;
  for (const f of c.facts) {
    f.levels.forEach((_, i) => {
      const depth = levelDepth(f, i + 1);
      maxFact += depth;
      levelsTotal += 1;
      const r = reveal.get(`${f.id}:${i + 1}`);
      if (!r) return;
      levelsFound += 1;
      if (depth === 3) deepFound += 1;
      factPts += r.via === 'volunteered' ? Math.min(depth, R.volunteered) : depth;
    });
  }
  const redFlags = c.facts.filter((f) => f.redFlag);
  const redFound = redFlags.filter((f) => (d.levels[f.id] ?? 0) > 0);
  const fear = c.facts.filter((f) => f.category === 'concerns');
  const fearFound = fear.length > 0 && fear.every((f) => (d.levels[f.id] ?? 0) >= f.levels.length);
  const empathy = students.filter((s) => s.tags.empathy).length;
  const open = students.filter((s) => s.tags.questionType === 'open').length;
  const explains = students.filter((s) => s.tags.explainsWhy).length;
  const ice = new Set(students.map((s) => s.tags.ice).filter(Boolean)).size;
  const jargon = students.filter((s) => s.tags.jargon.length > 0 && !s.tags.jargonExplained).length;
  const scares = students.filter((s) => s.tags.heartAttackCold).length;

  const doc: { label: string; points: number }[] = [
    { label: `Facts uncovered (${levelsFound}/${levelsTotal}, deeper = more points)`, points: factPts },
  ];
  if (redFound.length) doc.push({ label: `Red flags checked (${redFound.length})`, points: redFound.length * R.redFlag });
  if (fearFound) doc.push({ label: 'Found the hidden fear', points: R.fear });
  if (empathy) doc.push({ label: `Empathy (${empathy}×)`, points: Math.min(R.empathyMax, empathy * R.empathy) });
  if (open) doc.push({ label: `Open questions (${open}×)`, points: Math.min(R.openMax, open * R.open) });
  if (explains) doc.push({ label: `Explained why you ask (${explains}×)`, points: Math.min(R.explainsMax, explains * R.explainsWhy) });
  if (ice) doc.push({ label: `Ideas, concerns, expectations (${ice}/3)`, points: ice * R.ice });
  if (jargon) doc.push({ label: `Jargon (${jargon}×)`, points: jargon * R.jargon });
  if (scares) doc.push({ label: 'Scared the patient', points: scares * R.scare });
  const maxPoints = maxFact + redFlags.length * R.redFlag + (fear.length ? R.fear : 0) + R.empathyMax + R.openMax + R.explainsMax + 3 * R.ice;
  const points = Math.max(0, doc.reduce((a, b) => a + b.points, 0));

  const dBadges: Badge[] = [];
  if (fearFound) dBadges.push({ id: 'fear', label: 'Found the fear', why: 'The patient trusted you with their real worry.' });
  if (redFlags.length && redFound.length === redFlags.length) dBadges.push({ id: 'redflags', label: 'Red-flag hunter', why: 'You checked every warning sign.' });
  if (students.length >= 6 && jargon === 0) dBadges.push({ id: 'plain', label: 'Plain speaker', why: 'No unexplained medical words.' });
  if (d.trust.trust >= 80) dBadges.push({ id: 'rapport', label: 'Rapport builder', why: `Trust ended at ${d.trust.trust}.` });
  if (deepFound >= 2) dBadges.push({ id: 'deep', label: 'Deep diver', why: `${deepFound} facts from the deepest layer.` });
  const essential = c.facts.filter((f) => f.essential);
  const essFound = essential.filter((f) => (d.levels[f.id] ?? 0) > 0).length;
  if (essential.length && essFound / essential.length >= 0.8 && opts.timeLeftMs > 60_000) dBadges.push({ id: 'clock', label: 'Beat the clock', why: 'Most of the history with time to spare.' });

  // Patient: start at 100, lose points for telling too early, inventing, stepping out of the role.
  const pat: { label: string; points: number }[] = [];
  const early = m.early.map((e) => {
    const f = c.facts.find((x) => x.id === e.factId);
    return f && levelDepth(f, e.level) === 3 ? R.earlyDeep : R.early;
  });
  if (early.length) pat.push({ label: `Told too early (${early.length}×)`, points: early.reduce((a, b) => a + b, 0) });
  if (m.invented.length) pat.push({ label: `Made-up medical facts (${m.invented.length}×)`, points: m.invented.length * R.invented });
  if (m.outOfCharacter.length) pat.push({ label: `Stepped out of the role (${m.outOfCharacter.length}×)`, points: m.outOfCharacter.length * R.outOfCharacter });
  if (m.patientJargon.length) pat.push({ label: `Used doctor's words (${m.patientJargon.length}×)`, points: m.patientJargon.length * R.patientJargon });
  // Held back: the doctor earned a level with a question and the patient never told it (a question in the very last
  // doctor turn does not count: there may have been no time to answer).
  const lastTurn = d.studentTurns - 1;
  const withheld = (m.earned ?? []).filter((e) => e.studentTurn < lastTurn && (d.levels[e.factId] ?? 0) < e.level).length;
  if (withheld) pat.push({ label: `Held back after a good question (${withheld}×)`, points: Math.max(R.withheldMax, withheld * R.withheld) });
  const score = Math.max(0, Math.min(100, 100 + pat.reduce((a, b) => a + b.points, 0)));
  const patientTurns = d.turns.filter((t) => t.role === 'patient' && t.source === 'human').length;
  const label = patientTurns < 3 ? 'Too short to judge' : score >= 90 ? 'Award-worthy' : score >= 75 ? 'Convincing' : score >= 50 ? 'Getting there' : 'Breaking the fourth wall';
  const pBadges: Badge[] = [];
  if (patientTurns >= 5 && score >= 90) pBadges.push({ id: 'actor', label: 'Method actor', why: 'Stayed in the role and told things when they were earned.' });
  if (levelsFound >= 5 && m.early.length === 0) pBadges.push({ id: 'vault', label: 'The vault', why: 'Nothing slipped out before it was earned.' });

  return {
    doctor: { points, maxPoints, uncovered: levelsTotal ? levelsFound / levelsTotal : 0, breakdown: doc, badges: dBadges },
    patient: { score: patientTurns ? score : 0, label, breakdown: pat, badges: pBadges },
  };
}

// ---------------------------------------------------------------- end-of-round feedback

export interface PeerFeedback {
  doctor: { summary: string; strengths: string[]; improve: string[]; tryNext: string };
  patient: { summary: string; tip: string };
  source: 'llm' | 'rules';
}

const FeedbackSchema = z.object({
  doctor: z.object({ summary: z.string(), strengths: z.array(z.string()), improve: z.array(z.string()), tryNext: z.string() }),
  patient: z.object({ summary: z.string(), tip: z.string() }),
});

export function rulesFeedback(c: Case, report: Report, score: RoundScore, m: MonitorState): PeerFeedback {
  const name = c.profile.name.split(' ')[0]!;
  const good = report.notes.filter((n) => n.kind === 'good').map((n) => n.text);
  const bad = report.notes.filter((n) => n.kind !== 'good').map((n) => n.text);
  const missedFear = c.facts.find((f) => f.category === 'concerns' && (report.chips.find((x) => x.factId === f.id && x.level === 1)?.state ?? 'missed') === 'missed');
  return {
    doctor: {
      summary: `You uncovered ${Math.round(score.doctor.uncovered * 100)}% of ${name}'s story and scored ${score.doctor.points} points.`,
      strengths: good.slice(0, 2).length ? good.slice(0, 2) : ['You kept the conversation going.'],
      improve: bad.slice(0, 2).length ? bad.slice(0, 2) : ['Try to go one level deeper on each topic.'],
      tryNext: missedFear ? '"Is there anything in particular that worries you about this?"' : '"Can you tell me more about that?"',
    },
    patient: {
      summary: m.early.length ? `You told ${m.early.length} thing${m.early.length > 1 ? 's' : ''} before your partner had earned ${m.early.length > 1 ? 'them' : 'it'}.` : 'You held things back until your partner earned them.',
      tip: m.invented.length ? 'Stick to your card: anything not on it is a "no".' : 'Let your mood show: short answers when guarded, more when you trust them.',
    },
    source: 'rules',
  };
}

export async function peerFeedback(llm: LLM, c: Case, d: SessionData, report: Report, score: RoundScore, m: MonitorState): Promise<{ feedback: PeerFeedback; usage?: Usage }> {
  const fallback = rulesFeedback(c, report, score, m);
  if (llm.kind === 'mock' || d.studentTurns === 0) return { feedback: fallback };
  const transcript = d.turns.map((t) => `${t.role === 'student' ? 'Doctor' : 'Patient'}: ${t.text}`).join('\n');
  const found = report.chips.filter((x) => x.state !== 'missed').map((x) => x.label);
  const missed = report.chips.filter((x) => x.state === 'missed').map((x) => x.label);
  try {
    const { data, usage } = await llm.structured({
      purpose: 'feedback',
      system: [
        'You are a friendly clinical-skills tutor. Two medical students just did a practice history-taking roleplay: one played the doctor, the other played the patient from a role card.',
        'Give short, concrete, encouraging feedback in plain English, second person. Quote their own words where it helps. No new medical facts beyond the case.',
        'doctor.summary: one sentence. doctor.strengths: two items. doctor.improve: two items. doctor.tryNext: one example question they could ask next time, in quotes.',
        'patient.summary: one sentence on how convincingly they played the patient (staying in role, revealing only when earned, showing the mood). patient.tip: one tip.',
        `Patient case: ${c.title}. Hidden diagnosis (for you only, do not reveal it as a fact the doctor found): ${c.hiddenDiagnosis}.`,
      ].join('\n'),
      input: [
        `Transcript:\n${transcript}`,
        `Found: ${found.join('; ') || 'nothing'}`,
        `Missed: ${missed.join('; ') || 'nothing'}`,
        `Rule-based coaching notes: ${report.notes.map((n) => `${n.title}: ${n.text}`).join(' | ') || 'none'}`,
        `Patient acting: told too early ${m.early.length}×, made-up facts ${m.invented.length}×, out of role ${m.outOfCharacter.length}×, doctor's words ${m.patientJargon.length}×.`,
      ].join('\n\n'),
      schema: FeedbackSchema,
      name: 'peer_feedback',
      maxOutputTokens: 700,
      mock: () => fallback,
    });
    return { feedback: { ...data, doctor: { ...data.doctor, strengths: data.doctor.strengths.slice(0, 3), improve: data.doctor.improve.slice(0, 3) }, source: 'llm' }, usage };
  } catch {
    return { feedback: fallback };
  }
}
