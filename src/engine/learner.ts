import { DOMAINS, DOMAIN_LABELS, type Domain, type Outcome, type ReviewCard } from './outcome';
import { SKILLS, SKILL_LABELS, type Skill } from './coach';

/**
 * The learner profile: XP, level, daily streak, badges, mastery per part of the history, and spaced review cards
 * for missed red flags. Pure functions over a small JSON object the browser keeps in localStorage (no login).
 *
 * Kept deliberately calm (Duolingo, not a loot-box game): XP only comes from things a tutor would praise
 * (coverage, safety questions, communication, honest self-assessment, reviews), a daily goal of one interview or
 * three review cards, one streak freeze per week, and a handful of badges.
 */

export interface SessionRecord {
  sessionId: string;
  caseId: string;
  personaId: string;
  station: Outcome['station'];
  title: string;
  patient: string;
  at: number;
  domains: Outcome['domains'];
  skills?: Partial<Record<Skill, number>>;
  redFlagsFound: number;
  redFlagsTotal: number;
  factsFound: number;
  factsTotal: number;
  hints: number;
  viva?: number;
  calibrated?: boolean;
  sprintBonus?: number;
  inTime: boolean;
  trustUnlocked: boolean;
  madeForYou: boolean;
  noJargon: boolean;
  xp: XpBreakdown;
}

export interface Card extends ReviewCard {
  stage: number;
  /** Day (YYYY-MM-DD) the card is due. */
  due: string;
  lapses: number;
}

export type Rating = 'again' | 'hard' | 'good' | 'easy';

export interface Profile {
  version: 1;
  sessions: SessionRecord[];
  cards: Record<string, Card>;
  reviews: { at: number; cardId: string; rating: Rating }[];
  badges: Record<string, number>;
  /** Opt-in leaderboard name (null = not on the leaderboard). */
  nickname: string | null;
}

export const emptyProfile = (): Profile => ({ version: 1, sessions: [], cards: {}, reviews: [], badges: {}, nickname: null });

// ------------------------------------------------------------------ days

export function dayKey(t: number | Date): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return dayKey(new Date(y, m - 1, d + n));
}
/** Monday of the week, as a day key: the leaderboard and the streak freeze run per week. */
export function weekKey(t: number | Date): string {
  const d = new Date(t);
  const shift = (d.getDay() + 6) % 7;
  return dayKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() - shift));
}

// ------------------------------------------------------------------ XP and levels

export interface XpBreakdown {
  complete: number;
  coverage: number;
  safety: number;
  communication: number;
  reflection: number;
  diagnosis: number;
  station: number;
  hints: number;
  total: number;
}

export function sessionXp(o: Outcome, extra: { skills?: Partial<Record<Skill, number>>; viva?: number; calibrated?: boolean }): XpBreakdown {
  const doms = Object.entries(o.domains).filter(([k]) => k !== 'red_flags').map(([, v]) => v as number);
  const coverage = Math.round(30 * (doms.length ? doms.reduce((a, v) => a + v, 0) / doms.length : 0));
  const found = o.redFlags.filter((f) => f.found).length;
  const safety = Math.min(30, found * 8 + (o.redFlags.length && found === o.redFlags.length ? 6 : 0));
  const skillVals = Object.values(extra.skills ?? {});
  const communication = skillVals.length ? Math.round((15 * skillVals.reduce((a, v) => a + (v ?? 0), 0)) / (2 * skillVals.length)) : 0;
  const reflection = extra.calibrated ? 5 : 0;
  const diagnosis = extra.viva != null ? Math.round((15 * extra.viva) / 100) : 0;
  const station = o.station === 'osce' && o.inTime && o.studentTurns >= 6 ? 10 : o.station === 'sprint' ? (o.sprint?.bonus ?? 0) : 0;
  const complete = o.studentTurns >= 3 ? 10 : 0;
  const before = complete + coverage + safety + communication + reflection + diagnosis + station;
  const hints = -Math.min(before, o.hintsUsed * 5);
  return { complete, coverage, safety, communication, reflection, diagnosis, station, hints, total: before + hints };
}

