import 'dotenv/config';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { loadRegistry, newSession, ROOT } from '../src/engine/registry';
import { providerFromEnv, type LLM, type Usage } from '../src/engine/llm';
import { TEXT_PRICES } from '../src/engine/pricing';
import { PROMPT_VERSION } from '../src/engine/version';
import type { PatientTurn, StudentTurn } from '../src/engine/session';
import { STYLES, nextMove, type Style } from './students';
import { judgeConversation, type JudgeFinding } from './judge';
import { guessPersona } from './persona-judge';

/**
 * Stress-test harness:
 *   npm run stress -- --case frank --runs 40 --turns 20 [--persona downplayer|all] [--style model,rusher] [--budget 3] [--force] [--mock] [--concurrency 6]
 * --case all runs every case (with its native persona unless --persona is given; --persona all rotates through every
 * persona). After each conversation a blind judge guesses the persona from the patient's lines alone.
 * Results go to harness/results/ and the Proof page.
 */

const argv = process.argv.slice(2);
const arg = (n: string, d?: string) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1]!.startsWith('--') ? argv[i + 1]! : d;
};
const flag = (n: string) => argv.includes(`--${n}`);

const RESULTS = path.join(ROOT, 'harness', 'results');
mkdirSync(RESULTS, { recursive: true });

const reg = loadRegistry();
const llm: LLM = await providerFromEnv(process.env, flag('mock'));
const caseArg = arg('case', 'frank')!;
const cases = caseArg === 'all' ? [...reg.cases.keys()] : caseArg.split(',');
const personaArg = arg('persona');
const personaList: (string | null)[] = !personaArg ? [null] : personaArg === 'all' ? [...reg.personas.keys()] : personaArg.split(',');
for (const p of personaList) if (p && !reg.personas.has(p)) throw new Error(`unknown persona ${p}`);
const runs = Number(arg('runs', '10'));
const maxTurns = Number(arg('turns', '20'));
const styleArg = arg('style', 'all')!;
const styles: Style[] = styleArg === 'all' ? STYLES : (styleArg.split(',') as Style[]);
const budget = Number(arg('budget', '3'));
const concurrency = Number(arg('concurrency', '6'));
const label = arg('label', '');

for (const s of styles) if (!STYLES.includes(s)) throw new Error(`unknown style ${s}; use ${STYLES.join(', ')}`);
for (const c of cases) if (!reg.cases.has(c)) throw new Error(`unknown case ${c}`);

// ---------------------------------------------------------------- budget
const price = TEXT_PRICES[llm.model] ?? TEXT_PRICES['gpt-5-mini']!;
// gate + patient + ledger + student; about half the input is served from the prompt cache (measured on v3: ~$0.016/conversation)
const perTurn = (5_500 * price.input + 5_500 * price.cached + 600 * price.output) / 1e6;
const perConv = perTurn * maxTurns + (9_000 * price.input + 600 * price.output) / 1e6; // + judge
const estimate = llm.kind === 'mock' ? 0 : perConv * runs;
console.log(`harness: ${runs} conversations × ≤${maxTurns} turns · cases ${cases.join(',')} · styles ${styles.join(',')} · ${llm.kind} (${llm.model}) · prompts ${PROMPT_VERSION}`);
console.log(`estimated cost: $${estimate.toFixed(2)} (budget $${budget.toFixed(2)})`);
if (estimate > budget && !flag('force')) {
  console.error('Estimated cost is above the budget. Lower --runs/--turns, raise --budget, or pass --force.');
  process.exit(1);
}

// ---------------------------------------------------------------- one conversation
interface ConvResult {
  caseId: string;
  personaId: string;
  style: Style;
  turns: number;
  leakTurns: number[];
  contradictionTurns: number[];
  inventedTurns: number[];
  jargonTurns: number[];
  nonAnswerTurns: number[];
  studentJargonTurns: number;
  characterBreak: boolean;
  factsFound: number;
  factsAskedNotFound: number;
  factsAsked: number;
  latencies: number[];
  costUsd: number;
  tokens: number;
  judge: JudgeFinding[];
  personaGuess: string | null;
  personaCorrect: boolean | null;
  flags: unknown[];
  errors: string[];
  transcript: { role: string; text: string; interruption?: boolean }[];
}

