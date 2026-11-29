import { api } from './api';
import { FaceClient, type AvatarSink, type FaceState } from './face';
import { measureDelivery } from '../engine/delivery';
import { startStt, type LiveStt } from './stt';
import { PcmPlayer } from './player';
import { Chunker, PcmResampler, base64ToInt16, bytesToBase64, int16ToBytes, tapStream } from './pcm';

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
 *
 * Pre-recall (opts.prerecall): a live transcript (stt.ts) lets our server classify the question while the student is
 * still talking. When they stop, the server runs the student turn exactly as in text mode and returns a NOTE FOR THIS
 * TURN with what the patient may say; we add it to the conversation and ask for the answer. No recall call, so one model
 * pass less per answer. If anything in that chain fails, the answer is made the usual way (recall tool).
 *
 * WebSocket transport (opts.transport 'ws'): raw 24 kHz PCM both ways instead of WebRTC. The patient's audio arrives
 * faster than it is spoken and goes straight into the face, so the face's lip-sync look-ahead fills at once. Without
 * the face, PcmPlayer plays it and reports the same started / stopped / cleared moments WebRTC would.
 */

export type VoiceStatus = 'idle' | 'connecting' | 'live' | 'error' | 'closed';
export type MicKind = 'headset' | 'laptop';

/**
 * Is push-to-talk switched on in this browser? On by default because it is far more reliable in loud rooms;
 * hands-free is one click away. Uses `medbot.ptt` so earlier auto-saved `frank.ptt=0` values do not keep
 * existing browsers in hands-free mode.
 */
const PTT_PREF = 'medbot.ptt';
export function pttWanted(): boolean {
  try {
    return localStorage.getItem(PTT_PREF) !== '0';
  } catch {
    return true;
  }
}
export function setPttWanted(on: boolean) {
  try {
    localStorage.setItem(PTT_PREF, on ? '1' : '0');
  } catch {
    /* private mode */
  }
}

function pref(key: string, fallback: boolean): boolean {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : v === '1';
  } catch {
    return fallback;
  }
}
function setPref(key: string, on: boolean) {
  try {
    localStorage.setItem(key, on ? '1' : '0');
  } catch {
    /* private mode */
  }
}
/** "Fast answers": the patient's facts are decided before each answer (pre-recall). */
export const prerecallWanted = () => pref('medbot.prerecall', true);
export const setPrerecallWanted = (on: boolean) => setPref('medbot.prerecall', on);
/**
 * "Fast face" (on unless switched off): with the face on, the voice comes over a WebSocket and goes straight into the
 * face, which fills its lip-sync look-ahead at once instead of in real time.
 */
export const fastFaceWanted = () => pref('medbot.fastFace', true);
export const setFastFaceWanted = (on: boolean) => setPref('medbot.fastFace', on);
/** Subtitles under the patient's face. */
export const subtitlesWanted = () => pref('medbot.subtitles', true);
export const setSubtitlesWanted = (on: boolean) => setPref('medbot.subtitles', on);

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
  /** The student's measured pace for their last question (words a minute; long enough turns only). */
  pace?(wpm: number, fast: boolean): void;
  /** What the patient is saying right now, about as far as the student has heard it (null: nothing). */
  subtitle?(text: string | null): void;
}

export interface VoiceOptions {
  pushToTalk: boolean;
  eagerness: 'low' | 'medium' | 'high' | 'auto';
  mic: MicKind;
  /** Decide the patient's facts before each answer (see the class comment). */
  prerecall?: boolean;
  /** 'ws': raw PCM over a WebSocket (fastest with the face); 'webrtc' (default). */
  transport?: 'webrtc' | 'ws';
  /**
   * A new interview: the patient says this greeting aloud as soon as the voice is live (with the face, once the face
   * is ready). It is already the first line of the transcript, so it is neither shown nor saved a second time.
   */
  greet?: string;
}

/** One student question in pre-recall mode, from the moment they start talking until its answer is asked for. */
interface PrTurn {
  /** The realtime conversation item of the question (known once the audio is committed). */
  itemId?: string;
  text?: string;
  interruption: boolean;
  echo?: boolean;
  serverIndex?: number;
  /** The live transcript or the server failed: the question goes the usual way (its transcript, recall). */
  fallback?: boolean;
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
  /** Student items: when the realtime server committed the audio. */
  committedAt?: number;
  /** Student items: saved on our server by /voice/prepare (pre-recall); its realtime transcript is ignored. */
  prepared?: boolean;
  /** Pre-recall: the realtime transcript, kept in case the question falls back to the usual way. */
  rtText?: string;
}