export const REVIEW_XP: Record<Rating, number> = { again: 1, hard: 2, good: 3, easy: 3 };

export function totalXp(p: Profile): number {
  return p.sessions.reduce((a, s) => a + s.xp.total, 0) + p.reviews.reduce((a, r) => a + REVIEW_XP[r.rating], 0);
}
export function weekXp(p: Profile, now = Date.now()): number {
  const wk = weekKey(now);
  return p.sessions.filter((s) => weekKey(s.at) === wk).reduce((a, s) => a + s.xp.total, 0) + p.reviews.filter((r) => weekKey(r.at) === wk).reduce((a, r) => a + REVIEW_XP[r.rating], 0);
}

/** XP needed to reach a level: 0, 60, 170, 312, 480... a gentle curve. */
export const xpForLevel = (level: number) => (level <= 1 ? 0 : Math.round(60 * (level - 1) ** 1.5));
const TITLES: [number, string][] = [
  [1, 'First-year'],
  [3, 'Clerk'],
  [6, 'Intern'],
  [10, 'Resident'],
  [15, 'Registrar'],
  [22, 'Consultant'],
];
export function levelInfo(xp: number) {
  let level = 1;
  while (xp >= xpForLevel(level + 1)) level++;
  const floor = xpForLevel(level);
  const next = xpForLevel(level + 1);
  return { level, xp, floor, next, progress: (xp - floor) / (next - floor), title: [...TITLES].reverse().find(([l]) => level >= l)![1] };
}

// ------------------------------------------------------------------ streak and daily goal

export const DAILY_REVIEWS = 3;

/** Days on which the daily goal was met: one interview, or three review cards. */
export function goalDays(p: Profile): Set<string> {
  const days = new Set(p.sessions.filter((s) => s.xp.complete > 0).map((s) => dayKey(s.at)));
  const reviews = new Map<string, number>();
  for (const r of p.reviews) reviews.set(dayKey(r.at), (reviews.get(dayKey(r.at)) ?? 0) + 1);
  for (const [d, n] of reviews) if (n >= DAILY_REVIEWS) days.add(d);
  return days;
}

export function todayGoal(p: Profile, now = Date.now()) {
  const today = dayKey(now);
  const interviews = p.sessions.filter((s) => dayKey(s.at) === today && s.xp.complete > 0).length;
  const reviews = p.reviews.filter((r) => dayKey(r.at) === today).length;
  return { interviews, reviews, done: interviews >= 1 || reviews >= DAILY_REVIEWS };
}

/** Consecutive goal days up to today (today may still be open). One missed day per week is bridged by a freeze. */
export function streak(p: Profile, now = Date.now()): { days: number; freezeUsed: boolean; todayDone: boolean } {
  const days = goalDays(p);
  const today = dayKey(now);
  const todayDone = days.has(today);
  let cursor = todayDone ? today : addDays(today, -1);
  let n = 0;
  const frozeWeeks = new Set<string>();
  let freezeUsed = false;
  for (let guard = 0; guard < 400; guard++) {
    if (days.has(cursor)) {
      n++;
      cursor = addDays(cursor, -1);
      continue;
    }
    const [y, m, d] = cursor.split('-').map(Number) as [number, number, number];
    const wk = weekKey(new Date(y, m - 1, d));
    // A freeze bridges one missed day per week, but only between two goal days.
    if (n > 0 && !frozeWeeks.has(wk) && days.has(addDays(cursor, -1))) {
      frozeWeeks.add(wk);
      freezeUsed = true;
      cursor = addDays(cursor, -1);
      continue;
    }
    break;
  }
  return { days: n, freezeUsed, todayDone };
}

// ------------------------------------------------------------------ mastery

