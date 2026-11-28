import type { Router, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import type { Registry, PresetInfo } from '../engine/registry';
import { presetsFor } from '../engine/registry';
import type { LLM } from '../engine/llm';
import { Session, openingFor, type SessionData, type StudentTurn } from '../engine/session';
import { compilePersona } from '../engine/persona';
import { buildReport, type Report } from '../engine/feedback';
import { buildOutcome, type Outcome } from '../engine/outcome';
import { EMOTION_TEXT } from '../engine/trust';
import { levelDepth, levelLabel } from '../engine/schema';
import {
  PeerMonitor,
  buildDoctorBrief,
  buildRoleCard,
  detectStatements,
  initialMonitor,
  peerFeedback,
  scoreRound,
  type MonitorState,
  type PeerFeedback,
  type PeerRole,
  type RoundScore,
} from '../engine/roleplay';
import { mintClientSecret, noiseReduction } from './realtime';

/**
 * Peer roleplay rooms: a lobby of students who are online, matchmaking, rooms with rounds (one plays the patient,
 * one the doctor, then they swap), chat and voice signalling, and the AI monitor that analyses every line.
 *
 * Vercel functions cannot hold connections open, so browsers poll. Everything lives in a small key-value layer:
 * Upstash Redis on the hosted version, memory locally (one process).
 */

// ---------------------------------------------------------------- key-value layer

export interface KV {
  kind: 'redis' | 'memory';
  get<T>(key: string): Promise<T | null>;
  set(key: string, value: unknown, ttlSec?: number): Promise<void>;
  /** Set only if missing. Returns true if it was set (used as a lock). */
  setNX(key: string, value: unknown, ttlSec: number): Promise<boolean>;
  del(key: string): Promise<void>;
  /** Append to a list; returns the new length. */
  push(key: string, value: unknown, ttlSec: number): Promise<number>;
  range<T>(key: string, from: number): Promise<T[]>;
  hset(key: string, field: string, value: unknown): Promise<void>;
  hgetall<T>(key: string): Promise<Record<string, T>>;
  hdel(key: string, ...fields: string[]): Promise<void>;
}

const parse = <T>(v: unknown): T => (typeof v === 'string' ? (JSON.parse(v) as T) : (v as T));

class RedisKV implements KV {
  kind = 'redis' as const;
  constructor(private r: any) {}
  async get<T>(key: string) {
    const v = await this.r.get(key);
    return v == null ? null : parse<T>(v);
  }
  async set(key: string, value: unknown, ttlSec?: number) {
    await this.r.set(key, JSON.stringify(value), ttlSec ? { ex: ttlSec } : undefined);
  }
  async setNX(key: string, value: unknown, ttlSec: number) {
    return (await this.r.set(key, JSON.stringify(value), { nx: true, ex: ttlSec })) === 'OK';
  }
  async del(key: string) {
    await this.r.del(key);
  }
  async push(key: string, value: unknown, ttlSec: number) {
    const p = this.r.pipeline();
    p.rpush(key, JSON.stringify(value));
    p.expire(key, ttlSec);
    const [len] = (await p.exec()) as [number, unknown];
    return len;
  }
  async range<T>(key: string, from: number) {
    const out = (await this.r.lrange(key, from, -1)) as unknown[];
    return out.map((v) => parse<T>(v));
  }
  async hset(key: string, field: string, value: unknown) {
    await this.r.hset(key, { [field]: JSON.stringify(value) });
  }
  async hgetall<T>(key: string) {
    const all = ((await this.r.hgetall(key)) ?? {}) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(all).map(([k, v]) => [k, parse<T>(v)]));
  }
  async hdel(key: string, ...fields: string[]) {
    if (fields.length) await this.r.hdel(key, ...fields);
  }
}

export class MemoryKV implements KV {
  kind = 'memory' as const;
  private m = new Map<string, { v: unknown; exp: number }>();
  private live(key: string) {
    const e = this.m.get(key);
    if (!e) return undefined;
    if (e.exp && e.exp < Date.now()) {
      this.m.delete(key);
      return undefined;
    }
    return e;
  }
  private clone<T>(v: unknown): T {
    return v === undefined ? (v as T) : (JSON.parse(JSON.stringify(v)) as T);
  }
  async get<T>(key: string) {
    const e = this.live(key);
    return e ? this.clone<T>(e.v) : null;
  }
  async set(key: string, value: unknown, ttlSec?: number) {
    this.m.set(key, { v: this.clone(value), exp: ttlSec ? Date.now() + ttlSec * 1000 : 0 });
  }
  async setNX(key: string, value: unknown, ttlSec: number) {
    if (this.live(key)) return false;
    await this.set(key, value, ttlSec);
    return true;
  }
  async del(key: string) {
    this.m.delete(key);
  }
  async push(key: string, value: unknown, ttlSec: number) {
    const e = this.live(key);
    const arr = (e?.v as unknown[]) ?? [];
    arr.push(this.clone(value));
    this.m.set(key, { v: arr, exp: Date.now() + ttlSec * 1000 });
    return arr.length;
  }
  async range<T>(key: string, from: number) {
    const arr = (this.live(key)?.v as unknown[]) ?? [];
    return this.clone<T[]>(arr.slice(from));
  }
  async hset(key: string, field: string, value: unknown) {
    const e = this.live(key);
    const h = (e?.v as Record<string, unknown>) ?? {};
    h[field] = this.clone(value);
    this.m.set(key, { v: h, exp: 0 });
  }
  async hgetall<T>(key: string) {
    return this.clone<Record<string, T>>((this.live(key)?.v as Record<string, unknown>) ?? {});
  }
  async hdel(key: string, ...fields: string[]) {
    const h = this.live(key)?.v as Record<string, unknown> | undefined;
    if (h) for (const f of fields) delete h[f];
  }
}

