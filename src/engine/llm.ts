import type { z } from 'zod';
import { textCost } from './pricing';

/**
 * Provider interface. Every LLM call in the engine goes through here.
 * Each call site passes a deterministic `mock` implementation, so the whole app, the tests and the harness
 * run without an API key (MockProvider just runs the mock and estimates tokens).
 */

export type Purpose = 'gate' | 'patient' | 'ledger' | 'feedback' | 'student' | 'judge' | 'casegen' | 'coach' | 'note' | 'viva' | 'hint';

export interface Usage {
  purpose: Purpose;
  model: string;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  costUsd: number;
  ms: number;
  mock: boolean;
}

export interface Msg {
  role: 'user' | 'assistant';
  content: string;
}

export interface StructuredRequest<T> {
  purpose: Purpose;
  system: string;
  input: string | Msg[];
  schema: z.ZodType<T>;
  name: string;
  maxOutputTokens?: number;
  /** Per-request timeout (default 30 s). Long generations such as case drafting need more. */
  timeoutMs?: number;
  /**
   * OpenAI priority processing: same model and answer, served faster (measured for the gate: median 1.39 s to 0.77 s)
   * at a higher price per token. Used where a person waits for the result (the gate before a voice answer).
   */
  priority?: boolean;
  mock: () => T;
}

export interface TextRequest {
  purpose: Purpose;
  system: string;
  input: string | Msg[];
  maxOutputTokens?: number;
  mock: () => string;
}

export interface LLM {
  readonly kind: 'openai' | 'mock';
  readonly model: string;
  structured<T>(req: StructuredRequest<T>): Promise<{ data: T; usage: Usage }>;
  text(req: TextRequest): Promise<{ text: string; usage: Usage }>;
}

function estimateTokens(s: string): number {
  return Math.ceil(s.length / 4);
}
function inputText(input: string | Msg[]): string {
  return typeof input === 'string' ? input : input.map((m) => m.content).join('\n');
}

export class MockProvider implements LLM {
  readonly kind = 'mock' as const;
  readonly model = 'mock';
  async structured<T>(req: StructuredRequest<T>): Promise<{ data: T; usage: Usage }> {
    const t0 = Date.now();
    const data = req.schema.parse(req.mock());
    const inTok = estimateTokens(req.system + inputText(req.input));
    const outTok = estimateTokens(JSON.stringify(data));
    return { data, usage: { purpose: req.purpose, model: 'mock', inputTokens: inTok, cachedTokens: 0, outputTokens: outTok, costUsd: 0, ms: Date.now() - t0, mock: true } };
  }
  async text(req: TextRequest): Promise<{ text: string; usage: Usage }> {
    const t0 = Date.now();
    const text = req.mock();
    const inTok = estimateTokens(req.system + inputText(req.input));
    return { text, usage: { purpose: req.purpose, model: 'mock', inputTokens: inTok, cachedTokens: 0, outputTokens: estimateTokens(text), costUsd: 0, ms: Date.now() - t0, mock: true } };
  }
}

/** Reasoning effort to try per model family, most preferred first. undefined = do not send the parameter. */
function effortCandidates(model: string): (string | undefined)[] {
  if (/^gpt-6/.test(model)) return ['none', 'low', undefined];
  if (/^gpt-5/.test(model)) return ['minimal', 'none', 'low', undefined];
  if (/^o\d/.test(model)) return ['low', undefined];
  return [undefined];
}

export const TEXT_MODEL_PREFERENCE = ['gpt-6-luna', 'gpt-5-nano', 'gpt-5.4-nano', 'gpt-4.1-mini', 'gpt-4o-mini', 'gpt-5-mini', 'gpt-5.6-luna'];

export interface OpenAIProviderOptions {
  apiKey: string;
  model: string;
  baseURL?: string;
}

/** Real provider: OpenAI Responses API with strict JSON-schema structured outputs. */
export class OpenAIProvider implements LLM {
  readonly kind = 'openai' as const;
  readonly model: string;
  private client: any;
  private effortIdx = 0;
  private ready: Promise<void>;

  constructor(opts: OpenAIProviderOptions) {
    this.model = opts.model;
    this.ready = (async () => {
      const mod = await import('openai');
      const OpenAI = mod.default;
      this.client = new OpenAI({ apiKey: opts.apiKey, baseURL: opts.baseURL, maxRetries: 2, timeout: 30_000 });
    })();
  }

  private reasoningParam(): Record<string, unknown> {
    const e = effortCandidates(this.model)[this.effortIdx];
    return e === undefined ? {} : { reasoning: { effort: e } };
  }

  /** Priority processing refused once (model or account without it): stop asking for it. */
  private noPriority = false;

