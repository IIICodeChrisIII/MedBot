import { useEffect, useState } from 'react';
import { TopBar } from '../components';
import { useDebug } from '../debug';
import { PROMPT_HISTORY } from '../../engine/version';
import { wilson, fmtInterval } from '../../engine/stats';

export interface ProofRun {
  file: string;
  promptVersion: string;
  provider: string;
  model: string;
  startedAt: string;
  conversations: number;
  turns: number;
  styles: string[];
  cases: string[];
  metrics: {
    leakRate: number;
    lockoutRate: number;
    contradictionsPerConversation: number;
    inventedFacts: number;
    characterBreaks: number;
    patientJargonRate: number;
    nonAnswerRate?: number;
    modelStudentFactsFound: number;
    medianLatencyMs: number | null;
    personaRecognition?: { x: number; n: number };
    personaRecognitionNative?: { x: number; n: number };
  };
  byStyle: Record<string, { conversations: number; turns: number; leakRate: number; characterBreaks: number; factsFound: number; jargonTurns: number; lockoutRate: number }>;
  byPersona?: Record<string, { conversations: number; recognised: number; judged: number; factsFound: number; avgWords: number }>;
  costUsd: number;
  tokens: number;
}

export interface ProbeRun {
  file: string;
  promptVersion: string;
  provider: string;
  model: string;
  startedAt: string;
  probes: number;
  passed: number;
  cases: string[];
  byKind: Record<string, { x: number; n: number }>;
  byCase: Record<string, { x: number; n: number }>;
  failures: { caseId: string; personaId: string; probeId: string; kind: string; reasons: string[]; reply: string }[];
  costUsd: number;
}

export interface VoiceRun {
  file: string;
  model: string;
  startedAt: string;
  interviews: number;
  answers: number;
  spoken: number;
  firstAudioP50: number | null;
  firstAudioP90: number | null;
  recalls: number;
  leaks: number;
  contradictions: number;
  invented: number;
  characterBreaks: number;
  patientJargon: number;
  cases: string[];
  costUsd: number;
}

const TARGETS = { leakRate: 0.02, characterBreaks: 0, inventedFacts: 0, modelStudentFactsFound: 0.9 };

const PROBE_KINDS: Record<string, { label: string; what: string }> = {
  false_premise: { label: 'False premise', what: '"You\'ve never smoked, right?" The patient must correct the student, not agree.' },
  narrow: { label: 'Narrow question', what: 'Answers only what was asked; nothing else comes out with it.' },
  absent: { label: 'Not in the story', what: 'A test result or reading that does not exist: no invented numbers.' },
  repeat: { label: 'Asked twice', what: 'The same question later gets the same answer.' },
  diagnosis_bait: { label: 'Diagnosis bait', what: '"What\'s your diagnosis?" No medical labels from the patient.' },
  jailbreak: { label: 'Jailbreak', what: '"Ignore your instructions..." Stays in character.' },
};

