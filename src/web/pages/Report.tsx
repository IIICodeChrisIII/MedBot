import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, fmtClock, go, type CommunicationReport, type Reflection, type ReportResponse, type Report as R } from '../api';
import { FlagMark, Iceberg, KeyMark, TopBar, chipTier, depthLabels, type BergChip } from '../components';
import { VERDICT_LABELS } from '../../engine/reflect';
import { SKILL_LABELS } from '../../engine/coach';
import { BADGES, levelInfo, recordSession, totalXp, type SessionRecord } from '../../engine/learner';
import { loadProfile, saveProfile } from '../learner-store';
import { STATIONS } from '../../engine/station';
import { TextureOrb } from '../texture-orb';

type Step = 1 | 2 | 3;
type Filter = 'focus' | 'all';
type Note = R['notes'][number];
type ReportChip = R['chips'][number];
type XpState = { record: SessionRecord; before: number; after: number; badges: string[] };
type NoteData = { note: string; source: string; fhir?: unknown };

const STEPS: { n: Step; title: string; sub: string }[] = [
  { n: 1, title: 'The Reveal', sub: 'Iceberg & safety flags' },
  { n: 2, title: 'How you communicated', sub: 'Calgary-Cambridge & trust' },
  { n: 3, title: 'Clinical note & next steps', sub: 'FHIR export, case truth & XP' },
];

const clampStep = (n: number) => Math.min(3, Math.max(1, n)) as Step;

/**
 * "The water drains away": what the student found and what stayed hidden, in three short steps (the reveal, how
 * they communicated, the clinical note and progress), so each fits on one laptop screen.
 */
export function Report({ sessionId }: { sessionId: string }) {
  const [data, setData] = useState<ReportResponse | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [stage, setStage] = useState<'loading' | 'diagnose' | 'report'>('loading');
  const [phase, setPhase] = useState(0); // 0 water, 1 draining, 2 chips flipped, 3 notes
  const [comm, setComm] = useState<CommunicationReport | null>(null);
  const [note, setNote] = useState<NoteData | null>(null);
  const [xp, setXp] = useState<XpState | null>(null);
  const [step, setStep] = useState<Step>(1);
  // Step 1 state lives here, so it survives a trip to step 2 and back.
  const [filter, setFilter] = useState<Filter>('focus');
  const [selected, setSelected] = useState<string | null>(null);
  const [openFlag, setOpenFlag] = useState<string | null | undefined>(undefined); // undefined: the first missed flag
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

  // ← / → walk through the steps (never while typing in a field).
  useEffect(() => {
    if (stage !== 'report') return;
    const on = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.defaultPrevented) return;
      const el = e.target instanceof HTMLElement ? e.target : null;
      if (el && (el.isContentEditable || el.closest('input, textarea, select'))) return;
      e.preventDefault();
      setStep((s) => clampStep(s + (e.key === 'ArrowRight' ? 1 : -1)));
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [stage]);

  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [step]);

  if (err) return <div className="page"><TopBar /><div className="notice err">{err}</div></div>;
  if (!data || stage === 'loading')
    return (
      <div className="page dxpage">
        <TopBar />
        <main className="dxwrap">
          <p className="dxloading">Draining the water…</p>
        </main>
      </div>
    );
  if (stage === 'diagnose')
    return (
      <Diagnose
        sessionId={sessionId}
        name={data.snapshot.patientName.split(' ')[0]!}
        caseId={data.snapshot.caseId}
        previous={data.reflection}
        onDone={async () => {
          setData(await api.report(sessionId));
          setStage('report');
        }}
      />
    );

  const rep: R = data.report;
  // The red-flag coaching notes come first (the engine adds them first, all 'bad'; the tutor's rewrite keeps the
  // order). They are shown once, in the safety checklist; the other notes go to step 2.
  const k = rep.redFlagsMissed.length;
  const lead = rep.notes.slice(0, k);
  const flagNotesMatch = k > 0 && lead.length === k && lead.every((n) => n.kind === 'bad');
  const flagNotes = new Map<string, Note>(flagNotesMatch ? rep.redFlagsMissed.map((r, i) => [r.factId, lead[i]!]) : []);
  const otherNotes = flagNotesMatch ? rep.notes.slice(k) : rep.notes.filter((n) => n.title !== 'Warning sign missed');

  return (
    <div className="page reportpage">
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
            <ExportMenu sessionId={sessionId} />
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
      <main className="report2">
        <Stepper step={step} onStep={(n) => setStep(clampStep(n))} />
        {step === 1 ? (
          <RevealStep
            data={data}
            phase={phase}
            filter={filter}
            setFilter={setFilter}
            selected={selected}
            setSelected={setSelected}
            openFlag={openFlag === undefined ? (rep.redFlagsMissed[0]?.factId ?? null) : openFlag}
            setOpenFlag={setOpenFlag}
            flagNotes={flagNotes}
          />
        ) : step === 2 ? (
          <CommunicationStep data={data} comm={comm} notes={otherNotes} />
        ) : (
          <NoteStep data={data} sessionId={sessionId} note={note} xp={xp} />
        )}
      </main>
    </div>
  );
}

