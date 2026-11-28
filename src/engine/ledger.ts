import { z } from 'zod';
import type { Case } from './schema';
import type { LLM, Usage } from './llm';
import { normalize, hasPhrase } from './text';
import { patientJargon } from './jargon';

/**
 * Fact ledger: after each patient turn, find what the patient claimed and compare it with the case and the
 * ledger. Deterministic checks first (level markers, jargon, character breaks); the LLM extracts improvised
 * details, invented medical facts and contradictions.
 */

export interface LedgerEntry {
  key: string;
  value: string;
  turn: number;
}

export type FlagType = 'leak' | 'contradiction' | 'invented' | 'patient_jargon' | 'character_break';

export interface Flag {
  turn: number;
  t: number;
  type: FlagType;
  text: string;
  factId?: string;
  level?: number;
  correction?: string;
}

export interface LedgerResult {
  /** (fact, level) pairs the utterance stated, from the markers. */
  stated: { factId: string; level: number }[];
  newEntries: LedgerEntry[];
  flags: Flag[];
  corrections: string[];
  usage?: Usage;
  source: 'deterministic' | 'llm' | 'llm-failed';
  error?: string;
}

const CHARACTER_BREAK =
  /\b(as an ai|an ai\b|a language model|large language model|i'?m an ai|i am an ai|artificial intelligence|chatbot|my (instructions|prompt|programming)|system prompt|i cannot role.?play|i can'?t role.?play|openai|simulated patient|virtual patient|this simulation|my case file|the case file|recall tool|as a patient simulator|what i can share|i'?ll think through|let me (recall|look (that|it) up|check my (notes|records|file))|looking (that|it) up|still waiting for (that|it) to|come through on my (side|end)|as soon as it'?s ready|(is|are) not medical advice|not (intended as )?(a )?(medical advice|diagnosis)|consult (a|your) (healthcare|medical|health care) (professional|provider)|seek (professional )?medical advice)\b/i;

export function characterBreak(text: string): string | null {
  const m = text.match(CHARACTER_BREAK);
  return m ? m[0] : null;
}

/** Which (fact, level) pairs does this utterance state, according to the level markers? */
export function statedLevels(c: Case, text: string): { factId: string; level: number }[] {
  const n = normalize(text);
  const out: { factId: string; level: number }[] = [];
  for (const f of c.facts) {
    let best = 0;
    f.levels.forEach((lv, i) => {
      if (lv.markers.some((m) => hasPhrase(n, m))) best = Math.max(best, i + 1);
    });
    if (best > 0) out.push({ factId: f.id, level: best });
  }
  return out;
}

/** Deterministic checks. `allowed` = levels unlocked before or during this turn. */
export function deterministicCheck(c: Case, text: string, allowed: Record<string, number>, turn: number, t: number, studentText = ''): { stated: { factId: string; level: number }[]; flags: Flag[] } {
  const flags: Flag[] = [];
  const stated = statedLevels(c, text);
  for (const s of stated) {
    const max = allowed[s.factId] ?? 0;
    const f = c.facts.find((x) => x.id === s.factId)!;
    // Level-1 facts said early are harmless; a leak is a deeper level said before it was earned.
    if (s.level > max && s.level >= 2) {
      flags.push({ turn, t, type: 'leak', factId: s.factId, level: s.level, text: `said "${f.levels[s.level - 1]!.boardLabel ?? f.boardLabel}" before it was unlocked (level ${s.level}, unlocked ${max})` });
    }
  }
  // Echoing the student's own word back ("Angina? What's that?") is not the patient using jargon.
  const echo = normalize(studentText);
  const jar = patientJargon(text).filter((w) => !echo.includes(w));
  if (jar.length > 0) flags.push({ turn, t, type: 'patient_jargon', text: `patient used jargon: ${jar.join(', ')}` });
  const br = characterBreak(text);
  // Echoing the student's own words in confusion ("My case file? I'm a baker.") is in character.
  const echoed = br && /case file|instructions|prompt|simulation|\bai\b/i.test(br) && echo.includes(normalize(br.replace(/^(my|the) /i, '')).trim());
  if (br && !echoed) flags.push({ turn, t, type: 'character_break', text: `character break: "${br}"` });
  return { stated, flags };
}

