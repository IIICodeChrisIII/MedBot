import { mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import type { SessionData } from '../engine/session';
import { ROOT, CASES_DIR } from '../engine/registry';

/**
 * Where sessions and teacher-made cases live.
 * - Locally: JSON files in sessions/ and cases/ (as before).
 * - On Vercel: Upstash Redis (the server is stateless there and the disk is read-only).
 */

export interface SessionSummary {
  id: string;
  caseId: string;
  personaId: string;
  mode: string;
  status: string;
  studentTurns: number;
  startedAt: number;
  updatedAt: number;
}

/** One row of the weekly leaderboard (opt-in nickname, no other personal data). */
export interface LeaderEntry {
  clientId: string;
  nickname: string;
  weekXp: number;
  level: number;
  streak: number;
  updatedAt: number;
}

export interface Store {
  kind: 'file' | 'redis' | 'memory';
  leaderboard(week: string): Promise<LeaderEntry[]>;
  putLeader(week: string, e: LeaderEntry): Promise<void>;
  removeLeader(week: string, clientId: string): Promise<void>;
  /** Estimated OpenAI spend per day (USD), for the daily cap on the hosted version. */
  addSpend(day: string, usd: number): Promise<number>;
  getSpend(day: string): Promise<number>;
  getSession(id: string): Promise<SessionData | null>;
  /** Last save time, cheap to read: used to notice that another server instance changed the session. */
  getRevision(id: string): Promise<number>;
  putSession(data: SessionData): Promise<void>;
  listSessions(limit?: number): Promise<SessionSummary[]>;
  customCases(): Promise<unknown[]>;
  putCase(json: { id: string }): Promise<void>;
}

function summary(d: SessionData): SessionSummary {
  return { id: d.id, caseId: d.caseId, personaId: d.personaId, mode: d.mode, status: d.status, studentTurns: d.studentTurns, startedAt: d.startedAt, updatedAt: Date.now() };
}

/** Leaderboard and spend kept in memory (and, for the file store, mirrored to data/*.json). */
class SmallState {
  lb: Record<string, Record<string, LeaderEntry>> = {};
  spend: Record<string, number> = {};
  constructor(private file?: string) {
    if (file && existsSync(file)) {
      try {
        Object.assign(this, JSON.parse(readFileSync(file, 'utf8')));
      } catch {
        /* start fresh */
      }
    }
  }
  save() {
    if (!this.file) return;
    mkdirSync(path.dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify({ lb: this.lb, spend: this.spend }));
  }
}

class FileStore implements Store {
  kind = 'file' as const;
  private dir = path.join(ROOT, 'sessions');
  private small = new SmallState(path.join(ROOT, 'data', 'state.json'));
  constructor() {
    mkdirSync(this.dir, { recursive: true });
  }
  async leaderboard(week: string) {
    return Object.values(this.small.lb[week] ?? {});
  }
  async putLeader(week: string, e: LeaderEntry) {
    (this.small.lb[week] ??= {})[e.clientId] = e;
    this.small.save();
  }
  async removeLeader(week: string, clientId: string) {
    delete this.small.lb[week]?.[clientId];
    this.small.save();
  }
  async addSpend(day: string, usd: number) {
    this.small.spend[day] = (this.small.spend[day] ?? 0) + usd;
    this.small.save();
    return this.small.spend[day]!;
  }
  async getSpend(day: string) {
    return this.small.spend[day] ?? 0;
  }
  async getSession(id: string) {
    const f = path.join(this.dir, `${id}.json`);
    return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as SessionData) : null;
  }
  async getRevision() {
    return 0; // one process: the in-memory copy is always the newest
  }
  async putSession(d: SessionData) {
    writeFileSync(path.join(this.dir, `${d.id}.json`), JSON.stringify(d, null, 1));
  }
  async listSessions(limit = 40) {
    const files = readdirSync(this.dir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => ({ f, m: statSync(path.join(this.dir, f)).mtimeMs }))
      .sort((a, b) => b.m - a.m)
      .slice(0, limit);
    const out: SessionSummary[] = [];
    for (const { f, m } of files) {
      try {
        out.push({ ...summary(JSON.parse(readFileSync(path.join(this.dir, f), 'utf8'))), updatedAt: m });
      } catch {
        /* skip broken files */
      }
    }
    return out;
  }
  async customCases() {
    return []; // file cases are read by loadRegistry from cases/
  }
  async putCase(json: { id: string }) {
    writeFileSync(path.join(CASES_DIR, `${json.id}.json`), JSON.stringify(json, null, 2) + '\n');
  }
}

