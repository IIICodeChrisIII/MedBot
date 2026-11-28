import type { AnamClient } from '@anam-ai/js-sdk';
import { api } from './api';
import { Chunker, PcmResampler, int16ToBytes, rms } from './pcm';

/**
 * The patient's face: an Anam real-time avatar in audio passthrough mode.
 *
 * The voice stays the realtime model's. We tap the patient's audio as it arrives from OpenAI, resample it to
 * 24 kHz PCM and stream it to Anam, which renders the lip-synced face and sends the voice back in sync with it.
 * While a reply goes through the face, the direct OpenAI audio is muted (VoiceClient decides that per reply).
 *
 * The face's own audio output is watched for level, so the voice client knows when the student actually starts and
 * stops hearing the patient (the face adds about half a second): latency, captions and barge-in use that time.
 */

/**
 * Is the face switched on in this browser? Off unless someone switches it on: every face minute comes out of a
 * small Anam allowance that is kept for the presentation (see AGENTS.md).
 */
const FACE_PREF = 'medbot.faceOn';
export function faceWanted(): boolean {
  try {
    return localStorage.getItem(FACE_PREF) === '1';
  } catch {
    return false;
  }
}
export function setFaceWanted(on: boolean) {
  try {
    localStorage.setItem(FACE_PREF, on ? '1' : '0');
  } catch {
    /* private mode */
  }
}

/** What the voice client needs from a face (a fake one in the tests). */
export interface AvatarSink {
  /** Connected, video playing and able to take audio: replies go through the face. */
  readonly ready: boolean;
  /** The patient's audio from the realtime connection. */
  attachSource(stream: MediaStream): void;
  /** A reply starts: forward its audio. */
  begin(): void;
  /**
   * The patient's audio as 24 kHz 16-bit PCM in base64, straight from a WebSocket connection to the realtime model
   * (no tap, no resampling). It arrives faster than it is spoken, so the face's lip-sync look-ahead fills at once.
   */
  pushPcm?(base64: string): void;
  /** The realtime server has sent the whole reply: forward the last bit, then end the sequence (after `tailMs`). */
  finish(tailMs?: number): void;
  /** The student cut in: stop talking now. */
  interrupt(): void;
  /** The patient's mood as a face cue (null = no cue). */
  cue(tag: string | null): void;
  close(): void;
}

export type FaceState = 'off' | 'connecting' | 'live' | 'blocked' | 'failed';

export interface FaceCallbacks {
  state(s: FaceState, detail?: string): void;
  /** The student starts / stops hearing the patient through the face. */
  speech(on: boolean): void;
  log(line: string): void;
}

const OUT_RATE = 24000;
/** Audio sent per message (40 ms): small, so the face gets each bit of the voice soon after it arrives. */
const CHUNK = OUT_RATE * 0.04;
/** Keep forwarding this long after the server says the reply is complete (audio still in the jitter buffer). */
const TAIL_MS = 350;
/** Face audio louder than this counts as speech; quieter for SILENT_MS ends it. */
const SPEECH_RMS = 0.006;
const SILENT_MS = 500;
const MAX_RECONNECTS = 3;
/** "Concurrency limit reached": the last face session is still closing. Wait for it this many times (4 s apart). */
const MAX_BUSY_RETRIES = 6;
const CUE_TAGS = new Set(['happy', 'warm', 'playful', 'laughter', 'curious', 'supportive', 'concerned', 'sad', 'surprised', 'angry', 'distressed']);

