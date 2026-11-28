import type { Session } from '../engine/session';
import { recallToolDefinition } from '../engine/patient';

/** OpenAI Realtime session config and ephemeral key minting (see docs/openai-notes.md). */

export const REALTIME_MODELS = ['gpt-realtime-2.1', 'gpt-realtime-2.1-mini', 'gpt-realtime-2', 'gpt-realtime', 'gpt-realtime-mini'];

export interface RealtimeOptions {
  eagerness?: 'low' | 'medium' | 'high' | 'auto';
  pushToTalk?: boolean;
  /** Pre-recall: the browser makes each answer itself once the facts are decided (hands-free included). */
  manualResponses?: boolean;
  /** 'ws': the browser talks to OpenAI over a WebSocket (raw 24 kHz PCM both ways), 'webrtc' (default) otherwise. */
  transport?: 'webrtc' | 'ws';
}

export function turnDetection(opts: RealtimeOptions) {
  if (opts.pushToTalk !== false) return null;
  const eagerness = opts.eagerness && ['low', 'medium', 'high', 'auto'].includes(opts.eagerness) ? opts.eagerness : 'low';
  return { type: 'semantic_vad', eagerness, create_response: !opts.manualResponses, interrupt_response: true };
}

/** Supported OpenAI Realtime voices (see docs/openai-notes.md). */
export const REALTIME_VOICES = ['alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse', 'marin', 'cedar'] as const;
export type RealtimeVoice = (typeof REALTIME_VOICES)[number];

/** Fallback voices by sex for generated cases (OpenAI's two most natural realtime voices). */
export const PATIENT_VOICES = { female: 'marin', male: 'cedar' } as const;

/**
 * One consistent voice per patient, whatever personality plays them (so persona swaps keep the same human voice
 * and only change tone, speed and delivery). A persona's own voice setting is no longer used for the patient.
 */
export const CASE_VOICES: Record<string, RealtimeVoice> = {
  lukas: 'cedar',  // 38, calm grounded male (OpenAI's flagship natural male voice)
  margot: 'sage',  // 74, warm, calm, mature female (retired primary school teacher)
  daniel: 'echo',  // 41, smooth, even, measured male (stoic engineer)
  lena: 'coral',   // 34, warm, expressive younger female (frightened teacher, same illness as Daniel)
  frank: 'ash',    // 61, deeper, textured male (gruff baker)
  sabine: 'marin', // 57, natural, expressive female (anxious accountant)
};

export function pickVoice(sex: string, caseId?: string): RealtimeVoice {
  if (caseId && caseId in CASE_VOICES) return CASE_VOICES[caseId]!;
  return sex === 'male' ? PATIENT_VOICES.male : PATIENT_VOICES.female;
}

export function voiceFor(s: Session): RealtimeVoice {
  return pickVoice(s.case.profile.sex, s.case.id);
}

export type MicKind = 'headset' | 'laptop';
export function noiseReduction(mic?: string) {
  return { type: mic === 'laptop' ? 'far_field' : 'near_field' };
}

/** Medical words students use when taking a history; hints for the transcriber (the patient's names are added per case). */
const HISTORY_WORDS = [
  'shortness of breath', 'palpitations', 'angina', 'radiate', 'radiating', 'nausea', 'dizziness', 'sweating',
  'blood pressure', 'cholesterol', 'diabetes', 'medication', 'ibuprofen', 'aspirin', 'statin', 'penicillin',
  'allergies', 'family history', 'exertion', 'at rest', 'scale of one to ten', 'GP',
  // Jargon a student may (wrongly) use: it has to be transcribed right for the jargon check to catch it.
  'dyspnoea', 'dyspnea', 'myocardial infarction', 'hypertension', 'syncope', 'diaphoresis', 'orthopnoea',
];
const NOT_NAMES = new Set(['Her', 'His', 'Their', 'The', 'She', 'He', 'They', 'Married', 'Widowed', 'Divorced', 'Single', 'Lives', 'Office', 'Takes', 'Reads', 'Keeps', 'Mother', 'Father', 'Son', 'Daughter', 'Brother', 'Sister', 'Wife', 'Husband', 'October', 'November', 'December', 'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday', 'Accountant', 'Baker', 'Works', 'Has', 'Was', 'Is', 'Since', 'Two', 'One', 'Three']);

