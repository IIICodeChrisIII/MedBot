import { normalize, hasPhrase } from './text';

/**
 * Medical words a lay patient may not understand. difficulty 1-10: a patient understands a word when
 * difficulty <= healthLiteracy + 1. lay = what the patient would understand instead.
 */
export const JARGON: { term: string; forms: string[]; difficulty: number; lay: string }[] = [
  { term: 'dyspnoea', forms: ['dyspnoea', 'dyspnea', 'dyspnoeic', 'dyspneic'], difficulty: 8, lay: 'shortness of breath' },
  { term: 'orthopnoea', forms: ['orthopnoea', 'orthopnea'], difficulty: 9, lay: 'breathless lying flat' },
  { term: 'paroxysmal nocturnal dyspnoea', forms: ['paroxysmal nocturnal', 'pnd'], difficulty: 9, lay: 'waking up breathless at night' },
  { term: 'angina', forms: ['angina', 'anginal'], difficulty: 7, lay: 'chest pain from the heart' },
  { term: 'radiate', forms: ['radiate', 'radiates', 'radiating', 'radiation'], difficulty: 5, lay: 'spread' },
  { term: 'exertional', forms: ['exertional', 'on exertion', 'exertion'], difficulty: 6, lay: 'when you are active' },
  { term: 'myocardial infarction', forms: ['myocardial', 'infarction', 'infarct', 'mi '], difficulty: 8, lay: 'heart attack' },
  { term: 'ischaemia', forms: ['ischaemia', 'ischemia', 'ischaemic', 'ischemic'], difficulty: 8, lay: 'poor blood supply' },
  { term: 'coronary', forms: ['coronary', 'coronaries'], difficulty: 6, lay: 'heart arteries' },
  { term: 'syncope', forms: ['syncope', 'presyncope', 'syncopal'], difficulty: 8, lay: 'fainting' },
  { term: 'diaphoresis', forms: ['diaphoresis', 'diaphoretic'], difficulty: 9, lay: 'sweating' },
  { term: 'palpitations', forms: ['palpitation', 'palpitations'], difficulty: 5, lay: 'heart racing or pounding' },
  { term: 'claudication', forms: ['claudication'], difficulty: 9, lay: 'leg pain when walking' },
  { term: 'hypertension', forms: ['hypertension', 'hypertensive'], difficulty: 4, lay: 'high blood pressure' },
  { term: 'hypercholesterolaemia', forms: ['hypercholesterol', 'hyperlipid', 'dyslipid'], difficulty: 8, lay: 'high cholesterol' },
  { term: 'pack-years', forms: ['pack-year', 'pack year', 'pack-years', 'pack years'], difficulty: 7, lay: 'how much and how long you smoked' },
  { term: 'precipitating', forms: ['precipitate', 'precipitating', 'precipitant'], difficulty: 7, lay: 'brings it on' },
  { term: 'exacerbate', forms: ['exacerbate', 'exacerbates', 'exacerbating', 'exacerbation'], difficulty: 7, lay: 'makes it worse' },
  { term: 'alleviate', forms: ['alleviate', 'alleviates', 'alleviating'], difficulty: 6, lay: 'makes it better' },
  { term: 'oedema', forms: ['oedema', 'edema'], difficulty: 6, lay: 'swelling' },
  { term: 'comorbidities', forms: ['comorbid', 'comorbidity', 'comorbidities'], difficulty: 9, lay: 'other illnesses' },
  { term: 'retrosternal', forms: ['retrosternal', 'substernal'], difficulty: 9, lay: 'behind the breastbone' },
  { term: 'nitroglycerin', forms: ['nitroglycerin', 'gtn', 'nitrate'], difficulty: 8, lay: 'heart spray' },
  { term: 'cardiovascular', forms: ['cardiovascular'], difficulty: 6, lay: 'heart and blood vessels' },
  { term: 'adherence', forms: ['adherence', 'adherent', 'compliance', 'compliant'], difficulty: 6, lay: 'taking your tablets as prescribed' },
  { term: 'pleuritic', forms: ['pleuritic'], difficulty: 9, lay: 'worse when breathing in' },
  { term: 'nausea', forms: ['nausea', 'nauseous', 'nauseated'], difficulty: 3, lay: 'feeling sick' },
  { term: 'ECG', forms: ['ecg', 'ekg', 'electrocardiogram'], difficulty: 5, lay: 'heart tracing' },
];

/** The jargon terms a patient with this health literacy does not understand. */
export function notUnderstood(healthLiteracy: number): typeof JARGON {
  return JARGON.filter((j) => j.difficulty > healthLiteracy + 1);
}

/** Find jargon terms in a student's turn that this patient will not understand. */
export function findJargon(text: string, healthLiteracy: number): string[] {
  const n = normalize(text);
  const found: string[] = [];
  for (const j of notUnderstood(healthLiteracy)) {
    if (j.forms.some((f) => hasPhrase(n, f))) found.push(j.term);
  }
  return found;
}

/** Jargon in the patient's own speech (a patient should never use it, whatever their literacy). */
const PATIENT_FORBIDDEN = ['angina', 'dyspnoea', 'dyspnea', 'myocardial', 'infarction', 'ischaemi', 'ischemi', 'coronary', 'exertional', 'syncope', 'diaphoresis', 'radiates', 'radiating', 'retrosternal', 'hypertension', 'pack-years', 'pack years', 'claudication', 'orthopnoea'];
export function patientJargon(text: string, allowed: string[] = []): string[] {
  const n = normalize(text);
  return PATIENT_FORBIDDEN.filter((w) => !allowed.includes(w) && n.includes(w));
}

/** Did the student explain the jargon in the same turn ("dyspnoea, I mean shortness of breath")? */
export function jargonExplained(text: string, terms: string[]): boolean {
  const n = normalize(text);
  const explainer = /\b(i mean|meaning|that is|that means|in other words|so like|like being|which is|or rather)\b/.test(n);
  if (explainer) return true;
  return terms.some((t) => {
    const j = JARGON.find((x) => x.term === t);
    return j ? hasPhrase(n, j.lay.split(' ').slice(0, 2).join(' ')) : false;
  });
}
