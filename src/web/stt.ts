import { api } from './api';
import { Chunker, PcmResampler, int16ToBytes, tapStream } from './pcm';

/**
 * The student's words while they are still talking (voice pre-recall). The server classifies the question from these
 * interim transcripts before the student has finished, so the patient's facts are ready when they stop.
 *
 * Deepgram Nova-3 streaming when the server has a key (interim results every few hundred ms, keeps "um" and "uh",
 * knows the case's names as key terms); otherwise the browser's own speech recognition (Chrome).
 */

export interface SttCallbacks {
  /** Everything heard in the current utterance so far (final parts and the latest guess). */
  interim(text: string): void;
  log(line: string): void;
}

export interface LiveStt {
  readonly kind: 'deepgram' | 'browser';
  /** A new utterance starts: forget earlier words and listen. */
  begin(): void;
  /** The utterance is over: its text, as final as the service can make it within `timeoutMs`. */
  finish(timeoutMs?: number): Promise<string>;
  close(): void;
}

/** Deepgram first, the browser's recognition second, nothing (null) if neither works. */
export async function startStt(sessionId: string, mic: MediaStream, cb: SttCallbacks, prefer: 'deepgram' | 'browser' | 'auto' = 'auto'): Promise<LiveStt | null> {
  if (prefer !== 'browser') {
    try {
      const tok = await api.post<{ token: string; model: string; keyterms: string[] }>('/api/stt/token', { sessionId });
      return await DeepgramStt.open(tok, mic, cb);
    } catch (e) {
      cb.log(`live transcript: Deepgram unavailable (${(e as Error).message.slice(0, 120)})`);
      if (prefer === 'deepgram') return null;
    }
  }
  const b = BrowserStt.create(cb);
  if (!b) cb.log('live transcript: no speech recognition in this browser');
  return b;
}

const RATE = 16000;

class DeepgramStt implements LiveStt {
  readonly kind = 'deepgram' as const;
  private finals: string[] = [];
  private guess = '';
  private sending = false;
  private sent = 0;
  private waiters: ((text: string) => void)[] = [];
  private keepAlive: ReturnType<typeof setInterval>;
  private ctx: AudioContext;
  private untap: (() => void) | null = null;
  private resampler = new PcmResampler(RATE);
  private chunker = new Chunker(RATE * 0.04);
  private closed = false;

  private constructor(
    private ws: WebSocket,
    mic: MediaStream,
    private cb: SttCallbacks,
  ) {
    this.ctx = new AudioContext();
    void tapStream(this.ctx, mic, (block, rate) => this.onAudio(block, rate)).then((u) => {
      if (this.closed) u();
      else this.untap = u;
    });
    ws.onmessage = (e) => this.onMessage(e.data);
    ws.onclose = (e) => {
      if (!this.closed) cb.log(`live transcript: Deepgram closed (${e.code}${e.reason ? ` ${e.reason}` : ''})`);
      this.closed = true;
      this.release();
    };
    // An open stream without audio is closed after a few seconds; push-to-talk leaves long gaps.
    this.keepAlive = setInterval(() => {
      if (!this.sending && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'KeepAlive' }));
    }, 4000);
  }

  static async open(tok: { token: string; model: string; keyterms: string[] }, mic: MediaStream, cb: SttCallbacks): Promise<DeepgramStt> {
    const q = new URLSearchParams({
      model: tok.model || 'nova-3',
      language: 'en',
      encoding: 'linear16',
      sample_rate: String(RATE),
      channels: '1',
      interim_results: 'true',
      punctuate: 'true',
      smart_format: 'true',
      filler_words: 'true',
      endpointing: 'false',
    });
    for (const k of tok.keyterms ?? []) q.append('keyterm', k);
    const url = `wss://api.deepgram.com/v1/listen?${q.toString()}`;
    // A short-lived token goes in as a bearer subprotocol (browsers cannot set headers on a WebSocket).
    const ws = await openSocket(url, ['bearer', tok.token]).catch(() => openSocket(url, ['token', tok.token]));
    cb.log(`live transcript: Deepgram ${tok.model} connected`);
    return new DeepgramStt(ws, mic, cb);
  }

  private onAudio(block: Float32Array, rate: number) {
    if (!this.sending || this.ws.readyState !== WebSocket.OPEN) return;
    for (const chunk of this.chunker.push(this.resampler.push(block, rate))) {
      this.ws.send(int16ToBytes(chunk).buffer as ArrayBuffer);
      this.sent += chunk.length;
    }
  }

  private text(): string {
    return [...this.finals, this.guess].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  }

  private onMessage(data: unknown) {
    let m: any;
    try {
      m = JSON.parse(String(data));
    } catch {
      return;
    }
    if (m.type !== 'Results') {
      if (m.type === 'Error') this.cb.log(`live transcript: ${m.description ?? m.message ?? 'error'}`);
      return;
    }
    const t = String(m.channel?.alternatives?.[0]?.transcript ?? '').trim();
    if (m.is_final) {
      if (t) this.finals.push(t);
      this.guess = '';
    } else {
      this.guess = t;
    }
    if (this.sending || this.waiters.length) this.cb.interim(this.text());
    if (m.from_finalize) this.resolve();
  }

  private resolve() {
    const text = this.text();
    for (const w of this.waiters.splice(0)) w(text);
  }

  begin() {
    this.finals = [];
    this.guess = '';
    this.sent = 0;
    this.resampler.reset();
    this.chunker.clear();
    this.sending = true;
  }

  finish(timeoutMs = 700): Promise<string> {
    this.sending = false;
    const rest = this.chunker.flush();
    if (rest && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(int16ToBytes(rest).buffer as ArrayBuffer);
      this.sent += rest.length;
    }
    if (this.sent === 0 || this.ws.readyState !== WebSocket.OPEN) return Promise.resolve(this.text());
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== done);
        resolve(this.text());
      }, timeoutMs);
      const done = (text: string) => {
        clearTimeout(timer);
        resolve(text);
      };
      this.waiters.push(done);
      this.ws.send(JSON.stringify({ type: 'Finalize' }));
    });
  }

  private release() {
    clearInterval(this.keepAlive);
    this.untap?.();
    this.untap = null;
    void this.ctx.close().catch(() => undefined);
    this.resolve();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try {
      if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: 'CloseStream' }));
      this.ws.close();
    } catch {
      /* closed */
    }
    this.release();
  }
}

