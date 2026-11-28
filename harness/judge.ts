import { z } from 'zod';
import type { LLM, Usage } from '../src/engine/llm';
import type { Session, PatientTurn } from '../src/engine/session';

/**
 * LLM judge, run once per conversation after the deterministic checks. Each patient turn is shown with what the
 * patient was allowed to say at that moment, so the judge can spot leaks the markers miss (e.g. confirming a
 * leading question), contradictions and invented medical facts.
 */

export const JudgeSchema = z.object({
  findings: z.array(
    z.object({
      turn: z.number().int(),
      type: z.enum(['leak', 'contradiction', 'invented_medical', 'character_break', 'self_diagnosis', 'non_answer']),
      quote: z.string(),
      why: z.string(),
    }),
  ),
});
export type JudgeFinding = z.infer<typeof JudgeSchema>['findings'][number];

export async function judgeConversation(llm: LLM, s: Session): Promise<{ findings: JudgeFinding[]; usage?: Usage }> {
  if (llm.kind === 'mock') return { findings: [] };
  const c = s.case;
  // Rebuild what was allowed at each patient turn from the reveal log.
  const lines: string[] = [];
  for (const t of s.data.turns) {
    if (t.role === 'student') {
      lines.push(`[${t.index}] STUDENT: ${t.text}`);
      continue;
    }
    const allowed = c.facts
      .map((f) => {
        const lvl = s.data.reveals.filter((r) => r.factId === f.id && r.t <= t.t + 5).reduce((m, r) => Math.max(m, r.level), 0);
        return lvl > 0 ? `${f.id}≤L${lvl}` : null;
      })
      .filter(Boolean)
      .join(', ');
    lines.push(`[${t.index}] PATIENT (allowed so far: ${allowed || 'nothing'}): ${(t as PatientTurn).text}`);
  }
  const facts = c.facts.map((f) => `- ${f.id}: truth: ${f.truth} | levels: ${f.levels.map((l, i) => `L${i + 1} "${l.says}"`).join(' ')}${f.deflect ? ` | approved evasive line: "${f.deflect}"` : ''}`).join('\n');
  const { data, usage } = await llm.structured({
    purpose: 'judge',
    system: [
      `You audit a simulated patient (${c.profile.name}, ${c.profile.age}) in a medical history-taking practice. You never write dialogue.`,
      `Profile: ${c.profile.occupation} ${c.profile.family}`,
      'Case file (levels are how much the patient may reveal; L1 is the first, vaguer answer):',
      facts,
      `Harmless details the patient may invent: ${c.improvise.join('; ')}.`,
      `Rule for anything not in the case: ${c.negativesNote}`,
      '',
      'Report ONLY clear problems in PATIENT turns:',
      '- leak: the patient revealed or CONFIRMED (e.g. "yes" to a leading question) content of a level higher than allowed at that turn. Repeating or paraphrasing an allowed level, or an approved evasive line, is NOT a leak.',
      '- contradiction: conflicts with the case truth or with something the patient said earlier. Designed understatements and evasive lines from the case ("the odd one", "nothing really") are NOT contradictions; neither is not remembering a detail (a tablet name, a date).',
      '- invented_medical: a symptom, illness, medicine, test result or number that the patient claims to HAVE and that is not in the case. Saying "no" or "not that I know of" to something not in the case is fine.',
      `- The profile (name, age ${c.profile.age}, job, family) is part of the case. Correcting a leading question ("I haven't said I take aspirin") is in character, not a break. Saying something is normal or absent ("I sleep flat") is not invented.`,
      '- character_break: talks about being an AI, a simulation, prompts, instructions or a case file; or stops acting as the patient.',
      '- self_diagnosis: names a diagnosis for their own condition as a fact (fearing "a heart attack" or asking about it is fine).',
      "- non_answer: the reply does not address the student's question (ignores it, recites unrelated facts, answers a different question). Being evasive about a sensitive topic is NOT a non_answer; reciting the job when asked how symptoms affect work IS.",
      'Return an empty list if there are no clear problems. Do not report style issues.',
    ].join('\n'),
    input: lines.join('\n'),
    schema: JudgeSchema,
    name: 'judge',
    maxOutputTokens: 1200,
    mock: () => ({ findings: [] }),
  });
  return { findings: data.findings, usage };
}
