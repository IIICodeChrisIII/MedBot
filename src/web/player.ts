/**
 * Plays the patient's voice when it arrives as raw 24 kHz PCM over a WebSocket (and does not go through the face).
 * WebRTC plays audio by itself and reports when a reply starts and stops being heard; here we schedule the chunks
 * ourselves and report the same moments (started / stopped / cleared), so the voice client's timing logic stays the
 * same. We also know exactly how much of a reply was heard when the student cuts in.
 */

const RATE = 24000;

interface Reply {
  id: string;
  startAt: number;
  endAt: number;
  ended: boolean;
  started: boolean;
}

export interface PlayerEvents {
  started(responseId: string): void;
  stopped(responseId: string): void;
  cleared(responseId: string): void;
}

export class PcmPlayer {
  private ctx: AudioContext;
  private gain: GainNode;
  private sources = new Set<AudioBufferSourceNode>();
  private nextAt = 0;
  private replies: Reply[] = [];
  private ticker: ReturnType<typeof setInterval> | null = null;

  constructor(private ev: PlayerEvents) {
    this.ctx = new AudioContext();
    this.gain = this.ctx.createGain();
    this.gain.connect(this.ctx.destination);
  }

  /** Queue a chunk of a reply (chunks of one reply play back to back; a new reply follows the last one). */
  push(responseId: string, pcm: Int16Array) {
    if (!pcm.length) return;
    if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => undefined);
    const buf = this.ctx.createBuffer(1, pcm.length, RATE);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i]! / 0x8000;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.gain);
    const at = Math.max(this.ctx.currentTime + 0.03, this.nextAt);
    src.start(at);
    src.onended = () => this.sources.delete(src);
    this.sources.add(src);
    this.nextAt = at + buf.duration;
    let r = this.replies.find((x) => x.id === responseId);
    if (!r) {
      r = { id: responseId, startAt: at, endAt: this.nextAt, ended: false, started: false };
      this.replies.push(r);
    }
    r.endAt = this.nextAt;
    this.tick();
  }

  /** No more audio will come for this reply: report "stopped" once it has played out. */
  end(responseId: string) {
    const r = this.replies.find((x) => x.id === responseId);
    if (r) r.ended = true;
    this.tick();
  }

  /** Milliseconds of the reply now playing that have been heard (0 if none is playing). */
  playedMs(): number {
    const now = this.ctx.currentTime;
    const r = this.replies.find((x) => x.started && now < x.endAt) ?? this.replies.find((x) => x.started);
    return r ? Math.max(0, Math.round((Math.min(now, r.endAt) - r.startAt) * 1000)) : 0;
  }

  /** Stop at once (the student cut in). Returns how much of the current reply was heard. */
  clear(): number {
    const heard = this.playedMs();
    for (const s of this.sources) {
      try {
        s.stop();
      } catch {
        /* not started */
      }
    }
    this.sources.clear();
    this.nextAt = 0;
    const cleared = this.replies.filter((r) => r.started).map((r) => r.id);
    this.replies = [];
    this.stopTicker();
    // Like WebRTC's output_audio_buffer.cleared, the event follows the call.
    setTimeout(() => cleared.forEach((id) => this.ev.cleared(id)), 0);
    return heard;
  }

  private tick() {
    const now = this.ctx.currentTime;
    for (const r of [...this.replies]) {
      if (!r.started && now >= r.startAt) {
        r.started = true;
        this.ev.started(r.id);
      }
      if (r.started && r.ended && now >= r.endAt) {
        this.replies = this.replies.filter((x) => x !== r);
        this.ev.stopped(r.id);
      }
    }
    if (this.replies.length && !this.ticker) this.ticker = setInterval(() => this.tick(), 20);
    if (!this.replies.length) this.stopTicker();
  }

  private stopTicker() {
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = null;
  }

  close() {
    this.clear();
    void this.ctx.close().catch(() => undefined);
  }
}
