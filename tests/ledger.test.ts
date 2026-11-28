import { describe, it, expect } from 'vitest';
import { loadRegistry, newSession } from '../src/engine/registry';
import { MockProvider, type LLM, type StructuredRequest, type TextRequest, type Usage } from '../src/engine/llm';
import { buildHistory } from '../src/engine/history';
import { isNegated } from '../src/engine/ledger';

/** A scripted "real" provider: the gate uses the offline rules, the patient and ledger answers are fixed. */
class StubLLM implements LLM {
  readonly kind = 'openai' as const;
  readonly model = 'stub';
  constructor(
    private reply: string,
    private claims: unknown,
  ) {}
  private usage(purpose: Usage['purpose']): Usage {
    return { purpose, model: 'stub', inputTokens: 10, cachedTokens: 0, outputTokens: 10, costUsd: 0, ms: 1, mock: false };
  }
  async structured<T>(req: StructuredRequest<T>): Promise<{ data: T; usage: Usage }> {
    if (req.purpose === 'gate') throw new Error('use offline gate'); // forces the mock-fallback gate
    return { data: req.schema.parse(this.claims), usage: this.usage(req.purpose) };
  }
  async text(req: TextRequest): Promise<{ text: string; usage: Usage }> {
    return { text: this.reply, usage: this.usage(req.purpose) };
  }
}

const reg = loadRegistry();
const mk = (llm: LLM) => newSession(reg, { id: 'ledger-test', caseId: 'frank', llm, mode: 'text' });

describe('fact ledger', () => {
  it('records a contradiction and feeds the correction into the next turn', async () => {
    const llm = new StubLLM('It started last week.', {
      claims: [{ quote: 'It started last week.', kind: 'contradiction', factId: 'pain_onset', key: null, value: null, correction: 'Actually, it started about three weeks ago, not last week.' }],
    });
    const s = mk(llm);
    await s.studentTurn('When did it start?', { awaitLedger: true });
    expect(s.data.flags.map((f) => f.type)).toContain('contradiction');
    expect(s.instructions('text')).toContain('Actually, it started about three weeks ago');
  });

  it('does not flag a designed understatement as a contradiction', async () => {
    const llm = new StubLLM('The odd one.', {
      claims: [{ quote: 'The odd one.', kind: 'contradiction', factId: 'smoking', key: null, value: null, correction: 'Actually I smoke a pack a day since I was seventeen.' }],
    });
    const s = mk(llm);
    await s.studentTurn('Do you smoke?', { awaitLedger: true });
    expect(s.data.flags).toEqual([]);
    expect(s.instructions('text')).not.toContain('pack a day');
  });

  it('drops a correction that would reveal a locked level', async () => {
    const llm = new StubLLM('I never smoked in my life.', {
      claims: [{ quote: 'I never smoked in my life.', kind: 'contradiction', factId: 'smoking', key: null, value: null, correction: 'Actually, I smoke a pack a day.' }],
    });
    const s = mk(llm);
    await s.studentTurn('Do you smoke?', { awaitLedger: true });
    expect(s.data.flags.map((f) => f.type)).toContain('contradiction');
    expect(s.instructions('text')).not.toContain('pack a day');
  });

  it('keeps improvised harmless details consistent', async () => {
    const llm = new StubLLM('Lena drove me here in her blue Golf.', {
      claims: [{ quote: 'Lena drove me here in her blue Golf.', kind: 'harmless_detail', factId: null, key: 'how_he_got_here', value: "Lena drove him in her blue Golf", correction: null }],
    });
    const s = mk(llm);
    await s.studentTurn('How did you get here today?', { awaitLedger: true });
    expect(s.data.ledger).toEqual([{ key: 'how_he_got_here', value: 'Lena drove him in her blue Golf', turn: 2 }]);
    expect(s.instructions('voice')).toContain('how_he_got_here: Lena drove him in her blue Golf');
  });

  it('flags a deeper level said before it was unlocked (deterministic leak check)', async () => {
    const s = mk(new StubLLM('A pack a day since I was seventeen, if you must know.', { claims: [] }));
    await s.studentTurn('Do you smoke?', { awaitLedger: true });
    expect(s.data.flags.map((f) => f.type)).toContain('leak');
  });
});

describe('negatives are not inventions', () => {
  it('detects denials per sentence, with curly apostrophes and list fragments', () => {
    expect(isNegated('I don’t think I’ve had any recent weight loss.', 'I don’t think I’ve had any recent weight loss.')).toBe(true);
    expect(isNegated('No sweating, no fainting, or loss of appetite.', 'or loss of appetite.')).toBe(true);
    expect(isNegated('My appetite is fine.', 'appetite')).toBe(true);
    expect(isNegated('I get a rash on my legs every summer.', 'rash on my legs')).toBe(false);
  });
});

describe('history export', () => {
  it('groups elicited facts under standard headings', async () => {
    const s = newSession(reg, { id: 'h', caseId: 'frank', llm: new MockProvider(), mode: 'text' });
    await s.studentTurn('What brings you in today?');
    await s.studentTurn('Do you smoke?');
    await s.studentTurn('How many a day?');
    const h = buildHistory(s.case, s.data);
    expect(h.sections.map((x) => x.heading)).toEqual([
      'Presenting complaint',
      'History of presenting complaint',
      'Past medical history',
      'Drug history',
      'Allergies',
      'Social history',
      'Family history',
      'Ideas, concerns, expectations',
    ]);
    const smoking = h.sections.find((x) => x.heading === 'Social history')!.items.find((i) => i.factId === 'smoking')!;
    expect(smoking.status).toBe('elicited');
    expect(smoking.finding).toContain('44 pack-years');
  });
});
