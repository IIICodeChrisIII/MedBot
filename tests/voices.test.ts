import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { DEFAULT_PRESET_ID, PRESETS, defaultPresetId, loadRegistry, newSession, presetsFor } from '../src/engine/registry';
import { CaseSchema, SPECIALTIES, SPECIALTY_LABELS } from '../src/engine/schema';
import { MockProvider } from '../src/engine/llm';
import { AVATARS, avatarFor } from '../src/server/avatar';
import { CASE_VOICES, PATIENT_VOICES, REALTIME_VOICES, pickVoice, turnDetection, voiceFor } from '../src/server/realtime';
import { pttWanted, setPttWanted } from '../src/web/voice';

const reg = loadRegistry();

describe('patient voices', () => {
  it('gives every patient a fitting supported voice that stays consistent across persona swaps', () => {
    const supported = new Set<string>(REALTIME_VOICES);
    for (const [caseId, voice] of Object.entries(CASE_VOICES)) {
      expect(supported.has(voice), `CASE_VOICES.${caseId} (${voice}) must be supported`).toBe(true);
    }
    for (const p of presetsFor(reg)) {
      const c = reg.cases.get(p.caseId)!;
      const s = newSession(reg, { id: `v-${p.id}`, caseId: p.caseId, personaId: p.personaId, llm: new MockProvider(), mode: 'voice' });
      const expected = CASE_VOICES[c.id] ?? (c.profile.sex === 'male' ? PATIENT_VOICES.male : PATIENT_VOICES.female);
      expect(voiceFor(s)).toBe(expected);
      expect(pickVoice(c.profile.sex, c.id)).toBe(expected);
    }
    // Persona swaps keep the patient's own human voice.
    for (const caseId of ['daniel', 'lena', 'margot', 'frank']) {
      const voices = new Set(
        ['downplayer', 'storyteller', 'worrier', 'stoic'].map((personaId) =>
          voiceFor(newSession(reg, { id: `${caseId}-${personaId}`, caseId, personaId, llm: new MockProvider(), mode: 'voice' })),
        ),
      );
      expect(voices).toEqual(new Set([CASE_VOICES[caseId]]));
    }
    // Generated / unknown cases fall back by sex to marin / cedar.
    expect(pickVoice('female')).toBe('marin');
    expect(pickVoice('male')).toBe('cedar');
    expect(pickVoice('female', 'custom-case')).toBe('marin');
    expect(pickVoice('male', 'custom-case')).toBe('cedar');
  });
});

describe('medical areas, default preset, and avatars', () => {
  it('defines all medical areas and defaults missing specialty to general_medicine', () => {
    expect(SPECIALTIES).toEqual(['neuroscience', 'dementia', 'cardiology', 'general_medicine']);
    expect(SPECIALTY_LABELS).toEqual({
      neuroscience: 'Neuroscience',
      dementia: 'Memory & Dementia',
      cardiology: 'Cardiology',
      general_medicine: 'General Medicine',
    });
    const rawFrank = JSON.parse(JSON.stringify(reg.cases.get('frank')!));
    delete rawFrank.specialty;
    expect(CaseSchema.parse(rawFrank).specialty).toBe('general_medicine');
    expect(reg.cases.get('lena')!.specialty).toBe('neuroscience');
    expect(reg.cases.get('margot')!.specialty).toBe('dementia');
    expect(reg.cases.get('daniel')!.specialty).toBe('neuroscience');
    expect(reg.cases.get('frank')!.specialty).toBe('cardiology');
    expect(reg.cases.get('sabine')!.specialty).toBe('cardiology');
  });

  it('orders daniel first as default preset, then lena, includes margot, and attaches specialty metadata', () => {
    expect(DEFAULT_PRESET_ID).toBe('daniel');
    expect(PRESETS[0].id).toBe('daniel');
    expect(PRESETS[1].id).toBe('lena');
    expect(PRESETS.some((p) => (p.id as string) === 'lukas')).toBe(false);
    const presets = presetsFor(reg);
    for (const p of presets) {
      expect(SPECIALTIES).toContain(p.specialty);
      expect(p.specialtyLabel).toBe(SPECIALTY_LABELS[p.specialty]);
    }
    expect(presets[0]!.id).toBe('daniel');
    expect(presets[0]!.specialty).toBe('neuroscience');
    expect(presets[0]!.specialtyLabel).toBe('Neuroscience');
    expect(defaultPresetId(reg)).toBe('daniel');

    const margot = presets.find((p) => p.id === 'margot');
    expect(margot).toBeDefined();
    expect(margot!.specialty).toBe('dementia');
    expect(margot!.specialtyLabel).toBe('Memory & Dementia');

    // Graceful fallback when daniel is absent from a subset registry.
    const subset = { ...reg, cases: new Map([...reg.cases].filter(([id]) => id !== 'daniel')) };
    expect(defaultPresetId(subset)).toBe(presetsFor(subset)[0]!.id);
  });

  it('maps margot to Marie, lena to Julia, and gives daniel a distinct avatar', () => {
    expect(avatarFor('margot', 'female', 74)).toBe('f1135251-ff04-47c8-b4de-01dd2320513b');
    expect(avatarFor('lena', 'female', 34)).toBe(AVATARS.cases.lena);
    expect(avatarFor('daniel', 'male', 41)).toBe(AVATARS.cases.daniel);
    expect(avatarFor('daniel', 'male', 41)).not.toBe(AVATARS.cases.lena);
    expect(new Set(Object.values(AVATARS.cases)).size).toBe(Object.keys(AVATARS.cases).length);
  });
});

