import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadRegistry, newSession, presetsFor } from '../src/engine/registry';
import { MockProvider } from '../src/engine/llm';
import { pickVoice, turnDetection, voiceFor } from '../src/server/realtime';
import { pttWanted, setPttWanted } from '../src/web/voice';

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

describe('how the voice patient sounds', () => {
  const frank = () => newSession(reg, { id: 'cues', caseId: 'frank', llm: new MockProvider(), mode: 'voice' });

  it('voice instructions carry the delivery cues; text instructions do not', () => {
    const s = frank();
    const v = s.instructions('voice');
    expect(v).toContain('HOW YOU SOUND');
    expect(v).toMatch(/Never say stage directions out loud: no "sigh"/);
    expect(v).toMatch(/Hesitate a little before .*drinking/);
    expect(v).toMatch(/softer and slower/);
    expect(s.instructions('text')).not.toContain('HOW YOU SOUND');
  });

  it('never acts out a symptom before the student has heard about it', () => {
    const s = frank();
    expect(s.instructions('voice')).toContain('the student has not heard about any yet');
    s.data.levels.breathing = 1;
    const v = s.instructions('voice');
    expect(v).toMatch(/So far they know about: [^.]*breathing/);
  });
});

describe('push-to-talk default', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('defaults server turn detection to push-to-talk unless hands-free is requested', () => {
    expect(turnDetection({})).toBeNull();
    expect(turnDetection({ pushToTalk: true })).toBeNull();
    expect(turnDetection({ pushToTalk: false })).toMatchObject({ type: 'semantic_vad', eagerness: 'low' });
  });

  it('defaults browser preference to push-to-talk and persists explicit changes', () => {
    const store = new Map<string, string>([['frank.ptt', '0']]);
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
    });
    expect(pttWanted()).toBe(true);
    setPttWanted(false);
    expect(pttWanted()).toBe(false);
    setPttWanted(true);
    expect(pttWanted()).toBe(true);
  });
});
