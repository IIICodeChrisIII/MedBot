import { api } from './api';
import { FaceClient, type AvatarSink, type FaceState } from './face';

/**
 * Browser side of voice mode: OpenAI Realtime speech-to-speech over WebRTC with an ephemeral key from our
 * server. The realtime model asks our server what the patient may say (recall tool); every completed
 * transcript goes to the server, which updates trust/emotion and the ledger and returns new instructions.
 *
 * The client keeps its own list of conversation items in the order the realtime server reports them, so the
 * captions are right while transcripts are still arriving (a student transcript often completes after the
 * patient has started answering). Finished items are sent to our server strictly in that order, one at a time,
 * so the saved transcript has the same order and two requests never change the session at once.
 *
 * With a face (face.ts), each reply whose audio starts while the face is ready goes through the face instead of
 * straight to the speaker. The student then hears it about half a second later, so latency, barge-in and "has
 * been heard" follow the face's own audio, not the realtime server's events.
 */

export type VoiceStatus = 'idle' | 'connecting' | 'live' | 'error' | 'closed';
export type MicKind = 'headset' | 'laptop';

const MIC_CONSTRAINTS: MediaStreamConstraints = { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } };

/**
 * Pre-warm: ask for the microphone while the student is still on the picker, so pressing Start does not wait for
 * the permission prompt. An unused stream is released after a minute.
 */
let warm: { stream: Promise<MediaStream>; timer: ReturnType<typeof setTimeout> } | null = null;
export function prewarmVoice() {
  if (warm || !navigator.mediaDevices?.getUserMedia) return;
  const stream = navigator.mediaDevices.getUserMedia(MIC_CONSTRAINTS);
  const timer = setTimeout(() => {
    stream.then((s) => s.getTracks().forEach((t) => t.stop())).catch(() => undefined);
    warm = null;
  }, 60_000);
  warm = { stream, timer };
  stream.catch(() => {
    clearTimeout(timer);
    warm = null;
  });
}
function takeWarmMic(): Promise<MediaStream> | null {
  if (!warm) return null;
  clearTimeout(warm.timer);
  const s = warm.stream;
  warm = null;
  return s;
}

export interface LiveItem {
  id: string;
  role: 'student' | 'patient';
  text: string;
  /** Transcript complete (or given up on). */
  final: boolean;
  /** Patient was cut off: text trimmed to roughly what was heard. */
  interrupted?: boolean;
  /** Transcription failed or came back empty. */
  failed?: boolean;
  /** Index of the saved turn on our server, once saved. */
  serverIndex?: number;
}

export interface VoiceCallbacks {
  status(s: VoiceStatus, detail?: string): void;
  items(items: LiveItem[]): void;
  latency(ms: number): void;
  speaking(who: 'patient' | 'student' | null): void;
  level(v: number): void;
  log(line: string): void;
  /** The patient's face (only when one was asked for with setFace). */
  face?(state: FaceState, detail?: string): void;
}

export interface VoiceOptions {
  pushToTalk: boolean;
  eagerness: 'low' | 'medium' | 'high' | 'auto';
  mic: MicKind;
}

interface Item extends LiveItem {
  posted: boolean;
  /** Student spoke while the patient was talking. */
  interruption?: boolean;
  latencyMs?: number;
  heardMs?: number;
  responseId?: string;
  waitingSince?: number;
  /** Patient items: some of the audio reached the speaker. */
  audioStarted?: boolean;
  /** Patient items: the audio played to the end (or was cut off), so the caption will not change any more. */
  playedOut?: boolean;
  /** Patient items: when the realtime server finished the response. */
  doneAt?: number;
}

/** Fallback speaking rate before we have measured the voice (words per second at speed 1). */
const DEFAULT_WPS = 2.9;
/** A transcript that has not arrived after this long no longer holds up the items after it. */
const STUCK_MS = 7000;
/** The face has not started speaking this long after a reply's audio began: play the voice directly instead. */
const FACE_SILENT_GIVE_UP_MS = 3500;
/** Assumed delay of the face before it has been measured. */
const FACE_DELAY_GUESS_MS = 700;

