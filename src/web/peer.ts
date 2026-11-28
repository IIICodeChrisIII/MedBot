import { useEffect, useRef, useState } from 'react';
import type { RoleCard, Cue, RoundScore, PeerFeedback, DoctorBrief, Badge, PeerRole } from '../engine/roleplay';
import type { Report } from '../engine/feedback';
import type { TrustDelta } from '../engine/trust';
import type { Outcome } from '../engine/outcome';

export type { RoleCard, Cue, RoundScore, PeerFeedback, DoctorBrief, Badge, PeerRole };
export type RolePref = PeerRole | 'either';
export type PeerMode = 'text' | 'voice';

/* ---------------------------------------------------------------- identity */

/**
 * Who am I in the lobby? The id lives in sessionStorage, so two tabs of one browser are two students (handy for
 * trying it alone); the name is remembered across tabs.
 */
export function peerId(): string {
  try {
    let id = sessionStorage.getItem('frank.peerId');
    if (!id) {
      id = crypto.randomUUID();
      sessionStorage.setItem('frank.peerId', id);
    }
    return id;
  } catch {
    return 'anon-' + Math.random().toString(36).slice(2);
  }
}
export function peerName(): string {
  try {
    return sessionStorage.getItem('frank.peerName') ?? localStorage.getItem('frank.peerName') ?? '';
  } catch {
    return '';
  }
}
/** The name sticks to this tab (two tabs can be two students) and becomes the default for new tabs. */
export function setPeerName(n: string) {
  try {
    sessionStorage.setItem('frank.peerName', n);
    localStorage.setItem('frank.peerName', n);
  } catch {
    /* private mode */
  }
}

/* ---------------------------------------------------------------- API */

export interface OnlineCounts {
  online: number;
  inRooms: number;
  waiting: { doctor: number; patient: number; either: number; text: number; voice: number };
}

export interface PeerMessage {
  seq: number;
  from: PeerRole;
  text: string;
  at: number;
  kind: 'chat' | 'caption';
}

export interface Signal {
  seq: number;
  from: PeerRole;
  gen: number;
  type: 'offer' | 'answer' | 'ice' | 'bye';
  data: unknown;
}

export interface BergRowChip {
  key: string;
  label: string;
  state: 'hidden' | 'found' | 'volunteered';
  redFlag: boolean;
}

export interface RoomView {
  room: { id: string; mode: PeerMode; kind: 'match' | 'invite'; offline: boolean; closed: boolean; partnerLeft: boolean; durationMs: number };
  me: { name: string; role: PeerRole | null; ready: boolean; swapVote: boolean };
  partner: { name: string; online: boolean; ready: boolean; swapVote: boolean } | null;
  serverNow: number;
  history: { no: number; label: string; doctor: string; patient: string; youWere: PeerRole | null; doctorPoints: number; uncovered: number; patientScore: number }[];
  round?: { no: number; status: 'prep' | 'live' | 'scoring' | 'ended'; label: string; caseId: string; startedAt: number | null; endedAt: number | null; durationMs: number; endReason?: 'time' | 'ended' | 'left'; analyzed: number };
  messages?: PeerMessage[];
  signals?: Signal[];
  patient?: {
    card: RoleCard;
    permitted: Record<string, number>;
    told: Record<string, number>;
    early: string[];
    trust: number;
    emotion: string;
    emotionLabel: string;
    howToTalk: string;
    cues: Cue[];
  };
  doctor?: {
    brief: DoctorBrief;
    trust: number;
    emotion: string;
    emotionLabel: string;
    lastDeltas: TrustDelta[];
    rows: BergRowChip[][];
    counts: { found: number; total: number };
    exams: { id: string; label: string; finding: string }[];
    livePoints: number;
  };
  result?: {
    report: Report;
    score: RoundScore;
    feedback: PeerFeedback;
    truths: { id: string; truth: string; category: string }[];
    hiddenDiagnosis: string;
    persona: string;
    patientSex: string;
    opening: string;
    doctorName?: string;
    patientName?: string;
    ratingByMe: { stars: number; note: string } | null;
    ratingForMe: { stars: number; note: string } | null;
    transcript: { role: PeerRole; text: string; t: number }[];
    outcome?: Outcome;
  };
}

