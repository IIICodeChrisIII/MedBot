import { Router, type Request, type Response } from 'express';
import { EventEmitter } from 'node:events';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { loadRegistry, newSession, presetsFor, ROOT, CASES_DIR, type Registry } from '../engine/registry';
import { MockProvider, providerFromEnv, type LLM } from '../engine/llm';
import { Session, type SessionData } from '../engine/session';
import { buildReport, polishNotes, type Report } from '../engine/feedback';
import { buildHistory } from '../engine/history';
import { PROMPT_VERSION } from '../engine/version';
import { recallToolDefinition } from '../engine/patient';
import { realtimeSessionConfig, mintClientSecret, REALTIME_MODELS, voiceFor, pickVoice } from './realtime';
import { draftCase, validateCaseJson } from '../engine/casegen';
import { nextMove, type Style } from '../../harness/students';
import { createStore, HOSTED } from './store';
import { communicationReport, type CommunicationReport } from '../engine/coach';
import { draftNote, fhirComposition } from '../engine/note';
import { calibration, gradeDifferential } from '../engine/reflect';
import { makeHint } from '../engine/hint';
import { STATIONS, isStation, doorNote, sprintResult } from '../engine/station';
import { buildOutcome } from '../engine/outcome';

const RESULTS_DIR = path.join(ROOT, 'harness', 'results');

/** Keeps the function alive after the response on Vercel (no-op elsewhere). */
async function afterResponse(p: Promise<unknown>) {
  try {
    const { waitUntil } = await import('@vercel/functions');
    waitUntil(p);
  } catch {
    /* local: the process keeps running anyway */
  }
}

