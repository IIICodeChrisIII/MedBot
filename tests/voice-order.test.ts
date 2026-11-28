import { afterEach, describe, expect, it, vi } from 'vitest';
import { VoiceClient, type LiveItem } from '../src/web/voice';
import { transcriptRows } from '../src/web/transcript';
import type { TurnView } from '../src/web/api';

/** Drives VoiceClient with realtime server events (no WebRTC) and records what it sends to our server. */
function setup() {
  const posts: { url: string; body: any }[] = [];
  let next = 0;
  vi.stubGlobal('fetch', async (url: string, init?: { body?: string }) => {
    const body = init?.body ? JSON.parse(init.body) : {};
    posts.push({ url, body });
    await new Promise((r) => setTimeout(r, 5));
    return new Response(JSON.stringify({ instructions: 'x', index: next++ }), { status: 200 });
  });
  let items: LiveItem[] = [];
  const client = new VoiceClient(
    's1',
    { pushToTalk: false, eagerness: 'low', mic: 'headset' },
    {
      status: () => undefined,
      items: (i) => (items = i),
      latency: () => undefined,
      speaking: () => undefined,
      level: () => undefined,
      log: () => undefined,
    },
  );
  const ev = (e: Record<string, unknown>) => (client as any).onEvent(e) as Promise<void>;
  // Long enough for two queued 5 ms posts on Windows, where timers fire in steps of about 15 ms.
  const settle = () => new Promise((r) => setTimeout(r, 150));
  const turnPosts = () =>
    posts.filter((p) => /voice\/(student|patient)$/.test(p.url)).map((p) => `${p.url.endsWith('student') ? 'S' : 'P'}:${p.body.text}${p.body.interrupted ? ' [cut]' : ''}`);
  return { client, ev, settle, turnPosts, items: () => items };
}

afterEach(() => vi.unstubAllGlobals());

describe('voice captions', () => {
  it('saves the student turn before the reply even when its transcript arrives late', async () => {
    const { ev, settle, turnPosts, items } = setup();
    await ev({ type: 'input_audio_buffer.committed', item_id: 'u1', previous_item_id: null });
    await ev({ type: 'response.output_item.added', response_id: 'r1', item: { id: 'a1', type: 'message', role: 'assistant' } });
    await ev({ type: 'output_audio_buffer.started', response_id: 'r1' });
    await ev({ type: 'response.output_audio_transcript.delta', item_id: 'a1', delta: 'Bit of pressure ' });
    expect(items().map((i) => `${i.role}:${i.text}`)).toEqual(['student:', 'patient:Bit of pressure ']);
    await ev({ type: 'response.output_audio_transcript.done', item_id: 'a1', transcript: 'Bit of pressure in the chest.' });
    await ev({ type: 'response.done', response: { status: 'completed', output: [{ id: 'a1', type: 'message', role: 'assistant' }] } });
    await settle();
    expect(turnPosts()).toEqual([]); // the student transcript is not in yet: nothing may be saved out of order
    await ev({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u1', transcript: 'What brings you in today?' });
    await ev({ type: 'output_audio_buffer.stopped', response_id: 'r1' });
    await settle();
    expect(turnPosts()).toEqual(['S:What brings you in today?', 'P:Bit of pressure in the chest.']);
    expect(items().map((i) => i.serverIndex)).toEqual([0, 1]);
  });

  it('drops a reply that was cancelled before any of it was heard', async () => {
    const { ev, settle, turnPosts, items } = setup();
    await ev({ type: 'conversation.item.added', previous_item_id: null, item: { id: 'u1', type: 'message', role: 'user', content: [{ type: 'input_audio' }] } });
    await ev({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u1', transcript: 'Let me think.' });
    await ev({ type: 'response.output_item.added', response_id: 'r1', item: { id: 'a1', type: 'message', role: 'assistant' } });
    await ev({ type: 'response.output_audio_transcript.delta', item_id: 'a1', delta: 'Take your time.' });
    await ev({ type: 'response.done', response: { status: 'cancelled', output: [{ id: 'a1', type: 'message', role: 'assistant', content: [{ transcript: 'Take your time.' }] }] } });
    await settle();
    expect(turnPosts()).toEqual(['S:Let me think.']);
    expect(items().map((i) => i.role)).toEqual(['student']);
  });

  it('keeps only roughly what was heard when the student talks over the patient', async () => {
    const { ev, settle, turnPosts } = setup();
    await ev({ type: 'response.output_item.added', response_id: 'r1', item: { id: 'a1', type: 'message', role: 'assistant' } });
    await ev({ type: 'output_audio_buffer.started', response_id: 'r1' });
    const long = 'About three weeks ago around when we started on the Christmas stollen and the ovens were going day and night';
    await ev({ type: 'response.output_audio_transcript.done', item_id: 'a1', transcript: long });
    await ev({ type: 'input_audio_buffer.speech_started' }); // barge-in right away
    await ev({ type: 'response.done', response: { status: 'cancelled', output: [{ id: 'a1', type: 'message', role: 'assistant' }] } });
    await ev({ type: 'input_audio_buffer.committed', item_id: 'u2', previous_item_id: 'a1' });
    await ev({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u2', transcript: 'Sorry, go on.' });
    await settle();
    const [p, s] = turnPosts();
    // Cut off at once: only the first word or two were heard.
    expect(p).toMatch(/^P:About.*… \[cut\]$/);
    expect(p!.split(' ').length).toBeLessThan(long.split(' ').length);
    expect(s).toBe('S:Sorry, go on.');
  });

  it('typed questions keep their place and are not doubled by the server echo', async () => {
    const { client, ev, settle, turnPosts, items } = setup();
    await client.sendText('Do you smoke?');
    const id = items()[0]!.id;
    await ev({ type: 'conversation.item.added', previous_item_id: null, item: { id, type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Do you smoke?' }] } });
    await settle();
    expect(items()).toHaveLength(1);
    expect(turnPosts()).toEqual(['S:Do you smoke?']);
  });
});

describe('transcript rows', () => {
  const turn = (index: number, role: 'student' | 'patient', text: string): TurnView => ({ index, role, text, t: index * 1000 });
  it('shows a live caption until its saved copy arrives, never both', () => {
    const live: LiveItem[] = [
      { id: 'u1', role: 'student', text: 'Do you smoke?', final: true, serverIndex: 3 },
      { id: 'a1', role: 'patient', text: 'The odd one.', final: true },
    ];
    const before = transcriptRows([turn(0, 'patient', 'Hi'), turn(1, 'student', 'Hello'), turn(2, 'patient', 'Hm')], live, 1);
    expect(before.map((r) => r.text)).toEqual(['Hi', 'Hello', 'Hm', 'Do you smoke?', 'The odd one.']);
    // Saved copies arrive (the patient one before the client learned its index): no duplicates.
    const saved = [turn(0, 'patient', 'Hi'), turn(1, 'student', 'Hello'), turn(2, 'patient', 'Hm'), turn(3, 'student', 'Do you smoke?'), turn(4, 'patient', 'The odd one.')];
    expect(transcriptRows(saved, live, 1).map((r) => r.key)).toEqual(['t0', 't1', 't2', 't3', 't4']);
  });
});
