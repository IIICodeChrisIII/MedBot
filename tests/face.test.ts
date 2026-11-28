import { afterEach, describe, expect, it, vi } from 'vitest';
import { VoiceClient } from '../src/web/voice';
import type { AvatarSink } from '../src/web/face';
import { Chunker, PcmResampler, int16ToBytes, toInt16 } from '../src/web/pcm';
import { AVATARS, avatarFor, directorNotesFor, mintAnamToken } from '../src/server/avatar';

/** Drives VoiceClient with realtime server events and a fake face; records what is saved and what the face is told. */
function setup(cueFromServer: string | null = null) {
  const posts: { url: string; body: any }[] = [];
  let next = 0;
  vi.stubGlobal('fetch', async (url: string, init?: { body?: string }) => {
    const body = init?.body ? JSON.parse(init.body) : {};
    posts.push({ url, body });
    await new Promise((r) => setTimeout(r, 5));
    return new Response(JSON.stringify({ instructions: 'x', index: next++, avatarCue: cueFromServer }), { status: 200 });
  });
  const speaking: (string | null)[] = [];
  const latencies: number[] = [];
  const client = new VoiceClient(
    's1',
    { pushToTalk: false, eagerness: 'low', mic: 'headset' },
    { status: () => undefined, items: () => undefined, latency: (ms) => latencies.push(ms), speaking: (w) => speaking.push(w), level: () => undefined, log: () => undefined },
  );
  const calls: string[] = [];
  const sink: AvatarSink & { ready: boolean } = {
    ready: true,
    attachSource: () => calls.push('attach'),
    begin: () => calls.push('begin'),
    finish: () => calls.push('finish'),
    interrupt: () => calls.push('interrupt'),
    cue: (tag) => calls.push(`cue:${tag}`),
    close: () => calls.push('close'),
  };
  client.attachAvatar(sink);
  const sent: any[] = [];
  (client as any).send = (e: unknown) => sent.push(e);
  const ev = (e: Record<string, unknown>) => (client as any).onEvent(e) as Promise<void>;
  const faceSpeech = (on: boolean) => (client as any).onFaceSpeech(on);
  const settle = () => new Promise((r) => setTimeout(r, 150));
  const turnPosts = () =>
    posts.filter((p) => /voice\/(student|patient)$/.test(p.url)).map((p) => `${p.url.endsWith('student') ? 'S' : 'P'}:${p.body.text}${p.body.interrupted ? ' [cut]' : ''}`);
  return { client, sink, calls, sent, ev, faceSpeech, settle, turnPosts, speaking, latencies };
}

afterEach(() => vi.unstubAllGlobals());

