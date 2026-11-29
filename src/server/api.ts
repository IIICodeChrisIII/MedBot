import { Router, type Request, type Response } from 'express';
import { EventEmitter } from 'node:events';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { DEFAULT_PRESET_ID, defaultPresetId, loadRegistry, newSession, presetsFor, ROOT, CASES_DIR, type Registry } from '../engine/registry';
import { SPECIALTIES, SPECIALTY_LABELS } from '../engine/schema';
import { MockProvider, providerFromEnv, type LLM } from '../engine/llm';
import { Session, type SessionData } from '../engine/session';
import { buildReport, polishNotes, type Report } from '../engine/feedback';
import { buildHistory } from '../engine/history';
import { PROMPT_VERSION } from '../engine/version';
import { recallToolDefinition } from '../engine/patient';
import { realtimeSessionConfig, mintClientSecret, REALTIME_MODELS, voiceFor, pickVoice, transcriptionKeywords } from './realtime';
import { mintDeepgramToken, sttKeyterms, STT_MODEL } from './stt';
import { draftCase, validateCaseJson } from '../engine/casegen';
import { nextMove, type Style } from '../../harness/students';
import { createStore, HOSTED } from './store';
import { communicationReport, type CommunicationReport } from '../engine/coach';
import { draftNote, fhirComposition } from '../engine/note';
import { calibration, gradeDifferential } from '../engine/reflect';
import { makeHint } from '../engine/hint';
import { STATIONS, isStation, doorNote, sprintResult } from '../engine/station';
import { buildOutcome } from '../engine/outcome';
import { mountRoleplay } from './rooms';
import { avatarFor, avatarPreview, directorNotesFor, mintAnamToken, EMOTION_CUES } from './avatar';

const RESULTS_DIR = path.join(ROOT, 'harness', 'results');

