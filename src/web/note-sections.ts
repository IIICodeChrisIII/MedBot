/**
 * The clinical note split into its sections (PC, HPC, PMH, ...), so the report can show what was documented and
 * fold the sections that were never asked about into one line. Works for the rule note and the tutor's draft.
 */

/** The note's headings (rule note and tutor draft use the same ones), with names a student can read. */
export const NOTE_HEADS: Record<string, { name: string; short: string }> = {
  PC: { name: 'Presenting complaint', short: 'Complaint' },
  HPC: { name: 'History of presenting complaint', short: 'Story of the complaint' },
  PMH: { name: 'Past medical history', short: 'Past illnesses' },
  DH: { name: 'Drug history', short: 'Medication' },
  Allergies: { name: 'Allergies', short: 'Allergies' },
  SH: { name: 'Social history', short: 'Social history' },
  FH: { name: 'Family history', short: 'Family history' },
  ICE: { name: 'Ideas, concerns, expectations', short: 'Ideas & concerns' },
  'O/E': { name: 'On examination', short: 'Examination' },
};
const HEAD_RE = /^(?:#+\s*)?\**\s*(PC|HPC|PMH|DH|Allergies|SH|FH|ICE|O\/E)\s*(?::\**|\**\s*:|\**\s*$)\s*(.*)$/i;

type NoteSection = { head: string; body: string };

/** Splits the note into its sections; null when it does not look like one (then it is shown as plain text). */
export function parseNote(text: string): { intro: string; sections: NoteSection[]; outro: string } | null {
  const intro: string[] = [];
  const outro: string[] = [];
  const sections: NoteSection[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const m = HEAD_RE.exec(line);
    if (m) {
      const head = Object.keys(NOTE_HEADS).find((k) => k.toLowerCase() === m[1]!.toLowerCase())!;
      sections.push({ head, body: m[2]!.trim() });
    } else if (sections.length && /^note:/i.test(line)) outro.push(line.replace(/^note:\s*/i, ''));
    else if (sections.length) {
      const last = sections[sections.length - 1]!;
      last.body = last.body ? `${last.body}\n${line}` : line;
    } else intro.push(line);
  }
  if (sections.length < 3) return null;
  return { intro: intro.join(' '), sections, outro: outro.join(' ') };
}

export const notAsked = (body: string) => !body || /^not (asked|elicited)\.?$/i.test(body.trim());
