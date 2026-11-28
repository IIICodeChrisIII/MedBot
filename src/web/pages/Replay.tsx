import { useEffect, useMemo, useState } from 'react';
import { fmtClock } from '../api';
import { Iceberg, Speech, TopBar, TrustMeter, chipTier, depthLabels, type BergChip } from '../components';
import type { SessionData } from '../../engine/session';
import type { BoardSnapshot } from '../api';

/** Replays a saved session on the iceberg, turn by turn. The fallback if live audio fails at the demo. */
export function Replay({ sessionId }: { sessionId: string }) {
  const [full, setFull] = useState<{ data: SessionData; snapshot: BoardSnapshot } | null>(null);
  const [step, setStep] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState(1);

  useEffect(() => {
    fetch(`/api/sessions/${sessionId}/full`)
      .then((r) => r.json())
      .then(setFull)
      .catch(() => undefined);
  }, [sessionId]);

  const turns = full?.data.turns ?? [];
  useEffect(() => {
    if (!playing || !full || step >= turns.length - 1) return;
    const next = turns[step + 1]!;
    const gap = Math.min(4000, Math.max(900, (next.t - turns[step]!.t) || 1500, next.text.length * 35));
    const id = setTimeout(() => setStep((x) => x + 1), gap / speed);
    return () => clearTimeout(id);
  }, [playing, step, full, speed, turns]);

  const state = useMemo(() => {
    if (!full) return null;
    const cur = turns[step]!;
    const T = cur.t;
    const revealedAt = new Map(full.data.reveals.map((r) => [`${r.factId}:${r.level}`, r.t]));
    const prevT = step > 0 ? turns[step - 1]!.t : -1;
    const rows: BergChip[][] = full.snapshot.rows.map((r) =>
      r.chips.map((c) => {
        const at = revealedAt.get(`${c.factId}:${c.level}`);
        const shown = at !== undefined && at <= T + 50;
        return { key: `${c.factId}:${c.level}`, label: c.label, state: shown ? (at! > prevT ? 'new' : 'found') : 'hidden', tier: shown ? chipTier(c) : undefined };
      }),
    );
    const trustPoint = [...full.data.trustLog].reverse().find((p) => p.t <= T + 50) ?? full.data.trustLog[0]!;
    const lastStudent = [...turns.slice(0, step + 1)].reverse().find((t) => t.role === 'student');
    const lastPatient = [...turns.slice(0, step + 1)].reverse().find((t) => t.role === 'patient');
    return { rows, trust: trustPoint.trust, emotion: trustPoint.emotion, student: lastStudent?.text ?? null, patient: lastPatient?.text ?? '', T };
  }, [full, step, turns]);

  if (!full || !state) return <div className="page"><TopBar /><p className="muted">Loading replay…</p></div>;
  const s = full.snapshot;
  return (
    <div className="board">
      <TopBar
        left={
          <>
            <b>Replay</b>
            <span>
              {s.patientName}, {s.patientAge}
            </span>
            <span>{s.personaLabel}</span>
            <span className="num">{fmtClock(state.T)}</span>
          </>
        }
        right={
          <>
            <button className="btn small" onClick={() => setPlaying((p) => !p)}>
              {playing ? 'Pause' : 'Play'}
            </button>
            <button className="btn small ghost" onClick={() => setStep((x) => Math.max(0, x - 1))}>
              ◀
            </button>
            <button className="btn small ghost" onClick={() => setStep((x) => Math.min(turns.length - 1, x + 1))}>
              ▶
            </button>
            <button className="btn small ghost" onClick={() => setSpeed((x) => (x >= 4 ? 1 : x * 2))}>
              {speed}×
            </button>
            <span className="num">
              {step + 1}/{turns.length}
            </span>
            <a className="btn small teal" href={`#/report/${sessionId}`}>
              Report
            </a>
          </>
        }
      />
      <div className="main">
        <Iceberg rows={state.rows} fixedTip labels={depthLabels(s.patientSex)} tip={<Speech you={state.student} said={state.patient} />} />
        <aside className="side">
          <div className="card">
            <TrustMeter trust={state.trust} thresholds={s.thresholds} big />
          </div>
          <div className={`card emotion ${state.emotion}`}>
            <span className="label">Mood</span>
            <span className="state">{state.emotion}</span>
          </div>
          <div className="card" style={{ fontSize: 15 }}>
            {turns.slice(Math.max(0, step - 5), step + 1).map((t) => (
              <p key={t.index} style={{ margin: '0 0 8px' }}>
                <b className="mono" style={{ fontSize: 12 }}>
                  {t.role === 'student' ? 'STUDENT' : 'PATIENT'}
                </b>{' '}
                {t.text}
              </p>
            ))}
          </div>
        </aside>
      </div>
    </div>
  );
}