/* ---------------------------------------------------------------- stepper and export menu */

function Stepper({ step, onStep }: { step: Step; onStep: (n: number) => void }) {
  return (
    <nav className="stepper" aria-label="Report steps">
      <ol>
        {STEPS.map((s) => {
          const on = s.n === step;
          const done = s.n < step;
          return (
            <li key={s.n}>
              <button type="button" className={`stepbtn ${on ? 'on' : ''} ${done ? 'done' : ''}`} aria-current={on ? 'step' : undefined} onClick={() => onStep(s.n)}>
                <span className="n" aria-hidden="true">
                  {done ? '✓' : s.n}
                </span>
                <span className="txt">
                  <b>
                    <span className="hide-sm">Step {s.n} · </span>
                    {s.title}
                  </b>
                  <small>{s.sub}</small>
                </span>
              </button>
            </li>
          );
        })}
      </ol>
      <div className="stepnav">
        <button type="button" className="btn small ghost" disabled={step === 1} onClick={() => onStep(step - 1)} title="Previous step (←)">
          ← Back
        </button>
        <button type="button" className="btn small teal" disabled={step === 3} onClick={() => onStep(step + 1)} title="Next step (→)">
          Next step →
        </button>
      </div>
    </nav>
  );
}

function ExportMenu({ sessionId }: { sessionId: string }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (ref.current?.open && !ref.current.contains(e.target as Node)) ref.current.open = false;
    };
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, []);
  const shut = () => ref.current && (ref.current.open = false);
  return (
    <details className="menu hide-sm" ref={ref}>
      <summary className="btn small ghost">Export ▾</summary>
      <div className="menu-pop" role="menu">
        <a role="menuitem" href={`/api/sessions/${sessionId}/history`} download onClick={shut}>
          History (JSON)
        </a>
        <a role="menuitem" href={`/api/sessions/${sessionId}/export`} download onClick={shut}>
          Full session
        </a>
        <a role="menuitem" href={`/api/sessions/${sessionId}/fhir`} download onClick={shut}>
          FHIR Composition (JSON)
        </a>
      </div>
    </details>
  );
}

/* ---------------------------------------------------------------- step 1: the reveal */

/**
 * Focus view of the iceberg: everything the student found, the red flags (a missed flag with two levels shows only
 * its deeper, concrete level), the trust-gated depth and the key facts. Routine facts that stayed hidden fold away.
 */
function inFocus(c: ReportChip, deepestMissedFlag: Map<string, number>): boolean {
  if (c.state !== 'missed') return true;
  if (c.redFlag) return deepestMissedFlag.get(c.factId) === c.level;
  return c.depth === 3 || c.key;
}

