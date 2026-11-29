import type { BoardSnapshot } from '../engine/session';
import type { TraceItem, TraceTurn } from '../engine/trace';

/**
 * The engine trace on the live board: for each question, what the gate read, which facts the rules opened or kept
 * closed (and why), how trust moved, and what the ledger found in the answer. Newest question first.
 */

const KIND: Record<TraceItem['kind'], { label: string; tone: 'ok' | 'stop' | 'muted' | 'warn' }> = {
  told: { label: 'opened', tone: 'ok' },
  volunteered: { label: 'volunteered', tone: 'ok' },
  recall: { label: 'recalled', tone: 'ok' },
  withheld: { label: 'withheld', tone: 'stop' },
  followup: { label: 'not yet', tone: 'stop' },
  prereq: { label: 'not yet', tone: 'stop' },
  repeat: { label: 'already told', tone: 'muted' },
  jargon: { label: 'jargon', tone: 'warn' },
  role: { label: 'in character', tone: 'warn' },
  exam: { label: 'exam', tone: 'muted' },
  leak: { label: 'leak caught', tone: 'warn' },
  none: { label: '·', tone: 'muted' },
};

const FLAG_LABEL: Record<string, string> = {
  leak: 'said more than asked',
  contradiction: 'contradiction',
  invented: 'invented fact',
  patient_jargon: 'medical jargon',
  character_break: 'character break',
};

function ms(v?: number): string {
  if (v == null) return '–';
  return v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${Math.round(v)} ms`;
}

function gateLine(t: TraceTurn, model: string): string {
  const who = t.gate.source === 'llm' ? model : 'offline rules';
  const time = t.gate.ms != null ? ` ${ms(t.gate.ms)}` : '';
  if (t.gate.path === 'prepared') return `gate${time} · ${t.gate.early ? 'guessed while you were still talking' : 'decided before the answer'} · ${who}`;
  if (t.gate.path === 'recall') return `gate${time} · voice looked it up (recall), rules checked it · ${who}`;
  return `gate${time} · decided before the reply · ${who}`;
}

function Item({ it }: { it: TraceItem }) {
  const k = KIND[it.kind];
  return (
    <div className={`ti ${k.tone}`}>
      <span className="tk">{k.label}</span>
      <div className="tb">
        <span className="tt">
          {it.redFlag ? <span className="rf" title="red flag">▲</span> : null}
          {it.topic}
          {it.level ? <span className="lv"> · level {it.level}</span> : null}
          {it.why ? <span className="why"> · {it.why}</span> : null}
        </span>
        {it.says ? <span className="says">“{it.says}”</span> : null}
      </div>
    </div>
  );
}

function Turn({ t, model, voice, latest }: { t: TraceTurn; model: string; voice: boolean; latest: boolean }) {
  const dTrust = t.trust.after - t.trust.before;
  const r = t.reply;
  return (
    <div className={`tturn${latest ? ' latest' : ''}`}>
      <div className="tq">
        <span className="n num">#{t.n}</span>
        <span className="q">{t.question}</span>
      </div>
      <div className="tgate mono">{gateLine(t, model)}</div>
      {t.tags.length ? (
        <div className="ttags">
          {t.tags.map((g) => (
            <span key={g}>{g}</span>
          ))}
        </div>
      ) : null}
      <div className="titems">
        {t.items.map((it, i) => (
          <Item key={i} it={it} />
        ))}
      </div>
      <div className="ttrust mono">
        trust {t.trust.before} → <b className={dTrust > 0 ? 'up' : dTrust < 0 ? 'down' : ''}>{t.trust.after}</b>
        {t.trust.deltas.filter((d) => d.amount !== 0).length ? (
          <span className="dl">
            {' '}
            ({t.trust.deltas
              .filter((d) => d.amount !== 0)
              .map((d) => `${d.amount > 0 ? '+' : ''}${d.amount} ${d.reason}`)
              .join(', ')}
            )
          </span>
        ) : null}
      </div>
      <div className="treply mono">
        {r ? (
          <>
            {voice ? 'first audio' : 'reply'} {ms(r.latencyMs)}
            {r.interrupted ? ' · cut off, kept what was heard' : ''}
            {' · '}
            {r.check ? (
              r.check.flags > 0 ? (
                <span className="bad">
                  ledger: {r.flags.map((f) => FLAG_LABEL[f.type] ?? f.type).join(', ')} → corrected next turn
                </span>
              ) : (
                <span className="good">
                  {r.check.stated === 0 ? 'ledger ✓ no case facts stated, no flags' : `ledger ✓ ${r.check.stated} fact${r.check.stated === 1 ? '' : 's'} matched the case`}
                  {r.check.remembered ? `, ${r.check.remembered} new detail${r.check.remembered === 1 ? '' : 's'} pinned` : ''}
                </span>
              )
            ) : (
              <span className="muted">ledger checking…</span>
            )}
          </>
        ) : (
          <span className="muted">answering…</span>
        )}
      </div>
    </div>
  );
}

export function EngineTrace({ s }: { s: BoardSnapshot }) {
  const turns = [...s.trace].reverse();
  const model = s.provider.kind === 'mock' ? 'offline rules' : s.provider.model;
  return (
    <section className="card trace" aria-label="Engine trace">
      <div className="thead">
        <p className="label" style={{ margin: 0 }}>
          Engine · what the rules decided
        </p>
        <span className="mono tmeta">
          in the patient's prompt: <b>{s.counts.revealed}</b> of {s.counts.total} fact levels
        </span>
      </div>
      {turns.length === 0 ? (
        <p className="muted" style={{ margin: 0 }}>
          Ask a question. Each one shows here: what the gate read, which facts the rules opened or kept closed, and
          what the ledger found in the answer.
        </p>
      ) : (
        <div className="tlist">
          {turns.map((t, i) => (
            <Turn key={t.n} t={t} model={model} voice={s.mode === 'voice'} latest={i === 0} />
          ))}
        </div>
      )}
    </section>
  );
}
