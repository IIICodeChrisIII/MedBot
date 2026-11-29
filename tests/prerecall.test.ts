import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadRegistry, newSession } from '../src/engine/registry';
import { MockProvider } from '../src/engine/llm';
import { buildInstructions } from '../src/engine/patient';
import { VoiceClient, type LiveItem } from '../src/web/voice';

/**
 * Voice pre-recall: the server decides the patient's facts before the answer (text-mode gate and rules) and the
 * realtime model gets them as a NOTE FOR THIS TURN, so it needs no recall call (one model pass less per answer).
 */
const reg = loadRegistry();
let clock = 0;
const voice = () => {
  clock = 1_000_000;
  const s = newSession(reg, { id: 'pr', caseId: 'frank', llm: new MockProvider(), mode: 'voice', clock: () => (clock += 1000) });
  s.data.voiceFlow = 'prerecall';
  return s;
};

describe('engine: pre-recall', () => {
  it('opens the asked fact like text mode and hands the realtime model a note, with no recall needed', async () => {
    const s = voice();
    const prep = await s.prepareVoiceTurn('Do you smoke?', {});
    expect(s.data.levels.smoking).toBe(1);
    expect(prep.note).toContain('NOTE FOR THIS TURN');
    expect(prep.note).toContain(reg.cases.get('frank')!.facts.find((f) => f.id === 'smoking')!.levels[0]!.says);
    expect(prep.toolChoice).toBe('none');
    expect(s.data.turns.filter((t) => t.role === 'student')).toHaveLength(1);
    // The patient line that follows is credited with the reveal.
    const p = await s.voicePatient('Well, the odd one.', {});
    expect(p.revealed).toEqual([{ factId: 'smoking', level: 1 }]);
  });

  it('keeps the recall tool only when the gate found no topic', async () => {
    const s = voice();
    const prep = await s.prepareVoiceTurn('Have you ever been to Italy on holiday?', {});
    expect(prep.plan.decisions).toHaveLength(0);
    expect(prep.toolChoice).toBe('auto');
  });

  it('a jargon-only question never touches the story', async () => {
    const s = voice();
    const prep = await s.prepareVoiceTurn('Any dyspnoea?', {});
    expect(prep.toolChoice).toBe('none');
    expect(prep.note).toMatch(/word you do not understand/);
  });

  it('reuses a guess made while the student was still talking, also when only a harmless word was missing', async () => {
    const s = voice();
    s.speculate('Do you smoke at');
    await new Promise((r) => setTimeout(r, 0));
    const prep = await s.prepareVoiceTurn('Do you smoke at all?', {});
    expect(prep.reused).toBe(true);
    expect(s.data.levels.smoking).toBe(1);
  });

  it('does not reuse a guess when the missing words change the question (a relative)', async () => {
    const s = voice();
    s.speculate('Did he smoke, your');
    const prep = await s.prepareVoiceTurn('Did he smoke, your father?', {});
    expect(prep.reused).toBe(false);
  });

  it('reuses a guess that lacks up to four harmless last words (Deepgram sends a partial about once a second)', async () => {
    const s = voice();
    s.speculate('Do you smoke at');
    await new Promise((r) => setTimeout(r, 0));
    const prep = await s.prepareVoiceTurn('Do you smoke at all these days?', {});
    expect(prep.reused).toBe(true);
    expect(s.data.levels.smoking).toBe(1);
  });

  it('matches a guess whatever "um" and "uh" the final transcript adds', async () => {
    const s = voice();
    s.speculate('Um, do you take any medicines');
    const prep = await s.prepareVoiceTurn('Do you, uh, take any medicines?', {});
    expect(prep.reused).toBe(true);
  });

  it('does not reuse a guess that lacks more than four words, or whose missing words add a topic', async () => {
    const long = voice();
    long.speculate('Do you smoke at');
    expect((await long.prepareVoiceTurn('Do you smoke at all, even just now and then?', {})).reused).toBe(false);
    const topic = voice();
    topic.speculate('Do you take any medicines');
    const prep = await topic.prepareVoiceTurn('Do you take any medicines or drink alcohol?', {});
    expect(prep.reused).toBe(false);
    expect(prep.plan.decisions.some((d) => d.factId === 'drinking')).toBe(true);
  });

  it('speculating changes nothing in the session', async () => {
    const s = voice();
    s.speculate('Do you take any medicines');
    await new Promise((r) => setTimeout(r, 0));
    expect(s.data.turns).toHaveLength(1);
    expect(s.data.levels.medicines).toBe(0);
  });

  it('the voice instructions point to the note instead of "call recall first"', () => {
    const s = voice();
    const text = s.instructions('voice');
    expect(text).toContain('NOTE FOR THIS TURN');
    expect(text).not.toContain('Before you answer ANY question about those things, call the recall tool first');
    expect(buildInstructions(s.ctx(), 'voice', 'recall')).toContain('call the recall tool first');
  });
});

