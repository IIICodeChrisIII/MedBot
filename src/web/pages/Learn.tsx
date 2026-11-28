import { useEffect, useState } from 'react';
import { api, go } from '../api';
import { TopBar } from '../components';
import { LevelBar } from './Report';
import {
  BADGES,
  DAILY_REVIEWS,
  dueCards,
  levelInfo,
  mastery,
  MASTERY_LABELS,
  rateCard,
  streak,
  todayGoal,
  totalXp,
  weakSpots,
  weekXp,
  type MasteryKey,
  type Rating,
} from '../../engine/learner';
import { STATIONS } from '../../engine/station';
import { clientId, leaveLeaderboard, loadProfile, saveProfile, useProfile } from '../learner-store';

/**
 * Progress, Duolingo-style but calm: level and streak, today's goal, review cards for missed red flags,
 * weak spots with "practise my weak spots" (a new patient made for them), badges and an opt-in weekly leaderboard.
 */
export function Learn() {
  const p = useProfile();
  const xp = totalXp(p);
  const lv = levelInfo(xp);
  const st = streak(p);
  const goal = todayGoal(p);
  const due = dueCards(p);
  const weak = weakSpots(p, 3);
  const m = mastery(p);
  return (
    <div className="page">
      <TopBar
        left={<b>Learn</b>}
        right={
          <>
            <InstallButton />
            <a className="btn small primary" href="#/">
              Interview a patient
            </a>
          </>
        }
      />
      <main className="learn">
        <section className="learnhead">
          <div className="card">
            <LevelBar xp={xp} />
            <p className="muted" style={{ margin: '8px 0 0', fontSize: 14.5 }}>
              {xp} XP in total · {weekXp(p)} this week · level {lv.level} of the path First-year → Clerk → Intern → Resident → Registrar → Consultant
            </p>
          </div>
          <div className="card streakcard">
            <span className="bigstat num">{st.days}</span>
            <span>
              <b>day streak</b>
              <span className="muted" style={{ display: 'block', fontSize: 14 }}>
                {st.todayDone ? 'Today is done.' : 'Keep it going today.'} {st.freezeUsed ? 'A freeze saved one missed day this week.' : 'One missed day a week is forgiven.'}
              </span>
            </span>
          </div>
          <div className="card">
            <p className="label">Today's goal</p>
            <p style={{ margin: '6px 0 4px', fontSize: 17 }}>
              One interview <b>or</b> {DAILY_REVIEWS} review cards.
            </p>
            <div className="goalbar" aria-hidden="true">
              <span style={{ width: `${goal.done ? 100 : Math.round((100 * goal.reviews) / DAILY_REVIEWS)}%` }} />
            </div>
            <p className="muted" style={{ margin: '6px 0 0', fontSize: 14 }}>
              {goal.done ? 'Done for today. Anything more is a bonus.' : `${goal.interviews} interviews, ${goal.reviews}/${DAILY_REVIEWS} cards so far.`}
            </p>
          </div>
        </section>

        <section className="card">
          <div className="sechead">
            <h3>Review: red flags you missed</h3>
            <span className="muted">{due.length} due</span>
          </div>
          {due.length ? <ReviewCard key={due[0]!.id} cardId={due[0]!.id} /> : <p className="muted">Nothing due. Missed red flags from your interviews come back here after 1, 3, 7, 14 and 30 days.</p>}
        </section>

        <section className="card">
          <div className="sechead">
            <h3>Your weak spots</h3>
            <span className="muted">from {p.sessions.length} interview{p.sessions.length === 1 ? '' : 's'}</span>
          </div>
          {Object.keys(m).length === 0 ? (
            <p className="muted">Finish an interview and the areas you cover least will show up here.</p>
          ) : (
            <>
              <div className="mastery">
                {(Object.entries(m) as [MasteryKey, { value: number; n: number }][])
                  .sort((a, b) => a[1].value - b[1].value)
                  .map(([k, v]) => (
                    <div className="mrow" key={k}>
                      <span>{MASTERY_LABELS[k]}</span>
                      <span className="mbar" aria-hidden="true">
                        <span className={v.value < 0.5 ? 'low' : v.value < 0.75 ? 'mid' : ''} style={{ width: `${Math.round(v.value * 100)}%` }} />
                      </span>
                      <span className="num muted">{Math.round(v.value * 100)}%</span>
                    </div>
                  ))}
              </div>
              <WeakSpotPatient focus={weak.map((w) => w.key)} labels={weak.map((w) => w.label)} />
            </>
          )}
        </section>

        <section className="card">
          <div className="sechead">
            <h3>Badges</h3>
            <span className="muted">
              {Object.keys(p.badges).length}/{BADGES.length}
            </span>
          </div>
          <div className="badges">
            {BADGES.map((b) => (
              <span key={b.id} className={`badge ${p.badges[b.id] ? 'got' : 'locked'}`} title={b.what}>
                {b.label}
                <small>{b.what}</small>
              </span>
            ))}
          </div>
        </section>

        <Leaderboard />

        <section className="card">
          <div className="sechead">
            <h3>Recent interviews</h3>
          </div>
          {p.sessions.length === 0 ? (
            <p className="muted">None yet.</p>
          ) : (
            <table className="score">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Patient</th>
                  <th className="hide-sm">Format</th>
                  <th>Facts</th>
                  <th>Red flags</th>
                  <th>XP</th>
                </tr>
              </thead>
              <tbody>
                {[...p.sessions]
                  .sort((a, b) => b.at - a.at)
                  .slice(0, 12)
                  .map((s) => (
                    <tr key={s.sessionId} onClick={() => go(`report/${s.sessionId}`)} style={{ cursor: 'pointer' }}>
                      <td className="num">{new Date(s.at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</td>
                      <td>{s.patient}</td>
                      <td className="hide-sm">{STATIONS[s.station]?.label ?? s.station}</td>
                      <td className="num">
                        {s.factsFound}/{s.factsTotal}
                      </td>
                      <td className={`num ${s.redFlagsFound < s.redFlagsTotal ? 'bad' : 'good'}`}>
                        {s.redFlagsFound}/{s.redFlagsTotal}
                      </td>
                      <td className="num">+{s.xp.total}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          )}
        </section>
        <p className="muted" style={{ fontSize: 13.5 }}>
          Your progress is stored in this browser only. The leaderboard sees only the nickname you choose and your XP.
        </p>
      </main>
    </div>
  );
}

function ReviewCard({ cardId }: { cardId: string }) {
  const [shown, setShown] = useState(false);
  const p = loadProfile();
  const c = p.cards[cardId];
  if (!c) return null;
  const rate = (r: Rating) => {
    const { profile } = rateCard(loadProfile(), cardId, r);
    saveProfile(profile);
  };
  return (
    <div className="flash">
      <p className="label">The situation</p>
      <p className="front">{c.prompt}</p>
      <p style={{ margin: 0 }}>Which safety question should you ask, and why?</p>
      {!shown ? (
        <button className="btn primary" onClick={() => setShown(true)} style={{ alignSelf: 'flex-start' }}>
          Show the answer
        </button>
      ) : (
        <>
          <div className="back">
            <b>{c.question}</b>
            <span>{c.answer}</span>
            <span className="muted">{c.why}</span>
          </div>
          <div className="rates" role="group" aria-label="How well did you know it?">
            <button className="btn" onClick={() => rate('again')}>Again</button>
            <button className="btn" onClick={() => rate('hard')}>Hard</button>
            <button className="btn teal" onClick={() => rate('good')}>Good</button>
            <button className="btn teal" onClick={() => rate('easy')}>Easy</button>
          </div>
        </>
      )}
    </div>
  );
}

/** Generate a patient for the weakest areas, then start it. About a minute and under a cent. */
function WeakSpotPatient({ focus, labels }: { focus: string[]; labels: string[] }) {
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<{ id: string; name: string; age: number; title: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [secs, setSecs] = useState(0);
  useEffect(() => {
    if (!busy) return;
    const t0 = Date.now();
    const id = setInterval(() => setSecs(Math.round((Date.now() - t0) / 1000)), 1000);
    return () => clearInterval(id);
  }, [busy]);
  return (
    <div className="weakspot">
      <p style={{ margin: 0 }}>
        Practise: <b>{labels.join(', ')}</b>. A new patient is written for exactly these, like a lesson made for you.
      </p>
      {made ? (
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <span>
            Ready: <b>{made.name}, {made.age}</b> · {made.title}
          </span>
          <button
            className="btn primary"
            onClick={async () => {
              const s = await api.start({ presetId: made.id, mode: 'text' }).catch((e) => setErr((e as Error).message));
              if (s) go(`interview/${s.id}`);
            }}
          >
            Start interview
          </button>
          <button
            className="btn ghost"
            onClick={() => {
              sessionStorage.setItem('medbot.pick', made.id);
              go('');
            }}
          >
            Choose voice or format first
          </button>
        </div>
      ) : (
        <button
          className="btn teal"
          disabled={busy}
          style={{ alignSelf: 'flex-start' }}
          onClick={async () => {
            setBusy(true);
            setErr(null);
            try {
              const r = await api.post<{ id: string; name: string; age: number; title: string }>('/api/casegen/weakspots', { focus });
              setMade(r);
            } catch (e) {
              setErr((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? `Writing a patient for you… ${secs}s` : 'Practise my weak spots'}
        </button>
      )}
      {err ? <div className="notice err">{err}</div> : null}
    </div>
  );
}

function Leaderboard() {
  const p = useProfile();
  const [rows, setRows] = useState<{ rank: number; nickname: string; weekXp: number; level: number; streak: number; you: boolean }[] | null>(null);
  const [name, setName] = useState('');
  const [tick, setTick] = useState(0);
  useEffect(() => {
    fetch(`/api/leaderboard?clientId=${encodeURIComponent(clientId())}`)
      .then((r) => r.json())
      .then((d) => setRows(d.rows ?? []))
      .catch(() => setRows([]));
  }, [tick, p.nickname, p.sessions.length, p.reviews.length]);
  return (
    <section className="card">
      <div className="sechead">
        <h3>This week's leaderboard</h3>
        <span className="muted">weekly XP, opt-in</span>
      </div>
      {p.nickname ? (
        <p className="muted" style={{ margin: '0 0 8px', fontSize: 14.5 }}>
          You are on it as <b>{p.nickname}</b>.{' '}
          <button
            className="linkbtn"
            onClick={async () => {
              await leaveLeaderboard();
              saveProfile({ ...loadProfile(), nickname: null });
              setTick((x) => x + 1);
            }}
          >
            Leave the leaderboard
          </button>
        </p>
      ) : (
        <form
          className="joinlb"
          onSubmit={(e) => {
            e.preventDefault();
            const n = name.trim();
            if (n.length < 2) return;
            saveProfile({ ...loadProfile(), nickname: n.slice(0, 20) });
            setTimeout(() => setTick((x) => x + 1), 400);
          }}
        >
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Nickname (no real names)" maxLength={20} aria-label="Nickname" />
          <button className="btn" type="submit" disabled={name.trim().length < 2}>
            Join
          </button>
        </form>
      )}
      {rows === null ? (
        <p className="muted">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="muted">Nobody on the board yet this week.</p>
      ) : (
        <table className="score lb">
          <thead>
            <tr>
              <th>#</th>
              <th>Name</th>
              <th>XP this week</th>
              <th>Level</th>
              <th className="hide-sm">Streak</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, 10).map((r) => (
              <tr key={r.rank} className={r.you ? 'you' : ''}>
                <td className="num">{r.rank}</td>
                <td>{r.nickname}</td>
                <td className="num">{r.weekXp}</td>
                <td className="num">{r.level}</td>
                <td className="num hide-sm">{r.streak}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

/** "Install app" when the browser offers it; on iPhone a hint, since Safari has no install prompt. */
function InstallButton() {
  const w = window as unknown as { __installPrompt?: Event & { prompt: () => Promise<void> } };
  const [ready, setReady] = useState(!!w.__installPrompt);
  const [tip, setTip] = useState(false);
  useEffect(() => {
    const on = () => setReady(true);
    window.addEventListener('medbot-installable', on);
    return () => window.removeEventListener('medbot-installable', on);
  }, []);
  const standalone = window.matchMedia('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone;
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  if (standalone || (!ready && !ios)) return null;
  return (
    <>
      <button
        className="btn small teal"
        onClick={async () => {
          if (w.__installPrompt) {
            await w.__installPrompt.prompt();
            w.__installPrompt = undefined;
            setReady(false);
          } else setTip((x) => !x);
        }}
      >
        Install app
      </button>
      {tip ? <span className="installtip">In Safari: Share, then "Add to Home Screen".</span> : null}
    </>
  );
}

/** Small streak and daily-goal chip for the top bar. */
export function GoalChip() {
  const p = useProfile();
  const st = streak(p);
  const goal = todayGoal(p);
  const due = dueCards(p).length;
  if (p.sessions.length === 0 && p.reviews.length === 0) return null;
  return (
    <a className="goalchip" href="#/learn" title="Streak, today's goal and review cards">
      <span className="num">{st.days}d</span>
      <span className={goal.done ? 'ok' : ''}>{goal.done ? 'goal ✓' : 'goal ○'}</span>
      {due ? <span className="due num">{due} due</span> : null}
    </a>
  );
}
