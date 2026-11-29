import type { Fact } from './schema';
import { levelRequires } from './schema';

/** What the student asked about one fact in one turn. */
export interface Ask {
  factId: string;
  /** topic: any question about it. followup: a specific follow-up (amount, duration, "even for blood pressure?"). */
  kind: 'topic' | 'followup';
  /** The question about this fact only makes sense if you know a jargon word the patient does not know. */
  dependsOnJargon?: boolean;
}

export type Outcome = 'unlocked' | 'repeat' | 'locked_trust' | 'needs_followup' | 'locked_prereq';

export interface Decision {
  factId: string;
  fromLevel: number;
  toLevel: number;
  outcome: Outcome;
  reason: string;
  /** The level that stopped progress and the trust it needs (after persona shift). */
  blockedLevel?: number;
  neededTrust?: number;
  /**
   * Unlocked decisions only: the next level stayed closed in the same turn, and why ('chain' = a deeper level never
   * opens in the same answer as the one before it). For the engine trace; nothing else depends on it.
   */
  stoppedAt?: { level: number; outcome: Outcome | 'chain'; neededTrust?: number };
}

export interface DisclosureRules {
  trustShift: number;
  chainTrustLevels: boolean;
}

export function effectiveMinTrust(minTrust: number | undefined, shift: number): number | undefined {
  if (minTrust === undefined) return undefined;
  return Math.max(0, Math.min(100, minTrust + shift));
}

/**
 * Deterministic unlock rule for one fact.
 * - A level unlocks when its prerequisite is revealed, its trigger matches (asked / followup), and trust is high enough.
 * - A follow-up question also counts as asking about the topic, so it may unlock level 1 and level 2 together.
 * - A trust-gated level never unlocks in the same turn as the level before it (the student has to come back to it),
 *   unless the persona opens up quickly (chainTrustLevels).
 */
export function decide(fact: Fact, currentLevel: number, ask: Ask, trust: number, rules: DisclosureRules): Decision {
  const n = fact.levels.length;
  let level = currentLevel;
  let steps = 0;
  let blocked: { outcome: Outcome; level: number; needed?: number; reason: string } | null = null;
  let chainStop: { level: number; needed?: number } | null = null;

  for (let i = currentLevel + 1; i <= n; i++) {
    const lv = fact.levels[i - 1]!;
    const req = levelRequires(fact, i);
    if (req !== null && level < req) {
      blocked = { outcome: 'locked_prereq', level: i, reason: `level ${i} needs level ${req} first` };
      break;
    }
    const triggerOk = lv.trigger === 'asked' || ask.kind === 'followup';
    if (!triggerOk) {
      blocked = { outcome: 'needs_followup', level: i, reason: `level ${i} needs a specific follow-up (${lv.unlock})` };
      break;
    }
    const needed = effectiveMinTrust(lv.minTrust, rules.trustShift);
    if (needed !== undefined && trust < needed) {
      blocked = { outcome: 'locked_trust', level: i, needed, reason: `level ${i} needs trust ${needed}, has ${trust}` };
      break;
    }
    if (steps >= 1) {
      const chainOk = lv.trigger === 'followup' ? needed === undefined || rules.chainTrustLevels : rules.chainTrustLevels;
      if (!chainOk) {
        chainStop = { level: i, needed };
        break;
      }
    }
    level = i;
    steps += 1;
  }

  if (level > currentLevel) {
    const stoppedAt: Decision['stoppedAt'] = blocked
      ? { level: blocked.level, outcome: blocked.outcome, ...(blocked.needed !== undefined ? { neededTrust: blocked.needed } : {}) }
      : chainStop
        ? { level: chainStop.level, outcome: 'chain', ...(chainStop.needed !== undefined ? { neededTrust: chainStop.needed } : {}) }
        : undefined;
    return { factId: fact.id, fromLevel: currentLevel, toLevel: level, outcome: 'unlocked', reason: `unlocked level ${level}`, ...(stoppedAt ? { stoppedAt } : {}) };
  }
  if (currentLevel >= n) {
    return { factId: fact.id, fromLevel: currentLevel, toLevel: currentLevel, outcome: 'repeat', reason: 'already fully revealed' };
  }
  if (blocked) {
    return {
      factId: fact.id,
      fromLevel: currentLevel,
      toLevel: currentLevel,
      outcome: blocked.outcome,
      reason: blocked.reason,
      blockedLevel: blocked.level,
      neededTrust: blocked.needed,
    };
  }
  // Next level exists, but chaining stopped: the student needs to come back to it.
  return { factId: fact.id, fromLevel: currentLevel, toLevel: currentLevel, outcome: 'repeat', reason: 'no further level this turn' };
}

/** Facts the patient may bring up unprompted this turn (talkative personas only). */
export function volunteerCandidates(facts: Fact[], levels: Record<string, number>, trust: number, rules: DisclosureRules, max: number): Fact[] {
  if (max <= 0) return [];
  return facts
    .filter((f) => f.volunteer && (levels[f.id] ?? 0) === 0)
    .filter((f) => {
      const needed = effectiveMinTrust(f.levels[0]?.minTrust, rules.trustShift);
      return needed === undefined || trust >= needed;
    })
    .slice(0, max);
}

/** Every distinct trust threshold in the case, after the persona shift (for the trust meter marks). */
export function thresholds(facts: Fact[], shift: number): { trust: number; label: string }[] {
  const out: { trust: number; label: string }[] = [];
  for (const f of facts) {
    f.levels.forEach((lv, i) => {
      const t = effectiveMinTrust(lv.minTrust, shift);
      if (t !== undefined) out.push({ trust: t, label: lv.boardLabel ?? f.boardLabel });
    });
  }
  return out.sort((a, b) => a.trust - b.trust);
}
