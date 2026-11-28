import { describe, it, expect, afterEach, vi } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { loadRegistry, newSession, presetsFor } from '../src/engine/registry';
import { MockProvider } from '../src/engine/llm';
import { compilePersona } from '../src/engine/persona';
import { buildRoleCard, detectOffline, initialMonitor, PeerMonitor, scoreRound, youify, type Detection } from '../src/engine/roleplay';
import { assignRoles, compatible, MemoryKV, mountRoleplay, pickPreset } from '../src/server/rooms';

const reg = loadRegistry();
const frank = reg.cases.get('frank')!;
const det = (stated: { factId: string; level: number }[]): Detection => ({ stated, invented: [], outOfCharacter: null, source: 'offline' });

function monitor() {
  let clock = 1_000_000;
  const s = newSession(reg, { id: 'peer', caseId: 'frank', llm: new MockProvider(), mode: 'text', clock: () => (clock += 1000) });
  s.data.turns = [];
  return new PeerMonitor(s, initialMonitor());
}

describe('role card', () => {
  it('lists every level, talks to the player as "you" and hides nothing the patient needs', () => {
    const p = reg.personas.get('downplayer')!;
    const card = buildRoleCard(frank, p, compilePersona(p, frank, p), frank.openingLine);
    expect(card.facts.length).toBe(frank.facts.reduce((a, f) => a + f.levels.length, 0));
    expect(card.facts.find((f) => f.factId === 'main_problem')!.when).toBe('When they ask about why you came in.');
    expect(card.facts.find((f) => f.factId === 'worry')!.rule).toBe('trust');
    expect(card.facts.find((f) => f.key === 'smoking:2')!.rule).toBe('followup');
    expect(card.never.some((n) => /medical words/.test(n))).toBe(true);
    expect(card.wordsYouDontKnow).toContain('dyspnoea');
  });

  it('youify fixes pronouns and verbs', () => {
    expect(youify('what he thinks it is')).toBe('what you think it is');
    expect(youify('whether she is short of breath')).toBe('whether you are short of breath');
    expect(youify('her worries')).toBe('your worries');
  });
});

describe('peer monitor', () => {
  it('tells the patient what a question has earned, and credits the doctor when it is told', async () => {
    const m = monitor();
    await m.doctorTurn('Do you smoke?');
    const allow = m.state.cues.find((c) => c.kind === 'allow' && c.factId === 'smoking');
    expect(allow?.says).toBe('The odd one.');
    expect(m.state.permitted.smoking).toBe(1);
    m.patientTurn('Just the odd one.', det(detectOffline(frank, 'Just the odd one.')));
    expect(m.session.data.levels.smoking).toBe(1);
    expect(m.session.data.reveals.at(-1)?.via).toBe('asked');
    expect(m.state.early).toEqual([]);
  });

  it('flags a trust-gated fact told before it was earned', async () => {
    const m = monitor();
    await m.doctorTurn('Hello, what brings you in?');
    m.patientTurn("Honestly? If it's my heart, who opens the bakery at four in the morning?", det([{ factId: 'worry', level: 1 }]));
    expect(m.state.early.map((e) => e.factId)).toEqual(['worry']);
    expect(m.session.data.reveals.find((r) => r.factId === 'worry')?.via).toBe('leak');
    expect(m.state.cues.some((c) => c.kind === 'early')).toBe(true);
  });

  it('warns the patient about jargon and does not repeat the same "you can tell" cue', async () => {
    const m = monitor();
    await m.doctorTurn('Any dyspnoea?');
    expect(m.state.cues.some((c) => c.kind === 'jargon')).toBe(true);
    await m.doctorTurn('Do you smoke?');
    await m.doctorTurn('Do you smoke at all?');
    expect(m.state.cues.filter((c) => c.kind === 'allow' && c.factId === 'smoking').length).toBe(1);
  });

  it('marks facts by hand and flags out-of-role lines and doctor words', async () => {
    const m = monitor();
    await m.doctorTurn('Do you smoke?');
    m.mark('smoking', 1);
    expect(m.session.data.levels.smoking).toBe(1);
    m.patientTurn('My card says I have angina, lol', { stated: [], invented: [], outOfCharacter: 'My card says', source: 'offline' });
    expect(m.state.outOfCharacter.length).toBe(1);
    expect(m.state.patientJargon.map((j) => j.word)).toContain('angina');
  });
});

