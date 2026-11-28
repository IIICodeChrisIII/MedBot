import { useEffect, useState } from 'react';
import { api, fmtClock, go, type Report as R } from '../api';
import { Iceberg, Speech, TopBar, depthLabels, type BergChip } from '../components';

/** "The water drains away": what the student found and what stayed hidden, with coaching notes. */
export function Report({ sessionId }: { sessionId: string }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof api.report>> | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [phase, setPhase] = useState(0); // 0 water, 1 draining, 2 chips flipped, 3 notes
  const [showTruth, setShowTruth] = useState(false);

  useEffect(() => {
    api
      .report(sessionId)
      .then((d) => {
        setData(d);
        setTimeout(() => setPhase(1), 700);
        setTimeout(() => setPhase(2), 2600);
        setTimeout(() => setPhase(3), 3300);
      })
      .catch((e) => setErr((e as Error).message));
  }, [sessionId]);

  if (err) return <div className="page"><TopBar /><div className="notice err">{err}</div></div>;
  if (!data) return <div className="page"><TopBar /><p className="muted">Draining the water…</p></div>;

  const rep: R = data.report;
  const rows: BergChip[][] = [1, 2, 3].map((d) =>
    rep.chips
      .filter((c) => c.depth === d)
      .map((c) => ({
        key: `${c.factId}:${c.level}`,
        label: c.label,
        state: phase < 2 && c.state === 'missed' ? 'hidden' : c.state === 'missed' ? 'missed' : c.state === 'volunteered' ? 'volunteered' : 'found',
        redFlag: c.redFlag && c.state === 'missed' && phase >= 2,
        title: c.t != null ? `found at ${fmtClock(c.t)}` : 'not found',
      })),
  );
  const c = rep.counts;
  const s = data.snapshot;
  return (
    <div className="page">
      <TopBar
        left={
          <>
            <b>Report</b>
            <span>{rep.patient}</span>
            <span>{rep.persona}</span>
            <span className="num">{fmtClock(rep.durationMs)}</span>
          </>
        }
        right={
          <>
            <a className="btn small" href={`/api/sessions/${sessionId}/history`} download>
              Export history (JSON)
            </a>
            <a className="btn small ghost" href={`/api/sessions/${sessionId}/export`} download>
              Full session
            </a>
            <button
              className="btn small"
              onClick={async () => {
                const r = await api.resume(sessionId).catch((e) => setErr((e as Error).message));
                if (r) go(`interview/${r.id}`);
              }}
            >
              Continue interview
            </button>
            <a className="btn small primary" href="#/">
              New interview
            </a>
          </>
        }
      />
      <main className="report">
        <h2>At the end, the water drains away.</h2>
        {rep.redFlagsMissed.map((r) => (
          <div className="redflag" key={r.factId}>
            <b>Red flag missed</b>
            <span>
              {r.label}: {r.why}
            </span>
          </div>
        ))}
        <div className="split">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 }}>
            <Iceberg rows={rows} drained={phase >= 1} labels={depthLabels(s.patientSex)} tip={<Speech said={s.tip.patient} />} />
            <p className="legend">
              <span className="lf">you found it</span>
              <span className="lv">came up by itself</span>
              <span className="lm">still hidden</span>
            </p>
          </div>
          <div className="coach">
            <p className="label">Coaching notes{rep.notesSource === 'llm' ? '' : ''}</p>
            {rep.notes.map((n, i) => (
              <div key={i} className={`cn ${n.kind} ${phase >= 3 ? 'show' : ''}`} style={{ transitionDelay: `${i * 120}ms` }}>
                <span className="mk">{n.kind === 'bad' ? '!' : n.kind === 'good' ? '✓' : '?'}</span>
                <span>
                  <b>{n.title}.</b> {n.text}
                </span>
              </div>
            ))}
            {rep.notes.length === 0 ? <p className="muted">No notes: ask a few questions first.</p> : null}
          </div>
        </div>
        <div className="tiles">
          <div className="tile">
            <span className="label">Facts found</span>
            <span className="v">
              {c.factsFound}
              <small>/{c.factsTotal}</small>
            </span>
            <span className="muted" style={{ fontSize: 14 }}>
              {c.factsPartial} partly, {c.factsMissed} missed
            </span>
          </div>
          <div className="tile">
            <span className="label">Open : closed</span>
            <span className="v">
              {c.openQuestions}
              <small> : {c.closedQuestions}</small>
            </span>
          </div>
          <div className="tile">
            <span className="label">Empathy</span>
            <span className="v">{c.empathy}</span>
          </div>
          <div className="tile">
            <span className="label">Jargon</span>
            <span className={`v ${c.jargon ? 'bad' : ''}`}>{c.jargon}</span>
          </div>
          <div className="tile">
            <span className="label">Interruptions</span>
            <span className={`v ${c.interruptions ? 'bad' : ''}`}>{c.interruptions}</span>
          </div>
          <div className="tile">
            <span className="label">Median reply</span>
            <span className="v">
              {rep.latency.median != null ? rep.latency.median : '–'}
              <small> ms</small>
            </span>
          </div>
        </div>
        <TrustSpark timeline={rep.trustTimeline} thresholds={s.thresholds.map((t) => t.trust)} />
        <div>
          <button className="btn small ghost" onClick={() => setShowTruth((x) => !x)}>
            {showTruth ? 'Hide' : 'Show'} the full case (teacher view)
          </button>
          {showTruth ? (
            <div className="card" style={{ marginTop: 10 }}>
              <p>
                <b>Hidden diagnosis:</b> {data.hiddenDiagnosis}
              </p>
              <dl className="kv">
                {data.truths.map((t) => (
                  <div key={t.id} style={{ display: 'contents' }}>
                    <dt>{t.category.replace(/_/g, ' ')}</dt>
                    <dd>{t.truth}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ) : null}
        </div>
      </main>
    </div>
  );
}

function TrustSpark({ timeline, thresholds }: { timeline: { t: number; trust: number; emotion: string }[]; thresholds: number[] }) {
  if (timeline.length < 2) return null;
  const n = timeline.length - 1;
  const pts = timeline.map((p, i) => `${(i / n) * 100},${100 - p.trust}`).join(' ');
  return (
    <div className="card">
      <p className="label" style={{ margin: '0 0 6px' }}>
        Trust over the interview
      </p>
      <svg className="spark" viewBox="0 0 100 100" preserveAspectRatio="none" aria-label="Trust over time">
        <rect className="band" x="0" y="0" width="100" height="50" opacity="0.5" />
        {[...new Set(thresholds)].map((t) => (
          <line key={t} className="thr" x1="0" x2="100" y1={100 - t} y2={100 - t} />
        ))}
        <polyline className="ln" points={pts} />
      </svg>
    </div>
  );
}
