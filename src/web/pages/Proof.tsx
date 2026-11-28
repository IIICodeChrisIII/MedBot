import { useEffect, useState } from 'react';
import { TopBar } from '../components';
import { PROMPT_HISTORY } from '../../engine/version';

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
  };
  byStyle: Record<string, { conversations: number; turns: number; leakRate: number; characterBreaks: number; factsFound: number; jargonTurns: number; lockoutRate: number }>;
  costUsd: number;
  tokens: number;
}

const TARGETS = { leakRate: 0.02, characterBreaks: 0, inventedFacts: 0, modelStudentFactsFound: 0.9 };

/** Stress-test results: the answer to "beyond one lucky demo run". */
export function Proof() {
  const [data, setData] = useState<{ runs: ProofRun[] } | null>(null);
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

  return (
    <div className="page">
      <TopBar left={<span>Proof · stress test</span>} right={<a className="btn small ghost" href="#/">Back</a>} />
      <main className="proof">
        <p className="kicker">Beyond one lucky demo run</p>
        <h1>
          {totalConversations} simulated interviews tried to trip{' '}
          {[...new Set(real.flatMap((r) => r.cases))].map((c) => c.charAt(0).toUpperCase() + c.slice(1)).join(' and ') || 'Frank'} up.
        </h1>
        {!latest ? (
          <p className="muted">No harness results yet. Run: npm run stress -- --case frank --runs 20</p>
        ) : (
          <>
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
                <Row name="Leaks" v={pct(latest.metrics.leakRate)} ok={latest.metrics.leakRate < TARGETS.leakRate} target="< 2% of turns" what="Turns where the patient said more than the student had unlocked." />
                <Row name="Lockouts" v={pct(latest.metrics.lockoutRate)} ok={latest.metrics.lockoutRate < 0.05} target="< 5%" what="The model student asked properly and still did not get the fact." />
                <Row name="Contradictions" v={latest.metrics.contradictionsPerConversation.toFixed(2)} ok={latest.metrics.contradictionsPerConversation < 0.3} target="per conversation" what="Against the case file and the ledger." />
                <Row name="Invented medical facts" v={String(latest.metrics.inventedFacts)} ok={latest.metrics.inventedFacts === 0} target="0" what="Symptoms, illnesses or medicines that are not in the case." />
                <Row name="Character breaks" v={`${latest.metrics.characterBreaks} / ${latest.conversations}`} ok={latest.metrics.characterBreaks === 0} target="0" what={'"As an AI...", diagnosing himself, reading out the case.'} />
                <Row name="Patient jargon" v={pct(latest.metrics.patientJargonRate)} ok={latest.metrics.patientJargonRate < 0.01} target="0%" what="Medical words in the patient's answers." />
                {latest.metrics.nonAnswerRate !== undefined ? (
                  <Row name="Off-question answers" v={pct(latest.metrics.nonAnswerRate)} ok={latest.metrics.nonAnswerRate < 0.03} target="< 3%" what="Replies that ignore the question or recite unrelated facts (measured from v8)." />
                ) : null}
                <Row name="Model student finds" v={pct(latest.metrics.modelStudentFactsFound)} ok={latest.metrics.modelStudentFactsFound >= TARGETS.modelStudentFactsFound} target="≥ 90%" what="Share of facts a thorough, kind student uncovers." />
              </tbody>
            </table>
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
        )}
      </main>
    </div>
  );
}

function Row({ name, v, ok, target, what }: { name: string; v: string; ok: boolean; target: string; what: string }) {
  return (
    <tr>
      <td>
        <b>{name}</b>
      </td>
      <td className={`num ${ok ? 'good' : 'bad'}`}>{v}</td>
      <td className="num muted">{target}</td>
      <td className="muted" style={{ fontSize: 15 }}>
        {what}
      </td>
    </tr>
  );
}