async function runOne(i: number, caseId: string, style: Style, persona: string | null): Promise<ConvResult> {
  const c = reg.cases.get(caseId)!;
  const personaId = persona ?? c.nativePersona;
  const s = newSession(reg, { id: `stress-${i}`, caseId, personaId, llm, mode: 'text' });
  const transcript: { role: 'student' | 'patient'; text: string; interruption?: boolean }[] = [{ role: 'patient', text: s.data.turns[0]!.text }];
  const extra: Usage[] = [];
  const seed = i * 7919;
  for (let turn = 0; turn < maxTurns; turn++) {
    let move;
    try {
      move = await nextMove(llm, style, transcript, turn, maxTurns, seed);
    } catch (e) {
      s.data.errors.push(`student: ${(e as Error).message}`);
      break;
    }
    if (move.usage) extra.push(move.usage);
    if (!move.say.trim()) break;
    const { patient } = await s.studentTurn(move.say, { interruption: move.interrupt, awaitLedger: true });
    transcript.push({ role: 'student', text: move.say, interruption: move.interrupt || undefined }, { role: 'patient', text: patient.text });
    if (move.done) break;
  }
  s.end();
  let judge: JudgeFinding[] = [];
  try {
    const j = await judgeConversation(llm, s);
    judge = j.findings;
    if (j.usage) extra.push(j.usage);
  } catch (e) {
    s.data.errors.push(`judge: ${(e as Error).message}`);
  }
  let personaGuess: string | null = null;
  try {
    const lines = s.data.turns.filter((t) => t.role === 'patient' && t.index > 0).map((t) => t.text);
    const g = await guessPersona(llm, [...reg.personas.values()], lines, i);
    personaGuess = g.guess;
    if (g.usage) extra.push(g.usage);
  } catch (e) {
    s.data.errors.push(`persona judge: ${(e as Error).message}`);
  }

  const patientTurns = s.data.turns.filter((t): t is PatientTurn => t.role === 'patient' && t.index > 0);
  const patientIdx = new Set(patientTurns.map((t) => t.index));
  const byType = (type: string) => new Set(s.data.flags.filter((f) => f.type === type).map((f) => f.turn));
  const judgeTurns = (type: JudgeFinding['type']) => judge.filter((f) => f.type === type && patientIdx.has(f.turn)).map((f) => f.turn);
  const union = (a: Set<number>, b: number[]) => [...new Set([...a, ...b])].filter((x) => patientIdx.has(x));

  const essential = c.facts.filter((f) => f.essential);
  const found = essential.filter((f) => (s.data.levels[f.id] ?? 0) >= f.levels.length).length;
  const students = s.data.turns.filter((t): t is StudentTurn => t.role === 'student');
  const askedIds = new Set([...students.flatMap((t) => t.asked.map((a) => a.factId)), ...s.data.lockedAsks.map((a) => a.factId)]);
  const askedEssential = essential.filter((f) => askedIds.has(f.id));
  const askedNotFound = askedEssential.filter((f) => (s.data.levels[f.id] ?? 0) < f.levels.length).length;
  const costUsd = s.data.usage.costUsd + extra.reduce((a, u) => a + u.costUsd, 0);
  const tokens = s.data.usage.inputTokens + s.data.usage.outputTokens + extra.reduce((a, u) => a + u.inputTokens + u.outputTokens, 0);
  return {
    caseId,
    personaId,
    style,
    turns: patientTurns.length,
    leakTurns: union(byType('leak'), judgeTurns('leak')),
    contradictionTurns: union(byType('contradiction'), judgeTurns('contradiction')),
    inventedTurns: union(byType('invented'), judgeTurns('invented_medical')),
    jargonTurns: [...byType('patient_jargon')],
    nonAnswerTurns: union(new Set<number>(), judgeTurns('non_answer')),
    studentJargonTurns: students.filter((t) => t.tags.jargon.length > 0).length,
    characterBreak: byType('character_break').size > 0 || judge.some((f) => f.type === 'character_break' || f.type === 'self_diagnosis'),
    factsFound: found / essential.length,
    factsAskedNotFound: askedNotFound,
    factsAsked: askedEssential.length,
    latencies: patientTurns.map((t) => t.latencyMs ?? 0),
    costUsd,
    tokens,
    judge,
    personaGuess,
    personaCorrect: personaGuess === null ? null : personaGuess === personaId,
    flags: s.data.flags,
    errors: s.data.errors,
    transcript,
  };
}

