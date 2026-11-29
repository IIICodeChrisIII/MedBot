import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { api, fmtClock, go, type CommunicationReport, type Reflection, type ReportResponse, type Report as R } from '../api';
import { FlagMark, Icon, Iceberg, KeyMark, TopBar, chipTier, depthLabels, type BergChip, type IconName } from '../components';
import { NOTE_HEADS, notAsked, parseNote } from '../note-sections';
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

/* ---------------------------------------------------------------- shared card pieces */

/** A card title with an icon tile, an optional one-line subtitle and something on the right (a pager, tools). */
function CardHead({ icon, title, sub, right }: { icon: IconName; title: string; sub?: ReactNode; right?: ReactNode }) {
  return (
    <header className="cardhead">
      <span className="cico" aria-hidden="true">
        <Icon name={icon} />
      </span>
      <div className="ctitle">
        <h3>{title}</h3>
        {sub ? <p>{sub}</p> : null}
      </div>
      {right ? <div className="cright">{right}</div> : null}
    </header>
  );
}

/** Score as a ring: 4/12 reads at a glance, without a table. */
function ScoreRing({ value, max }: { value: number | null; max: number }) {
  const r = 23;
  const c = 2 * Math.PI * r;
  const f = value == null || !max ? 0 : value / max;
  return (
    <div className="ring" role="img" aria-label={value == null ? 'Score pending' : `${value} of ${max}`}>
      <svg viewBox="0 0 56 56" aria-hidden="true">
        <circle className="bg" cx="28" cy="28" r={r} />
        <circle className="fg" cx="28" cy="28" r={r} strokeDasharray={`${c * f} ${c}`} transform="rotate(-90 28 28)" />
      </svg>
      <span className="num">
        <b>{value ?? '–'}</b>
        <small>/{max}</small>
      </span>
    </div>
  );
}

/* ---------------------------------------------------------------- step 2: communication */

type Rating = CommunicationReport['ratings'][number];

const NOTE_KIND: Record<Note['kind'], { label: string; icon: IconName }> = {
  bad: { label: 'Missed opportunity', icon: 'target' },
  info: { label: 'Try next time', icon: 'bulb' },
  good: { label: 'What worked', icon: 'check' },
};
const SKILL_ICON: Record<Rating['skill'], IconName> = {
  open_questions: 'ask',
  listening: 'ear',
  empathy: 'heart',
  ice: 'bulb',
  signposting: 'signpost',
  plain_language: 'type',
};
const SCORE_WORD = ['Not yet', 'Partly', 'Strong'] as const;
const SCORE_TONE = ['bad', 'mid', 'good'] as const;

/**
 * Left: what to change (coach's notes) and trust over the interview. Right: the six Calgary-Cambridge skills as one
 * compact list, then the missed emotional moments, one at a time.
 */
function CommunicationStep({ data, comm, notes }: { data: ReportResponse; comm: CommunicationReport | null; notes: Note[] }) {
  const rep = data.report;
  return (
    <div className="stepgrid s2main">
      <div className="s2col">
        <CoachNotes notes={notes} />
        <TrustSpark timeline={rep.trustTimeline} thresholds={data.snapshot.thresholds} />
      </div>
      <div className="s2col">
        <Communication comm={comm} counts={rep.counts} />
        <MissedMoments comm={comm} name={data.snapshot.patientName.split(' ')[0]!} />
      </div>
    </div>
  );
}

