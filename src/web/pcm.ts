/**
 * Turns the browser's audio (float samples at the audio context's rate, usually 48 kHz) into 16-bit little-endian
 * PCM at a fixed rate (24 kHz for the face service). Linear interpolation; the position between input blocks is
 * carried over, so a stream cut into blocks resamples exactly like the whole stream at once.
 */
export class PcmResampler {
  /** Position of the next output sample, in input samples, relative to the start of the current block. */
  private pos = 0;
  /** Last input sample of the previous block (interpolation across the block boundary). */
  private prev = 0;
  private started = false;

  constructor(readonly outRate = 24000) {}

  reset() {
    this.pos = 0;
    this.prev = 0;
    this.started = false;
  }

  /** Resample one block. Returns the output samples it completes (possibly none). */
  push(input: Float32Array, inRate: number): Int16Array {
    if (input.length === 0) return new Int16Array(0);
    const step = inRate / this.outRate;
    if (!this.started) {
      this.started = true;
      this.prev = input[0]!;
      this.pos = 0;
    }
    // Sample i of this block is input[i]; sample -1 is the previous block's last one.
    const out: number[] = [];
    while (this.pos < input.length - 1 + 1e-9) {
      const i = Math.floor(this.pos);
      const frac = this.pos - i;
      const a = i < 0 ? this.prev : input[i]!;
      const b = i + 1 < 0 ? this.prev : (input[i + 1] ?? input[i]!);
      out.push(toInt16(a + (b - a) * frac));
      this.pos += step;
    }
    this.pos -= input.length;
    this.prev = input[input.length - 1]!;
    return Int16Array.from(out);
  }
}

export function toInt16(v: number): number {
  const c = Math.max(-1, Math.min(1, v));
  return c < 0 ? Math.round(c * 0x8000) : Math.round(c * 0x7fff);
}

/** Collects samples and hands them out in chunks of at least `size` samples (the last one on flush). */
export class Chunker {
  private parts: Int16Array[] = [];
  private n = 0;

  constructor(private size: number) {}

  push(samples: Int16Array): Int16Array[] {
    if (samples.length) {
      this.parts.push(samples);
      this.n += samples.length;
    }
    return this.n >= this.size ? [this.take()] : [];
  }

  flush(): Int16Array | null {
    return this.n > 0 ? this.take() : null;
  }

  clear() {
    this.parts = [];
    this.n = 0;
  }

  private take(): Int16Array {
    const all = new Int16Array(this.n);
    let o = 0;
    for (const p of this.parts) {
      all.set(p, o);
      o += p.length;
    }
    this.clear();
    return all;
  }
}

/** Little-endian bytes of 16-bit samples (what pcm_s16le means on the wire, whatever the machine's byte order). */
export function int16ToBytes(samples: Int16Array): Uint8Array {
  const out = new Uint8Array(samples.length * 2);
  const dv = new DataView(out.buffer);
  for (let i = 0; i < samples.length; i++) dv.setInt16(i * 2, samples[i]!, true);
  return out;
}

/** Base64 of raw bytes (what JSON audio events carry). */
export function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** 16-bit little-endian PCM samples from base64. */
export function base64ToInt16(b64: string): Int16Array {
  const bin = atob(b64);
  const n = bin.length >> 1;
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const v = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8);
    out[i] = v >= 0x8000 ? v - 0x10000 : v;
  }
  return out;
}

/** Copies the input to the main thread in blocks of about 20 ms. */
export const TAP_WORKLET = `
class MedbotTap extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(1024); this.n = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      for (let i = 0; i < ch.length; i++) {
        this.buf[this.n++] = ch[i];
        if (this.n === this.buf.length) { this.port.postMessage(this.buf.slice(0)); this.n = 0; }
      }
    }
    return true;
  }
}
registerProcessor('medbot-tap', MedbotTap);
`;

const tapModules = new WeakMap<BaseAudioContext, Promise<void>>();

/**
 * Taps a stream's audio: `onBlock` gets float blocks at the context's rate. Silent output (the tap must reach the
 * destination to run). Falls back to the deprecated ScriptProcessor where AudioWorklet is unavailable.
 */
export async function tapStream(ctx: AudioContext, stream: MediaStream, onBlock: (block: Float32Array, rate: number) => void): Promise<() => void> {
  const src = ctx.createMediaStreamSource(stream);
  const mute = ctx.createGain();
  mute.gain.value = 0;
  mute.connect(ctx.destination);
  try {
    let mod = tapModules.get(ctx);
    if (!mod) {
      const url = URL.createObjectURL(new Blob([TAP_WORKLET], { type: 'application/javascript' }));
      mod = ctx.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url));
      tapModules.set(ctx, mod);
    }
    await mod;
    const node = new AudioWorkletNode(ctx, 'medbot-tap', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' });
    node.port.onmessage = (e) => onBlock(e.data as Float32Array, ctx.sampleRate);
    src.connect(node);
    node.connect(mute);
    return () => {
      src.disconnect();
      node.disconnect();
      mute.disconnect();
    };
  } catch {
    const sp = ctx.createScriptProcessor(1024, 1, 1);
    sp.onaudioprocess = (ev) => onBlock(ev.inputBuffer.getChannelData(0).slice(0), ctx.sampleRate);
    src.connect(sp);
    sp.connect(mute);
    return () => {
      src.disconnect();
      sp.disconnect();
      mute.disconnect();
    };
  }
}

/** Root mean square of a block of float samples (0 = silence). */
export function rms(buf: Float32Array): number {
  let s = 0;
  for (let i = 0; i < buf.length; i++) s += buf[i]! * buf[i]!;
  return buf.length ? Math.sqrt(s / buf.length) : 0;
}
