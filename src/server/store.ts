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

export interface Store {
  kind: 'file' | 'redis' | 'memory';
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

class FileStore implements Store {
  kind = 'file' as const;
  private dir = path.join(ROOT, 'sessions');
  constructor() {
    mkdirSync(this.dir, { recursive: true });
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
