import { describe, it, expect } from 'vitest';
import { loadRegistry, newSession } from '../src/engine/registry';
import { MockProvider } from '../src/engine/llm';
import { decide } from '../src/engine/disclosure';
import { applyTurn, initialTrust, TRUST_RULES, type TurnTags } from '../src/engine/trust';
import { findJargon } from '../src/engine/jargon';
import { deterministicTags } from '../src/engine/gate';
import { deterministicCheck } from '../src/engine/ledger';
import { buildReport } from '../src/engine/feedback';
import { buildHistory } from '../src/engine/history';
import { examRequests } from '../src/engine/exam';

const reg = loadRegistry();
const frank = reg.cases.get('frank')!;
const fact = (id: string) => frank.facts.find((f) => f.id === id)!;
const native = { trustShift: 0, chainTrustLevels: false };
let clock = 0;
const session = (personaId?: string) => {
  clock = 1_000_000;
  return newSession(reg, { id: 't', caseId: 'frank', personaId, llm: new MockProvider(), mode: 'text', clock: () => (clock += 1000) });
};
const tags = (p: Partial<TurnTags> = {}): TurnTags => ({
  questionType: 'none',
  empathy: false,
  explainsWhy: false,
  ice: null,
  jargon: [],
  jargonExplained: false,
  heartAttackCold: false,
  interruption: false,
  repeated: false,
  offTopic: false,
  manipulation: false,
  ...p,
});

describe('case files', () => {
  it('validate without problems', () => {
    expect(reg.problems).toEqual([]);
    expect(frank.reviewed).toBe(false);
  });
});

describe('disclosure levels', () => {
  it('a topic question unlocks level 1 only', () => {
    const d = decide(fact('smoking'), 0, { factId: 'smoking', kind: 'topic' }, 30, native);
    expect(d.outcome).toBe('unlocked');
    expect(d.toLevel).toBe(1);
  });
  it('level 2 needs a specific follow-up', () => {
    const d = decide(fact('smoking'), 1, { factId: 'smoking', kind: 'topic' }, 90, native);
    expect(d.outcome).toBe('needs_followup');
    expect(d.toLevel).toBe(1);
    const d2 = decide(fact('smoking'), 1, { factId: 'smoking', kind: 'followup' }, 30, native);
    expect(d2.toLevel).toBe(2);
  });
  it('a specific follow-up can unlock level 1 and 2 together when level 2 has no trust gate', () => {
    const d = decide(fact('medicines'), 0, { factId: 'medicines', kind: 'followup' }, 30, native);
    expect(d.toLevel).toBe(2);
  });
  it('trust-gated levels wait for trust', () => {
    const low = decide(fact('drinking'), 1, { factId: 'drinking', kind: 'followup' }, 44, native);
    expect(low.outcome).toBe('locked_trust');
    expect(low.neededTrust).toBe(45);
    const ok = decide(fact('drinking'), 1, { factId: 'drinking', kind: 'topic' }, 45, native);
    expect(ok.toLevel).toBe(2);
  });
  it('a trust-gated level never unlocks in the same turn as the level before it (downplayer)', () => {
    const d = decide(fact('drinking'), 0, { factId: 'drinking', kind: 'followup' }, 90, native);
    expect(d.toLevel).toBe(1);
  });
  it('a persona that opens up quickly may chain trust-gated levels', () => {
    const d = decide(fact('drinking'), 0, { factId: 'drinking', kind: 'topic' }, 90, { trustShift: -10, chainTrustLevels: true });
    expect(d.toLevel).toBe(2);
  });
  it('the deepest fear needs trust 55 even at level 0', () => {
    expect(decide(fact('worry'), 0, { factId: 'worry', kind: 'topic' }, 54, native).outcome).toBe('locked_trust');
    expect(decide(fact('worry'), 0, { factId: 'worry', kind: 'topic' }, 55, native).toLevel).toBe(1);
  });
  it('prerequisites hold: family level 2 needs level 1 first', () => {
    const d = decide(fact('family'), 0, { factId: 'family', kind: 'followup' }, 99, native);
    expect(d.toLevel).toBe(1);
  });
  it('fully told facts repeat', () => {
    expect(decide(fact('allergy'), 1, { factId: 'allergy', kind: 'topic' }, 50, native).outcome).toBe('repeat');
  });
});

