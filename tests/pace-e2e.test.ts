import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { syllableCount } from '../src/engine/delivery';
import { VoiceClient } from '../src/web/voice';

/**
 * The pace remark end to end, everything except the audio: the real browser voice client talks to the real API
 * server (offline LLM), with speaking times from the calibrated test questions (harness/pace-audio.ts measured calm
 * 4.6, rushed 6.4 and 7.2 syllables a second). Sequence as in the manual check: q1 calm, q3 fast, q2 fast (arms the
 * remark), then one more fast question, whose answer must open with the persona's own "rushed" line.
 */

process.env.FRANK_MOCK = '1';
delete process.env.OPENAI_API_KEY;
// Keep sessions in memory: a test interview in sessions/ would show up as "Replay last" on the demo laptop.
process.env.VERCEL = '1';
delete process.env.KV_REST_API_URL;
delete process.env.UPSTASH_REDIS_REST_URL;

const Q1 = "Hello Mr Huber, I'm a medical student. Could you tell me in your own words what brings you in today?";
const Q2 = 'Okay so when exactly did this pressure in your chest start and what were you doing when you first noticed it and does it go anywhere else?';
const Q3 = 'Right and do you get it when you are resting or only when you are carrying things and have you had anything like this ever before in your life?';
const Q5 = 'And do you take any tablets at the moment and do you have any allergies and does anyone in your family have heart problems at all?';
const msAt = (text: string, syllablesPerSecond: number) => Math.round((syllableCount(text) / syllablesPerSecond) * 1000);

let srv: Server;
let base = '';
beforeAll(async () => {
  const { createApi } = await import('../src/server/api');
  const app = express();
  app.use(express.json());
  app.use('/api', (await createApi()).router);
  srv = app.listen(0);
  base = `http://localhost:${(srv.address() as AddressInfo).port}`;
});
afterAll(() => srv?.close());

describe('pace remark, browser and server together', () => {
  it('arms after rushing and opens the next fast answer with the persona line', async () => {
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => realFetch(url.startsWith('/') ? base + url : url, init));
    try {
      const start = await (await realFetch(`${base}/api/sessions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ presetId: 'frank', mode: 'voice', mock: true }) })).json();
      const id = start.id as string;
      const logs: string[] = [];
      const client = new VoiceClient(id, { pushToTalk: false, eagerness: 'low', mic: 'headset' }, { status: () => undefined, items: () => undefined, latency: () => undefined, speaking: () => undefined, level: () => undefined, log: (l: string) => logs.push(l) });
      const c = client as any;
      const sent: any[] = [];
      c.send = (e: unknown) => sent.push(e);
      const ev = (e: Record<string, unknown>) => c.onEvent(e) as Promise<void>;
      const waitFor = async (ok: () => boolean) => {
        for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 20));
      };
      let n = 0;
      /** One spoken question, then the patient's answer (so the next question has a pause before it). */
      const ask = async (text: string, speechMs: number) => {
        const sid = `u${++n}`;
        const posted = logs.length;
        await ev({ type: 'input_audio_buffer.speech_started', item_id: sid });
        c.utter.start = performance.now() - speechMs;
        c.lastVoiceAt = performance.now();
        await ev({ type: 'input_audio_buffer.speech_stopped', item_id: sid });
        await ev({ type: 'input_audio_buffer.committed', item_id: sid, previous_item_id: null });
        const before = sent.length;
        await ev({ type: 'conversation.item.input_audio_transcription.completed', item_id: sid, transcript: text });
        await waitFor(() => logs.slice(posted).some((l) => l.startsWith('your pace')));
        return sent.slice(before);
      };

      await ask(Q1, msAt(Q1, 4.6));
      await ask(Q3, msAt(Q3, 6.4));
      const armedAt = await ask(Q2, msAt(Q2, 7.2));
      // Armed: the server now leaves the next answer to the browser.
      await waitFor(() => sent.some((e) => e.session?.audio?.input?.turn_detection?.create_response === false));
      expect(sent.some((e) => e.session?.audio?.input?.turn_detection?.create_response === false)).toBe(true);
      expect(armedAt.some((e) => typeof e.session?.instructions === 'string' && e.session.instructions.includes('Steady on'))).toBe(false);

      const after = await ask(Q5, msAt(Q5, 6.6));
      const remark = after.findIndex((e) => typeof e.session?.instructions === 'string' && e.session.instructions.includes('"Steady on. One thing at a time."'));
      const create = after.findIndex((e) => e.type === 'response.create');
      expect(remark).toBeGreaterThanOrEqual(0);
      expect(create).toBeGreaterThan(remark);
      expect(logs.some((l) => l.startsWith('the patient remarks on your pace'))).toBe(true);

      // What the server recorded (the /full view used in the manual check).
      const full = await (await realFetch(`${base}/api/sessions/${id}/full`)).json();
      const students = full.data.turns.filter((t: any) => t.role === 'student');
      expect(students.map((t: any) => t.delivery?.fast)).toEqual([false, true, true, true]);
      expect(students.map((t: any) => !!t.tags.rushed)).toEqual([false, false, true, true]);
      expect(students[2].deltas.some((d: any) => /pace|fast|rush/i.test(d.reason))).toBe(true);
      expect(full.data.paceNotes).toBe(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
