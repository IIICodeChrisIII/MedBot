import { useEffect, useRef, useState } from 'react';
import { api, go, type Config, type Preset } from '../api';
import { TopBar } from '../components';
import { GoalChip } from './Learn';
import { ALL_BADGES, loadStats, peer, peerName, setPeerName, type OnlineCounts, type PeerMode, type RolePref } from '../peer';
import '../peer.css';

/** "Practice with a person": find a partner who is online now, or invite a friend. */
export function Lobby() {
  const [name, setName] = useState(peerName);
  const [pref, setPref] = useState<RolePref>(() => (localStorage.getItem('frank.peerPref') as RolePref) || 'either');
  const [mode, setMode] = useState<PeerMode>(() => (localStorage.getItem('frank.peerMode') as PeerMode) || 'text');
  const [counts, setCounts] = useState<OnlineCounts | null>(null);
  const [waiting, setWaiting] = useState<{ since: number } | null>(null);
  const [invite, setInvite] = useState(false);
  const [caseChoice, setCaseChoice] = useState('random');
  const [minutes, setMinutes] = useState(8);
  const [presets, setPresets] = useState<Preset[]>([]);
  const [config, setConfig] = useState<Config | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [, tick] = useState(0);
  const stats = loadStats();
  const waitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    api.presets().then(setPresets).catch(() => undefined);
    api.config().then(setConfig).catch(() => undefined);
  }, []);
  useEffect(() => localStorage.setItem('frank.peerPref', pref), [pref]);
  useEffect(() => localStorage.setItem('frank.peerMode', mode), [mode]);

  // Presence: say hello every few seconds so others see how many are online.
  useEffect(() => {
    let stop = false;
    const hello = async () => {
      if (!waiting) await peer.hello(name || 'Student', 'lobby').then((c) => !stop && setCounts(c)).catch(() => undefined);
    };
    hello();
    const id = setInterval(hello, 5000);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, [name, waiting]);

  // While waiting: poll the queue until someone is matched with us.
  useEffect(() => {
    if (!waiting) return;
    let stop = false;
    const poll = async () => {
      try {
        const r = await peer.queueStatus();
        if (stop) return;
        if (r.status === 'matched' && r.roomId) return go(`room/${r.roomId}`);
        if (r.status === 'none') {
          setWaiting(null);
          return;
        }
        if (r.online != null) setCounts(r as OnlineCounts);
      } catch {
        /* keep trying */
      }
      if (!stop) waitTimer.current = setTimeout(poll, 1500);
    };
    waitTimer.current = setTimeout(poll, 1200);
    const t = setInterval(() => tick((x) => x + 1), 1000);
    return () => {
      stop = true;
      if (waitTimer.current) clearTimeout(waitTimer.current);
      clearInterval(t);
    };
  }, [waiting]);

  // Leave the queue when the page closes.
  useEffect(() => {
    const off = () => {
      if (waiting) navigator.sendBeacon?.('/api/peer/queue/leave', new Blob([JSON.stringify({ uid: sessionStorage.getItem('frank.peerId') })], { type: 'application/json' }));
    };
    window.addEventListener('pagehide', off);
    return () => window.removeEventListener('pagehide', off);
  }, [waiting]);

  const offline = config?.provider.kind === 'mock';
  const cleanName = name.trim() || 'Student';

  async function find() {
    setErr(null);
    setPeerName(name.trim());
    try {
      const r = await peer.queue({ name: cleanName, pref, mode });
      if (r.status === 'matched' && r.roomId) return go(`room/${r.roomId}`);
      setCounts(r);
      setWaiting({ since: Date.now() });
    } catch (e) {
      setErr((e as Error).message);
    }
  }
  async function cancel() {
    setWaiting(null);
    await peer.leaveQueue().catch(() => undefined);
  }
  async function createInvite() {
    setErr(null);
    setPeerName(name.trim());
    try {
      const r = await peer.createRoom({ name: cleanName, pref, mode, caseChoice, minutes });
      go(`room/${r.roomId}`);
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  const w = counts?.waiting;
  const others = counts ? Math.max(0, counts.online - 1) : null;
  const natives = presets.filter((p, i) => presets.findIndex((q) => q.caseId === p.caseId) === i);

  return (
    <div className="page">
      <TopBar
        left={<span>Practice with a person</span>}
        right={
          <>
            <GoalChip />
            <a className="btn small ghost" href="#/">
              Interview an AI patient instead
            </a>
          </>
        }
      />
      <main className="lobby">
        <section className="hero">
          <p className="kicker">Peer roleplay</p>
          <h1>Take a history from a real person.</h1>
          <p className="lead">
            Get paired with another student who is online right now. One of you plays the patient from a secret role card, the other takes the history. The AI listens in, coaches the
            patient, and scores you both. Then you switch roles.
          </p>
          <p className="online" aria-live="polite">
            <span className={`status-dot ${others ? 'on' : ''}`} />
            {others == null ? 'Checking who is online…' : others === 0 ? 'Nobody else is online right now. Invite a friend, or open this page in a second window to try it.' : `${others} other student${others === 1 ? '' : 's'} online`}
            {w && w.doctor + w.patient + w.either > 0 ? ` · ${w.doctor + w.patient + w.either} waiting for a partner` : ''}
          </p>
        </section>

        <div className="lobby-grid">
          <section className="card setup" aria-label="Your setup">
            {waiting ? (
              <div className="waiting">
                <div className="pulse" aria-hidden="true">
                  <span />
                  <span />
                </div>
                <h3>Looking for a partner…</h3>
                <p className="num muted">{Math.floor((Date.now() - waiting.since) / 1000)} s</p>
                <p className="muted">
                  You'll play {pref === 'either' ? 'whichever role is free' : `the ${pref}`}, by {mode}. {w ? `${w.patient} waiting as patient, ${w.doctor} as doctor, ${w.either} either way.` : ''}
                </p>
                <button className="btn" onClick={cancel}>
                  Cancel
                </button>
              </div>
            ) : (
              <>
                <label className="field">
                  <span className="label">Your name (what your partner sees)</span>
                  <input value={name} onChange={(e) => setName(e.target.value.slice(0, 24))} placeholder="First name or nickname" maxLength={24} />
                </label>
                <div className="field">
                  <span className="label">I want to play</span>
                  <div className="seg" role="group" aria-label="Role">
                    <button aria-pressed={pref === 'doctor'} onClick={() => setPref('doctor')}>
                      The doctor
                    </button>
                    <button aria-pressed={pref === 'patient'} onClick={() => setPref('patient')}>
                      The patient
                    </button>
                    <button aria-pressed={pref === 'either'} onClick={() => setPref('either')}>
                      Either
                    </button>
                  </div>
                </div>
                <div className="field">
                  <span className="label">Talk by</span>
                  <div className="seg" role="group" aria-label="Mode">
                    <button aria-pressed={mode === 'text'} onClick={() => setMode('text')}>
                      Text chat
                    </button>
                    <button aria-pressed={mode === 'voice'} onClick={() => setMode('voice')}>
                      Voice
                    </button>
                  </div>
                  <span className="hint">{mode === 'voice' ? 'Live audio between your browsers, with captions so the AI can follow. Headset recommended.' : 'Works anywhere: library, train, no microphone needed.'}</span>
                </div>
                <div className="actions">
                  <button className="btn primary big" onClick={find}>
                    Find a partner
                  </button>
                  <button className="btn" aria-expanded={invite} onClick={() => setInvite((x) => !x)}>
                    Invite a friend
                  </button>
                </div>
                {invite ? (
                  <div className="invite">
                    <label>
                      <span className="label">Patient</span>
                      <select value={caseChoice} onChange={(e) => setCaseChoice(e.target.value)}>
                        <option value="random">Surprise us</option>
                        {natives.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}, {p.age}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      <span className="label">Time</span>
                      <select value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>
                        <option value={5}>5 min</option>
                        <option value={8}>8 min (OSCE)</option>
                        <option value={12}>12 min</option>
                      </select>
                    </label>
                    <button className="btn teal" onClick={createInvite}>
                      Create invite link
                    </button>
                  </div>
                ) : null}
                {offline ? <div className="notice">The server runs without an OpenAI key: the AI coach uses simple rules (offline mode). Everything else works.</div> : null}
                {err ? <div className="notice err">{err}</div> : null}
              </>
            )}
          </section>

          <section className="how" aria-label="How it works">
            <ol>
              <li>
                <b>Pair up.</b> With someone online now, or a friend via link. You get a patient, a role and a timer (8 minutes, like an OSCE station).
              </li>
              <li>
                <b>Play.</b> The patient gets a role card: who they are, how they act, and their story in layers. The AI tells them live what the doctor has earned: “you can tell them about
                your brother now”. The doctor uncovers the iceberg.
              </li>
              <li>
                <b>Debrief and switch.</b> Points for every fact uncovered (deeper = more), badges, AI feedback for both of you, a rating from your partner. Then swap roles with a new patient.
              </li>
            </ol>
            <p className="muted why">Why with a person? You talk differently when you know someone real is listening. And playing the patient shows you how questions feel from the other chair.</p>
          </section>
        </div>

        <section className="card stats" aria-label="Your stats">
          <div className="statrow">
            <div>
              <span className="label">Rounds</span>
              <span className="v num">{stats.rounds}</span>
            </div>
            <div>
              <span className="label">As doctor</span>
              <span className="v num">{stats.doctorRounds}</span>
            </div>
            <div>
              <span className="label">As patient</span>
              <span className="v num">{stats.patientRounds}</span>
            </div>
            <div>
              <span className="label">Points</span>
              <span className="v num">{stats.points}</span>
            </div>
            <div>
              <span className="label">Best acting</span>
              <span className="v num">{stats.bestActing || '–'}</span>
            </div>
          </div>
          <div className="badges">
            {ALL_BADGES.map((b) => {
              const got = stats.badges[b.id];
              return (
                <span key={b.id} className={`badge ${got ? 'got' : ''}`} title={b.how}>
                  <span className="medal" aria-hidden="true">
                    {got ? '★' : '☆'}
                  </span>
                  {b.label}
                  {got && got.count > 1 ? <span className="num">×{got.count}</span> : null}
                </span>
              );
            })}
          </div>
          <p className="muted small">Stats stay in this browser.</p>
        </section>
      </main>
    </div>
  );
}