describe('scoring', () => {
  it('gives the doctor depth-weighted points and the patient an acting score', async () => {
    const m = monitor();
    await m.doctorTurn("Hello, I'm Ana. That sounds worrying. What brings you in?");
    m.patientTurn('Bit of pressure in the chest when I carry the flour down. That is all.', det([{ factId: 'main_problem', level: 1 }]));
    await m.doctorTurn('Do you smoke?');
    m.patientTurn('The odd one.', det([{ factId: 'smoking', level: 1 }]));
    m.patientTurn('My brother had a heart attack at fifty-two.', det([{ factId: 'family', level: 2 }]));
    const sc = scoreRound(frank, m.session.data, m.state, { durationMs: 480_000, timeLeftMs: 0 });
    expect(sc.doctor.points).toBeGreaterThan(0);
    expect(sc.doctor.breakdown[0]!.label).toMatch(/Facts uncovered/);
    // family level 2 needs trust: told too early.
    expect(sc.patient.breakdown.some((b) => /too early/.test(b.label))).toBe(true);
    expect(sc.patient.score).toBeLessThan(100);
  });
});

describe('matching helpers', () => {
  it('pairs compatible roles and modes only', () => {
    expect(compatible({ pref: 'doctor', mode: 'text' }, { pref: 'patient', mode: 'text' })).toBe(true);
    expect(compatible({ pref: 'doctor', mode: 'text' }, { pref: 'doctor', mode: 'text' })).toBe(false);
    expect(compatible({ pref: 'either', mode: 'text' }, { pref: 'doctor', mode: 'text' })).toBe(true);
    expect(compatible({ pref: 'either', mode: 'voice' }, { pref: 'either', mode: 'text' })).toBe(false);
  });
  it('assigns roles from preferences', () => {
    expect(assignRoles({ uid: 'a', pref: 'patient' }, { uid: 'b', pref: 'either' })).toEqual({ doctorUid: 'b', patientUid: 'a' });
    expect(assignRoles({ uid: 'a', pref: 'either' }, { uid: 'b', pref: 'either' }, () => 0.1)).toEqual({ doctorUid: 'a', patientUid: 'b' });
  });
  it('picks a patient the pair has not played yet', () => {
    const presets = presetsFor(reg);
    expect(pickPreset(presets, ['frank'], 'random', () => 0).caseId).not.toBe('frank');
    expect(pickPreset(presets, [], 'sabine').caseId).toBe('sabine');
  });
});

// ---------------------------------------------------------------- the whole room flow over HTTP

