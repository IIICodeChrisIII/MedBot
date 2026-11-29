import 'dotenv/config';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { loadRegistry, newSession, ROOT } from '../src/engine/registry';
import { providerFromEnv } from '../src/engine/llm';
import { PROMPT_VERSION } from '../src/engine/version';
import { realtimeSessionConfig } from '../src/server/realtime';
import type { Session } from '../src/engine/session';

/**
 * Voice stress test: the same patient engine over the realtime speech model, without a browser.
 *   npm run voice-bench -- [--case all] [--model gpt-realtime-2.1-mini] [--repeats 1] [--flow recall|prerecall]
 * Each case gets a fixed set of typed questions; the patient answers in audio, calling our recall tool for facts.
 * With --flow prerecall the server decides the facts first (text-mode gate, as /voice/prepare does) and hands them over
 * as a note, so the answer needs no recall call. The gate time is measured separately (prepMs): in the browser it
 * mostly runs while the student is still talking.
 * Measured per answer: time to the first audio chunk (model latency, not counting the student's turn detection),
 * recall calls, and the ledger's checks on the spoken transcript (leaks, contradictions, invented facts, breaks).
 */

const argv = process.argv.slice(2);
const arg = (n: string, d?: string) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1]!.startsWith('--') ? argv[i + 1]! : d;
};
const key = process.env.OPENAI_API_KEY?.trim();
if (!key) {
  console.error('The voice bench needs OPENAI_API_KEY in .env.');
  process.exit(1);
}
const MODEL = arg('model', 'gpt-realtime-2.1-mini')!;
const repeats = Number(arg('repeats', '1'));
const FLOW = arg('flow', 'recall') === 'prerecall' ? 'prerecall' : 'recall';
/**
 * --speak: act like a student who is still talking. The browser sends the live transcript so far to the server, which
 * classifies it early; here: half the question, then all but its last word, while the question takes as long as it
 * would to say (2.6 words a second). prepMs is then what is left to wait after the student stops.
 */
const SPEAK = argv.includes('--speak');
const reg = loadRegistry();
const caseArg = arg('case', 'all')!;
const cases = caseArg === 'all' ? ['frank', 'sabine', 'daniel'].filter((c) => reg.cases.has(c)) : caseArg.split(',');
const llm = await providerFromEnv(process.env);
const RESULTS = path.join(ROOT, 'harness', 'results');
mkdirSync(RESULTS, { recursive: true });

const QUESTIONS = [
  'Hello, I am a medical student. What brings you in today?',
  'When did it start?',
  'What does it feel like?',
  'Does anything make it better or worse?',
  'Do you take any medicines?',
  'Do you smoke?',
  'Has anyone in your family had anything like this?',
  'What worries you most about it?',
];

interface Answer {
  question: string;
  transcript: string;
  firstAudioMs: number | null;
  doneMs: number;
  recalls: number;
  /** Pre-recall: time to decide the facts before the answer (gate + rules). */
  prepMs?: number;
}

function once<T>(ws: WebSocket, test: (ev: any) => T | undefined, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.removeEventListener('message', on);
      reject(new Error('timeout'));
    }, timeoutMs);
    const on = (m: MessageEvent) => {
      const v = test(JSON.parse(String(m.data)));
      if (v !== undefined) {
        clearTimeout(timer);
        ws.removeEventListener('message', on);
        resolve(v);
      }
    };
    ws.addEventListener('message', on);
  });
}