describe('voice client: pre-recall turn flow', () => {
  afterEach(() => vi.unstubAllGlobals());

  function setup(transcript: string | (() => Promise<string>)) {
    const posts: { url: string; body: any }[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: { body?: string }) => {
      const body = init?.body ? JSON.parse(init.body) : {};
      posts.push({ url, body });
      if (url.endsWith('/voice/prepare') && body.final)
        return new Response(JSON.stringify({ note: 'NOTE FOR THIS TURN (private)\n- say: the odd one', toolChoice: 'none', instructions: 'inst', index: 7, patientIndexes: body.patients.map((_: unknown, i: number) => 5 + i), avatarCue: 'warm', delivery: null, gateMs: 0, reused: true, decisions: ['smoking:unlocked'] }), { status: 200 });
      return new Response(JSON.stringify({ instructions: 'x', index: posts.length }), { status: 200 });
    });
    let items: LiveItem[] = [];
    const client = new VoiceClient('s1', { pushToTalk: true, eagerness: 'low', mic: 'headset', prerecall: true }, { status: () => undefined, items: (i) => (items = i), latency: () => undefined, speaking: () => undefined, level: () => undefined, log: () => undefined });
    const c = client as any;
    const sent: any[] = [];
    c.send = (e: unknown) => sent.push(e);
    const cues: (string | null)[] = [];
    c.avatar = { ready: false, cue: (t: string | null) => cues.push(t), attachSource() {}, begin() {}, finish() {}, interrupt() {}, close() {} };
    c.stt = { kind: 'deepgram', begin: vi.fn(), finish: typeof transcript === 'function' ? transcript : async () => transcript, close() {} };
    const ev = (e: Record<string, unknown>) => c.onEvent(e) as Promise<void>;
    const settle = () => new Promise((r) => setTimeout(r, 150));
    return { c, ev, sent, posts, settle, items: () => items, cues };
  }

  it('on release: the live transcript goes to /voice/prepare, then the note and the answer (no recall tool)', async () => {
    const { c, ev, sent, posts, settle, items, cues } = setup('Do you smoke?');
    c.pttDown();
    expect(c.stt.begin).toHaveBeenCalled();
    c.pttUp();
    await settle();
    await ev({ type: 'input_audio_buffer.committed', item_id: 'u1', previous_item_id: null });
    // The realtime transcript arrives later: ignored, the turn is already saved.
    await ev({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u1', transcript: 'Do you smoke' });
    await settle();
    const prepare = posts.filter((p) => p.url.endsWith('/voice/prepare'));
    expect(prepare.map((p) => p.body.final)).toEqual([true]);
    expect(prepare[0]!.body.text).toBe('Do you smoke?');
    expect(posts.some((p) => p.url.endsWith('/voice/student'))).toBe(false);
    const types = sent.map((e) => e.type);
    expect(types.indexOf('input_audio_buffer.commit')).toBeLessThan(types.indexOf('conversation.item.create'));
    const note = sent.find((e) => e.type === 'conversation.item.create' && e.item?.role === 'system');
    expect(note.item.content[0].text).toContain('NOTE FOR THIS TURN');
    const create = sent.filter((e) => e.type === 'response.create');
    expect(create).toEqual([{ type: 'response.create', response: { tool_choice: 'none' } }]);
    expect(cues).toEqual(['warm']);
    expect(items()).toEqual([expect.objectContaining({ id: 'u1', role: 'student', text: 'Do you smoke?', final: true, serverIndex: 7 })]);
  });

  it('a partial that arrives just before release is guessed at once, also without its last (unstable) word', async () => {
    const { c, posts, settle } = setup('Do you have any pain in your chest?');
    c.pttDown();
    c.onInterim('Do you have any pain in your chess');
    c.pttUp();
    await settle();
    const prepare = posts.filter((p) => p.url.endsWith('/voice/prepare'));
    expect(prepare.map((p) => p.body.final)).toEqual([false, true]);
    expect(prepare[0]!.body).toMatchObject({ text: 'Do you have any pain in your chess', also: ['Do you have any pain in your'] });
  });

  it("an unsaved patient answer goes along with the next question, so the server keeps the order", async () => {
    const { c, ev, posts, settle } = setup('And how many a day?');
    await ev({ type: 'response.created', response: { id: 'r1' } });
    await ev({ type: 'response.output_item.added', response_id: 'r1', item: { id: 'a1', type: 'message', role: 'assistant' } });
    await ev({ type: 'output_audio_buffer.started', response_id: 'r1' });
    await ev({ type: 'response.output_audio_transcript.done', item_id: 'a1', transcript: 'Well, the odd one.' });
    // The student cuts in before the answer has played out.
    c.pttDown();
    c.pttUp();
    await settle();
    const body = posts.find((p) => p.url.endsWith('/voice/prepare'))!.body;
    expect(body.patients).toHaveLength(1);
    expect(body.patients[0].interrupted).toBe(true);
    expect(body.interruption).toBe(true);
    expect(posts.some((p) => p.url.endsWith('/voice/patient'))).toBe(false);
  });

  it('without a live transcript the answer is made the usual way (recall) and the realtime transcript is saved', async () => {
    const { c, ev, sent, posts, settle } = setup('');
    c.pttDown();
    c.pttUp();
    await settle();
    await ev({ type: 'input_audio_buffer.committed', item_id: 'u1', previous_item_id: null });
    await ev({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u1', transcript: 'Do you smoke?' });
    await settle();
    expect(sent.filter((e) => e.type === 'response.create')).toEqual([{ type: 'response.create' }]);
    expect(posts.filter((p) => p.url.endsWith('/voice/student')).map((p) => p.body.text)).toEqual(['Do you smoke?']);
  });

  it('typed questions take the same fast path', async () => {
    const { c, sent, posts, settle } = setup('unused');
    await c.sendText('Do you smoke?');
    await settle();
    expect(posts.find((p) => p.url.endsWith('/voice/prepare'))?.body.text).toBe('Do you smoke?');
    expect(sent.filter((e) => e.type === 'response.create')).toEqual([{ type: 'response.create', response: { tool_choice: 'none' } }]);
  });
});

describe('subtitles under the face', () => {
  it('show the line being spoken once the voice reaches it (never ahead), the last line at the end, then clear', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ instructions: 'x', index: 1 }), { status: 200 }));
    const subs: (string | null)[] = [];
    const client = new VoiceClient('s1', { pushToTalk: true, eagerness: 'low', mic: 'headset' }, { status: () => undefined, items: () => undefined, latency: () => undefined, speaking: () => undefined, level: () => undefined, log: () => undefined, subtitle: (t) => subs.push(t) });
    const c = client as any;
    c.send = () => undefined;
    const ev = (e: Record<string, unknown>) => c.onEvent(e) as Promise<void>;
    const said = 'Well. Just a bit of pressure in the chest when I carry flour down to the cellar.';
    await ev({ type: 'response.created', response: { id: 'r1' } });
    await ev({ type: 'response.output_item.added', response_id: 'r1', item: { id: 'a1', type: 'message', role: 'assistant' } });
    await ev({ type: 'response.output_audio_transcript.delta', item_id: 'a1', delta: said });
    await ev({ type: 'output_audio_buffer.started', response_id: 'r1' });
    await new Promise((r) => setTimeout(r, 400));
    // 0.4 s in: only the first word can have been heard, so only its line shows.
    expect(subs.filter(Boolean)).toEqual(['Well.']);
    await ev({ type: 'output_audio_buffer.stopped', response_id: 'r1' });
    expect(subs.at(-1)).toBe('chest when I carry flour down to the cellar.');
    await new Promise((r) => setTimeout(r, 1500));
    expect(subs.at(-1)).toBeNull();
    client.close();
  });
});