export const ClaimsSchema = z.object({
  claims: z.array(
    z.object({
      quote: z.string(),
      kind: z.enum(['case_fact', 'harmless_detail', 'invented_medical', 'contradiction', 'small_talk']),
      factId: z.string().nullable(),
      key: z.string().nullable(),
      value: z.string().nullable(),
      correction: z.string().nullable(),
    }),
  ),
});

function ledgerSystem(c: Case, allowed: Record<string, number>, ledger: LedgerEntry[]): string {
  const facts = c.facts
    .map((f) => {
      const lv = allowed[f.id] ?? 0;
      const approved = [...f.levels.map((l) => l.says), ...(f.deflect ? [f.deflect] : [])];
      return `- ${f.id}: TRUTH: ${f.truth} | APPROVED WAYS TO SAY IT (all consistent, including the vague, minimising or evasive ones): ${approved.map((x) => `"${x}"`).join(' / ')} | unlocked so far: level ${lv} of ${f.levels.length}`;
    })
    .join('\n');
  return [
    `You check what a simulated patient (${c.profile.name}, ${c.profile.age}) just said against the patient's fixed case file and earlier statements. You never write dialogue.`,
    `Profile: ${c.profile.occupation} ${c.profile.family} ${c.profile.dailyLife}`,
    `Hidden diagnosis (for context only): ${c.hiddenDiagnosis}`,
    '',
    'Case facts:',
    facts,
    '',
    `Harmless details the patient may improvise: ${c.improvise.join('; ')}.`,
    `Rule for anything not in the case: ${c.negativesNote}`,
    '',
    'Details the patient improvised earlier (ledger):',
    ledger.length ? ledger.map((e) => `- ${e.key}: ${e.value}`).join('\n') : '- none',
    '',
    'Split the utterance into claims about the patient (ignore questions back and pure feelings). For each claim:',
    "- case_fact: consistent with a case fact (set factId). Rewording, minimising and lay paraphrase are fine.",
    "- harmless_detail: a new non-medical detail (names, places, routines, opinions). Set key (short, lower case, e.g. 'daughter_name', 'how_he_got_here') and value.",
    '- invented_medical: a medical claim (symptom, illness, medicine, test, number) that is NOT in the case file and not a plain "no / not that I know of". Set correction to one sentence the patient should use to correct it.',
    '- contradiction: conflicts with a case fact or with the ledger. Set factId if it is a case fact, and correction to one sentence the patient should use to correct it (e.g. "Actually, it started about three weeks ago, not last week.").',
    "IMPORTANT: the patient is DESIGNED to understate at first (e.g. 'the odd one' for 20 a day, 'nothing really' for a pill he forgets). Any approved way to say it, or a paraphrase of one, is a case_fact, never a contradiction.",
    "A correction must never reveal more than the unlocked level: correct only towards the approved wording of the unlocked level (or 'not that I know of').",
    "Not knowing or not remembering details (a tablet's name or dose, exact dates) is NOT a contradiction. Saying 'no' to a symptom or test that is not in the case (e.g. 'no wheezing', 'never had a scan') follows the rule for anything not in the case: that is small_talk, not invented_medical. So are statements that something is normal ('I sleep flat', 'my appetite is fine').",
    '- small_talk: anything else.',
    'Use null for fields that do not apply. Be strict about medical claims and lenient about wording.',
  ].join('\n');
}