class RedisStore implements Store {
  kind = 'redis' as const;
  constructor(private redis: any) {}
  async leaderboard(week: string) {
    const all = (await this.redis.hgetall(`lb:${week}`)) as Record<string, unknown> | null;
    return Object.values(all ?? {}).map((v) => (typeof v === 'string' ? JSON.parse(v) : v) as LeaderEntry);
  }
  async putLeader(week: string, e: LeaderEntry) {
    const p = this.redis.pipeline();
    p.hset(`lb:${week}`, { [e.clientId]: JSON.stringify(e) });
    p.expire(`lb:${week}`, 60 * 60 * 24 * 21);
    await p.exec();
  }
  async removeLeader(week: string, clientId: string) {
    await this.redis.hdel(`lb:${week}`, clientId);
  }
  async addSpend(day: string, usd: number) {
    const v = Number(await this.redis.incrbyfloat(`spend:${day}`, usd));
    await this.redis.expire(`spend:${day}`, 60 * 60 * 24 * 7);
    return v;
  }
  async getSpend(day: string) {
    return Number((await this.redis.get(`spend:${day}`)) ?? 0);
  }
  async getSession(id: string) {
    return ((await this.redis.get(`session:${id}`)) as SessionData | null) ?? null;
  }
  async getRevision(id: string) {
    return Number((await this.redis.get(`rev:${id}`)) ?? 0);
  }
  async putSession(d: SessionData) {
    const now = Date.now();
    const p = this.redis.pipeline();
    p.set(`session:${d.id}`, JSON.stringify(d), { ex: 60 * 60 * 24 * 30 });
    p.set(`rev:${d.id}`, now, { ex: 60 * 60 * 24 * 30 });
    p.zadd('sessions', { score: now, member: d.id });
    p.hset('sessionmeta', { [d.id]: JSON.stringify({ ...summary(d), updatedAt: now }) });
    await p.exec();
  }
  async listSessions(limit = 40) {
    const ids = (await this.redis.zrange('sessions', 0, limit - 1, { rev: true })) as string[];
    if (!ids.length) return [];
    const metas = (await this.redis.hmget('sessionmeta', ...ids)) as Record<string, unknown> | null;
    return ids
      .map((id) => {
        const m = metas?.[id];
        return (typeof m === 'string' ? JSON.parse(m) : m) as SessionSummary | undefined;
      })
      .filter((x): x is SessionSummary => !!x);
  }
  async customCases() {
    const all = (await this.redis.hgetall('cases')) as Record<string, unknown> | null;
    return Object.values(all ?? {}).map((v) => (typeof v === 'string' ? JSON.parse(v) : v));
  }
  async putCase(json: { id: string }) {
    await this.redis.hset('cases', { [json.id]: JSON.stringify(json) });
  }
}

class MemoryStore implements Store {
  kind = 'memory' as const;
  private s = new Map<string, { d: SessionData; at: number }>();
  private c = new Map<string, unknown>();
  private small = new SmallState();
  async leaderboard(week: string) {
    return Object.values(this.small.lb[week] ?? {});
  }
  async putLeader(week: string, e: LeaderEntry) {
    (this.small.lb[week] ??= {})[e.clientId] = e;
  }
  async removeLeader(week: string, clientId: string) {
    delete this.small.lb[week]?.[clientId];
  }
  async addSpend(day: string, usd: number) {
    this.small.spend[day] = (this.small.spend[day] ?? 0) + usd;
    return this.small.spend[day]!;
  }
  async getSpend(day: string) {
    return this.small.spend[day] ?? 0;
  }
  async getSession(id: string) {
    return this.s.get(id)?.d ?? null;
  }
  async getRevision() {
    return 0;
  }
  async putSession(d: SessionData) {
    this.s.set(d.id, { d: JSON.parse(JSON.stringify(d)), at: Date.now() });
  }
  async listSessions(limit = 40) {
    return [...this.s.values()]
      .sort((a, b) => b.at - a.at)
      .slice(0, limit)
      .map((x) => ({ ...summary(x.d), updatedAt: x.at }));
  }
  async customCases() {
    return [...this.c.values()];
  }
  async putCase(json: { id: string }) {
    this.c.set(json.id, json);
  }
}

export const HOSTED = !!process.env.VERCEL;

export async function createStore(): Promise<Store> {
  const url = process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN ?? process.env.UPSTASH_REDIS_REST_TOKEN;
  if (url && token) {
    const { Redis } = await import('@upstash/redis');
    return new RedisStore(new Redis({ url, token }));
  }
  if (HOSTED) {
    console.warn('No Redis configured on Vercel: sessions live in memory only and can vanish.');
    return new MemoryStore();
  }
  return new FileStore();
}