export class VoiceClient {
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private mic: MediaStream | null = null;
  private audioEl: HTMLAudioElement | null = null;
  private ctx: AudioContext | null = null;
  private raf = 0;
  private lastVoiceAt = 0;
  private turnEndAt = 0;
  private awaitingFirstAudio = false;
  private patientAudioStart = 0;
  private patientSpeaking = false;
  private studentStartedDuringPatient = false;
  private assistantItemId: string | null = null;
  private list: Item[] = [];
  private byId = new Map<string, Item>();
  private posting = false;
  private stuckTimer: ReturnType<typeof setTimeout> | null = null;
  private model = '';
  private closed = false;
  private pendingCalls = 0;
  /** A response is being generated (between response.created and response.done): only then can it be cancelled. */
  private responseActive = false;
  private transcription: Record<string, unknown> | null = null;
  private speed = 1;
  /** Measured speaking rate of this voice (words per second), from replies that played to the end. */
  private wps = 0;
  private playing: { responseId: string; start: number } | null = null;
  /** The reply whose audio started last (kept after the server has finished sending it). */
  private replyId: string | null = null;
  // The face (see face.ts)
  private face: FaceClient | null = null;
  private avatar: AvatarSink | null = null;
  private remote: MediaStream | null = null;
  /** The current reply goes through the face (decided when its audio starts). */
  private viaFace = false;
  /** When the student started hearing the current reply (the face's own audio when it goes through the face). */
  private heardStart: number | null = null;
  private faceSpeaking = false;
  /** Measured delay between the realtime audio and the face saying it. */
  private faceDelay = 0;
  private faceWatch: ReturnType<typeof setTimeout> | null = null;
  private faceEnd: ReturnType<typeof setTimeout> | null = null;
  noMic = false;

  constructor(
    private sessionId: string,
    private opts: VoiceOptions,
    private cb: VoiceCallbacks,
  ) {}