export type MasteryKey = Domain | Skill;
export const MASTERY_LABELS: Record<MasteryKey, string> = {
  ...DOMAIN_LABELS,
  ...(Object.fromEntries(SKILLS.map((s) => [s, SKILL_LABELS[s].label])) as Record<Skill, string>),
};

/** Exponential moving average per domain and communication skill (recent interviews count more). */
export function mastery(p: Profile): Partial<Record<MasteryKey, { value: number; n: number }>> {
  const out: Partial<Record<MasteryKey, { value: number; n: number }>> = {};
  const see = (k: MasteryKey, v: number) => {
    const old = out[k];
    out[k] = old ? { value: 0.6 * old.value + 0.4 * v, n: old.n + 1 } : { value: v, n: 1 };
  };
  for (const s of [...p.sessions].sort((a, b) => a.at - b.at)) {
    for (const d of DOMAINS) if (s.domains[d] !== undefined) see(d, s.domains[d]!);
    for (const k of SKILLS) if (s.skills?.[k] !== undefined) see(k, s.skills[k]! / 2);
  }
  return out;
}

/** The weakest areas with at least one observation, lowest first. */
export function weakSpots(p: Profile, n = 3): { key: MasteryKey; label: string; value: number; kind: 'history' | 'communication' }[] {
  const m = mastery(p);
  return (Object.entries(m) as [MasteryKey, { value: number; n: number }][])
    .sort((a, b) => a[1].value - b[1].value)
    .slice(0, n)
    .map(([key, v]) => ({ key, label: MASTERY_LABELS[key], value: v.value, kind: (SKILLS as readonly string[]).includes(key) ? 'communication' : 'history' }));
}

// ------------------------------------------------------------------ badges

export const BADGES: { id: string; label: string; what: string; test: (p: Profile) => boolean }[] = [
  { id: 'first', label: 'First history', what: 'Finish your first interview.', test: (p) => p.sessions.some((s) => s.xp.complete > 0) },
  { id: 'safety', label: 'Safety net', what: 'Find every red flag in one interview.', test: (p) => p.sessions.some((s) => s.redFlagsTotal > 0 && s.redFlagsFound === s.redFlagsTotal) },
  { id: 'trust', label: 'Trusted', what: 'Earn enough trust that a patient shares what they were holding back.', test: (p) => p.sessions.some((s) => s.trustUnlocked) },
  { id: 'plain', label: 'Plain speaker', what: 'A whole interview (6+ questions) without jargon.', test: (p) => p.sessions.some((s) => s.noJargon) },
  { id: 'bedside', label: 'Bedside manner', what: 'Clear empathy in an interview.', test: (p) => p.sessions.some((s) => (s.skills?.empathy ?? 0) >= 2) },
  { id: 'osce', label: 'OSCE ready', what: 'Finish an OSCE station in time with most of the history.', test: (p) => p.sessions.some((s) => s.station === 'osce' && s.inTime && s.factsTotal > 0 && s.factsFound / s.factsTotal >= 0.6) },
  { id: 'sprinter', label: 'Red-flag sprinter', what: 'Find every red flag in a 3-minute sprint.', test: (p) => p.sessions.some((s) => s.station === 'sprint' && s.redFlagsTotal > 0 && s.redFlagsFound === s.redFlagsTotal) },
  { id: 'growth', label: 'Growth mindset', what: 'Interview a patient made for your weak spots.', test: (p) => p.sessions.some((s) => s.madeForYou) },
  { id: 'reviewer', label: 'Spaced out', what: 'Answer 20 review cards.', test: (p) => p.reviews.length >= 20 },
  { id: 'week', label: 'One week', what: 'Keep a 7-day streak.', test: (p) => streak(p).days >= 7 },
];

/** Award badges that are now earned; returns the new ones. */
export function awardBadges(p: Profile, now = Date.now()): string[] {
  const fresh: string[] = [];
  for (const b of BADGES) {
    if (p.badges[b.id] || !b.test(p)) continue;
    p.badges[b.id] = now;
    fresh.push(b.id);
  }
  return fresh;
}

