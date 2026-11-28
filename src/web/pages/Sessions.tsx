import { useEffect, useState } from 'react';
import { api, go } from '../api';
import { TopBar } from '../components';

/** Past sessions: open the report, or replay one on the board (fallback if live audio fails). */
export function Sessions() {
  const [list, setList] = useState<Awaited<ReturnType<typeof api.sessions>>>([]);
  useEffect(() => {
    api.sessions().then(setList).catch(() => undefined);
  }, []);
  return (
    <div className="page">
      <TopBar left={<span>Past sessions</span>} right={<a className="btn small ghost" href="#/">Back</a>} />
      <main className="proof">
        <h2>Past sessions</h2>
        <table className="score">
          <thead>
            <tr>
              <th>Started</th>
              <th>Patient</th>
              <th>Persona</th>
              <th>Mode</th>
              <th>Turns</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.map((s) => (
              <tr key={s.id}>
                <td className="num">{new Date(s.startedAt).toLocaleString()}</td>
                <td>{s.caseId}</td>
                <td>{s.personaId}</td>
                <td>{s.mode}</td>
                <td className="num">{s.studentTurns}</td>
                <td style={{ display: 'flex', gap: 8 }}>
                  <button
                    className="btn small primary"
                    onClick={async () => {
                      const r = await api.resume(s.id).catch((e) => alert((e as Error).message));
                      if (r) go(`interview/${r.id}`);
                    }}
                  >
                    Continue
                  </button>
                  {s.mode === 'text' ? (
                    <button
                      className="btn small ghost"
                      title="Continue this interview by voice"
                      onClick={async () => {
                        const r = await api.resume(s.id, 'voice').catch((e) => alert((e as Error).message));
                        if (r) go(`interview/${r.id}`);
                      }}
                    >
                      as voice
                    </button>
                  ) : null}
                  <a className="btn small" href={`#/replay/${s.id}`}>
                    Replay
                  </a>
                  <a className="btn small ghost" href={`#/report/${s.id}`}>
                    Report
                  </a>
                  <button
                    className="btn small ghost"
                    onClick={async () => {
                      await api.activate(s.id);
                      go('board');
                    }}
                  >
                    Show on board
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {list.length === 0 ? <p className="muted">No saved sessions yet.</p> : null}
      </main>
    </div>
  );
}
