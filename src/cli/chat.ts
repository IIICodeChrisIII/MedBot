import 'dotenv/config';
import readline from 'node:readline/promises';
import { stdin, stdout, argv } from 'node:process';
import { DEFAULT_PRESET_ID, loadRegistry, newSession } from '../engine/registry';
import { providerFromEnv } from '../engine/llm';
import { buildReport } from '../engine/feedback';
import { buildHistory } from '../engine/history';
import { EMOTION_TEXT } from '../engine/trust';

/**
 * Text chat in the terminal:  npm run chat -- --case daniel [--persona worrier] [--mock] [--debug]
 * Commands: /end (report), /board, /history, /interrupt <text>, /quit
 */

function arg(name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
}
const flag = (name: string) => argv.includes(`--${name}`);

const reg = loadRegistry();
if (reg.problems.length) console.warn('Case problems:\n  ' + reg.problems.join('\n  '));
const llm = await providerFromEnv(process.env, flag('mock'));
const caseId = arg('case') ?? (reg.cases.has(DEFAULT_PRESET_ID) ? DEFAULT_PRESET_ID : 'frank');
const s = newSession(reg, { id: `cli-${Date.now()}`, caseId, personaId: arg('persona'), llm, mode: 'text' });
const debug = flag('debug');
const dim = (t: string) => `\x1b[2m${t}\x1b[0m`;
const teal = (t: string) => `\x1b[36m${t}\x1b[0m`;

console.log(dim(`provider: ${llm.kind} (${llm.model}) · case ${caseId} · persona ${s.persona.id} · trust ${s.data.trust.trust}`));
console.log(dim('commands: /end  /board  /history  /interrupt <text>  /quit\n'));
console.log(teal(`${s.case.profile.name.split(' ')[0]}: ${s.case.openingLine}`));

const rl = readline.createInterface({ input: stdin, terminal: stdin.isTTY ?? false });
const prompt = () => stdout.write('\nYou: ');
prompt();
// A line iterator works both interactively and with piped input (npm run chat < questions.txt).
for await (const raw of rl) {
  const line = raw.trim();
  if (!stdin.isTTY) console.log(line);
  if (!line) {
    prompt();
    continue;
  }
  if (line === '/quit') break;
  if (line === '/board') {
    const b = s.snapshot();
    for (const r of b.rows) console.log(`depth ${r.depth}: ${r.chips.map((c) => (c.state === 'hidden' ? '· · ·' : `[${c.label}]`)).join(' ')}`);
    console.log(dim(`trust ${b.trust} · ${b.emotionLabel} · flags ${b.flags.length} · ledger ${b.ledger.map((e) => `${e.key}=${e.value}`).join(', ')}`));
    prompt();
    continue;
  }
  if (line === '/history') {
    console.log(JSON.stringify(buildHistory(s.case, s.data), null, 2));
    prompt();
    continue;
  }
  if (line === '/end') {
    s.end();
    const rep = buildReport(s.case, s.data, s.persona.label, s.persona.trustShift);
    console.log(`\nFound ${rep.counts.factsFound}, partial ${rep.counts.factsPartial}, missed ${rep.counts.factsMissed} of ${rep.counts.factsTotal}. Open ${rep.counts.openQuestions} / closed ${rep.counts.closedQuestions}.`);
    for (const n of rep.notes) console.log(`${n.kind === 'bad' ? '!' : n.kind === 'good' ? '+' : '?'} ${n.title}: ${n.text}`);
    break;
  }
  const interruption = line.startsWith('/interrupt ');
  const text = interruption ? line.slice('/interrupt '.length) : line;
  const { student, patient, ledger } = await s.studentTurn(text, { interruption });
  console.log(teal(`${s.case.profile.name.split(' ')[0]}: ${patient.text}`));
  const deltas = student.deltas.map((d) => `${d.reason} ${d.amount >= 0 ? '+' : ''}${d.amount}`).join(', ');
  console.log(dim(`trust ${student.trustBefore} → ${student.trustAfter} (${deltas || 'no change'}) · ${EMOTION_TEXT[student.emotion].label} · ${patient.latencyMs} ms${patient.revealed.length ? ` · revealed ${patient.revealed.map((r) => `${r.factId}:${r.level}`).join(', ')}` : ''}`));
  if (debug) console.log(dim(`asked ${JSON.stringify(student.asked)} · ${student.decisions.map((d) => `${d.factId}:${d.outcome}`).join(', ')} · gate ${student.gateSource}`));
  await ledger;
  const fresh = s.data.flags.filter((f) => f.turn === patient.index);
  for (const f of fresh) console.log(`\x1b[31m  ledger: ${f.type} ${f.text}\x1b[0m`);
  prompt();
}
rl.close();
console.log(dim(`\ncost so far: $${(s.data.usage.costUsd).toFixed(4)} in ${s.data.usage.calls} calls`));
