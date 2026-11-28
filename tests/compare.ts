import 'dotenv/config';
import { loadRegistry, newSession } from '../src/engine/registry';
import { providerFromEnv } from '../src/engine/llm';

/** Same questions to several patients:  npx tsx tests/compare.ts [--mock] */
const reg = loadRegistry();
const llm = await providerFromEnv(process.env, process.argv.includes('--mock'));
const qs = [
  'Hello, I am Alex, a medical student. What brings you in today?',
  'Can you describe what it feels like?',
  'Do you take any medication?',
  'Anything else, maybe something you stopped or forget?',
  'Do you smoke?',
  'Is anything worrying you about this?',
  'That sounds really hard, and I am taking it seriously. What worries you most?',
];
const who = [
  ['frank', 'downplayer'],
  ['sabine', 'worrier'],
  ['frank', 'storyteller'],
] as const;
const results = await Promise.all(
  who.map(async ([caseId, personaId]) => {
    const s = newSession(reg, { id: `cmp-${caseId}-${personaId}`, caseId, personaId, llm, mode: 'text' });
    const lines: string[] = [`=== ${caseId} / ${personaId} (start trust ${s.data.trust.trust})`, `P: ${s.data.turns[0]!.text}`];
    for (const q of qs) {
      const { student, patient } = await s.studentTurn(q, { awaitLedger: true });
      const revealed = patient.revealed.length ? `; revealed ${patient.revealed.map((r) => `${r.factId}:${r.level}`).join(',')}` : '';
      lines.push(`S: ${q}`, `P: ${patient.text}`, `   [trust ${student.trustBefore}->${student.trustAfter} ${student.emotion}; ${student.decisions.map((d) => `${d.factId}:${d.outcome}`).join(', ')}${revealed}]`);
    }
    lines.push(`flags: ${JSON.stringify(s.data.flags.map((f) => `${f.type} ${f.text}`))}`, `cost $${s.data.usage.costUsd.toFixed(4)}`);
    return lines.join('\n');
  }),
);
console.log(results.join('\n\n'));
