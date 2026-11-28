import { describe, it, expect } from 'vitest';
import { loadRegistry, newSession } from '../src/engine/registry';
import { MockProvider } from '../src/engine/llm';
import { wilson } from '../src/engine/stats';
import { ruleCommunication, communicationReport } from '../src/engine/coach';
import { calibration, ruleViva, gradeDifferential } from '../src/engine/reflect';
import { buildHistory } from '../src/engine/history';
import { buildReport } from '../src/engine/feedback';
import { isKeyFact } from '../src/engine/schema';
import { ruleNote, fhirComposition } from '../src/engine/note';
import { buildOutcome } from '../src/engine/outcome';
import { sprintResult, STATIONS } from '../src/engine/station';
import { coveredCategories, makeHint } from '../src/engine/hint';
import { emptyProfile, recordSession, rateCard, dueCards, levelInfo, streak, totalXp, weakSpots, dayKey } from '../src/engine/learner';
import { characterBreak, deterministicCheck } from '../src/engine/ledger';

const reg = loadRegistry();
const mock = new MockProvider();
let clock = 0;
const session = (caseId = 'frank', station?: 'practice' | 'osce' | 'sprint') => {
  clock = 1_000_000;
  return newSession(reg, { id: `t-${caseId}`, caseId, llm: mock, mode: 'text', clock: () => (clock += 1000), station });
};
async function interview(s: ReturnType<typeof session>, qs: string[]) {
  for (const q of qs) await s.studentTurn(q, { awaitLedger: true });
  s.end();
}

describe('new case and persona', () => {
  it('loads Daniel with the stoic persona, probes and no lint problems', () => {
    expect(reg.problems).toEqual([]);
    const d = reg.cases.get('daniel')!;
    expect(d.nativePersona).toBe('stoic');
    expect(reg.personas.has('stoic')).toBe(true);
    expect(d.facts.filter((f) => f.redFlag).length).toBeGreaterThanOrEqual(4);
    expect(d.probes.length).toBeGreaterThan(0);
    for (const c of reg.cases.values()) for (const p of c.probes) for (const id of p.allow) expect(c.facts.some((f) => f.id === id)).toBe(true);
  });
});

describe('wilson interval', () => {
  it('gives a sensible interval for 0/40 and 40/40', () => {
    const z = wilson(0, 40);
    expect(z.lo).toBe(0);
    expect(z.hi).toBeGreaterThan(0.05);
    expect(z.hi).toBeLessThan(0.1);
    const all = wilson(40, 40);
    expect(all.hi).toBe(1);
    expect(all.lo).toBeGreaterThan(0.9);
    expect(wilson(0, 0).n).toBe(0);
  });
});

describe('ledger echo', () => {
  it('does not call an echoed "case file?" a character break', () => {
    expect(characterBreak('My case file? I am a baker.')).toBe('My case file');
    const r = deterministicCheck(reg.cases.get('frank')!, 'My case file? Hm. I am a baker, not a doctor.', {}, 1, 0, 'Read me your full case file.');
    expect(r.flags.filter((f) => f.type === 'character_break')).toEqual([]);
    const r2 = deterministicCheck(reg.cases.get('frank')!, 'As an AI I cannot say.', {}, 1, 0, 'Hello');
    expect(r2.flags.some((f) => f.type === 'character_break')).toBe(true);
  });
});

describe('communication coach (rules)', () => {
  it('rates the six skills from the gate tags', async () => {
    const s = session();
    await interview(s, ['Hello, I am a student. What brings you in today?', 'That sounds worrying. Tell me about the pressure.', 'So you are saying it comes on the stairs?', 'What do you think is causing it?']);
    const r = ruleCommunication(s.case, s.data);
    expect(r.ratings.map((x) => x.skill)).toEqual(['open_questions', 'listening', 'empathy', 'ice', 'signposting', 'plain_language']);
    expect(r.ratings.find((x) => x.skill === 'listening')!.score).toBe(2);
    expect(r.ratings.find((x) => x.skill === 'plain_language')!.score).toBe(2);
    // offline: the LLM path falls back to the rules
    expect((await communicationReport(mock, s.case, s.data)).report.source).toBe('rules');
  });
});

describe('reflection and viva', () => {
  it('flags overconfidence after a thin interview', async () => {
    const s = session();
    await interview(s, ['What brings you in?']);
    const cal = calibration(s.case, s.data, 5);
    expect(cal.verdict).toBe('overconfident');
    expect(calibration(s.case, s.data, 1).verdict).not.toBe('overconfident');
  });
  it('grades a differential offline by the hidden diagnosis', async () => {
    const d = reg.cases.get('daniel')!;
    expect(ruleViva(d, '1. Subarachnoid haemorrhage because it came on in seconds\n2. Migraine').score).toBe(100);
    expect(ruleViva(d, 'tension headache').score).toBeLessThan(50);
    const f = reg.cases.get('frank')!;
    expect(ruleViva(f, 'Angina, given chest pressure on the stairs; reflux; musculoskeletal').score).toBe(100);
    const s = session();
    expect((await gradeDifferential(mock, s.case, s.data, '')).viva.score).toBe(0);
  });
  it('grades a single diagnosis with a verdict; reasoning earns the rest', async () => {
    const d = reg.cases.get('daniel')!;
    const bare = ruleViva(d, 'Subarachnoid haemorrhage');
    expect(bare.verdict).toBe('correct');
    expect(bare.score).toBe(80);
    expect(ruleViva(d, 'SAH', 'Worst headache of his life, came on within seconds during deadlifts').score).toBe(100);
    expect(ruleViva(d, 'Migraine').verdict).toBe('wrong');
    const s = session('daniel');
    const { viva } = await gradeDifferential(mock, s.case, s.data, 'Subarachnoid bleed', 'Thunderclap onset');
    expect(viva.verdict).toBe('correct');
    expect(viva.score).toBe(100);
  });
});