async function j<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error((body as { error?: string }).error ?? `HTTP ${res.status}`) as Error & { status?: number; body?: unknown };
    err.status = res.status;
    err.body = body;
    throw err;
  }
  return body as T;
}
const post = <T>(url: string, body: Record<string, unknown> = {}) =>
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ uid: peerId(), ...body }) }).then((r) => j<T>(r));

export const peer = {
  hello: (name: string, status = 'lobby') => post<OnlineCounts>('/api/peer/hello', { name, status }),
  queue: (b: { name: string; pref: RolePref; mode: PeerMode; offline?: boolean }) => post<OnlineCounts & { status: 'waiting' | 'matched'; roomId?: string }>('/api/peer/queue', b),
  queueStatus: () => fetch(`/api/peer/queue?uid=${encodeURIComponent(peerId())}`).then((r) => j<Partial<OnlineCounts> & { status: 'waiting' | 'matched' | 'none'; roomId?: string; waitedMs?: number }>(r)),
  leaveQueue: () => post<{ ok: boolean }>('/api/peer/queue/leave'),
  createRoom: (b: { name: string; pref: RolePref; mode: PeerMode; caseChoice: string; minutes: number; offline?: boolean }) => post<{ roomId: string }>('/api/peer/rooms', b),
  join: (id: string, name: string) => post<{ ok: boolean }>(`/api/peer/rooms/${id}/join`, { name }),
  room: (id: string, since: number, sig: number, hb: boolean) =>
    fetch(`/api/peer/rooms/${id}?uid=${encodeURIComponent(peerId())}&since=${since}&sig=${sig}${hb ? '&hb=1' : ''}`).then((r) => j<RoomView>(r)),
  ready: (id: string) => post<{ ok: boolean }>(`/api/peer/rooms/${id}/ready`),
  say: (id: string, text: string, kind: 'chat' | 'caption' = 'chat') => post<{ seq: number }>(`/api/peer/rooms/${id}/say`, { text, kind }),
  mark: (id: string, factId: string, level: number) => post<{ ok: boolean }>(`/api/peer/rooms/${id}/mark`, { factId, level }),
  end: (id: string) => post<{ ok: boolean }>(`/api/peer/rooms/${id}/end`),
  rate: (id: string, stars: number, note: string) => post<{ ok: boolean }>(`/api/peer/rooms/${id}/rate`, { stars, note }),
  swap: (id: string) => post<{ ok: boolean }>(`/api/peer/rooms/${id}/swap`),
  leave: (id: string) => post<{ ok: boolean }>(`/api/peer/rooms/${id}/leave`),
  report: (id: string, reason: string) => post<{ ok: boolean }>(`/api/peer/rooms/${id}/report`, { reason }),
  signal: (id: string, type: Signal['type'], data: unknown, gen: number) => post<{ seq: number }>(`/api/peer/rooms/${id}/signal`, { type, data, gen }),
  transcribeToken: (id: string, mic: string) => post<{ value: string; expiresAt: number }>(`/api/peer/rooms/${id}/transcribe`, { mic }),
};

/* ---------------------------------------------------------------- live room state (polling) */

export interface RoomState {
  view: RoomView | null;
  messages: PeerMessage[];
  signals: Signal[];
  error: { status?: number; message: string; body?: any } | null;
  /** Server clock minus local clock, for the round timer. */
  skew: number;
  refresh: () => void;
}