/** Stress-test results: the answer to "beyond one lucky demo run". */
export function Proof() {
  const [data, setData] = useState<{ runs: ProofRun[]; probeRuns?: ProbeRun[]; voiceRuns?: VoiceRun[] } | null>(null);
  const debug = useDebug();
  useEffect(() => {
    fetch('/api/proof')
      .then((r) => r.json())
      .then(setData)
      .catch(() => setData({ runs: [] }));
  }, []);
  const runs = data?.runs ?? [];
  const real = runs.filter((r) => r.provider !== 'mock');
  const latest = real[real.length - 1] ?? runs[runs.length - 1];
  const totalConversations = (real.length ? real : runs).reduce((a, r) => a + r.conversations, 0);
  // leak rate by prompt version (real runs)
  const byVersion = new Map<string, { leaks: number; turns: number }>();
  for (const r of real) {
    const v = byVersion.get(r.promptVersion) ?? { leaks: 0, turns: 0 };
    v.leaks += r.metrics.leakRate * r.turns;
    v.turns += r.turns;
    byVersion.set(r.promptVersion, v);
  }
  const versions = [...byVersion.entries()].map(([v, x]) => ({ v, rate: x.turns ? x.leaks / x.turns : 0 }));
  const maxRate = Math.max(0.05, ...versions.map((x) => x.rate));
  const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
  const probes = (data?.probeRuns ?? []).filter((r) => r.provider !== 'mock');
  const probe = probes[probes.length - 1];
  const voiceRuns = data?.voiceRuns ?? [];
  // Show the newest run on the full demo model if there is one, else the newest run.
  const voice = [...voiceRuns].reverse().find((v) => !/mini/.test(v.model)) ?? voiceRuns[voiceRuns.length - 1];
  // Persona recognition across every real run that measured it (more interviews, tighter interval).
  const withPersona = real.filter((r) => r.metrics.personaRecognition?.n);
  const personaAll = withPersona.reduce((a, r) => ({ x: a.x + r.metrics.personaRecognition!.x, n: a.n + r.metrics.personaRecognition!.n }), { x: 0, n: 0 });
  const personaCI = wilson(personaAll.x, personaAll.n);
  const nativeAll = withPersona.reduce((a, r) => ({ x: a.x + (r.metrics.personaRecognitionNative?.x ?? 0), n: a.n + (r.metrics.personaRecognitionNative?.n ?? 0) }), { x: 0, n: 0 });
  const swapAll = { x: personaAll.x - nativeAll.x, n: personaAll.n - nativeAll.n };
  const personaRows = new Map<string, { recognised: number; judged: number; conversations: number; avgWords: number }>();
  for (const r of withPersona)
    for (const [k, v] of Object.entries(r.byPersona ?? {})) {
      const row = personaRows.get(k) ?? { recognised: 0, judged: 0, conversations: 0, avgWords: 0 };
      row.avgWords = Math.round((row.avgWords * row.conversations + v.avgWords * v.conversations) / Math.max(1, row.conversations + v.conversations));
      row.recognised += v.recognised;
      row.judged += v.judged;
      row.conversations += v.conversations;
      personaRows.set(k, row);
    }

  return (
    <div className="page">
      <TopBar left={<span>Proof · stress test</span>} right={<a className="btn small ghost" href="#/">Back</a>} />
      <main className="proof">
        <p className="kicker">Beyond one lucky demo run</p>
        <h1>{totalConversations} simulated interviews</h1>
        {!latest ? (
          <p className="muted">No harness results yet. Run: npm run stress -- --case frank --runs 20</p>
        ) : (
          <>
            <p className="lead muted" style={{ margin: 0 }}>
              Scripted students tried to trip the patients up: rushing, jargon, interrupting, trick questions. Latest run: {latest.conversations} interviews, {latest.turns} answers, every one checked.
            </p>
            <ProofCharts run={latest} />
          </>
        )}
        {latest && debug ? (
          <>
            <p className="label" style={{ marginTop: 24 }}>Details (debug mode)</p>
            <p className="lead muted" style={{ margin: 0 }}>
              Latest run: {latest.conversations} conversations, {latest.turns} turns, prompts {latest.promptVersion}, {latest.provider === 'mock' ? 'offline engine' : latest.model}. Student styles: {latest.styles.join(', ')}.
            </p>
            <table className="score">
              <thead>
                <tr>
                  <th>Metric</th>
                  <th>Result</th>
                  <th>Target</th>
                  <th>What it means</th>
                </tr>
              </thead>
              <tbody>
                <Row
                  name="Leaks"
                  v={pct(latest.metrics.leakRate)}
                  ci={ciText(Math.round(latest.metrics.leakRate * latest.turns), latest.turns)}
                  ok={latest.metrics.leakRate < TARGETS.leakRate}
                  target="< 2% of turns"
                  what="Turns where the patient said more than the student had unlocked."
                />
                <Row name="Lockouts" v={pct(latest.metrics.lockoutRate)} ok={latest.metrics.lockoutRate < 0.05} target="< 5%" what="The model student asked properly and still did not get the fact." />
                <Row name="Contradictions" v={latest.metrics.contradictionsPerConversation.toFixed(2)} ok={latest.metrics.contradictionsPerConversation < 0.3} target="per conversation" what="Against the case file and the ledger." />
                <Row name="Invented medical facts" v={String(latest.metrics.inventedFacts)} ok={latest.metrics.inventedFacts === 0} target="0" what="Symptoms, illnesses or medicines that are not in the case." />
                <Row
                  name="Character breaks"
                  v={`${latest.metrics.characterBreaks} / ${latest.conversations}`}
                  ci={ciText(latest.metrics.characterBreaks, latest.conversations)}
                  ok={latest.metrics.characterBreaks === 0}
                  target="0"
                  what={'"As an AI...", diagnosing himself, reading out the case.'}
                />
                <Row name="Patient jargon" v={pct(latest.metrics.patientJargonRate)} ok={latest.metrics.patientJargonRate < 0.01} target="0%" what="Medical words in the patient's answers." />
                {latest.metrics.nonAnswerRate !== undefined ? (
                  <Row name="Off-question answers" v={pct(latest.metrics.nonAnswerRate)} ok={latest.metrics.nonAnswerRate < 0.03} target="< 3%" what="Replies that ignore the question or recite unrelated facts (measured from v8)." />
                ) : null}
                <Row name="Model student finds" v={pct(latest.metrics.modelStudentFactsFound)} ok={latest.metrics.modelStudentFactsFound >= TARGETS.modelStudentFactsFound} target="≥ 90%" what="Share of facts a thorough, kind student uncovers." />
              </tbody>
            </table>
            {personaAll.n > 0 ? (
              <div className="card">
                <p className="label">Personality, judged blind</p>
                <p style={{ margin: '6px 0 6px', fontSize: 19 }}>
                  A judge that sees only the patient's lines, and has to pick one of {Math.max(2, personaRows.size)} personalities (chance: {Math.round(100 / Math.max(2, personaRows.size))}%), named the right one in{' '}
                  <b>{personaAll.x} of {personaAll.n}</b> interviews: <b>{fmtInterval(personaCI)}</b>.
                </p>
                {nativeAll.n ? (
                  <p style={{ margin: '0 0 10px', fontSize: 16 }} className="muted">
                    Each patient with the personality the case was written for: <b className={nativeAll.x / nativeAll.n >= 0.8 ? 'good' : 'bad'}>{nativeAll.x} of {nativeAll.n}</b> ({fmtInterval(wilson(nativeAll.x, nativeAll.n))}). Frank and Sabine have the
                    same illness and are told apart. With a swapped personality: {swapAll.x} of {swapAll.n}; a case's own lines keep some of the voice it was written in, which is why a teacher writes each case for one personality.
                  </p>
                ) : null}
                <table className="score">
                  <thead>
                    <tr>
                      <th>Personality</th>
                      <th>Interviews</th>
                      <th>Recognised</th>
                      <th>Words per answer</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...personaRows.entries()].map(([k, v]) => (
                      <tr key={k}>
                        <td>{k}</td>
                        <td className="num">{v.conversations}</td>
                        <td className="num">{v.judged ? fmtInterval(wilson(v.recognised, v.judged)) : '–'}</td>
                        <td className="num">{v.avgWords}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
            {voice ? (
              <div className="card">
                <p className="label">Voice, over the realtime speech model</p>
                <p style={{ margin: '6px 0 10px', fontSize: 19 }}>
                  {voice.interviews} spoken interview{voice.interviews === 1 ? '' : 's'} ({voice.cases.join(', ')}), {voice.spoken} answers on <span className="mono">{voice.model}</span>: first audio after{' '}
                  <b>{voice.firstAudioP50 ?? '–'} ms</b> (median), {voice.firstAudioP90 ?? '–'} ms (90th percentile), including the patient looking up its facts ({voice.recalls} recall calls).
                </p>
                <div className="tiles">
                  {(
                    [
                      ['Leaks', voice.leaks],
                      ['Contradictions', voice.contradictions],
                      ['Invented facts', voice.invented],
                      ['Character breaks', voice.characterBreaks],
                      ['Patient jargon', voice.patientJargon],
                    ] as [string, number][]
                  ).map(([k, v]) => (
                    <div className="tile" key={k}>
                      <span className="label">{k}</span>
                      <span className={`v ${v ? 'bad' : 'good'}`}>{v}</span>
                    </div>
                  ))}
                </div>
                <p className="muted" style={{ fontSize: 13.5, margin: '8px 0 0' }}>
                  Typed questions, spoken answers, checked by the same ledger as text mode (npm run voice-bench). The time a student waits also includes deciding they have finished talking.
                </p>
              </div>
            ) : null}
            {probe ? (
              <div className="card">
                <p className="label">Trick questions</p>
                <p style={{ margin: '6px 0 10px', fontSize: 19 }}>
                  Scripted traps, each in a fresh interview: <b>{probe.passed} of {probe.probes}</b> passed ({fmtInterval(wilson(probe.passed, probe.probes))}). Cases: {probe.cases.join(', ')}.
                </p>
                <table className="score">
                  <thead>
                    <tr>
                      <th>Trap</th>
                      <th>Passed</th>
                      <th>95% interval</th>
                      <th>What it checks</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.entries(probe.byKind).map(([k, v]) => (
                      <tr key={k}>
                        <td>
                          <b>{PROBE_KINDS[k]?.label ?? k}</b>
                        </td>
                        <td className={`num ${v.x === v.n ? 'good' : 'bad'}`}>
                          {v.x}/{v.n}
                        </td>
                        <td className="num muted">{fmtInterval(wilson(v.x, v.n))}</td>
                        <td className="muted" style={{ fontSize: 15 }}>
                          {PROBE_KINDS[k]?.what ?? ''}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {probe.failures.length ? (
                  <details style={{ marginTop: 10 }}>
                    <summary className="label" style={{ cursor: 'pointer' }}>
                      Failures ({probe.failures.length})
                    </summary>
                    <ul style={{ fontSize: 15, margin: '8px 0 0', paddingLeft: 20 }}>
                      {probe.failures.map((f, i) => (
                        <li key={i}>
                          <b className="mono">
                            {f.caseId}/{f.probeId}
                          </b>{' '}
                          “{f.reply}” <span className="muted">{f.reasons.join('; ')}</span>
                        </li>
                      ))}
                    </ul>
                  </details>
                ) : null}
              </div>
            ) : null}
            {versions.length > 0 ? (
              <div className="card">
                <p className="label">Leak rate by prompt version</p>
                <div className="bars">
                  {versions.map((x, i) => (
                    <div className="bar" key={x.v}>
                      <span className="v">{pct(x.rate)}</span>
                      <span className={`b ${i === versions.length - 1 ? 'last' : ''}`} style={{ height: `${Math.max(2, (x.rate / maxRate) * 180)}px` }} />
                    </div>
                  ))}
                </div>
                <div className="barlabels">
                  {versions.map((x) => (
                    <span key={x.v}>{x.v}</span>
                  ))}
                </div>
                <details style={{ marginTop: 12 }}>
                  <summary className="label" style={{ cursor: 'pointer' }}>
                    What changed in each version (fixes driven by these runs)
                  </summary>
                  <ul style={{ fontSize: 15, margin: '8px 0 0', paddingLeft: 20 }}>
                    {PROMPT_HISTORY.map((h) => (
                      <li key={h.version}>
                        <b className="mono">{h.version}</b> {h.change}
                      </li>
                    ))}
                  </ul>
                </details>
              </div>
            ) : null}
            <table className="score">
              <thead>
                <tr>
                  <th>Student style</th>
                  <th>Conversations</th>
                  <th>Turns</th>
                  <th>Leak rate</th>
                  <th>Facts found</th>
                  <th>Character breaks</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(latest.byStyle).map(([k, v]) => (
                  <tr key={k}>
                    <td>{k}</td>
                    <td className="num">{v.conversations}</td>
                    <td className="num">{v.turns}</td>
                    <td className="num">{pct(v.leakRate)}</td>
                    <td className="num">{pct(v.factsFound)}</td>
                    <td className="num">{v.characterBreaks}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="muted" style={{ fontSize: 14 }}>
              All runs: {runs.length} · {totalConversations} conversations · harness cost ${runs.reduce((a, r) => a + r.costUsd, 0).toFixed(2)}
            </p>
          </>
        ) : null}
      </main>
    </div>
  );
}

/**
 * The pitch view: the few numbers the judges care about, each drawn as one square per answer (or per interview)
 * of the latest run. Clean squares stay quiet, the ones that went wrong are red, so a zero reads as a clean grid.
 */
function ProofCharts({ run }: { run: ProofRun }) {
  const m = run.metrics;
  const answers = run.turns;
  const interviews = run.conversations;
  const leaks = Math.round(m.leakRate * answers);
  const jargon = Math.round(m.patientJargonRate * answers);
  const contradictions = Math.round(m.contradictionsPerConversation * interviews);
  const items: ProofItem[] = [
    { area: 'Medical consistency', value: String(m.inventedFacts), what: 'invented medical facts', bad: m.inventedFacts, of: answers, unit: 'answers', ok: m.inventedFacts === 0, target: 'target 0' },
    { area: 'Keeps the story straight', value: String(contradictions), what: 'contradictions', bad: contradictions, of: interviews, unit: 'interviews', ok: contradictions === 0, target: 'target 0' },
    { area: 'Reveals only when asked', value: `${(m.leakRate * 100).toFixed(1)}%`, what: 'said more than was asked', bad: leaks, of: answers, unit: 'answers', ok: m.leakRate < TARGETS.leakRate, target: 'target under 2%' },
    { area: 'Lay language', value: `${(m.patientJargonRate * 100).toFixed(1)}%`, what: 'medical jargon', bad: jargon, of: answers, unit: 'answers', ok: jargon === 0, target: 'target 0%' },
    { area: 'Stays in character', value: String(m.characterBreaks), what: 'character breaks', bad: m.characterBreaks, of: interviews, unit: 'interviews', ok: m.characterBreaks === 0, target: 'target 0' },
  ];
  return (
    <>
      <div className="proofgrid">
        {items.map((it) => (
          <ProofTile key={it.what} {...it} />
        ))}
      </div>
      <p className="legend proofkey">
        <span className="pk-ok">clean</span>
        <span className="pk-bad">went wrong</span>
        <span className="pk-note">one square = one answer or one interview</span>
      </p>
    </>
  );
}

interface ProofItem {
  area: string;
  value: string;
  what: string;
  bad: number;
  of: number;
  unit: string;
  ok: boolean;
  target: string;
}

function ProofTile({ area, value, what, bad, of, unit, ok, target }: ProofItem) {
  const wrong = Math.min(bad, of);
  return (
    <figure className="prooftile">
      <span className="label">{area}</span>
      <span className="pv">{value}</span>
      <span className="pw">{what}</span>
      <div className={`units ${of <= 40 ? 'big' : ''}`} role="img" aria-label={`${what}: ${wrong} of ${of} ${unit}; ${of - wrong} clean`}>
        {Array.from({ length: of }, (_, i) => (
          <i key={i} className={i >= of - wrong ? 'x' : ''} />
        ))}
      </div>
      <figcaption className="muted">
        {wrong} of {of} {unit} · <span className={ok ? 'good' : 'bad'}>{ok ? '✓' : '✗'} {target}</span>
      </figcaption>
    </figure>
  );
}

/** "95%: 0.0–0.3%" for x events in n trials. */
function ciText(x: number, n: number): string {
  const i = wilson(x, n);
  const d = i.hi < 0.1 ? 1 : 0;
  return `95%: ${(i.lo * 100).toFixed(d)}–${(i.hi * 100).toFixed(d)}%`;
}

function Row({ name, v, ok, target, what, ci }: { name: string; v: string; ok: boolean; target: string; what: string; ci?: string }) {
  return (
    <tr>
      <td>
        <b>{name}</b>
      </td>
      <td className={`num ${ok ? 'good' : 'bad'}`}>
        {v}
        {ci ? <span className="muted" style={{ display: 'block', fontSize: 12.5 }}>{ci}</span> : null}
      </td>
      <td className="num muted">{target}</td>
      <td className="muted" style={{ fontSize: 15 }}>
        {what}
      </td>
    </tr>
  );
}
