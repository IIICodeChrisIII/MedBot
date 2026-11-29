import { useEffect, useState } from 'react';
import type { BoardSnapshot } from '../engine/session';
import type { Report } from '../engine/feedback';
import type { CommunicationReport } from '../engine/coach';
import type { Reflection, Viva, Calibration } from '../engine/reflect';
import type { Outcome } from '../engine/outcome';
import type { SprintResult, Station } from '../engine/station';

export type { BoardSnapshot, Report, CommunicationReport, Reflection, Viva, Calibration, Outcome, SprintResult, Station };

export interface ReportResponse {
  report: Report;
  snapshot: BoardSnapshot;
  truths: { id: string; truth: string; category: string }[];
  hiddenDiagnosis: string;
  station: Station;
  reflection: Reflection | null;
  viva: Viva | null;
  calibration: Calibration | null;
  sprint: SprintResult | null;
  outcome: Outcome;
  hints: { t: number; area: string; text: string }[];
}

export interface TurnView {
  index: number;
  role: 'student' | 'patient';
  text: string;
  t: number;
  latencyMs?: number;
  exams?: { id: string; label: string; finding: string }[];
}

export interface SessionView {
  snapshot: BoardSnapshot;
  turns: TurnView[];
}

export interface Preset {
  id: string;
  caseId: string;
  personaId: string;
  label: string;
  blurb: string;
  name: string;
  age: number;
  sex: string;
  title: string;
  specialty: string;
  specialtyLabel: string;
  personaLabel: string;
  personaSummary: string;
  dials: Record<string, number>;
  voice: string;
  reviewed: boolean;
  openingLine: string;
  swap: boolean;
  /** Learning domains this patient was generated for ("made for you"). */
  focus?: string[];
}

export interface Config {
  locked?: boolean;
  hosted?: boolean;
  storage?: string;
  provider: { kind: string; model: string };
  realtime: { available: boolean; defaultModel: string; models: string[] };
  /** The patient's face in voice mode (needs ANAM_API_KEY on the server). */
  avatar?: { available: boolean };
  specialties?: { id: string; label: string }[];
  promptVersion: string;
  activeId: string | null;
  problems: string[];
}

async function j<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error ?? `HTTP ${res.status}`);
  return body as T;
}

export const api = {
  config: () => fetch('/api/config').then((r) => j<Config>(r)),
  presets: () => fetch('/api/presets').then((r) => j<Preset[]>(r)),
  /** Photos of the patients' video faces, by case id (empty without an Anam key). */
  avatarPreviews: () => fetch('/api/avatar/previews').then((r) => j<Record<string, string>>(r)),
  start: (body: { presetId?: string; caseId?: string; personaId?: string; mode: 'voice' | 'text'; mock?: boolean; realtimeModel?: string; station?: Station }) =>
    fetch('/api/sessions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => j<SessionView & { id: string }>(r)),
  session: (id: string) => fetch(`/api/sessions/${id}`).then((r) => j<SessionView>(r)),
  say: (id: string, text: string, interruption = false) =>
    fetch(`/api/sessions/${id}/student`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, interruption }) }).then((r) =>
      j<SessionView & { patient: { text: string; latencyMs: number; source: string } }>(r),
    ),
  /** Switch a running interview between text and voice; the conversation carries on. */
  setMode: (id: string, mode: 'text' | 'voice') =>
    fetch(`/api/sessions/${id}/mode`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode }) }).then((r) => j<SessionView & { id: string }>(r)),
  resume: (id: string, mode?: 'text' | 'voice') =>
    fetch(`/api/sessions/${id}/resume`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode }) }).then((r) => j<SessionView & { id: string }>(r)),
  end: (id: string) => fetch(`/api/sessions/${id}/end`, { method: 'POST' }).then((r) => j<{ ok: boolean }>(r)),
  report: (id: string) => fetch(`/api/sessions/${id}/report`).then((r) => j<ReportResponse>(r)),
  diagnose: (id: string, diagnosis: string, reasoning: string) =>
    fetch(`/api/sessions/${id}/reflect`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ diagnosis, reasoning }) }).then((r) =>
      j<{ reflection: Reflection; viva: Viva | null; calibration: Calibration | null }>(r),
    ),
  communication: (id: string) => fetch(`/api/sessions/${id}/communication`).then((r) => j<CommunicationReport>(r)),
  note: (id: string) => fetch(`/api/sessions/${id}/note`).then((r) => j<{ note: string; source: string; fhir: unknown }>(r)),
  doorNote: (id: string) => fetch(`/api/sessions/${id}/doornote`).then((r) => j<{ patient: string; setting: string; task: string; station: Station; label: string; limitMs: number | null; readingMs: number; hints: boolean; description: string }>(r)),
  begin: (id: string) => fetch(`/api/sessions/${id}/begin`, { method: 'POST' }).then((r) => j<SessionView>(r)),
  hint: (id: string) => fetch(`/api/sessions/${id}/hint`, { method: 'POST' }).then((r) => j<{ text: string; area: string; hintsUsed: number }>(r)),
  sessions: () => fetch('/api/sessions').then((r) => j<{ id: string; caseId: string; personaId: string; mode: string; status: string; studentTurns: number; startedAt: number }[]>(r)),
  reset: () => fetch('/api/demo/reset', { method: 'POST' }).then((r) => j<{ ok: boolean }>(r)),
  activate: (id: string) => fetch(`/api/demo/activate/${id}`, { method: 'POST' }).then((r) => j<{ ok: boolean }>(r)),
  post: <T>(url: string, body: unknown) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => j<T>(r)),
};

