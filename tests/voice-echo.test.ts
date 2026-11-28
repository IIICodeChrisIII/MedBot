import { afterEach, describe, expect, it, vi } from 'vitest';
import { VoiceClient, type LiveItem } from '../src/web/voice';

/**
 * Two voice bugs seen in a real interview:
 * 1. The patient's last answer came back as a student turn, word for word (echo from the speakers, or the transcriber
 *    copying its own hint on a burst of noise).
 * 2. With a slow recall request, the patient said "I'm still waiting for that to come through on my side".
 */
function setup(opts: { recall?: 'hang' | 'ok' } = {}) {
  const posts: { url: string; body: any }[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: { body?: string; signal?: AbortSignal }) => {
    const body = init?.body ? JSON.parse(init.body) : {};
    posts.push({ url, body });
    if (url.endsWith('/recall') && opts.recall === 'hang')
      return new Promise((_res, rej) => init?.signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError'))));
    if (url.endsWith('/recall')) return new Response(JSON.stringify({ status: 'new', say: ['No allergies.'] }), { status: 200 });
    return new Response(JSON.stringify({ instructions: 'x', index: posts.length }), { status: 200 });
  });
  let items: LiveItem[] = [];
  const logs: string[] = [];
  const client = new VoiceClient('s1', { pushToTalk: false, eagerness: 'low', mic: 'headset' }, { status: () => undefined, items: (i) => (items = i), latency: () => undefined, speaking: () => undefined, level: () => undefined, log: (l) => logs.push(l) });
  const c = client as any;
  const sent: any[] = [];
  c.send = (e: unknown) => sent.push(e);
  c.transcription = { model: 'gpt-transcribe', prompt: 'A medical student is taking a history.', languages: ['en'], keywords: ['Daniel', 'Fischer'] };
  const ev = (e: Record<string, unknown>) => c.onEvent(e) as Promise<void>;
  const settle = () => new Promise((r) => setTimeout(r, 120));
  const studentPosts = () => posts.filter((p) => p.url.endsWith('/voice/student')).map((p) => p.body.text);
  return { c, ev, sent, settle, items: () => items, studentPosts, logs };
}

const ANSWER = "No weakness or numbness. My speech is fine and I can see normally. I didn't pass out and I haven't had a fit.";

/** One full patient reply that played to the end. */
async function patientSays(ev: (e: Record<string, unknown>) => Promise<void>, id: string, prev: string | null, text: string) {
  await ev({ type: 'response.created', response: { id: `r-${id}` } });
  await ev({ type: 'response.output_item.added', response_id: `r-${id}`, previous_item_id: prev, item: { id, type: 'message', role: 'assistant' } });
  await ev({ type: 'output_audio_buffer.started', response_id: `r-${id}` });
  await ev({ type: 'response.output_audio_transcript.done', item_id: id, transcript: text });
  await ev({ type: 'response.done', response: { id: `r-${id}`, status: 'completed', output: [{ id, type: 'message', role: 'assistant' }] } });
  await ev({ type: 'output_audio_buffer.stopped', response_id: `r-${id}` });
}
async function studentSays(ev: (e: Record<string, unknown>) => Promise<void>, id: string, prev: string | null, text: string) {
  await ev({ type: 'input_audio_buffer.committed', item_id: id, previous_item_id: prev });
  await ev({ type: 'conversation.item.input_audio_transcription.completed', item_id: id, transcript: text });
}

afterEach(() => vi.unstubAllGlobals());