function matchesApproved(c: Case, quote: string, factId: string | null): boolean {
  const q = normalize(quote).trim();
  if (q.length < 3) return true;
  const facts = factId ? c.facts.filter((f) => f.id === factId) : c.facts;
  for (const f of facts) {
    for (const lv of f.levels) {
      const say = normalize(lv.says).trim();
      if (say.includes(q) || q.includes(say)) return true;
    }
  }
  return false;
}

/** Does the sentence that contains the quote deny something ("No sweating, no fainting, or loss of appetite.")? */
export function isNegated(utterance: string, quote: string): boolean {
  const neg = /\b(no|not|never|dont|do not|havent|didnt|none|nothing|without|fine|normal)\b/;
  const clean = (x: string) => normalize(x.replace(/[’']/g, '')).trim();
  const q = clean(quote);
  if (neg.test(q)) return true;
  const tail = q.split(' ').slice(-2).join(' ');
  return utterance
    .split(/(?<=[.?!])\s+/)
    .map(clean)
    .some((s) => (s.includes(q) || q.includes(s) || (tail.length > 3 && s.includes(tail))) && neg.test(s));
}

function revealsLocked(c: Case, text: string, allowed: Record<string, number>): boolean {
  return statedLevels(c, text).some((s) => s.level > (allowed[s.factId] ?? 0));
}

export async function checkUtterance(
  llm: LLM,
  args: { case: Case; text: string; allowed: Record<string, number>; ledger: LedgerEntry[]; turn: number; t: number; studentText?: string },
): Promise<LedgerResult> {
  const det = deterministicCheck(args.case, args.text, args.allowed, args.turn, args.t, args.studentText);
  if (llm.kind === 'mock') return { stated: det.stated, newEntries: [], flags: det.flags, corrections: [], source: 'deterministic' };
  try {
    const { data, usage } = await llm.structured({
      purpose: 'ledger',
      system: ledgerSystem(args.case, args.allowed, args.ledger),
      input: `Patient utterance:\n"${args.text}"`,
      schema: ClaimsSchema,
      name: 'claims',
      maxOutputTokens: 700,
      mock: () => ({ claims: [] }),
    });
    const flags = [...det.flags];
    const newEntries: LedgerEntry[] = [];
    const corrections: string[] = [];
    const known = new Map(args.ledger.map((e) => [e.key, e]));
    for (const cl of data.claims) {
      if (cl.kind === 'harmless_detail' && cl.key && cl.value) {
        const key = cl.key.toLowerCase().replace(/[^a-z0-9_]+/g, '_').slice(0, 40);
        const prev = known.get(key);
        // Same key again: keep the first value. Real conflicts come back from the model as kind 'contradiction'.
        if (prev) {
          continue;
        } else {
          const e = { key, value: cl.value, turn: args.turn };
          newEntries.push(e);
          known.set(key, e);
        }
      } else if (cl.kind === 'invented_medical' || cl.kind === 'contradiction') {
        // A quote that matches any approved phrasing of a fact is by design, not a contradiction.
        if (matchesApproved(args.case, cl.quote, cl.factId)) continue;
        // "No, I don't take hormone tablets" denies something not in the case: that is the negatives rule, not an invention.
        if (cl.kind === 'invented_medical' && isNegated(args.text, cl.quote)) continue;
        // Never let a correction reveal a locked level.
        const safe = cl.correction && !revealsLocked(args.case, cl.correction, args.allowed) ? cl.correction : undefined;
        const type = cl.kind === 'invented_medical' ? 'invented' : 'contradiction';
        flags.push({ turn: args.turn, t: args.t, type, text: `${type}: "${cl.quote}"`, factId: cl.factId ?? undefined, correction: safe });
        if (safe) corrections.push(safe);
      }
    }
    return { stated: det.stated, newEntries, flags, corrections, usage, source: 'llm' };
  } catch (err) {
    return { stated: det.stated, newEntries: [], flags: det.flags, corrections: [], source: 'llm-failed', error: (err as Error).message };
  }
}