  async connect() {
    this.cb.status('connecting');
    // Microphone and ephemeral key in parallel (the mic may already be warm from the picker).
    const micP = takeWarmMic() ?? navigator.mediaDevices.getUserMedia(MIC_CONSTRAINTS);
    micP.catch(() => undefined);
    try {
      const tok = await api.post<{ value: string; model: string; transcription: Record<string, unknown> | null; speed?: number }>('/api/realtime/token', {
        sessionId: this.sessionId,
        eagerness: this.opts.eagerness,
        pushToTalk: this.opts.pushToTalk,
        mic: this.opts.mic,
      });
      if (this.closed) {
        micP.then((s) => s.getTracks().forEach((t) => t.stop())).catch(() => undefined);
        return;
      }
      this.model = tok.model;
      this.transcription = tok.transcription;
      this.speed = tok.speed ?? 1;
      try {
        this.mic = await micP;
      } catch (e) {
        // No microphone (or permission denied): keep voice output and let the student type.
        this.cb.log(`no microphone (${(e as Error).name}); typed questions still get a spoken answer`);
        const ctx = new AudioContext();
        const dest = ctx.createMediaStreamDestination();
        const osc = ctx.createConstantSource();
        osc.offset.value = 0;
        osc.connect(dest);
        osc.start();
        this.mic = dest.stream;
        this.noMic = true;
      }
      if (this.closed) {
        this.mic.getTracks().forEach((t) => t.stop());
        return;
      }
      const track = this.mic.getAudioTracks()[0]!;
      track.enabled = !this.opts.pushToTalk;
      this.startMeter(this.mic);

      const pc = new RTCPeerConnection();
      this.pc = pc;
      this.audioEl = new Audio();
      this.audioEl.autoplay = true;
      pc.ontrack = (e) => {
        const stream = e.streams[0]!;
        this.remote = stream;
        // Muted while a reply goes through the face, but always attached: Chrome only lets Web Audio (the face's
        // tap) read remote WebRTC audio that a media element is playing.
        if (this.audioEl) this.audioEl.srcObject = stream;
        this.avatar?.attachSource(stream);
      };
      pc.addTrack(track, this.mic);
      const dc = pc.createDataChannel('oai-events');
      this.dc = dc;
      dc.onopen = () => {
        this.cb.status('live');
        this.cb.log(`connected · ${this.model} · transcriber ${String(this.transcription?.model ?? '?')}`);
      };
      dc.onclose = () => {
        if (!this.closed) this.cb.status('closed', 'data channel closed');
      };
      dc.onmessage = (e) => {
        if (!this.closed) void this.onEvent(JSON.parse(e.data));
      };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed') this.cb.status('error', 'WebRTC connection failed');
      };

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const res = await fetch('https://api.openai.com/v1/realtime/calls', {
        method: 'POST',
        body: offer.sdp,
        headers: { Authorization: `Bearer ${tok.value}`, 'Content-Type': 'application/sdp' },
      });
      if (!res.ok) throw new Error(`SDP exchange failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
      if (this.closed) return;
      await pc.setRemoteDescription({ type: 'answer', sdp: await res.text() });
    } catch (e) {
      // The mic was opened early; release it if the key request failed before we took it over.
      if (!this.mic) micP.then((s) => s.getTracks().forEach((t) => t.stop())).catch(() => undefined);
      if (this.closed) return;
      this.close();
      this.cb.status('error', (e as Error).message);
    }
  }

  private send(ev: Record<string, unknown>) {
    if (this.dc?.readyState === 'open') this.dc.send(JSON.stringify(ev));
  }

  private startMeter(stream: MediaStream) {
    try {
      this.ctx = new AudioContext();
      const src = this.ctx.createMediaStreamSource(stream);
      const an = this.ctx.createAnalyser();
      an.fftSize = 512;
      src.connect(an);
      const buf = new Float32Array(an.fftSize);
      const loop = () => {
        an.getFloatTimeDomainData(buf);
        let sum = 0;
        for (const v of buf) sum += v * v;
        const rms = Math.sqrt(sum / buf.length);
        const level = Math.min(1, rms * 8);
        if (level > 0.12) this.lastVoiceAt = performance.now();
        this.cb.level(level);
        this.raf = requestAnimationFrame(loop);
      };
      loop();
    } catch {
      /* the meter is cosmetic */
    }
  }

  // ---------------------------------------------------------------- items

  private emitItems() {
    if (this.closed) return;
    this.cb.items(this.list.filter((i) => !(i.failed && !i.text)).map(({ id, role, text, final, interrupted, failed, serverIndex }) => ({ id, role, text, final, interrupted, failed, serverIndex })));
  }

  /** Add an item at its place in the conversation (after previous_item_id when we know that item). */
  private addItem(id: string, role: Item['role'], previousId?: string | null, text = ''): Item {
    const have = this.byId.get(id);
    if (have) return have;
    const item: Item = { id, role, text, final: false, posted: false };
    this.byId.set(id, item);
    const prev = previousId ? this.list.findIndex((i) => i.id === previousId) : -1;
    if (prev >= 0) this.list.splice(prev + 1, 0, item);
    else this.list.push(item);
    return item;
  }

  /** A student turn (spoken, or typed when `typed` is given). Notes whether it started over the patient. */
  private studentItem(id: string, previousId?: string | null, typed?: string): Item {
    const known = this.byId.has(id);
    const item = this.addItem(id, 'student', previousId, typed ?? '');
    if (!known) {
      item.interruption = this.studentStartedDuringPatient;
      this.studentStartedDuringPatient = false;
      if (typed) item.final = true;
    }
    return item;
  }

  private responseItems(responseId?: string): Item[] {
    return responseId ? this.list.filter((i) => i.role === 'patient' && i.responseId === responseId) : [];
  }

  private words(text: string) {
    return text.split(/\s+/).filter(Boolean);
  }

  /** Roughly what the student heard of an interrupted reply (the text runs ahead of the audio). */
  private heardText(text: string, heardMs: number) {
    const words = this.words(text);
    const rate = this.wps || DEFAULT_WPS * this.speed;
    // Round up and add a word: better to show a word too many than to hide one the student heard.
    const heard = Math.max(1, Math.ceil((heardMs / 1000) * rate) + 1);
    return heard < words.length ? `${words.slice(0, heard).join(' ')}…` : text;
  }

  private finishPatient(item: Item, transcript?: string) {
    if (item.final) return;
    let text = String(transcript ?? item.text).trim();
    if (item.interrupted && item.heardMs != null) text = this.heardText(text, item.heardMs);
    item.text = text;
    item.final = true;
    if (!text) item.failed = true;
    this.emitItems();
    void this.flush();
    if (text && !item.interrupted) this.updateTranscriptionContext(text);
  }

  /**
   * Can this item be saved? A student item once its transcript is in. A patient item once its audio has played
   * out or been cut off, so the saved text is what the student actually heard.
   */
  private ready(item: Item): boolean {
    if (!item.final) return false;
    if (item.role === 'student' || item.failed || item.interrupted || item.playedOut) return true;
    if (item.doneAt == null) return false;
    // Fallbacks if the audio events never come: the student has spoken again, or a long time has passed.
    const after = this.list.slice(this.list.indexOf(item) + 1);
    return after.some((i) => i.role === 'student' && i.final) || performance.now() - item.doneAt > 30000;
  }

  private recheckSoon(ms: number) {
    if (this.stuckTimer || this.closed) return;
    this.stuckTimer = setTimeout(() => {
      this.stuckTimer = null;
      void this.flush();
    }, ms);
  }

  /** Send finished items to our server in conversation order, one at a time. */
  private async flush() {
    if (this.posting) return;
    this.posting = true;
    try {
      for (;;) {
        const next = this.list.find((i) => !i.posted);
        if (!next) break;
        if (!next.final) {
          next.waitingSince ??= performance.now();
          const later = this.list.slice(this.list.indexOf(next) + 1).some((i) => i.final);
          if (later && performance.now() - next.waitingSince > STUCK_MS) {
            // Its transcript never came: keep what we have and move on.
            next.final = true;
            if (!next.text) next.failed = true;
            this.cb.log(`transcript for ${next.role} item never completed; moving on`);
            this.emitItems();
            continue;
          }
          if (later) this.recheckSoon(STUCK_MS);
          break;
        }
        if (!this.ready(next)) {
          this.recheckSoon(3000);
          break;
        }
        next.posted = true;
        if (next.failed || !next.text) continue;
        try {
          if (next.role === 'student') {
            const r = await api.post<{ instructions: string; index?: number; avatarCue?: string | null }>(`/api/sessions/${this.sessionId}/voice/student`, { text: next.text, interruption: !!next.interruption });
            next.serverIndex = r.index;
            this.updateInstructions(r.instructions);
            if (r.avatarCue !== undefined) this.avatar?.cue(r.avatarCue);
          } else {
            const r = await api.post<{ instructions: string; index?: number }>(`/api/sessions/${this.sessionId}/voice/patient`, {
              text: next.text,
              latencyMs: next.latencyMs,
              interrupted: !!next.interrupted,
            });
            next.serverIndex = r.index;
            this.updateInstructions(r.instructions);
          }
        } catch (e) {
          this.cb.log(`${next.role} turn failed: ${(e as Error).message}`);
        }
        this.emitItems();
      }
    } finally {
      this.posting = false;
    }
  }

  /** Tell the transcriber what the patient just said: it makes short answers ("No, not at all") easier to catch. */
  private updateTranscriptionContext(patientLine: string) {
    if (!this.transcription || typeof this.transcription.prompt !== 'string') return;
    const base = String(this.transcription.prompt).split('\nThe patient just said:')[0];
    const line = patientLine.length > 300 ? `${patientLine.slice(0, 300)}…` : patientLine;
    this.transcription = { ...this.transcription, prompt: `${base}\nThe patient just said: "${line}"` };
    this.send({ type: 'session.update', session: { type: 'realtime', audio: { input: { transcription: this.transcription } } } });
  }

  // ---------------------------------------------------------------- turn timing and barge-in

  /** End of the student's speech: the last time the local mic heard voice (falls back to now). */
  private markTurnEnd() {
    const now = performance.now();
    this.turnEndAt = now - this.lastVoiceAt < 3000 ? this.lastVoiceAt : now;
    this.awaitingFirstAudio = true;
  }

  /** Can the student hear the patient right now (or is a reply on its way through the face)? */
  private patientAudible(): boolean {
    return this.patientSpeaking || (this.viaFace && (this.faceSpeaking || this.faceEnd !== null));
  }

  private bargeIn() {
    if (!this.patientAudible()) return;
    const start = this.viaFace ? this.heardStart : this.patientAudioStart;
    const played = start == null ? 0 : Math.max(0, Math.round(performance.now() - start));
    // Clear first: the server then cuts the reply where its own audio stream stood, and the truncate below can only
    // shorten that further (through the face the student has heard less than the server has sent).
    if (this.patientSpeaking) this.send({ type: 'output_audio_buffer.clear' });
    const item = this.assistantItemId ? this.byId.get(this.assistantItemId) : undefined;
    if (item && !item.interrupted && !item.playedOut) {
      item.interrupted = true;
      item.audioStarted = true;
      item.heardMs = played;
      this.send({ type: 'conversation.item.truncate', item_id: item.id, content_index: 0, audio_end_ms: played });
      // Already finished? Trim the caption now (it has not been sent yet unless the queue got to it).
      if (item.final && !item.posted) {
        item.text = this.heardText(item.text, played);
        this.emitItems();
      }
    }
    this.patientSpeaking = false;
    this.playing = null;
    if (this.viaFace) {
      this.avatar?.interrupt();
      this.replyHeardOut();
    }
    this.cb.speaking('student');
    this.cb.log(`barge-in after ${played} ms`);
  }

  // ---------------------------------------------------------------- the face

  /** Show the patient's face in this video element (null: voice only). */
  setFace(videoId: string | null) {
    if (this.face) {
      this.onFaceLost();
      this.face.close();
      this.face = null;
    }
    this.attachAvatar(null);
    if (!videoId || this.closed) return;
    const face = new FaceClient(this.sessionId, videoId, {
      state: (st, detail) => {
        if (this.face !== face) return;
        if (st !== 'live') this.onFaceLost();
        this.cb.face?.(st, detail);
      },
      speech: (on) => {
        if (this.face === face) this.onFaceSpeech(on);
      },
      log: (line) => this.cb.log(line),
    });
    this.face = face;
    this.attachAvatar(face);
    void face.start();
  }

  /** After the browser refused to play the face with sound: start it from a click. */
  unblockFace() {
    return this.face?.unblock();
  }

  retryFace() {
    this.face?.retry();
  }

  /** Where replies go when the face is ready (exposed for tests, which use a fake face). */
  attachAvatar(sink: AvatarSink | null) {
    this.avatar = sink;
    if (sink && this.remote) sink.attachSource(this.remote);
  }

  private setDirect(on: boolean) {
    if (this.audioEl) this.audioEl.muted = !on;
  }

  private clearFaceTimers() {
    if (this.faceWatch) clearTimeout(this.faceWatch);
    if (this.faceEnd) clearTimeout(this.faceEnd);
    this.faceWatch = null;
    this.faceEnd = null;
  }

  /** The student starts hearing the current reply: speaking indicator and latency. */
  private noteHeard(at: number) {
    this.cb.speaking('patient');
    if (this.awaitingFirstAudio && this.turnEndAt > 0) {
      const ms = Math.round(at - this.turnEndAt);
      this.awaitingFirstAudio = false;
      const mine = this.responseItems(this.replyId ?? undefined);
      const item = mine[0] ?? (this.assistantItemId ? this.byId.get(this.assistantItemId) : undefined);
      if (item && item.latencyMs == null) item.latencyMs = ms;
      this.cb.latency(ms);
    }
  }

  private onFaceSpeech(on: boolean) {
    if (this.closed) return;
    this.faceSpeaking = on;
    if (!this.viaFace) return;
    if (on) {
      if (this.faceWatch) clearTimeout(this.faceWatch);
      this.faceWatch = null;
      if (this.heardStart == null) {
        this.heardStart = performance.now();
        const d = Math.round(this.heardStart - this.patientAudioStart);
        this.faceDelay = this.faceDelay ? Math.round(this.faceDelay * 0.6 + d * 0.4) : d;
        this.cb.log(`face started speaking ${d} ms after the voice`);
        this.noteHeard(this.heardStart);
      } else {
        this.cb.speaking('patient');
      }
      // The server is done and the face is still talking: wait for it to finish (with a generous fallback).
      if (this.faceEnd) {
        clearTimeout(this.faceEnd);
        this.faceEnd = setTimeout(() => this.replyHeardOut(), 8000);
      }
    } else if (!this.patientSpeaking) {
      this.replyHeardOut();
    }
  }

  /** The face went away (failed, reconnecting, switched off) in the middle of a reply: play the rest directly. */
  private onFaceLost() {
    if (!this.viaFace) return;
    this.viaFace = false;
    this.setDirect(true);
    if (this.patientSpeaking) {
      if (this.faceWatch) clearTimeout(this.faceWatch);
      this.faceWatch = null;
      if (this.heardStart == null) {
        this.heardStart = performance.now();
        this.noteHeard(this.heardStart);
      }
    } else {
      this.replyHeardOut();
    }
  }

  /** The face never started saying this reply: play it directly and stop using the face (Retry brings it back). */
  private faceGaveNoVoice() {
    this.faceWatch = null;
    if (!this.viaFace || this.heardStart != null) return;
    this.cb.log('face: it did not start speaking; the patient talks without it');
    this.avatar?.interrupt();
    this.onFaceLost();
    if (this.face) {
      const face = this.face;
      this.face = null;
      this.attachAvatar(null);
      face.close();
      this.cb.face?.('failed', 'The face did not play the voice, so the patient talks without it.');
    }
  }

  /** The whole reply has been heard (or cut off): its captions can be saved. */
  private replyHeardOut() {
    this.clearFaceTimers();
    for (const i of this.list) if (i.role === 'patient' && i.audioStarted && !i.playedOut) i.playedOut = true;
    this.viaFace = false;
    this.heardStart = null;
    this.cb.speaking(null);
    void this.flush();
  }

  private async onEvent(ev: any) {
    switch (ev.type) {
      case 'session.created':
      case 'session.updated':
        break;
      case 'input_audio_buffer.speech_started':
        this.studentStartedDuringPatient = this.patientAudible();
        if (this.studentStartedDuringPatient) this.bargeIn();
        this.cb.speaking('student');
        break;
      case 'input_audio_buffer.speech_stopped':
        this.markTurnEnd();
        this.cb.speaking(null);
        break;
      case 'input_audio_buffer.committed':
        if (ev.item_id) {
          this.studentItem(ev.item_id, ev.previous_item_id);
          this.emitItems();
          void this.flush();
        }
        break;
      case 'conversation.item.added':
      case 'conversation.item.created':
      case 'response.output_item.added': {
        const it = ev.item;
        if (it?.type !== 'message') break;
        if (it.role === 'user') {
          const typed = (it.content ?? []).find((c: any) => c?.type === 'input_text')?.text;
          this.studentItem(it.id, ev.previous_item_id, typed);
          this.emitItems();
          void this.flush();
        } else if (it.role === 'assistant') {
          const item = this.addItem(it.id, 'patient', ev.previous_item_id);
          item.responseId ??= ev.response_id;
          this.assistantItemId = it.id;
          this.emitItems();
        }
        break;
      }
      case 'conversation.item.input_audio_transcription.delta': {
        const item = this.addItem(ev.item_id, 'student');
        if (item.final) break;
        item.text += ev.delta ?? '';
        this.emitItems();
        break;
      }
      case 'conversation.item.input_audio_transcription.completed': {
        const item = this.addItem(ev.item_id, 'student');
        item.text = String(ev.transcript ?? item.text).trim();
        item.final = true;
        if (!item.text) item.failed = true;
        this.emitItems();
        void this.flush();
        break;
      }
      case 'conversation.item.input_audio_transcription.failed': {
        const item = this.addItem(ev.item_id, 'student');
        item.final = true;
        item.failed = true;
        this.cb.log(`transcription failed: ${ev.error?.message ?? ''}`);
        this.emitItems();
        void this.flush();
        break;
      }
      case 'response.output_audio_transcript.delta': {
        const item = this.addItem(ev.item_id, 'patient');
        if (item.final) break;
        item.text += ev.delta ?? '';
        this.emitItems();
        break;
      }
      case 'response.output_audio_transcript.done': {
        const item = this.addItem(ev.item_id, 'patient');
        this.finishPatient(item, ev.transcript);
        break;
      }
      case 'output_audio_buffer.started': {
        this.patientSpeaking = true;
        this.patientAudioStart = performance.now();
        this.playing = { responseId: ev.response_id, start: this.patientAudioStart };
        this.replyId = ev.response_id ?? null;
        const mine = this.responseItems(ev.response_id);
        for (const i of mine) i.audioStarted = true;
        // Through the face when it is ready, else straight to the speaker. Decided per reply, never halfway.
        const viaFace = !!this.avatar?.ready;
        if (this.faceEnd) clearTimeout(this.faceEnd);
        this.faceEnd = null;
        this.viaFace = viaFace;
        this.setDirect(!viaFace);
        if (viaFace) {
          this.avatar!.begin();
          // Straight after another reply the face is still talking: it will say this one after it.
          this.heardStart = this.faceSpeaking ? this.patientAudioStart + (this.faceDelay || FACE_DELAY_GUESS_MS) : null;
          if (this.heardStart != null) this.noteHeard(this.heardStart);
          if (this.faceWatch) clearTimeout(this.faceWatch);
          this.faceWatch = setTimeout(() => this.faceGaveNoVoice(), FACE_SILENT_GIVE_UP_MS);
        } else {
          this.heardStart = this.patientAudioStart;
          this.noteHeard(this.patientAudioStart);
        }
        break;
      }
      case 'output_audio_buffer.stopped':
      case 'output_audio_buffer.cleared': {
        // A reply that played to the end tells us how fast this voice speaks.
        if (this.playing && ev.type === 'output_audio_buffer.stopped') {
          const secs = (performance.now() - this.playing.start) / 1000;
          const said = this.responseItems(this.playing.responseId).filter((i) => i.final && !i.interrupted);
          const n = said.reduce((a, i) => a + this.words(i.text).length, 0);
          if (secs > 1.5 && n >= 5) {
            const rate = n / secs;
            this.wps = this.wps ? this.wps * 0.6 + rate * 0.4 : rate;
          }
        }
        this.playing = null;
        this.patientSpeaking = false;
        if (this.viaFace && ev.type === 'output_audio_buffer.stopped') {
          // The server has sent everything; the face is still saying the last part of it.
          this.avatar?.finish();
          if (!this.faceSpeaking) {
            if (this.faceEnd) clearTimeout(this.faceEnd);
            this.faceEnd = setTimeout(() => this.replyHeardOut(), (this.faceDelay || FACE_DELAY_GUESS_MS) + 1500);
          } else {
            this.faceEnd = setTimeout(() => this.replyHeardOut(), 8000);
          }
          break;
        }
        if (this.viaFace) this.avatar?.interrupt();
        // Everything that was playing is over now.
        this.replyHeardOut();
        break;
      }
      case 'response.function_call_arguments.done':
        if (ev.name === 'recall') await this.handleRecall(ev.call_id, ev.arguments);
        break;
      case 'response.created':
        this.responseActive = true;
        break;
      case 'response.done': {
        this.responseActive = false;
        const r = ev.response ?? {};
        if (r.usage) api.post(`/api/sessions/${this.sessionId}/voice/usage`, { usage: r.usage }).catch(() => undefined);
        if (r.status === 'failed') this.cb.log(`response failed: ${JSON.stringify(r.status_details ?? {}).slice(0, 200)}`);
        for (const out of r.output ?? []) {
          if (out?.type !== 'message' || out.role !== 'assistant') continue;
          const item = this.byId.get(out.id);
          if (!item) continue;
          item.doneAt = performance.now();
          if (r.status === 'cancelled' && !item.audioStarted && !item.interrupted) {
            // Cancelled before any of it was played (the student kept talking): the student heard nothing.
            item.text = '';
            item.final = true;
            item.failed = true;
            this.emitItems();
            continue;
          }
          // A cancelled reply may never send its transcript.done: finish the caption from the response itself.
          if (!item.final) this.finishPatient(item, (out.content ?? []).map((c: any) => c?.transcript ?? c?.text ?? '').join(' ').trim() || item.text);
        }
        void this.flush();
        break;
      }
      case 'error':
        this.cb.log(`error: ${ev.error?.message ?? JSON.stringify(ev).slice(0, 200)}`);
        break;
      default:
        break;
    }
  }

  private async handleRecall(callId: string, argsJson: string) {
    let args: { topic?: string; specificity?: string; question?: string } = {};
    try {
      args = JSON.parse(argsJson || '{}');
    } catch {
      /* empty args */
    }
    this.pendingCalls += 1;
    const t0 = performance.now();
    let output: unknown;
    try {
      output = await api.post(`/api/sessions/${this.sessionId}/recall`, args);
    } catch (e) {
      output = { status: 'vague', say: [], note: 'Answer briefly and vaguely; add nothing new.' };
      this.cb.log(`recall failed: ${(e as Error).message}`);
    }
    this.cb.log(`recall(${args.topic}, ${args.specificity}) → ${(output as { status?: string }).status} in ${Math.round(performance.now() - t0)} ms`);
    this.send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: callId, output: JSON.stringify(output) } });
    this.pendingCalls -= 1;
    if (this.pendingCalls === 0) this.send({ type: 'response.create' });
  }

  updateInstructions(instructions: string) {
    this.send({ type: 'session.update', session: { type: 'realtime', instructions } });
  }

  setEagerness(eagerness: VoiceOptions['eagerness']) {
    this.opts.eagerness = eagerness;
    if (!this.opts.pushToTalk) this.setPushToTalk(false);
  }

  setMic(mic: MicKind) {
    this.opts.mic = mic;
    this.send({ type: 'session.update', session: { type: 'realtime', audio: { input: { noise_reduction: { type: mic === 'laptop' ? 'far_field' : 'near_field' } } } } });
  }

  setPushToTalk(on: boolean) {
    this.opts.pushToTalk = on;
    const track = this.mic?.getAudioTracks()[0];
    if (track) track.enabled = !on;
    const turn_detection = on ? null : { type: 'semantic_vad', eagerness: this.opts.eagerness, create_response: true, interrupt_response: true };
    this.send({ type: 'session.update', session: { type: 'realtime', audio: { input: { turn_detection } } } });
  }

  pttDown() {
    if (!this.opts.pushToTalk) return;
    if (this.patientAudible()) {
      this.studentStartedDuringPatient = true;
      if (this.responseActive) this.send({ type: 'response.cancel' });
      this.bargeIn();
    }
    this.send({ type: 'input_audio_buffer.clear' });
    const track = this.mic?.getAudioTracks()[0];
    if (track) track.enabled = true;
    this.cb.speaking('student');
  }

  pttUp() {
    if (!this.opts.pushToTalk) return;
    const track = this.mic?.getAudioTracks()[0];
    // Keep the mic open a moment so the last syllable is not cut off.
    setTimeout(() => {
      if (track && this.opts.pushToTalk) track.enabled = false;
      this.markTurnEnd();
      this.send({ type: 'input_audio_buffer.commit' });
      this.send({ type: 'response.create' });
    }, 250);
    this.cb.speaking(null);
  }

  async sendText(text: string) {
    if (this.patientAudible()) {
      this.studentStartedDuringPatient = true;
      if (this.responseActive) this.send({ type: 'response.cancel' });
      this.bargeIn();
    }
    this.turnEndAt = performance.now();
    this.awaitingFirstAudio = true;
    const id = `typed_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
    this.studentItem(id, null, text);
    this.emitItems();
    // Send first, classify in parallel: trust and mood updates apply from the next turn (keeps latency low).
    this.send({ type: 'conversation.item.create', item: { id, type: 'message', role: 'user', content: [{ type: 'input_text', text }] } });
    this.send({ type: 'response.create' });
    void this.flush();
  }

  /** Save every finished caption now (before ending the interview). Gives up after `maxMs`. */
  async drain(maxMs = 4000) {
    for (const i of this.list) if (i.role === 'patient' && i.final) i.playedOut = true;
    const until = performance.now() + maxMs;
    await this.flush();
    while ((this.posting || this.list.some((i) => !i.posted && i.final)) && performance.now() < until) {
      await new Promise((r) => setTimeout(r, 60));
      await this.flush();
    }
  }

  close() {
    if (this.closed) return;
    // Items already finished still go to the server (the queue does not need the connection).
    for (const i of this.list) if (i.role === 'patient' && i.final) i.playedOut = true;
    void this.flush();
    this.closed = true;
    cancelAnimationFrame(this.raf);
    if (this.stuckTimer) clearTimeout(this.stuckTimer);
    this.clearFaceTimers();
    const face = this.face;
    this.face = null;
    this.avatar = null;
    face?.close();
    this.cb.face?.('off');
    try {
      this.dc?.close();
    } catch {
      /* ignore */
    }
    try {
      this.pc?.close();
    } catch {
      /* ignore */
    }
    this.mic?.getTracks().forEach((t) => t.stop());
    this.ctx?.close().catch(() => undefined);
    if (this.audioEl) this.audioEl.srcObject = null;
    this.cb.status('closed');
  }
}