/** Live session state over Server-Sent Events. sessionId 'active' follows whatever interview is running. */
/** Is this the hosted (Vercel) version? There the server is stateless, so views poll instead of streaming. */
let hostedP: Promise<boolean> | null = null;
export function isHosted(): Promise<boolean> {
  hostedP ??= fetch('/api/config')
    .then((r) => r.json())
    .then((c: Config) => !!c.hosted)
    .catch(() => false);
  return hostedP;
}

/** The last interview opened in this browser (the board follows it on the hosted version). */
export function rememberSession(id: string) {
  try {
    localStorage.setItem('frank.lastSession', id);
  } catch {
    /* private mode */
  }
}
export function lastSession(): string | null {
  try {
    return localStorage.getItem('frank.lastSession');
  } catch {
    return null;
  }
}

export function useSessionStream(sessionId: string): { view: SessionView | null; idle: boolean; connected: boolean } {
  const [view, setView] = useState<SessionView | null>(null);
  const [idle, setIdle] = useState(false);
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    let stop = false;
    let es: EventSource | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    isHosted().then((hosted) => {
      if (stop) return;
      if (!hosted) {
        es = openStream();
        return;
      }
      const poll = async () => {
        const id = sessionId === 'active' ? lastSession() : sessionId;
        if (!id) {
          setView(null);
          setIdle(true);
        } else {
          try {
            const r = await fetch(`/api/sessions/${encodeURIComponent(id)}`);
            if (r.ok) {
              setView(await r.json());
              setIdle(false);
              setConnected(true);
            } else if (r.status === 404) {
              setView(null);
              setIdle(true);
            }
          } catch {
            setConnected(false);
          }
        }
        if (!stop) timer = setTimeout(poll, document.hidden ? 4000 : 1200);
      };
      poll();
    });
    function openStream() {
      const es = new EventSource(`/api/events?session=${encodeURIComponent(sessionId)}`);
    es.addEventListener('snapshot', (e) => {
      setView(JSON.parse((e as MessageEvent).data));
      setIdle(false);
    });
    es.addEventListener('idle', () => {
      setView(null);
      setIdle(true);
    });
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);
      return es;
    }
    return () => {
      stop = true;
      es?.close();
      if (timer) clearTimeout(timer);
    };
  }, [sessionId]);
  return { view, idle, connected };
}

export function useHashRoute(): string[] {
  const parse = () => window.location.hash.replace(/^#\/?/, '').split('?')[0]!.split('/').filter(Boolean);
  const [route, setRoute] = useState(parse);
  useEffect(() => {
    const on = () => setRoute(parse());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

export function go(path: string) {
  window.location.hash = path.startsWith('#') ? path : `#/${path.replace(/^\//, '')}`;
}

export function fmtClock(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export function isMobile(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(max-width: 760px)').matches;
}

export function openBoardWindow() {
  // Locally the board follows the active interview; hosted, it follows the last interview in this browser.
  window.open('#/board', 'frank-board', 'width=1600,height=1000');
}