describe("the patient's own words never come back as the student's", () => {
  it('drops a student transcript that repeats the last answer, and removes it from the conversation', async () => {
    const { ev, sent, settle, items, studentPosts } = setup();
    await studentSays(ev, 'u1', null, 'Any weakness, numbness, trouble speaking or seeing?');
    await patientSays(ev, 'a1', 'u1', ANSWER);
    await studentSays(ev, 'u2', 'a1', 'Can you describe the pain and show me where it is?');
    await studentSays(ev, 'u3', 'u2', ANSWER);
    await settle();
    expect(items().map((i) => `${i.role}:${i.text}`)).toEqual([
      'student:Any weakness, numbness, trouble speaking or seeing?',
      `patient:${ANSWER}`,
      'student:Can you describe the pain and show me where it is?',
    ]);
    expect(studentPosts()).not.toContain(ANSWER);
    expect(sent.some((e) => e.type === 'conversation.item.delete' && e.item_id === 'u3')).toBe(true);
  });

  it('also catches a partial copy, but keeps a real question that reuses a few of the words', async () => {
    const { ev, settle, items } = setup();
    await studentSays(ev, 'u1', null, 'Any weakness or numbness?');
    await patientSays(ev, 'a1', 'u1', ANSWER);
    await studentSays(ev, 'u2', 'a1', "My speech is fine and I can see normally. I didn't pass out");
    await studentSays(ev, 'u3', 'u2', 'So no weakness at all, and your speech is fine. Can you show me where the pain is?');
    await settle();
    const texts = items().map((i) => i.text);
    expect(texts).not.toContain("My speech is fine and I can see normally. I didn't pass out");
    expect(texts).toContain('So no weakness at all, and your speech is fine. Can you show me where the pain is?');
  });

  it("does not put the patient's sentence into the transcriber's prompt (it gets copied back on noise)", async () => {
    const { ev, sent } = setup();
    await studentSays(ev, 'u1', null, 'Any weakness?');
    await patientSays(ev, 'a1', 'u1', ANSWER);
    const updates = sent.filter((e) => e.session?.audio?.input?.transcription);
    for (const u of updates) expect(u.session.audio.input.transcription.prompt).not.toContain('No weakness or numbness');
  });
});

describe('the patient never talks about waiting for its notes', () => {
  it('cancels a reply that starts while a recall is still on its way', async () => {
    const { c, ev, sent } = setup({ recall: 'hang' });
    c.recallTimeoutMs = 10_000;
    await ev({ type: 'response.created', response: { id: 'r1' } });
    const pending = ev({ type: 'response.function_call_arguments.done', name: 'recall', call_id: 'c1', arguments: JSON.stringify({ topic: 'allergy', specificity: 'general', question: 'Any allergies?' }) });
    await ev({ type: 'response.done', response: { id: 'r1', status: 'completed', output: [] } });
    // A burst of noise makes the server start another reply before the facts are back.
    await ev({ type: 'response.created', response: { id: 'r2' } });
    expect(sent.some((e) => e.type === 'response.cancel')).toBe(true);
    c.recallTimeoutMs = 1;
    void pending;
  });

  it('a recall that hangs gives up after a few seconds and the patient answers vaguely instead of waiting', async () => {
    const { c, ev, sent, logs } = setup({ recall: 'hang' });
    c.recallTimeoutMs = 60;
    await ev({ type: 'response.function_call_arguments.done', name: 'recall', call_id: 'c1', arguments: JSON.stringify({ topic: 'allergy', specificity: 'general', question: 'Any allergies?' }) });
    const out = sent.find((e) => e.type === 'conversation.item.create' && e.item?.type === 'function_call_output');
    expect(out).toBeTruthy();
    expect(JSON.parse(out.item.output).status).toBe('vague');
    expect(sent.some((e) => e.type === 'response.create')).toBe(true);
    expect(logs.some((l) => /recall failed/.test(l))).toBe(true);
  });
});

describe('the report flags waiting talk', () => {
  it('counts "still waiting for that to come through on my side" as a character break', async () => {
    const { characterBreak } = await import('../src/engine/ledger');
    expect(characterBreak("I'm still waiting for that to come through on my side. If it takes another moment, I'll answer as soon as it's ready.")).not.toBeNull();
    expect(characterBreak('The pain goes through to my back, mostly on my side.')).toBeNull();
  });
});
