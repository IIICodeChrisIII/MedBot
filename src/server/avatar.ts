import type { Session } from '../engine/session';
import type { Emotion } from '../engine/trust';

/**
 * The patient's face: an Anam real-time avatar in audio passthrough mode. The voice stays the realtime model's
 * (gpt-realtime); the browser forwards that audio to Anam, which renders a lip-synced face and plays the voice
 * in sync with it. Anam never hears the student and never decides what the patient says.
 *
 * The API key stays here on the server; the browser only gets a short-lived session token.
 */

export const ANAM_BASE = (process.env.ANAM_API_BASE?.trim() || 'https://api.anam.ai').replace(/\/$/, '');

/**
 * Stock Anam avatars (all Cara 4, so Director Notes work). Find others, or make one from a portrait photo, with
 * `node scripts/anam-avatars.mjs list` / `create`.
 */
export const AVATARS = {
  cases: {
    margot: 'f1135251-ff04-47c8-b4de-01dd2320513b', // Marie: older woman, magenta sweater, white collar
    daniel: '8a339c9f-0666-46bd-ab27-e90acd0409dc', // Finn: man ~40, trimmed beard, dark blue shirt
    lena: 'edcb8f1a-334f-4cdb-871c-5c513db806a7', // Julia: young woman (same as the young-female fallback)
    frank: '6cc28442-cccd-42a8-b6e4-24b7210a09c5', // Gabriel: grey beard, casual jacket
    sabine: 'a7fe242b-9ab6-43a7-a31b-514d9606bc14', // Maria: mature woman, blue sweater, office chair
  } as Record<string, string>,
  // Generated patients get a face by sex and age.
  male: { young: '31fcc5e6-f15d-4d56-8b5c-a7061847a218' /* Owen */, middle: '6cc28442-cccd-42a8-b6e4-24b7210a09c5' /* Gabriel */, old: '81b70170-2e80-4e4b-a6fb-e04ac110dc4b' /* William */ },
  female: { young: 'edcb8f1a-334f-4cdb-871c-5c513db806a7' /* Julia */, middle: '7318f791-ef13-42d5-9d66-a33c50f1513b' /* Susan */, old: 'f1135251-ff04-47c8-b4de-01dd2320513b' /* Marie */ },
};

export function avatarFor(caseId: string, sex: string, age: number): string | null {
  const own = AVATARS.cases[caseId];
  if (own) return own;
  if (sex !== 'male' && sex !== 'female') return null;
  const band = age >= 70 ? 'old' : age >= 45 ? 'middle' : 'young';
  return AVATARS[sex][band];
}

/** The face's live expression for the patient's mood (Director Note cue tags understood by Cara 4 avatars). */
export const EMOTION_CUES: Record<Emotion, string | null> = {
  guarded: null,
  neutral: null,
  relaxed: 'warm',
  reassured: 'warm',
  anxious: 'concerned',
  frightened: 'distressed',
  irritated: 'angry',
};

/** How the face should act, from the persona's dials (a free-form Director Notes style prompt). */
export function directorNotesFor(s: Session, dials: Record<string, number>): { customStylePrompt: string; expressivity: number } {
  const dial = (k: string) => dials[k] ?? 5;
  const style =
    dial('anxiety') >= 7
      ? "worried and tense: brows slightly raised, eyes searching the doctor's face, small nervous smiles, visibly calmer when reassured"
      : dial('downplaying') >= 7
        ? 'composed and a little gruff: little facial movement, a dry half-smile now and then; discomfort shows only briefly, then is hidden'
        : dial('talkativeness') >= 8
          ? 'warm and animated: smiles while telling a story, lively eyebrows, nods along'
          : 'calm, still and polite: very little facial movement, attentive eyes, a slight frown of concentration before giving numbers';
  const customStylePrompt = [
    `A real patient, ${s.case.profile.age} years old, sitting with a medical student at the doctor's and talking about a health problem.`,
    `Facial performance: ${style}.`,
    'Natural and understated, like a real person, never theatrical. When not speaking, listen quietly and attentively.',
  ].join(' ');
  const expressivity = Math.round(Math.max(0.2, Math.min(0.8, 0.2 + (dial('anxiety') + dial('talkativeness') + dial('humour') / 2) / 40)) * 100) / 100;
  return { customStylePrompt: customStylePrompt.slice(0, 2000), expressivity };
}