export async function createKV(): Promise<KV> {
  const url = process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN ?? process.env.UPSTASH_REDIS_REST_TOKEN;
  if (url && token) {
    const { Redis } = await import('@upstash/redis');
    // Raw strings back: every value is JSON we wrote ourselves (auto-parsing would turn a stored id into a number).
    return new RedisKV(new Redis({ url, token, automaticDeserialization: false }));
  }
  return new MemoryKV();
}

// ---------------------------------------------------------------- room model

export type RolePref = PeerRole | 'either';
export type PeerMode = 'text' | 'voice';

export interface Member {
  uid: string;
  name: string;
  pref: RolePref;
  joinedAt: number;
  ready: boolean;
  swapVote: boolean;
}

export interface Rating {
  stars: number;
  note: string;
}

export interface RoundResult {
  report: Report;
  score: RoundScore;
  feedback: PeerFeedback;
  truths: { id: string; truth: string; category: string }[];
  hiddenDiagnosis: string;
  /** For the doctor's learner profile (XP, streak, review cards), like an AI interview. */
  outcome?: Outcome;
}

export interface Round {
  no: number;
  caseId: string;
  personaId: string;
  label: string;
  doctorUid: string;
  patientUid: string;
  status: 'prep' | 'live' | 'scoring' | 'ended';
  createdAt: number;
  startedAt: number | null;
  endedAt: number | null;
  durationMs: number;
  endReason?: 'time' | 'ended' | 'left';
  session: SessionData | null;
  monitor: MonitorState;
  analyzedSeq: number;
  ratings: Partial<Record<PeerRole, Rating>>;
  result?: RoundResult;
}

