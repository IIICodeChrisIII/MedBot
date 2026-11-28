import { useEffect, useRef, useState } from 'react';
import { api, fmtClock, go, type CommunicationReport, type Reflection, type ReportResponse, type Report as R } from '../api';
import { FlagMark, Iceberg, KeyMark, Speech, TopBar, chipTier, depthLabels, type BergChip } from '../components';
import { VERDICT_LABELS } from '../../engine/reflect';
import { SKILL_LABELS } from '../../engine/coach';
import { BADGES, levelInfo, recordSession, totalXp, type SessionRecord } from '../../engine/learner';
import { loadProfile, saveProfile } from '../learner-store';
import { STATIONS } from '../../engine/station';

/** "The water drains away": what the student found and what stayed hidden, with coaching notes. */
export function Report({ sessionId }: { sessionId: string }) {
  const [data, setData] = useState<ReportResponse | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [stage, setStage] = useState<'loading' | 'diagnose' | 'report'>('loading');
  const [phase, setPhase] = useState(0); // 0 water, 1 draining, 2 chips flipped, 3 notes
  const [showTruth, setShowTruth] = useState(false);
  const [comm, setComm] = useState<CommunicationReport | null>(null);
  const [note, setNote] = useState<{ note: string; source: string } | null>(null);
  const [xp, setXp] = useState<{ record: SessionRecord; before: number; after: number; badges: string[] } | null>(null);
  const started = useRef(false);

  useEffect(() => {
    api
      .report(sessionId)
      .then((d) => {
        setData(d);
        setStage(needsDiagnosis(d) ? 'diagnose' : 'report');
      })
      .catch((e) => setErr((e as Error).message));
  }, [sessionId]);

  // Drain animation, then the slower extras (communication coach, clinical note).
  useEffect(() => {
    if (stage !== 'report' || started.current) return;
    started.current = true;
    setTimeout(() => setPhase(1), 700);
    setTimeout(() => setPhase(2), 2600);
    setTimeout(() => setPhase(3), 3300);
    api.communication(sessionId).then(setComm).catch(() => undefined);
    api.note(sessionId).then(setNote).catch(() => undefined);
  }, [stage, sessionId]);

  // Record the interview in the learner profile (again when the communication scores arrive).
  useEffect(() => {
    if (stage !== 'report' || !data || data.snapshot.studentTurns === 0) return;
    const before = loadProfile();
    const skills = comm ? Object.fromEntries(comm.ratings.map((r) => [r.skill, r.score])) : undefined;
    const { profile, record, newBadges } = recordSession(before, data.outcome, {
      skills,
      viva: data.viva?.score,
      calibrated: data.calibration ? data.calibration.verdict === 'calibrated' : undefined,
    });
    saveProfile(profile);
    setXp((old) => ({ record, before: old?.before ?? totalXp(before), after: totalXp(profile), badges: [...new Set([...(old?.badges ?? []), ...newBadges])] }));
  }, [stage, data, comm]);

  if (err) return <div className="page"><TopBar /><div className="notice err">{err}</div></div>;
  if (!data || stage === 'loading') return <div className="page"><TopBar /><p className="muted">Draining the water…</p></div>;
  if (stage === 'diagnose')
    return (
      <Diagnose
        sessionId={sessionId}
        name={data.snapshot.patientName.split(' ')[0]!}
        previous={data.reflection}
        onDone={async () => {
          setData(await api.report(sessionId));
          setStage('report');
        }}
      />
    );

  const rep: R = data.report;
  const rows: BergChip[][] = [1, 2, 3].map((d) =>
    rep.chips
      .filter((c) => c.depth === d)
      .map((c) => ({
        key: `${c.factId}:${c.level}`,
        label: c.label,
        state: phase < 2 && c.state === 'missed' ? 'hidden' : c.state === 'missed' ? 'missed' : c.state === 'volunteered' ? 'volunteered' : 'found',
        tier: chipTier(c),
        title: [c.redFlag ? 'Red flag' : c.key ? 'Key fact' : '', c.t != null ? `found at ${fmtClock(c.t)}` : 'not found', c.why ? `Why it matters: ${c.why}` : ''].filter(Boolean).join(' · '),
      })),
  );
  const c = rep.counts;
  const s = data.snapshot;
  const flags = data.outcome.redFlags;
  const flagsFound = flags.filter((f) => f.found).length;
  const viva = data.viva;
  const verdictClass = viva?.verdict === 'correct' ? 'good' : viva?.verdict === 'partly' ? 'mid' : viva ? 'bad' : '';
  return (
    <div className="page">
      <TopBar
        left={
          <>
            <b>Report</b>
            <span>{rep.patient}</span>
            <span className="hide-sm">{rep.persona}</span>
            <span className="num">{fmtClock(rep.durationMs)}</span>
            {data.station !== 'practice' ? <span className="tag teal">{STATIONS[data.station].label}</span> : null}
          </>
        }
        right={
          <>
            <a className="btn small hide-sm" href={`/api/sessions/${sessionId}/history`} download>
              Export history (JSON)
            </a>
            <a className="btn small ghost hide-sm" href={`/api/sessions/${sessionId}/export`} download>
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
            <Iceberg rows={rows} drained={phase >= 1} className="focus" labels={depthLabels(s.patientSex)} tip={<Speech said={s.tip.patient} />} />
            <p className="legend">
              <span className="lf">you found it</span>
              <span className="lv">came up by itself</span>
              <span className="lm">still hidden</span>
              <span className="lr">
                <FlagMark className="mk-inline" />
                red flag
              </span>
              <span className="lk">
                <KeyMark className="mk-inline" />
                key fact
              </span>
            </p>
          </div>
          <div className="coach">
            <p className="label">Coaching notes</p>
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

        <div className="cards3">
          {data.reflection ? (
            <div className="card">
              <p className="label">
                Your diagnosis{viva ? <> · <span className="num">{viva.score}/100</span></> : null}
              </p>
              <blockquote className="yours">
                {data.reflection.differential || '(none given)'}
                {data.reflection.reasoning ? `\n\nWhat points to it: ${data.reflection.reasoning}` : ''}
              </blockquote>
              {viva ? <p style={{ margin: 0, fontSize: 16 }}>{viva.feedback}</p> : null}
              {data.calibration ? <p className={`calib ${data.calibration.verdict}`}>{data.calibration.message}</p> : null}
            </div>
          ) : null}
          {data.sprint ? (
            <div className="card">
              <p className="label">Red-flag sprint</p>
              <p className="bigstat">
                {data.sprint.found}
                <small>/{data.sprint.total} red flags</small>
              </p>
              <p className="muted" style={{ margin: 0 }}>
                {data.sprint.found === data.sprint.total ? `All found in ${fmtClock(data.sprint.elapsedMs)}: +${data.sprint.bonus} XP time bonus.` : 'Find them all to earn the time bonus.'}
              </p>
            </div>
          ) : null}
          {xp ? <XpCard xp={xp} /> : null}
        </div>

        <div className="tiles">
          <div className="tile" title={viva?.feedback}>
            <span className="label">Diagnosis</span>
            <span className={`v ${verdictClass}`}>
              {viva ? viva.score : '–'}
              {viva ? <small>/100</small> : null}
            </span>
            <span className={`sub ${verdictClass}`}>{viva ? (viva.verdict ? VERDICT_LABELS[viva.verdict] : 'graded') : 'not given'}</span>
          </div>
          <div className="tile" title={flags.map((f) => `${f.found ? '✓' : '✗'} ${f.label}`).join('\n')}>
            <span className="label">Red flags found</span>
            <span className={`v ${flags.length ? (flagsFound === flags.length ? 'good' : 'bad') : ''}`}>
              {flags.length ? flagsFound : '–'}
              {flags.length ? <small>/{flags.length}</small> : null}
            </span>
            <span className={`sub ${flags.length && flagsFound < flags.length ? 'bad' : ''}`}>
              {!flags.length ? 'none in this case' : flagsFound === flags.length ? 'all checked' : `${flags.length - flagsFound} missed`}
            </span>
          </div>
          <div className="tile">
            <span className="label">Facts found</span>
            <span className="v">
              {c.factsFound}
              <small>/{c.factsTotal}</small>
            </span>
            <span className="sub">
              {c.factsPartial} partly, {c.factsMissed} missed
            </span>
          </div>
          <div className="tile">
            <span className="label">Empathy</span>
            <span className="v">{c.empathy}</span>
            <span className="sub">empathic statements</span>
          </div>
        </div>

        <Communication comm={comm} />

        <div className="card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <p className="label" style={{ margin: 0 }}>
              Clinical note, from what you found {note?.source === 'llm' ? '(drafted by the tutor)' : ''}
            </p>
            <span style={{ display: 'flex', gap: 8 }}>
              <button className="btn small ghost" disabled={!note} onClick={() => note && navigator.clipboard?.writeText(note.note)}>
                Copy
              </button>
              <a className="btn small" href={`/api/sessions/${sessionId}/fhir`} download>
                FHIR Composition (JSON)
              </a>
            </span>
          </div>
          {note ? <pre className="note">{note.note}</pre> : <p className="muted">Writing the note…</p>}
          <p className="muted" style={{ fontSize: 13.5, margin: 0 }}>
            Built only from what you elicited: structured case in, structured history out. The export has the shape of a FHIR R4 Composition (teaching artefact, not a validated resource).
          </p>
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

/**
 * The diagnosis step comes before the report whenever the student talked to the patient and has not yet given a
 * diagnosis for this ending (after "Continue interview" and a new end, it is asked again, with the old answer filled in).
 */
function needsDiagnosis(d: ReportResponse): boolean {
  if (d.snapshot.studentTurns === 0) return false;
  if (!d.reflection) return true;
  return d.snapshot.endedAt != null && d.reflection.at < d.snapshot.endedAt;
}

/** After "End interview", before the water drains: what do you think is wrong? Graded, counts towards the score. */
function Diagnose({ sessionId, name, previous, onDone }: { sessionId: string; name: string; previous: Reflection | null; onDone: () => Promise<void> }) {
  const [dx, setDx] = useState(previous?.differential ?? '');
  const [why, setWhy] = useState(previous?.reasoning ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="page">
      <TopBar left={<b>Your diagnosis</b>} />
      <form
        className="reflect"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!dx.trim() || busy) return;
          setBusy(true);
          setErr(null);
          try {
            await api.diagnose(sessionId, dx.trim(), why.trim());
            await onDone();
          } catch (e2) {
            setErr((e2 as Error).message);
            setBusy(false);
          }
        }}
      >
        <p className="kicker">Before the water drains</p>
        <h2>What do you think is wrong with {name}?</h2>
        <label className="q" htmlFor="dx">
          Your diagnosis
        </label>
        <input id="dx" type="text" autoFocus autoComplete="off" maxLength={300} value={dx} onChange={(e) => setDx(e.target.value)} placeholder="Your working diagnosis" />
        <label className="q" htmlFor="why">
          What points to it? <span className="muted">(optional, earns extra points)</span>
        </label>
        <textarea id="why" rows={4} maxLength={1500} value={why} onChange={(e) => setWhy(e.target.value)} placeholder={'What you found in the interview that supports it, and how urgent it is.'} />
        <div>
          <button className="btn primary big" type="submit" disabled={!dx.trim() || busy}>
            {busy ? 'Grading your diagnosis…' : 'Show my report'}
          </button>
        </div>
        {err ? <div className="notice err">{err}</div> : null}
        <p className="muted" style={{ fontSize: 14, margin: 0 }}>
          Your diagnosis is graded against the case and counts towards your score. Only what you found in the interview counts as evidence.
        </p>
      </form>
    </div>
  );
}

