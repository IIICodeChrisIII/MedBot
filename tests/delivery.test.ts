import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadRegistry, newSession } from '../src/engine/registry';
import { MockProvider } from '../src/engine/llm';
import { DELIVERY, fillerCount, isRushing, measureDelivery, summariseDelivery, syllableCount, wordCount } from '../src/engine/delivery';
import { buildReport } from '../src/engine/feedback';
import { applyTurn, initialTrust, TRUST_RULES, type TurnTags } from '../src/engine/trust';
import { VoiceClient } from '../src/web/voice';

const reg = loadRegistry();
let clock = 0;
const voiceSession = (caseId = 'frank', personaId?: string) => {
  clock = 1_000_000;
  return newSession(reg, { id: `pace-${caseId}`, caseId, personaId, llm: new MockProvider(), mode: 'voice', clock: () => (clock += 1000) });
};
/** Speaking time for a sentence at a given pace (words a minute at average word length). */
const at = (text: string, wpm: number) => ({ speechMs: Math.round((syllableCount(text) / DELIVERY.syllablesPerWord / wpm) * 60_000) });

const LONG_Q = 'Can you tell me a bit more about when the pressure in your chest started and what you were doing';

describe('measuring how the student speaks', () => {
  it('counts words and hesitation sounds, but not listening sounds', () => {
    expect(wordCount('Um, so, when did it start?')).toBe(6);
    expect(fillerCount('Um, so, uh, when did it... er, start? Erm. Ähm, ja.')).toBe(5);
    expect(fillerCount('Hm, I see. Mm-hmm. Summer, number, under, user.')).toBe(0);
  });

  it('counts syllables well enough to judge pace', () => {
    expect(syllableCount('Could you tell me what brings you in today?')).toBe(10);
    expect(syllableCount('palpitations medication cholesterol')).toBe(12);
    expect(syllableCount('smoke, smokes, smoked, little')).toBe(5);
  });

  it('judges the pace only on turns long enough to judge', () => {
    expect(measureDelivery('And since when?', { speechMs: 500 }).wpm).toBeUndefined();
    const d = measureDelivery(LONG_Q, at(LONG_Q, 310));
    expect(d.wpm).toBeGreaterThan(300);
    expect(d.fast).toBe(true);
    expect(measureDelivery(LONG_Q, at(LONG_Q, 200)).fast).toBe(false);
    // Nonsense timing from the browser is ignored.
    expect(measureDelivery(LONG_Q, { speechMs: -5, gapMs: Number.NaN })).toMatchObject({ speechMs: undefined, gapMs: undefined, wpm: undefined });
  });

  it('calls it rushing after one very fast question or two fast ones', () => {
    const fast = measureDelivery(LONG_Q, at(LONG_Q, 270));
    const veryFast = measureDelivery(LONG_Q, at(LONG_Q, 310));
    const calm = measureDelivery(LONG_Q, at(LONG_Q, 200));
    expect(isRushing([calm, fast])).toBe(false);
    expect(isRushing([fast, calm, fast])).toBe(true);
    expect(isRushing([calm, veryFast])).toBe(true);
    expect(isRushing([fast, veryFast, calm])).toBe(false);
  });

  it('summarises pace, fillers and long pauses over the interview', () => {
    const turns = [
      { t: 1000, delivery: measureDelivery(`Um, ${LONG_Q}`, { ...at(LONG_Q, 200), gapMs: 2000 }) },
      { t: 9000, delivery: measureDelivery(LONG_Q, { ...at(LONG_Q, 310), gapMs: 12_000 }) },
      { t: 20_000, delivery: measureDelivery('Uh, and the cough?', { speechMs: 1200, gapMs: 9000 }) },
    ];
    const s = summariseDelivery(turns)!;
    expect(s.judged).toBe(2);
    expect(s.fastest).toEqual({ wpm: turns[1]!.delivery.wpm!, t: 9000 });
    expect(s.fillers).toBe(2);
    expect(s.longPauses).toBe(2);
    expect(s.longestPauseMs).toBe(12_000);
    expect(summariseDelivery([{ t: 0 }])).toBeNull();
  });
});

