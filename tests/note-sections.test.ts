import { describe, expect, it } from 'vitest';
import { notAsked, parseNote } from '../src/web/note-sections';

describe('parseNote (report step 3)', () => {
  it('splits the tutor draft: headings on their own lines', () => {
    const p = parseNote('PC\nSevere headache since this afternoon.\nHPC\nThunderclap onset.\nCurrently 9/10.\nPMH\nNot asked.\nDH\nNot asked.')!;
    expect(p.sections.map((s) => s.head)).toEqual(['PC', 'HPC', 'PMH', 'DH']);
    expect(p.sections[1]!.body).toBe('Thunderclap onset.\nCurrently 9/10.');
    expect(p.sections.filter((s) => notAsked(s.body)).map((s) => s.head)).toEqual(['PMH', 'DH']);
  });

  it('splits the rule note: summary first, "Head: text" lines, a closing safety line', () => {
    const p = parseNote('41-year-old man with a headache.\nPC: Headache.\nHPC: Sudden.\nAllergies: Not asked.\nO/E: BP 150/90\nNote: 2 safety questions were not asked.')!;
    expect(p.intro).toBe('41-year-old man with a headache.');
    expect(p.sections.map((s) => s.head)).toEqual(['PC', 'HPC', 'Allergies', 'O/E']);
    expect(p.outro).toBe('2 safety questions were not asked.');
  });

  it('accepts markdown headings and ignores words that only start like one', () => {
    const p = parseNote('**PC:** Chest pain.\n**HPC**: Two days.\nPCR was negative.\n## SH\nBaker.')!;
    expect(p.sections.map((s) => s.head)).toEqual(['PC', 'HPC', 'SH']);
    expect(p.sections[1]!.body).toBe('Two days.\nPCR was negative.');
  });

  it('gives up on text that is not a sectioned note', () => {
    expect(parseNote('Patient reports a headache.')).toBeNull();
  });
});