function Communication({ comm }: { comm: CommunicationReport | null }) {
  return (
    <div className="card">
      <p className="label" style={{ margin: '0 0 8px' }}>
        How you communicated (Calgary-Cambridge)
      </p>
      {!comm ? (
        <p className="muted">The tutor is reading your interview…</p>
      ) : (
        <>
          <div className="skills">
            {comm.ratings.map((r) => (
              <div className="skill" key={r.skill}>
                <span className="pips" aria-label={`${r.score} of 2`}>
                  <i className={r.score >= 1 ? 'on' : ''} />
                  <i className={r.score >= 2 ? 'on' : ''} />
                </span>
                <div>
                  <b>{SKILL_LABELS[r.skill].label}</b>
                  {r.evidence ? <span className="ev">“{r.evidence}”</span> : null}
                  <span className="tip">{r.tip}</span>
                </div>
              </div>
            ))}
          </div>
          {comm.missedCues.length ? (
            <>
              <p className="label" style={{ margin: '14px 0 8px' }}>
                Missed moments
              </p>
              <div className="cues">
                {comm.missedCues.map((m) => (
                  <div className="cue" key={m.turn}>
                    <span className="pt">Patient: “{m.patientCue}”</span>
                    <span className="st">You: “{m.studentReply}”</span>
                    <span className="better">Try: {m.better}</span>
                  </div>
                ))}
              </div>
            </>
          ) : null}
        </>
      )}
    </div>
  );
}

