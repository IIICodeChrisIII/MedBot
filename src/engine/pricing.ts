/** USD per 1M tokens (Standard tier), from developers.openai.com/api/docs/pricing on 2026-11-28. */
export const TEXT_PRICES: Record<string, { input: number; cached: number; output: number }> = {
  'gpt-6-luna': { input: 0.1, cached: 0.01, output: 0.5 },
  'gpt-5.6-luna': { input: 0.2, cached: 0.02, output: 1.2 },
  'gpt-5.4-nano': { input: 0.2, cached: 0.02, output: 1.25 },
  'gpt-5.4-mini': { input: 0.75, cached: 0.075, output: 4.5 },
  'gpt-5-nano': { input: 0.05, cached: 0.005, output: 0.4 },
  'gpt-5-mini': { input: 0.25, cached: 0.025, output: 2.0 },
  'gpt-4.1-mini': { input: 0.4, cached: 0.1, output: 1.6 },
  'gpt-4o-mini': { input: 0.15, cached: 0.075, output: 0.6 },
  mock: { input: 0.1, cached: 0.01, output: 0.5 },
};

export const REALTIME_PRICES: Record<string, { audioIn: number; audioCached: number; audioOut: number; textIn: number; textCached: number; textOut: number }> = {
  'gpt-realtime-2.1': { audioIn: 32, audioCached: 0.4, audioOut: 64, textIn: 4, textCached: 0.4, textOut: 24 },
  'gpt-realtime-2.1-mini': { audioIn: 10, audioCached: 0.3, audioOut: 20, textIn: 0.6, textCached: 0.06, textOut: 2.4 },
  'gpt-realtime-2': { audioIn: 32, audioCached: 0.4, audioOut: 64, textIn: 4, textCached: 0.4, textOut: 24 },
  'gpt-realtime': { audioIn: 32, audioCached: 0.4, audioOut: 64, textIn: 4, textCached: 0.4, textOut: 16 },
  'gpt-realtime-mini': { audioIn: 10, audioCached: 0.3, audioOut: 20, textIn: 0.6, textCached: 0.06, textOut: 2.4 },
};

export function textCost(model: string, inputTokens: number, cachedTokens: number, outputTokens: number): number {
  const p = TEXT_PRICES[model] ?? TEXT_PRICES['gpt-5-mini']!;
  const uncached = Math.max(0, inputTokens - cachedTokens);
  return (uncached * p.input + cachedTokens * p.cached + outputTokens * p.output) / 1e6;
}

export interface RealtimeUsage {
  input_tokens?: number;
  output_tokens?: number;
  input_token_details?: { audio_tokens?: number; text_tokens?: number; cached_tokens?: number; cached_tokens_details?: { audio_tokens?: number; text_tokens?: number } };
  output_token_details?: { audio_tokens?: number; text_tokens?: number };
}

export function realtimeCost(model: string, u: RealtimeUsage): number {
  const p = REALTIME_PRICES[model] ?? REALTIME_PRICES['gpt-realtime-2.1']!;
  const inD = u.input_token_details ?? {};
  const outD = u.output_token_details ?? {};
  const cachedAudio = inD.cached_tokens_details?.audio_tokens ?? 0;
  const cachedText = inD.cached_tokens_details?.text_tokens ?? (inD.cached_tokens ?? 0) - cachedAudio;
  const audioIn = Math.max(0, (inD.audio_tokens ?? 0) - cachedAudio);
  const textIn = Math.max(0, (inD.text_tokens ?? 0) - Math.max(0, cachedText));
  return (
    (audioIn * p.audioIn +
      cachedAudio * p.audioCached +
      textIn * p.textIn +
      Math.max(0, cachedText) * p.textCached +
      (outD.audio_tokens ?? 0) * p.audioOut +
      (outD.text_tokens ?? 0) * p.textOut) /
    1e6
  );
}