describe('the patient reacts to rushing', () => {
  const tags = (p: Partial<TurnTags> = {}): TurnTags => ({
    questionType: 'none', empathy: false, explainsWhy: false, ice: null, jargon: [], jargonExplained: false,
    heartAttackCold: false, interruption: false, repeated: false, offTopic: false, manipulation: false, ...p,
  });

  it('costs a little trust, more with an anxious patient', () => {
    expect(applyTurn(initialTrust(50), tags({ rushed: true }), 0, false).deltas).toContainEqual({ reason: 'talked very fast', amount: TRUST_RULES.rushed });
    expect(applyTurn(initialTrust(50), tags({ rushed: true }), 0, true).deltas).toContainEqual({ reason: 'talked very fast', amount: TRUST_RULES.anxiousRushed });
  });

  it('arms a remark for the voice patient once the student rushes, and stops after the cap', async () => {
    const s = voiceSession();
    await s.voiceStudent(LONG_Q, { delivery: at(LONG_Q, 200) });
    expect(s.paceRemark()).toBeNull();
    const t = await s.voiceStudent(LONG_Q, { delivery: at(LONG_Q, 320) });
    expect(t.tags.rushed).toBe(true);
    expect(t.delivery?.fast).toBe(true);
    const remark = s.paceRemark()!;
    expect(remark).toMatch(/HOW THE STUDENT IS TALKING/);
    expect(remark).toContain('Steady on. One thing at a time.'); // Frank, the downplayer
    // The remark is never part of the standing instructions: the browser adds it for one fast question only.
    expect(s.instructions('voice')).not.toMatch(/HOW THE STUDENT IS TALKING/);
    // Slowing down disarms it.
    await s.voiceStudent(LONG_Q, { delivery: at(LONG_Q, 200) });
    expect(s.paceRemark()).toBeNull();
    // At most DELIVERY.maxPaceReactions remarks per interview.
    await s.voiceStudent(LONG_Q, { delivery: at(LONG_Q, 320) });
    expect(s.paceRemark()).toContain('Whoa. Slower, please.'); // the second remark uses the second line
    for (let i = 0; i < 3; i++) await s.voiceStudent(LONG_Q, { delivery: at(LONG_Q, 320) });
    const rushedTurns = s.data.turns.filter((x) => x.role === 'student' && x.tags.rushed).length;
    expect(rushedTurns).toBe(DELIVERY.maxPaceReactions);
    expect(s.paceRemark()).toBeNull();
  });

  it('an anxious patient says the hurry makes them more nervous', async () => {
    const s = voiceSession('sabine');
    await s.voiceStudent(LONG_Q, { delivery: at(LONG_Q, 320) });
    expect(s.paceRemark()).toMatch(/makes you more nervous/);
  });

  it('text mode never measures pace', async () => {
    const s = newSession(reg, { id: 'text', caseId: 'frank', llm: new MockProvider(), mode: 'text' });
    const { student } = await s.studentTurn(LONG_Q);
    expect(student.delivery).toBeUndefined();
    expect(buildReport(s.case, s.data, s.persona.label, s.persona.trustShift).delivery).toBeNull();
  });

  it('the report coaches the pace and praises nothing it did not measure', async () => {
    const s = voiceSession();
    for (const wpm of [275, 280, 270, 200]) await s.voiceStudent(LONG_Q, { delivery: at(LONG_Q, wpm) });
    const rep = buildReport(s.case, s.data, s.persona.label, s.persona.trustShift);
    expect(rep.delivery?.fastTurns).toBe(3);
    const note = rep.notes.find((n) => n.title === 'Pace');
    expect(note?.text).toMatch(/words a minute/);
    expect(note?.text).not.toMatch(/nervous|anxious|stress/i);
    expect(rep.notes.some((n) => n.title === 'Calm pace')).toBe(false);
  });
});

