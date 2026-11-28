import type { Case, Persona } from './schema';
import { notUnderstood } from './jargon';

/** Everything the engine needs from a persona, derived deterministically from the dials. */
export interface CompiledPersona {
  id: string;
  label: string;
  startTrust: number;
  /** Added to every minTrust in the case (cases are written for their native persona). */
  trustShift: number;
  /** Trust-gated levels can unlock in the same turn as the level before them. */
  chainTrustLevels: boolean;
  /** How many volunteer facts the patient may bring up unprompted per turn. */
  volunteerPerTurn: number;
  /** Target answer length in words for a neutral mood. */
  baseWords: number;
  anxious: boolean;
  notUnderstood: string[];
  healthLiteracy: number;
  voice: Persona['voice'];
  styleRules: string[];
  lines: Persona['lines'];
}

/** Disclosure eagerness from the downplaying dial: 9 (Frank) = 0, lower = opens up faster. */
function shiftFor(p: Persona): number {
  return Math.round((p.dials.downplaying - 9) * 2);
}

export function compilePersona(p: Persona, c: Case, native: Persona | undefined): CompiledPersona {
  const d = p.dials;
  const nativeShift = native ? shiftFor(native) : 0;
  const lengthRule =
    d.talkativeness <= 3
      ? 'Answer in one or two short sentences. Often fewer than ten words. Never lists.'
      : d.talkativeness <= 6
        ? 'Answer in two to four sentences. You tend to say a bit more than you were asked.'
        : 'Answer in three to six sentences, often wrapped in a little story, then come back to the point.';
  const humourRule =
    d.humour >= 6 ? 'Use dry, gentle humour now and then (at most one small joke per answer).' : d.humour >= 3 ? 'A little humour is fine, rarely.' : 'No jokes; you are too worried for humour.';
  const literacyRule =
    d.healthLiteracy <= 4
      ? 'You know almost no medical words. Describe things the way a baker would.'
      : 'You know some medical words from the internet but often use them wrongly; you never use them to label your own condition.';
  const styleRules = [lengthRule, humourRule, literacyRule, ...p.tone];
  return {
    id: p.id,
    label: p.label,
    startTrust: Math.round(d.startingTrust * 10),
    trustShift: shiftFor(p) - nativeShift,
    chainTrustLevels: d.downplaying <= 4,
    volunteerPerTurn: d.talkativeness >= 6 ? 1 : 0,
    baseWords: 8 + d.talkativeness * 4,
    anxious: d.anxiety >= 7,
    notUnderstood: notUnderstood(d.healthLiteracy).map((j) => j.term),
    healthLiteracy: d.healthLiteracy,
    voice: p.voice,
    styleRules,
    lines: p.lines,
  };
}