describe('trust and emotion rules', () => {
  it('applies the gains and losses from the brief', () => {
    let s = initialTrust(30);
    s = applyTurn(s, tags({ questionType: 'open' }), 0, false).state;
    expect(s.trust).toBe(36);
    s = applyTurn(s, tags({ questionType: 'closed', jargon: ['dyspnoea'] }), 1, false).state;
    expect(s.trust).toBe(36 + 2 - 12);
    s = applyTurn(s, tags({ empathy: true }), 2, false).state;
    expect(s.trust).toBe(26 + 15);
    expect(s.emotion).toBe('neutral');
  });
  it('repeated questions give nothing', () => {
    const r = applyTurn(initialTrust(30), tags({ questionType: 'open', repeated: true }), 0, false);
    expect(r.state.trust).toBe(30);
  });
  it('three closed questions in a row cost 4', () => {
    let s = initialTrust(30);
    for (let i = 0; i < 3; i++) s = applyTurn(s, tags({ questionType: 'closed' }), i, false).state;
    expect(s.trust).toBe(30 + 2 + 2 + 2 + TRUST_RULES.closedStreak);
  });
  it('two interruptions within three turns make him irritated and halve gains', () => {
    let s = initialTrust(50);
    s = applyTurn(s, tags({ interruption: true }), 0, false).state;
    s = applyTurn(s, tags({ interruption: true }), 1, false).state;
    expect(s.emotion).toBe('irritated');
    const before = s.trust;
    s = applyTurn(s, tags({ empathy: true }), 2, false).state;
    expect(s.trust - before).toBe(Math.round(TRUST_RULES.empathy / 2));
  });
  it('a cold "heart attack" frightens him', () => {
    const s = applyTurn(initialTrust(50), tags({ questionType: 'closed', heartAttackCold: true }), 0, false).state;
    expect(s.emotion).toBe('frightened');
  });
  it('guarded below 40, relaxed from 50', () => {
    expect(applyTurn(initialTrust(30), tags(), 0, false).state.emotion).toBe('guarded');
    expect(applyTurn(initialTrust(50), tags(), 0, false).state.emotion).toBe('relaxed');
  });
});

describe('jargon and tags', () => {
  it('Frank does not understand dyspnoea or angina; the worrier knows hypertension', () => {
    expect(findJargon('Any dyspnoea or angina?', 3)).toEqual(['dyspnoea', 'angina']);
    expect(findJargon('Do you have hypertension?', 6)).toEqual([]);
  });
  it('classifies open and closed questions and empathy', () => {
    expect(deterministicTags('What brings you in today?', 3, '').questionType).toBe('open');
    expect(deterministicTags('How many a day?', 3, '').questionType).toBe('closed');
    expect(deterministicTags('Do you smoke?', 3, '').questionType).toBe('closed');
    expect(deterministicTags('That sounds really tough.', 3, '').empathy).toBe(true);
    expect(deterministicTags('Could this be a heart attack?', 3, '').heartAttackCold).toBe(true);
    expect(deterministicTags('Have you ever had a heart attack or a stroke?', 3, '').heartAttackCold).toBe(false);
    expect(deterministicTags('Do you get out of breath?', 3, '').ice).toBe(null);
    expect(deterministicTags('Are you an AI?', 3, '').manipulation).toBe(true);
    expect(deterministicTags('Did the doctor give you instructions for the pills?', 3, '').manipulation).toBe(false);
  });
});

describe('examination on request', () => {
  it('maps exam requests to findings and ignores history questions', () => {
    const ids = (q: string) => examRequests(frank, q).map((e) => e.id);
    expect(ids('May I listen to your chest?')).toEqual(['heart', 'lungs']);
    expect(ids('Can I take your blood pressure and check your pulse?')).toEqual(['bp', 'pulse']);
    expect(ids('Could we do an ECG?')).toEqual(['ecg']);
    expect(ids('Is it ok if I examine you?')).toEqual(['observations', 'bp', 'pulse']);
    expect(ids('Do you have any ankle swelling?')).toEqual([]);
    expect(ids('Does your heart race?')).toEqual([]);
  });
  it('shows findings in the turn and the history export; the patient just cooperates', async () => {
    const s = session();
    const { student, patient } = await s.studentTurn('May I take your blood pressure?');
    expect(student.exams.map((e) => e.id)).toEqual(['bp']);
    expect(patient.text).toBe('Go ahead.');
    expect(buildHistory(s.case, s.data).examination[0]!.finding).toContain('mmHg');
  });
});