function XpCard({ xp }: { xp: { record: SessionRecord; before: number; after: number; badges: string[] } }) {
  const b = xp.record.xp;
  const lv = levelInfo(xp.after);
  const before = levelInfo(xp.before);
  const parts: [string, number][] = [
    ['Interview', b.complete],
    ['History covered', b.coverage],
    ['Red flags', b.safety],
    ['Communication', b.communication],
    ['Honest self-check', b.reflection],
    ['Diagnosis', b.diagnosis],
    ['Station', b.station],
    ['Hints', b.hints],
  ];
  return (
    <div className="card xpcard">
      <p className="label">
        Progress · <a href="#/learn">see all</a>
      </p>
      <p className="bigstat">
        +{b.total}
        <small> XP</small>
      </p>
      <ul className="xpparts">
        {parts
          .filter(([, v]) => v !== 0)
          .map(([k, v]) => (
            <li key={k}>
              <span>{k}</span>
              <span className="num">{v > 0 ? `+${v}` : v}</span>
            </li>
          ))}
      </ul>
      <LevelBar xp={xp.after} />
      {lv.level > before.level ? <p className="levelup">Level {lv.level}: {lv.title}</p> : null}
      {xp.badges.length ? (
        <div className="tags" style={{ marginTop: 8 }}>
          {xp.badges.map((id) => (
            <span key={id} className="badge new">
              {BADGES.find((x) => x.id === id)?.label ?? id}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function LevelBar({ xp }: { xp: number }) {
  const lv = levelInfo(xp);
  return (
    <div className="levelbar">
      <div className="top">
        <span>
          Level <b className="num">{lv.level}</b> · {lv.title}
        </span>
        <span className="num muted">
          {xp - lv.floor}/{lv.next - lv.floor} XP
        </span>
      </div>
      <div className="bar" aria-hidden="true">
        <span style={{ width: `${Math.round(lv.progress * 100)}%` }} />
      </div>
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