/** Copies the input to the main thread in blocks of about 20 ms. */
const TAP_WORKLET = `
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

type AudioInput = ReturnType<AnamClient['createAgentAudioInputStream']>;

export class FaceClient implements AvatarSink {
  private client: AnamClient | null = null;
  private input: AudioInput | null = null;
  private ctx: AudioContext | null = null;
  private source: MediaStream | null = null;
  private tapNodes: AudioNode[] = [];
  private gate = false;
  private tailTimer: ReturnType<typeof setTimeout> | null = null;
  private resampler = new PcmResampler(OUT_RATE);
  private chunker = new Chunker(CHUNK);
  private monitorTimer: ReturnType<typeof setInterval> | null = null;
  private monitoredTrack: string | null = null;
  private outVideo: MediaStream | null = null;
  private outAudio: MediaStream | null = null;
  private extraAudio: HTMLAudioElement | null = null;
  private speaking = false;
  private lastLoud = 0;
  private sessionReady = false;
  private videoPlaying = false;
  private blocked = false;
  private closed = false;
  private reconnects = 0;
  private busyRetries = 0;
  private cueNow: string | null = null;
  private cueSent: string | null = null;
  private generation = 0;
  ready = false;

  constructor(
    private sessionId: string,
    private videoId: string,
    private cb: FaceCallbacks,
  ) {}

  private video(): HTMLVideoElement | null {
    return document.getElementById(this.videoId) as HTMLVideoElement | null;
  }

  /** Leaving or reloading the page: end the face session now, or the plan's one-session limit blocks the next one. */
  private onPageHide = () => this.close();

  async start() {
    if (this.generation === 0) window.addEventListener('pagehide', this.onPageHide);
    const gen = ++this.generation;
    this.ready = false;
    this.sessionReady = false;
    this.videoPlaying = false;
    this.cb.state('connecting');
    const t0 = performance.now();
    try {
      const [sdk, tok] = await Promise.all([
        import('@anam-ai/js-sdk'),
        api.post<{ sessionToken: string; avatarId: string; cue: string | null }>('/api/avatar/token', { sessionId: this.sessionId }),
      ]);
      if (this.closed || gen !== this.generation) return;
      if (tok.cue !== undefined) this.cueNow = tok.cue;
      const { AnamEvent } = sdk;
      const client = sdk.createClient(tok.sessionToken, { disableInputAudio: true, metrics: { disableClientMetrics: true } });
      this.client = client;
      client.addListener(AnamEvent.SESSION_READY, () => {
        if (gen !== this.generation) return;
        this.sessionReady = true;
        this.cb.log(`face: session ready after ${Math.round(performance.now() - t0)} ms`);
        this.updateReady();
      });
      client.addListener(AnamEvent.VIDEO_STREAM_STARTED, (stream) => {
        if (gen !== this.generation) return;
        this.outVideo = stream;
        this.routeOutputAudio();
        // The SDK attaches the stream right after this event; start playback then (with sound, so it may be refused).
        setTimeout(() => {
          this.video()
            ?.play()
            .catch((e: Error) => {
              if (e.name === 'NotAllowedError') this.setBlocked(true);
            });
        }, 0);
      });
      client.addListener(AnamEvent.AUDIO_STREAM_STARTED, (stream) => {
        if (gen !== this.generation) return;
        this.outAudio = stream;
        this.routeOutputAudio();
      });
      client.addListener(AnamEvent.VIDEO_PLAY_STARTED, () => {
        if (gen !== this.generation) return;
        this.videoPlaying = true;
        this.cb.log(`face: video playing after ${Math.round(performance.now() - t0)} ms`);
        this.updateReady();
      });
      client.addListener(AnamEvent.SERVER_WARNING, (msg) => this.cb.log(`face: warning: ${msg}`));
      client.addListener(AnamEvent.CONNECTION_CLOSED, (reason, details) => {
        // Not closed by us: dropped, or ended by Anam (for example at the plan's session length limit).
        if (gen !== this.generation || this.closed) return;
        this.lost(`${String(reason).replace('CONNECTION_CLOSED_CODE_', '').toLowerCase()}${details ? `: ${details}` : ''}`);
      });
      const v = this.video();
      if (!v) throw new Error('no video element for the face');
      v.muted = false;
      await client.streamToVideoElement(this.videoId);
      if (this.closed || gen !== this.generation) return;
      this.input = client.createAgentAudioInputStream({ encoding: 'pcm_s16le', sampleRate: OUT_RATE, channels: 1 });
      this.updateReady();
    } catch (e) {
      if (this.closed || gen !== this.generation) return;
      const msg = (e as Error).message || String(e);
      // The plan allows one face at a time; the previous interview's face takes a few seconds to close on Anam's side.
      if (/concurren/i.test(msg) && this.busyRetries < MAX_BUSY_RETRIES) {
        this.busyRetries += 1;
        this.cb.log(`face: the previous face session is still open; trying again (${this.busyRetries}/${MAX_BUSY_RETRIES})`);
        this.cb.state('connecting', 'waiting');
        void this.client?.stopStreaming().catch(() => undefined);
        this.client = null;
        setTimeout(() => {
          if (!this.closed && gen === this.generation) void this.start();
        }, 4000);
        return;
      }
      this.fail(msg);
    }
  }

  /** Autoplay with sound was refused: the student has to tap the face once. */
  private setBlocked(on: boolean) {
    if (this.blocked === on) return;
    this.blocked = on;
    this.updateReady();
  }

  /** Called from a click: start the video (and its sound) after the browser refused autoplay. */
  async unblock() {
    try {
      await this.video()?.play();
      await this.extraAudio?.play();
      await this.ctx?.resume();
      this.setBlocked(false);
    } catch (e) {
      this.cb.log(`face: still blocked: ${(e as Error).message}`);
    }
  }

  private updateReady() {
    if (this.closed) return;
    const ready = this.sessionReady && this.videoPlaying && !!this.input && !this.blocked;
    this.ready = ready;
    if (ready) {
      this.reconnects = 0;
      this.busyRetries = 0;
      this.sendCue();
    }
    this.cb.state(this.blocked ? 'blocked' : ready ? 'live' : 'connecting');
  }

  private fail(detail: string) {
    this.ready = false;
    this.gate = false;
    this.cb.state('failed', detail);
    this.cb.log(`face: ${detail}`);
  }

  /** The connection dropped (for example at the plan's session length limit): try again a few times. */
  private lost(why: string) {
    const wasReady = this.ready;
    this.ready = false;
    this.gate = false;
    this.stopSpeech();
    this.client = null;
    this.input = null;
    this.outVideo = this.outAudio = null;
    if (this.reconnects < MAX_RECONNECTS) {
      this.reconnects += 1;
      this.cb.log(`face: connection closed (${why}); reconnecting (${this.reconnects}/${MAX_RECONNECTS})`);
      this.cb.state('connecting', wasReady ? 'reconnecting' : undefined);
      setTimeout(() => {
        if (!this.closed) void this.start();
      }, 800);
    } else {
      this.fail(`connection closed (${why})`);
    }
  }

  /** Try again after a failure (the Retry button). */
  retry() {
    if (this.closed) return;
    this.reconnects = 0;
    this.busyRetries = 0;
    void this.client?.stopStreaming().catch(() => undefined);
    this.client = null;
    this.input = null;
    void this.start();
  }

  // ---------------------------------------------------------------- audio in (the patient's voice from OpenAI)

  attachSource(stream: MediaStream) {
    if (this.closed || this.source === stream) return;
    this.source = stream;
    void this.buildTap(stream);
  }

  private audioContext(): AudioContext {
    this.ctx ??= new AudioContext();
    if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => undefined);
    return this.ctx;
  }

  private async buildTap(stream: MediaStream) {
    const ctx = this.audioContext();
    for (const n of this.tapNodes) n.disconnect();
    this.tapNodes = [];
    const src = ctx.createMediaStreamSource(stream);
    const mute = ctx.createGain();
    mute.gain.value = 0;
    mute.connect(ctx.destination);
    const onBlock = (block: Float32Array) => this.onTapBlock(block, ctx.sampleRate);
    try {
      const url = URL.createObjectURL(new Blob([TAP_WORKLET], { type: 'application/javascript' }));
      await ctx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      if (this.source !== stream || this.closed) return;
      const node = new AudioWorkletNode(ctx, 'medbot-tap', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' });
      node.port.onmessage = (e) => onBlock(e.data as Float32Array);
      src.connect(node);
      node.connect(mute);
      this.tapNodes = [src, node, mute];
    } catch (e) {
      // No AudioWorklet (old browser, strict page policy): the deprecated processor still works.
      this.cb.log(`face: audio worklet unavailable (${(e as Error).message}); using a script processor`);
      const sp = ctx.createScriptProcessor(1024, 1, 1);
      sp.onaudioprocess = (ev) => onBlock(ev.inputBuffer.getChannelData(0).slice(0));
      src.connect(sp);
      sp.connect(mute);
      this.tapNodes = [src, sp, mute];
    }
  }

  private onTapBlock(block: Float32Array, rate: number) {
    if (!this.gate || !this.input) return;
    for (const chunk of this.chunker.push(this.resampler.push(block, rate))) this.sendChunk(chunk);
  }

  private sendChunk(chunk: Int16Array) {
    try {
      this.input?.sendAudioChunk(int16ToBytes(chunk));
    } catch (e) {
      this.cb.log(`face: audio send failed: ${(e as Error).message}`);
    }
  }

  begin() {
    if (!this.ready) return;
    if (this.tailTimer) {
      // The next reply follows straight on: keep it in the same sequence.
      clearTimeout(this.tailTimer);
      this.tailTimer = null;
    } else {
      this.resampler.reset();
      this.chunker.clear();
    }
    if (this.ctx?.state === 'suspended') void this.ctx.resume().catch(() => undefined);
    this.gate = true;
  }

  pushPcm(base64: string) {
    if (!this.gate || !this.input || !base64) return;
    try {
      this.input.sendAudioChunk(base64);
    } catch (e) {
      this.cb.log(`face: audio send failed: ${(e as Error).message}`);
    }
  }

  finish(tailMs = TAIL_MS) {
    if (!this.gate) return;
    if (this.tailTimer) clearTimeout(this.tailTimer);
    this.tailTimer = setTimeout(() => {
      this.tailTimer = null;
      this.gate = false;
      const rest = this.chunker.flush();
      if (rest) this.sendChunk(rest);
      try {
        this.input?.endSequence();
      } catch {
        /* closed */
      }
    }, tailMs);
  }

  interrupt() {
    if (this.tailTimer) {
      clearTimeout(this.tailTimer);
      this.tailTimer = null;
    }
    const wasForwarding = this.gate;
    this.gate = false;
    this.chunker.clear();
    this.resampler.reset();
    try {
      if (this.client?.isStreaming()) this.client.interruptPersona();
      if (wasForwarding) this.input?.endSequence();
    } catch (e) {
      this.cb.log(`face: interrupt failed: ${(e as Error).message}`);
    }
    this.stopSpeech();
  }

  // ---------------------------------------------------------------- mood

  cue(tag: string | null) {
    this.cueNow = tag;
    this.sendCue();
  }

  private sendCue() {
    const tag = this.cueNow;
    if (!this.ready || !this.client || !tag || tag === this.cueSent || !CUE_TAGS.has(tag)) return;
    try {
      this.client.sendDirectorNoteCue(tag as Parameters<AnamClient['sendDirectorNoteCue']>[0]);
      this.cueSent = tag;
      this.cb.log(`face: mood cue ${tag}`);
    } catch (e) {
      this.cb.log(`face: cue ${tag} failed: ${(e as Error).message}`);
    }
  }

  // ---------------------------------------------------------------- audio out (what the student hears)

  /**
   * The face's voice normally arrives in the video's own stream, so the video element plays it in sync. If it comes
   * as a separate stream, play that next to the video. Either way, watch its level.
   */
  private routeOutputAudio() {
    const audio = this.outAudio;
    const video = this.outVideo;
    if (!audio || !video) return;
    const ids = new Set(audio.getAudioTracks().map((t) => t.id));
    const inVideo = audio.id === video.id || video.getAudioTracks().some((t) => ids.has(t.id));
    if (!inVideo) {
      this.extraAudio ??= new Audio();
      this.extraAudio.autoplay = true;
      this.extraAudio.srcObject = audio;
      this.extraAudio.play().catch((e: Error) => {
        if (e.name === 'NotAllowedError') this.setBlocked(true);
      });
      this.cb.log('face: voice arrives in its own stream');
    }
    this.watchOutput(inVideo ? video : audio);
  }

  private watchOutput(stream: MediaStream) {
    const track = stream.getAudioTracks()[0];
    if (!track || this.monitoredTrack === track.id) return;
    this.monitoredTrack = track.id;
    const ctx = this.audioContext();
    const an = ctx.createAnalyser();
    an.fftSize = 1024;
    // The stream is also playing in a media element, which Chrome needs before Web Audio gets remote WebRTC audio.
    ctx.createMediaStreamSource(stream).connect(an);
    const buf = new Float32Array(an.fftSize);
    if (this.monitorTimer) clearInterval(this.monitorTimer);
    this.monitorTimer = setInterval(() => {
      an.getFloatTimeDomainData(buf);
      const now = performance.now();
      if (rms(buf) > SPEECH_RMS) {
        this.lastLoud = now;
        if (!this.speaking) {
          this.speaking = true;
          this.cb.speech(true);
        }
      } else if (this.speaking && now - this.lastLoud > SILENT_MS) {
        this.stopSpeech();
      }
    }, 40);
  }

  private stopSpeech() {
    if (!this.speaking) return;
    this.speaking = false;
    this.cb.speech(false);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    window.removeEventListener('pagehide', this.onPageHide);
    this.ready = false;
    this.gate = false;
    if (this.tailTimer) clearTimeout(this.tailTimer);
    if (this.monitorTimer) clearInterval(this.monitorTimer);
    for (const n of this.tapNodes) n.disconnect();
    void this.client?.stopStreaming().catch(() => undefined);
    this.client = null;
    void this.ctx?.close().catch(() => undefined);
    if (this.extraAudio) this.extraAudio.srcObject = null;
    const v = this.video();
    if (v) v.srcObject = null;
    this.cb.state('off');
  }
}