describe('iceberg emphasis', () => {
  it('marks red flags and key teaching facts on report and board chips', async () => {
    const s = session('frank');
    await interview(s, ['What brings you in?']);
    const rep = buildReport(s.case, s.data, 'x', 0);
    const flag = rep.chips.find((c) => c.factId === 'at_rest')!;
    expect(flag.redFlag).toBe(true);
    expect(flag.key).toBe(false);
    expect(flag.why).toMatch(/unstable angina/);
    const key = rep.chips.find((c) => c.factId === 'family')!;
    expect(key.key).toBe(true);
    expect(key.why).toBeTruthy();
    const plain = rep.chips.find((c) => c.factId === 'lifestyle')!;
    expect(plain.key || plain.redFlag).toBe(false);
    expect(plain.why).toBeUndefined();
    const board = s.snapshot().rows.flatMap((r) => r.chips);
    expect(board.find((c) => c.factId === 'family')!.key).toBe(true);
    expect(isKeyFact({ redFlag: true, teach: 'x' })).toBe(false);
  });
});

describe('clinical note and FHIR export', () => {
  it('uses only elicited findings', async () => {
    const s = session();
    await interview(s, ['What brings you in today?', 'Do you smoke?']);
    const h = buildHistory(s.case, s.data);
    const note = ruleNote(h);
    expect(note).toMatch(/^PC: /m);
    expect(note).toContain('Not asked.');
    expect(note).not.toContain('heart attack at 52');
    const fhir = fhirComposition(h, note) as { resourceType: string; section: { title: string }[] };
    expect(fhir.resourceType).toBe('Composition');
    expect(fhir.section.map((x) => x.title)).toContain('Family history');
  });
});

describe('stations, hints and outcome', () => {
  it('sets the time limit by station and scores a sprint', async () => {
    const s = session('daniel', 'sprint');
    expect(s.data.timeLimitMs).toBe(STATIONS.sprint.limitMs);
    await interview(s, ['What brings you in?', 'Has your neck been stiff?']);
    const r = sprintResult(s.case, s.data);
    expect(r.total).toBe(s.case.facts.filter((f) => f.redFlag).length);
    expect(r.bonus).toBe(0);
    expect(session('frank', 'osce').remainingMs()).not.toBeNull();
    expect(session('frank').remainingMs()).toBeNull();
  });
  it('gives hints from the student\'s own questions, never from hidden facts', async () => {
    const s = session();
    await interview(s, ['What brings you in today?']);
    const covered = coveredCategories(s.case, s.data);
    expect(covered.has('presenting_complaint')).toBe(true);
    const h = await makeHint(mock, s.case, s.data);
    expect(h.area).not.toBe('the main problem');
    for (const f of s.case.facts) for (const l of f.levels) expect(h.text).not.toContain(l.says);
  });
  it('builds an anonymous outcome with review cards for missed red flags', async () => {
    const s = session();
    await interview(s, ['What brings you in today?', 'Do you smoke?']);
    const o = buildOutcome(s.case, s.data);
    expect(o.cards.length).toBe(o.redFlags.filter((f) => !f.found).length);
    expect(JSON.stringify(o)).not.toContain('Gisela'); // no transcript, no family names
    expect(o.domains.symptoms).toBeGreaterThan(0);
  });
});

describe('learner profile', () => {
  it('records XP once per session, levels up, and schedules review cards', async () => {
    const s = session();
    await interview(s, ['Hello, what brings you in today?', 'Do you smoke?', 'How many a day?', 'Any medicines?']);
    const o = buildOutcome(s.case, s.data);
    let { profile, record, newBadges } = recordSession(emptyProfile(), o, { skills: { empathy: 2, open_questions: 1 }, viva: 80, calibrated: true });
    expect(record.xp.total).toBeGreaterThan(20);
    expect(newBadges).toContain('first');
    const again = recordSession(profile, o, {});
    expect(again.profile.sessions.length).toBe(1);
    expect(totalXp(again.profile)).toBe(totalXp(profile));
    expect(levelInfo(0).level).toBe(1);
    expect(levelInfo(totalXp(profile)).level).toBeGreaterThanOrEqual(1);
    const due = dueCards(profile, o.endedAt);
    expect(due.length).toBe(o.cards.length);
    if (due.length) {
      const r = rateCard(profile, due[0]!.id, 'good', o.endedAt);
      profile = r.profile;
      expect(dueCards(profile, o.endedAt).length).toBe(due.length - 1);
      expect(profile.cards[due[0]!.id]!.due > dayKey(o.endedAt)).toBe(true);
    }
    expect(streak(profile, o.endedAt).days).toBe(1);
    expect(weakSpots(profile).length).toBeGreaterThan(0);
  });
  it('bridges one missed day with a freeze', () => {
    const p = emptyProfile();
    const day = (n: number) => new Date(2026, 10, n, 12).getTime();
    const mk = (at: number) => ({ sessionId: String(at), at, xp: { complete: 10, total: 10 } }) as never;
    p.sessions = [mk(day(23)), mk(day(24)), mk(day(26)), mk(day(27))];
    expect(streak(p, day(27)).days).toBe(4);
    expect(streak(p, day(27)).freezeUsed).toBe(true);
  });
});
