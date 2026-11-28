import type { Session } from '../engine/session';
import { recallToolDefinition } from '../engine/patient';

/** OpenAI Realtime session config and ephemeral key minting (see docs/openai-notes.md). */

export const REALTIME_MODELS = ['gpt-realtime-2.1', 'gpt-realtime-2.1-mini', 'gpt-realtime-2', 'gpt-realtime', 'gpt-realtime-mini'];

export interface RealtimeOptions {
  eagerness?: 'low' | 'medium' | 'high' | 'auto';
  pushToTalk?: boolean;
}

export function turnDetection(opts: RealtimeOptions) {
  if (opts.pushToTalk) return null;
  const eagerness = opts.eagerness && ['low', 'medium', 'high', 'auto'].includes(opts.eagerness) ? opts.eagerness : 'low';
  return { type: 'semantic_vad', eagerness, create_response: true, interrupt_response: true };
}

const MALE_VOICES = ['cedar', 'ash', 'verse', 'echo', 'ballad'];
const FEMALE_VOICES = ['marin', 'coral', 'shimmer', 'sage'];

/** The persona's voice, unless it does not fit the patient (e.g. Frank played with the worrier dials). */
export function voiceFor(s: Session): string {
  return pickVoice(s.case.profile.sex, s.persona.id, s.persona.voice.realtime);
}
export function pickVoice(sex: string, personaId: string, v: string): string {
  if (sex === 'male' && FEMALE_VOICES.includes(v)) return personaId === 'worrier' ? 'verse' : 'cedar';
  if (sex === 'female' && MALE_VOICES.includes(v)) return personaId === 'storyteller' ? 'coral' : 'marin';
  return v;
}

export function realtimeSessionConfig(s: Session, model: string, opts: RealtimeOptions) {
  const transcribe = process.env.OPENAI_TRANSCRIBE_MODEL?.trim() || 'gpt-4o-mini-transcribe';
  // On a reconnect mid-interview, give the new connection the last few turns so the patient picks up naturally.
  const recent = s.data.turns.slice(-8);
  const resume =
    s.data.studentTurns > 0
      ? `\n\nTHE CONVERSATION SO FAR (the line dropped for a moment; continue naturally, do not greet again)\n${recent.map((t) => `${t.role === 'student' ? 'Student' : 'You'}: ${t.text}`).join('\n')}`
      : '';
  const cfg: Record<string, unknown> = {
    type: 'realtime',
    model,
    instructions: s.instructions('voice') + resume,
    output_modalities: ['audio'],
    audio: {
      input: {
        transcription: { model: transcribe, language: 'en' },
        noise_reduction: { type: 'near_field' },
        turn_detection: turnDetection(opts),
      },
      output: { voice: voiceFor(s), speed: s.persona.voice.speed },
    },
    tools: [recallToolDefinition(s.case)],
    tool_choice: 'auto',
    max_output_tokens: 800,
  };
  const effort = process.env.OPENAI_REALTIME_REASONING?.trim() || 'minimal';
  if (/^gpt-realtime-2/.test(model) && effort !== 'off') cfg.reasoning = { effort };
  return cfg;
}

export async function mintClientSecret(apiKey: string, session: Record<string, unknown>): Promise<{ value: string; expires_at: number; sessionConfig: Record<string, unknown> }> {
  const attempt = async (sess: Record<string, unknown>) => {
    const res = await fetch('https://api.openai.com/v1/realtime/client_secrets', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ expires_after: { anchor: 'created_at', seconds: 600 }, session: sess }),
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* keep text */
    }
    return { ok: res.ok, status: res.status, json, text };
  };
  let sess = { ...session };
  let r = await attempt(sess);
  // Some realtime models reject parameters (reasoning, speed, max_output_tokens): drop the one named and retry.
  for (let i = 0; i < 3 && !r.ok && r.status === 400; i++) {
    const param: string = r.json?.error?.param ?? '';
    const msg: string = r.json?.error?.message ?? '';
    if (/reasoning/.test(param + msg) && 'reasoning' in sess) {
      const { reasoning: _r, ...rest } = sess;
      sess = rest;
    } else if (/max_output_tokens/.test(param + msg) && 'max_output_tokens' in sess) {
      const { max_output_tokens: _m, ...rest } = sess;
      sess = rest;
    } else if (/speed/.test(param + msg)) {
      const audio = JSON.parse(JSON.stringify(sess.audio ?? {}));
      if (audio.output) delete audio.output.speed;
      sess = { ...sess, audio };
    } else break;
    r = await attempt(sess);
  }
  if (!r.ok) throw new Error(`client_secrets ${r.status}: ${r.json?.error?.message ?? r.text.slice(0, 300)}`);
  const value = r.json?.value ?? r.json?.client_secret?.value;
  if (!value) throw new Error(`client_secrets: no key in response: ${r.text.slice(0, 200)}`);
  return { value, expires_at: r.json?.expires_at ?? r.json?.client_secret?.expires_at, sessionConfig: sess };
}
