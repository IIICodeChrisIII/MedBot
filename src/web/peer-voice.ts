import { peer, type PeerRole, type Signal } from './peer';

/**
 * Voice for peer roleplay.
 * - Audio goes straight between the two browsers (WebRTC). The doctor's browser makes the offer; the offer and
 *   answer travel through the room's signal list (polled), with all ICE candidates inside the SDP (no trickle),
 *   which keeps the polling simple. STUN only: on very strict networks the call can fail; text keeps working.
 * - Each browser captions its own microphone and posts the captions to the chat, so the AI monitor can follow:
 *   an OpenAI transcription-only realtime session when the server has a key, else the browser's speech recognition.
 */

export type PeerVoiceStatus = 'idle' | 'connecting' | 'waiting' | 'live' | 'error' | 'closed';

interface Opts {
  roomId: string;
  role: PeerRole;
  onStatus: (s: PeerVoiceStatus, detail?: string) => void;
  onCaption: (text: string) => void;
  onInterim: (text: string) => void;
}

const ICE = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];

function gathered(pc: RTCPeerConnection, maxMs = 2500): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      pc.removeEventListener('icegatheringstatechange', check);
      resolve();
    };
    const check = () => pc.iceGatheringState === 'complete' && done();
    pc.addEventListener('icegatheringstatechange', check);
    setTimeout(done, maxMs);
  });
}

export class PeerVoice {
  private pc: RTCPeerConnection | null = null;
  private mic: MediaStream | null = null;
  private audio: HTMLAudioElement;
  private gen = 0;
  private handled = -1;
  private stopped = false;
  private captions: Captioner | null = null;

  constructor(private o: Opts) {
    this.audio = new Audio();
    this.audio.autoplay = true;
  }

  async start() {
    this.o.onStatus('idle');
    try {
      this.mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    } catch (e) {
      this.o.onStatus('error', `Microphone blocked: ${(e as Error).message}`);
      return;
    }
    if (this.stopped) return this.stop();
    this.captions = new Captioner(this.o.roomId, this.mic, this.o.onCaption, this.o.onInterim, (d) => this.o.onStatus(this.pc?.connectionState === 'connected' ? 'live' : 'waiting', d));
    void this.captions.start();
    if (this.o.role === 'doctor') await this.offer();
    else {
      this.o.onStatus('waiting');
      // Ask for a fresh offer: the doctor may have offered before this page opened.
      await peer.signal(this.o.roomId, 'bye', { restart: true }, 0).catch(() => undefined);
    }
  }

  /** Signals that were already there when the page opened are history: only newer ones count. */
  markHistory(n: number) {
    if (this.handled < 0) this.handled = n;
  }

  private newPc(): RTCPeerConnection {
    this.pc?.close();
    const pc = new RTCPeerConnection({ iceServers: ICE });
    for (const t of this.mic?.getAudioTracks() ?? []) pc.addTrack(t, this.mic!);
    pc.ontrack = (e) => {
      this.audio.srcObject = e.streams[0] ?? new MediaStream([e.track]);
      void this.audio.play().catch(() => undefined);
    };
    pc.onconnectionstatechange = () => {
      if (pc !== this.pc) return;
      const s = pc.connectionState;
      if (s === 'connected') this.o.onStatus('live');
      else if (s === 'connecting' || s === 'new') this.o.onStatus('connecting');
      else if (s === 'disconnected') this.o.onStatus('waiting', 'Connection dropped, trying again…');
      else if (s === 'failed') this.o.onStatus('error', 'No direct connection (strict network?). Keep typing, or try Reconnect.');
    };
    this.pc = pc;
    return pc;
  }

  private async offer() {
    this.gen = Date.now();
    const gen = this.gen;
    const pc = this.newPc();
    this.o.onStatus('connecting');
    await pc.setLocalDescription(await pc.createOffer());
    await gathered(pc);
    if (gen !== this.gen || this.stopped) return;
    await peer.signal(this.o.roomId, 'offer', pc.localDescription?.toJSON(), gen).catch((e) => this.o.onStatus('error', (e as Error).message));
    this.o.onStatus('waiting');
  }