  private async call(body: Record<string, unknown>, timeoutMs = 30_000): Promise<any> {
    await this.ready;
    const cands = effortCandidates(this.model);
    for (;;) {
      const b = this.noPriority && 'service_tier' in body ? (({ service_tier: _t, ...rest }) => rest)(body) : body;
      try {
        return await this.client.responses.create({ model: this.model, ...this.reasoningParam(), ...b }, { timeout: timeoutMs, maxRetries: timeoutMs > 30_000 ? 0 : 2 });
      } catch (err: any) {
        const msg = String(err?.message ?? err);
        if (err?.status === 400 && /reasoning|effort/i.test(msg) && this.effortIdx < cands.length - 1) {
          this.effortIdx += 1;
          continue;
        }
        if (err?.status === 400 && /service_tier|priority/i.test(msg) && !this.noPriority && 'service_tier' in body) {
          this.noPriority = true;
          continue;
        }
        throw err;
      }
    }
  }

  private usageFrom(purpose: Purpose, res: any, t0: number): Usage {
    const u = res?.usage ?? {};
    const inputTokens = u.input_tokens ?? 0;
    const cachedTokens = u.input_tokens_details?.cached_tokens ?? 0;
    const outputTokens = u.output_tokens ?? 0;
    // Priority processing costs more per token (estimate: twice the standard price).
    const tier = /priority|fast/.test(String(res?.service_tier ?? '')) ? 2 : 1;
    return { purpose, model: this.model, inputTokens, cachedTokens, outputTokens, costUsd: tier * textCost(this.model, inputTokens, cachedTokens, outputTokens), ms: Date.now() - t0, mock: false };
  }

  async structured<T>(req: StructuredRequest<T>): Promise<{ data: T; usage: Usage }> {
    const t0 = Date.now();
    const { zodTextFormat } = await import('openai/helpers/zod');
    const res = await this.call({
      instructions: req.system,
      input: req.input,
      text: { format: zodTextFormat(req.schema as any, req.name) },
      max_output_tokens: req.maxOutputTokens ?? 1200,
      store: false,
      ...(req.priority ? { service_tier: 'priority' } : {}),
    }, req.timeoutMs);
    const raw = outputText(res);
    let data: T;
    try {
      data = req.schema.parse(JSON.parse(raw));
    } catch (e) {
      throw new Error(`structured output for ${req.name} did not validate: ${(e as Error).message}; raw=${raw.slice(0, 300)}`);
    }
    return { data, usage: this.usageFrom(req.purpose, res, t0) };
  }

  async text(req: TextRequest): Promise<{ text: string; usage: Usage }> {
    const t0 = Date.now();
    const res = await this.call({ instructions: req.system, input: req.input, max_output_tokens: req.maxOutputTokens ?? 400, store: false });
    return { text: outputText(res).trim(), usage: this.usageFrom(req.purpose, res, t0) };
  }
}

function outputText(res: any): string {
  if (typeof res?.output_text === 'string' && res.output_text.length > 0) return res.output_text;
  const parts: string[] = [];
  for (const item of res?.output ?? []) {
    if (item?.type !== 'message') continue;
    for (const c of item.content ?? []) {
      if (c?.type === 'output_text' && typeof c.text === 'string') parts.push(c.text);
      if (c?.type === 'refusal') throw new Error(`model refused: ${c.refusal}`);
    }
  }
  return parts.join('');
}

/** Pick the first preferred text model the key allows. */
export async function resolveTextModel(apiKey: string, override?: string): Promise<string> {
  if (override) return override;
  try {
    const res = await fetch('https://api.openai.com/v1/models', { headers: { Authorization: `Bearer ${apiKey}` } });
    if (!res.ok) return TEXT_MODEL_PREFERENCE[0]!;
    const json = (await res.json()) as { data?: { id: string }[] };
    const ids = new Set((json.data ?? []).map((m) => m.id));
    return TEXT_MODEL_PREFERENCE.find((m) => ids.has(m)) ?? TEXT_MODEL_PREFERENCE[0]!;
  } catch {
    return TEXT_MODEL_PREFERENCE[0]!;
  }
}

export async function listModels(apiKey: string): Promise<string[]> {
  const res = await fetch('https://api.openai.com/v1/models', { headers: { Authorization: `Bearer ${apiKey}` } });
  if (!res.ok) throw new Error(`GET /v1/models failed: ${res.status}`);
  const json = (await res.json()) as { data?: { id: string }[] };
  return (json.data ?? []).map((m) => m.id).sort();
}

/** Build the provider from environment variables (server, CLI and harness share this). */
export async function providerFromEnv(env: NodeJS.ProcessEnv = process.env, forceMock = false): Promise<LLM> {
  const key = env.OPENAI_API_KEY?.trim();
  if (forceMock || env.FRANK_MOCK === '1' || !key) return new MockProvider();
  const model = await resolveTextModel(key, env.OPENAI_TEXT_MODEL?.trim() || undefined);
  return new OpenAIProvider({ apiKey: key, model });
}
