import { Fragment, useEffect, useState } from 'react';
import { useSessionStream, fmtClock } from '../api';
import { Iceberg, MoodFace, Speech, TopBar, TrustMeter, snapshotRows, depthLabels, latencyClass } from '../components';
import { EngineTrace } from '../trace-panel';

const TRACE_KEY = 'medbot.trace';
function traceStored(): boolean {
  try {
    return localStorage.getItem(TRACE_KEY) !== '0';
  } catch {
    return true;
  }
}

/** Teacher / judges view: the iceberg fills in live while the student talks. */
export function Board({ sessionId }: { sessionId: string }) {
  const { view, idle, connected } = useSessionStream(sessionId);
  const [, tick] = useState(0);
  // Engine trace column (on by default): the button in the top bar or E toggles it.
  const [trace, setTrace] = useState(traceStored);
  const toggleTrace = () =>
    setTrace((v) => {
      try {
        localStorage.setItem(TRACE_KEY, v ? '0' : '1');
      } catch {
        /* private mode */
      }
      return !v;
    });
  useEffect(() => {
    const t = setInterval(() => tick((x) => x + 1), 1000);
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.ctrlKey || e.metaKey || e.altKey || (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)))) return;
      if (e.key === 'e' || e.key === 'E') toggleTrace();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      clearInterval(t);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  if (!view) {
    return (
      <div className="board">
        <TopBar left={<span>Live board</span>} right={<span>{connected ? 'connected' : 'connecting…'}</span>} />
        <div className="big-empty">
          <div>
            <h2>Waiting for an interview…</h2>
            <p>{idle ? 'Start an interview on the main screen. This window follows it automatically.' : ''}</p>
          </div>
        </div>
      </div>
    );
  }
  const s = view.snapshot;
  const flags = s.flags.slice(-6).reverse();
  return (
    <div className="board">
      <TopBar
        left={
          <>
            <b>
              {s.patientName}, {s.patientAge}
            </b>
            <span>{s.personaLabel}</span>
            <span>{s.mode} mode</span>
            {s.status === 'ended' ? <span className="tag red">ended</span> : null}
          </>
        }
        right={
          <>
            <span className="num">{fmtClock((s.endedAt ?? Date.now()) - s.startedAt)}</span>
            <span className={`hud ${latencyClass(s.latency.median)}`}>
              median reply <b className="num">{s.latency.median != null ? `${s.latency.median} ms` : '–'}</b>
            </span>
            <span className="num">
              {s.counts.revealed}/{s.counts.total} found
            </span>
            <span className="num">${s.costUsd.toFixed(3)}</span>
            <button type="button" className={`btn small${trace ? ' teal' : ''}`} onClick={toggleTrace} title="Show what the engine decided for each question (E)" aria-pressed={trace}>
              Engine
            </button>
            {s.status === 'ended' ? (
              <a className="btn small teal" href={`#/report/${s.sessionId}`}>
                Report
              </a>
            ) : null}
          </>
        }
      />
      <div className={`main${trace ? ' with-trace' : ''}`}>
        <Iceberg rows={snapshotRows(s)} fixedTip labels={depthLabels(s.patientSex)} tip={<Speech you={s.tip.student} said={s.tip.patient} />} />
        <aside className="side">
          <div className="card">
            <TrustMeter trust={s.trust} thresholds={s.thresholds} big />
          </div>
          <div className={`card emotion ${s.emotion}`}>
            <MoodFace mood={s.emotion} sex={s.patientSex} caseId={s.caseId} age={s.patientAge} />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span className="label">Mood</span>
              <span className="state">{s.emotionLabel}</span>
            </div>
          </div>
          {!trace && s.lastDeltas.length > 0 ? (
            <div className="card">
              <p className="label" style={{ margin: '0 0 6px' }}>
                Last question
              </p>
              <div className="deltas">
                {s.lastDeltas.map((d, i) => (
                  <span key={i} className={d.amount > 0 ? 'up' : d.amount < 0 ? 'down' : ''}>
                    {d.amount > 0 ? '▲' : d.amount < 0 ? '▼' : '·'} {d.reason} {d.amount !== 0 ? `${d.amount > 0 ? '+' : ''}${d.amount}` : ''}
                  </span>
                ))}
              </div>
            </div>
          ) : null}
          <div className="card">
            <p className="label" style={{ margin: '0 0 6px' }}>
              Fact ledger
            </p>
            <div className="flaglist">
              {flags.length === 0 ? <div className="f ok">No contradictions or leaks so far.</div> : null}
              {flags.map((f, i) => (
                <div className="f" key={i}>
                  <b className="mono" style={{ fontSize: 12 }}>
                    {f.type.replace('_', ' ').toUpperCase()}
                  </b>{' '}
                  {f.text}
                </div>
              ))}
            </div>
            {s.ledger.length > 0 ? (
              <dl className="kv" style={{ marginTop: 10 }}>
                {s.ledger.slice(-8).map((e) => (
                  <Fragment key={e.key}>
                    <dt>{e.key.replace(/_/g, ' ')}</dt>
                    <dd>{e.value}</dd>
                  </Fragment>
                ))}
              </dl>
            ) : null}
          </div>
          <p className="label" style={{ margin: 0 }}>
            {s.provider.kind === 'mock' ? 'offline engine' : s.provider.model}
            {s.provider.realtimeModel ? ` · ${s.provider.realtimeModel}` : ''} · prompts {s.promptVersion}
          </p>
        </aside>
        {trace ? <EngineTrace s={s} /> : null}
      </div>
    </div>
  );
}
