import { Fragment, useEffect, useState } from 'react';
import { useSessionStream, fmtClock } from '../api';
import { Iceberg, MoodFace, Speech, TopBar, TrustMeter, snapshotRows, depthLabels, latencyClass } from '../components';

/** Teacher / judges view: the iceberg fills in live while the student talks. */
export function Board({ sessionId }: { sessionId: string }) {
  const { view, idle, connected } = useSessionStream(sessionId);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((x) => x + 1), 1000);
    return () => clearInterval(t);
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
            {s.status === 'ended' ? (
              <a className="btn small teal" href={`#/report/${s.sessionId}`}>
                Report
              </a>
            ) : null}
          </>
        }
      />
      <div className="main">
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
          {s.lastDeltas.length > 0 ? (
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
      </div>
    </div>
  );
}