async function server(extra: Partial<Parameters<typeof mountRoleplay>[1]> = {}) {
  const app = express();
  app.use(express.json());
  const router = express.Router();
  const mock = new MockProvider();
  await mountRoleplay(router, { reg: () => reg, refreshRegistry: async () => reg, realLLM: mock, mockLLM: mock, kv: new MemoryKV(), ...extra });
  app.use('/api', router);
  const srv = app.listen(0);
  const base = `http://localhost:${(srv.address() as AddressInfo).port}/api`;
  const post = async (u: string, b: Record<string, unknown>) => {
    const r = await fetch(base + u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
    return { status: r.status, body: (await r.json()) as any };
  };
  const get = async (u: string) => {
    const r = await fetch(base + u);
    return { status: r.status, body: (await r.json()) as any };
  };
  return { srv, post, get };
}
const settle = async <T>(fn: () => Promise<T>, ok: (x: T) => boolean) => {
  for (let i = 0; i < 40; i++) {
    const x = await fn();
    if (ok(x)) return x;
    await new Promise((r) => setTimeout(r, 50));
  }
  return fn();
};

describe('rooms over HTTP', () => {
  afterEach(() => vi.useRealTimers());

  it('matches two students, runs a round, scores it and switches roles', async () => {
    const { srv, post, get } = await server();
    try {
      expect((await post('/peer/queue', { uid: 'A', name: 'Ana', pref: 'doctor', mode: 'text' })).body.status).toBe('waiting');
      const b = await post('/peer/queue', { uid: 'B', name: 'Ben', pref: 'either', mode: 'text' });
      expect(b.body.status).toBe('matched');
      const id = b.body.roomId;
      expect((await get('/peer/queue?uid=A')).body.roomId).toBe(id);

      const va = (await get(`/peer/rooms/${id}?uid=A`)).body;
      const vb = (await get(`/peer/rooms/${id}?uid=B`)).body;
      expect(va.me.role).toBe('doctor');
      expect(vb.me.role).toBe('patient');
      expect(va.patient).toBeUndefined(); // the doctor never gets the role card
      expect(vb.patient.card.facts.length).toBeGreaterThan(10);
      expect((await get(`/peer/rooms/${id}?uid=C`)).status).toBe(403);
      expect((await post(`/peer/rooms/${id}/say`, { uid: 'A', text: 'too soon' })).status).toBe(400);

      await post(`/peer/rooms/${id}/ready`, { uid: 'A' });
      await post(`/peer/rooms/${id}/ready`, { uid: 'B' });
      expect((await get(`/peer/rooms/${id}?uid=A`)).body.round.status).toBe('live');

      await post(`/peer/rooms/${id}/say`, { uid: 'A', text: "Hello, I'm Ana. What brings you in today?" });
      await post(`/peer/rooms/${id}/say`, { uid: 'B', text: vb.patient.card.facts.find((f: any) => f.factId === 'main_problem').says });
      const live = await settle(
        () => get(`/peer/rooms/${id}?uid=A`),
        (r) => r.body.round.analyzed === 2,
      );
      expect(live.body.messages.map((m: any) => m.seq)).toEqual([0, 1]);
      expect(live.body.doctor.counts.found).toBeGreaterThan(0);
      // Hidden chips carry no text.
      expect(live.body.doctor.rows.flat().filter((c: any) => c.state === 'hidden').every((c: any) => /^•+$/.test(c.label))).toBe(true);

      await post(`/peer/rooms/${id}/end`, { uid: 'B' });
      const done = await settle(
        () => get(`/peer/rooms/${id}?uid=B`),
        (r) => r.body.round.status === 'ended',
      );
      expect(done.body.result.score.doctor.points).toBeGreaterThan(0);
      expect(done.body.result.feedback.source).toBe('rules');
      // The doctor's round feeds the learner profile like an AI interview.
      expect(done.body.result.outcome.sessionId).toBe(`peer-${id}-r1`);
      expect(done.body.result.outcome.station).toBe('osce');

      await post(`/peer/rooms/${id}/rate`, { uid: 'A', stars: 5, note: 'Great' });
      expect((await get(`/peer/rooms/${id}?uid=B`)).body.result.ratingForMe).toEqual({ stars: 5, note: 'Great' });

      await post(`/peer/rooms/${id}/swap`, { uid: 'A' });
      await post(`/peer/rooms/${id}/swap`, { uid: 'B' });
      const r2 = (await get(`/peer/rooms/${id}?uid=A`)).body;
      expect(r2.round.no).toBe(2);
      expect(r2.me.role).toBe('patient');
      expect(r2.round.caseId).not.toBe(live.body.round.caseId);
      expect(r2.history.length).toBe(1);
    } finally {
      srv.close();
    }
  });

  it('invite links: one friend can join, a third person cannot; the timer ends the round', async () => {
    const { srv, post, get } = await server();
    try {
      const { roomId } = (await post('/peer/rooms', { uid: 'X', name: 'Xena', pref: 'patient', mode: 'text', minutes: 5, caseChoice: 'frank' })).body;
      const peek = await get(`/peer/rooms/${roomId}?uid=Y`);
      expect(peek.status).toBe(403);
      expect(peek.body).toMatchObject({ joinable: true, host: 'Xena' });
      expect((await post(`/peer/rooms/${roomId}/join`, { uid: 'Y', name: 'Yan' })).status).toBe(200);
      expect((await post(`/peer/rooms/${roomId}/join`, { uid: 'Z', name: 'Zed' })).status).toBe(409);
      const vy = (await get(`/peer/rooms/${roomId}?uid=Y`)).body;
      expect(vy.me.role).toBe('doctor');
      expect(vy.round.caseId).toBe('frank');
      expect(vy.round.durationMs).toBe(300_000);

      await post(`/peer/rooms/${roomId}/ready`, { uid: 'X' });
      await post(`/peer/rooms/${roomId}/ready`, { uid: 'Y' });
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(Date.now() + 301_000 + 2000);
      await get(`/peer/rooms/${roomId}?uid=Y`);
      const done = await settle(
        () => get(`/peer/rooms/${roomId}?uid=Y`),
        (r) => r.body.round.status === 'ended',
      );
      expect(done.body.round.endReason).toBe('time');
    } finally {
      srv.close();
    }
  });

  it('past the daily spend cap the coach runs on the free offline rules and the chat keeps working', async () => {
    const paid = {
      kind: 'openai' as const,
      model: 'paid',
      structured: async () => {
        throw new Error('the paid model must not be called past the cap');
      },
      text: async () => {
        throw new Error('the paid model must not be called past the cap');
      },
    };
    const charged: number[] = [];
    const { srv, post, get } = await server({ realLLM: paid, overCap: async () => 20, charge: async (usd) => void charged.push(usd) });
    try {
      await post('/peer/queue', { uid: 'A', name: 'Ana', pref: 'doctor', mode: 'text' });
      const id = (await post('/peer/queue', { uid: 'B', name: 'Ben', pref: 'patient', mode: 'text' })).body.roomId;
      await post(`/peer/rooms/${id}/ready`, { uid: 'A' });
      await post(`/peer/rooms/${id}/ready`, { uid: 'B' });
      expect((await post(`/peer/rooms/${id}/say`, { uid: 'A', text: 'Do you smoke?' })).status).toBe(200);
      const r = await settle(
        () => get(`/peer/rooms/${id}?uid=B`),
        (x) => x.body.round.analyzed === 1,
      );
      expect(r.body.patient.cues.some((c: any) => c.kind === 'allow' && c.factId === 'smoking')).toBe(true);
      expect(r.body.patient.permitted.smoking).toBe(1);
      expect(charged.every((x) => x === 0)).toBe(true);
    } finally {
      srv.close();
    }
  });
});
