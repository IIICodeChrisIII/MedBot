import 'dotenv/config';
import { mkdirSync } from "node:fs";
// Test audio for the pace check (fake microphone): npx tsx harness/pace-audio.ts, writes src/web/public/test-audio/*.wav (git-ignored).
import { writeFileSync } from 'node:fs';

/** Test audio for the pace check: student questions read aloud by the realtime model (a fake microphone). */
mkdirSync("src/web/public/test-audio", { recursive: true });
const key = process.env.OPENAI_API_KEY!.trim();
const MODEL = 'gpt-realtime-2.1-mini';
const LINES: { file: string; speed: number; style: string; text: string }[] = [
  { file: 'q1-calm', speed: 0.95, style: 'calm, unhurried, friendly', text: "Hello Mr Huber, I'm a medical student. Could you tell me in your own words what brings you in today?" },
  { file: 'q2-fast', speed: 1.5, style: 'very fast and rushed, no pauses at all, like someone in a big hurry', text: 'Okay so when exactly did this pressure in your chest start and what were you doing when you first noticed it and does it go anywhere else?' },
  { file: 'q3-fast', speed: 1.5, style: 'very fast and rushed, no pauses at all, like someone in a big hurry', text: 'Right and do you get it when you are resting or only when you are carrying things and have you had anything like this ever before in your life?' },
  { file: 'q4-fillers', speed: 1.0, style: 'hesitant, with audible um and uh', text: 'Um, okay. Uh, do you, um, smoke at all, or, uh, did you ever smoke?' },
];

const ws = new WebSocket(`wss://api.openai.com/v1/realtime?model=${MODEL}`, ['realtime', `openai-insecure-api-key.${key}`]);
await new Promise<void>((res, rej) => {
  ws.addEventListener('open', () => res(), { once: true });
  ws.addEventListener('error', () => rej(new Error('websocket error')), { once: true });
});
const send = (ev: unknown) => ws.send(JSON.stringify(ev));
const next = (type: string) =>
  new Promise<any>((resolve, reject) => {
    const on = (m: MessageEvent) => {
      const ev = JSON.parse(String(m.data));
      if (ev.type === 'error') {
        ws.removeEventListener('message', on);
        reject(new Error(ev.error?.message));
      } else if (ev.type === type) {
        ws.removeEventListener('message', on);
        resolve(ev);
      }
    };
    ws.addEventListener('message', on);
  });

function wav(pcm: Buffer, rate = 24000): Buffer {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

for (const l of LINES) {
  send({
    type: 'session.update',
    session: {
      type: 'realtime',
      output_modalities: ['audio'],
      instructions: `You are a text-to-speech reader playing a young medical student. Read the user's message aloud exactly, word for word, and say nothing else. Delivery: ${l.style}.`,
      audio: { output: { voice: 'ash', speed: l.speed } },
    },
  });
  await next('session.updated');
  send({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: l.text }] } });
  const chunks: Buffer[] = [];
  const onAudio = (m: MessageEvent) => {
    const ev = JSON.parse(String(m.data));
    if (ev.type === 'response.output_audio.delta') chunks.push(Buffer.from(ev.delta, 'base64'));
  };
  ws.addEventListener('message', onAudio);
  send({ type: 'response.create' });
  const done = await next('response.done');
  ws.removeEventListener('message', onAudio);
  const pcm = Buffer.concat(chunks);
  const said = (done.response?.output?.[0]?.content ?? []).map((c: any) => c.transcript ?? '').join(' ');
  writeFileSync(`src/web/public/test-audio/${l.file}.wav`, wav(pcm));
  const secs = pcm.length / 48000;
  const words = l.text.split(/\s+/).length;
  console.log(`${l.file}: ${secs.toFixed(1)} s, ${words} words, ${Math.round(words / (secs / 60))} wpm incl. edges | said: ${said.slice(0, 90)}`);
}
ws.close();