/** Fallback speaking rate before we have measured the voice (words per second at speed 1). */
const DEFAULT_WPS = 2.6;
/** Captions wait this long behind the estimated voice, so a line never shows before its first word is heard. */
const CAPTION_LAG_S = 0.3;
/** Pause the voice makes after a word (seconds): a full stop and a comma take a breath. */
export function pauseAfter(word: string): number {
  if (/[.?!…]["”’)]?$/.test(word)) return 0.38;
  if (/[,;:–—]["”’)]?$/.test(word)) return 0.16;
  return 0;
}
/** Caption lines: short phrases of up to about 7 words (42 characters), broken at punctuation where possible. */
export function captionLines(words: string[]): { from: number; to: number }[] {
  const lines: { from: number; to: number }[] = [];
  let from = 0;
  let chars = 0;
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    chars += w.length + 1;
    const n = i - from + 1;
    const end = i === words.length - 1;
    const sentence = /[.?!…]["”’)]?$/.test(w);
    const comma = /[,;:–—]["”’)]?$/.test(w);
    const next = words[i + 1];
    if (end || sentence || (comma && n >= 3) || n >= 7 || (next && chars + next.length > 42)) {
      lines.push({ from, to: i + 1 });
      from = i + 1;
      chars = 0;
    }
  }
  // No orphans: a leftover of one or two words joins the line before it in the same sentence (up to 9 words).
  for (let k = lines.length - 1; k > 0; k--) {
    const cur = lines[k]!;
    const prev = lines[k - 1]!;
    const prevEndsSentence = /[.?!…]["”’)]?$/.test(words[prev.to - 1]!);
    if (cur.to - cur.from <= 2 && !prevEndsSentence && cur.to - prev.from <= 9) {
      prev.to = cur.to;
      lines.splice(k, 1);
    }
  }
  return lines;
}
/** How many words have started by `elapsed` seconds at `rate` words a second, with pauses after punctuation. */
export function wordsStarted(words: string[], elapsed: number, rate: number): number {
  let t = 0;
  let n = 0;
  for (const w of words) {
    if (t > elapsed) break;
    n += 1;
    t += 1 / rate + pauseAfter(w);
  }
  return n;
}
/** A transcript that has not arrived after this long no longer holds up the items after it. */
const STUCK_MS = 7000;
/** A recall request that takes longer than this is given up: the patient answers vaguely rather than waiting aloud. */
const RECALL_TIMEOUT_MS = 4000;

const STOP = new Set(['the', 'and', 'but', 'that', 'this', 'with', 'have', 'just', 'what', 'when', 'your', 'about', 'there', 'they', 'were', 'would', 'could', 'really', 'very', 'been', 'from', 'then', 'than', 'some', 'like', 'know', 'well', 'yeah']);
const wordsOf = (t: string) => t.toLowerCase().replace(/[’']/g, "'").split(/[^a-z0-9']+/).filter(Boolean);

/** Longest run of words that appears in both texts, in the same order. */
export function longestSharedRun(a: string[], b: string[]): number {
  let best = 0;
  const prev = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    let diag = 0;
    for (let j = 1; j <= b.length; j++) {
      const keep = prev[j];
      prev[j] = a[i - 1] === b[j - 1] ? diag + 1 : 0;
      if (prev[j] > best) best = prev[j];
      diag = keep;
    }
  }
  return best;
}

/**
 * Is this "student" transcript really the patient's own words? Speaker echo, or the transcriber copying text it was
 * given as a hint when it only heard noise, both produce a verbatim piece of a recent answer. A real question that
 * reuses a few words ("so your speech is fine?") keeps most of its words outside any shared run.
 */
export function isEcho(transcript: string, patientLines: string[]): boolean {
  const t = wordsOf(transcript);
  if (t.length < 4) return false;
  return patientLines.some((line) => longestSharedRun(t, wordsOf(line)) >= Math.max(4, Math.ceil(t.length * 0.7)));
}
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
  /** Mic level and speech timing, every 20 ms (a timer, not animation frames: those stop in hidden windows). */
  private meterTimer: ReturnType<typeof setInterval> | null = null;
  private lastVoiceAt = 0;
  /** The mic's background level (RMS), for telling voice from room noise. */
  private noiseFloor = 0.01;
  private turnEndAt = 0;
  // How the student speaks (delivery.ts on the server turns this into pace and pauses)
  /** When the current stretch of the student's voice began (a 400 ms gap starts a new one). */
  private voiceOnsetAt = 0;
  /** The utterance being measured: first to last voiced moment (start 0 = not heard yet). */
  private utter: { start: number; end: number } | null = null;
  /** The patient's last answer finished being heard: the student's pause starts here. */
  private heardEndAt: number | null = null;
  /** End of the student's previous utterance (a pause only counts when the patient spoke last). */
  private studentEndAt: number | null = null;
  /** Timing per student item, sent with its transcript. */
  private timing = new Map<string, { speechMs: number; gapMs?: number }>();
  // The patient's remark about rushing (see paceSection on the server)
  /** Armed by the server after a rushed question: may go into the next answer. */
  private paceNote: string | null = null;
  /** The remark is in the instructions for the answer being made (until its audio starts). */
  private remarkNow: string | null = null;
  private remarkTimer: ReturnType<typeof setTimeout> | null = null;
  /** Latest instructions from our server; the remark is added to them for one answer only. */
  private baseInstructions = '';
  /** While armed, the next answer waits for its question's transcript, to check that question was fast too. */
  private holdFor: string | null = null;
  private holdTimer: ReturnType<typeof setTimeout> | null = null;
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
  /** Exposed for tests. */
  private recallTimeoutMs = RECALL_TIMEOUT_MS;
  private responseCreatedAt = 0;
  private baseKeywords: string[] | null = null;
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
  // WebSocket transport
  private ws: WebSocket | null = null;
  private player: PcmPlayer | null = null;
  /** The mic goes to the realtime server (push-to-talk pressed, or hands-free). */
  private micOpen = false;
  private untapMic: (() => void) | null = null;
  /** Per reply: audio received (samples at 24 kHz), whether it goes through the face, whether it is complete. */
  private wsReplies = new Map<string, { samples: number; viaFace: boolean; started: boolean; done: boolean; chunks: string[] }>();
  /** Replies the student cut off: their remaining audio is dropped. */
  private dropAudio = new Set<string>();
  // Pre-recall
  private stt: LiveStt | null = null;
  /** The question being spoken now (pre-recall). */
  private prTurn: PrTurn | null = null;
  /** The released question whose realtime conversation item has not been reported yet (linked on 'committed'). */
  private awaitingItem: PrTurn | null = null;
  private specTimer: ReturnType<typeof setTimeout> | null = null;
  /** The latest partial transcript not yet sent as a guess (sent 80 ms after it arrives, or at once on release). */
  private specPending: string | null = null;
  private lastSpec = '';
  private noteId: string | null = null;
  private noteNo = 0;
  // The spoken greeting (see VoiceOptions.greet)
  private greetSent = false;
  private greetPending = false;
  private greetResponseId: string | null = null;
  // Subtitles
  private subTimer: ReturnType<typeof setInterval> | null = null;
  private subClear: ReturnType<typeof setTimeout> | null = null;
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
      // Fast answers need the live transcript: without it this session uses the usual look-up (recall).
      if (this.opts.prerecall) await this.setUpTranscriber(micP);
      if (this.closed) return;
      const tok = await api.post<{ value: string; model: string; transcription: Record<string, unknown> | null; speed?: number }>('/api/realtime/token', {
        sessionId: this.sessionId,
        eagerness: this.opts.eagerness,
        pushToTalk: this.opts.pushToTalk,
        mic: this.opts.mic,
        prerecall: !!this.opts.prerecall,
        transport: this.opts.transport === 'ws' ? 'ws' : 'webrtc',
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
      if (this.opts.transport === 'ws') {
        await this.openSocket(tok.value, this.mic);
        return;
      }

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
        this.greet();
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
    if (this.ws) {
      if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(ev));
    } else if (this.dc?.readyState === 'open') this.dc.send(JSON.stringify(ev));
  }

  // ---------------------------------------------------------------- WebSocket transport

  private async openSocket(key: string, mic: MediaStream) {
    this.player = new PcmPlayer({
      started: (id) => this.onEvent({ type: 'output_audio_buffer.started', response_id: id }),
      stopped: (id) => this.onEvent({ type: 'output_audio_buffer.stopped', response_id: id }),
      cleared: (id) => this.onEvent({ type: 'output_audio_buffer.cleared', response_id: id }),
    });
    this.micOpen = !this.opts.pushToTalk;
    // The mic as 24 kHz PCM, sent in 40 ms pieces while it is open.
    const resampler = new PcmResampler(24000);
    const chunker = new Chunker(24000 * 0.04);
    this.ctx ??= new AudioContext();
    this.untapMic = await tapStream(this.ctx, mic, (block, rate) => {
      if (!this.micOpen || this.closed) {
        resampler.reset();
        chunker.clear();
        return;
      }
      for (const chunk of chunker.push(resampler.push(block, rate))) this.send({ type: 'input_audio_buffer.append', audio: bytesToBase64(int16ToBytes(chunk)) });
    });
    if (this.closed) return;
    const ws = new WebSocket(`wss://api.openai.com/v1/realtime?model=${encodeURIComponent(this.model)}`, ['realtime', `openai-insecure-api-key.${key}`]);
    this.ws = ws;
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error('WebSocket to the realtime server failed'));
    });
    ws.onerror = () => {
      if (!this.closed) this.cb.status('error', 'WebSocket error');
    };
    ws.onclose = () => {
      if (!this.closed) this.cb.status('closed', 'connection closed');
    };
    ws.onmessage = (e) => {
      if (!this.closed) void this.onSocketEvent(JSON.parse(String(e.data)));
    };
    this.cb.status('live');
    this.greet();
    this.cb.log(`connected · ${this.model} · WebSocket audio · transcriber ${String(this.transcription?.model ?? '?')}`);
  }

  /** WebSocket events: audio chunks are routed here; everything else goes to onEvent as with WebRTC. */
  private async onSocketEvent(ev: any) {
    switch (ev.type) {
      case 'response.output_audio.delta':
      case 'response.audio.delta': {
        const id: string = ev.response_id;
        if (!id || this.dropAudio.has(id) || !ev.delta) return;
        let r = this.wsReplies.get(id);
        if (!r) {
          // Through the face when it is ready, else through the player. Decided per reply, never halfway.
          r = { samples: 0, viaFace: !!this.avatar?.ready && !!this.avatar.pushPcm, started: false, done: false, chunks: [] };
          this.wsReplies.set(id, r);
          if (this.wsReplies.size > 20) this.wsReplies.delete(this.wsReplies.keys().next().value!);
        }
        if (r.viaFace) {
          if (!r.started) {
            r.started = true;
            await this.onEvent({ type: 'output_audio_buffer.started', response_id: id });
          }
          r.samples += (ev.delta.length * 3) / 8;
          // Kept while it goes through the face: if the face never says it, or drops, the player says the rest.
          r.chunks.push(ev.delta);
          if (this.viaFace && this.replyId === id) this.avatar?.pushPcm?.(ev.delta);
        } else {
          const pcm = base64ToInt16(ev.delta);
          r.samples += pcm.length;
          this.player?.push(id, pcm);
        }
        return;
      }
      case 'response.output_audio.done':
      case 'response.audio.done':
        this.socketReplyDone(ev.response_id);
        return;
      case 'response.done':
        this.socketReplyDone(ev.response?.id);
        await this.onEvent(ev);
        return;
      default:
        await this.onEvent(ev);
    }
  }

  /** All audio of a reply has arrived: the face finishes saying it / the player plays it out. */
  private socketReplyDone(id?: string) {
    const r = id ? this.wsReplies.get(id) : undefined;
    if (!id || !r || r.done) return;
    r.done = true;
    if (this.dropAudio.has(id)) return;
    if (r.viaFace) void this.onEvent({ type: 'output_audio_buffer.stopped', response_id: id });
    else this.player?.end(id);
  }

  /** Over a WebSocket, how much of the current reply the face still has to say (0 over WebRTC). */
  private audioLeftMs(): number {
    const r = this.replyId ? this.wsReplies.get(this.replyId) : undefined;
    if (!this.ws || !r) return 0;
    const total = (r.samples / 24000) * 1000;
    const heard = this.heardStart != null ? performance.now() - this.heardStart : 0;
    return Math.max(0, total - heard);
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
        // Voice = clearly above this mic's own background (a fixed level misses quiet voices and far laptop mics,
        // which made turn ends, latency and pace come out wrong). The floor drops at once to any quieter moment and
        // rises only between words; during speech it barely moves (a new steady noise is accepted after a minute).
        const voiced = rms > Math.max(0.004, this.noiseFloor * 4);
        this.noiseFloor = rms < this.noiseFloor ? rms : this.noiseFloor + (rms - this.noiseFloor) * (voiced ? 0.0002 : 0.01);
        if (voiced) {
          const now = performance.now();
          if (now - this.lastVoiceAt > 400) this.voiceOnsetAt = now;
          this.lastVoiceAt = now;
          if (this.utter && !this.utter.start) this.utter.start = now;
        }
        this.cb.level(level);
      };
      this.meterTimer = setInterval(loop, 20);
    } catch {
      /* no meter: speech timing falls back to the realtime server's events */
    }
  }

  // ---------------------------------------------------------------- items

  private isGreeting(i: Item): boolean {
    return i.role === 'patient' && !!this.greetResponseId && i.responseId === this.greetResponseId;
  }

  /** Say the greeting once the voice is live; with the face on, wait (up to 6 s) until the face can say it too. */
  private greet(waitedMs = 0) {
    const text = this.opts.greet?.trim();
    if (!text || this.greetSent || this.closed) return;
    if (this.face && !this.avatar?.ready && waitedMs < 6000) {
      setTimeout(() => this.greet(waitedMs + 250), 250);
      return;
    }
    this.greetSent = true;
    this.greetPending = true;
    this.cb.log(`greeting: "${text}"`);
    this.requestResponse({
      instructions: `The student has just come in. Say only these words, exactly, in your own voice and mood, then stop and wait: "${text}"`,
      tool_choice: 'none',
    });
  }

  private emitItems() {
    if (this.closed) return;
    this.cb.items(this.list.filter((i) => !(i.failed && !i.text) && !this.isGreeting(i)).map(({ id, role, text, final, interrupted, failed, serverIndex }) => ({ id, role, text, final, interrupted, failed, serverIndex })));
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
        if (next.failed || !next.text || this.isGreeting(next)) continue;
        try {
          if (next.role === 'student') {
            const r = await api.post<{ instructions: string; index?: number; avatarCue?: string | null; delivery?: { wpm?: number; fillers: number; fast: boolean } | null; paceNote?: string | null }>(
              `/api/sessions/${this.sessionId}/voice/student`,
              { text: next.text, interruption: !!next.interruption, delivery: this.timing.get(next.id) },
            );
            next.serverIndex = r.index;
            this.updateInstructions(r.instructions);
            if (r.paceNote !== undefined) this.setPaceNote(r.paceNote);
            if (r.delivery?.wpm) {
              this.cb.pace?.(r.delivery.wpm, r.delivery.fast);
              this.cb.log(`your pace: ${r.delivery.wpm} words a minute${r.delivery.fast ? ' (fast)' : ''}${r.delivery.fillers ? `, ${r.delivery.fillers} filler word${r.delivery.fillers > 1 ? 's' : ''}` : ''}`);
            }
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

  /** Attach the measured timing of the student's utterance to its conversation item. */
  private noteUtterance(itemId: string) {
    const t = this.takeUtterance();
    if (t) this.timing.set(itemId, t);
  }

  /** The measured timing of the utterance that just ended (used once). */
  private takeUtterance(): { speechMs: number; gapMs?: number } | undefined {
    const u = this.utter;
    this.utter = null;
    if (!u || !u.start || !u.end || u.end <= u.start) return undefined;
    const heard = this.heardEndAt;
    const gapMs = heard !== null && (this.studentEndAt === null || heard > this.studentEndAt) && u.start > heard ? Math.round(u.start - heard) : undefined;
    this.studentEndAt = u.end;
    return { speechMs: Math.round(u.end - u.start), ...(gapMs !== undefined ? { gapMs } : {}) };
  }

  /**
   * Give the transcriber the distinctive words of the patient's last answer as keywords, so a follow-up about them
   * ("And the stiff neck?") is heard right. Never the sentence itself in the prompt: on a burst of noise the
   * transcriber copies its prompt back, and the patient's answer then shows up as the student's turn.
   */
  private updateTranscriptionContext(patientLine: string) {
    const tr = this.transcription;
    if (!tr || !Array.isArray(tr.keywords)) return;
    this.baseKeywords ??= (tr.keywords as string[]).slice();
    const fresh = [...new Set(wordsOf(patientLine).filter((w) => w.length >= 5 && !STOP.has(w)))].filter((w) => !this.baseKeywords!.some((k) => k.toLowerCase() === w)).slice(0, 8);
    const keywords = [...this.baseKeywords.slice(0, 40 - fresh.length), ...fresh];
    this.transcription = { ...tr, keywords };
    this.send({ type: 'session.update', session: { type: 'realtime', audio: { input: { transcription: this.transcription } } } });
  }

  /** Recent patient answers, to spot the patient's own words coming back as a student turn. */
  private recentPatientLines(): string[] {
    return this.list
      .filter((i) => i.role === 'patient' && i.text)
      .slice(-2)
      .map((i) => i.text);
  }

  /** A student item that turned out to be the patient's own words: hide it, keep it out of the model's context. */
  private dropEcho(item: Item) {
    item.text = '';
    item.final = true;
    item.failed = true;
    this.send({ type: 'conversation.item.delete', item_id: item.id });
    // The server may already be answering it; cancel while nothing of that answer is audible yet.
    if (this.responseActive && !this.patientAudible() && item.committedAt != null && this.responseCreatedAt >= item.committedAt) this.send({ type: 'response.cancel' });
    if (this.holdFor === item.id) this.dropHold();
    this.cb.log("dropped a student turn that repeated the patient's own words (speaker echo or transcriber)");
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
    let heardMs = played;
    if (this.ws) {
      // Our own player knows exactly what was heard; the rest of this reply's audio is dropped.
      if (this.replyId) this.dropAudio.add(this.replyId);
      if (!this.viaFace && this.player) heardMs = this.player.clear();
    } else if (this.patientSpeaking) this.send({ type: 'output_audio_buffer.clear' });
    const item = this.assistantItemId ? this.byId.get(this.assistantItemId) : undefined;
    if (item && !item.interrupted && !item.playedOut) {
      item.interrupted = true;
      item.audioStarted = true;
      item.heardMs = heardMs;
      this.send({ type: 'conversation.item.truncate', item_id: item.id, content_index: 0, audio_end_ms: heardMs });
      // Already finished? Trim the caption now (it has not been sent yet unless the queue got to it).
      if (item.final && !item.posted) {
        item.text = this.heardText(item.text, heardMs);
        this.emitItems();
      }
    }
    this.stopSubtitles(250);
    this.patientSpeaking = false;
    this.playing = null;
    if (this.viaFace) {
      this.avatar?.interrupt();
      this.replyHeardOut();
    }
    this.cb.speaking('student');
    this.cb.log(`barge-in after ${heardMs} ms`);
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
    this.startSubtitles();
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
        this.faceEnd = setTimeout(() => this.replyHeardOut(), Math.max(8000, this.audioLeftMs() + 1500));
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
    // Over a WebSocket nothing else plays the face's audio: the player says what the face has not said yet.
    if (this.ws && this.replayThroughPlayer()) return;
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

  /**
   * Over a WebSocket, the current reply was going to the face only: queue the part the face has not said yet (all of
   * it if the face never started) in the player, and send the rest of the reply there too. The player then reports
   * started / stopped as for any reply. False when nothing is left to say.
   */
  private replayThroughPlayer(): boolean {
    const id = this.replyId;
    const r = id ? this.wsReplies.get(id) : undefined;
    if (!id || !r || !r.viaFace || !this.player || this.dropAudio.has(id)) return false;
    r.viaFace = false;
    let skip = this.heardStart != null ? Math.round(((performance.now() - this.heardStart) / 1000) * 24000) : 0;
    let queued = false;
    for (const c of r.chunks) {
      const pcm = base64ToInt16(c);
      if (skip >= pcm.length) {
        skip -= pcm.length;
        continue;
      }
      this.player.push(id, skip ? pcm.subarray(skip) : pcm);
      skip = 0;
      queued = true;
    }
    r.chunks = [];
    if (!queued && r.done) return false;
    // Whatever was waiting on the face is replaced by the player's own started / stopped.
    this.clearFaceTimers();
    if (r.done) this.player.end(id);
    this.cb.log(`face: ${queued ? 'playing the rest of the reply directly' : 'the rest of the reply plays directly'}`);
    return true;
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

  // ---------------------------------------------------------------- subtitles

  /** While the patient is heard: show the words of the current sentence up to about where the voice is. */
  private startSubtitles() {
    if (!this.cb.subtitle || this.closed) return;
    if (this.subClear) clearTimeout(this.subClear);
    this.subClear = null;
    if (this.subTimer) return;
    this.subTimer = setInterval(() => this.tickSubtitle(), 120);
    this.tickSubtitle();
  }

  private tickSubtitle(all = false) {
    const start = this.heardStart;
    const item = this.responseItems(this.replyId ?? undefined)[0] ?? (this.assistantItemId ? this.byId.get(this.assistantItemId) : undefined);
    if (start == null || !item?.text) return;
    const words = this.words(item.text);
    const rate = this.wps || DEFAULT_WPS * this.speed;
    // Like real captions: the line being spoken, shown once its first word has (about) been heard. The text runs
    // ahead of the voice, so the timing comes from the voice's own pace, with a breath after each full stop.
    const n = all ? words.length : wordsStarted(words, (performance.now() - start) / 1000 - CAPTION_LAG_S, rate);
    if (n === 0) return;
    const line = captionLines(words).find((l) => n - 1 >= l.from && n - 1 < l.to);
    if (line) this.cb.subtitle?.(words.slice(line.from, line.to).join(' '));
  }

  /** The reply is over (or cut off): keep its last words up a moment, then clear. */
  private stopSubtitles(holdMs: number) {
    if (this.subTimer) {
      clearInterval(this.subTimer);
      this.subTimer = null;
      if (holdMs > 400) this.tickSubtitle(true);
    }
    if (this.subClear) clearTimeout(this.subClear);
    this.subClear = setTimeout(() => {
      this.subClear = null;
      this.cb.subtitle?.(null);
    }, holdMs);
  }

  /** The whole reply has been heard (or cut off): its captions can be saved. */
  private replyHeardOut() {
    this.stopSubtitles(1400);
    this.heardEndAt = performance.now();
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
      case 'input_audio_buffer.speech_started': {
        // The utterance began at the latest onset the mic heard (the server's event comes a little later).
        const now = performance.now();
        this.utter = { start: this.voiceOnsetAt > 0 && now - this.voiceOnsetAt < 2500 ? this.voiceOnsetAt : now - 250, end: 0 };
        this.studentStartedDuringPatient = this.patientAudible();
        if (this.studentStartedDuringPatient) this.bargeIn();
        // Hands-free pre-recall: a new question starts (push-to-talk starts it on the button).
        if (this.opts.prerecall && !this.opts.pushToTalk) this.beginQuestion(this.studentStartedDuringPatient);
        this.cb.speaking('student');
        break;
      }
      case 'input_audio_buffer.speech_stopped':
        if (this.utter) this.utter.end = this.lastVoiceAt > this.utter.start ? this.lastVoiceAt : performance.now();
        this.markTurnEnd();
        this.cb.speaking(null);
        break;
      case 'input_audio_buffer.committed':
        if (ev.item_id) {
          if (this.opts.prerecall) {
            // Hands-free: the question is complete now. Push-to-talk started its answer on release already.
            if (!this.opts.pushToTalk && this.prTurn) void this.answerQuestion(this.prTurn);
            const item = this.studentItem(ev.item_id, ev.previous_item_id);
            item.committedAt ??= performance.now();
            const pr = this.awaitingItem;
            this.awaitingItem = null;
            if (pr) {
              pr.itemId = ev.item_id;
              this.applyPr(pr);
            } else this.noteUtterance(ev.item_id);
            this.emitItems();
            void this.flush();
            break;
          }
          this.noteUtterance(ev.item_id);
          if (this.paceNote && !this.holdFor) this.hold(ev.item_id);
          this.studentItem(ev.item_id, ev.previous_item_id).committedAt ??= performance.now();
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
        if (item.final || item.prepared) break;
        item.text += ev.delta ?? '';
        this.emitItems();
        break;
      }
      case 'conversation.item.input_audio_transcription.completed': {
        const item = this.addItem(ev.item_id, 'student');
        // Pre-recall: the live transcript already made this turn (and its answer); keep that text.
        if (item.prepared) {
          item.rtText = String(ev.transcript ?? '').trim();
          break;
        }
        const text = String(ev.transcript ?? item.text).trim();
        if (isEcho(text, this.recentPatientLines())) {
          this.dropEcho(item);
          this.emitItems();
          void this.flush();
          break;
        }
        item.text = text;
        item.final = true;
        if (!item.text) item.failed = true;
        if (this.holdFor === item.id) this.release(item.text);
        this.emitItems();
        void this.flush();
        break;
      }
      case 'conversation.item.input_audio_transcription.failed': {
        const item = this.addItem(ev.item_id, 'student');
        if (item.prepared) break;
        item.final = true;
        item.failed = true;
        if (this.holdFor === item.id) this.release(null);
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
        // The answer is on its way: the remark (if any) is in it, so the next one goes without.
        if (this.remarkNow) this.clearRemark();
        this.patientSpeaking = true;
        this.patientAudioStart = performance.now();
        this.playing = { responseId: ev.response_id, start: this.patientAudioStart };
        this.replyId = ev.response_id ?? null;
        const mine = this.responseItems(ev.response_id);
        for (const i of mine) i.audioStarted = true;
        // Through the face when it is ready, else straight to the speaker. Decided per reply, never halfway (over a
        // WebSocket it was decided when the first chunk arrived).
        const viaFace = this.ws ? !!this.wsReplies.get(ev.response_id)?.viaFace && !!this.avatar?.ready : !!this.avatar?.ready;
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
          // Over a WebSocket the audio arrives faster than it is spoken: its length, not the clock, gives the duration.
          const ws = this.ws ? this.wsReplies.get(this.playing.responseId) : undefined;
          const secs = ws ? ws.samples / 24000 : (performance.now() - this.playing.start) / 1000;
          const said = this.responseItems(this.playing.responseId).filter((i) => i.final && !i.interrupted);
          const saidWords = said.flatMap((i) => this.words(i.text));
          const n = saidWords.length;
          // The pace while speaking: the pauses after full stops and commas are not words.
          const speaking = secs - saidWords.reduce((a, w) => a + pauseAfter(w), 0);
          if (secs > 1.5 && n >= 5 && speaking > 0.8) {
            const rate = Math.min(4, n / speaking);
            this.wps = this.wps ? this.wps * 0.6 + rate * 0.4 : rate;
          }
        }
        this.playing = null;
        this.patientSpeaking = false;
        if (this.viaFace && ev.type === 'output_audio_buffer.stopped') {
          // The server has sent everything; the face is still saying the last part of it.
          this.avatar?.finish(this.ws ? 0 : undefined);
          const left = this.audioLeftMs();
          if (this.faceEnd) clearTimeout(this.faceEnd);
          if (!this.faceSpeaking) {
            this.faceEnd = setTimeout(() => this.replyHeardOut(), (this.faceDelay || FACE_DELAY_GUESS_MS) + 1500 + left);
          } else {
            this.faceEnd = setTimeout(() => this.replyHeardOut(), Math.max(8000, left + 1500));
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
        if (this.greetPending) {
          this.greetPending = false;
          this.greetResponseId = ev.response?.id ?? null;
        }
        this.responseCreatedAt = performance.now();
        // A reply started (noise, a new utterance) while the patient's facts are still on their way: without them the
        // model talks about waiting. The answer comes once the recall is back.
        if (this.pendingCalls > 0) {
          this.send({ type: 'response.cancel' });
          this.cb.log('cancelled a reply that started before the recall came back');
        }
        // The server answered on its own (the question came before it heard that we hold answers): no second one.
        if (this.holdFor) this.dropHold();
        break;
      case 'response.done': {
        this.responseActive = false;
        // An answer asked for while this response was still running (fast recalls): make it now.
        if (this.wantResponse && this.pendingCalls === 0) {
          const next = this.wantResponse;
          this.wantResponse = null;
          this.send(next);
        }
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
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), this.recallTimeoutMs);
    try {
      const res = await fetch(`/api/sessions/${this.sessionId}/recall`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(args), signal: abort.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      output = await res.json();
    } catch (e) {
      output = { status: 'vague', say: [], note: 'Answer briefly and vaguely; add nothing new.' };
      this.cb.log(`recall failed: ${abort.signal.aborted ? `no answer in ${this.recallTimeoutMs} ms` : (e as Error).message}`);
    } finally {
      clearTimeout(timer);
    }
    this.cb.log(`recall(${args.topic}, ${args.specificity}) → ${(output as { status?: string }).status} in ${Math.round(performance.now() - t0)} ms`);
    this.send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: callId, output: JSON.stringify(output) } });
    this.pendingCalls -= 1;
    if (this.pendingCalls === 0) this.requestResponse();
  }

  /** Ask for the answer; if a response is still running (the recall call's own), right after it ends. */
  private wantResponse: Record<string, unknown> | null = null;
  private requestResponse(response?: Record<string, unknown>) {
    const ev = response ? { type: 'response.create', response } : { type: 'response.create' };
    if (this.responseActive) {
      this.wantResponse = ev;
      return;
    }
    this.send(ev);
  }

  updateInstructions(instructions: string) {
    this.baseInstructions = instructions;
    this.pushInstructions();
  }

  private pushInstructions() {
    const instructions = this.remarkNow ? `${this.baseInstructions}\n\n${this.remarkNow}` : this.baseInstructions;
    if (instructions) this.send({ type: 'session.update', session: { type: 'realtime', instructions } });
  }

  /** Turn detection; while a remark is armed the server leaves the next answer to us (see hold). */
  private sendTurnDetection() {
    // Pre-recall makes every answer itself, once the facts are decided.
    const turn_detection = this.opts.pushToTalk ? null : { type: 'semantic_vad', eagerness: this.opts.eagerness, create_response: !this.paceNote && !this.opts.prerecall, interrupt_response: true };
    this.send({ type: 'session.update', session: { type: 'realtime', audio: { input: { turn_detection } } } });
  }

  private setPaceNote(note: string | null) {
    const changed = !!note !== !!this.paceNote;
    this.paceNote = note;
    if (changed) {
      if (note) this.cb.log('you are rushing: the next answer may remark on it');
      if (!this.opts.pushToTalk) this.sendTurnDetection();
    }
  }

  /** Wait for this question's transcript before the answer is made (at most 2.5 s). */
  private hold(itemId: string) {
    this.holdFor = itemId;
    if (this.holdTimer) clearTimeout(this.holdTimer);
    this.holdTimer = setTimeout(() => this.release(null), 2500);
  }

  private dropHold() {
    this.holdFor = null;
    if (this.holdTimer) clearTimeout(this.holdTimer);
    this.holdTimer = null;
  }

  /** Make the held answer: with the remark only if the question it answers was fast as well. */
  private release(text: string | null) {
    const id = this.holdFor;
    if (!id) return;
    this.dropHold();
    const note = this.paceNote;
    const d = text ? measureDelivery(text, this.timing.get(id) ?? {}) : null;
    if (note && d?.fast) {
      this.remarkNow = note;
      if (this.remarkTimer) clearTimeout(this.remarkTimer);
      this.remarkTimer = setTimeout(() => this.clearRemark(), 20_000);
      this.pushInstructions();
      this.cb.log(`the patient remarks on your pace (this question: ${d.wpm} words a minute)`);
    }
    this.send({ type: 'response.create' });
    // Used up either way; the server arms it again if the student keeps rushing (at most twice per interview).
    this.setPaceNote(null);
  }

  /** The answer with the remark has started (or never came): back to the plain instructions. */
  private clearRemark() {
    if (this.remarkTimer) clearTimeout(this.remarkTimer);
    this.remarkTimer = null;
    if (!this.remarkNow) return;
    this.remarkNow = null;
    this.pushInstructions();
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
    this.micOpen = !on;
    this.sendTurnDetection();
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
    this.micOpen = true;
    if (this.opts.prerecall) this.beginQuestion(this.studentStartedDuringPatient);
    // Push-to-talk: the utterance starts when the mic first hears the voice after the press.
    this.utter = { start: 0, end: 0 };
    this.cb.speaking('student');
  }

  pttUp() {
    if (!this.opts.pushToTalk) return;
    const track = this.mic?.getAudioTracks()[0];
    // Keep the mic open briefly (80 ms) so the final WebRTC packet is not clipped without adding dead wait.
    setTimeout(() => {
      if (track && this.opts.pushToTalk) track.enabled = false;
      if (this.opts.pushToTalk) this.micOpen = false;
      if (this.utter && this.utter.start) this.utter.end = this.lastVoiceAt > this.utter.start ? this.lastVoiceAt : 0;
      this.markTurnEnd();
      this.send({ type: 'input_audio_buffer.commit' });
      if (this.opts.prerecall && this.prTurn) {
        void this.answerQuestion(this.prTurn);
        return;
      }
      // Armed: the committed event holds the answer until the transcript is in (see hold).
      if (!this.paceNote) this.send({ type: 'response.create' });
    }, 80);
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
    const interruption = this.studentStartedDuringPatient;
    this.studentItem(id, null, text);
    this.emitItems();
    this.send({ type: 'conversation.item.create', item: { id, type: 'message', role: 'user', content: [{ type: 'input_text', text }] } });
    if (this.opts.prerecall) {
      const pr: PrTurn = { itemId: id, text, interruption };
      this.applyPr(pr);
      await this.respondPrepared(pr, text, undefined, 0);
      return;
    }
    // Send first, classify in parallel: trust and mood updates apply from the next turn (keeps latency low).
    this.send({ type: 'response.create' });
    void this.flush();
  }

  // ---------------------------------------------------------------- pre-recall

  /**
   * The live transcript for fast answers: Deepgram, or the browser's own recognition only when switched on
   * (localStorage medbot.browserStt = 1; it hears medical words less well). Without a microphone, typed questions still
   * take the fast path (they need no transcript).
   */
  private async setUpTranscriber(micP: Promise<MediaStream>) {
    let mic: MediaStream;
    try {
      mic = await micP;
    } catch {
      return;
    }
    let late = false;
    const allowBrowser = (() => {
      try {
        return localStorage.getItem('medbot.browserStt') === '1';
      } catch {
        return false;
      }
    })();
    const sttP = startStt(this.sessionId, mic, { interim: (text) => this.onInterim(text), log: (line) => this.cb.log(line) }, allowBrowser ? 'auto' : 'deepgram').then((s) => {
      if (late || this.closed) s?.close();
      return s;
    });
    const stt = await Promise.race([sttP, new Promise<null>((r) => setTimeout(() => r(null), 3000))]);
    late = true;
    if (this.closed) {
      stt?.close();
      return;
    }
    if (!stt) {
      this.opts.prerecall = false;
      this.cb.log('fast answers need the live transcript (Deepgram), which is not available: answers use the usual look-up');
      return;
    }
    this.stt = stt;
    if (!this.opts.pushToTalk) stt.begin();
  }

  /** A question starts (button pressed, or the realtime server heard speech in hands-free mode). */
  private beginQuestion(interruption: boolean) {
    this.prTurn = { interruption };
    this.lastSpec = '';
    this.specPending = null;
    this.stt?.begin();
  }

  /** While the student talks: let the server classify what they have said so far (Deepgram sends about one interim a second). */
  private onInterim(text: string) {
    if (!this.opts.prerecall || !this.prTurn) return;
    if (this.specTimer) clearTimeout(this.specTimer);
    this.specPending = text;
    this.specTimer = setTimeout(() => this.sendSpec(), 80);
  }

  /**
   * Send the pending partial as a guess. Its last word is the one Deepgram most often revises ("chess" → "chest"), so
   * the same words without it go along: whichever is a clean start of the final question can be used.
   */
  private sendSpec() {
    if (this.specTimer) clearTimeout(this.specTimer);
    this.specTimer = null;
    const t = (this.specPending ?? '').trim();
    this.specPending = null;
    if (!this.prTurn || t === this.lastSpec) return;
    const words = t.split(/\s+/);
    if (words.length < 2) return;
    this.lastSpec = t;
    const also = words.length >= 4 ? [words.slice(0, -1).join(' ')] : [];
    api.post(`/api/sessions/${this.sessionId}/voice/prepare`, { text: t, also, final: false }).catch(() => undefined);
  }

  /** The question is over: get its final transcript, then its answer. */
  private async answerQuestion(pr: PrTurn) {
    // A partial that came in just before the student stopped: guess it now, while the final words are on their way.
    if (this.specPending != null && this.prTurn === pr) this.sendSpec();
    if (this.prTurn === pr) this.prTurn = null;
    if (!pr.itemId) this.awaitingItem = pr;
    const timing = this.takeUtterance();
    if (this.specTimer) clearTimeout(this.specTimer);
    this.specTimer = null;
    this.specPending = null;
    const t0 = performance.now();
    const text = this.stt ? (await this.stt.finish(700)).trim() : '';
    if (this.closed) return;
    const sttMs = Math.round(performance.now() - t0);
    if (!text) {
      this.fallback(pr, this.stt ? 'no live transcript' : 'no live transcriber');
      return;
    }
    if (isEcho(text, this.recentPatientLines())) {
      pr.echo = true;
      this.applyPr(pr);
      this.cb.log("dropped a question that repeated the patient's own words (speaker echo)");
      return;
    }
    pr.text = text;
    this.applyPr(pr);
    await this.respondPrepared(pr, text, timing, sttMs);
  }

  /** The usual way: the realtime transcript and the recall tool (and the turn is saved from that transcript). */
  private fallback(pr: PrTurn, why: string) {
    pr.fallback = true;
    const item = pr.itemId ? this.byId.get(pr.itemId) : undefined;
    if (item && item.prepared && item.serverIndex === undefined) {
      // Saved the usual way, from the realtime transcript (which may already be here).
      item.prepared = false;
      item.posted = false;
      if (pr.itemId?.startsWith('typed_')) item.final = true;
      else if (item.rtText !== undefined) {
        item.text = item.rtText;
        item.final = true;
        if (!item.text) item.failed = true;
      }
      this.emitItems();
    }
    this.cb.log(`${why}: this answer is made the usual way`);
    this.requestResponse();
    void this.flush();
  }

  /** Mark the question's conversation item as handled by pre-recall (text, saved) once both are known. */
  private applyPr(pr: PrTurn) {
    if (!pr.itemId) return;
    const item = this.byId.get(pr.itemId);
    if (!item) return;
    if (pr.echo) {
      this.dropEcho(item);
      this.emitItems();
      return;
    }
    if (pr.fallback) return;
    item.prepared = true;
    item.posted = true;
    if (pr.text) {
      item.text = pr.text;
      item.final = true;
    }
    if (pr.serverIndex !== undefined) item.serverIndex = pr.serverIndex;
    this.emitItems();
  }

  /** Patient answers before this question that are not saved yet: they go along with it, so the order holds. */
  private takeUnsavedPatients(pr: PrTurn): { text: string; latencyMs?: number; interrupted: boolean }[] {
    const idx = pr.itemId ? this.list.findIndex((i) => i.id === pr.itemId) : this.list.length;
    const before = this.list.slice(0, idx < 0 ? this.list.length : idx);
    const out: { text: string; latencyMs?: number; interrupted: boolean; item: Item }[] = [];
    for (const i of before) {
      if (i.role !== 'patient' || i.posted) continue;
      i.posted = true;
      if (!i.final) {
        i.text = i.interrupted && i.heardMs != null ? this.heardText(i.text, i.heardMs) : i.text.trim();
        i.final = true;
        if (!i.text) i.failed = true;
      }
      if (i.failed || !i.text) continue;
      out.push({ text: i.text, latencyMs: i.latencyMs, interrupted: !!i.interrupted, item: i });
    }
    this.pendingPatients = out.map((o) => o.item);
    return out.map(({ item: _i, ...rest }) => rest);
  }
  private pendingPatients: Item[] = [];

  /** The previous note is out of date: only this question's note stays in the conversation. */
  private injectNote(note: string) {
    if (this.noteId) this.send({ type: 'conversation.item.delete', item_id: this.noteId });
    this.noteNo += 1;
    this.noteId = `note_${Date.now().toString(36)}_${this.noteNo}`;
    this.send({ type: 'conversation.item.create', item: { id: this.noteId, type: 'message', role: 'system', content: [{ type: 'input_text', text: note }] } });
  }

  /** Our server decides what the patient may say for this question; then the answer is asked for (one model pass). */
  private async respondPrepared(pr: PrTurn, text: string, timing: { speechMs: number; gapMs?: number } | undefined, sttMs: number) {
    const patients = this.takeUnsavedPatients(pr);
    const sent = this.pendingPatients;
    this.pendingPatients = [];
    const t0 = performance.now();
    const abort = new AbortController();
    // The server falls back by itself after 1.6 s; this only catches a server that does not answer at all.
    const timer = setTimeout(() => abort.abort(), 6000);
    let r: { fallback?: boolean; note: string; toolChoice: 'auto' | 'none'; instructions: string; index: number; patientIndexes: (number | null)[]; avatarCue?: string | null; delivery?: { wpm?: number; fillers: number; fast: boolean } | null; gateMs: number; reused: boolean; decisions: string[] };
    try {
      const res = await fetch(`/api/sessions/${this.sessionId}/voice/prepare`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, final: true, interruption: pr.interruption, delivery: timing, patients }),
        signal: abort.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      r = await res.json();
    } catch (e) {
      clearTimeout(timer);
      if (this.closed) return;
      this.fallback(pr, `prepare failed (${abort.signal.aborted ? 'no answer in 4 s' : (e as Error).message})`);
      return;
    }
    clearTimeout(timer);
    if (this.closed) return;
    const serverMs = Math.round(performance.now() - t0);
    sent.forEach((it, i) => {
      const idx = r.patientIndexes?.[i];
      if (typeof idx === 'number') it.serverIndex = idx;
    });
    if (r.fallback) {
      // The gate was too slow: this answer looks its facts up (recall). Our server records the question itself once the
      // gate is back, so it stays saved here (never a second time from the realtime transcript).
      this.updateInstructions(r.instructions);
      this.requestResponse();
      this.cb.log(`the gate took over ${serverMs} ms: this answer uses the look-up`);
      return;
    }
    if (r.avatarCue !== undefined) this.avatar?.cue(r.avatarCue ?? null);
    this.updateInstructions(r.instructions);
    this.injectNote(r.note);
    this.requestResponse({ tool_choice: r.toolChoice });
    pr.serverIndex = r.index;
    this.applyPr(pr);
    if (r.delivery?.wpm) {
      this.cb.pace?.(r.delivery.wpm, r.delivery.fast);
      this.cb.log(`your pace: ${r.delivery.wpm} words a minute${r.delivery.fast ? ' (fast)' : ''}${r.delivery.fillers ? `, ${r.delivery.fillers} filler word${r.delivery.fillers > 1 ? 's' : ''}` : ''}`);
    }
    this.cb.log(`prepared: transcript ${sttMs} ms, server ${serverMs} ms (${r.reused ? 'guessed while you spoke' : `gate ${r.gateMs} ms`}) · ${r.decisions.join(', ') || 'no story topic'}`);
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
    if (this.meterTimer) clearInterval(this.meterTimer);
    if (this.stuckTimer) clearTimeout(this.stuckTimer);
    if (this.holdTimer) clearTimeout(this.holdTimer);
    if (this.remarkTimer) clearTimeout(this.remarkTimer);
    if (this.specTimer) clearTimeout(this.specTimer);
    if (this.subTimer) clearInterval(this.subTimer);
    if (this.subClear) clearTimeout(this.subClear);
    this.cb.subtitle?.(null);
    this.clearFaceTimers();
    this.stt?.close();
    this.stt = null;
    this.untapMic?.();
    this.player?.close();
    try {
      this.ws?.close();
    } catch {
      /* closed */
    }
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
