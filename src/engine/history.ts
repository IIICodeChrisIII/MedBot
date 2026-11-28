import type { Case, Category } from './schema';
import { CATEGORY_LABELS } from './schema';
import type { SessionData, StudentTurn } from './session';
import { PROMPT_VERSION } from './version';

/** Structured patient history from what the student actually elicited, grouped by standard headings. */

const HEADINGS: { heading: string; categories: Category[] }[] = [
  { heading: 'Presenting complaint', categories: ['presenting_complaint'] },
  {
    heading: 'History of presenting complaint',
    categories: ['site', 'onset', 'character', 'radiation', 'associated_symptoms', 'time_course', 'exacerbating_relieving', 'severity'],
  },
  { heading: 'Past medical history', categories: ['past_history'] },
  { heading: 'Drug history', categories: ['medication'] },
  { heading: 'Allergies', categories: ['allergies'] },
  { heading: 'Social history', categories: ['smoking', 'alcohol', 'social'] },
  { heading: 'Family history', categories: ['family_history'] },
  { heading: 'Ideas, concerns, expectations', categories: ['ideas', 'concerns', 'expectations'] },
];

export interface HistoryItem {
  category: string;
  factId: string;
  status: 'elicited' | 'partial' | 'not elicited';
  finding: string | null;
  patientWords: string | null;
  redFlag: boolean;
}

export interface StructuredHistory {
  schema: 'frank.history/v1';
  generatedAt: string;
  promptVersion: string;
  sessionId: string;
  patient: { name: string; age: number; sex: string; occupation: string };
  sections: { heading: string; items: HistoryItem[] }[];
  examination: { label: string; finding: string }[];
  summary: string;
  transcriptTurns: number;
}

export function buildHistory(c: Case, d: SessionData): StructuredHistory {
  const sections = HEADINGS.map((h) => ({
    heading: h.heading,
    items: c.facts
      .filter((f) => h.categories.includes(f.category))
      .map((f): HistoryItem => {
        const lvl = d.levels[f.id] ?? 0;
        const lv = lvl > 0 ? f.levels[lvl - 1]! : null;
        return {
          category: CATEGORY_LABELS[f.category],
          factId: f.id,
          status: lvl === 0 ? 'not elicited' : lvl < f.levels.length ? 'partial' : 'elicited',
          finding: lv?.clinical ?? null,
          patientWords: lv?.says ?? null,
          redFlag: f.redFlag,
        };
      }),
  }));
  const elicited = sections.flatMap((s) => s.items).filter((i) => i.status !== 'not elicited');
  const pc = sections[0]!.items.find((i) => i.finding)?.finding;
  const summary = `${c.profile.age}-year-old ${c.profile.sex === 'female' ? 'woman' : 'man'} (${c.profile.occupation.split('.')[0]!.toLowerCase()})${pc ? ` presenting with ${pc.charAt(0).toLowerCase()}${pc.slice(1).replace(/\.$/, '')}` : ''}. ${elicited.length} history items elicited.`;
  return {
    schema: 'frank.history/v1',
    generatedAt: new Date().toISOString(),
    promptVersion: PROMPT_VERSION,
    sessionId: d.id,
    patient: { name: c.profile.name, age: c.profile.age, sex: c.profile.sex, occupation: c.profile.occupation },
    sections,
    examination: [...new Map(d.turns.flatMap((t) => (t.role === 'student' ? (t.exams ?? []) : [])).map((e) => [e.id, { label: e.label, finding: e.finding }])).values()],
    summary,
    transcriptTurns: d.turns.filter((t): t is StudentTurn => t.role === 'student').length,
  };
}