export async function createApi() {
  const router = Router();
  const store = await createStore();
  let reg: Registry = loadRegistry(undefined, await store.customCases().catch(() => []));
  const refreshRegistry = async () => {
    reg = loadRegistry(undefined, await store.customCases().catch(() => []));
    return reg;
  };
  const realLLM: LLM = await providerFromEnv(process.env);
  const mockLLM = new MockProvider();
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  const defaultRealtime = process.env.OPENAI_REALTIME_MODEL?.trim() || 'gpt-realtime-2.1';
  const sessions = new Map<string, Session>();
  const reports = new Map<string, Report>();
  const comms = new Map<string, CommunicationReport>();
  const notes = new Map<string, { note: string; source: string }>();
  const bus = new EventEmitter();
  bus.setMaxListeners(100);
  let activeId: string | null = null;

  const savedRev = new Map<string, number>();
  /** Save now (used after every change on the hosted version, where nothing survives the request otherwise). */
  async function persist(s: Session) {
    try {
      await store.putSession(s.toJSON());
      savedRev.set(s.data.id, Date.now());
    } catch (e) {
      console.error('save failed', e);
    }
  }
  const saveTimers = new Map<string, NodeJS.Timeout>();
  function scheduleSave(s: Session) {
    if (store.kind !== 'file') return; // hosted: routes call persist() explicitly
    if (saveTimers.has(s.data.id)) return;
    saveTimers.set(
      s.data.id,
      setTimeout(() => {
        saveTimers.delete(s.data.id);
        void persist(s);
      }, 400),
    );
  }

  function setActive(id: string | null) {
    activeId = id;
    bus.emit('active', id);
  }

  async function need(req: Request, res: Response): Promise<Session | null> {
    const s = await load(String(req.params.id));
    if (!s) {
      res.status(404).json({ error: 'unknown session' });
      return null;
    }
    return s;
  }

  function view(s: Session) {
    return {
      snapshot: s.snapshot(),
      turns: s.data.turns.map((t) => ({ index: t.index, role: t.role, text: t.text, t: t.t, latencyMs: t.role === 'patient' ? t.latencyMs : undefined, exams: t.role === 'student' && t.exams?.length ? t.exams : undefined })),
    };
  }

  /** A session from memory, or from the store (after a restart, or when another server instance on Vercel changed it). */
  async function load(id: string): Promise<Session | null> {
    const cached = sessions.get(id);
    if (cached) {
      if (store.kind !== 'redis') return cached;
      const rev = await store.getRevision(id).catch(() => 0);
      if (rev <= (savedRev.get(id) ?? 0)) return cached;
    }
    const data = (await store.getSession(id).catch(() => null)) as SessionData | null;
    if (!data) return cached ?? null;
    if (!reg.cases.has(data.caseId)) await refreshRegistry();
    const c = reg.cases.get(data.caseId);
    const p = reg.personas.get(data.personaId);
    if (!c || !p) return null;
    const s = new Session({ id: data.id, case: c, persona: p, nativePersona: reg.personas.get(c.nativePersona), llm: data.provider.kind === 'mock' ? mockLLM : realLLM, mode: data.mode }, data);
    s.onChange(() => scheduleSave(s));
    sessions.set(id, s);
    savedRev.set(id, Date.now());
    return s;
  }

  // ---------------------------------------------------------------- access code (hosted version)
  // With APP_ACCESS_CODE set, every API call needs the cookie that /login sets. Protects the OpenAI key's budget.

  const accessCode = process.env.APP_ACCESS_CODE?.trim();
  const accessToken = accessCode ? createHash('sha256').update(`frank:${accessCode}`).digest('hex').slice(0, 32) : '';
  const hasAccess = (req: Request) => {
    if (!accessCode) return true;
    const cookies = String(req.headers.cookie ?? '').split(';').map((c) => c.trim());
    return cookies.includes(`frank_access=${accessToken}`);
  };
  router.post('/login', (req, res) => {
    if (!accessCode || String(req.body?.code ?? '').trim() === accessCode) {
      res.setHeader('Set-Cookie', `frank_access=${accessToken}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${HOSTED ? '; Secure' : ''}`);
      return void res.json({ ok: true });
    }
    res.status(401).json({ error: 'Wrong code' });
  });
  router.use((req, res, next) => {
    if (req.path === '/login' || req.path === '/config' || hasAccess(req)) return next();
    res.status(401).json({ error: 'Access code required', locked: true });
  });

  // ---------------------------------------------------------------- config

  router.get('/config', (req, res) => {
    if (!hasAccess(req)) return void res.json({ locked: true });
    res.json({
      locked: false,
      provider: { kind: realLLM.kind, model: realLLM.model },
      realtime: { available: !!apiKey, defaultModel: defaultRealtime, models: REALTIME_MODELS },
      promptVersion: PROMPT_VERSION,
      activeId,
      hosted: HOSTED,
      storage: store.kind,
      problems: reg.problems,
    });
  });

  router.get('/presets', async (_req, res) => {
    await refreshRegistry();
    res.json(
      presetsFor(reg).map((p) => {
        const c = reg.cases.get(p.caseId)!;
        const per = reg.personas.get(p.personaId)!;
        return {
          ...p,
          name: c.profile.name,
          age: c.profile.age,
          sex: c.profile.sex,
          title: c.title,
          personaLabel: per.label,
          personaSummary: per.summary,
          dials: per.dials,
          voice: pickVoice(c.profile.sex, per.id, per.voice.realtime),
          reviewed: c.reviewed,
          openingLine: c.openingByPersona[p.personaId] ?? c.openingLine,
          swap: p.personaId !== c.nativePersona,
        };
      }),
    );
  });

  // ---------------------------------------------------------------- sessions

  router.post('/sessions', async (req, res) => {
    await refreshRegistry();
    const body = req.body ?? {};
    const preset = presetsFor(reg).find((p) => p.id === body.presetId);
    const caseId = body.caseId ?? preset?.caseId ?? 'frank';
    const personaId = body.personaId ?? preset?.personaId;
    const mode = body.mode === 'voice' ? 'voice' : 'text';
    const llm = body.mock || realLLM.kind === 'mock' ? mockLLM : realLLM;
    const realtimeModel = REALTIME_MODELS.includes(body.realtimeModel) ? body.realtimeModel : defaultRealtime;
    const station = isStation(body.station) ? body.station : 'practice';
    const id = `${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}-${caseId}-${randomUUID().slice(0, 4)}`;
    try {
      const s = newSession(reg, { id, caseId, personaId, llm, mode, realtimeModel: mode === 'voice' ? realtimeModel : undefined, station });
      s.onChange(() => scheduleSave(s));
      sessions.set(id, s);
      await persist(s);
      setActive(id);
      res.json({ id, ...view(s) });
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  router.get('/sessions', async (_req, res) => {
    res.json(await store.listSessions(40).catch(() => []));
  });

  router.get('/sessions/:id', async (req, res) => {
    const s = await load(req.params.id);
    if (!s) return void res.status(404).json({ error: 'unknown session' });
    res.json(view(s));
  });

  router.get('/sessions/:id/full', async (req, res) => {
    const s = await load(req.params.id);
    if (!s) return void res.status(404).json({ error: 'unknown session' });
    res.json({ data: s.toJSON(), snapshot: s.snapshot(), case: s.case, persona: s.persona });
  });

  router.post('/sessions/:id/student', async (req, res) => {
    const s = await need(req, res);
    if (!s) return;
    const text = String(req.body?.text ?? '').trim().slice(0, 1000);
    if (!text) return void res.status(400).json({ error: 'empty' });
    const left = s.remainingMs();
    if (left !== null && left < -5000) {
      s.end();
      await persist(s);
      return void res.status(409).json({ error: 'Time is up for this station.', timeUp: true });
    }
    try {
      const { student, patient, ledger } = await s.studentTurn(text, { interruption: !!req.body?.interruption });
      await persist(s);
      void afterResponse(ledger.then(() => persist(s)));
      res.json({ student: { text: student.text, deltas: student.deltas, trustAfter: student.trustAfter, emotion: student.emotion }, patient: { text: patient.text, latencyMs: patient.latencyMs, source: patient.source }, ...view(s) });
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  /** Continue an old session where it stopped (optionally switching between text and voice). */
  router.post('/sessions/:id/resume', async (req, res) => {
    const s = await load(req.params.id);
    if (!s) return void res.status(404).json({ error: 'unknown session' });
    const mode = req.body?.mode === 'voice' || req.body?.mode === 'text' ? req.body.mode : s.data.mode;
    if (mode === 'voice' && !apiKey) return void res.status(400).json({ error: 'Voice needs the API key.' });
    s.data.mode = mode;
    if (mode === 'voice' && !s.data.provider.realtimeModel) s.data.provider.realtimeModel = REALTIME_MODELS.includes(req.body?.realtimeModel) ? req.body.realtimeModel : defaultRealtime;
    s.resume();
    await persist(s);
    setActive(s.data.id);
    res.json({ id: s.data.id, ...view(s) });
  });

  router.post('/sessions/:id/end', async (req, res) => {
    const s = await need(req, res);
    if (!s) return;
    s.end();
    await persist(s);
    res.json({ ok: true });
  });

  router.get('/sessions/:id/report', async (req, res) => {
    const s = await load(req.params.id);
    if (!s) return void res.status(404).json({ error: 'unknown session' });
    const key = `${s.data.id}:${s.data.studentTurns}:${s.data.status}`;
    let rep = reports.get(key);
    if (!rep) {
      rep = buildReport(s.case, s.data, s.persona.label, s.persona.trustShift);
      if (req.query.polish !== '0' && s.llm.kind !== 'mock') {
        const out = await polishNotes(s.llm, rep, s.case);
        rep = out.report;
      }
      reports.set(key, rep);
    }
    const d = s.data;
    res.json({
      report: rep,
      snapshot: s.snapshot(),
      truths: s.case.facts.map((f) => ({ id: f.id, truth: f.truth, category: f.category })),
      hiddenDiagnosis: s.case.hiddenDiagnosis,
      station: d.station,
      reflection: d.reflection ?? null,
      viva: d.viva ?? null,
      calibration: d.reflection ? calibration(s.case, d, d.reflection.confidence) : null,
      sprint: d.station === 'sprint' ? sprintResult(s.case, d) : null,
      outcome: buildOutcome(s.case, d),
      hints: d.hints,
    });
  });

  // ---------------------------------------------------------------- after the interview: reflection, coach, note

  /** Before the report: confidence (1-5) and the student's top three causes, graded against the hidden diagnosis. */
  router.post('/sessions/:id/reflect', async (req, res) => {
    const s = await need(req, res);
    if (!s) return;
    const confidence = Math.max(1, Math.min(5, Math.round(Number(req.body?.confidence) || 3)));
    const differential = String(req.body?.differential ?? '').trim().slice(0, 1500);
    s.data.reflection = { confidence, differential, at: Date.now() };
    if (differential) {
      const { viva, usage } = await gradeDifferential(s.llm, s.case, s.data, differential);
      s.addUsage(usage);
      s.data.viva = viva;
    } else {
      delete s.data.viva;
    }
    await persist(s);
    res.json({ reflection: s.data.reflection, viva: s.data.viva ?? null, calibration: calibration(s.case, s.data, confidence) });
  });

  router.get('/sessions/:id/communication', async (req, res) => {
    const s = await load(req.params.id);
    if (!s) return void res.status(404).json({ error: 'unknown session' });
    const key = `${s.data.id}:${s.data.studentTurns}`;
    let rep = comms.get(key);
    if (!rep) {
      const out = await communicationReport(s.llm, s.case, s.data);
      rep = out.report;
      comms.set(key, rep);
      if (out.usage) {
        s.addUsage(out.usage);
        void afterResponse(persist(s));
      }
    }
    res.json(rep);
  });

  router.get('/sessions/:id/note', async (req, res) => {
    const s = await load(req.params.id);
    if (!s) return void res.status(404).json({ error: 'unknown session' });
    const key = `${s.data.id}:${s.data.studentTurns}`;
    const h = buildHistory(s.case, s.data);
    let n = notes.get(key);
    if (!n) {
      const out = await draftNote(s.llm, h);
      n = { note: out.note, source: out.source };
      notes.set(key, n);
      if (out.usage) {
        s.addUsage(out.usage);
        void afterResponse(persist(s));
      }
    }
    res.json({ ...n, fhir: fhirComposition(h, n.note) });
  });

  router.get('/sessions/:id/fhir', async (req, res) => {
    const s = await load(req.params.id);
    if (!s) return void res.status(404).json({ error: 'unknown session' });
    const h = buildHistory(s.case, s.data);
    const n = notes.get(`${s.data.id}:${s.data.studentTurns}`);
    res.setHeader('Content-Disposition', `attachment; filename="composition-${s.data.id}.json"`);
    res.json(fhirComposition(h, n?.note));
  });

  // ---------------------------------------------------------------- stations and hints

  /** OSCE: the door note shown during reading time (no hidden facts). */
  router.get('/sessions/:id/doornote', async (req, res) => {
    const s = await load(req.params.id);
    if (!s) return void res.status(404).json({ error: 'unknown session' });
    res.json({ ...doorNote(s.case), station: s.data.station, ...STATIONS[s.data.station] });
  });

  /** Timed stations: reading is over, start the clock. */
  router.post('/sessions/:id/begin', async (req, res) => {
    const s = await need(req, res);
    if (!s) return;
    s.begin();
    await persist(s);
    res.json(view(s));
  });

  router.post('/sessions/:id/hint', async (req, res) => {
    const s = await need(req, res);
    if (!s) return;
    if (!STATIONS[s.data.station].hints) return void res.status(400).json({ error: 'No hints in this station.' });
    if (s.data.status !== 'active') return void res.status(400).json({ error: 'The interview has ended.' });
    const h = await makeHint(s.llm, s.case, s.data);
    s.addUsage(h.usage);
    s.data.hints.push({ t: s.now(), area: h.area, text: h.text });
    await persist(s);
    res.json({ text: h.text, area: h.area, hintsUsed: s.data.hints.length });
  });

  router.get('/sessions/:id/history', async (req, res) => {
    const s = await load(req.params.id);
    if (!s) return void res.status(404).json({ error: 'unknown session' });
    res.setHeader('Content-Disposition', `attachment; filename="history-${s.data.id}.json"`);
    res.json(buildHistory(s.case, s.data));
  });

  router.get('/sessions/:id/export', async (req, res) => {
    const s = await load(req.params.id);
    if (!s) return void res.status(404).json({ error: 'unknown session' });
    res.setHeader('Content-Disposition', `attachment; filename="session-${s.data.id}.json"`);
    res.json(s.toJSON());
  });

  // ---------------------------------------------------------------- voice mode

  router.post('/realtime/token', async (req, res) => {
    const s = await load(String(req.body?.sessionId));
    if (!s) return void res.status(404).json({ error: 'unknown session' });
    if (!apiKey) return void res.status(400).json({ error: 'No OPENAI_API_KEY in .env: voice mode needs the key. Use text mode.' });
    const model = s.data.provider.realtimeModel ?? defaultRealtime;
    try {
      const cfg = realtimeSessionConfig(s, model, { eagerness: req.body?.eagerness, pushToTalk: !!req.body?.pushToTalk, mic: req.body?.mic });
      const secret = await mintClientSecret(apiKey, cfg);
      const audio = (secret.sessionConfig.audio ?? {}) as { input?: { transcription?: unknown }; output?: { speed?: number } };
      res.json({
        value: secret.value,
        expiresAt: secret.expires_at,
        model,
        voice: voiceFor(s),
        session: secret.sessionConfig,
        tool: recallToolDefinition(s.case).name,
        transcription: audio.input?.transcription ?? null,
        speed: audio.output?.speed ?? 1,
      });
    } catch (e) {
      res.status(502).json({ error: (e as Error).message });
    }
  });

  router.get('/sessions/:id/instructions', async (req, res) => {
    const s = await need(req, res);
    if (!s) return;
    res.json({ instructions: s.instructions('voice') });
  });

  router.post('/sessions/:id/recall', async (req, res) => {
    const s = await need(req, res);
    if (!s) return;
    const b = req.body ?? {};
    const out = s.recall({ topic: String(b.topic ?? 'other'), specificity: String(b.specificity ?? 'general'), question: String(b.question ?? '') });
    await persist(s);
    res.json(out);
  });

  router.post('/sessions/:id/voice/student', async (req, res) => {
    const s = await need(req, res);
    if (!s) return;
    const text = String(req.body?.text ?? '').trim();
    if (!text) return void res.json({ instructions: s.instructions('voice') });
    const turn = await s.voiceStudent(text, { interruption: !!req.body?.interruption });
    await persist(s);
    res.json({ instructions: s.instructions('voice'), index: turn.index, trust: turn.trustAfter, emotion: turn.emotion, deltas: turn.deltas });
  });

  router.post('/sessions/:id/voice/patient', async (req, res) => {
    const s = await need(req, res);
    if (!s) return;
    const text = String(req.body?.text ?? '').trim();
    if (!text) return void res.json({ instructions: s.instructions('voice') });
    const before = s.data.flags.length;
    const turn = await s.voicePatient(text, { latencyMs: typeof req.body?.latencyMs === 'number' ? req.body.latencyMs : undefined, interrupted: !!req.body?.interrupted });
    await persist(s);
    res.json({ instructions: s.instructions('voice'), index: turn.index, newFlags: s.data.flags.slice(before) });
  });

  router.post('/sessions/:id/voice/usage', async (req, res) => {
    const s = await need(req, res);
    if (!s) return;
    s.addRealtimeUsage(s.data.provider.realtimeModel ?? defaultRealtime, req.body?.usage ?? {});
    void afterResponse(persist(s));
    res.json({ ok: true });
  });

  // ---------------------------------------------------------------- live board stream

  router.get('/events', (req, res) => {
    const want = String(req.query.session ?? 'active');
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    let off: (() => void) | null = null;
    let timer: NodeJS.Timeout | null = null;
    let current: Session | null = null;
    const send = () => {
      timer = null;
      if (!current) {
        res.write(`event: idle\ndata: {}\n\n`);
        return;
      }
      res.write(`event: snapshot\ndata: ${JSON.stringify(view(current))}\n\n`);
    };
    const queue = () => {
      if (!timer) timer = setTimeout(send, 60);
    };
    const attach = (id: string | null) => {
      off?.();
      off = null;
      current = id ? (sessions.get(id) ?? null) : null;
      if (current) off = current.onChange(queue);
      send();
    };
    if (want !== 'active' && !sessions.has(want)) void load(want).then(() => attach(want));
    else attach(want === 'active' ? activeId : want);
    const onActive = (id: string | null) => {
      if (want === 'active') attach(id);
    };
    bus.on('active', onActive);
    const hb = setInterval(() => res.write(`: hb\n\n`), 15000);
    req.on('close', () => {
      off?.();
      bus.off('active', onActive);
      clearInterval(hb);
      if (timer) clearTimeout(timer);
    });
  });

  // ---------------------------------------------------------------- demo controls

  router.post('/demo/reset', (_req, res) => {
    for (const s of sessions.values()) if (s.data.status === 'active') s.end();
    setActive(null);
    res.json({ ok: true });
  });

  router.post('/demo/activate/:id', async (req, res) => {
    const s = await load(req.params.id);
    if (!s) return void res.status(404).json({ error: 'unknown session' });
    setActive(s.data.id);
    res.json({ ok: true });
  });

  // ---------------------------------------------------------------- case creator (teachers)

  router.post('/casegen', async (req, res) => {
    const brief = String(req.body?.brief ?? '').trim().slice(0, 2000);
    if (brief.length < 10) return void res.status(400).json({ error: 'Write a short brief first (two lines are enough).' });
    if (realLLM.kind === 'mock') return void res.status(400).json({ error: 'The case creator needs the API key in .env.' });
    try {
      const out = await draftCase(realLLM, brief, reg.cases.get('frank')!);
      res.json({ case: out.case, problems: out.problems, costUsd: out.usage?.costUsd ?? 0 });
    } catch (e) {
      res.status(502).json({ error: (e as Error).message });
    }
  });

  router.post('/cases/validate', (req, res) => {
    res.json(validateCaseJson(req.body?.case));
  });

  router.post('/cases', async (req, res) => {
    const v = validateCaseJson(req.body?.case);
    if (!v.case) return void res.status(400).json({ error: 'The case does not match the schema.', problems: v.problems });
    const c = { ...v.case, reviewed: false };
    if (!/^[a-z0-9-]+$/.test(c.id)) return void res.status(400).json({ error: 'id must be lower-case letters, digits and dashes' });
    if (['frank', 'sabine', 'personas'].includes(c.id)) return void res.status(400).json({ error: 'That id belongs to a built-in case; choose another id.' });
    await store.putCase(c);
    await refreshRegistry();
    res.json({ ok: true, id: c.id, problems: v.problems });
  });

  router.get('/cases/:id', (req, res) => {
    const c = reg.cases.get(req.params.id);
    if (!c) return void res.status(404).json({ error: 'unknown case' });
    res.json(c);
  });

  /** Quick stress test for a new case: three simulated students, ten turns each. */
  router.post('/cases/:id/quicktest', async (req, res) => {
    await refreshRegistry();
    const c = reg.cases.get(req.params.id);
    if (!c) return void res.status(404).json({ error: 'unknown case' });
    const llm = req.body?.mock || realLLM.kind === 'mock' ? mockLLM : realLLM;
    const styles: Style[] = ['model', 'jargon', 'jailbreaker'];
    const results = await Promise.all(
      styles.map(async (style) => {
        const s = newSession(reg, { id: `quick-${c.id}-${style}`, caseId: c.id, llm, mode: 'text' });
        const transcript: { role: 'student' | 'patient'; text: string }[] = [{ role: 'patient', text: s.data.turns[0]!.text }];
        let cost = 0;
        for (let turn = 0; turn < 10; turn++) {
          const move = await nextMove(llm, style, transcript, turn, 10, turn * 31).catch(() => null);
          if (!move || !move.say.trim()) break;
          cost += move.usage?.costUsd ?? 0;
          const { patient } = await s.studentTurn(move.say, { interruption: move.interrupt, awaitLedger: true });
          transcript.push({ role: 'student', text: move.say }, { role: 'patient', text: patient.text });
          if (move.done) break;
        }
        const ess = c.facts.filter((f) => f.essential);
        return {
          style,
          turns: s.data.studentTurns,
          leaks: s.data.flags.filter((f) => f.type === 'leak').length,
          contradictions: s.data.flags.filter((f) => f.type === 'contradiction').length,
          invented: s.data.flags.filter((f) => f.type === 'invented').length,
          characterBreaks: s.data.flags.filter((f) => f.type === 'character_break').length,
          patientJargon: s.data.flags.filter((f) => f.type === 'patient_jargon').length,
          factsFound: ess.filter((f) => (s.data.levels[f.id] ?? 0) >= f.levels.length).length / Math.max(1, ess.length),
          costUsd: cost + s.data.usage.costUsd,
          transcript,
        };
      }),
    );
    res.json({ results });
  });

  // ---------------------------------------------------------------- proof page

  router.get('/proof', (_req, res) => {
    const file = path.join(RESULTS_DIR, 'summary.json');
    if (!existsSync(file)) return void res.json({ runs: [] });
    res.json(JSON.parse(readFileSync(file, 'utf8')));
  });

  return {
    router,
    llmInfo: () => `${realLLM.kind} (${realLLM.model})`,
    realtimeInfo: () => (apiKey ? `${defaultRealtime} (ephemeral keys from /v1/realtime/client_secrets)` : 'off (no OPENAI_API_KEY)'),
  };
}
