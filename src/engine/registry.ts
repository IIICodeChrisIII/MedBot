import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { CaseSchema, PersonaSchema, SPECIALTY_LABELS, lintCase, type Case, type Persona, type Specialty } from './schema';
import { Session, type Mode } from './session';
import type { LLM } from './llm';
import type { Station } from './station';

/** Node-only: loads cases and personas from /cases. (The web app gets them through the API.) */

/** Project root: the nearest folder above this file (or the working directory) that holds cases/personas.json. */
function findRoot(): string {
  const starts = [path.dirname(fileURLToPath(import.meta.url)), process.cwd()];
  for (const start of starts) {
    let dir = start;
    for (let i = 0; i < 6; i++) {
      if (existsSync(path.join(dir, 'cases', 'personas.json'))) return dir;
      const up = path.dirname(dir);
      if (up === dir) break;
      dir = up;
    }
  }
  return process.cwd();
}
export const ROOT = findRoot();
export const CASES_DIR = path.join(ROOT, 'cases');

export interface Registry {
  cases: Map<string, Case>;
  personas: Map<string, Persona>;
  problems: string[];
}

/** extra: cases stored elsewhere (e.g. made with the case creator on the hosted version). */
export function loadRegistry(dir = CASES_DIR, extra: unknown[] = []): Registry {
  const personasRaw = JSON.parse(readFileSync(path.join(dir, 'personas.json'), 'utf8'));
  const personas = new Map<string, Persona>();
  for (const p of personasRaw) {
    const parsed = PersonaSchema.parse(p);
    personas.set(parsed.id, parsed);
  }
  const cases = new Map<string, Case>();
  const problems: string[] = [];
  const sources: [string, unknown][] = readdirSync(dir)
    .filter((f) => f.endsWith('.json') && f !== 'personas.json' && !f.startsWith('_'))
    .map((f) => [f, JSON.parse(readFileSync(path.join(dir, f), 'utf8'))]);
  for (const x of extra) sources.push([`stored:${(x as { id?: string }).id ?? '?'}`, x]);
  for (const [file, raw] of sources) {
    const res = CaseSchema.safeParse(raw);
    if (!res.success) {
      problems.push(`${file}: ${res.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
      continue;
    }
    for (const p of lintCase(res.data)) problems.push(`${file}: ${p}`);
    if (!personas.has(res.data.nativePersona)) problems.push(`${file}: unknown nativePersona ${res.data.nativePersona}`);
    cases.set(res.data.id, res.data);
  }
  return { cases, personas, problems };
}

/** Preferred default patient preset id (falls back to the first loaded preset if absent). */
export const DEFAULT_PRESET_ID = 'lukas';

/** The patients offered in the picker: case + persona pairs. */
export const PRESETS = [
  { id: 'lukas', caseId: 'lukas', personaId: 'downplayer', label: 'Lukas', blurb: '38, lighting designer. Blurry, washed-out vision in his right eye since last week. Blames screen time and plays it down.' },
  { id: 'margot', caseId: 'margot', personaId: 'storyteller', label: 'Margot', blurb: '74, retired teacher. Her son insisted on a memory check-up. Warm and chatty, quietly guarded.' },
  { id: 'daniel', caseId: 'daniel', personaId: 'stoic', label: 'Daniel', blurb: '41, engineer. A headache that started at the gym. Calm and precise, so the danger hides behind the calm.' },
  { id: 'lena', caseId: 'lena', personaId: 'worrier', label: 'Lena', blurb: '34, teacher, mum of two. A sudden, explosive headache on moving day. Frightened and full of questions: same illness as Daniel, opposite personality.' },
  { id: 'frank', caseId: 'frank', personaId: 'downplayer', label: 'Frank', blurb: '61, baker. Chest pressure on the cellar stairs. Plays everything down.' },
  { id: 'sabine', caseId: 'sabine', personaId: 'worrier', label: 'Sabine', blurb: '57, tax accountant. Tight chest on the stairs. Has googled everything.' },
  { id: 'frank-storyteller', caseId: 'frank', personaId: 'storyteller', label: 'Frank, the storyteller', blurb: 'Same case as Frank, different dials: chatty, wanders off, trusts easily.' },
  { id: 'frank-worrier', caseId: 'frank', personaId: 'worrier', label: 'Frank, the worrier', blurb: 'Same case as Frank with the worrier dials.' },
] as const;

export interface PresetInfo {
  id: string;
  caseId: string;
  personaId: string;
  label: string;
  blurb: string;
  specialty: Specialty;
  specialtyLabel: string;
}

/** Built-in presets plus one per extra case (e.g. drafted with the case creator), with its native persona. */
export function presetsFor(reg: Registry): PresetInfo[] {
  const out: PresetInfo[] = [];
  for (const p of PRESETS) {
    const c = reg.cases.get(p.caseId);
    if (!c) continue;
    out.push({ ...p, specialty: c.specialty, specialtyLabel: SPECIALTY_LABELS[c.specialty] });
  }
  for (const c of reg.cases.values()) {
    if (out.some((p) => p.caseId === c.id)) continue;
    out.push({
      id: c.id,
      caseId: c.id,
      personaId: c.nativePersona,
      label: c.profile.name.split(' ')[0]!,
      blurb: c.title,
      specialty: c.specialty,
      specialtyLabel: SPECIALTY_LABELS[c.specialty],
    });
  }
  return out;
}

/** Default preset id for the loaded registry, falling back gracefully to the first preset if absent. */
export function defaultPresetId(reg: Registry): string {
  const presets = presetsFor(reg);
  return presets.find((p) => p.id === DEFAULT_PRESET_ID)?.id ?? presets[0]?.id ?? DEFAULT_PRESET_ID;
}

export function newSession(reg: Registry, opts: { id: string; caseId: string; personaId?: string; llm: LLM; mode: Mode; realtimeModel?: string; clock?: () => number; station?: Station }): Session {
  const c = reg.cases.get(opts.caseId);
  if (!c) throw new Error(`unknown case ${opts.caseId}`);
  const personaId = opts.personaId ?? c.nativePersona;
  const persona = reg.personas.get(personaId);
  if (!persona) throw new Error(`unknown persona ${personaId}`);
  return new Session({ id: opts.id, case: c, persona, nativePersona: reg.personas.get(c.nativePersona), llm: opts.llm, mode: opts.mode, realtimeModel: opts.realtimeModel, clock: opts.clock, station: opts.station });
}
