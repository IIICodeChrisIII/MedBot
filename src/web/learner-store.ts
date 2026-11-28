import { useEffect, useState } from 'react';
import { emptyProfile, levelInfo, streak, totalXp, weekXp, type Profile } from '../engine/learner';

/** The learner profile lives in this browser only (localStorage); the leaderboard gets a nickname and XP if opted in. */

const KEY = 'medbot.learner';
const EVENT = 'medbot-learner';

export function loadProfile(): Profile {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return emptyProfile();
    const p = JSON.parse(raw) as Profile;
    return p && p.version === 1 ? { ...emptyProfile(), ...p } : emptyProfile();
  } catch {
    return emptyProfile();
  }
}

export function saveProfile(p: Profile) {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    /* storage full or private mode: the profile is a nice-to-have */
  }
  window.dispatchEvent(new Event(EVENT));
  void syncLeaderboard(p);
}

export function useProfile(): Profile {
  const [p, setP] = useState(loadProfile);
  useEffect(() => {
    const on = () => setP(loadProfile());
    window.addEventListener(EVENT, on);
    window.addEventListener('storage', on);
    return () => {
      window.removeEventListener(EVENT, on);
      window.removeEventListener('storage', on);
    };
  }, []);
  return p;
}

/** A random id for this browser, so the leaderboard can update one row instead of adding a new one each time. */
export function clientId(): string {
  try {
    let id = localStorage.getItem('medbot.clientId');
    if (!id) {
      id = crypto.randomUUID();
      localStorage.setItem('medbot.clientId', id);
    }
    return id;
  } catch {
    return 'anonymous';
  }
}

export async function syncLeaderboard(p: Profile) {
  if (!p.nickname) return;
  const xp = totalXp(p);
  try {
    await fetch('/api/leaderboard', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: clientId(), nickname: p.nickname, weekXp: weekXp(p), level: levelInfo(xp).level, streak: streak(p).days }),
    });
  } catch {
    /* offline: next save syncs */
  }
}

export async function leaveLeaderboard() {
  try {
    await fetch('/api/leaderboard', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId: clientId() }) });
  } catch {
    /* ignore */
  }
}