/** Polls the room: about once a second while a round runs, slower otherwise. Messages and signals accumulate. */
export function useRoom(roomId: string): RoomState {
  const [view, setView] = useState<RoomView | null>(null);
  const [messages, setMessages] = useState<PeerMessage[]>([]);
  const [signals, setSignals] = useState<Signal[]>([]);
  const [error, setError] = useState<RoomState['error']>(null);
  const [skew, setSkew] = useState(0);
  const st = useRef({ round: 0, msgs: [] as PeerMessage[], sigs: [] as Signal[], n: 0, timer: 0 as unknown as ReturnType<typeof setTimeout>, kick: () => {} });

  useEffect(() => {
    let stop = false;
    const s = st.current;
    s.round = 0;
    s.msgs = [];
    s.sigs = [];
    const poll = async () => {
      clearTimeout(s.timer);
      let delay = 2000;
      try {
        const hb = s.n++ % 4 === 0;
        const since = s.msgs.length;
        const sigSince = s.sigs.length;
        const v = await peer.room(roomId, since, sigSince, hb);
        if (stop) return;
        const no = v.round?.no ?? 0;
        if (no !== s.round) {
          // A new round (roles switched): start the conversation over, from the first message.
          s.round = no;
          s.msgs = [];
          s.sigs = [];
          if (since > 0 || sigSince > 0) return timerAgain(0);
        }
        for (const m of v.messages ?? []) if (m.seq === s.msgs.length) s.msgs = [...s.msgs, m];
        for (const g of v.signals ?? []) if (g.seq === s.sigs.length) s.sigs = [...s.sigs, g];
        setMessages(s.msgs);
        setSignals(s.sigs);
        setView(v);
        setSkew(v.serverNow - Date.now());
        setError(null);
        delay = v.round?.status === 'live' ? (document.hidden ? 2500 : 1000) : v.round?.status === 'scoring' ? 1200 : 2000;
      } catch (e) {
        if (stop) return;
        const err = e as Error & { status?: number; body?: unknown };
        setError({ status: err.status, message: err.message, body: err.body });
        delay = err.status === 403 || err.status === 404 ? 4000 : 2500;
      }
      timerAgain(delay);
    };
    const timerAgain = (ms: number) => {
      if (!stop) s.timer = setTimeout(poll, ms);
    };
    s.kick = () => timerAgain(0);
    poll();
    return () => {
      stop = true;
      clearTimeout(s.timer);
    };
  }, [roomId]);

  return { view, messages, signals, error, skew, refresh: () => st.current.kick() };
}

/* ---------------------------------------------------------------- personal stats (this browser only) */

export interface PeerStats {
  rounds: number;
  doctorRounds: number;
  patientRounds: number;
  points: number;
  best: Record<string, number>;
  bestActing: number;
  badges: Record<string, { label: string; count: number }>;
}

export const ALL_BADGES: { id: string; label: string; role: PeerRole; how: string }[] = [
  { id: 'fear', label: 'Found the fear', role: 'doctor', how: "Get the patient to share their real worry." },
  { id: 'redflags', label: 'Red-flag hunter', role: 'doctor', how: 'Check every warning sign.' },
  { id: 'plain', label: 'Plain speaker', role: 'doctor', how: 'No unexplained medical words (6+ questions).' },
  { id: 'rapport', label: 'Rapport builder', role: 'doctor', how: 'End with trust 80 or more.' },
  { id: 'deep', label: 'Deep diver', role: 'doctor', how: 'Find two facts from the deepest layer.' },
  { id: 'clock', label: 'Beat the clock', role: 'doctor', how: 'Most of the history with a minute to spare.' },
  { id: 'actor', label: 'Method actor', role: 'patient', how: 'Acting score 90+ as the patient.' },
  { id: 'vault', label: 'The vault', role: 'patient', how: 'Nothing slips out before it is earned.' },
];

export function loadStats(): PeerStats {
  try {
    const s = JSON.parse(localStorage.getItem('frank.peerStats') ?? 'null');
    if (s && typeof s.rounds === 'number') return s;
  } catch {
    /* ignore */
  }
  return { rounds: 0, doctorRounds: 0, patientRounds: 0, points: 0, best: {}, bestActing: 0, badges: {} };
}

/** Count a finished round once per browser. */
export function recordRound(key: string, role: PeerRole, label: string, score: RoundScore): boolean {
  try {
    const seen: string[] = JSON.parse(localStorage.getItem('frank.peerSeen') ?? '[]');
    if (seen.includes(key)) return false;
    seen.push(key);
    localStorage.setItem('frank.peerSeen', JSON.stringify(seen.slice(-200)));
    const s = loadStats();
    s.rounds += 1;
    if (role === 'doctor') {
      s.doctorRounds += 1;
      s.points += score.doctor.points;
      s.best[label] = Math.max(s.best[label] ?? 0, score.doctor.points);
      for (const b of score.doctor.badges) s.badges[b.id] = { label: b.label, count: (s.badges[b.id]?.count ?? 0) + 1 };
    } else {
      s.patientRounds += 1;
      s.points += Math.round(score.patient.score / 5);
      s.bestActing = Math.max(s.bestActing, score.patient.score);
      for (const b of score.patient.badges) s.badges[b.id] = { label: b.label, count: (s.badges[b.id]?.count ?? 0) + 1 };
    }
    localStorage.setItem('frank.peerStats', JSON.stringify(s));
    return true;
  } catch {
    return false;
  }
}

export function fmtLeft(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
