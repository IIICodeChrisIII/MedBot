/** Orb colours and seeds per patient case (kept apart from orb.tsx so pages can use them without loading three.js). */
/** Each patient has an orb colour of their own (the ElevenLabs palette, plus a few in the same soft tone). */
const ORB_COLORS: Record<string, [string, string]> = {
  daniel: ['#CADCFC', '#A0B9D1'],
  frank: ['#F6E7D8', '#E0CFC2'],
  lena: ['#E3D9F7', '#B7A6D6'],
  margot: ['#F8DCE0', '#DDA8B0'],
  sabine: ['#D6EFE4', '#9DC8B3'],
};
export function orbColors(caseId?: string | null): [string, string] {
  return (caseId && ORB_COLORS[caseId]) || ['#E5E7EB', '#9CA3AF'];
}
export function orbSeed(caseId?: string | null): number {
  let h = 7;
  for (const c of caseId ?? '') h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h;
}