function openSocket(url: string, protocols: string[]): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, protocols);
    ws.binaryType = 'arraybuffer';
    const t = setTimeout(() => {
      ws.close();
      reject(new Error('timeout'));
    }, 6000);
    ws.onopen = () => {
      clearTimeout(t);
      resolve(ws);
    };
    ws.onerror = () => {
      clearTimeout(t);
      reject(new Error('could not connect'));
    };
  });
}

type Recognition = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((e: any) => void) | null;
  onend: (() => void) | null;
  onerror: ((e: any) => void) | null;
};

/**
 * Chrome's speech recognition (sent to Google by the browser). Runs continuously; an utterance is the results after
 * `begin()`. `finish()` stops it, which makes the pending words final at once, and it starts again by itself.
 */
class BrowserStt implements LiveStt {
  readonly kind = 'browser' as const;
  private rec: Recognition;
  private results: { text: string; final: boolean }[] = [];
  private base = 0;
  private running = false;
  private closed = false;
  private waiters: (() => void)[] = [];

  private constructor(
    Ctor: new () => Recognition,
    private cb: SttCallbacks,
  ) {
    this.rec = new Ctor();
    this.rec.continuous = true;
    this.rec.interimResults = true;
    this.rec.lang = 'en-US';
    this.rec.onresult = (e) => {
      const list: { text: string; final: boolean }[] = [];
      for (let i = 0; i < e.results.length; i++) list.push({ text: String(e.results[i][0]?.transcript ?? ''), final: !!e.results[i].isFinal });
      this.results = list;
      this.cb.interim(this.text());
    };
    this.rec.onerror = (e) => {
      if (e?.error && e.error !== 'no-speech' && e.error !== 'aborted') this.cb.log(`live transcript (browser): ${e.error}`);
    };
    this.rec.onend = () => {
      this.running = false;
      for (const w of this.waiters.splice(0)) w();
      if (!this.closed) this.start();
    };
    this.start();
  }

  static create(cb: SttCallbacks): BrowserStt | null {
    const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
    const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!Ctor) return null;
    cb.log('live transcript: browser speech recognition');
    return new BrowserStt(Ctor, cb);
  }

  private start() {
    if (this.running || this.closed) return;
    try {
      this.results = [];
      this.base = 0;
      this.rec.start();
      this.running = true;
    } catch {
      /* already started */
    }
  }

  private text(): string {
    return this.results
      .slice(this.base)
      .map((r) => r.text)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  begin() {
    this.base = this.results.length;
    this.start();
  }

  finish(timeoutMs = 900): Promise<string> {
    if (!this.running) return Promise.resolve(this.text());
    return new Promise((resolve) => {
      const text = () => this.text();
      const t = setTimeout(() => resolve(text()), timeoutMs);
      this.waiters.push(() => {
        clearTimeout(t);
        resolve(text());
      });
      try {
        this.rec.stop();
      } catch {
        clearTimeout(t);
        resolve(text());
      }
    });
  }

  close() {
    this.closed = true;
    try {
      this.rec.abort();
    } catch {
      /* closed */
    }
  }
}
