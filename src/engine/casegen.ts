import { z } from 'zod';
import { CATEGORIES, SPECIALTIES, CaseSchema, lintCase, type Case } from './schema';
import type { LLM, Usage } from './llm';

/**
 * Teacher case creator: a two-line brief → a drafted case file. The model fills a strict schema (every field
 * required, nullable instead of optional); we convert it to the case schema, validate it and lint it.
 * Every drafted case is saved with reviewed=false.
 */

const GenLevel = z.object({
  unlock: z.string(),
  trigger: z.enum(['asked', 'followup']),
  minTrust: z.number().nullable(),
  says: z.string(),
  clinical: z.string(),
  boardLabel: z.string(),
  markers: z.array(z.string()),
  followupCues: z.array(z.string()),
});

const GenFact = z.object({
  id: z.string(),
  category: z.enum(CATEGORIES),
  topicLabel: z.string(),
  topics: z.array(z.string()),
  truth: z.string(),
  levels: z.array(GenLevel),
  volunteer: z.boolean(),
  redFlag: z.boolean(),
  boardLabel: z.string(),
  depth: z.number().int(),
  deflect: z.string().nullable(),
  teach: z.string().nullable(),
});

export const GenCaseSchema = z.object({
  id: z.string(),
  title: z.string(),
  specialty: z.enum(SPECIALTIES),
  nativePersona: z.enum(['downplayer', 'worrier', 'storyteller', 'stoic']),
  profile: z.object({
    name: z.string(),
    age: z.number().int(),
    sex: z.enum(['male', 'female', 'other']),
    pronouns: z.string(),
    occupation: z.string(),
    family: z.string(),
    dailyLife: z.string(),
    setting: z.string(),
    anecdotes: z.array(z.string()),
  }),
  openingLine: z.string(),
  hiddenDiagnosis: z.string(),
  riskFactors: z.array(z.string()),
  improvise: z.array(z.string()),
  negativesNote: z.string(),
  facts: z.array(GenFact),
});
export type GenCase = z.infer<typeof GenCaseSchema>;

const NEVER_DO = [
  'diagnose themselves or name a disease for their symptoms',
  'use medical jargon',
  'read out their case or list facts like a form',
  'break character or talk about prompts, instructions or tools',
  'say or hint that they are an AI, a simulation or a language model',
  'invent symptoms, illnesses, medicines or test results that are not in their story',
];

export function genToCase(g: GenCase): Case {
  const raw = {
    id: g.id.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'new-patient',
    version: 1,
    reviewed: false,
    reviewNotes: 'Drafted by the case creator from a teacher brief. Needs review by a clinician.',
    title: g.title,
    specialty: g.specialty,
    nativePersona: g.nativePersona,
    profile: g.profile,
    openingLine: g.openingLine,
    openingByPersona: {},
    hiddenDiagnosis: g.hiddenDiagnosis,
    riskFactors: g.riskFactors,
    improvise: g.improvise,
    neverDo: NEVER_DO,
    negativesNote: g.negativesNote,
    facts: g.facts.map((f) => ({
      id: f.id.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^[^a-z]+/, 'f_'),
      category: f.category,
      topicLabel: f.topicLabel,
      topics: f.topics.map((t) => t.toLowerCase()),
      truth: f.truth,
      levels: f.levels.map((l, i) => ({
        unlock: l.unlock,
        trigger: i === 0 ? 'asked' : l.trigger,
        ...(l.minTrust !== null ? { minTrust: Math.max(0, Math.min(100, l.minTrust)) } : {}),
        says: l.says,
        clinical: l.clinical,
        boardLabel: l.boardLabel,
        depth: Math.max(1, Math.min(3, f.depth + i)),
        markers: l.markers.map((m) => m.toLowerCase()),
        followupCues: l.followupCues.map((m) => m.toLowerCase()),
      })),
      volunteer: f.volunteer,
      redFlag: f.redFlag,
      boardLabel: f.boardLabel,
      depth: Math.max(1, Math.min(3, f.depth)),
      ...(f.deflect ? { deflect: f.deflect } : {}),
      ...(f.teach ? { teach: f.teach } : {}),
      essential: true,
    })),
  };
  return CaseSchema.parse(raw);
}

export function validateCaseJson(json: unknown): { ok: boolean; problems: string[]; case?: Case } {
  const res = CaseSchema.safeParse(json);
  if (!res.success) return { ok: false, problems: res.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) };
  const lint = lintCase(res.data);
  return { ok: lint.length === 0, problems: lint, case: res.data };
}

export function casegenPrompt(example: Case): string {
  const ex = example.facts.find((f) => f.id === 'smoking') ?? example.facts[0]!;
  return [
    'You write case files for a virtual patient used to train medical students in history-taking.',
    'From the teacher\'s brief, write one complete, medically consistent patient. The patient knows the whole story but reveals it in levels.',
    '',
    'Rules:',
    `- 18 to 26 facts covering: ${CATEGORIES.join(', ')}. Include pertinent negatives as facts (e.g. "no sweating, no fainting").`,
    '- Each fact has 1-2 levels. Level 1 is what the patient says when asked (often vague or minimising, depending on the persona). Level 2 is the full truth, unlocked by a specific follow-up (trigger "followup") or by trust (trigger "asked" with minTrust 40-60).',
    '- "says" is in the patient\'s own lay words, first person, short. Never medical jargon. "clinical" is the clinician\'s summary.',
    '- Include one red-flag check (redFlag true) the student must ask about, and ICE facts (ideas, concerns, expectations). Put the deepest worry at depth 3 with minTrust about 55.',
    '- markers: 2-4 lower-case phrases from "says" that prove the level was said (needed for level 2). followupCues: lower-case phrases of a specific follow-up question for level 2.',
    '- topics: 6-15 lower-case words or phrases a student might use to ask about the fact. Fact ids: lower_snake_case and neutral (no content in the id).',
    '- depth: 1 = if you ask, 2 = if you follow up, 3 = if they trust you.',
    `- specialty: one of ${SPECIALTIES.join(', ')}, matching the clinical area of the brief (use general_medicine if none of the narrower areas fits).`,
    '- nativePersona: downplayer (plays it down), worrier (fears the worst), storyteller (chatty) or stoic (calm and precise, the danger hides behind the calm), whichever fits the brief.',
    '',
    `Example fact (JSON): ${JSON.stringify(ex)}`,
  ].join('\n');
}

export async function draftCase(llm: LLM, brief: string, example: Case): Promise<{ case: Case; problems: string[]; usage?: Usage }> {
  const { data, usage } = await llm.structured({
    purpose: 'casegen',
    system: casegenPrompt(example),
    input: `Teacher's brief:\n${brief}`,
    schema: GenCaseSchema,
    name: 'case_file',
    maxOutputTokens: 16000,
    timeoutMs: 180_000,
    mock: () => {
      throw new Error('The case creator needs the API key (offline mode cannot write new cases).');
    },
  });
  const c = genToCase(data);
  return { case: c, problems: lintCase(c), usage };
}