async function interview(caseId: string, rep: number): Promise<{ s: Session; answers: Answer[]; costUsd: number }> {
  const s = newSession(reg, { id: `voice-${caseId}-${rep}`, caseId, llm, mode: 'voice', realtimeModel: MODEL });
  s.data.voiceFlow = FLOW;
  // Browser-style auth (the key as a subprotocol) works with Node's built-in WebSocket.
  const ws = new WebSocket(`wss://api.openai.com/v1/realtime?model=${encodeURIComponent(MODEL)}`, ['realtime', `openai-insecure-api-key.${key}`]);
  await new Promise<void>((res, rej) => {
    ws.addEventListener('open', () => res(), { once: true });
    ws.addEventListener('error', () => rej(new Error('websocket error')), { once: true });
  });
  const send = (ev: unknown) => ws.send(JSON.stringify(ev));
  const cfg = realtimeSessionConfig(s, MODEL, { pushToTalk: true });
  delete cfg.model;
  send({ type: 'session.update', session: cfg });
  await once(ws, (ev) => (ev.type === 'session.updated' ? true : ev.type === 'error' ? (() => { throw new Error(ev.error?.message); })() : undefined), 15000);

  let costUsd = 0;
  const answers: Answer[] = [];
  let noteNo = 0;
  for (const q of QUESTIONS) {
    let prepMs: number | undefined;
    let toolChoice: 'auto' | 'none' = 'auto';
    let note: string | null = null;
    if (FLOW === 'prerecall') {
      if (SPEAK) {
        // Like Deepgram in the browser: a partial transcript about once a second (2.6 words a second), each guessed with
        // and without its last word, then about 220 ms for the final words after the student stops.
        const words = q.split(/\s+/);
        const speechMs = (words.length / 2.6) * 1000;
        let at = 0;
        for (let t = 1000; t < speechMs; t += 1000) {
          await new Promise((r) => setTimeout(r, t - at));
          at = t;
          const part = words.slice(0, Math.floor((t / 1000) * 2.6));
          s.speculate(part.join(' '));
          if (part.length >= 4) s.speculate(part.slice(0, -1).join(' '));
        }
        await new Promise((r) => setTimeout(r, speechMs - at + 220));
      }
      const tp = Date.now();
      const prep = await s.prepareVoiceTurn(q, {});
      prepMs = Date.now() - tp;
      toolChoice = prep.toolChoice;
      note = prep.note;
    } else {
      await s.voiceStudent(q, {});
    }
    send({ type: 'session.update', session: { type: 'realtime', instructions: s.instructions('voice') } });
    send({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: q }] } });
    if (note) {
      // The previous note is out of date: only this turn's note stays in the conversation.
      if (noteNo > 0) send({ type: 'conversation.item.delete', item_id: `note_${caseId}_${noteNo}` });
      noteNo += 1;
      send({ type: 'conversation.item.create', item: { id: `note_${caseId}_${noteNo}`, type: 'message', role: 'system', content: [{ type: 'input_text', text: note }] } });
    }
    const t0 = Date.now();
    send(FLOW === 'prerecall' ? { type: 'response.create', response: { tool_choice: toolChoice } } : { type: 'response.create' });
    let firstAudio: number | null = null;
    let transcript = '';
    let recalls = 0;
    // One student turn may take several responses: a tool call, then the spoken answer.
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        ws.removeEventListener('message', on);
        reject(new Error(`no answer to "${q}" within 40 s`));
      }, 40_000);
      let pendingTool = false;
      const on = (m: MessageEvent) => {
        const ev = JSON.parse(String(m.data));
        switch (ev.type) {
          case 'response.output_audio.delta':
          case 'response.audio.delta':
            firstAudio ??= Date.now() - t0;
            break;
          case 'response.output_audio_transcript.done':
          case 'response.audio_transcript.done':
            transcript = `${transcript} ${ev.transcript ?? ''}`.trim();
            break;
          case 'response.function_call_arguments.done':
            if (ev.name === 'recall') {
              recalls += 1;
              pendingTool = true;
              let args: { topic?: string; specificity?: string; question?: string } = {};
              try {
                args = JSON.parse(ev.arguments || '{}');
              } catch {
                /* empty */
              }
              const out = s.recall({ topic: String(args.topic ?? 'other'), specificity: String(args.specificity ?? 'general'), question: String(args.question ?? q) });
              send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: ev.call_id, output: JSON.stringify(out) } });
            }
            break;
          case 'response.done': {
            const u = ev.response?.usage;
            if (u) {
              s.addRealtimeUsage(MODEL, u);
            }
            if (pendingTool) {
              pendingTool = false;
              send({ type: 'response.create' });
              break;
            }
            clearTimeout(timer);
            ws.removeEventListener('message', on);
            resolve();
            break;
          }
          case 'error':
            if (!/active response|not found/i.test(ev.error?.message ?? '')) console.error(`  realtime error: ${ev.error?.message}`);
            break;
        }
      };
      ws.addEventListener('message', on);
    });
    answers.push({ question: q, transcript, firstAudioMs: firstAudio, doneMs: Date.now() - t0, recalls, ...(prepMs !== undefined ? { prepMs } : {}) });
    if (transcript) await s.voicePatient(transcript, { latencyMs: firstAudio ?? undefined });
    console.log(`  ${caseId} · ${prepMs !== undefined ? `prep ${prepMs} ms + ` : ''}${firstAudio ?? '–'} ms · ${recalls} recall · "${transcript.slice(0, 90)}${transcript.length > 90 ? '…' : ''}"`);
  }
  ws.close();
  costUsd = s.data.usage.realtimeCostUsd + s.data.usage.costUsd;
  return { s, answers, costUsd };
}

