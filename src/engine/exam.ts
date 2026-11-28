import type { Case, ExamItem } from './schema';
import { normalize, hasPhrase } from './text';

/**
 * Examination on request. A student turn that asks to examine ("May I listen to your chest?", "Can I take your
 * blood pressure?") returns findings cards from the case file. Deterministic: the patient never invents results.
 */

const INTENT =
  /\b(examine|examination|exam|listen to|listen in|auscultat\w*|stethoscope|take your (blood pressure|pulse|temperature)|check your (pulse|blood pressure|oxygen|heart|lungs|ankles|legs|feet|weight|neck|eyes|pupils|reflexes|strength)|test your (strength|reflexes|sensation|coordination)|measure your|look at your|look in your|have a look at your|feel your|shine a light|do an? (ecg|ekg|heart tracing|electrocardiogram)|(an|the) (ecg|ekg)|weigh you|put (this|a) (cuff|clip)|oxygen level|saturation|sats)\b/;

export function examRequests(c: Case, text: string): ExamItem[] {
  if (!c.examination.length) return [];
  const n = normalize(text);
  if (!INTENT.test(n)) return [];
  const hits = c.examination.filter((e) => e.triggers.some((t) => hasPhrase(n, t)));
  // "May I examine you?" without naming anything: the basic observations.
  if (hits.length === 0 && /\b(examine you|examination)\b/.test(n)) return c.examination.filter((e) => ['observations', 'bp', 'pulse'].includes(e.id));
  return hits;
}
