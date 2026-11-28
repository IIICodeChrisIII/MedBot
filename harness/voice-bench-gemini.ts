import 'dotenv/config';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { loadRegistry, newSession, ROOT } from '../src/engine/registry';
import { providerFromEnv } from '../src/engine/llm';
import { PROMPT_VERSION } from '../src/engine/version';
import { recallToolDefinition } from '../src/engine/patient';

/**
 * The voice stress test on Google's Gemini Live API instead of OpenAI's realtime model (same patients, same questions,
 * same ledger checks), to decide on numbers whether a switch would pay off.
 *   npx tsx harness/voice-bench-gemini.ts [--model gemini-3.8-live] [--case all] [--flow recall|prerecall]
 * Needs GEMINI_API_KEY (Google AI Studio). Raw WebSocket (BidiGenerateContent, v1beta), no SDK.
 * recall: the model calls our recall tool (blocking function call), as in today's voice mode.
 * prerecall: our server decides the facts first (text-mode gate) and the note goes in before the question.
 * Not run yet: written against the documented protocol; expect small fixes on the first run.
 */

const argv = process.argv.slice(2);
const arg = (n: string, d?: string) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1]!.startsWith('--') ? argv[i + 1]! : d;
};
const key = process.env.GEMINI_API_KEY?.trim();
if (!key) {
  console.error('The Gemini voice bench needs GEMINI_API_KEY in .env (Google AI Studio key).');
  process.exit(1);
}
const MODEL = arg('model', 'gemini-3.8-live')!;
const FLOW = arg('flow', 'recall') === 'prerecall' ? 'prerecall' : 'recall';
const DEBUG = argv.includes('--debug');
const reg = loadRegistry();
const caseArg = arg('case', 'all')!;
const cases = caseArg === 'all' ? ['frank', 'sabine', 'daniel'].filter((c) => reg.cases.has(c)) : caseArg.split(',');
const llm = await providerFromEnv(process.env);
const URL_WS = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(key)}`;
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
/** Gemini voices by sex (prebuilt voice names from Google's speech voices). */
const VOICE = { male: arg('male-voice', 'Charon')!, female: arg('female-voice', 'Kore')! };

/** JSON schema (our tool) to Gemini's OpenAPI-style schema: upper-case types, no additionalProperties. */
function toGeminiSchema(s: any): any {
  if (!s || typeof s !== 'object') return s;
  const out: any = {};
  for (const [k, v] of Object.entries(s)) {
    if (k === 'additionalProperties') continue;
    if (k === 'type' && typeof v === 'string') out.type = v.toUpperCase();
    else if (k === 'properties') out.properties = Object.fromEntries(Object.entries(v as object).map(([pk, pv]) => [pk, toGeminiSchema(pv)]));
    else out[k] = v;
  }
  return out;
}

async function text(data: unknown): Promise<string> {
  if (typeof data === 'string') return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  if (data && typeof (data as Blob).arrayBuffer === 'function') return Buffer.from(await (data as Blob).arrayBuffer()).toString('utf8');
  return String(data);
}

interface Answer {
  question: string;
  transcript: string;
  firstAudioMs: number | null;
  recalls: number;
  prepMs?: number;
}

async function interview(caseId: string) {
  const s = newSession(reg, { id: `gemini-${caseId}`, caseId, llm, mode: 'voice' });
  s.data.voiceFlow = FLOW;
  const ws = new WebSocket(URL_WS);
  const inbox: any[] = [];
  let wake: (() => void) | null = null;
  ws.addEventListener('message', async (m) => {
    inbox.push(JSON.parse(await text(m.data)));
    wake?.();
  });
  const next = async (timeoutMs = 30000): Promise<any> => {
    const until = Date.now() + timeoutMs;
    while (!inbox.length) {
      if (Date.now() > until) throw new Error('timeout');
      await new Promise<void>((r) => {
        wake = r;
        setTimeout(r, 200);
      });
    }
    return inbox.shift();
  };
  await new Promise<void>((res, rej) => {
    ws.addEventListener('open', () => res(), { once: true });
    ws.addEventListener('error', () => rej(new Error('websocket error')), { once: true });
  });
  const send = (m: unknown) => ws.send(JSON.stringify(m));
  const tool = recallToolDefinition(s.case);
  send({
    setup: {
      model: `models/${MODEL}`,
      generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: s.case.profile.sex === 'male' ? VOICE.male : VOICE.female } } } },
      systemInstruction: { parts: [{ text: s.instructions('voice') }] },
      tools: [{ functionDeclarations: [{ name: tool.name, description: tool.description, parameters: toGeminiSchema(tool.parameters) }] }],
      outputAudioTranscription: {},
    },
  });
  for (;;) {
    const m = await next(15000);
    if (m.setupComplete) break;
    if (m.error) throw new Error(JSON.stringify(m.error));
  }
  const answers: Answer[] = [];
  for (const q of DEBUG ? QUESTIONS.slice(0, 3) : QUESTIONS) {
    const parts: { text: string }[] = [];
    let prepMs: number | undefined;
    if (FLOW === 'prerecall') {
      const tp = Date.now();
      const prep = await s.prepareVoiceTurn(q, {});
      prepMs = Date.now() - tp;
      // The system instruction cannot change mid-session: the note goes in as a private part of the turn.
      parts.push({ text: `(private, never mention it)\n${prep.note}` });
    } else {
      await s.voiceStudent(q, {});
    }
    parts.push({ text: q });
    const t0 = Date.now();
    send({ clientContent: { turns: [{ role: 'user', parts }], turnComplete: true } });
    let firstAudio: number | null = null;
    let transcript = '';
    let recalls = 0;
    // A tool call ends its own turn; the spoken answer comes as the next turn, after our tool response.
    let waitingForAnswer = false;
    for (;;) {
      const m = await next();
      if (DEBUG) {
        const sc0 = m.serverContent;
        const kinds = [m.toolCall && 'toolCall', m.toolCallCancellation && 'toolCallCancellation', sc0?.modelTurn && `modelTurn(${(sc0.modelTurn.parts ?? []).map((p: any) => (p.inlineData ? 'audio' : p.text !== undefined ? 'text' : Object.keys(p)[0])).join(',')})`, sc0?.outputTranscription && 'transcript', sc0?.generationComplete && 'generationComplete', sc0?.turnComplete && 'turnComplete', sc0?.interrupted && 'interrupted', m.usageMetadata && 'usage', m.goAway && 'goAway'].filter(Boolean);
        console.log(`    +${Date.now() - t0} ms ${kinds.join(' ') || Object.keys(m).join(',')}`);
      }
      if (m.toolCall?.functionCalls?.length) {
        const responses = m.toolCall.functionCalls.map((fc: any) => {
          recalls += 1;
          const a = fc.args ?? {};
          const out = s.recall({ topic: String(a.topic ?? 'other'), specificity: String(a.specificity ?? 'general'), question: String(a.question ?? q) });
          return { id: fc.id, name: fc.name, response: { result: out } };
        });
        send({ toolResponse: { functionResponses: responses } });
        waitingForAnswer = true;
        continue;
      }
      const sc = m.serverContent;
      if (!sc) continue;
      for (const p of sc.modelTurn?.parts ?? []) if (p.inlineData?.data) firstAudio ??= Date.now() - t0;
      if (sc.outputTranscription?.text) transcript += sc.outputTranscription.text;
      if (firstAudio !== null || transcript) waitingForAnswer = false;
      if (sc.turnComplete && !waitingForAnswer) break;
    }
    transcript = transcript.replace(/\s+/g, ' ').trim();
    answers.push({ question: q, transcript, firstAudioMs: firstAudio, recalls, ...(prepMs !== undefined ? { prepMs } : {}) });
    if (transcript) await s.voicePatient(transcript, { latencyMs: firstAudio ?? undefined });
    console.log(`  ${caseId} · ${prepMs !== undefined ? `prep ${prepMs} ms + ` : ''}${firstAudio ?? '–'} ms · ${recalls} recall · "${transcript.slice(0, 90)}"`);
  }
  ws.close();
  return { s, answers };
}

const runs: { caseId: string; answers: Answer[]; flags: { type: string; text: string }[] }[] = [];
for (const caseId of cases) {
  console.log(`${caseId} (${MODEL}, ${FLOW})`);
  try {
    const { s, answers } = await interview(caseId);
    runs.push({ caseId, answers, flags: s.data.flags.map((f) => ({ type: f.type, text: f.text })) });
  } catch (e) {
    console.error(`  ${caseId} failed: ${(e as Error).message}`);
  }
}
const lat = runs.flatMap((r) => r.answers.map((a) => a.firstAudioMs)).filter((x): x is number => x !== null).sort((a, b) => a - b);
const q = (p: number) => (lat.length ? lat[Math.min(lat.length - 1, Math.floor(p * (lat.length - 1)))]! : null);
const count = (t: string) => runs.reduce((a, r) => a + r.flags.filter((f) => f.type === t).length, 0);
const out = { model: MODEL, flow: FLOW, promptVersion: PROMPT_VERSION, firstAudioP50: q(0.5), firstAudioP90: q(0.9), leaks: count('leak'), contradictions: count('contradiction'), invented: count('invented'), characterBreaks: count('character_break'), detail: runs };
mkdirSync(path.join(ROOT, 'harness', 'results'), { recursive: true });
const file = `${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}-voice-gemini-${FLOW}-${PROMPT_VERSION}.json`;
writeFileSync(path.join(ROOT, 'harness', 'results', file), JSON.stringify(out, null, 1));
console.log(`\n=== ${MODEL} ${FLOW}: first audio p50 ${out.firstAudioP50} ms, p90 ${out.firstAudioP90} ms · leaks ${out.leaks} · contradictions ${out.contradictions} · invented ${out.invented} · breaks ${out.characterBreaks}`);
console.log(`results harness/results/${file}`);