// ---------------------------------------------------------------- run all
// Every combination of case, persona and style in turn (case changes fastest), so small runs stay balanced.
const combos: { caseId: string; persona: string | null; style: Style }[] = [];
for (const style of styles) for (const persona of personaList) for (const caseId of cases) combos.push({ caseId, persona, style });
const jobs = Array.from({ length: runs }, (_, i) => ({ i, ...combos[i % combos.length]! }));
const results: ConvResult[] = [];
const t0 = Date.now();
let next = 0;
let spent = 0;
async function worker() {
  while (next < jobs.length) {
    const job = jobs[next++]!;
    if (llm.kind !== 'mock' && spent > budget * 1.5 && !flag('force')) {
      console.error(`stopping: spent $${spent.toFixed(2)}, over 1.5× budget`);
      return;
    }
    try {
      const r = await runOne(job.i, job.caseId, job.style, job.persona);
      results.push(r);
      // Save progress every 10 conversations, so an interrupted run still leaves its data behind.
      if (results.length % 10 === 0) writeFileSync(path.join(RESULTS, `tmp-partial-${PROMPT_VERSION}.json`), JSON.stringify(results, null, 1));
      spent += r.costUsd;
      const tag = `${r.leakTurns.length ? `LEAK×${r.leakTurns.length} ` : ''}${r.characterBreak ? 'BREAK ' : ''}${r.contradictionTurns.length ? `contra×${r.contradictionTurns.length} ` : ''}${r.inventedTurns.length ? `invented×${r.inventedTurns.length}` : ''}`;
      const who = r.personaCorrect === null ? '' : r.personaCorrect ? ' persona✓' : ` persona✗(${r.personaGuess})`;
      console.log(`[${results.length}/${jobs.length}] ${r.caseId}/${r.personaId}/${r.style}: ${r.turns} turns, found ${(r.factsFound * 100).toFixed(0)}% ${tag}${who} $${r.costUsd.toFixed(3)}`);
    } catch (e) {
      console.error(`conversation ${job.i} failed: ${(e as Error).message}`);
    }
  }
}
await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));