describe('the browser sends its timing with the transcript', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** A voice client whose server arms the remark after the first question; records what goes to the realtime API. */
  function armed() {
    let n = 0;
    vi.stubGlobal('fetch', async (url: string) => {
      const first = url.endsWith('/voice/student') && n++ === 0;
      return new Response(JSON.stringify({ instructions: 'BASE', index: 0, paceNote: first ? 'REMARK' : null }), { status: 200 });
    });
    const client = new VoiceClient('s1', { pushToTalk: false, eagerness: 'low', mic: 'headset' }, { status: () => undefined, items: () => undefined, latency: () => undefined, speaking: () => undefined, level: () => undefined, log: () => undefined });
    const sent: any[] = [];
    const c = client as any;
    c.send = (e: unknown) => sent.push(e);
    const ev = (e: Record<string, unknown>) => c.onEvent(e) as Promise<void>;
    const settle = () => new Promise((r) => setTimeout(r, 60));
    /** One spoken question taking speechMs. */
    const ask = async (id: string, text: string, speechMs: number) => {
      await ev({ type: 'input_audio_buffer.speech_started', item_id: id });
      c.utter.start = performance.now() - speechMs;
      c.lastVoiceAt = performance.now();
      await ev({ type: 'input_audio_buffer.speech_stopped', item_id: id });
      await ev({ type: 'input_audio_buffer.committed', item_id: id, previous_item_id: null });
      await ev({ type: 'conversation.item.input_audio_transcription.completed', item_id: id, transcript: text });
      await settle();
    };
    return { sent, ask, ev };
  }
  const fastMs = (text: string) => at(text, 320).speechMs;
  const slowMs = (text: string) => at(text, 180).speechMs;

  it('holds the next answer after rushing, and adds the remark when that question is fast too', async () => {
    const { sent, ask } = armed();
    await ask('u1', LONG_Q, fastMs(LONG_Q));
    // Armed: the server must leave the next answer to the browser.
    expect(sent.some((e) => e.session?.audio?.input?.turn_detection?.create_response === false)).toBe(true);
    const before = sent.length;
    await ask('u2', LONG_Q, fastMs(LONG_Q));
    const after = sent.slice(before);
    const withRemark = after.findIndex((e) => typeof e.session?.instructions === 'string' && e.session.instructions.includes('REMARK'));
    const create = after.findIndex((e) => e.type === 'response.create');
    expect(withRemark).toBeGreaterThanOrEqual(0);
    expect(create).toBeGreaterThan(withRemark);
    // Used up: turn detection makes answers again.
    expect(after.some((e) => e.session?.audio?.input?.turn_detection?.create_response === true)).toBe(true);
  });

  it('answers without the remark when the student has slowed down', async () => {
    const { sent, ask } = armed();
    await ask('u1', LONG_Q, fastMs(LONG_Q));
    const before = sent.length;
    await ask('u2', LONG_Q, slowMs(LONG_Q));
    const after = sent.slice(before);
    expect(after.some((e) => e.type === 'response.create')).toBe(true);
    expect(after.some((e) => typeof e.session?.instructions === 'string' && e.session.instructions.includes('REMARK'))).toBe(false);
  });

  it('does not answer twice if the server already answered on its own', async () => {
    const { sent, ask, ev } = armed();
    await ask('u1', LONG_Q, fastMs(LONG_Q));
    const before = sent.length;
    await ev({ type: 'input_audio_buffer.committed', item_id: 'u2', previous_item_id: null });
    await ev({ type: 'response.created', response: { id: 'r9' } });
    await ev({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u2', transcript: LONG_Q });
    expect(sent.slice(before).some((e) => e.type === 'response.create')).toBe(false);
  });

  it('measures from the first to the last voiced moment and the pause after the patient', async () => {
    const posts: any[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: { body?: string }) => {
      posts.push({ url, body: init?.body ? JSON.parse(init.body) : {} });
      return new Response(JSON.stringify({ instructions: 'x', index: posts.length - 1 }), { status: 200 });
    });
    const client = new VoiceClient('s1', { pushToTalk: false, eagerness: 'low', mic: 'headset' }, { status: () => undefined, items: () => undefined, latency: () => undefined, speaking: () => undefined, level: () => undefined, log: () => undefined });
    (client as any).send = () => undefined;
    const c = client as any;
    const ev = (e: Record<string, unknown>) => c.onEvent(e) as Promise<void>;
    // The patient's answer has just been heard.
    c.heardEndAt = performance.now() - 6000;
    // The mic heard the student start 5 s ago (1 s after the patient finished) and stop just now.
    c.voiceOnsetAt = performance.now() - 2000;
    await ev({ type: 'input_audio_buffer.speech_started', item_id: 'u1' });
    c.utter.start = performance.now() - 5000;
    c.lastVoiceAt = performance.now();
    await ev({ type: 'input_audio_buffer.speech_stopped', item_id: 'u1' });
    await ev({ type: 'input_audio_buffer.committed', item_id: 'u1', previous_item_id: null });
    await ev({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u1', transcript: LONG_Q });
    await new Promise((r) => setTimeout(r, 100));
    const sent = posts.find((p) => p.url.endsWith('/voice/student'))!.body;
    expect(sent.delivery.speechMs).toBeGreaterThan(4900);
    expect(sent.delivery.speechMs).toBeLessThan(5200);
    expect(sent.delivery.gapMs).toBeGreaterThan(900);
    expect(sent.delivery.gapMs).toBeLessThan(1200);
  });
});
