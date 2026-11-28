import { api } from './api';

/**
 * Browser side of voice mode: OpenAI Realtime speech-to-speech over WebRTC with an ephemeral key from our
 * server. The realtime model asks our server what the patient may say (recall tool); every completed
 * transcript goes to the server, which updates trust/emotion and the ledger and returns new instructions.
 */

export type VoiceStatus = 'idle' | 'connecting' | 'live' | 'error' | 'closed';

export interface VoiceCallbacks {
  status(s: VoiceStatus, detail?: string): void;
  studentPartial(text: string): void;
  studentFinal(text: string): void;
  patientPartial(text: string): void;
  patientFinal(text: string): void;
  latency(ms: number): void;
  speaking(who: 'patient' | 'student' | null): void;
  level(v: number): void;
  log(line: string): void;
}

export interface VoiceOptions {
  pushToTalk: boolean;
  eagerness: 'low' | 'medium' | 'high' | 'auto';
}

const WORDS_PER_SECOND = 2.6;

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
  private interruptedItems = new Set<string>();
  private patientText = '';
  private studentPartials = new Map<string, string>();
  private lastLatency: number | undefined;
  private model = '';
  private closed = false;
  private pendingCalls = 0;
  noMic = false;

  constructor(
    private sessionId: string,
    private opts: VoiceOptions,
    private cb: VoiceCallbacks,
  ) {}

  async connect() {
    this.cb.status('connecting');
    try {
      const tok = await api.post<{ value: string; model: string }>('/api/realtime/token', { sessionId: this.sessionId, eagerness: this.opts.eagerness, pushToTalk: this.opts.pushToTalk });
      this.model = tok.model;
      try {
        this.mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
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
      const track = this.mic.getAudioTracks()[0]!;
      track.enabled = !this.opts.pushToTalk;
      this.startMeter(this.mic);

      const pc = new RTCPeerConnection();
      this.pc = pc;
      this.audioEl = new Audio();
      this.audioEl.autoplay = true;
      pc.ontrack = (e) => {
        if (this.audioEl) this.audioEl.srcObject = e.streams[0]!;
      };
      pc.addTrack(track, this.mic);
      const dc = pc.createDataChannel('oai-events');
      this.dc = dc;
      dc.onopen = () => {
        this.cb.status('live');
        this.cb.log(`connected · ${this.model}`);
      };
      dc.onclose = () => {
        if (!this.closed) this.cb.status('closed', 'data channel closed');
      };
      dc.onmessage = (e) => this.onEvent(JSON.parse(e.data));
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
      await pc.setRemoteDescription({ type: 'answer', sdp: await res.text() });
    } catch (e) {
      this.cb.status('error', (e as Error).message);
      this.close();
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

  /** End of the student's speech: the last time the local mic heard voice (falls back to now). */
  private markTurnEnd() {
    const now = performance.now();
    this.turnEndAt = now - this.lastVoiceAt < 3000 ? this.lastVoiceAt : now;
    this.awaitingFirstAudio = true;
  }

  private bargeIn() {
    if (!this.patientSpeaking) return;
    const played = Math.max(0, Math.round(performance.now() - this.patientAudioStart));
    if (this.assistantItemId) {
      this.interruptedItems.add(this.assistantItemId);
      this.send({ type: 'conversation.item.truncate', item_id: this.assistantItemId, content_index: 0, audio_end_ms: played });
    }
    this.send({ type: 'output_audio_buffer.clear' });
    this.patientSpeaking = false;
    this.cb.speaking('student');
    this.cb.log(`barge-in after ${played} ms`);
    this.heardMs = played;
  }
  private heardMs = 0;

  private async onEvent(ev: any) {
    switch (ev.type) {
      case 'session.created':
      case 'session.updated':
        break;
      case 'input_audio_buffer.speech_started':
        this.studentStartedDuringPatient = this.patientSpeaking;
        if (this.patientSpeaking) this.bargeIn();
        this.cb.speaking('student');
        break;
      case 'input_audio_buffer.speech_stopped':
        this.markTurnEnd();
        this.cb.speaking(null);
        break;
      case 'conversation.item.input_audio_transcription.delta': {
        const t = (this.studentPartials.get(ev.item_id) ?? '') + (ev.delta ?? '');
        this.studentPartials.set(ev.item_id, t);
        this.cb.studentPartial(t);
        break;
      }
      case 'conversation.item.input_audio_transcription.completed': {
        const text = String(ev.transcript ?? '').trim();
        this.studentPartials.delete(ev.item_id);
        this.cb.studentPartial('');
        if (!text) break;
        this.cb.studentFinal(text);
        const interruption = this.studentStartedDuringPatient;
        this.studentStartedDuringPatient = false;
        try {
          const r = await api.post<{ instructions: string }>(`/api/sessions/${this.sessionId}/voice/student`, { text, interruption });
          this.updateInstructions(r.instructions);
        } catch (e) {
          this.cb.log(`student turn failed: ${(e as Error).message}`);
        }
        break;
      }
      case 'conversation.item.input_audio_transcription.failed':
        this.cb.log('transcription failed');
        break;
      case 'response.output_item.added':
      case 'conversation.item.added':
        if (ev.item?.type === 'message' && ev.item?.role === 'assistant') {
          this.assistantItemId = ev.item.id;
          this.patientText = '';
        }
        break;
      case 'response.output_audio_transcript.delta':
        this.patientText += ev.delta ?? '';
        this.cb.patientPartial(this.patientText);
        break;
      case 'response.output_audio_transcript.done': {
        let text = String(ev.transcript ?? this.patientText).trim();
        const interrupted = this.interruptedItems.has(ev.item_id);
        if (interrupted) {
          // Keep only what the student actually heard.
          const words = text.split(/\s+/);
          const heard = Math.max(1, Math.round((this.heardMs / 1000) * WORDS_PER_SECOND));
          if (heard < words.length) text = `${words.slice(0, heard).join(' ')}…`;
        }
        this.patientText = '';
        this.cb.patientPartial('');
        if (!text) break;
        this.cb.patientFinal(text);
        try {
          const r = await api.post<{ instructions: string }>(`/api/sessions/${this.sessionId}/voice/patient`, { text, latencyMs: this.lastLatency, interrupted });
          this.lastLatency = undefined;
          this.updateInstructions(r.instructions);
        } catch (e) {
          this.cb.log(`patient turn failed: ${(e as Error).message}`);
        }
        break;
      }
      case 'output_audio_buffer.started':
        this.patientSpeaking = true;
        this.patientAudioStart = performance.now();
        this.cb.speaking('patient');
        if (this.awaitingFirstAudio && this.turnEndAt > 0) {
          const ms = Math.round(performance.now() - this.turnEndAt);
          this.awaitingFirstAudio = false;
          this.lastLatency = ms;
          this.cb.latency(ms);
        }
        break;
      case 'output_audio_buffer.stopped':
      case 'output_audio_buffer.cleared':
        this.patientSpeaking = false;
        this.cb.speaking(null);
        break;
      case 'response.function_call_arguments.done':
        if (ev.name === 'recall') await this.handleRecall(ev.call_id, ev.arguments);
        break;
      case 'response.done': {
        const r = ev.response ?? {};
        if (r.usage) api.post(`/api/sessions/${this.sessionId}/voice/usage`, { usage: r.usage }).catch(() => undefined);
        if (r.status === 'failed') this.cb.log(`response failed: ${JSON.stringify(r.status_details ?? {}).slice(0, 200)}`);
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

  setPushToTalk(on: boolean) {
    this.opts.pushToTalk = on;
    const track = this.mic?.getAudioTracks()[0];
    if (track) track.enabled = !on;
    const turn_detection = on ? null : { type: 'semantic_vad', eagerness: this.opts.eagerness, create_response: true, interrupt_response: true };
    this.send({ type: 'session.update', session: { type: 'realtime', audio: { input: { turn_detection } } } });
  }

  pttDown() {
    if (!this.opts.pushToTalk) return;
    if (this.patientSpeaking) {
      this.studentStartedDuringPatient = true;
      this.send({ type: 'response.cancel' });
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
    if (track) track.enabled = false;
    this.markTurnEnd();
    this.send({ type: 'input_audio_buffer.commit' });
    this.send({ type: 'response.create' });
    this.cb.speaking(null);
  }

  async sendText(text: string) {
    if (this.patientSpeaking) {
      this.studentStartedDuringPatient = true;
      this.send({ type: 'response.cancel' });
      this.bargeIn();
    }
    this.cb.studentFinal(text);
    this.turnEndAt = performance.now();
    this.awaitingFirstAudio = true;
    const interruption = this.studentStartedDuringPatient;
    this.studentStartedDuringPatient = false;
    // Send first, classify in parallel: trust and mood updates apply from the next turn (keeps latency low).
    this.send({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } });
    this.send({ type: 'response.create' });
    api
      .post<{ instructions: string }>(`/api/sessions/${this.sessionId}/voice/student`, { text, interruption })
      .then((r) => this.updateInstructions(r.instructions))
      .catch(() => undefined);
  }

  close() {
    this.closed = true;
    cancelAnimationFrame(this.raf);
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