  async handleSignals(all: Signal[]) {
    if (this.handled < 0) this.handled = 0;
    const fresh = all.slice(this.handled).filter((s) => s.from !== this.o.role);
    this.handled = all.length;
    if (!fresh.length || this.stopped) return;
    // Only the newest offer matters.
    const lastOffer = fresh.map((s) => s.type).lastIndexOf('offer');
    for (const [i, s] of fresh.entries()) {
      try {
        if (s.type === 'offer' && i === lastOffer && this.o.role === 'patient') {
          this.gen = s.gen;
          const pc = this.newPc();
          this.o.onStatus('connecting');
          await pc.setRemoteDescription(s.data as RTCSessionDescriptionInit);
          await pc.setLocalDescription(await pc.createAnswer());
          await gathered(pc);
          if (s.gen !== this.gen) continue;
          await peer.signal(this.o.roomId, 'answer', pc.localDescription?.toJSON(), s.gen);
        } else if (s.type === 'answer' && this.o.role === 'doctor' && s.gen === this.gen && this.pc?.signalingState === 'have-local-offer') {
          await this.pc.setRemoteDescription(s.data as RTCSessionDescriptionInit);
        } else if (s.type === 'bye' && this.o.role === 'doctor' && (s.data as { restart?: boolean } | null)?.restart) {
          await this.offer();
        }
      } catch (e) {
        this.o.onStatus('error', (e as Error).message);
      }
    }
  }

  async reconnect() {
    if (this.o.role === 'doctor') await this.offer();
    else {
      this.o.onStatus('waiting');
      await peer.signal(this.o.roomId, 'bye', { restart: true }, 0).catch(() => undefined);
    }
    if (this.captions && !this.captions.running) void this.captions.start();
  }

  setMuted(m: boolean) {
    for (const t of this.mic?.getAudioTracks() ?? []) t.enabled = !m;
    this.captions?.setPaused(m);
  }

  stop() {
    this.stopped = true;
    this.captions?.stop();
    this.pc?.close();
    this.pc = null;
    for (const t of this.mic?.getTracks() ?? []) t.stop();
    this.audio.srcObject = null;
    this.o.onStatus('closed');
  }
}

/* ---------------------------------------------------------------- captions of my own microphone */

class Captioner {
  running = false;
  private pc: RTCPeerConnection | null = null;
  private rec: any = null;
  private paused = false;
  private partial = new Map<string, string>();

  constructor(
    private roomId: string,
    private mic: MediaStream,
    private onCaption: (t: string) => void,
    private onInterim: (t: string) => void,
    private note: (d: string) => void,
  ) {}

  async start() {
    this.running = true;
    try {
      await this.openai();
      this.note('captions: OpenAI');
    } catch (e) {
      if (this.browser()) this.note('captions: browser speech recognition');
      else {
        this.running = false;
        this.note(`No captions here (${(e as Error).message.slice(0, 80)}). The AI only sees what you type.`);
      }
    }
  }

  private async openai() {
    const tok = await peer.transcribeToken(this.roomId, localStorage.getItem('frank.mic') === 'laptop' ? 'laptop' : 'headset');
    const pc = new RTCPeerConnection();
    for (const t of this.mic.getAudioTracks()) pc.addTrack(t, this.mic);
    const dc = pc.createDataChannel('oai-events');
    dc.onmessage = (e) => {
      let ev: any;
      try {
        ev = JSON.parse(e.data);
      } catch {
        return;
      }
      if (ev.type === 'conversation.item.input_audio_transcription.delta') {
        const cur = (this.partial.get(ev.item_id) ?? '') + (ev.delta ?? '');
        this.partial.set(ev.item_id, cur);
        if (!this.paused) this.onInterim(cur);
      } else if (ev.type === 'conversation.item.input_audio_transcription.completed') {
        this.partial.delete(ev.item_id);
        const text = String(ev.transcript ?? '').trim();
        if (text && !this.paused) this.onCaption(text);
        else this.onInterim('');
      }
    };
    await pc.setLocalDescription(await pc.createOffer());
    const res = await fetch('https://api.openai.com/v1/realtime/calls', {
      method: 'POST',
      body: pc.localDescription!.sdp,
      headers: { Authorization: `Bearer ${tok.value}`, 'Content-Type': 'application/sdp' },
    });
    if (!res.ok) {
      pc.close();
      throw new Error(`transcription ${res.status}`);
    }
    await pc.setRemoteDescription({ type: 'answer', sdp: await res.text() });
    this.pc = pc;
  }

  private browser(): boolean {
    const SR = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
    if (!SR) return false;
    const rec = new SR();
    rec.lang = 'en-GB';
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (e: any) => {
      if (this.paused) return;
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) {
          const t = String(r[0].transcript).trim();
          if (t) this.onCaption(t);
        } else interim += r[0].transcript;
      }
      this.onInterim(interim);
    };
    rec.onend = () => {
      if (this.running) setTimeout(() => this.running && rec.start(), 250);
    };
    rec.onerror = (e: any) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        this.running = false;
        this.note('Browser captions are blocked here. The AI only sees what you type.');
      }
    };
    try {
      rec.start();
    } catch {
      return false;
    }
    this.rec = rec;
    return true;
  }

  setPaused(p: boolean) {
    this.paused = p;
    if (p) this.onInterim('');
  }

  stop() {
    this.running = false;
    this.pc?.close();
    this.pc = null;
    try {
      this.rec?.stop();
    } catch {
      /* already stopped */
    }
    this.rec = null;
  }
}
