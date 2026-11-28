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

/** Root mean square of a block of float samples (0 = silence). */
export function rms(buf: Float32Array): number {
  let s = 0;
  for (let i = 0; i < buf.length; i++) s += buf[i]! * buf[i]!;
  return buf.length ? Math.sqrt(s / buf.length) : 0;
}
