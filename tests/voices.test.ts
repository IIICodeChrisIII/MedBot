import { describe, expect, it } from 'vitest';
import { loadRegistry, newSession, presetsFor } from '../src/engine/registry';
import { MockProvider } from '../src/engine/llm';
import { pickVoice, voiceFor } from '../src/server/realtime';

const reg = loadRegistry();

describe('patient voices', () => {
  it('one voice per patient: marin for women, cedar for men, whatever personality plays them', () => {
    for (const p of presetsFor(reg)) {
      const c = reg.cases.get(p.caseId)!;
      const s = newSession(reg, { id: `v-${p.id}`, caseId: p.caseId, personaId: p.personaId, llm: new MockProvider(), mode: 'voice' });
      expect(voiceFor(s)).toBe(c.profile.sex === 'male' ? 'cedar' : 'marin');
    }
    // Frank sounds the same as the storyteller and as the worrier.
    expect(new Set(['downplayer', 'storyteller', 'worrier'].map((personaId) => voiceFor(newSession(reg, { id: 'f', caseId: 'frank', personaId, llm: new MockProvider(), mode: 'voice' }))))).toEqual(new Set(['cedar']));
    expect(pickVoice('female')).toBe('marin');
  });
});