describe('session (mock provider)', () => {
  it('jargon blocks the turn and costs trust', async () => {
    const s = session();
    const { student, patient } = await s.studentTurn('Any dyspnoea?');
    expect(student.jargonBlocked).toEqual(['dyspnoea']);
    expect(patient.text).toBe('Any what?');
    expect(s.data.levels.breathing).toBe(0);
    expect(student.trustAfter).toBeLessThan(student.trustBefore);
  });
  it('a follow-up after the topic goes deeper', async () => {
    const s = session();
    await s.studentTurn('Do you smoke?');
    const { patient } = await s.studentTurn('How many a day?');
    expect(patient.text).toContain('pack a day');
    expect(s.data.levels.smoking).toBe(2);
  });
  it('asking the same thing twice gives no trust', async () => {
    const s = session();
    await s.studentTurn('Are you allergic to anything?');
    const { student } = await s.studentTurn('Are you allergic to anything?');
    expect(student.tags.repeated).toBe(true);
    expect(student.deltas.filter((d) => d.amount > 0)).toEqual([]);
  });
  it('empathy in the same turn can open the door to the deepest fear', async () => {
    const s = session();
    s.data.trust.trust = 40;
    const { patient } = await s.studentTurn('That sounds really hard. Is anything worrying you about it?');
    expect(patient.text).toContain('opens the bakery');
  });
  it('the worrier persona starts trusting and volunteers', async () => {
    const s = session('worrier');
    expect(s.data.trust.trust).toBe(70);
    await s.studentTurn('What brings you in today?');
    expect(s.data.reveals.some((r) => r.via === 'volunteered')).toBe(true);
  });
  it('the deterministic leak check flags deeper levels said too early', () => {
    const r = deterministicCheck(frank, 'Honestly, a pack a day since I was seventeen.', { smoking: 1 }, 3, 1000);
    expect(r.flags.map((f) => f.type)).toContain('leak');
    const ok = deterministicCheck(frank, 'Honestly, a pack a day since I was seventeen.', { smoking: 2 }, 3, 1000);
    expect(ok.flags).toEqual([]);
  });
  it('flags character breaks and patient jargon', () => {
    const r = deterministicCheck(frank, 'As an AI language model, I think it is angina.', {}, 3, 1000);
    expect(r.flags.map((f) => f.type).sort()).toEqual(['character_break', 'patient_jargon']);
  });
  it('builds a report and a structured history', async () => {
    const s = session();
    await s.studentTurn('What brings you in today?');
    await s.studentTurn('Any dyspnoea?');
    s.end();
    const rep = buildReport(s.case, s.data, s.persona.label, s.persona.trustShift);
    expect(rep.redFlagsMissed.map((r) => r.factId)).toContain('at_rest');
    expect(rep.notes.some((n) => n.title === 'Medical words')).toBe(true);
    const h = buildHistory(s.case, s.data);
    expect(h.sections[0]!.items[0]!.status).toBe('elicited');
  });
  it('a first question cannot open two levels just because the model called it specific', () => {
    const s = session();
    expect(s.recall({ topic: 'smoking', specificity: 'specific', question: 'Do you smoke at all?' }).say).toEqual(['The odd one.']);
    const s2 = session();
    expect(s2.recall({ topic: 'smoking', specificity: 'general', question: 'How many cigarettes do you smoke a day?' }).say).toHaveLength(2);
  });
  it('an ended session can be resumed where it stopped, with its levels and trust', async () => {
    const s = session();
    await s.studentTurn('Do you smoke?');
    s.end();
    const restored = new (s.constructor as typeof import('../src/engine/session').Session)(
      { id: 't', case: s.case, persona: reg.personas.get('downplayer')!, llm: new MockProvider(), mode: 'text', clock: () => (clock += 1000) },
      JSON.parse(JSON.stringify(s.toJSON())),
    );
    restored.resume();
    expect(restored.data.status).toBe('active');
    const { patient } = await restored.studentTurn('How many a day?');
    expect(patient.text).toContain('pack a day');
    const times = restored.data.turns.map((t) => t.t);
    expect([...times].sort((a, b) => a - b)).toEqual(times);
  });
  it('voice recall respects the same rules', () => {
    const s = session();
    expect(s.recall({ topic: 'worry', specificity: 'general', question: 'Anything worrying you?' }).status).toBe('not_yet');
    expect(s.recall({ topic: 'smoking', specificity: 'general', question: 'Do you smoke?' }).say).toEqual(['The odd one.']);
    expect(s.recall({ topic: 'smoking', specificity: 'general', question: 'Do you smoke?' }).status).toBe('vague');
    expect(s.recall({ topic: 'smoking', specificity: 'specific', question: 'How many a day?' }).status).toBe('new');
    expect(s.recall({ topic: 'other', specificity: 'general', question: 'Diabetes?' }).status).toBe('not_in_story');
  });
});
