import { useState } from 'react';
import { api, go } from '../api';
import { TopBar } from '../components';
import type { Case, Fact, Specialty } from '../../engine/schema';
import { CATEGORY_LABELS, SPECIALTIES, SPECIALTY_LABELS } from '../../engine/schema';

interface QuickResult {
  style: string;
  turns: number;
  leaks: number;
  contradictions: number;
  invented: number;
  characterBreaks: number;
  patientJargon: number;
  factsFound: number;
  costUsd: number;
  transcript: { role: string; text: string }[];
}

/** Teacher tool: two-line brief → drafted case → form editor → validator → quick stress test → interview. */
export function Create() {
  const [brief, setBrief] = useState('A 45-year-old bus driver with a cough for six weeks who smokes and plays it down. Hidden: early COPD. Afraid of losing his licence.');
  const [draft, setDraft] = useState<Case | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [quick, setQuick] = useState<QuickResult[] | null>(null);
  const [json, setJson] = useState(false);

  async function run<T>(label: string, fn: () => Promise<T>): Promise<T | undefined> {
    setBusy(label);
    setErr(null);
    try {
      return await fn();
    } catch (e) {
      setErr((e as Error).message);
      return undefined;
    } finally {
      setBusy(null);
    }
  }

  const doDraft = () =>
    run('Drafting the case (about 30 seconds)…', async () => {
      const r = await api.post<{ case: Case; problems: string[]; costUsd: number }>('/api/casegen', { brief });
      setDraft(r.case);
      setProblems(r.problems);
      setSaved(null);
      setQuick(null);
    });
  const validate = () =>
    run('Checking…', async () => {
      const r = await api.post<{ ok: boolean; problems: string[] }>('/api/cases/validate', { case: draft });
      setProblems(r.problems.length ? r.problems : ['No problems found.']);
    });
  const save = () =>
    run('Saving…', async () => {
      const r = await api.post<{ ok: boolean; id: string; problems: string[] }>('/api/cases', { case: draft });
      setSaved(r.id);
      setProblems(r.problems);
    });
  const quicktest = () =>
    run('Three simulated students are interviewing the patient (about a minute)…', async () => {
      const r = await api.post<{ results: QuickResult[] }>(`/api/cases/${saved}/quicktest`, {});
      setQuick(r.results);
    });
  const interview = () =>
    run('Starting…', async () => {
      const s = await api.start({ presetId: saved!, mode: 'text' });
      go(`interview/${s.id}`);
    });

  const setFact = (i: number, f: Fact) => setDraft((d) => (d ? { ...d, facts: d.facts.map((x, j) => (j === i ? f : x)) } : d));

  return (
    <div className="page">
      <TopBar left={<span>Case creator · for teachers</span>} right={<a className="btn small ghost" href="#/">Back</a>} />
      <main className="proof">
        <p className="kicker">New patient in minutes</p>
        <h2>Describe a patient in two sentences. The engine drafts the rest.</h2>
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <label className="label" htmlFor="brief">
            Brief
          </label>
          <textarea id="brief" rows={3} value={brief} onChange={(e) => setBrief(e.target.value)} style={{ width: '100%', padding: 10, borderRadius: 6, border: '1.5px solid var(--line-strong)', background: 'var(--card)', fontSize: 17 }} />
          <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
            <button className="btn primary" onClick={doDraft} disabled={!!busy}>
              Draft the case
            </button>
            {busy ? <span className="muted">{busy}</span> : null}
          </div>
        </div>
        {err ? <div className="notice err">{err}</div> : null}

        {draft ? (
          <>
            <div className="card" style={{ display: 'grid', gridTemplateColumns: '160px 1fr', gap: '8px 14px', alignItems: 'center' }}>
              <Field label="Case id" value={draft.id} onChange={(v) => setDraft({ ...draft, id: v })} />
              <Field label="Name" value={draft.profile.name} onChange={(v) => setDraft({ ...draft, profile: { ...draft.profile, name: v } })} />
              <Field label="Age" value={String(draft.profile.age)} onChange={(v) => setDraft({ ...draft, profile: { ...draft.profile, age: Number(v) || 0 } })} />
              <Field label="Occupation" value={draft.profile.occupation} onChange={(v) => setDraft({ ...draft, profile: { ...draft.profile, occupation: v } })} />
              <Field label="Opening line" value={draft.openingLine} onChange={(v) => setDraft({ ...draft, openingLine: v })} />
              <Field label="Hidden diagnosis" value={draft.hiddenDiagnosis} onChange={(v) => setDraft({ ...draft, hiddenDiagnosis: v })} />
              <span className="label">Medical area</span>
              <select
                value={draft.specialty ?? 'general_medicine'}
                onChange={(e) => setDraft({ ...draft, specialty: e.target.value as Specialty })}
                style={{ padding: 8, borderRadius: 4, border: '1px solid var(--line-strong)', background: 'var(--card)' }}
              >
                {SPECIALTIES.map((s) => (
                  <option key={s} value={s}>
                    {SPECIALTY_LABELS[s]}
                  </option>
                ))}
              </select>
              <span className="label">Persona</span>
              <select
                value={draft.nativePersona}
                onChange={(e) => setDraft({ ...draft, nativePersona: e.target.value })}
                style={{ padding: 8, borderRadius: 4, border: '1px solid var(--line-strong)', background: 'var(--card)' }}
              >
                <option value="downplayer">downplayer</option>
                <option value="worrier">worrier</option>
                <option value="storyteller">storyteller</option>
              </select>
            </div>

            <table className="score" style={{ fontSize: 15 }}>
              <thead>
                <tr>
                  <th>Fact</th>
                  <th>Level</th>
                  <th>Patient says</th>
                  <th>Unlock</th>
                  <th>Trust</th>
                </tr>
              </thead>
              <tbody>
                {draft.facts.map((f, i) =>
                  f.levels.map((lv, li) => (
                    <tr key={`${f.id}-${li}`}>
                      {li === 0 ? (
                        <td rowSpan={f.levels.length} style={{ verticalAlign: 'top' }}>
                          <b>{f.boardLabel}</b>
                          <div className="muted mono" style={{ fontSize: 12 }}>
                            {CATEGORY_LABELS[f.category]} {f.redFlag ? '· red flag' : ''}
                          </div>
                          <button className="btn small ghost" style={{ marginTop: 6 }} onClick={() => setDraft({ ...draft, facts: draft.facts.filter((_, j) => j !== i) })}>
                            remove
                          </button>
                        </td>
                      ) : null}
                      <td className="num">{li + 1}</td>
                      <td>
                        <textarea
                          rows={2}
                          value={lv.says}
                          onChange={(e) => setFact(i, { ...f, levels: f.levels.map((x, k) => (k === li ? { ...x, says: e.target.value } : x)) })}
                          style={{ width: '100%', padding: 6, borderRadius: 4, border: '1px solid var(--line)', background: 'var(--card)' }}
                        />
                      </td>
                      <td>
                        <select value={lv.trigger} disabled={li === 0} onChange={(e) => setFact(i, { ...f, levels: f.levels.map((x, k) => (k === li ? { ...x, trigger: e.target.value as 'asked' | 'followup' } : x)) })}>
                          <option value="asked">asked</option>
                          <option value="followup">follow-up</option>
                        </select>
                      </td>
                      <td>
                        <input
                          type="number"
                          min={0}
                          max={100}
                          value={lv.minTrust ?? ''}
                          placeholder="–"
                          style={{ width: 64, padding: 4 }}
                          onChange={(e) =>
                            setFact(i, {
                              ...f,
                              levels: f.levels.map((x, k) => (k === li ? { ...x, minTrust: e.target.value === '' ? undefined : Number(e.target.value) } : x)),
                            })
                          }
                        />
                      </td>
                    </tr>
                  )),
                )}
              </tbody>
            </table>

            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <button className="btn" onClick={validate} disabled={!!busy}>
                Validate
              </button>
              <button className="btn primary" onClick={save} disabled={!!busy}>
                Save case
              </button>
              <button className="btn" onClick={quicktest} disabled={!!busy || !saved}>
                Quick stress test
              </button>
              <button className="btn teal" onClick={interview} disabled={!!busy || !saved}>
                Interview this patient
              </button>
              <button className="btn small ghost" onClick={() => setJson((x) => !x)}>
                {json ? 'hide' : 'show'} JSON
              </button>
            </div>
            {saved ? <div className="notice">Saved as cases/{saved}.json (reviewed: false). It now appears in the patient picker.</div> : null}
            {problems.length ? (
              <div className="card">
                <p className="label">Validator</p>
                <ul style={{ margin: 0 }}>
                  {problems.map((p, i) => (
                    <li key={i}>{p}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            {quick ? (
              <table className="score">
                <thead>
                  <tr>
                    <th>Student</th>
                    <th>Turns</th>
                    <th>Facts found</th>
                    <th>Leaks</th>
                    <th>Contradictions</th>
                    <th>Invented</th>
                    <th>Breaks</th>
                    <th>Jargon</th>
                  </tr>
                </thead>
                <tbody>
                  {quick.map((q) => (
                    <tr key={q.style}>
                      <td>{q.style}</td>
                      <td className="num">{q.turns}</td>
                      <td className="num">{Math.round(q.factsFound * 100)}%</td>
                      <td className={`num ${q.leaks ? 'bad' : 'good'}`}>{q.leaks}</td>
                      <td className={`num ${q.contradictions ? 'bad' : 'good'}`}>{q.contradictions}</td>
                      <td className={`num ${q.invented ? 'bad' : 'good'}`}>{q.invented}</td>
                      <td className={`num ${q.characterBreaks ? 'bad' : 'good'}`}>{q.characterBreaks}</td>
                      <td className={`num ${q.patientJargon ? 'bad' : 'good'}`}>{q.patientJargon}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
            {json ? (
              <textarea
                rows={24}
                value={JSON.stringify(draft, null, 2)}
                onChange={(e) => {
                  try {
                    setDraft(JSON.parse(e.target.value));
                  } catch {
                    /* keep typing */
                  }
                }}
                style={{ width: '100%', fontFamily: 'var(--f-mono)', fontSize: 13, padding: 10, background: 'var(--card)' }}
              />
            ) : null}
          </>
        ) : null}
      </main>
    </div>
  );
}

function Field({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <>
      <span className="label">{label}</span>
      <input value={value} onChange={(e) => onChange(e.target.value)} style={{ padding: 8, borderRadius: 4, border: '1px solid var(--line-strong)', background: 'var(--card)' }} />
    </>
  );
}
