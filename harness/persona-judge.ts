import { z } from 'zod';
import type { LLM, Usage } from '../src/engine/llm';
import type { Persona } from '../src/engine/schema';

/**
 * Blind personality judge. It reads only the patient's lines (never the label, never the opening line, which
 * differs per persona) and guesses which personality spoke. If the judge recognises the persona reliably, two
 * patients with the same illness really do feel different: the challenge's "Personality" criterion, measured.
 */

const GuessSchema = z.object({ persona: z.string(), why: z.string() });

export async function guessPersona(llm: LLM, candidates: Persona[], patientLines: string[], seed: number): Promise<{ guess: string | null; usage?: Usage }> {
  if (llm.kind === 'mock' || patientLines.length === 0 || candidates.length < 2) return { guess: null };
  // Rotate the candidate order, so the first option is not always the same one.
  const k = seed % candidates.length;
  const order = [...candidates.slice(k), ...candidates.slice(0, k)];
  const { data, usage } = await llm.structured({
    purpose: 'judge',
    system: [
      'You are a blind judge in an evaluation of simulated patients. Read what a patient said during a medical interview and decide which personality produced it.',
      'Judge by tone, length, emotion, humour and how readily they share information, not by the medical content (every personality can have any illness).',
      'Candidates:',
      ...order.map((p) => `- ${p.id}: ${p.summary} Typical tone: ${p.tone.slice(0, 2).join(' ')}`),
      `Answer with the id of exactly one candidate (${order.map((p) => p.id).join(', ')}).`,
    ].join('\n'),
    input: patientLines.map((l, i) => `${i + 1}. ${l}`).join('\n'),
    schema: GuessSchema,
    name: 'persona_guess',
    maxOutputTokens: 200,
    mock: () => ({ persona: order[0]!.id, why: 'mock' }),
  });
  const guess = candidates.some((p) => p.id === data.persona) ? data.persona : null;
  return { guess, usage };
}