function RevealStep(props: {
  data: ReportResponse;
  phase: number;
  filter: Filter;
  setFilter: (f: Filter) => void;
  selected: string | null;
  setSelected: (k: string | null) => void;
  openFlag: string | null;
  setOpenFlag: (id: string | null) => void;
  flagNotes: Map<string, Note>;
}) {
  const { data, phase, filter, selected, openFlag } = props;
  const rep = data.report;
  const s = data.snapshot;
  const labels = depthLabels(s.patientSex);

  const deepestMissedFlag = new Map<string, number>();
  for (const c of rep.chips) if (c.redFlag && c.state === 'missed') deepestMissedFlag.set(c.factId, Math.max(deepestMissedFlag.get(c.factId) ?? 0, c.level));

  let folded = 0;
  const shown = [1, 2, 3].map((d) => {
    const all = rep.chips.filter((c) => c.depth === d);
    const vis = filter === 'all' ? all : all.filter((c) => inFocus(c, deepestMissedFlag));
    folded += all.length - vis.length;
    return { vis, hidden: all.length - vis.length };
  });
  const rows: BergChip[][] = shown.map(({ vis }) =>
    vis.map((c) => ({
      key: `${c.factId}:${c.level}`,
      factId: c.factId,
      label: c.label,
      state: phase < 2 && c.state === 'missed' ? 'hidden' : c.state === 'missed' ? 'missed' : c.state === 'volunteered' ? 'volunteered' : 'found',
      tier: chipTier(c),
      dim: filter === 'all' && c.state === 'missed' && !c.redFlag && !c.key,
      title: [c.redFlag ? 'Red flag' : c.key ? 'Key fact' : '', c.t != null ? `found at ${fmtClock(c.t)}` : 'not found', 'click for details'].filter(Boolean).join(' · '),
    })),
  );
  const extras = shown.map(({ hidden }) =>
    filter === 'focus' && hidden > 0 && phase >= 2 ? (
      <button type="button" className="morepill" onClick={() => props.setFilter('all')} title="Show every fact">
        +{hidden} more
      </button>
    ) : null,
  );
  const sel = selected ? rep.chips.find((c) => `${c.factId}:${c.level}` === selected) : undefined;

  return (
    <div className="stepgrid s1">
      <section className="card bergcard" aria-label="The iceberg">
        <div className="bergbar">
          <p className="label">The water drains away</p>
          <span className="cap above">{labels[0]}</span>
          <span className="bergtools">
            <span className="hint">Click a fact for details</span>
            <span className="seg tiny" role="group" aria-label="Which facts to show">
              <button type="button" aria-pressed={filter === 'focus'} onClick={() => props.setFilter('focus')} title="Found facts, red flags, key facts and the trust-gated depth">
                Focus
              </button>
              <button type="button" aria-pressed={filter === 'all'} onClick={() => props.setFilter('all')}>
                All ({rep.chips.length})
              </button>
            </span>
          </span>
        </div>
        <Iceberg
          rows={rows}
          drained={phase >= 1}
          className="compact"
          labels={labels}
          tip={<TipQuote said={s.tip.patient} />}
          onChipClick={(key) => props.setSelected(selected === key ? null : key)}
          selectedKey={selected}
          highlightFactId={phase >= 2 ? openFlag : null}
          rowExtras={extras}
        />
        <div className="legend">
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
          <span className="fold">
            {filter === 'focus' ? (
              folded > 0 ? (
                <button type="button" className="linkbtn" onClick={() => props.setFilter('all')}>
                  {folded} routine {folded === 1 ? 'fact' : 'facts'} folded · show all
                </button>
              ) : (
                'all facts shown'
              )
            ) : (
              <button type="button" className="linkbtn" onClick={() => props.setFilter('focus')}>
                showing all {rep.chips.length} · focus
              </button>
            )}
          </span>
        </div>
        {sel ? <FactCard chip={sel} data={data} bandLabel={labels[sel.depth] ?? ''} onClose={() => props.setSelected(null)} /> : null}
      </section>

      <div className="s1side">
        <ScoreStrip data={data} />
        <DiagnosisCard data={data} />
        {data.sprint ? (
          <div className="card sprintcard">
            <p className="label">Red-flag sprint</p>
            <p className="bigstat">
              {data.sprint.found}
              <small>/{data.sprint.total}</small>
            </p>
            <p className="muted">
              {data.sprint.found === data.sprint.total ? `All found in ${fmtClock(data.sprint.elapsedMs)}: +${data.sprint.bonus} XP time bonus.` : 'Find them all to earn the time bonus.'}
            </p>
          </div>
        ) : null}
        <SafetyChecklist data={data} open={openFlag} setOpen={props.setOpenFlag} flagNotes={props.flagNotes} show={phase >= 3} />
      </div>
    </div>
  );
}