export interface AnamTokenOptions {
  avatarId: string;
  avatarModel?: string;
  directorNotes?: { customStylePrompt: string; expressivity: number };
}

/**
 * A session token for one face. Optional fields the API rejects (the avatar model, Director Notes, session limits)
 * are dropped one at a time, so a change on Anam's side costs the face its extras, not the face itself.
 */
export async function mintAnamToken(apiKey: string, o: AnamTokenOptions, fetchImpl: typeof fetch = fetch): Promise<{ sessionToken: string; body: Record<string, unknown> }> {
  const persona: Record<string, unknown> = { avatarId: o.avatarId, enableAudioPassthrough: true };
  if (o.avatarModel) persona.avatarModel = o.avatarModel;
  if (o.directorNotes) persona.directorNotes = o.directorNotes;
  // maxSessions: the SDK retries a failed start (5xx) with the same token.
  let body: Record<string, unknown> = { personaConfig: persona, expiresInSeconds: 900, maxSessions: 3 };
  const optional = ['maxSessions', 'expiresInSeconds', 'directorNotes', 'avatarModel'];
  for (let attempt = 0; ; attempt++) {
    const res = await fetchImpl(`${ANAM_BASE}/v1/auth/session-token`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    let json: Record<string, unknown> | null = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* keep text */
    }
    if (res.ok) {
      const token = json?.sessionToken;
      if (typeof token !== 'string' || !token) throw new Error(`Anam: no session token in the response: ${text.slice(0, 200)}`);
      return { sessionToken: token, body };
    }
    const msg = `${text}`.toLowerCase();
    const drop = res.status === 400 && attempt < optional.length ? optional.find((f) => msg.includes(f.toLowerCase()) && hasField(body, f)) : undefined;
    if (!drop) throw new Error(`Anam session token ${res.status}: ${String((json as { message?: string; error?: string } | null)?.message ?? (json as { error?: string } | null)?.error ?? text).slice(0, 300)}`);
    body = withoutField(body, drop);
  }
}

function hasField(body: Record<string, unknown>, f: string): boolean {
  return f in body || f in ((body.personaConfig as Record<string, unknown>) ?? {});
}
function withoutField(body: Record<string, unknown>, f: string): Record<string, unknown> {
  const { [f]: _drop, ...rest } = body;
  const pc = { ...((rest.personaConfig as Record<string, unknown>) ?? {}) };
  delete pc[f];
  return { ...rest, personaConfig: pc };
}

/**
 * Preview stills of the patients' faces for the picker (Anam GET /v1/avatars/{id}, field imageUrl). Reading an
 * avatar starts no session and uses no face minutes. The links expire, so they are cached until shortly before
 * imageUrlsExpireAt (or 45 minutes when Anam gives no expiry).
 */
const previewCache = new Map<string, { url: string | null; until: number }>();
export async function avatarPreview(apiKey: string, avatarId: string, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  const hit = previewCache.get(avatarId);
  if (hit && hit.until > Date.now()) return hit.url;
  const r = await fetchImpl(`${ANAM_BASE}/v1/avatars/${encodeURIComponent(avatarId)}`, { headers: { Authorization: `Bearer ${apiKey}` } });
  if (!r.ok) throw new Error(`Anam avatar ${r.status}`);
  const a = (await r.json()) as { imageUrl?: string | null; portraitImageUrl?: string | null; imageUrlsExpireAt?: string | null };
  const url = a.imageUrl || a.portraitImageUrl || null;
  const exp = a.imageUrlsExpireAt ? Date.parse(a.imageUrlsExpireAt) - 5 * 60_000 : NaN;
  previewCache.set(avatarId, { url, until: Number.isFinite(exp) ? exp : Date.now() + 45 * 60_000 });
  return url;
}
