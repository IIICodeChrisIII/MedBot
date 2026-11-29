import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadRegistry } from '../src/engine/registry';
import { VoiceClient, type LiveItem } from '../src/web/voice';

const reg = loadRegistry();

afterEach(() => vi.unstubAllGlobals());

describe('patients start the conversation', () => {
  it('every patient opens with a few words, not a speech', () => {
    for (const c of reg.cases.values()) {
      for (const line of [c.openingLine, ...Object.values(c.openingByPersona)]) {
        expect(line.split(/\s+/).length, `${c.id}: "${line}"`).toBeLessThanOrEqual(6);
      }
    }
  });

  it('voice says the greeting once, with no tool call, and neither shows nor saves it a second time', async () => {
    const posts: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      posts.push(String(url));
      return new Response(JSON.stringify({ instructions: 'x', index: 1 }), { status: 200 });
    });
    const shown: LiveItem[][] = [];
    const client = new VoiceClient(
      's1',
      { pushToTalk: true, eagerness: 'low', mic: 'headset', greet: 'Morning.' },
      { status: () => undefined, items: (i) => shown.push(i), latency: () => undefined, speaking: () => undefined, level: () => undefined, log: () => undefined },
    );
    const c = client as any;
    const sent: any[] = [];
    c.send = (e: unknown) => sent.push(e);
    const ev = (e: Record<string, unknown>) => c.onEvent(e) as Promise<void>;

    c.greet();
    c.greet(); // only once
    const creates = sent.filter((e) => e.type === 'response.create');
    expect(creates).toHaveLength(1);
    expect(creates[0].response.tool_choice).toBe('none');
    expect(creates[0].response.instructions).toContain('"Morning."');

    await ev({ type: 'response.created', response: { id: 'g1' } });
    await ev({ type: 'response.output_item.added', response_id: 'g1', item: { id: 'a1', type: 'message', role: 'assistant' } });
    await ev({ type: 'response.output_audio_transcript.delta', item_id: 'a1', delta: 'Morning.' });
    await ev({ type: 'response.output_audio_transcript.done', item_id: 'a1', transcript: 'Morning.' });
    const item = c.byId.get('a1');
    item.playedOut = true;
    await c.flush();

    expect(shown.flat().some((i) => i.id === 'a1')).toBe(false);
    expect(posts.some((u) => u.includes('/voice/patient'))).toBe(false);
    client.close();
  });
});
