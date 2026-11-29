import { describe, expect, it } from 'vitest';
import { loadRegistry, newSession } from '../src/engine/registry';
import { MockProvider } from '../src/engine/llm';

const reg = loadRegistry();

describe('switching medium mid-interview', () => {
  it('changes text <-> voice and keeps the conversation, the clock and the patient state', async () => {
    let clock = 1_000_000;
    const s = newSession(reg, { id: 'medium', caseId: 'frank', llm: new MockProvider(), mode: 'text', clock: () => (clock += 1000) });
    await s.studentTurn('What brings you in today?');
    const before = { turns: s.data.turns.length, startedAt: s.data.startedAt, trust: s.data.trust.trust, status: s.data.status };
    let emitted = 0;
    s.onChange(() => (emitted += 1));

    s.setMode('voice');
    expect(s.data.mode).toBe('voice');
    s.setMode('voice'); // no-op
    s.setMode('text');
    expect(s.data.mode).toBe('text');

    expect(emitted).toBe(2);
    expect({ turns: s.data.turns.length, startedAt: s.data.startedAt, trust: s.data.trust.trust, status: s.data.status }).toEqual(before);
  });
});
