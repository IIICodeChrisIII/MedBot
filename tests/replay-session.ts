import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { loadRegistry, newSession } from '../src/engine/registry';
import { providerFromEnv } from '../src/engine/llm';
import type { SessionData } from '../src/engine/session';

/** Re-ask the student questions of a saved session on the current engine:  npx tsx tests/replay-session.ts sessions/<id>.json */
const old = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as SessionData;
const reg = loadRegistry();
const s = newSession(reg, { id: 'replay', caseId: old.caseId, personaId: old.personaId, llm: await providerFromEnv(), mode: 'text' });
const before = new Map<string, string>();
for (let i = 0; i < old.turns.length - 1; i++) {
  const t = old.turns[i]!;
  const next = old.turns[i + 1]!;
  if (t.role === 'student' && next.role === 'patient') before.set(t.text, next.text);
}
for (const t of old.turns) {
  if (t.role !== 'student') continue;
  const { patient } = await s.studentTurn(t.text, { awaitLedger: true });
  console.log(`\nS: ${t.text}\n  before: ${before.get(t.text) ?? '-'}\n  now:    ${patient.text}`);
}
console.log(`\nflags: ${JSON.stringify(s.data.flags.map((f) => `${f.type}: ${f.text}`))}`);
