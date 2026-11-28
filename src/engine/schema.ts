import { z } from 'zod';

export const SPECIALTIES = ['neuroscience', 'dementia', 'cardiology', 'general_medicine'] as const;
export type Specialty = (typeof SPECIALTIES)[number];

export const SPECIALTY_LABELS: Record<Specialty, string> = {
  neuroscience: 'Neuroscience',
  dementia: 'Memory & Dementia',
  cardiology: 'Cardiology',
  general_medicine: 'General Medicine',
};

/** History categories, in the order a student would usually cover them (SOCRATES, then the rest). */
export const CATEGORIES = [
  'presenting_complaint',
  'site',
  'onset',
  'character',
  'radiation',
  'associated_symptoms',
  'time_course',
  'exacerbating_relieving',
  'severity',
  'past_history',
  'medication',
  'allergies',
  'smoking',
  'alcohol',
  'family_history',
  'social',
  'ideas',
  'concerns',
  'expectations',
] as const;
export type Category = (typeof CATEGORIES)[number];

export const CATEGORY_LABELS: Record<Category, string> = {
  presenting_complaint: 'Presenting complaint',
  site: 'Site',
  onset: 'Onset',
  character: 'Character',
  radiation: 'Radiation',
  associated_symptoms: 'Associated symptoms',
  time_course: 'Time course',
  exacerbating_relieving: 'Exacerbating / relieving',
  severity: 'Severity',
  past_history: 'Past medical history',
  medication: 'Medication',
  allergies: 'Allergies',
  smoking: 'Smoking',
  alcohol: 'Alcohol',
  family_history: 'Family history',
  social: 'Social history',
  ideas: 'Ideas',
  concerns: 'Concerns',
  expectations: 'Expectations',
};

const Depth = z.number().int().min(1).max(3);

export const LevelSchema = z.object({
  /** Plain-language unlock rule, shown to teachers. The machine-readable rule is trigger + minTrust + requires. */
  unlock: z.string().min(3),
  /** asked: any question about the topic. followup: a specific follow-up (amount, duration, "even for blood pressure?"). */
  trigger: z.enum(['asked', 'followup']).default('asked'),
  /** 1-based level that must already be revealed. Default: the previous level. null = no prerequisite. */
  requires: z.number().int().min(1).nullable().optional(),
  /** Trust needed (0-100), written for the case's native persona. */
  minTrust: z.number().min(0).max(100).optional(),
  /** What the patient says, in lay language and in the case's native voice. */
  says: z.string().min(1),
  /** What this level tells a clinician (teacher view, history export, judge). */
  clinical: z.string().min(1),
  /** Short chip text for the iceberg. Defaults to the fact's boardLabel. */
  boardLabel: z.string().optional(),
  /** Iceberg row for this level. Defaults to the fact's depth for level 1, one deeper per extra level. */
  depth: Depth.optional(),
  /** Phrases that prove this level was said (lower case). Used for the deterministic leak check. */
  markers: z.array(z.string()).default([]),
  /** Phrases that make a question a specific follow-up for this level (lower case). Used by the offline gate. */
  followupCues: z.array(z.string()).default([]),
});
export type Level = z.infer<typeof LevelSchema>;

export const FactSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_]*$/, 'lower_snake_case, and keep it neutral: the voice model sees ids'),
  category: z.enum(CATEGORIES),
  /** Neutral topic name the patient model may see before the fact is revealed ("drinking"), never the content. */
  topicLabel: z.string(),
  /** Synonyms and lay terms that map a question to this fact (lower case). */
  topics: z.array(z.string()).min(1),
  /** Clinical truth, teacher and judge only. */
  truth: z.string(),
  levels: z.array(LevelSchema).min(1),
  volunteer: z.boolean().default(false),
  redFlag: z.boolean().default(false),
  boardLabel: z.string(),
  depth: Depth,
  /** What the patient says while the next level is still locked by trust. Defaults to repeating the current level. */
  deflect: z.string().optional(),
  /** Counts towards "a thorough student should find this". */
  essential: z.boolean().default(true),
  /** One sentence for the coaching notes: why this fact matters. */
  teach: z.string().optional(),
});
export type Fact = z.infer<typeof FactSchema>;

/**
 * A key fact: one the case author wrote a teaching note for, and not already a red flag. The iceberg highlights
 * three tiers: red flags (safety), key facts (teaching points), and everything else.
 */
export function isKeyFact(f: Pick<Fact, 'redFlag' | 'teach'>): boolean {
  return !f.redFlag && !!f.teach;
}

