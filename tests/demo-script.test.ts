import { describe, it, expect } from 'vitest';
import { loadRegistry, newSession, PRESETS } from '../src/engine/registry';
import { MockProvider } from '../src/engine/llm';
import { buildReport } from '../src/engine/feedback';
import { ruleViva } from '../src/engine/reflect';
import { CASE_VOICES } from '../src/server/realtime';
import { avatarFor } from '../src/server/avatar';

/**
 * The pitch demo: six questions that surface all four red flags of the thunderclap-headache cases and the family
 * history in two steps (first "died suddenly", then the brain bleed). Daniel (stoic) and Lena (worrier) share the
 * illness and the script; only the life story and the personality differ. If this fails, the live demo breaks.
 */
const reg = loadRegistry();
const script = (name: string, relative: string) => [
  `Hi ${name}, I'm Chris, one of the doctors. What were you doing when the headache started?`,
  'How quickly did it reach full strength, seconds or minutes?',
  "That sounds frightening. Is this the worst headache you've ever had?",
  'Any stiffness in your neck?',
  'Has anyone in your family had serious health problems?',
  `What happened to your ${relative}?`,
];

async function run(caseId: string, qs: string[]) {
  let clock = 1_000_000;
  const s = newSession(reg, { id: `demo-${caseId}`, caseId, llm: new MockProvider(), mode: 'text', clock: () => (clock += 1000) });
  const familyAfter: number[] = [];
  for (const q of qs) {
    await s.studentTurn(q, { awaitLedger: true });
    familyAfter.push(s.toJSON().levels.family ?? 0);
  }
  s.end();
  return { s, d: s.toJSON(), familyAfter };
}

describe('pitch demo script', () => {
  for (const [caseId, name, relative, dx] of [
    ['daniel', 'Daniel', 'aunt', 'aunt died of a brain bleed'],
    ['lena', 'Lena', 'dad', 'father died of a brain bleed'],
  ] as const) {
    it(`${name}: six questions find every red flag in full and the family history in two steps`, async () => {
      const { s, d, familyAfter } = await run(caseId, script(name, relative));
      for (const f of s.case.facts.filter((x) => x.redFlag)) expect(d.levels[f.id] ?? 0, f.id).toBe(f.levels.length);
      expect(familyAfter[3]).toBe(0);
      expect(familyAfter[4]).toBe(1);
      expect(familyAfter[5]).toBe(2);
      expect(buildReport(s.case, d, name, 0).counts.empathy).toBeGreaterThanOrEqual(1);
      const viva = ruleViva(s.case, 'Subarachnoid haemorrhage', `Thunderclap headache on exertion, worst ever, stiff neck, ${dx}.`);
      expect(viva.verdict).toBe('correct');
      expect(viva.score).toBe(100);
    });
  }

  it('Lena is the same illness as Daniel with her own life, personality, voice and face', () => {
    const daniel = reg.cases.get('daniel')!;
    const lena = reg.cases.get('lena')!;
    expect(reg.problems).toEqual([]);
    expect(lena.nativePersona).toBe('worrier');
    expect(lena.specialty).toBe(daniel.specialty);
    expect(lena.facts.filter((f) => f.redFlag).map((f) => f.id).sort()).toEqual(daniel.facts.filter((f) => f.redFlag).map((f) => f.id).sort());
    expect(lena.hiddenDiagnosis).toMatch(/subarachnoid haemorrhage/i);
    expect(lena.profile.name).not.toBe(daniel.profile.name);
    expect(PRESETS.some((p) => p.id === 'lena' && p.personaId === 'worrier')).toBe(true);
    expect(CASE_VOICES.lena).toBeDefined();
    expect(Object.entries(CASE_VOICES).filter(([id, v]) => id !== 'lena' && v === CASE_VOICES.lena)).toEqual([]);
    expect(avatarFor('lena', 'female', 34)).not.toBe(avatarFor('daniel', 'male', 41));
  });
});