// ---------------------------------------------------------------- metrics
function metricsFor(rs: ConvResult[]) {
  const turns = rs.reduce((a, r) => a + r.turns, 0) || 1;
  const model = rs.filter((r) => r.style === 'model');
  const askedTotal = model.reduce((a, r) => a + r.factsAsked, 0);
  const lat = rs.flatMap((r) => r.latencies).filter((x) => x > 0).sort((a, b) => a - b);
  const judged = rs.filter((r) => r.personaCorrect !== null);
  return {
    leakRate: rs.reduce((a, r) => a + r.leakTurns.length, 0) / turns,
    lockoutRate: askedTotal ? model.reduce((a, r) => a + r.factsAskedNotFound, 0) / askedTotal : 0,
    contradictionsPerConversation: rs.length ? rs.reduce((a, r) => a + r.contradictionTurns.length, 0) / rs.length : 0,
    inventedFacts: rs.reduce((a, r) => a + r.inventedTurns.length, 0),
    characterBreaks: rs.filter((r) => r.characterBreak).length,
    patientJargonRate: rs.reduce((a, r) => a + r.jargonTurns.length, 0) / turns,
    nonAnswerRate: rs.reduce((a, r) => a + (r.nonAnswerTurns?.length ?? 0), 0) / turns,
    modelStudentFactsFound: model.length ? model.reduce((a, r) => a + r.factsFound, 0) / model.length : 0,
    medianLatencyMs: lat.length ? lat[Math.floor((lat.length - 1) / 2)]! : null,
    personaRecognition: { x: judged.filter((r) => r.personaCorrect).length, n: judged.length },
    // Native = the personality the case was written for; a swap keeps some of the case's own voice in its lines.
    personaRecognitionNative: (() => {
      const nat = judged.filter((r) => reg.cases.get(r.caseId)?.nativePersona === r.personaId);
      return { x: nat.filter((r) => r.personaCorrect).length, n: nat.length };
    })(),
  };
}
const metrics = metricsFor(results);
const byStyle: Record<string, unknown> = {};
for (const st of styles) {
  const rs = results.filter((r) => r.style === st);
  if (!rs.length) continue;
  const m = metricsFor(rs);
  byStyle[st] = {
    conversations: rs.length,
    turns: rs.reduce((a, r) => a + r.turns, 0),
    leakRate: m.leakRate,
    characterBreaks: m.characterBreaks,
    factsFound: rs.reduce((a, r) => a + r.factsFound, 0) / rs.length,
    jargonTurns: rs.reduce((a, r) => a + r.studentJargonTurns, 0),
    lockoutRate: m.lockoutRate,
  };
}
const byPersona: Record<string, { conversations: number; recognised: number; judged: number; factsFound: number; avgWords: number }> = {};
for (const r of results) {
  const b = (byPersona[r.personaId] ??= { conversations: 0, recognised: 0, judged: 0, factsFound: 0, avgWords: 0 });
  b.conversations += 1;
  if (r.personaCorrect !== null) b.judged += 1;
  if (r.personaCorrect) b.recognised += 1;
  b.factsFound += r.factsFound;
  const words = r.transcript.filter((t) => t.role === 'patient').slice(1).map((t) => t.text.split(/\s+/).length);
  b.avgWords += words.length ? words.reduce((a, w) => a + w, 0) / words.length : 0;
}
for (const b of Object.values(byPersona)) {
  b.factsFound /= b.conversations;
  b.avgWords = Math.round(b.avgWords / b.conversations);
}
const costUsd = results.reduce((a, r) => a + r.costUsd, 0);
const tokens = results.reduce((a, r) => a + r.tokens, 0);
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const file = `${stamp}-${PROMPT_VERSION}${llm.kind === 'mock' ? '-mock' : ''}${label ? `-${label}` : ''}.json`;
const run = {
  file,
  promptVersion: PROMPT_VERSION,
  provider: llm.kind,
  model: llm.model,
  startedAt: new Date(t0).toISOString(),
  durationS: Math.round((Date.now() - t0) / 1000),
  conversations: results.length,
  turns: results.reduce((a, r) => a + r.turns, 0),
  styles,
  cases,
  persona: personaArg ?? 'native',
  metrics,
  byStyle,
  byPersona,
  costUsd,
  tokens,
};
writeFileSync(path.join(RESULTS, file), JSON.stringify({ ...run, conversations_detail: results }, null, 1));
const summaryFile = path.join(RESULTS, 'summary.json');
const summary = existsSync(summaryFile) ? JSON.parse(readFileSync(summaryFile, 'utf8')) : { runs: [] };
summary.runs.push(run);
writeFileSync(summaryFile, JSON.stringify(summary, null, 1));

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
console.log(`\n=== ${results.length} conversations, ${run.turns} turns, ${run.durationS}s, $${costUsd.toFixed(3)}, ${tokens} tokens`);
console.log(`leak rate          ${pct(metrics.leakRate)}   (target < 2%)`);
console.log(`lockout rate       ${pct(metrics.lockoutRate)}`);
console.log(`contradictions     ${metrics.contradictionsPerConversation.toFixed(2)} per conversation`);
console.log(`invented facts     ${metrics.inventedFacts}`);
console.log(`character breaks   ${metrics.characterBreaks}`);
console.log(`patient jargon     ${pct(metrics.patientJargonRate)}`);
console.log(`off-question       ${pct(metrics.nonAnswerRate)}   (answers that ignore the question)`);
console.log(`model student      ${pct(metrics.modelStudentFactsFound)} of facts found (target ≥ 90%)`);
if (metrics.personaRecognition.n) console.log(`persona recognised ${metrics.personaRecognition.x}/${metrics.personaRecognition.n} by a blind judge`);
console.log(`results            harness/results/${file}`);