describe('API presets, specialties, and default session', () => {
  let srv: Server;
  let base = '';

  beforeAll(async () => {
    process.env.FRANK_MOCK = '1';
    process.env.VERCEL = '1';
    delete process.env.OPENAI_API_KEY;
    delete process.env.ANAM_API_KEY;
    delete process.env.APP_ACCESS_CODE;
    delete process.env.KV_REST_API_URL;
    delete process.env.UPSTASH_REDIS_REST_URL;
    const { createApi } = await import('../src/server/api');
    const app = express();
    app.use(express.json());
    app.use('/api', (await createApi()).router);
    srv = app.listen(0);
    base = `http://localhost:${(srv.address() as AddressInfo).port}`;
  });
  afterAll(() => srv?.close());

  it('serves specialties on /api/config, specialty + patient voice on /api/presets, and defaults /api/sessions to daniel', async () => {
    const cfg = await (await fetch(`${base}/api/config`)).json();
    expect(cfg.defaultPresetId).toBe('daniel');
    expect(cfg.specialties).toEqual(SPECIALTIES.map((id) => ({ id, label: SPECIALTY_LABELS[id] })));

    const presets = await (await fetch(`${base}/api/presets`)).json();
    expect(presets[0]).toMatchObject({ id: 'daniel', specialty: 'neuroscience', specialtyLabel: 'Neuroscience', voice: CASE_VOICES.daniel });
    expect(presets[1]).toMatchObject({ id: 'lena', specialty: 'neuroscience', specialtyLabel: 'Neuroscience', voice: CASE_VOICES.lena });
    expect(presets.find((p: { id: string }) => p.id === 'margot')).toMatchObject({ specialty: 'dementia', specialtyLabel: 'Memory & Dementia', voice: CASE_VOICES.margot });
    expect(presets.some((p: { id: string }) => p.id === 'lukas')).toBe(false);
    expect(presets.find((p: { id: string }) => p.id === 'frank')).toMatchObject({ specialty: 'cardiology', specialtyLabel: 'Cardiology', voice: CASE_VOICES.frank });
    expect(presets.find((p: { id: string }) => p.id === 'frank-worrier')).toMatchObject({ voice: CASE_VOICES.frank });

    const started = await (
      await fetch(`${base}/api/sessions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'text', mock: true }) })
    ).json();
    expect(started.id).toContain('-daniel-');
    expect(started.snapshot.patientName).toContain('Daniel');
  });
});

describe('how the voice patient sounds', () => {
  const frank = () => newSession(reg, { id: 'cues', caseId: 'frank', llm: new MockProvider(), mode: 'voice' });

  it('voice instructions carry the delivery cues; text instructions do not', () => {
    const s = frank();
    const v = s.instructions('voice');
    expect(v).toContain('HOW YOU SOUND');
    expect(v).toMatch(/Never say stage directions out loud: no "sigh"/);
    expect(v).toMatch(/Hesitate a little before .*drinking/);
    expect(v).toMatch(/softer and slower/);
    expect(s.instructions('text')).not.toContain('HOW YOU SOUND');
  });

  it('never acts out a symptom before the student has heard about it', () => {
    const s = frank();
    expect(s.instructions('voice')).toContain('the student has not heard about any yet');
    s.data.levels.breathing = 1;
    const v = s.instructions('voice');
    expect(v).toMatch(/So far they know about: [^.]*breathing/);
  });
});

describe('push-to-talk default', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('defaults server turn detection to push-to-talk unless hands-free is requested', () => {
    expect(turnDetection({})).toBeNull();
    expect(turnDetection({ pushToTalk: true })).toBeNull();
    expect(turnDetection({ pushToTalk: false })).toMatchObject({ type: 'semantic_vad', eagerness: 'low' });
  });

  it('defaults browser preference to push-to-talk and persists explicit changes', () => {
    const store = new Map<string, string>([['frank.ptt', '0']]);
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
    });
    expect(pttWanted()).toBe(true);
    setPttWanted(false);
    expect(pttWanted()).toBe(false);
    setPttWanted(true);
    expect(pttWanted()).toBe(true);
  });
});