export interface Room {
  id: string;
  createdAt: number;
  kind: 'match' | 'invite';
  mode: PeerMode;
  offline: boolean;
  /** Invite rooms: the case the host picked ('random' = any). */
  caseChoice: string;
  durationMs: number;
  members: Member[];
  rounds: Round[];
  closed: boolean;
  leftBy?: string;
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

interface QueueEntry {
  uid: string;
  name: string;
  pref: RolePref;
  mode: PeerMode;
  offline: boolean;
  at: number;
  seenAt: number;
}

const ROOM_TTL = 60 * 60 * 6;
const DEFAULT_MS = 8 * 60 * 1000;
const STALE_QUEUE_MS = 12_000;
const STALE_ONLINE_MS = 30_000;

const K = {
  room: (id: string) => `peer:room:${id}`,
  lock: (id: string) => `peer:lock:${id}`,
  msgs: (id: string, round: number) => `peer:msg:${id}:${round}`,
  sigs: (id: string, round: number) => `peer:sig:${id}:${round}`,
  seen: (id: string, uid: string) => `peer:seen:${id}:${uid}`,
  match: (uid: string) => `peer:match:${uid}`,
  queue: 'peer:queue',
  online: 'peer:online',
  matchLock: 'peer:lock:match',
  reports: 'peer:reports',
};

// ---------------------------------------------------------------- pure helpers (tested)

/** Can these two be paired? Same mode and roles that fit together. */
export function compatible(a: { pref: RolePref; mode: PeerMode; offline?: boolean }, b: { pref: RolePref; mode: PeerMode; offline?: boolean }): boolean {
  if (a.mode !== b.mode || !!a.offline !== !!b.offline) return false;
  if (a.pref === 'either' || b.pref === 'either') return true;
  return a.pref !== b.pref;
}

/** Who plays the doctor? Respects preferences; random when both are flexible. */
export function assignRoles(a: { uid: string; pref: RolePref }, b: { uid: string; pref: RolePref }, rnd = Math.random): { doctorUid: string; patientUid: string } {
  if (a.pref === 'doctor' || b.pref === 'patient') return { doctorUid: a.uid, patientUid: b.uid };
  if (a.pref === 'patient' || b.pref === 'doctor') return { doctorUid: b.uid, patientUid: a.uid };
  return rnd() < 0.5 ? { doctorUid: a.uid, patientUid: b.uid } : { doctorUid: b.uid, patientUid: a.uid };
}

/** A patient for the next round: one this pair has not played yet, if there is one. */
export function pickPreset(presets: PresetInfo[], played: string[], choice = 'random', rnd = Math.random): PresetInfo {
  const chosen = presets.find((p) => p.id === choice);
  if (chosen && !played.includes(chosen.caseId)) return chosen;
  // Prefer each case's native persona (the first preset per case), then anything not played yet.
  const natives = presets.filter((p, i) => presets.findIndex((q) => q.caseId === p.caseId) === i);
  const fresh = natives.filter((p) => !played.includes(p.caseId));
  const pool = fresh.length ? fresh : presets.filter((p) => p.caseId !== played[played.length - 1]);
  const list = pool.length ? pool : presets;
  return list[Math.floor(rnd() * list.length)]!;
}

export function cleanName(s: unknown): string {
  const n = String(s ?? '')
    .replace(/[<>\n\r\t]/g, '')
    .trim()
    .slice(0, 24);
  return n || 'Student';
}

function rolePref(x: unknown): RolePref {
  return x === 'doctor' || x === 'patient' ? x : 'either';
}

// ---------------------------------------------------------------- routes

/** Keeps the function alive after the response on Vercel (no-op elsewhere). */
async function afterResponse(p: Promise<unknown>) {
  try {
    const { waitUntil } = await import('@vercel/functions');
    waitUntil(p);
  } catch {
    /* local: the process keeps running anyway */
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface RoleplayDeps {
  reg: () => Registry;
  refreshRegistry: () => Promise<Registry>;
  realLLM: LLM;
  mockLLM: LLM;
  apiKey?: string;
  kv?: KV;
  /** The shared key's daily spend: add to it, and ask whether the cap is reached (null = not reached). */
  charge?: (usd: number) => Promise<void>;
  overCap?: () => Promise<number | null>;
  /** Rate limit (true = over the limit). */
  limited?: (key: string, max: number, windowMs: number) => boolean;
}

export async function mountRoleplay(router: Router, deps: RoleplayDeps) {
  const kv = deps.kv ?? (await createKV());
  if (kv.kind === 'memory' && process.env.VERCEL) console.warn('Peer roleplay: no Redis configured, rooms only work within one server instance.');

  const llmFor = (room: Room) => (room.offline || deps.realLLM.kind === 'mock' ? deps.mockLLM : deps.realLLM);

  // -------------------------------------------------------------- locking and loading

  async function lock(key: string, waitMs: number): Promise<string | null> {
    const token = randomUUID();
    const until = Date.now() + waitMs;
    do {
      if (await kv.setNX(key, token, 30)) return token;
      if (waitMs <= 0) break;
      await sleep(120);
    } while (Date.now() < until);
    return null;
  }
  async function unlock(key: string, token: string) {
    const cur = await kv.get<string>(key);
    if (cur === token) await kv.del(key);
  }
  const loadRoom = (id: string) => kv.get<Room>(K.room(id));
  /** Messages and signals from a list position on; seq is the position (stored copies carry -1). */
  const listFrom = async <T extends { seq: number }>(key: string, from: number): Promise<T[]> => (await kv.range<T>(key, from)).map((x, i) => ({ ...x, seq: from + i }));
  const saveRoom = (r: Room) => kv.set(K.room(r.id), r, ROOM_TTL);

  /** Change a room under its lock. fn returns false to skip saving. */
  async function withRoom<T>(id: string, fn: (r: Room) => Promise<T> | T): Promise<{ room: Room; out: T } | null> {
    const token = await lock(K.lock(id), 20_000);
    if (!token) throw new Error('The room is busy. Try again.');
    try {
      const room = await loadRoom(id);
      if (!room) return null;
      const out = await fn(room);
      await saveRoom(room);
      return { room, out };
    } finally {
      await unlock(K.lock(id), token);
    }
  }

  const current = (r: Room): Round | undefined => r.rounds[r.rounds.length - 1];
  const roleOf = (round: Round | undefined, uid: string): PeerRole | null => (!round ? null : round.doctorUid === uid ? 'doctor' : round.patientUid === uid ? 'patient' : null);

  async function caseFor(caseId: string) {
    let reg = deps.reg();
    if (!reg.cases.has(caseId)) reg = await deps.refreshRegistry();
    return reg;
  }

  function newRound(room: Room, doctorUid: string, patientUid: string): Round {
    const reg = deps.reg();
    const played = room.rounds.map((r) => r.caseId);
    const preset = pickPreset(presetsFor(reg), played, room.caseChoice);
    const c = reg.cases.get(preset.caseId)!;
    return {
      no: room.rounds.length + 1,
      caseId: preset.caseId,
      personaId: preset.personaId,
      label: `${c.profile.name}, ${c.profile.age}`,
      doctorUid,
      patientUid,
      status: 'prep',
      createdAt: Date.now(),
      startedAt: null,
      endedAt: null,
      durationMs: room.durationMs,
      session: null,
      monitor: initialMonitor(),
      analyzedSeq: 0,
      ratings: {},
    };
  }

  async function hydrate(room: Room, round: Round): Promise<{ session: Session; monitor: PeerMonitor } | null> {
    const reg = await caseFor(round.caseId);
    const c = reg.cases.get(round.caseId);
    const p = reg.personas.get(round.personaId);
    if (!c || !p) return null;
    const opts = { id: `peer-${room.id}-r${round.no}`, case: c, persona: p, nativePersona: reg.personas.get(c.nativePersona), llm: llmFor(room), mode: room.mode, station: 'osce' as const };
    const session = round.session ? new Session(opts, round.session) : new Session(opts);
    if (!round.session) {
      // The human patient opens the conversation themselves; drop the scripted opening line.
      session.data.turns = [];
      session.data.timeLimitMs = round.durationMs;
      if (round.startedAt) session.data.startedAt = round.startedAt;
    }
    return { session, monitor: new PeerMonitor(session, round.monitor) };
  }

  function startRound(room: Room, round: Round) {
    round.status = 'live';
    round.startedAt = Date.now();
  }

  /**
   * Analyse every message not analysed yet, in order, then score the round if it has ended. Safe to call from
   * anywhere: it gives up at once if another call holds the lock (that call keeps going until nothing is left).
   */
  async function work(id: string, waitMs = 0) {
    const token = await lock(K.lock(id), waitMs);
    if (!token) return;
    try {
      for (let pass = 0; pass < 30; pass++) {
        const room = await loadRoom(id);
        const round = room && current(room);
        if (!room || !round || (round.status !== 'live' && round.status !== 'scoring')) return;
        const h = await hydrate(room, round);
        if (!h) return;
        const msgs = await listFrom<PeerMessage>(K.msgs(id, round.no), round.analyzedSeq);
        if (msgs.length === 0) {
          if (round.status === 'scoring') {
            await finalize(room, round, h.session, h.monitor);
            await saveRoom(room);
          }
          return;
        }
        // Past the daily cap the coach keeps going on the offline rules (free); the chat never stops.
        const capped = llmFor(room).kind !== 'mock' && deps.overCap ? (await deps.overCap()) !== null : false;
        const llm = capped ? deps.mockLLM : llmFor(room);
        h.session.llm = llm;
        const costBefore = h.session.data.usage.costUsd;
        for (const m of msgs.slice(0, 6)) {
          try {
            if (m.from === 'doctor') await h.monitor.doctorTurn(m.text);
            else {
              const recent = h.session.data.turns.slice(-4).map((t) => ({ role: (t.role === 'student' ? 'doctor' : 'patient') as PeerRole, text: t.text }));
              const det = await detectStatements(llm, h.session.case, m.text, recent);
              h.session.addUsage(det.usage);
              h.monitor.patientTurn(m.text, det);
            }
          } catch (e) {
            console.error('peer analysis failed', e);
          }
          round.analyzedSeq = m.seq + 1;
        }
        round.session = h.session.data;
        round.monitor = h.monitor.state;
        await saveRoom(room);
        await deps.charge?.(h.session.data.usage.costUsd - costBefore).catch(() => undefined);
      }
    } finally {
      await unlock(K.lock(id), token);
    }
  }

  async function finalize(room: Room, round: Round, session: Session, monitor: PeerMonitor) {
    session.end();
    const c = session.case;
    const report = buildReport(c, session.data, session.persona.label, session.persona.trustShift);
    const endedAt = round.endedAt ?? Date.now();
    const timeLeftMs = Math.max(0, (round.startedAt ?? endedAt) + round.durationMs - endedAt);
    const score = scoreRound(c, session.data, monitor.state, { durationMs: round.durationMs, timeLeftMs });
    const capped = deps.overCap ? (await deps.overCap()) !== null : false;
    const { feedback, usage } = await peerFeedback(capped ? deps.mockLLM : llmFor(room), c, session.data, report, score, monitor.state);
    session.addUsage(usage);
    await deps.charge?.(usage?.costUsd ?? 0).catch(() => undefined);
    round.session = session.data;
    round.monitor = monitor.state;
    round.result = {
      report,
      score,
      feedback,
      truths: c.facts.map((f) => ({ id: f.id, truth: f.truth, category: f.category })),
      hiddenDiagnosis: c.hiddenDiagnosis,
      outcome: session.data.studentTurns > 0 ? buildOutcome(c, session.data) : undefined,
    };
    round.status = 'ended';
  }

  function endRound(round: Round, reason: Round['endReason']) {
    if (round.status === 'prep') {
      round.status = 'ended';
      round.endReason = reason;
      round.endedAt = Date.now();
      return;
    }
    if (round.status !== 'live') return;
    round.status = 'scoring';
    round.endReason = reason;
    round.endedAt = Date.now();
  }

  // -------------------------------------------------------------- views

  async function view(room: Room, uid: string, since: number, sigSince: number) {
    const round = current(room);
    const me = room.members.find((m) => m.uid === uid)!;
    const partner = room.members.find((m) => m.uid !== uid);
    const role = roleOf(round, uid);
    const partnerOnline = partner ? !!(await kv.get(K.seen(room.id, partner.uid))) : false;
    const out: Record<string, unknown> = {
      room: { id: room.id, mode: room.mode, kind: room.kind, offline: room.offline, closed: room.closed, partnerLeft: !!room.leftBy && room.leftBy !== uid, durationMs: room.durationMs },
      me: { name: me.name, role, ready: me.ready, swapVote: me.swapVote },
      partner: partner ? { name: partner.name, online: partnerOnline, ready: partner.ready, swapVote: partner.swapVote } : null,
      serverNow: Date.now(),
      history: room.rounds
        .filter((r) => r.result)
        .map((r) => ({
          no: r.no,
          label: r.label,
          doctor: room.members.find((m) => m.uid === r.doctorUid)?.name ?? '?',
          patient: room.members.find((m) => m.uid === r.patientUid)?.name ?? '?',
          youWere: roleOf(r, uid),
          doctorPoints: r.result!.score.doctor.points,
          uncovered: r.result!.score.doctor.uncovered,
          patientScore: r.result!.score.patient.score,
        })),
    };
    if (!round) return out;
    const msgs = await listFrom<PeerMessage>(K.msgs(room.id, round.no), Math.max(0, since));
    out.round = {
      no: round.no,
      status: round.status,
      label: round.label,
      caseId: round.caseId,
      startedAt: round.startedAt,
      endedAt: round.endedAt,
      durationMs: round.durationMs,
      endReason: round.endReason,
      analyzed: round.analyzedSeq,
    };
    out.messages = msgs;
    if (room.mode === 'voice' && round.status === 'live') out.signals = await listFrom<Signal>(K.sigs(room.id, round.no), Math.max(0, sigSince));

    const reg = await caseFor(round.caseId);
    const c = reg.cases.get(round.caseId);
    const p = reg.personas.get(round.personaId);
    if (!c || !p) return out;
    const compiled = compilePersona(p, c, reg.personas.get(c.nativePersona));
    const s = round.session;
    const trust = s?.trust.trust ?? compiled.startTrust;
    const emotion = s?.trust.emotion ?? 'neutral';
    const levels = s?.levels ?? {};

    if (role === 'patient') {
      out.patient = {
        card: buildRoleCard(c, p, compiled, openingFor(c, p.id)),
        permitted: round.monitor.permitted,
        told: levels,
        early: round.monitor.early.map((e) => `${e.factId}:${e.level}`),
        trust,
        emotion,
        emotionLabel: EMOTION_TEXT[emotion].label,
        howToTalk: EMOTION_TEXT[emotion].howToTalk,
        cues: round.monitor.cues.slice(-25),
      };
    }
    if (role === 'doctor') {
      const lastStudent = s ? ([...s.turns].reverse().find((t) => t.role === 'student') as StudentTurn | undefined) : undefined;
      const rows: { key: string; label: string; state: 'hidden' | 'found' | 'volunteered'; redFlag: boolean }[][] = [[], [], []];
      const reveal = new Map((s?.reveals ?? []).map((r) => [`${r.factId}:${r.level}`, r]));
      for (const f of c.facts) {
        f.levels.forEach((_, i) => {
          const r = reveal.get(`${f.id}:${i + 1}`);
          const label = levelLabel(f, i + 1);
          rows[levelDepth(f, i + 1) - 1]!.push({
            key: `${f.id}:${i + 1}`,
            // Hidden chips keep their size but not their text: no peeking in the page source.
            label: r ? label : '•'.repeat(Math.min(14, Math.max(4, label.length))),
            state: r ? (r.via === 'volunteered' ? 'volunteered' : 'found') : 'hidden',
            redFlag: !!r && f.redFlag,
          });
        });
      }
      const found = rows.flat().filter((x) => x.state !== 'hidden').length;
      out.doctor = {
        brief: buildDoctorBrief(c),
        trust,
        emotion,
        emotionLabel: EMOTION_TEXT[emotion].label,
        lastDeltas: lastStudent?.deltas ?? [],
        rows,
        counts: { found, total: rows.flat().length },
        exams: (s?.turns ?? []).flatMap((t) => (t.role === 'student' ? t.exams : [])),
        livePoints: s ? scoreRound(c, s, round.monitor, { durationMs: round.durationMs, timeLeftMs: 0 }).doctor.points : 0,
      };
    }
    if (round.status === 'ended' && round.result) {
      out.result = {
        ...round.result,
        persona: p.label,
        patientSex: c.profile.sex,
        opening: openingFor(c, p.id),
        doctorName: room.members.find((m) => m.uid === round.doctorUid)?.name,
        patientName: room.members.find((m) => m.uid === round.patientUid)?.name,
        ratingByMe: role ? round.ratings[role] ?? null : null,
        ratingForMe: role ? round.ratings[role === 'doctor' ? 'patient' : 'doctor'] ?? null : null,
        transcript: (s?.turns ?? []).map((t) => ({ role: t.role === 'student' ? 'doctor' : 'patient', text: t.text, t: t.t })),
      };
    }
    return out;
  }

  // -------------------------------------------------------------- helpers for handlers

  const uidOf = (req: Request) => String(req.body?.uid ?? req.query.uid ?? '').slice(0, 64);
  function fail(res: Response, status: number, error: string) {
    res.status(status).json({ error });
  }
  async function touch(uid: string, name: string, status: string) {
    await kv.hset(K.online, uid, { name, at: Date.now(), status });
  }
  async function onlineCounts() {
    const all = await kv.hgetall<{ name: string; at: number; status: string }>(K.online);
    const now = Date.now();
    const stale = Object.entries(all)
      .filter(([, v]) => now - v.at > STALE_ONLINE_MS)
      .map(([k]) => k);
    if (stale.length) await kv.hdel(K.online, ...stale);
    const live = Object.values(all).filter((v) => now - v.at <= STALE_ONLINE_MS);
    const queue = Object.values(await kv.hgetall<QueueEntry>(K.queue)).filter((q) => now - q.seenAt <= STALE_QUEUE_MS);
    return {
      online: live.length,
      inRooms: live.filter((v) => v.status === 'room').length,
      waiting: {
        doctor: queue.filter((q) => q.pref === 'doctor').length,
        patient: queue.filter((q) => q.pref === 'patient').length,
        either: queue.filter((q) => q.pref === 'either').length,
        text: queue.filter((q) => q.mode === 'text').length,
        voice: queue.filter((q) => q.mode === 'voice').length,
      },
    };
  }

  function newRoom(kind: Room['kind'], mode: PeerMode, offline: boolean, durationMs: number, caseChoice: string): Room {
    return { id: randomUUID().replace(/-/g, '').slice(0, 10), createdAt: Date.now(), kind, mode, offline, caseChoice, durationMs, members: [], rounds: [], closed: false };
  }

  /** Try to pair this user with someone waiting. Returns the room id if paired. */
  async function tryMatch(uid: string): Promise<string | null> {
    const token = await lock(K.matchLock, 5000);
    if (!token) return null;
    try {
      const done = await kv.get<string>(K.match(uid));
      if (done) return done;
      const queue = await kv.hgetall<QueueEntry>(K.queue);
      const now = Date.now();
      const stale = Object.values(queue).filter((q) => now - q.seenAt > STALE_QUEUE_MS);
      if (stale.length) await kv.hdel(K.queue, ...stale.map((q) => q.uid));
      const me = queue[uid];
      if (!me || now - me.seenAt > STALE_QUEUE_MS) return null;
      const other = Object.values(queue)
        .filter((q) => q.uid !== uid && now - q.seenAt <= STALE_QUEUE_MS && compatible(me, q))
        .sort((a, b) => a.at - b.at)[0];
      if (!other) return null;
      const room = newRoom('match', me.mode, me.offline, DEFAULT_MS, 'random');
      for (const q of [other, me]) room.members.push({ uid: q.uid, name: q.name, pref: q.pref, joinedAt: now, ready: false, swapVote: false });
      const roles = assignRoles(other, me);
      room.rounds.push(newRound(room, roles.doctorUid, roles.patientUid));
      await saveRoom(room);
      await kv.hdel(K.queue, me.uid, other.uid);
      await kv.set(K.match(me.uid), room.id, 600);
      await kv.set(K.match(other.uid), room.id, 600);
      return room.id;
    } finally {
      await unlock(K.matchLock, token);
    }
  }

  // -------------------------------------------------------------- lobby

  router.post('/peer/hello', async (req, res) => {
    const uid = uidOf(req);
    if (!uid) return fail(res, 400, 'no uid');
    await touch(uid, cleanName(req.body?.name), String(req.body?.status ?? 'lobby'));
    res.json(await onlineCounts());
  });

  router.post('/peer/queue', async (req, res) => {
    const uid = uidOf(req);
    if (!uid) return fail(res, 400, 'no uid');
    const name = cleanName(req.body?.name);
    const now = Date.now();
    await kv.del(K.match(uid));
    await kv.hset(K.queue, uid, { uid, name, pref: rolePref(req.body?.pref), mode: req.body?.mode === 'voice' ? 'voice' : 'text', offline: !!req.body?.offline || deps.realLLM.kind === 'mock', at: now, seenAt: now } satisfies QueueEntry);
    await touch(uid, name, 'waiting');
    const roomId = await tryMatch(uid);
    res.json({ status: roomId ? 'matched' : 'waiting', roomId, ...(await onlineCounts()) });
  });

  router.get('/peer/queue', async (req, res) => {
    const uid = uidOf(req);
    if (!uid) return fail(res, 400, 'no uid');
    const matched = await kv.get<string>(K.match(uid));
    if (matched) return void res.json({ status: 'matched', roomId: matched });
    const queue = await kv.hgetall<QueueEntry>(K.queue);
    const me = queue[uid];
    if (!me) return void res.json({ status: 'none', ...(await onlineCounts()) });
    await kv.hset(K.queue, uid, { ...me, seenAt: Date.now() });
    await touch(uid, me.name, 'waiting');
    const roomId = await tryMatch(uid);
    res.json({ status: roomId ? 'matched' : 'waiting', roomId, waitedMs: Date.now() - me.at, ...(await onlineCounts()) });
  });

  router.post('/peer/queue/leave', async (req, res) => {
    const uid = uidOf(req);
    await kv.hdel(K.queue, uid);
    res.json({ ok: true });
  });

  // -------------------------------------------------------------- rooms

  router.post('/peer/rooms', async (req, res) => {
    const uid = uidOf(req);
    if (!uid) return fail(res, 400, 'no uid');
    await deps.refreshRegistry();
    const mins = Number(req.body?.minutes);
    const durationMs = [5, 8, 12].includes(mins) ? mins * 60_000 : DEFAULT_MS;
    const choice = String(req.body?.caseChoice ?? 'random');
    const room = newRoom('invite', req.body?.mode === 'voice' ? 'voice' : 'text', !!req.body?.offline || deps.realLLM.kind === 'mock', durationMs, presetsFor(deps.reg()).some((p) => p.id === choice) ? choice : 'random');
    room.members.push({ uid, name: cleanName(req.body?.name), pref: rolePref(req.body?.pref), joinedAt: Date.now(), ready: false, swapVote: false });
    await saveRoom(room);
    res.json({ roomId: room.id });
  });

  router.post('/peer/rooms/:id/join', async (req, res) => {
    const uid = uidOf(req);
    if (!uid) return fail(res, 400, 'no uid');
    try {
      const r = await withRoom(req.params.id, (room) => {
        if (room.members.some((m) => m.uid === uid)) return 'ok';
        if (room.closed) return 'closed';
        if (room.members.length >= 2) return 'full';
        const host = room.members[0]!;
        room.members.push({ uid, name: cleanName(req.body?.name), pref: host.pref === 'doctor' ? 'patient' : host.pref === 'patient' ? 'doctor' : 'either', joinedAt: Date.now(), ready: false, swapVote: false });
        const roles = assignRoles(host, room.members[1]!);
        room.rounds.push(newRound(room, roles.doctorUid, roles.patientUid));
        return 'ok';
      });
      if (!r) return fail(res, 404, 'This room does not exist (any more).');
      if (r.out === 'full') return fail(res, 409, 'This room already has two people.');
      if (r.out === 'closed') return fail(res, 410, 'This room is closed.');
      res.json({ ok: true });
    } catch (e) {
      fail(res, 503, (e as Error).message);
    }
  });

  router.get('/peer/rooms/:id', async (req, res) => {
    const uid = uidOf(req);
    const room = await loadRoom(req.params.id);
    if (!room) return fail(res, 404, 'This room does not exist (any more).');
    const me = room.members.find((m) => m.uid === uid);
    if (!me) return void res.status(403).json({ error: 'not in this room', joinable: !room.closed && room.members.length < 2, host: room.members[0]?.name, mode: room.mode });
    if (req.query.hb === '1') {
      await kv.set(K.seen(room.id, uid), 1, 20);
      await touch(uid, me.name, 'room');
    }
    let fresh = room;
    const round = current(room);
    // The timer ran out: end the round (whoever polls first).
    if (round?.status === 'live' && round.startedAt && Date.now() > round.startedAt + round.durationMs + 1500) {
      const r = await withRoom(room.id, (x) => {
        const cur = current(x);
        if (cur?.status === 'live') endRound(cur, 'time');
      }).catch(() => null);
      if (r) fresh = r.room;
      void afterResponse(work(room.id, 5000));
    } else if (round && (round.status === 'live' || round.status === 'scoring')) {
      // Nudge the analysis if something is waiting (a previous call may have died).
      const total = await kv.range<PeerMessage>(K.msgs(room.id, round.no), round.analyzedSeq);
      if (total.length > 0 || round.status === 'scoring') void afterResponse(work(room.id));
    }
    res.json(await view(fresh, uid, Number(req.query.since ?? 0), Number(req.query.sig ?? 0)));
  });

  /** Simple member action under the room lock. */
  function action(path: string, fn: (room: Room, uid: string, req: Request) => string | void | Promise<string | void>, after?: (id: string) => Promise<unknown>) {
    router.post(`/peer/rooms/:id/${path}`, async (req, res) => {
      const uid = uidOf(req);
      try {
        const r = await withRoom(req.params.id, async (room) => {
          if (!room.members.some((m) => m.uid === uid)) return 'not in this room';
          return (await fn(room, uid, req)) ?? undefined;
        });
        if (!r) return fail(res, 404, 'This room does not exist (any more).');
        if (typeof r.out === 'string') return fail(res, 400, r.out);
        if (after) void afterResponse(after(req.params.id));
        res.json({ ok: true });
      } catch (e) {
        fail(res, 503, (e as Error).message);
      }
    });
  }

  action('ready', async (room, uid) => {
    const round = current(room);
    if (!round || round.status !== 'prep') return;
    const me = room.members.find((m) => m.uid === uid)!;
    me.ready = true;
    if (room.members.length === 2 && room.members.every((m) => m.ready)) {
      startRound(room, round);
      for (const m of room.members) m.ready = false;
      const h = await hydrate(room, round);
      if (h) round.session = h.session.data;
    }
  });

  router.post('/peer/rooms/:id/say', async (req, res) => {
    const uid = uidOf(req);
    const text = String(req.body?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 600);
    if (!text) return fail(res, 400, 'empty');
    const ip = String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? 'local').split(',')[0]!.trim();
    if (deps.limited?.(`${ip}:${uid}:peer`, 60, 60_000)) return fail(res, 429, 'Slow down a little: too many messages in the last minute.');
    const room = await loadRoom(req.params.id);
    if (!room) return fail(res, 404, 'This room does not exist (any more).');
    const round = current(room);
    const role = roleOf(round, uid);
    if (!round || !role) return fail(res, 403, 'not in this room');
    if (round.status !== 'live') return fail(res, 400, 'The round is not running.');
    const kind = req.body?.kind === 'caption' ? 'caption' : 'chat';
    const len = await kv.push(K.msgs(room.id, round.no), { seq: -1, from: role, text, at: Date.now(), kind }, ROOM_TTL);
    void afterResponse(work(room.id, 25_000));
    res.json({ seq: len - 1 });
  });

  action('mark', async (room, uid, req) => {
    const round = current(room);
    if (!round || round.patientUid !== uid) return 'Only the patient can mark facts.';
    if (round.status !== 'live') return 'The round is not running.';
    const h = await hydrate(room, round);
    if (!h) return 'unknown case';
    h.monitor.mark(String(req.body?.factId), Number(req.body?.level));
    round.session = h.session.data;
    round.monitor = h.monitor.state;
  });

  action('end', (room, uid) => {
    const round = current(room);
    if (!round) return;
    endRound(round, 'ended');
  }, (id) => work(id, 25_000));

  action('rate', (room, uid, req) => {
    const round = current(room);
    const role = roleOf(round, uid);
    if (!round || !role) return;
    const stars = Math.max(1, Math.min(5, Math.round(Number(req.body?.stars) || 0)));
    round.ratings[role] = { stars, note: String(req.body?.note ?? '').replace(/[<>]/g, '').trim().slice(0, 200) };
  });

  action('swap', (room, uid) => {
    const round = current(room);
    if (!round || round.status !== 'ended' || room.closed) return 'You can switch roles once the round is over.';
    if (room.members.length < 2) return 'Your partner has left.';
    const me = room.members.find((m) => m.uid === uid)!;
    me.swapVote = true;
    if (room.members.every((m) => m.swapVote)) {
      room.rounds.push(newRound(room, round.patientUid, round.doctorUid));
      for (const m of room.members) {
        m.swapVote = false;
        m.ready = false;
      }
    }
  });

  action('leave', (room, uid) => {
    const round = current(room);
    if (round) endRound(round, 'left');
    room.closed = true;
    room.leftBy = uid;
  }, (id) => work(id, 25_000));

  action('report', async (room, uid, req) => {
    await kv.push(K.reports, { roomId: room.id, by: uid, reason: String(req.body?.reason ?? '').slice(0, 300), at: Date.now() }, 60 * 60 * 24 * 30);
    const round = current(room);
    if (round) endRound(round, 'left');
    room.closed = true;
    room.leftBy = uid;
  });

  // -------------------------------------------------------------- voice: signalling and captions

  router.post('/peer/rooms/:id/signal', async (req, res) => {
    const uid = uidOf(req);
    const room = await loadRoom(req.params.id);
    const round = room ? current(room) : undefined;
    const role = roleOf(round, uid);
    if (!room || !round || !role) return fail(res, 403, 'not in this room');
    const type = ['offer', 'answer', 'ice', 'bye'].includes(req.body?.type) ? req.body.type : null;
    if (!type) return fail(res, 400, 'bad signal');
    const len = await kv.push(K.sigs(room.id, round.no), { seq: -1, from: role, gen: Number(req.body?.gen) || 0, type, data: req.body?.data ?? null }, ROOM_TTL);
    res.json({ seq: len - 1 });
  });

  /** An ephemeral key for a transcription-only realtime session: each browser captions its own microphone. */
  router.post('/peer/rooms/:id/transcribe', async (req, res) => {
    const uid = uidOf(req);
    const room = await loadRoom(req.params.id);
    const round = room ? current(room) : undefined;
    const role = roleOf(round, uid);
    if (!room || !round || !role) return fail(res, 403, 'not in this room');
    if (!deps.apiKey) return fail(res, 400, 'No OpenAI key on the server: captions use the browser instead.');
    if (deps.overCap && (await deps.overCap()) !== null) return fail(res, 429, "Today's spending limit is reached: captions use the browser instead.");
    const c = deps.reg().cases.get(round.caseId);
    const prompt =
      role === 'doctor'
        ? `A medical student is taking a history from a patient called ${c?.profile.name ?? 'the patient'}: short spoken questions about symptoms, medicines, family, smoking, alcohol, work and worries.`
        : `A person playing a patient called ${c?.profile.name ?? 'the patient'} answers a medical student's questions about their symptoms and life, in everyday words.`;
    const model = process.env.OPENAI_TRANSCRIBE_MODEL?.trim() || 'gpt-transcribe';
    const transcription = /^(gpt-4o|whisper)/.test(model) ? { model, prompt, language: 'en' } : { model, prompt, languages: ['en'] };
    try {
      const secret = await mintClientSecret(deps.apiKey, {
        type: 'transcription',
        audio: {
          input: {
            transcription,
            noise_reduction: noiseReduction(String(req.body?.mic ?? 'headset')),
            turn_detection: { type: 'server_vad', silence_duration_ms: 650, prefix_padding_ms: 300 },
          },
        },
      });
      res.json({ value: secret.value, expiresAt: secret.expires_at });
    } catch (e) {
      fail(res, 502, (e as Error).message);
    }
  });

  return { kv };
}