function CoachNotes({ notes }: { notes: Note[] }) {
  const rank = { bad: 0, info: 1, good: 2 } as const;
  const work = notes.filter((n) => n.kind !== 'good').sort((a, b) => rank[a.kind] - rank[b.kind]);
  const keep = notes.filter((n) => n.kind === 'good');
  return (
    <section className="card coachcard">
      <CardHead
        icon="target"
        title="Coach's notes"
        sub={notes.length ? `${work.length} to work on · ${keep.length} that worked` : undefined}
      />
      {!notes.length ? (
        <p className="muted">No coaching notes: ask a few questions first.</p>
      ) : (
        <div className="cgroups">
          {work.length ? (
            <div className="cgroup">
              <p className="glabel">Work on</p>
              <ul className="clist">
                {work.map((n, i) => (
                  <CoachItem key={i} note={n} />
                ))}
              </ul>
            </div>
          ) : null}
          {keep.length ? (
            <div className="cgroup">
              <p className="glabel">Keep doing</p>
              <ul className="clist">
                {keep.map((n, i) => (
                  <CoachItem key={i} note={n} />
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}

/** One coaching note: two lines, the rest on request (long quotes from the patient would otherwise fill the screen). */
function CoachItem({ note }: { note: Note }) {
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const ref = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && !open) setLong(el.scrollHeight > el.clientHeight + 2);
  }, [note.text, open]);
  const k = NOTE_KIND[note.kind];
  return (
    <li className={`coachitem ${note.kind}`}>
      <span className="cdot" title={k.label} aria-label={k.label}>
        <Icon name={k.icon} />
      </span>
      <div className="cbody">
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
    </li>
  );
}

function Communication({ comm, counts }: { comm: CommunicationReport | null; counts: R['counts'] }) {
  const total = comm ? comm.ratings.reduce((a, r) => a + r.score, 0) : null;
  const max = comm ? comm.ratings.length * 2 : 12;
  const stats: [number, string, string][] = [
    [counts.openQuestions, 'open', 'Open questions'],
    [counts.closedQuestions, 'closed', 'Closed questions'],
    [counts.empathy, 'empathic', 'Empathic statements'],
  ];
  if (counts.jargon) stats.push([counts.jargon, 'jargon', 'Medical jargon used']);
  if (counts.interruptions) stats.push([counts.interruptions, 'interrupted', 'Times you interrupted']);
  return (
    <section className="card commcard">
      <div className="commtop">
        <ScoreRing value={total} max={max} />
        <div className="commtitle">
          <h3>How you communicated</h3>
          <p>Calgary-Cambridge · tap a skill for the details</p>
          <div className="statchips">
            {stats.map(([n, label, title]) => (
              <span key={label} className={`stat ${label === 'jargon' || label === 'interrupted' ? 'warn' : ''}`} title={title}>
                <b className="num">{n}</b> {label}
              </span>
            ))}
          </div>
        </div>
      </div>
      {!comm ? (
        <p className="muted">The tutor is reading your interview…</p>
      ) : (
        <ul className="skilllist">
          {comm.ratings.map((r) => (
            <SkillRow key={r.skill} r={r} />
          ))}
        </ul>
      )}
    </section>
  );
}

function SkillRow({ r }: { r: Rating }) {
  const [open, setOpen] = useState(false);
  return (
    <li className={`skillrow ${SCORE_TONE[r.score]} ${open ? 'open' : ''}`}>
      <button type="button" className="skillbtn" onClick={() => setOpen((o) => !o)} aria-expanded={open} title={SKILL_LABELS[r.skill].what}>
        <span className="sico" aria-hidden="true">
          <Icon name={SKILL_ICON[r.skill]} />
        </span>
        <span className="sname">{SKILL_LABELS[r.skill].label}</span>
        <span className="smeter" aria-label={`${r.score} of 2`}>
          <i className={r.score >= 1 ? 'on' : ''} />
          <i className={r.score >= 2 ? 'on' : ''} />
        </span>
        <span className="sword">{SCORE_WORD[r.score]}</span>
        <span className="chev" aria-hidden="true">
          <Icon name="chevDown" />
        </span>
      </button>
      {open ? (
        <div className="sdetail">
          {r.evidence ? (
            <p className="ev">
              <span>You said</span>“{r.evidence}”
            </p>
          ) : (
            <p className="ev none">No example of this in the interview.</p>
          )}
          <p className="tip">
            <Icon name="bulb" />
            <span>{r.tip}</span>
          </p>
        </div>
      ) : null}
    </li>
  );
}

/** The moments a feeling went unanswered, one at a time, as the exchange it was (and what to say instead). */
function MissedMoments({ comm, name }: { comm: CommunicationReport | null; name: string }) {
  const [i, setI] = useState(0);
  if (!comm) return null;
  const list = comm.missedCues;
  const n = list.length;
  const at = Math.min(i, Math.max(0, n - 1));
  const m = list[at];
  return (
    <section className="card momentscard">
      <CardHead
        icon="heart"
        title="Missed emotional moments"
        sub={n ? `${n} time${n > 1 ? 's' : ''} ${name} hinted at a feeling` : undefined}
        right={
          n > 1 ? (
            <span className="pager">
              <button type="button" className="iconbtn" aria-label="Previous moment" disabled={at === 0} onClick={() => setI(at - 1)}>
                <Icon name="chevLeft" />
              </button>
              <span className="num">
                {at + 1}/{n}
              </span>
              <button type="button" className="iconbtn" aria-label="Next moment" disabled={at === n - 1} onClick={() => setI(at + 1)}>
                <Icon name="chevRight" />
              </button>
            </span>
          ) : null
        }
      />
      {m ? (
        <div className="chat" key={at}>
          <div className="bub pt">
            <span className="who">{name}</span>
            {m.patientCue}
          </div>
          <div className="bub you">
            <span className="who">You</span>
            {m.studentReply}
          </div>
          <div className="bub try">
            <span className="who">
              <Icon name="bulb" /> Try instead
            </span>
            {m.better}
          </div>
        </div>
      ) : (
        <p className="allgood">
          <Icon name="check" /> No worry or feeling went unanswered.
        </p>
      )}
    </section>
  );
}

/** Trust over the interview, with the trust each hidden layer needs (ticked when it was reached). */
function TrustSpark({ timeline, thresholds }: { timeline: { t: number; trust: number; emotion: string }[]; thresholds: { trust: number; label: string }[] }) {
  if (timeline.length < 2)
    return (
      <section className="card trustcard">
        <CardHead icon="trend" title="Trust" sub="Too few turns to draw." />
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
  const delta = end - start;
  return (
    <section className="card trustcard">
      <CardHead
        icon="trend"
        title="Trust"
        sub={`Peak ${peak} · unlocks what the patient holds back`}
        right={
          <span className="trustnum num">
            {start} → <b>{end}</b>
            <small className={delta >= 0 ? 'up' : 'down'}>
              {delta >= 0 ? '+' : ''}
              {delta}
            </small>
          </span>
        }
      />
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
            <li key={g.trust} className={g.met ? 'met' : ''} title={g.met ? 'Reached' : 'Not reached'}>
              <span className="tico" aria-label={g.met ? 'Reached' : 'Not reached'}>
                <Icon name={g.met ? 'check' : 'lock'} />
              </span>
              <span>{g.labels.join(' · ')}</span>
              <span className="num">{g.trust}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/* ---------------------------------------------------------------- step 3: note, truth, progress */

function NoteStep({ data, sessionId, note, xp }: { data: ReportResponse; sessionId: string; note: NoteData | null; xp: XpState | null }) {
  return (
    <div className="stepgrid s3">
      <NoteCard sessionId={sessionId} note={note} />
      <TeacherView data={data} />
      {xp ? (
        <XpCard xp={xp} />
      ) : (
        <section className="card xpcard">
          <CardHead icon="award" title="Progress" right={<SeeAll />} />
          <p className="muted">No XP for an interview without questions.</p>
        </section>
      )}
    </div>
  );
}

function SeeAll() {
  return (
    <a className="seeall" href="#/learn">
      See all <Icon name="chevRight" />
    </a>
  );
}

function NoteCard({ sessionId, note }: { sessionId: string; note: NoteData | null }) {
  const [view, setView] = useState<'note' | 'fhir'>('note');
  const [copied, setCopied] = useState(false);
  const fhir = note?.fhir != null ? JSON.stringify(note.fhir, null, 2) : null;
  const text = view === 'fhir' ? fhir : note?.note;
  const parsed = note ? parseNote(note.note) : null;
  const done = parsed?.sections.filter((s) => !notAsked(s.body)) ?? [];
  const gaps = parsed?.sections.filter((s) => notAsked(s.body)) ?? [];
  return (
    <section className="card notecard">
      <CardHead
        icon="file"
        title="Clinical note"
        sub={!note ? 'Writing the note…' : note.source === 'llm' ? 'Drafted by the tutor, only from what you found' : 'Built only from what you found'}
        right={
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
              className="iconbtn"
              disabled={!text}
              title={copied ? 'Copied' : 'Copy'}
              aria-label={copied ? 'Copied' : 'Copy'}
              onClick={() => {
                if (!text) return;
                void navigator.clipboard?.writeText(text).then(() => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                });
              }}
            >
              <Icon name={copied ? 'check' : 'copy'} />
            </button>
            <a className="iconbtn" href={`/api/sessions/${sessionId}/fhir`} download title="Download FHIR Composition (JSON)" aria-label="Download FHIR Composition (JSON)">
              <Icon name="download" />
            </a>
          </span>
        }
      />
      {parsed && view === 'note' ? (
        <>
          <div className="coverage">
            <span className="cells" aria-hidden="true">
              {parsed.sections.map((s) => (
                <i key={s.head} className={notAsked(s.body) ? '' : 'on'} title={NOTE_HEADS[s.head]?.name} />
              ))}
            </span>
            <span>
              <b className="num">{done.length}</b> of {parsed.sections.length} sections documented
            </span>
          </div>
          {parsed.intro ? <p className="nintro">{parsed.intro}</p> : null}
          {done.length ? (
            <dl className="nsecs">
              {done.map((s) => (
                <div key={s.head}>
                  <dt title={NOTE_HEADS[s.head]?.name}>
                    <span className="ab">{s.head}</span>
                    <small>{NOTE_HEADS[s.head]?.short}</small>
                  </dt>
                  <dd>{s.body}</dd>
                </div>
              ))}
            </dl>
          ) : null}
          {gaps.length ? (
            <div className="gaps">
              <span className="glab">
                <Icon name="alert" /> Not asked
              </span>
              <span className="gtags">
                {gaps.map((s) => (
                  <span key={s.head} className="gap" title={NOTE_HEADS[s.head]?.name}>
                    {NOTE_HEADS[s.head]?.short ?? s.head}
                  </span>
                ))}
              </span>
            </div>
          ) : null}
          {parsed.outro ? <p className="nout">{parsed.outro}</p> : null}
        </>
      ) : text ? (
        <pre className={`note ${view}`}>{text}</pre>
      ) : (
        <p className="muted">Writing the note…</p>
      )}
    </section>
  );
}

const FACT_GROUPS: { title: string; icon: IconName; cats: string[] }[] = [
  {
    title: 'The complaint',
    icon: 'stetho',
    cats: ['presenting_complaint', 'site', 'onset', 'character', 'radiation', 'associated_symptoms', 'time_course', 'exacerbating_relieving', 'severity'],
  },
  { title: 'Background', icon: 'pill', cats: ['past_history', 'medication', 'allergies', 'family_history'] },
  { title: 'Daily life', icon: 'home', cats: ['social', 'smoking', 'alcohol'] },
  { title: 'Their view', icon: 'user', cats: ['ideas', 'concerns', 'expectations'] },
];

function TeacherView({ data }: { data: ReportResponse }) {
  const [open, setOpen] = useState(false);
  const found = new Set(data.report.chips.filter((c) => c.state !== 'missed').map((c) => c.factId));
  const nFound = data.truths.filter((t) => found.has(t.id)).length;
  const known = new Set(FACT_GROUPS.flatMap((g) => g.cats));
  const groups = [...FACT_GROUPS, { title: 'Other', icon: 'file' as IconName, cats: [...new Set(data.truths.map((t) => t.category).filter((c) => !known.has(c)))] }]
    .map((g) => ({ ...g, facts: data.truths.filter((t) => g.cats.includes(t.category)) }))
    .filter((g) => g.facts.length);
  return (
    <section className="card truthcard">
      <CardHead icon="eye" title="The full case" sub="Hidden from you during the interview" />
      <div className="hiddendx">
        <span className="hdl">Hidden diagnosis</span>
        <p>{data.hiddenDiagnosis}</p>
      </div>
      <button type="button" className={`factsbtn ${open ? 'open' : ''}`} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span>
          {open ? 'Hide' : 'Show'} all {data.truths.length} case facts
        </span>
        <span className="found">
          <Icon name="check" /> you found {nFound}
        </span>
        <span className="chev" aria-hidden="true">
          <Icon name="chevDown" />
        </span>
      </button>
      {open ? (
        <div className="factgroups">
          {groups.map((g) => (
            <div className="fgroup" key={g.title}>
              <h4>
                <Icon name={g.icon} />
                {g.title}
                <span className="num">
                  {g.facts.filter((t) => found.has(t.id)).length}/{g.facts.length}
                </span>
              </h4>
              <ul>
                {g.facts.map((t) => (
                  <li key={t.id} className={found.has(t.id) ? 'got' : ''} title={t.category.replace(/_/g, ' ')}>
                    <span className="mk" aria-label={found.has(t.id) ? 'Found' : 'Not found'}>
                      {found.has(t.id) ? <Icon name="check" /> : null}
                    </span>
                    <span>{t.truth}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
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
  const shown = parts.filter(([, v]) => v !== 0);
  const top = Math.max(1, ...shown.map(([, v]) => Math.abs(v)));
  return (
    <section className="card xpcard">
      <CardHead icon="award" title="Progress" right={<SeeAll />} />
      <div className="xphero">
        <p className="bigstat">
          +{b.total}
          <small> XP</small>
        </p>
        {lv.level > before.level ? (
          <span className="tag teal">
            Level up: {lv.level} · {lv.title}
          </span>
        ) : null}
      </div>
      <ul className="xpparts">
        {shown.map(([k, v]) => (
          <li key={k} className={v < 0 ? 'neg' : ''}>
            <span>{k}</span>
            <span className="xbar" aria-hidden="true">
              <i style={{ width: `${Math.round((Math.abs(v) / top) * 100)}%` }} />
            </span>
            <span className="num">{v > 0 ? `+${v}` : v}</span>
          </li>
        ))}
      </ul>
      <LevelBar xp={xp.after} />
      {xp.badges.length ? (
        <div className="xpbadges">
          {xp.badges.map((id) => (
            <span key={id} className="badge new">
              <Icon name="award" />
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
