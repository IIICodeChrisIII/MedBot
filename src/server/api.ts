import { Router, type Request, type Response } from 'express';
import { EventEmitter } from 'node:events';
import { mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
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

const SESSIONS_DIR = path.join(ROOT, 'sessions');
const RESULTS_DIR = path.join(ROOT, 'harness', 'results');
mkdirSync(SESSIONS_DIR, { recursive: true });

export async function createApi() {
  const router = Router();
  let reg: Registry = loadRegistry();
  const realLLM: LLM = await providerFromEnv(process.env);
  const mockLLM = new MockProvider();
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  const defaultRealtime = process.env.OPENAI_REALTIME_MODEL?.trim() || 'gpt-realtime-2.1';
  const sessions = new Map<string, Session>();
  const reports = new Map<string, Report>();
  const bus = new EventEmitter();
  bus.setMaxListeners(100);
  let activeId: string | null = null;

  const saveTimers = new Map<string, NodeJS.Timeout>();
  function scheduleSave(s: Session) {
    if (saveTimers.has(s.data.id)) return;
    saveTimers.set(
      s.data.id,
      setTimeout(() => {
        saveTimers.delete(s.data.id);
        try {
          writeFileSync(path.join(SESSIONS_DIR, `${s.data.id}.json`), JSON.stringify(s.toJSON(), null, 1));
        } catch (e) {
          console.error('save failed', e);
        }
      }, 400),
    );
  }

  function setActive(id: string | null) {
    activeId = id;
    bus.emit('active', id);
  }

  function get(req: Request, res: Response): Session | null {
    const s = sessions.get(String(req.params.id));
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

  /** Restore a saved session (for replay or after a server restart). */
  function restore(id: string): Session | null {
    const file = path.join(SESSIONS_DIR, `${id}.json`);
    if (!existsSync(file)) return null;
    const data = JSON.parse(readFileSync(file, 'utf8')) as SessionData;
    const c = reg.cases.get(data.caseId);
    const p = reg.personas.get(data.personaId);
    if (!c || !p) return null;
    data.recalls ??= [];
    data.lockedAsks ??= [];
    const s = new Session({ id: data.id, case: c, persona: p, nativePersona: reg.personas.get(c.nativePersona), llm: data.provider.kind === 'mock' ? mockLLM : realLLM, mode: data.mode }, data);
    s.onChange(() => scheduleSave(s));
    sessions.set(id, s);
    return s;
  }

  // ---------------------------------------------------------------- config

  router.get('/config', (_req, res) => {
    res.json({
      provider: { kind: realLLM.kind, model: realLLM.model },
      realtime: { available: !!apiKey, defaultModel: defaultRealtime, models: REALTIME_MODELS },
      promptVersion: PROMPT_VERSION,
      activeId,
      problems: reg.problems,
    });
  });

  router.get('/presets', (_req, res) => {
    reg = loadRegistry();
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

  router.post('/sessions', (req, res) => {
    reg = loadRegistry();
    const body = req.body ?? {};
    const preset = presetsFor(reg).find((p) => p.id === body.presetId);
    const caseId = body.caseId ?? preset?.caseId ?? 'frank';
    const personaId = body.personaId ?? preset?.personaId;
    const mode = body.mode === 'voice' ? 'voice' : 'text';
    const llm = body.mock || realLLM.kind === 'mock' ? mockLLM : realLLM;
    const realtimeModel = REALTIME_MODELS.includes(body.realtimeModel) ? body.realtimeModel : defaultRealtime;
    const id = `${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}-${caseId}-${randomUUID().slice(0, 4)}`;
    try {
      const s = newSession(reg, { id, caseId, personaId, llm, mode, realtimeModel: mode === 'voice' ? realtimeModel : undefined });
      s.onChange(() => scheduleSave(s));
      sessions.set(id, s);
      scheduleSave(s);
      setActive(id);
      res.json({ id, ...view(s) });
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  router.get('/sessions', (_req, res) => {
    const files = readdirSync(SESSIONS_DIR)
      .filter((f) => f.endsWith('.json'))
      .map((f) => ({ f, m: statSync(path.join(SESSIONS_DIR, f)).mtimeMs }))
      .sort((a, b) => b.m - a.m)
      .slice(0, 30);
    const list = files.map(({ f }) => {
      try {
        const d = JSON.parse(readFileSync(path.join(SESSIONS_DIR, f), 'utf8')) as SessionData;
        return { id: d.id, caseId: d.caseId, personaId: d.personaId, mode: d.mode, status: d.status, studentTurns: d.studentTurns, startedAt: d.startedAt };
      } catch {
        return null;
      }
    });
    res.json(list.filter(Boolean));
  });

  router.get('/sessions/:id', (req, res) => {
    const s = sessions.get(req.params.id) ?? restore(req.params.id);
    if (!s) return void res.status(404).json({ error: 'unknown session' });
    res.json(view(s));
  });

  router.get('/sessions/:id/full', (req, res) => {
    const s = sessions.get(req.params.id) ?? restore(req.params.id);
    if (!s) return void res.status(404).json({ error: 'unknown session' });
    res.json({ data: s.toJSON(), snapshot: s.snapshot(), case: s.case, persona: s.persona });
  });

  router.post('/sessions/:id/student', async (req, res) => {
    const s = get(req, res);
    if (!s) return;
    const text = String(req.body?.text ?? '').trim().slice(0, 1000);
    if (!text) return void res.status(400).json({ error: 'empty' });
    try {
      const { student, patient } = await s.studentTurn(text, { interruption: !!req.body?.interruption });
      res.json({ student: { text: student.text, deltas: student.deltas, trustAfter: student.trustAfter, emotion: student.emotion }, patient: { text: patient.text, latencyMs: patient.latencyMs, source: patient.source }, ...view(s) });
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  /** Continue an old session where it stopped (optionally switching between text and voice). */
  router.post('/sessions/:id/resume', (req, res) => {
    const s = sessions.get(req.params.id) ?? restore(req.params.id);
    if (!s) return void res.status(404).json({ error: 'unknown session' });
    const mode = req.body?.mode === 'voice' || req.body?.mode === 'text' ? req.body.mode : s.data.mode;
    if (mode === 'voice' && !apiKey) return void res.status(400).json({ error: 'Voice needs the API key.' });
    s.data.mode = mode;
    if (mode === 'voice' && !s.data.provider.realtimeModel) s.data.provider.realtimeModel = REALTIME_MODELS.includes(req.body?.realtimeModel) ? req.body.realtimeModel : defaultRealtime;
    s.resume();
    scheduleSave(s);
    setActive(s.data.id);
    res.json({ id: s.data.id, ...view(s) });
  });

  router.post('/sessions/:id/end', async (req, res) => {
    const s = get(req, res);
    if (!s) return;
    s.end();
    scheduleSave(s);
    res.json({ ok: true });
  });

  router.get('/sessions/:id/report', async (req, res) => {
    const s = sessions.get(req.params.id) ?? restore(req.params.id);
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
    res.json({ report: rep, snapshot: s.snapshot(), truths: s.case.facts.map((f) => ({ id: f.id, truth: f.truth, category: f.category })), hiddenDiagnosis: s.case.hiddenDiagnosis });
  });

  router.get('/sessions/:id/history', (req, res) => {
    const s = sessions.get(req.params.id) ?? restore(req.params.id);
    if (!s) return void res.status(404).json({ error: 'unknown session' });
    res.setHeader('Content-Disposition', `attachment; filename="history-${s.data.id}.json"`);
    res.json(buildHistory(s.case, s.data));
  });

  router.get('/sessions/:id/export', (req, res) => {
    const s = sessions.get(req.params.id) ?? restore(req.params.id);
    if (!s) return void res.status(404).json({ error: 'unknown session' });
    res.setHeader('Content-Disposition', `attachment; filename="session-${s.data.id}.json"`);
    res.json(s.toJSON());
  });

  // ---------------------------------------------------------------- voice mode

  router.post('/realtime/token', async (req, res) => {
    const s = sessions.get(String(req.body?.sessionId));
    if (!s) return void res.status(404).json({ error: 'unknown session' });
    if (!apiKey) return void res.status(400).json({ error: 'No OPENAI_API_KEY in .env: voice mode needs the key. Use text mode.' });
    const model = s.data.provider.realtimeModel ?? defaultRealtime;
    try {
      const cfg = realtimeSessionConfig(s, model, { eagerness: req.body?.eagerness, pushToTalk: !!req.body?.pushToTalk });
      const secret = await mintClientSecret(apiKey, cfg);
      res.json({ value: secret.value, expiresAt: secret.expires_at, model, voice: voiceFor(s), session: secret.sessionConfig, tool: recallToolDefinition(s.case).name });
    } catch (e) {
      res.status(502).json({ error: (e as Error).message });
    }
  });

  router.get('/sessions/:id/instructions', (req, res) => {
    const s = get(req, res);
    if (!s) return;
    res.json({ instructions: s.instructions('voice') });
  });

  router.post('/sessions/:id/recall', (req, res) => {
    const s = get(req, res);
    if (!s) return;
    const b = req.body ?? {};
    const out = s.recall({ topic: String(b.topic ?? 'other'), specificity: String(b.specificity ?? 'general'), question: String(b.question ?? '') });
    res.json(out);
  });

  router.post('/sessions/:id/voice/student', async (req, res) => {
    const s = get(req, res);
    if (!s) return;
    const text = String(req.body?.text ?? '').trim();
    if (!text) return void res.json({ instructions: s.instructions('voice') });
    const turn = await s.voiceStudent(text, { interruption: !!req.body?.interruption });
    res.json({ instructions: s.instructions('voice'), trust: turn.trustAfter, emotion: turn.emotion, deltas: turn.deltas });
  });

  router.post('/sessions/:id/voice/patient', async (req, res) => {
    const s = get(req, res);
    if (!s) return;
    const text = String(req.body?.text ?? '').trim();
    if (!text) return void res.json({ instructions: s.instructions('voice') });
    const before = s.data.flags.length;
    await s.voicePatient(text, { latencyMs: typeof req.body?.latencyMs === 'number' ? req.body.latencyMs : undefined, interrupted: !!req.body?.interrupted });
    res.json({ instructions: s.instructions('voice'), newFlags: s.data.flags.slice(before) });
  });

  router.post('/sessions/:id/voice/usage', (req, res) => {
    const s = get(req, res);
    if (!s) return;
    s.addRealtimeUsage(s.data.provider.realtimeModel ?? defaultRealtime, req.body?.usage ?? {});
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
      current = id ? (sessions.get(id) ?? restore(id)) : null;
      if (current) off = current.onChange(queue);
      send();
    };
    attach(want === 'active' ? activeId : want);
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

  router.post('/demo/activate/:id', (req, res) => {
    const s = sessions.get(req.params.id) ?? restore(req.params.id);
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

  router.post('/cases', (req, res) => {
    const v = validateCaseJson(req.body?.case);
    if (!v.case) return void res.status(400).json({ error: 'The case does not match the schema.', problems: v.problems });
    const c = { ...v.case, reviewed: false };
    if (!/^[a-z0-9-]+$/.test(c.id)) return void res.status(400).json({ error: 'id must be lower-case letters, digits and dashes' });
    if (['frank', 'sabine', 'personas'].includes(c.id)) return void res.status(400).json({ error: 'That id belongs to a built-in case; choose another id.' });
    writeFileSync(path.join(CASES_DIR, `${c.id}.json`), JSON.stringify(c, null, 2) + '\n');
    reg = loadRegistry();
    res.json({ ok: true, id: c.id, problems: v.problems });
  });

  router.get('/cases/:id', (req, res) => {
    const c = reg.cases.get(req.params.id);
    if (!c) return void res.status(404).json({ error: 'unknown case' });
    res.json(c);
  });

  /** Quick stress test for a new case: three simulated students, ten turns each. */
  router.post('/cases/:id/quicktest', async (req, res) => {
    reg = loadRegistry();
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