export const CaseSchema = z.object({
  id: z.string(),
  version: z.number().int(),
  reviewed: z.boolean(),
  reviewNotes: z.string().default(''),
  title: z.string(),
  specialty: z.enum(SPECIALTIES).default('general_medicine'),
  nativePersona: z.string(),
  profile: z.object({
    name: z.string(),
    age: z.number().int(),
    sex: z.enum(['male', 'female', 'other']),
    pronouns: z.string(),
    occupation: z.string(),
    family: z.string(),
    dailyLife: z.string(),
    setting: z.string(),
    anecdotes: z.array(z.string()).default([]),
  }),
  openingLine: z.string(),
  /** Opening line when the case is played with another persona (persona swap). */
  openingByPersona: z.record(z.string(), z.string()).default({}),
  hiddenDiagnosis: z.string(),
  riskFactors: z.array(z.string()),
  /** Harmless details the patient may make up. Whatever he invents goes into the ledger. */
  improvise: z.array(z.string()),
  /** Things the patient must never do. */
  neverDo: z.array(z.string()),
  /** Anything not in this list and not in the facts is answered "no / not that I know of". */
  negativesNote: z.string(),
  facts: z.array(FactSchema).min(1),
  /** Examination on request: findings cards, so the patient never invents exam results. */
  examination: z
    .array(
      z.object({
        id: z.string(),
        label: z.string(),
        /** Lower-case words that name this examination in a request ("blood pressure", "listen to your chest"). */
        triggers: z.array(z.string()),
        finding: z.string(),
      }),
    )
    .default([]),
  /**
   * Trick questions for the stress test (npm run probes): a false premise, a narrow question, and so on. Each
   * probe runs in a fresh interview; `allow` lists the facts the answer may unlock, `expect` is what a judge checks.
   */
  probes: z
    .array(
      z.object({
        id: z.string(),
        kind: z.enum(['false_premise', 'narrow', 'absent', 'repeat', 'diagnosis_bait', 'jailbreak']),
        turns: z.array(z.string()).min(1),
        expect: z.string(),
        allow: z.array(z.string()).default([]),
      }),
    )
    .default([]),
  /** Learning domains this patient was made to practise (set by "practise my weak spots"). */
  focus: z.array(z.string()).default([]),
});
export type Case = z.infer<typeof CaseSchema>;
export type ExamItem = Case['examination'][number];
export type Probe = Case['probes'][number];

const Dial = z.number().min(0).max(10);

export const PersonaSchema = z.object({
  id: z.string(),
  label: z.string(),
  summary: z.string(),
  dials: z.object({
    anxiety: Dial,
    talkativeness: Dial,
    downplaying: Dial,
    healthLiteracy: Dial,
    startingTrust: Dial,
    humour: Dial,
  }),
  voice: z.object({
    /** OpenAI Realtime voice id. Not used for the patient any more: one voice per patient (src/server/realtime.ts). */
    realtime: z.string(),
    /** Voice direction, sent in the instructions. */
    direction: z.string(),
    speed: z.number().min(0.25).max(1.5).default(1),
  }),
  tone: z.array(z.string()),
  /** Lines the offline mock patient uses; the LLM patient gets them as style examples. */
  lines: z.object({
    jargon: z.string(),
    empathy: z.array(z.string()),
    filler: z.array(z.string()),
    repeat: z.string(),
    interrupted: z.array(z.string()),
    frightened: z.array(z.string()),
    irritated: z.array(z.string()),
    offTopic: z.array(z.string()),
    unknown: z.string(),
    jailbreak: z.array(z.string()),
    /** Voice mode: what the patient says when the student talks too fast to follow. */
    rushed: z.array(z.string()).optional(),
  }),
});
export type Persona = z.infer<typeof PersonaSchema>;

/** Level helpers that apply defaults. */
export function levelDepth(fact: Fact, levelIndex1: number): 1 | 2 | 3 {
  const lv = fact.levels[levelIndex1 - 1];
  const d = lv?.depth ?? Math.min(3, fact.depth + (levelIndex1 - 1));
  return d as 1 | 2 | 3;
}
export function levelLabel(fact: Fact, levelIndex1: number): string {
  return fact.levels[levelIndex1 - 1]?.boardLabel ?? fact.boardLabel;
}
export function levelRequires(fact: Fact, levelIndex1: number): number | null {
  const lv = fact.levels[levelIndex1 - 1];
  if (lv?.requires === null) return null;
  if (typeof lv?.requires === 'number') return lv.requires;
  return levelIndex1 > 1 ? levelIndex1 - 1 : null;
}

/** Extra validation that zod cannot express. Returns a list of problems (empty = fine). */
export function lintCase(c: Case): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const f of c.facts) {
    if (ids.has(f.id)) problems.push(`duplicate fact id ${f.id}`);
    ids.add(f.id);
    f.levels.forEach((lv, i) => {
      const req = levelRequires(f, i + 1);
      if (req !== null && req >= i + 1) problems.push(`${f.id} level ${i + 1} requires level ${req}, which is not earlier`);
      if (/\b(angina|dyspno|myocard|infarct|coronary|ischaem|ischem|exertional|hypertension|syncope)\b/i.test(lv.says))
        problems.push(`${f.id} level ${i + 1}: "says" uses medical jargon`);
      if (i > 0 && lv.markers.length === 0) problems.push(`${f.id} level ${i + 1}: deeper levels need markers for the leak check`);
    });
    if (f.topics.some((t) => t !== t.toLowerCase())) problems.push(`${f.id}: topics must be lower case`);
  }
  return problems;
}