/** What a weak-spot patient must make the student practise, per learning area (outcome.ts domains, coach skills). */
const WEAK_SPOT_BRIEFS: Record<string, string> = {
  symptoms: 'The main symptom needs a careful SOCRATES history: onset, character, timing and what makes it worse only come out with specific follow-up questions.',
  red_flags: 'Two red-flag questions a hurried student would skip; the patient never mentions them unless asked directly.',
  past_history: 'A relevant past illness the patient forgets to mention unless asked about previous illnesses and hospital stays.',
  medication: 'A medication detail that matters (a recently started, stopped or forgotten tablet, or an over-the-counter remedy) that only comes out on a specific follow-up about medicines.',
  lifestyle: 'Smoking or alcohol that the patient minimises at first; the real amount comes only on a kind, specific follow-up.',
  family: 'A relevant family history that the patient shares fully only once they trust the student.',
  social: 'Work and home life that change the plan (caring for someone, a physical job, living alone).',
  ice: 'A hidden concern (depth 3, trust about 55) and clear ideas and expectations that the student has to ask for.',
  open_questions: 'A patient who gives short answers to closed questions but tells much more when invited with open questions.',
  listening: 'A talkative patient who mixes up the timeline, so the student has to summarise and check.',
  empathy: 'An anxious patient (worrier persona) who opens up only after the student acknowledges the worry.',
  signposting: 'A sensitive topic (alcohol, sexual or mental health) the patient answers only if the student explains why they ask.',
  plain_language: 'A patient with very little health knowledge who does not understand medical words and says so.',
};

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
  // The patient's face (Anam, see avatar.ts): only with a key, and only on top of voice mode.
  const anamKey = process.env.ANAM_API_KEY?.trim();
  // Live transcript while the student talks (fast answers). Without it, voice uses the usual recall look-up.
  const deepgramKey = process.env.DEEPGRAM_API_KEY?.trim();
  /** Fast answers: how long the gate may take after the student stops before the answer falls back to recall. */
  const PREP_DEADLINE_MS = Number(process.env.VOICE_PREP_DEADLINE_MS ?? 1600);
  const anamModel = process.env.ANAM_AVATAR_MODEL?.trim() || 'cara-4.1-express';
  const sessions = new Map<string, Session>();
  const reports = new Map<string, Report>();
  const comms = new Map<string, CommunicationReport>();
  const notes = new Map<string, { note: string; source: string }>();
  const bus = new EventEmitter();
  bus.setMaxListeners(100);
  let activeId: string | null = null;

  // ---------------------------------------------------------------- spend (estimated) and the daily cap
  // Every LLM call is priced in the engine; the change since the last save is added to today's total. With a cap
  // (DAILY_SPEND_CAP_USD, default $15 on the hosted version) expensive calls stop for the day once it is reached.
  const spendCap = Number(process.env.DAILY_SPEND_CAP_USD ?? (HOSTED ? 15 : 0)) || 0;
  const today = () => new Date().toISOString().slice(0, 10);
  const charged = new Map<string, number>();
  const costOf = (s: Session) => s.data.usage.costUsd + s.data.usage.realtimeCostUsd;
  async function charge(usd: number) {
    if (usd > 0) await store.addSpend(today(), usd).catch(() => undefined);
  }
  async function overCap(): Promise<number | null> {
    if (!spendCap) return null;
    const spent = await store.getSpend(today()).catch(() => 0);
    return spent >= spendCap ? spent : null;
  }

  const savedRev = new Map<string, number>();
  /** Save now (used after every change on the hosted version, where nothing survives the request otherwise). */
  async function persist(s: Session) {
    try {
      const cost = costOf(s);
      const delta = cost - (charged.get(s.data.id) ?? cost);
      charged.set(s.data.id, cost);
      await charge(delta);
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
    if (!charged.has(id)) charged.set(id, costOf(s)); // spent before this instance saw it: already counted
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

  // ---------------------------------------------------------------- rate limits and the spend cap
  // Per address and per server instance (good enough to stop a runaway script or a stuck client).
  const buckets = new Map<string, { n: number; reset: number }>();
  function limited(key: string, max: number, windowMs: number): boolean {
    const now = Date.now();
    const b = buckets.get(key);
    if (!b || b.reset < now) {
      buckets.set(key, { n: 1, reset: now + windowMs });
      return false;
    }
    b.n += 1;
    return b.n > max;
  }
  const EXPENSIVE = /^\/(sessions(\/[^/]+\/(student|reflect|hint|voice\/(student|patient|prepare)))?|realtime\/token|avatar\/token|stt\/token|casegen(\/weakspots)?|cases\/[^/]+\/quicktest)$/;
  router.use(async (req, res, next) => {
    if (req.method !== 'POST' || !EXPENSIVE.test(req.path)) return next();
    const ip = String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? 'local').split(',')[0]!.trim();
    const heavy = req.path.startsWith('/casegen') || req.path.endsWith('/quicktest');
    if (limited(`${ip}:${heavy ? 'heavy' : 'turn'}`, heavy ? 8 : 90, heavy ? 3_600_000 : 60_000))
      return void res.status(429).json({ error: heavy ? 'Too many new patients in the last hour. Try again later.' : 'Slow down a little: too many requests in the last minute.' });
    if (req.body?.mock) return next(); // offline mode costs nothing
    const spent = await overCap();
    if (spent !== null)
      return void res.status(429).json({ error: `Today's spending limit for the shared key is reached ($${spent.toFixed(2)} of $${spendCap}). Offline mode still works; the limit resets at midnight UTC.`, capReached: true });
    next();
  });

  // ---------------------------------------------------------------- config

  router.get('/config', async (req, res) => {
    if (!hasAccess(req)) return void res.json({ locked: true });
    res.json({
      locked: false,
      provider: { kind: realLLM.kind, model: realLLM.model },
      realtime: { available: !!apiKey, defaultModel: defaultRealtime, models: REALTIME_MODELS },
      avatar: { available: !!apiKey && !!anamKey },
      stt: { available: !!deepgramKey, provider: deepgramKey ? 'deepgram' : null },
      specialties: SPECIALTIES.map((id) => ({ id, label: SPECIALTY_LABELS[id] })),
      defaultPresetId: defaultPresetId(reg),
      promptVersion: PROMPT_VERSION,
      activeId,
      hosted: HOSTED,
      storage: store.kind,
      problems: reg.problems,
      spend: { today: await store.getSpend(today()).catch(() => 0), cap: spendCap || null },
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
          voice: pickVoice(c.profile.sex, c.id),
          reviewed: c.reviewed,
          openingLine: c.openingByPersona[p.personaId] ?? c.openingLine,
          swap: p.personaId !== c.nativePersona,
          focus: c.focus,
        };
      }),
    );
  });

  // ---------------------------------------------------------------- sessions

  router.post('/sessions', async (req, res) => {
    await refreshRegistry();
    const body = req.body ?? {};
    const presets = presetsFor(reg);
    const preset = presets.find((p) => p.id === body.presetId);
    const fallbackCaseId = reg.cases.has(DEFAULT_PRESET_ID)
      ? DEFAULT_PRESET_ID
      : reg.cases.has('frank')
        ? 'frank'
        : (presets[0]?.caseId ?? DEFAULT_PRESET_ID);
    const caseId = body.caseId ?? preset?.caseId ?? fallbackCaseId;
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
  /** Switch a running interview between text and voice (video is voice with the face on, chosen in the browser). */
  router.post('/sessions/:id/mode', async (req, res) => {
    const s = await load(req.params.id);
    if (!s) return void res.status(404).json({ error: 'unknown session' });
    const mode = req.body?.mode;
    if (mode !== 'voice' && mode !== 'text') return void res.status(400).json({ error: 'mode must be voice or text' });
    if (mode === 'voice' && !apiKey) return void res.status(400).json({ error: 'Voice needs the API key.' });
    if (mode === 'voice' && !s.data.provider.realtimeModel) s.data.provider.realtimeModel = defaultRealtime;
    s.setMode(mode);
    await persist(s);
    res.json({ id: s.data.id, ...view(s) });
  });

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
      calibration: d.reflection?.confidence != null ? calibration(s.case, d, d.reflection.confidence) : null,
      sprint: d.station === 'sprint' ? sprintResult(s.case, d) : null,
      outcome: buildOutcome(s.case, d),
      hints: d.hints,
    });
  });

  // ---------------------------------------------------------------- after the interview: reflection, coach, note

  /** After "End interview", before the report: the student's diagnosis (and what points to it), graded against the hidden one. */
  router.post('/sessions/:id/reflect', async (req, res) => {
    const s = await need(req, res);
    if (!s) return;
    const rawConfidence = Number(req.body?.confidence);
    const confidence = Number.isFinite(rawConfidence) && rawConfidence > 0 ? Math.max(1, Math.min(5, Math.round(rawConfidence))) : undefined;
    const differential = String(req.body?.diagnosis ?? req.body?.differential ?? '').trim().slice(0, 500);
    const reasoning = String(req.body?.reasoning ?? '').trim().slice(0, 1500);
    s.data.reflection = { ...(confidence ? { confidence } : {}), differential, ...(reasoning ? { reasoning } : {}), at: Date.now() };
    if (differential) {
      const { viva, usage } = await gradeDifferential(s.llm, s.case, s.data, differential, reasoning);
      s.addUsage(usage);
      s.data.viva = viva;
    } else {
      delete s.data.viva;
    }
    await persist(s);
    res.json({ reflection: s.data.reflection, viva: s.data.viva ?? null, calibration: confidence ? calibration(s.case, s.data, confidence) : null });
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
    // Pre-recall: the facts are decided before each answer (see /voice/prepare), so the instructions change with it.
    s.data.voiceFlow = req.body?.prerecall ? 'prerecall' : 'recall';
    const transport = req.body?.transport === 'ws' ? 'ws' : 'webrtc';
    try {
      const cfg = realtimeSessionConfig(s, model, { eagerness: req.body?.eagerness, pushToTalk: req.body?.pushToTalk !== false, mic: req.body?.mic, transport });
      void afterResponse(persist(s));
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

  /** A short-lived Deepgram token for the student's live transcript (the key itself never leaves the server). */
  router.post('/stt/token', async (req, res) => {
    const s = await load(String(req.body?.sessionId));
    if (!s) return void res.status(404).json({ error: 'unknown session' });
    if (!deepgramKey) return void res.status(400).json({ error: 'No DEEPGRAM_API_KEY in .env: voice uses the usual look-up.' });
    try {
      const tok = await mintDeepgramToken(deepgramKey);
      res.json({ token: tok.token, expiresIn: tok.expiresIn, model: STT_MODEL, keyterms: sttKeyterms(transcriptionKeywords(s, 60)) });
    } catch (e) {
      res.status(502).json({ error: (e as Error).message });
    }
  });

  /** Preview photos of each patient's face for the picker, by case id (empty without an Anam key). */
  router.get('/avatar/previews', async (_req, res) => {
    if (!anamKey) return void res.json({});
    await refreshRegistry();
    const out: Record<string, string> = {};
    await Promise.all(
      [...reg.cases.values()].map(async (c) => {
        const id = avatarFor(c.id, c.profile.sex, c.profile.age);
        if (!id) return;
        const url = await avatarPreview(anamKey, id).catch(() => null);
        if (url) out[c.id] = url;
      }),
    );
    res.json(out);
  });

  /** A short-lived Anam session token for the patient's face (the key itself never leaves the server). */
  router.post('/avatar/token', async (req, res) => {
    const s = await load(String(req.body?.sessionId));
    if (!s) return void res.status(404).json({ error: 'unknown session' });
    if (!anamKey) return void res.status(400).json({ error: 'No ANAM_API_KEY in .env: the patient has no face. Voice still works.' });
    const avatarId = avatarFor(s.case.id, s.case.profile.sex, s.case.profile.age);
    if (!avatarId) return void res.status(404).json({ error: 'No face for this patient yet. Voice still works.' });
    try {
      const dials = reg.personas.get(s.data.personaId)?.dials ?? {};
      const tok = await mintAnamToken(anamKey, { avatarId, avatarModel: anamModel, directorNotes: directorNotesFor(s, dials as Record<string, number>) });
      res.json({ sessionToken: tok.sessionToken, avatarId, cue: EMOTION_CUES[s.data.trust.emotion] });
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

  /**
   * Voice pre-recall. While the student talks (final: false) the transcript so far is classified in advance. On the
   * final transcript the whole student turn runs as in text mode and the answer's note comes back. Patient answers the
   * browser has not saved yet come along first, so the transcript keeps its order; their ledger checks run after the
   * response.
   */
  router.post('/sessions/:id/voice/prepare', async (req, res) => {
    const s = await need(req, res);
    if (!s) return;
    const b = req.body ?? {};
    const text = String(b.text ?? '').trim();
    if (!b.final) {
      // `also`: the same partial without its last word (the word Deepgram most often revises), in the same request.
      const also = Array.isArray(b.also) ? b.also.slice(0, 2).map((x: unknown) => String(x ?? '').trim()) : [];
      if (s.data.status === 'active') for (const t of [text, ...also]) if (t) s.speculate(t);
      return void res.json({ ok: true });
    }
    if (!text) return void res.status(400).json({ error: 'empty question' });
    if (s.data.status !== 'active') return void res.status(409).json({ error: 'session has ended' });
    s.data.voiceFlow = 'prerecall';
    const ledgers: Promise<void>[] = [];
    const patientIndexes: (number | null)[] = [];
    for (const p of Array.isArray(b.patients) ? b.patients : []) {
      const pt = String(p?.text ?? '').trim();
      if (!pt) {
        patientIndexes.push(null);
        continue;
      }
      const { turn, ledger } = s.recordVoicePatient(pt, { latencyMs: typeof p.latencyMs === 'number' ? p.latencyMs : undefined, interrupted: !!p.interrupted });
      patientIndexes.push(turn.index);
      ledgers.push(ledger);
    }
    const dv = b.delivery;
    const delivery = dv && typeof dv === 'object' ? { speechMs: Number(dv.speechMs), gapMs: dv.gapMs == null ? undefined : Number(dv.gapMs) } : undefined;
    try {
      // A slow gate must not hold the answer up: past the deadline this answer uses recall instead.
      const prep = await s.prepareVoiceTurn(text, { interruption: !!b.interruption, delivery, deadlineMs: PREP_DEADLINE_MS });
      if ('fallback' in prep) {
        res.json({ fallback: true, instructions: s.instructions('voice'), patientIndexes });
        void afterResponse(Promise.all([prep.turn, ...ledgers]).then(() => persist(s)).catch((e) => console.error('voice prepare (late gate):', e)));
        return;
      }
      const turn = prep.turn;
      await persist(s);
      res.json({
        note: prep.note,
        toolChoice: prep.toolChoice,
        instructions: s.instructions('voice'),
        index: turn.index,
        patientIndexes,
        trust: turn.trustAfter,
        emotion: turn.emotion,
        avatarCue: EMOTION_CUES[turn.emotion],
        delivery: turn.delivery ?? null,
        gateMs: prep.gateMs,
        reused: prep.reused,
        decisions: prep.plan.decisions.map((d) => `${d.factId}:${d.outcome}`),
        volunteered: prep.plan.volunteered.map((v) => v.factId),
      });
    } catch (e) {
      res.status(500).json({ error: (e as Error).message });
    }
    if (ledgers.length) void afterResponse(Promise.all(ledgers).then(() => persist(s)));
  });

  router.post('/sessions/:id/voice/student', async (req, res) => {
    const s = await need(req, res);
    if (!s) return;
    const text = String(req.body?.text ?? '').trim();
    if (!text) return void res.json({ instructions: s.instructions('voice') });
    const dv = req.body?.delivery;
    const delivery = dv && typeof dv === 'object' ? { speechMs: Number(dv.speechMs), gapMs: dv.gapMs == null ? undefined : Number(dv.gapMs) } : undefined;
    const turn = await s.voiceStudent(text, { interruption: !!req.body?.interruption, delivery });
    await persist(s);
    res.json({ instructions: s.instructions('voice'), index: turn.index, trust: turn.trustAfter, emotion: turn.emotion, deltas: turn.deltas, avatarCue: EMOTION_CUES[turn.emotion], delivery: turn.delivery ?? null, paceNote: s.paceRemark() });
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
      const example = reg.cases.get('frank') ?? reg.cases.get(DEFAULT_PRESET_ID) ?? [...reg.cases.values()][0]!;
      const out = await draftCase(realLLM, brief, example);
      await charge(out.usage?.costUsd ?? 0);
      res.json({ case: out.case, problems: out.problems, costUsd: out.usage?.costUsd ?? 0 });
    } catch (e) {
      res.status(502).json({ error: (e as Error).message });
    }
  });

  /**
   * "Practise my weak spots" (Duolingo-style): a new patient whose story hinges on the learner's weakest areas.
   * The browser sends only area names (no transcripts); the case creator drafts, validates and saves the patient.
   */
  router.post('/casegen/weakspots', async (req, res) => {
    if (realLLM.kind === 'mock') return void res.status(400).json({ error: 'Making a new patient needs the API key in .env.' });
    const focus = (Array.isArray(req.body?.focus) ? req.body.focus : []).map(String).filter((k: string) => k in WEAK_SPOT_BRIEFS).slice(0, 3) as string[];
    if (!focus.length) return void res.status(400).json({ error: 'No weak spots yet: finish an interview first.' });
    await refreshRegistry();
    const taken = [...reg.cases.values()].map((c) => c.title);
    const brief = [
      'Write a new patient for a medical student who wants to practise their weakest areas of history-taking:',
      ...focus.map((k) => `- ${WEAK_SPOT_BRIEFS[k]}`),
      'Pick a common presentation in general practice or the emergency department that a medical student must know, with one safety-critical red flag.',
      `It must be clearly different from these existing patients: ${taken.join('; ')}.`,
      'Make the patient a believable adult with a life of their own. Use a German first and last name.',
    ].join('\n');
    try {
      const example = reg.cases.get('frank') ?? reg.cases.get(DEFAULT_PRESET_ID) ?? [...reg.cases.values()][0]!;
      const out = await draftCase(realLLM, brief, example);
      await charge(out.usage?.costUsd ?? 0);
      const id = `${out.case.id.slice(0, 30)}-${randomUUID().slice(0, 4)}`;
      const c = { ...out.case, id, focus, reviewed: false, reviewNotes: `Made for practice of: ${focus.join(', ')}. Drafted automatically; needs review by a clinician.` };
      await store.putCase(c);
      await refreshRegistry();
      if (!reg.cases.has(id)) return void res.status(502).json({ error: 'The new patient did not validate. Try again.' });
      res.json({ id, presetId: id, name: c.profile.name, age: c.profile.age, title: c.title, persona: c.nativePersona, focus, problems: out.problems, costUsd: out.usage?.costUsd ?? 0 });
    } catch (e) {
      res.status(502).json({ error: (e as Error).message });
    }
  });

  // ---------------------------------------------------------------- leaderboard (opt-in nickname, weekly XP)

  const weekOf = (t = Date.now()) => {
    const d = new Date(t);
    const shift = (d.getUTCDay() + 6) % 7;
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - shift)).toISOString().slice(0, 10);
  };
  router.get('/leaderboard', async (req, res) => {
    const me = String(req.query.clientId ?? '');
    const rows = (await store.leaderboard(weekOf()).catch(() => []))
      .sort((a, b) => b.weekXp - a.weekXp || a.updatedAt - b.updatedAt)
      .slice(0, 50)
      .map((e, i) => ({ rank: i + 1, nickname: e.nickname, weekXp: e.weekXp, level: e.level, streak: e.streak, you: e.clientId === me }));
    res.json({ week: weekOf(), rows });
  });
  router.post('/leaderboard', async (req, res) => {
    const b = req.body ?? {};
    const clientId = String(b.clientId ?? '').slice(0, 64);
    const nickname = String(b.nickname ?? '').replace(/[^\p{L}\p{N} _.-]/gu, '').trim().slice(0, 20);
    if (!clientId || nickname.length < 2) return void res.status(400).json({ error: 'Choose a nickname of at least two letters.' });
    const num = (v: unknown, max: number) => Math.max(0, Math.min(max, Math.round(Number(v) || 0)));
    await store.putLeader(weekOf(), { clientId, nickname, weekXp: num(b.weekXp, 20_000), level: num(b.level, 100), streak: num(b.streak, 400), updatedAt: Date.now() });
    res.json({ ok: true });
  });
  router.delete('/leaderboard', async (req, res) => {
    const clientId = String(req.body?.clientId ?? '').slice(0, 64);
    if (clientId) await store.removeLeader(weekOf(), clientId);
    res.json({ ok: true });
  });

  router.post('/cases/validate', (req, res) => {
    res.json(validateCaseJson(req.body?.case));
  });

  router.post('/cases', async (req, res) => {
    const v = validateCaseJson(req.body?.case);
    if (!v.case) return void res.status(400).json({ error: 'The case does not match the schema.', problems: v.problems });
    const c = { ...v.case, reviewed: false };
    if (!/^[a-z0-9-]+$/.test(c.id)) return void res.status(400).json({ error: 'id must be lower-case letters, digits and dashes' });
    if (['margot', 'daniel', 'lena', 'frank', 'sabine', 'personas'].includes(c.id)) return void res.status(400).json({ error: 'That id belongs to a built-in case; choose another id.' });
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

  // ---------------------------------------------------------------- peer roleplay (see rooms.ts)

  await mountRoleplay(router, { reg: () => reg, refreshRegistry, realLLM, mockLLM, apiKey, charge, overCap, limited });

  // ---------------------------------------------------------------- proof page

  router.get('/proof', (_req, res) => {
    const file = path.join(RESULTS_DIR, 'summary.json');
    if (!existsSync(file)) return void res.json({ runs: [] });
    res.json(JSON.parse(readFileSync(file, 'utf8')));
  });

  return {
    router,
    llmInfo: () => `${realLLM.kind} (${realLLM.model})`,
    realtimeInfo: () =>
      (apiKey ? `${defaultRealtime} (ephemeral keys from /v1/realtime/client_secrets)` : 'off (no OPENAI_API_KEY)') +
      (apiKey && anamKey ? `; patient face: Anam ${anamModel}, audio passthrough` : '; patient face: off (no ANAM_API_KEY)'),
  };
}