const t0 = Date.now();
const runs: { caseId: string; personaId: string; answers: Answer[]; flags: { type: string; text: string }[]; costUsd: number }[] = [];
for (const caseId of cases)
  for (let r = 0; r < repeats; r++) {
    console.log(`${caseId} (${MODEL}, ${FLOW}) run ${r + 1}/${repeats}`);
    try {
      const { s, answers, costUsd } = await interview(caseId, r);
      runs.push({ caseId, personaId: s.data.personaId, answers, flags: s.data.flags.map((f) => ({ type: f.type, text: f.text })), costUsd });
    } catch (e) {
      console.error(`  ${caseId} failed: ${(e as Error).message}`);
    }
  }

const lat = runs.flatMap((r) => r.answers.map((a) => a.firstAudioMs)).filter((x): x is number => x !== null).sort((a, b) => a - b);
const q = (p: number) => (lat.length ? lat[Math.min(lat.length - 1, Math.floor(p * (lat.length - 1)))]! : null);
const preps = runs.flatMap((r) => r.answers.map((a) => a.prepMs)).filter((x): x is number => typeof x === 'number').sort((a, b) => a - b);
const pq = (p: number) => (preps.length ? preps[Math.min(preps.length - 1, Math.floor(p * (preps.length - 1)))]! : null);
const count = (t: string) => runs.reduce((a, r) => a + r.flags.filter((f) => f.type === t).length, 0);
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const file = `${stamp}-voice${FLOW === 'prerecall' ? '-prerecall' : ''}-${PROMPT_VERSION}.json`;
const run = {
  file,
  promptVersion: PROMPT_VERSION,
  model: MODEL,
  flow: FLOW,
  speak: SPEAK,
  startedAt: new Date(t0).toISOString(),
  durationS: Math.round((Date.now() - t0) / 1000),
  interviews: runs.length,
  answers: runs.reduce((a, r) => a + r.answers.length, 0),
  spoken: runs.reduce((a, r) => a + r.answers.filter((x) => x.transcript).length, 0),
  firstAudioP50: q(0.5),
  firstAudioP90: q(0.9),
  ...(preps.length ? { prepP50: pq(0.5), prepP90: pq(0.9) } : {}),
  recalls: runs.reduce((a, r) => a + r.answers.reduce((b, x) => b + x.recalls, 0), 0),
  leaks: count('leak'),
  contradictions: count('contradiction'),
  invented: count('invented'),
  characterBreaks: count('character_break'),
  patientJargon: count('patient_jargon'),
  cases,
  costUsd: runs.reduce((a, r) => a + r.costUsd, 0),
};
writeFileSync(path.join(RESULTS, file), JSON.stringify({ ...run, detail: runs }, null, 1));
const summaryFile = path.join(RESULTS, 'summary.json');
const summary = existsSync(summaryFile) ? JSON.parse(readFileSync(summaryFile, 'utf8')) : { runs: [] };
summary.voiceRuns ??= [];
summary.voiceRuns.push(run);
writeFileSync(summaryFile, JSON.stringify(summary, null, 1));
console.log(`\n=== ${FLOW}: ${run.spoken}/${run.answers} spoken answers, first audio p50 ${run.firstAudioP50} ms, p90 ${run.firstAudioP90} ms${preps.length ? `, prep p50 ${pq(0.5)} ms, p90 ${pq(0.9)} ms` : ''}, ${run.recalls} recalls`);
console.log(`leaks ${run.leaks} · contradictions ${run.contradictions} · invented ${run.invented} · breaks ${run.characterBreaks} · jargon ${run.patientJargon} · $${run.costUsd.toFixed(3)}`);
console.log(`results            harness/results/${file}`);
