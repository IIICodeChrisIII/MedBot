/**
 * Live transcript of the student while they talk (Deepgram Nova-3 streaming), for voice pre-recall: the server can
 * classify the question before the student has finished, so the patient's facts are ready when they stop.
 *
 * The key stays here; the browser gets a short-lived token (`POST /v1/auth/grant`, 30 s by default, which is only
 * needed to open the connection; an open stream keeps running).
 */

export const DEEPGRAM_BASE = (process.env.DEEPGRAM_API_BASE?.trim() || 'https://api.deepgram.com').replace(/\/$/, '');

/** Streaming settings the browser uses (16 kHz mono PCM, interim results, fillers kept for the pace and filler counts). */
export const STT_MODEL = process.env.DEEPGRAM_MODEL?.trim() || 'nova-3';

export async function mintDeepgramToken(apiKey: string, ttlSeconds = 60, fetchImpl: typeof fetch = fetch): Promise<{ token: string; expiresIn: number }> {
  const res = await fetchImpl(`${DEEPGRAM_BASE}/v1/auth/grant`, {
    method: 'POST',
    headers: { Authorization: `Token ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ttl_seconds: ttlSeconds }),
  });
  const text = await res.text();
  let json: { access_token?: string; expires_in?: number; err_msg?: string; message?: string } | null = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* keep text */
  }
  if (!res.ok || !json?.access_token) throw new Error(`Deepgram token ${res.status}: ${String(json?.err_msg ?? json?.message ?? text).slice(0, 200)}`);
  return { token: json.access_token, expiresIn: json.expires_in ?? ttlSeconds };
}

/**
 * Key terms for Nova-3 (names and history words the student will say). Deepgram allows about 500 tokens in all; we
 * keep it far below that.
 */
export function sttKeyterms(words: string[], max = 40): string[] {
  const out: string[] = [];
  for (const w of words) {
    const t = w.replace(/[^\p{L}\p{N}' -]/gu, '').trim();
    if (t && !out.some((o) => o.toLowerCase() === t.toLowerCase())) out.push(t);
    if (out.length >= max) break;
  }
  return out;
}
