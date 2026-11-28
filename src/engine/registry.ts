import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { CaseSchema, PersonaSchema, lintCase, type Case, type Persona } from './schema';
import { Session, type Mode } from './session';
import type { LLM } from './llm';

/** Node-only: loads cases and personas from /cases. (The web app gets them through the API.) */

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const CASES_DIR = path.join(ROOT, 'cases');

export interface Registry {
  cases: Map<string, Case>;
  personas: Map<string, Persona>;
  problems: string[];
}

export function loadRegistry(dir = CASES_DIR): Registry {
  const personasRaw = JSON.parse(readFileSync(path.join(dir, 'personas.json'), 'utf8'));
  const personas = new Map<string, Persona>();
  for (const p of personasRaw) {
    const parsed = PersonaSchema.parse(p);
    personas.set(parsed.id, parsed);
  }
  const cases = new Map<string, Case>();
  const problems: string[] = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'personas.json' && !f.startsWith('_'))) {
    const raw = JSON.parse(readFileSync(path.join(dir, file), 'utf8'));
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

/** The patients offered in the picker: case + persona pairs. */
export const PRESETS = [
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
}

/** Built-in presets plus one per extra case (e.g. drafted with the case creator), with its native persona. */
export function presetsFor(reg: Registry): PresetInfo[] {
  const out: PresetInfo[] = PRESETS.filter((p) => reg.cases.has(p.caseId)).map((p) => ({ ...p }));
  for (const c of reg.cases.values()) {
    if (out.some((p) => p.caseId === c.id)) continue;
    out.push({ id: c.id, caseId: c.id, personaId: c.nativePersona, label: c.profile.name.split(' ')[0]!, blurb: c.title });
  }
  return out;
}

export function newSession(reg: Registry, opts: { id: string; caseId: string; personaId?: string; llm: LLM; mode: Mode; realtimeModel?: string; clock?: () => number }): Session {
  const c = reg.cases.get(opts.caseId);
  if (!c) throw new Error(`unknown case ${opts.caseId}`);
  const personaId = opts.personaId ?? c.nativePersona;
  const persona = reg.personas.get(personaId);
  if (!persona) throw new Error(`unknown persona ${personaId}`);
  return new Session({ id: opts.id, case: c, persona, nativePersona: reg.personas.get(c.nativePersona), llm: opts.llm, mode: opts.mode, realtimeModel: opts.realtimeModel, clock: opts.clock });
}
