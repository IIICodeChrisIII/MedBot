import { describe, expect, it } from 'vitest';
import { loadRegistry, newSession } from '../src/engine/registry';
import { MockProvider } from '../src/engine/llm';

/**
 * Voice mode: the realtime model calls recall (which unlocks the fact) before the student's transcript arrives. That
 * unlock must not make the student's own question look like a repeat, or every voice question loses its trust gain.
 */
const reg = loadRegistry();
let clock = 0;
const voice = () => {
  clock = 1_000_000;
  return newSession(reg, { id: 'vr', caseId: 'frank', llm: new MockProvider(), mode: 'voice', clock: () => (clock += 1000) });
};

describe('voice: recall before the transcript', () => {
  it('a question whose answer was recalled first is not a repeat and keeps its trust gain', async () => {
    const s = voice();
    s.recall({ topic: 'allergy', specificity: 'general', question: 'Do you have any allergies?' });
    expect(s.data.levels.allergy).toBe(1);
    const turn = await s.voiceStudent('Do you have any allergies?', {});
    expect(turn.tags.repeated).toBe(false);
    expect(turn.deltas.some((d) => d.reason === 'closed question' && d.amount > 0)).toBe(true);
  });

  it('asking the same thing again later still counts as a repeat', async () => {
    const s = voice();
    s.recall({ topic: 'allergy', specificity: 'general', question: 'Do you have any allergies?' });
    await s.voiceStudent('Do you have any allergies?', {});
    const again = await s.voiceStudent('Do you have any allergies?', {});
    expect(again.tags.repeated).toBe(true);
  });

  it('open questions keep their gain too', async () => {
    const s = voice();
    s.recall({ topic: 'main_problem', specificity: 'general', question: 'What brings you in today?' });
    const turn = await s.voiceStudent('What brings you in today?', {});
    expect(turn.tags.repeated).toBe(false);
    expect(turn.deltas.some((d) => d.reason === 'open question')).toBe(true);
  });
});