/** The patient's name and the names of family members (capitalised words that do not start a sentence). */
function caseNames(s: Session): string[] {
  const p = s.case.profile as unknown as Record<string, unknown>;
  const family = typeof p.family === 'string' ? p.family : '';
  const inSentence = family.split(/(?<=[.!?])\s+/).flatMap((sentence) => (sentence.match(/\b[A-Z][a-zäöüß]{2,}\b/g) ?? []).filter((w, i) => i > 0 || !sentence.startsWith(w)));
  const names = [...s.case.profile.name.split(/\s+/), ...inSentence].filter((w) => w.length > 2 && !NOT_NAMES.has(w));
  return [...new Set(names)].slice(0, 10);
}

/** Context for the transcriber: who is talking and what about. The client appends the patient's last line. */
export function transcriptionPrompt(s: Session): string {
  const p = s.case.profile;
  return `A medical student (often not a native English speaker) is taking a history from a patient called ${p.name} in a doctor's practice. The student asks short spoken questions about symptoms, pain, breathing, medicines, allergies, smoking, alcohol, family history, work, daily life and worries, and gives reassurance. Write exactly what is said, including hesitations such as um, uh and er.`;
}

/** Words the transcribers should expect: the patient's and family's names, then common history words. */
export function transcriptionKeywords(s: Session, max = 40): string[] {
  return [...caseNames(s), ...HISTORY_WORDS].slice(0, max);
}

/**
 * Input transcription. gpt-transcribe (current best) takes a prompt, keywords and languages; older models
 * (gpt-4o-*, whisper-1) take a prompt and a single language and reject keywords.
 */
export function transcriptionConfig(s: Session, model = process.env.OPENAI_TRANSCRIBE_MODEL?.trim() || 'gpt-transcribe') {
  const prompt = transcriptionPrompt(s);
  if (/^(gpt-4o|whisper)/.test(model)) return { model, prompt, language: 'en' };
  return { model, prompt, languages: ['en'], keywords: transcriptionKeywords(s) };
}

export function realtimeSessionConfig(s: Session, model: string, opts: RealtimeOptions & { mic?: string }) {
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
        transcription: transcriptionConfig(s),
        noise_reduction: noiseReduction(opts.mic),
        turn_detection: turnDetection({ ...opts, manualResponses: opts.manualResponses ?? s.data.voiceFlow === 'prerecall' }),
        // WebRTC negotiates the format itself; a WebSocket carries raw PCM (the face service takes the same 24 kHz).
        ...(opts.transport === 'ws' ? { format: { type: 'audio/pcm', rate: 24000 } } : {}),
      },
      output: { voice: voiceFor(s), speed: s.persona.voice.speed, ...(opts.transport === 'ws' ? { format: { type: 'audio/pcm', rate: 24000 } } : {}) },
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
  // Some realtime models reject parameters (reasoning, speed, max_output_tokens, a transcription model or its
  // keywords): drop or downgrade the one named and retry.
  for (let i = 0; i < 4 && !r.ok && r.status === 400; i++) {
    const param: string = r.json?.error?.param ?? '';
    const msg: string = r.json?.error?.message ?? '';
    const audio = JSON.parse(JSON.stringify(sess.audio ?? {}));
    const tr = audio.input?.transcription;
    if (tr && /keywords/.test(param + msg) && 'keywords' in tr) {
      delete tr.keywords;
      sess = { ...sess, audio };
    } else if (tr && /transcription/.test(param + msg) && tr.model !== 'gpt-4o-transcribe') {
      audio.input.transcription = { model: 'gpt-4o-transcribe', prompt: tr.prompt, language: 'en' };
      sess = { ...sess, audio };
    } else if (/reasoning/.test(param + msg) && 'reasoning' in sess) {
      const { reasoning: _r, ...rest } = sess;
      sess = rest;
    } else if (/max_output_tokens/.test(param + msg) && 'max_output_tokens' in sess) {
      const { max_output_tokens: _m, ...rest } = sess;
      sess = rest;
    } else if (/speed/.test(param + msg)) {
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