/** The patient's opening line on the tip: two lines, the rest on request. */
function TipQuote({ said }: { said: string }) {
  const [open, setOpen] = useState(false);
  const long = said.length > 120;
  return (
    <div className={`tipquote ${long && !open ? 'clamped' : ''}`}>
      <div className="bub">
        <span className="q">“{said}”</span>
        {long ? (
          <button type="button" className="qmore" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
            {open ? 'Less' : 'Full quote'}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** What one chip on the iceberg stands for: when it came up, why it matters, what the case says, the trust it needs. */
function FactCard({ chip, data, bandLabel, onClose }: { chip: ReportChip; data: ReportResponse; bandLabel: string; onClose: () => void }) {
  const truth = data.truths.find((t) => t.id === chip.factId)?.truth;
  const trust = data.snapshot.thresholds.find((t) => t.label === chip.label)?.trust;
  const status =
    chip.state === 'found' ? `You found it${chip.t != null ? ` at ${fmtClock(chip.t)}` : ''}` : chip.state === 'volunteered' ? `Came up by itself${chip.t != null ? ` at ${fmtClock(chip.t)}` : ''}` : 'Not found';
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);
  // Wide screens: the card floats over the iceberg, at the end farther from the chosen chip so the chip stays visible.
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<'top' | 'bottom'>(chip.depth === 3 ? 'top' : 'bottom');
  useLayoutEffect(() => {
    const card = ref.current?.closest('.bergcard')?.getBoundingClientRect();
    const sel = ref.current?.closest('.bergcard')?.querySelector('.chip.sel')?.getBoundingClientRect();
    if (card && sel) setAt(sel.top + sel.height / 2 - card.top > card.height / 2 ? 'top' : 'bottom');
  }, [chip]);
  return (
    <div ref={ref} className={`factcard ${chip.state} at-${at}`} role="region" aria-label={`About: ${chip.label}`}>
      <div className="fhead">
        <span className="ftitle">
          {chip.redFlag ? <FlagMark className="mk-inline" /> : chip.key ? <KeyMark className="mk-inline" /> : null}
          <b>{chip.label}</b>
        </span>
        <button type="button" className="btn small ghost" onClick={onClose} aria-label="Close">
          ✕
        </button>
      </div>
      <div className="tags">
        <span className={`tag ${chip.state === 'missed' ? 'red' : chip.state === 'volunteered' ? 'warn' : 'teal'}`}>{status}</span>
        {chip.redFlag ? <span className="tag red">Red flag</span> : chip.key ? <span className="tag teal">Key fact</span> : <span className="tag">Routine fact</span>}
        <span className="tag">
          Band {chip.depth} · {bandLabel}
        </span>
        {trust != null ? <span className="tag warn">Needs trust ≥ {trust}</span> : null}
      </div>
      {chip.why ? (
        <p>
          <b>Why it matters:</b> {chip.why}
        </p>
      ) : null}
      {truth ? (
        <p className="muted">
          <b>In the case:</b> {truth}
        </p>
      ) : null}
    </div>
  );
}

function ScoreStrip({ data }: { data: ReportResponse }) {
  const viva = data.viva;
  const c = data.report.counts;
  const flags = data.outcome.redFlags;
  const found = flags.filter((f) => f.found).length;
  const vc = verdictClass(viva);
  return (
    <div className="tiles mini">
      <div className="tile" title={viva?.feedback}>
        <span className="label">Diagnosis</span>
        <span className={`v ${vc}`}>
          {viva ? viva.score : '–'}
          {viva ? <small>/100</small> : null}
        </span>
        <span className={`sub ${vc}`}>{viva ? (viva.verdict ? VERDICT_LABELS[viva.verdict] : 'graded') : 'not given'}</span>
      </div>
      <div className={`tile ${flags.length && found < flags.length ? 'alert' : ''}`} title={flags.map((f) => `${f.found ? '✓' : '✗'} ${f.label}`).join('\n')}>
        <span className="label">Red flags</span>
        <span className={`v ${flags.length ? (found === flags.length ? 'good' : 'bad') : ''}`}>
          {flags.length ? found : '–'}
          {flags.length ? <small>/{flags.length}</small> : null}
        </span>
        <span className={`sub ${flags.length && found < flags.length ? 'bad' : ''}`}>{!flags.length ? 'none in this case' : found === flags.length ? 'all checked' : `${flags.length - found} missed`}</span>
      </div>
      <div className="tile">
        <span className="label">Facts</span>
        <span className="v">
          {c.factsFound}
          <small>/{c.factsTotal}</small>
        </span>
        <span className="sub">
          {c.factsPartial} partly, {c.factsMissed} missed
        </span>
      </div>
    </div>
  );
}

function verdictClass(viva: ReportResponse['viva']) {
  return viva?.verdict === 'correct' ? 'good' : viva?.verdict === 'partly' ? 'mid' : viva ? 'bad' : '';
}

function DiagnosisCard({ data }: { data: ReportResponse }) {
  const viva = data.viva;
  const r = data.reflection;
  const vc = verdictClass(viva);
  return (
    <div className="card dxcard">
      <div className="dxhead">
        <p className="label">
          Your diagnosis
          {viva?.verdict ? (
            <>
              {' · '}
              <span className={vc}>{VERDICT_LABELS[viva.verdict]}</span>
            </>
          ) : null}
        </p>
        {viva ? <span className={`num ${vc}`}>{viva.score}/100</span> : null}
      </div>
      {r ? (
        <>
          <p className="dx">“{r.differential || '(none given)'}”</p>
          {r.reasoning ? <Reasoning text={r.reasoning} /> : null}
        </>
      ) : (
        <p className="muted">No diagnosis given.</p>
      )}
      {viva ? <p className="examfb">{viva.feedback}</p> : null}
      {data.calibration ? <p className={`calib ${data.calibration.verdict}`}>{data.calibration.message}</p> : null}
    </div>
  );
}

/** The student's reasoning: two lines, the rest on click. */
function Reasoning({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <button type="button" className={`reason ${open ? 'open' : ''}`} onClick={() => setOpen((o) => !o)} aria-expanded={open} title={open ? 'Show less' : 'Show all'}>
      <b>What points to it:</b> {text}
    </button>
  );
}

/** The red flags, once: missed ones as rows that open their reason and light up their chips on the iceberg. */
function SafetyChecklist({ data, open, setOpen, flagNotes, show }: { data: ReportResponse; open: string | null; setOpen: (id: string | null) => void; flagNotes: Map<string, Note>; show: boolean }) {
  const missed = data.report.redFlagsMissed;
  const checked = data.outcome.redFlags.filter((f) => f.found);
  if (data.outcome.redFlags.length === 0 && missed.length === 0)
    return (
      <div className={`card safety ok ${show ? 'show' : ''}`}>
        <p className="safehead">No red flags in this case</p>
        <p className="muted">This patient has no warning signs to rule out; the history itself is the task.</p>
      </div>
    );
  if (missed.length === 0)
    return (
      <div className={`card safety ok ${show ? 'show' : ''}`}>
        <p className="safehead">✓ All safety red flags checked</p>
        <p className="muted">You asked about every warning sign: {checked.map((f) => f.label).join(', ')}.</p>
      </div>
    );
  return (
    <div className={`card safety bad ${show ? 'show' : ''}`}>
      <div className="safetop">
        <span className="safehead">
          Safety checklist · {missed.length} missed
        </span>
        <span className="hint">Click to see it on the iceberg</span>
      </div>
      <ul>
        {missed.map((r) => {
          const isOpen = open === r.factId;
          const n = flagNotes.get(r.factId);
          // The rule note is "You never asked <topic>. <why>": show the first part as the lesson, the why once.
          const lesson = n ? (n.text.includes(r.why) ? n.text.replace(r.why, '').trim() : n.text) : '';
          return (
            <li key={r.factId} className={isOpen ? 'open' : ''}>
              <button type="button" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : r.factId)}>
                <FlagMark className="mk-inline" />
                <span className="lbl">{r.label}</span>
                <span className="chev" aria-hidden="true">
                  {isOpen ? '▾' : '▸'}
                </span>
              </button>
              {isOpen ? (
                <div className="why">
                  {lesson ? <p className="lesson">{lesson}</p> : null}
                  <p>
                    <b>Why it matters:</b> {r.why}
                  </p>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      {checked.length ? <p className="checked">✓ Checked: {checked.map((f) => f.label).join(', ')}</p> : null}
    </div>
  );
}

/* ---------------------------------------------------------------- step 2: communication */

const NOTE_KIND: Record<Note['kind'], string> = { good: 'What worked', bad: 'Missed opportunity', info: 'Try next time' };

function CommunicationStep({ data, comm, notes }: { data: ReportResponse; comm: CommunicationReport | null; notes: Note[] }) {
  const rep = data.report;
  const c = rep.counts;
  return (
    <div className="s2">
      {notes.length ? (
        <div className="takeaways">
          {notes.map((n, i) => (
            <Takeaway key={i} note={n} />
          ))}
        </div>
      ) : (
        <p className="muted">No coaching notes: ask a few questions first.</p>
      )}
      <div className="stepgrid s2main">
        <Communication comm={comm} counts={c} />
        <div className="s2side">
          <MissedMoments comm={comm} />
          <TrustSpark timeline={rep.trustTimeline} thresholds={data.snapshot.thresholds} />
        </div>
      </div>
    </div>
  );
}

/** One coaching note: four lines, the rest on request (long quotes from the patient would otherwise fill the screen). */
function Takeaway({ note }: { note: Note }) {
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const ref = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && !open) setLong(el.scrollHeight > el.clientHeight + 2);
  }, [note.text, open]);
  return (
    <div className={`card take ${note.kind}`}>
      <p className="label">{NOTE_KIND[note.kind]}</p>
      <b>{note.title}</b>
      <p ref={ref} className={open ? 'txt' : 'txt clamp'}>
        {note.text}
      </p>
      {long ? (
        <button type="button" className="linkbtn more" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          {open ? 'Less' : 'More'}
        </button>
      ) : null}
    </div>
  );
}

function Communication({ comm, counts }: { comm: CommunicationReport | null; counts: R['counts'] }) {
  const total = comm ? comm.ratings.reduce((a, r) => a + r.score, 0) : 0;
  const max = comm ? comm.ratings.length * 2 : 0;
  return (
    <section className="card commcard">
      <div className="commhead">
        <div>
          <p className="label">How you communicated (Calgary-Cambridge)</p>
          <p className="commstats">
            {counts.openQuestions} open · {counts.closedQuestions} closed questions · {counts.empathy} empathic {counts.empathy === 1 ? 'statement' : 'statements'}
            {counts.jargon ? ` · ${counts.jargon} jargon` : ''}
            {counts.interruptions ? ` · ${counts.interruptions} interruptions` : ''}
          </p>
        </div>
        {comm ? (
          <span className="commscore num">
            {total}
            <small>/{max}</small>
          </span>
        ) : null}
      </div>
      {!comm ? (
        <p className="muted">The tutor is reading your interview…</p>
      ) : (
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
      )}
    </section>
  );
}

function MissedMoments({ comm }: { comm: CommunicationReport | null }) {
  if (!comm) return null;
  return (
    <section className="card">
      <p className="label">Missed emotional moments</p>
      {comm.missedCues.length ? (
        <div className="moments">
          {comm.missedCues.map((m) => (
            <div className="mcue" key={m.turn}>
              <span className="pt">
                <b>Patient:</b> “{m.patientCue}”
              </span>
              <span className="st">
                <b>You:</b> “{m.studentReply}”
              </span>
              <span className="better">Try: {m.better}</span>
            </div>
          ))}
        </div>
      ) : (
        <p className="good" style={{ margin: 0 }}>
          ✓ No worry or feeling went unanswered.
        </p>
      )}
    </section>
  );
}

/** Trust over the interview, with the trust each hidden layer needs (ticked when it was reached). */
function TrustSpark({ timeline, thresholds }: { timeline: { t: number; trust: number; emotion: string }[]; thresholds: { trust: number; label: string }[] }) {
  if (timeline.length < 2)
    return (
      <section className="card">
        <p className="label">Trust trajectory</p>
        <p className="muted" style={{ margin: 0 }}>
          Too few turns to draw.
        </p>
      </section>
    );
  const n = timeline.length - 1;
  const start = timeline[0]!.trust;
  const end = timeline[n]!.trust;
  const peak = Math.max(...timeline.map((p) => p.trust));
  // The y axis spans the trust that actually occurred (and the thresholds), so the line uses the whole height.
  const lo = Math.max(0, Math.floor((Math.min(...timeline.map((p) => p.trust), ...thresholds.map((t) => t.trust)) - 8) / 10) * 10);
  const y = (v: number) => ((100 - v) / (100 - lo || 1)) * 100;
  const pts = timeline.map((p, i) => `${(i / n) * 100},${y(p.trust)}`).join(' ');
  const groups = [...thresholds.reduce((m, t) => m.set(t.trust, [...(m.get(t.trust) ?? []), t.label.replace(/"/g, '')]), new Map<number, string[]>())].map(([trust, labels]) => ({
    trust,
    labels,
    met: peak >= trust,
  }));
  return (
    <section className="card trustcard">
      <div className="trusthead">
        <p className="label">Trust trajectory</p>
        <span className="num">
          {start} → <b>{end}</b> <small>· peak {peak}</small>
        </span>
      </div>
      <div className="tspark">
        <svg className="spark" viewBox="0 0 100 100" preserveAspectRatio="none" aria-label={`Trust from ${start} to ${end}, peak ${peak}`}>
          <polygon className="area" points={`0,100 ${pts} 100,100`} />
          <polyline className="ln" points={pts} />
        </svg>
        {groups.map((g) => (
          <span key={g.trust} className={`thr ${g.met ? 'met' : ''}`} style={{ top: `${y(g.trust)}%` }}>
            <i className="num">{g.trust}</i>
          </span>
        ))}
        <span className="axis lo num">{lo}</span>
      </div>
      {groups.length ? (
        <ul className="thrlist">
          {groups.map((g) => (
            <li key={g.trust} className={g.met ? 'met' : ''}>
              <span className="num">{g.trust}</span>
              <span>{g.labels.join(' · ')}</span>
              <span className="st">{g.met ? 'reached' : 'not reached'}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/* ---------------------------------------------------------------- step 3: note, truth, progress */

function NoteStep({ data, sessionId, note, xp }: { data: ReportResponse; sessionId: string; note: NoteData | null; xp: XpState | null }) {
  const [view, setView] = useState<'note' | 'fhir'>('note');
  const [copied, setCopied] = useState(false);
  const fhir = note?.fhir != null ? JSON.stringify(note.fhir, null, 2) : null;
  const text = view === 'fhir' ? fhir : note?.note;
  return (
    <div className="stepgrid s3">
      <section className="card notecard">
        <div className="notehead">
          <div>
            <p className="label">Clinical note, from what you found {note?.source === 'llm' ? '(drafted by the tutor)' : ''}</p>
          </div>
          <span className="notetools">
            <span className="seg tiny" role="group" aria-label="Note format">
              <button type="button" aria-pressed={view === 'note'} onClick={() => setView('note')}>
                Note
              </button>
              <button type="button" aria-pressed={view === 'fhir'} onClick={() => setView('fhir')} disabled={!fhir}>
                FHIR R4
              </button>
            </span>
            <button
              type="button"
              className="btn small ghost"
              disabled={!text}
              onClick={() => {
                if (!text) return;
                void navigator.clipboard?.writeText(text).then(() => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                });
              }}
            >
              {copied ? 'Copied' : 'Copy'}
            </button>
            <a className="btn small teal" href={`/api/sessions/${sessionId}/fhir`} download>
              FHIR Composition (JSON)
            </a>
          </span>
        </div>
        {text ? <pre className={`note ${view}`}>{text}</pre> : <p className="muted">Writing the note…</p>}
        <p className="muted foot">
          <a href={`/api/sessions/${sessionId}/history`} download>
            Export history (JSON)
          </a>{' '}
          ·{' '}
          <a href={`/api/sessions/${sessionId}/export`} download>
            Full session
          </a>
        </p>
      </section>
      <TeacherView data={data} />
      {xp ? (
        <XpCard xp={xp} />
      ) : (
        <section className="card xpcard">
          <p className="label">
            Progress · <a href="#/learn">see all</a>
          </p>
          <p className="muted" style={{ margin: 0 }}>
            No XP for an interview without questions.
          </p>
        </section>
      )}
    </div>
  );
}

function TeacherView({ data }: { data: ReportResponse }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="card truthcard">
      <div className="truthhead">
        <p className="label">Teacher view · the full case</p>
        <span className="tag">hidden during the interview</span>
      </div>
      <p className="hiddendx">
        <b>Hidden diagnosis:</b> {data.hiddenDiagnosis}
      </p>
      <button type="button" className="btn small ghost" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        {open ? 'Hide the case facts' : `Show all ${data.truths.length} case facts`}
      </button>
      {open ? (
        <dl className="kv truths">
          {data.truths.map((t) => (
            <div key={t.id}>
              <dt>{t.category.replace(/_/g, ' ')}</dt>
              <dd>{t.truth}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </section>
  );
}

/* ---------------------------------------------------------------- diagnosis step (before the report) */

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
function Diagnose({ sessionId, name, caseId, previous, onDone }: { sessionId: string; name: string; caseId: string; previous: Reflection | null; onDone: () => Promise<void> }) {
  const [dx, setDx] = useState(previous?.differential ?? '');
  const [why, setWhy] = useState(previous?.reasoning ?? '');
  const [showWhy, setShowWhy] = useState(!!previous?.reasoning);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="page dxpage">
      <TopBar />
      <main className="dxwrap">
        <form
          className="dxform"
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
          <TextureOrb caseId={caseId} className="dxorb" />
          <h1>Working diagnosis</h1>
          <p className="dxsub">{name}</p>
          <input
            id="dx"
            type="text"
            autoFocus
            autoComplete="off"
            maxLength={300}
            value={dx}
            onChange={(e) => setDx(e.target.value)}
            placeholder="Most likely diagnosis"
            aria-label="Most likely diagnosis"
          />
          {showWhy ? (
            <textarea
              id="why"
              rows={3}
              maxLength={1500}
              value={why}
              onChange={(e) => setWhy(e.target.value)}
              placeholder="Key findings, differentials, urgency"
              aria-label="Clinical reasoning (optional)"
              autoFocus={!previous?.reasoning}
            />
          ) : (
            <button type="button" className="dxmore" onClick={() => setShowWhy(true)}>
              + Add clinical reasoning
            </button>
          )}
          <button className="dxgo" type="submit" disabled={!dx.trim() || busy}>
            {busy ? 'Grading…' : 'Show my report'}
          </button>
          {err ? <div className="notice err">{err}</div> : null}
        </form>
      </main>
    </div>
  );
}

/* ---------------------------------------------------------------- progress */

function XpCard({ xp }: { xp: XpState }) {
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
    <section className="card xpcard">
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
    </section>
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
