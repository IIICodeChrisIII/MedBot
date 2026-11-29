/**
 * Each patient's colours: the soft gradient sphere on the picker (four colours) and the ElevenLabs Orb in the
 * interview (its two mid tones). Kept apart from orb.tsx so pages can use them without loading three.js.
 */
export interface Palette {
  /** Four blob colours for the picker sphere, brightest last. */
  blobs: [string, string, string, string];
  /** The ElevenLabs Orb's two colours (dark, light). */
  orb: [string, string];
}

const PALETTES: Record<string, Palette> = {
  // Daniel, the stoic: cool steel blues
  daniel: { blobs: ['#2f4f86', '#6f93cf', '#a9c3ec', '#eef3fb'], orb: ['#CADCFC', '#A0B9D1'] },
  // Lena, the worrier: lilac, pink and sky
  lena: { blobs: ['#8b5cf6', '#f0a6dc', '#8fc5f5', '#fbe3f3'], orb: ['#D9C6F7', '#B79BE0'] },
  // Margot, the storyteller: warm cream and peach with a touch of mint
  margot: { blobs: ['#f4b48a', '#fbd7b4', '#cfe6d8', '#fff8ec'], orb: ['#F6E7D8', '#E0CFC2'] },
  // Frank, the baker who plays it down: oven orange
  frank: { blobs: ['#b8360f', '#f2662b', '#ffab73', '#ffe2c8'], orb: ['#F8B68E', '#E8743F'] },
  // Sabine, anxious: pale mint and grey
  sabine: { blobs: ['#8fae9f', '#b9d1c4', '#e3ebe6', '#ffffff'], orb: ['#D6EFE4', '#9DC8B3'] },
};
const FALLBACK: Palette = { blobs: ['#6b7280', '#9ca3af', '#d1d5db', '#f9fafb'], orb: ['#E5E7EB', '#9CA3AF'] };

export function palette(caseId?: string | null): Palette {
  return (caseId && PALETTES[caseId]) || FALLBACK;
}
export function orbColors(caseId?: string | null): [string, string] {
  return palette(caseId).orb;
}
export function orbSeed(caseId?: string | null): number {
  let h = 7;
  for (const c of caseId ?? '') h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h;
}