async function askAndStartReply(t: ReturnType<typeof setup>, question: string) {
  await t.ev({ type: 'input_audio_buffer.committed', item_id: 'u1', previous_item_id: null });
  await t.ev({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u1', transcript: question });
  await t.ev({ type: 'response.output_item.added', response_id: 'r1', item: { id: 'a1', type: 'message', role: 'assistant' } });
  await t.ev({ type: 'output_audio_buffer.started', response_id: 'r1' });
}

describe('patient face', () => {
  it('sends the reply through the face and saves it only once the face has said it', async () => {
    const t = setup();
    await askAndStartReply(t, 'What brings you in?');
    expect(t.calls).toContain('begin');
    // The student hears nothing until the face speaks.
    expect(t.speaking).not.toContain('patient');
    t.faceSpeech(true);
    expect(t.speaking.at(-1)).toBe('patient');
    await t.ev({ type: 'response.output_audio_transcript.done', item_id: 'a1', transcript: 'Bit of pressure in the chest.' });
    await t.ev({ type: 'response.done', response: { status: 'completed', output: [{ id: 'a1', type: 'message', role: 'assistant' }] } });
    await t.ev({ type: 'output_audio_buffer.stopped', response_id: 'r1' });
    expect(t.calls).toContain('finish');
    await t.settle();
    expect(t.turnPosts()).toEqual(['S:What brings you in?']); // the face is still saying it
    t.faceSpeech(false);
    await t.settle();
    expect(t.turnPosts()).toEqual(['S:What brings you in?', 'P:Bit of pressure in the chest.']);
    expect(t.speaking.at(-1)).toBe(null);
  });

  it('talking over the face stops it and keeps only what was heard', async () => {
    const t = setup();
    await askAndStartReply(t, 'When did it start?');
    t.faceSpeech(true);
    const long = 'About three weeks ago around when we started on the Christmas stollen and the ovens were going day and night';
    await t.ev({ type: 'response.output_audio_transcript.done', item_id: 'a1', transcript: long });
    await t.ev({ type: 'response.done', response: { status: 'completed', output: [{ id: 'a1', type: 'message', role: 'assistant' }] } });
    // The server has sent everything, but the face is still talking when the student cuts in.
    await t.ev({ type: 'output_audio_buffer.stopped', response_id: 'r1' });
    await t.ev({ type: 'input_audio_buffer.speech_started' });
    expect(t.calls).toContain('interrupt');
    expect(t.sent.find((e) => e.type === 'conversation.item.truncate')?.item_id).toBe('a1');
    // Nothing left to clear on the server: it had already sent the reply.
    expect(t.sent.some((e) => e.type === 'output_audio_buffer.clear')).toBe(false);
    await t.ev({ type: 'input_audio_buffer.committed', item_id: 'u2', previous_item_id: 'a1' });
    await t.ev({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u2', transcript: 'Sorry, go on.' });
    await t.settle();
    const [, p, s] = t.turnPosts();
    expect(p).toMatch(/^P:About.*… \[cut\]$/);
    expect(s).toBe('S:Sorry, go on.');
  });

  it('plays the reply directly while the face is not ready', async () => {
    const t = setup();
    t.sink.ready = false;
    await askAndStartReply(t, 'Do you smoke?');
    expect(t.calls).not.toContain('begin');
    expect(t.speaking.at(-1)).toBe('patient');
  });

  it('passes the patient\'s mood from the server to the face', async () => {
    const t = setup('concerned');
    await t.ev({ type: 'input_audio_buffer.committed', item_id: 'u1', previous_item_id: null });
    await t.ev({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u1', transcript: 'It could be your heart.' });
    await t.settle();
    expect(t.calls).toContain('cue:concerned');
  });
});

describe('audio for the face', () => {
  it('resamples 48 kHz to 24 kHz the same way whatever the block size', () => {
    const n = 4800;
    const input = Float32Array.from({ length: n }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / 48000));
    const whole = new PcmResampler(24000).push(input, 48000);
    const r = new PcmResampler(24000);
    const parts: number[] = [];
    for (let i = 0; i < n; ) {
      const size = 1 + ((i * 7919) % 300);
      parts.push(...r.push(input.subarray(i, i + size), 48000));
      i += size;
    }
    expect(whole.length).toBe(n / 2);
    expect(parts).toEqual(Array.from(whole));
    expect(Math.max(...whole)).toBeLessThanOrEqual(0x7fff);
  });

  it('clips and encodes little-endian 16-bit samples', () => {
    expect(toInt16(2)).toBe(32767);
    expect(toInt16(-2)).toBe(-32768);
    expect(Array.from(int16ToBytes(Int16Array.from([1, -2])))).toEqual([1, 0, 0xfe, 0xff]);
  });

  it('hands out audio in chunks of at least the chunk size', () => {
    const c = new Chunker(4);
    expect(c.push(Int16Array.from([1, 2, 3]))).toEqual([]);
    expect(c.push(Int16Array.from([4, 5])).map((x) => Array.from(x))).toEqual([[1, 2, 3, 4, 5]]);
    c.push(Int16Array.from([6]));
    expect(Array.from(c.flush()!)).toEqual([6]);
    expect(c.flush()).toBeNull();
  });
});

describe('face server side', () => {
  it('gives each patient a face, and generated patients one by sex and age', () => {
    expect(avatarFor('lukas', 'male', 38)).toBe('ccf00c0e-7302-455b-ace2-057e0cf58127');
    expect(avatarFor('margot', 'female', 74)).toBe('f1135251-ff04-47c8-b4de-01dd2320513b');
    expect(avatarFor('daniel', 'male', 41)).toBe(AVATARS.cases.daniel);
    expect(avatarFor('daniel', 'male', 41)).not.toBe(AVATARS.cases.lukas);
    expect(avatarFor('frank', 'male', 61)).toBe(AVATARS.cases.frank);
    expect(avatarFor('made-up', 'female', 30)).toBe(AVATARS.female.young);
    expect(avatarFor('made-up', 'male', 75)).toBe(AVATARS.male.old);
    expect(avatarFor('made-up', 'other', 40)).toBeNull();
  });

  it('describes how the face should act from the persona dials', () => {
    const notes = directorNotesFor({ case: { profile: { age: 61 } } } as any, { anxiety: 2, talkativeness: 3, humour: 7, downplaying: 9 });
    expect(notes.customStylePrompt).toMatch(/gruff/);
    expect(notes.expressivity).toBeGreaterThanOrEqual(0.2);
    expect(notes.expressivity).toBeLessThanOrEqual(0.8);
    expect(directorNotesFor({ case: { profile: { age: 57 } } } as any, { anxiety: 9, talkativeness: 6, humour: 1 }).customStylePrompt).toMatch(/worried/);
  });

  it('drops an optional token field the API rejects and keeps the face', async () => {
    const bodies: any[] = [];
    const fake = (async (_url: string, init?: { body?: string }) => {
      const body = JSON.parse(init!.body!);
      bodies.push(body);
      if (body.personaConfig.directorNotes) return new Response(JSON.stringify({ message: 'directorNotes is not supported for this avatar' }), { status: 400 });
      return new Response(JSON.stringify({ sessionToken: 'tok' }), { status: 200 });
    }) as unknown as typeof fetch;
    const r = await mintAnamToken('key', { avatarId: 'a', directorNotes: { customStylePrompt: 'calm', expressivity: 0.3 } }, fake);
    expect(r.sessionToken).toBe('tok');
    expect(bodies).toHaveLength(2);
    expect(bodies[1].personaConfig).toEqual({ avatarId: 'a', enableAudioPassthrough: true });
  });

  it('reports other errors', async () => {
    const fake = (async () => new Response(JSON.stringify({ message: 'Invalid API key' }), { status: 401 })) as unknown as typeof fetch;
    await expect(mintAnamToken('bad', { avatarId: 'a' }, fake)).rejects.toThrow(/401.*Invalid API key/);
  });
});