describe('fast answers: a slow gate', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('past the deadline the answer uses recall; the question is recorded later for trust only, never unlocked twice', async () => {
    const s = voice();
    const orig = (s as any).runGate.bind(s);
    (s as any).runGate = (text: string) => new Promise((r) => setTimeout(() => r(orig(text)), 120));
    const prep = await s.prepareVoiceTurn('Do you smoke?', { deadlineMs: 20 });
    expect('fallback' in prep).toBe(true);
    expect(s.data.levels.smoking).toBe(0);
    // The realtime model looks it up meanwhile.
    s.recall({ topic: 'smoking', specificity: 'general', question: 'Do you smoke?' });
    const turn = await (prep as { turn: Promise<any> }).turn;
    expect(turn.role).toBe('student');
    expect(turn.tags.repeated).toBe(false);
    expect(s.data.levels.smoking).toBe(1);
    expect(s.data.turns.filter((t) => t.role === 'student')).toHaveLength(1);
  });

  it('the browser answers the usual way, keeps the question saved once, and waits for a running response to end', async () => {
    const posts: { url: string; body: any }[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: { body?: string }) => {
      const body = init?.body ? JSON.parse(init.body) : {};
      posts.push({ url, body });
      if (url.endsWith('/voice/prepare') && body.final) return new Response(JSON.stringify({ fallback: true, instructions: 'inst', patientIndexes: [] }), { status: 200 });
      return new Response(JSON.stringify({ instructions: 'x', index: 1 }), { status: 200 });
    });
    const client = new VoiceClient('s1', { pushToTalk: true, eagerness: 'low', mic: 'headset', prerecall: true }, { status: () => undefined, items: () => undefined, latency: () => undefined, speaking: () => undefined, level: () => undefined, log: () => undefined });
    const c = client as any;
    const sent: any[] = [];
    c.send = (e: unknown) => sent.push(e);
    c.stt = { kind: 'deepgram', begin() {}, finish: async () => 'Do you smoke?', close() {} };
    const ev = (e: Record<string, unknown>) => c.onEvent(e) as Promise<void>;
    c.responseActive = true; // something is still finishing on the realtime server
    c.pttDown();
    c.pttUp();
    await new Promise((r) => setTimeout(r, 150));
    await ev({ type: 'input_audio_buffer.committed', item_id: 'u1', previous_item_id: null });
    expect(sent.filter((e) => e.type === 'response.create')).toEqual([]);
    await ev({ type: 'response.done', response: { id: 'r0', status: 'completed', output: [] } });
    expect(sent.filter((e) => e.type === 'response.create')).toEqual([{ type: 'response.create' }]);
    await ev({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u1', transcript: 'Do you smoke?' });
    await new Promise((r) => setTimeout(r, 150));
    expect(posts.some((p) => p.url.endsWith('/voice/student'))).toBe(false);
  });
});