// ------------------------------------------------------------------ recording an interview

export function recordSession(
  p: Profile,
  o: Outcome,
  extra: { skills?: Partial<Record<Skill, number>>; viva?: number; calibrated?: boolean } = {},
): { profile: Profile; record: SessionRecord; newBadges: string[] } {
  const prev = p.sessions.find((s) => s.sessionId === o.sessionId);
  const merged = { skills: extra.skills ?? prev?.skills, viva: extra.viva ?? prev?.viva, calibrated: extra.calibrated ?? prev?.calibrated };
  const record: SessionRecord = {
    sessionId: o.sessionId,
    caseId: o.caseId,
    personaId: o.personaId,
    station: o.station,
    title: o.title,
    patient: o.patient,
    at: prev?.at ?? o.endedAt,
    domains: o.domains,
    skills: merged.skills,
    redFlagsFound: o.redFlags.filter((f) => f.found).length,
    redFlagsTotal: o.redFlags.length,
    factsFound: o.factsFound,
    factsTotal: o.factsTotal,
    hints: o.hintsUsed,
    viva: merged.viva,
    calibrated: merged.calibrated,
    sprintBonus: o.sprint?.bonus,
    inTime: o.inTime,
    trustUnlocked: o.trustUnlocked,
    madeForYou: o.madeForYou,
    noJargon: o.jargon === 0 && o.studentTurns >= 6,
    xp: sessionXp(o, merged),
  };
  const next: Profile = { ...p, sessions: [...p.sessions.filter((s) => s.sessionId !== o.sessionId), record], cards: { ...p.cards }, badges: { ...p.badges } };
  const today = dayKey(o.endedAt);
  // Missed red flags become review cards (due today); a red flag found later counts as a successful review.
  for (const c of o.cards) if (!next.cards[c.id]) next.cards[c.id] = { ...c, stage: 0, due: today, lapses: 0 };
  for (const f of o.redFlags) {
    const id = `${o.caseId}:${f.factId}`;
    const card = next.cards[id];
    if (f.found && card && !prev) next.cards[id] = { ...card, stage: card.stage + 1, due: addDays(today, INTERVALS[Math.min(card.stage + 1, INTERVALS.length - 1)]!) };
  }
  const newBadges = awardBadges(next, o.endedAt);
  return { profile: next, record, newBadges };
}

// ------------------------------------------------------------------ spaced review

/** Days until the next review per stage (1, 3, 7, 14, 30). A card past the last stage is retired. */
export const INTERVALS = [0, 1, 3, 7, 14, 30];

export function dueCards(p: Profile, now = Date.now()): Card[] {
  const today = dayKey(now);
  return Object.values(p.cards)
    .filter((c) => c.stage < INTERVALS.length && c.due <= today)
    .sort((a, b) => a.due.localeCompare(b.due) || a.id.localeCompare(b.id));
}

export function rateCard(p: Profile, cardId: string, rating: Rating, now = Date.now()): { profile: Profile; newBadges: string[] } {
  const card = p.cards[cardId];
  if (!card) return { profile: p, newBadges: [] };
  const today = dayKey(now);
  const stage = rating === 'again' ? 0 : rating === 'hard' ? Math.max(1, card.stage) : rating === 'good' ? card.stage + 1 : card.stage + 2;
  const wait = rating === 'again' ? 0 : INTERVALS[Math.min(stage, INTERVALS.length - 1)]!;
  const next: Profile = {
    ...p,
    cards: { ...p.cards, [cardId]: { ...card, stage, due: addDays(today, Math.max(rating === 'again' ? 0 : 1, wait)), lapses: card.lapses + (rating === 'again' ? 1 : 0) } },
    reviews: [...p.reviews, { at: now, cardId, rating }],
    badges: { ...p.badges },
  };
  return { profile: next, newBadges: awardBadges(next, now) };
}
