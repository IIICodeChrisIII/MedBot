import { useEffect, useState } from 'react';
import { api, go, openBoardWindow, type Config, type Preset } from '../api';
import { Face, TopBar } from '../components';
import '../peer.css';

export function Picker() {
  const [presets, setPresets] = useState<Preset[]>([]);
  const [config, setConfig] = useState<Config | null>(null);
  const [sel, setSel] = useState('frank');
  const [mode, setMode] = useState<'voice' | 'text'>(() => (localStorage.getItem('frank.mode') as 'voice' | 'text') ?? 'text');
  const [mini, setMini] = useState(() => localStorage.getItem('frank.mini') === '1');
  const [mock, setMock] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api.presets().then(setPresets).catch((e) => setErr(String(e)));
    api.config().then(setConfig).catch(() => undefined);
  }, []);
  useEffect(() => localStorage.setItem('frank.mode', mode), [mode]);
  useEffect(() => localStorage.setItem('frank.mini', mini ? '1' : '0'), [mini]);

  const offlineOnly = config?.provider.kind === 'mock';
  const voiceOk = !!config?.realtime.available && !mock;

  async function start() {
    setBusy(true);
    setErr(null);
    try {
      const realtimeModel = mini ? 'gpt-realtime-2.1-mini' : config?.realtime.defaultModel;
      const s = await api.start({ presetId: sel, mode: voiceOk ? mode : 'text', mock: mock || offlineOnly, realtimeModel });
      go(`interview/${s.id}`);
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="page">
      <TopBar
        left={<span>Virtual interview patient · HackaTUM 2026</span>}
        right={
          <>
            <button className="btn small ghost" onClick={openBoardWindow}>Board window ↗</button>
            <a className="btn small ghost" href="#/together">Practice with a person</a>
            <a className="btn small ghost" href="#/create">New patient</a>
            <button
              className="btn small ghost"
              onClick={async () => {
                const list = await api.sessions().catch(() => []);
                const last = list.find((x) => x.studentTurns > 0);
                if (last) go(`replay/${last.id}`);
              }}
            >
              Replay last
            </button>
            <a className="btn small ghost" href="#/sessions">Past sessions</a>
            <a className="btn small ghost" href="#/proof">Proof</a>
          </>
        }
      />
      <main className="picker">
        <div className="hero">
          <p className="kicker">History-taking practice</p>
          <h1>Who would you like to interview?</h1>
          <p className="lead">Each patient knows their whole story but only tells what you ask for, the way you ask for it. Kindness opens them up. Jargon shuts them down.</p>
        </div>

        <div className="people" role="group" aria-label="Patients">
          {presets.map((p) => (
            <button key={p.id} type="button" className="pcard" aria-pressed={sel === p.id} onClick={() => setSel(p.id)} onDoubleClick={start}>
              <div className="facewrap">
                <Face persona={p.personaId} sex={p.sex} />
                <div>
                  <h3>{p.label}</h3>
                  <div className="tags" style={{ marginTop: 6 }}>
                    <span className="tag">{p.personaLabel.replace(/^The /, '')}</span>
                    {p.swap ? <span className="tag teal">persona swap</span> : null}
                    {!p.reviewed ? <span className="tag warn">case not yet reviewed</span> : null}
                  </div>
                </div>
              </div>
              <p className="say">“{p.openingLine}”</p>
              <p className="meta">{p.blurb}</p>
              <p className="meta">Voice: {p.voice}</p>
            </button>
          ))}
        </div>

        <div className="startbar">
          <div className="seg" role="group" aria-label="Mode">
            <button aria-pressed={mode === 'voice'} onClick={() => setMode('voice')} disabled={!config?.realtime.available}>Voice</button>
            <button aria-pressed={mode === 'text'} onClick={() => setMode('text')}>Text</button>
          </div>
          {mode === 'voice' ? (
            <label className="check">
              <input type="checkbox" checked={mini} onChange={(e) => setMini(e.target.checked)} /> cheaper voice model (rehearsal)
            </label>
          ) : null}
          <label className="check" title="Deterministic offline patient, no API calls">
            <input type="checkbox" checked={mock || offlineOnly} disabled={offlineOnly} onChange={(e) => setMock(e.target.checked)} /> offline mode
          </label>
          <span className="grow" />
          <span className="label">{config ? `${config.provider.kind === 'mock' ? 'offline' : config.provider.model} · prompts ${config.promptVersion}` : ''}</span>
          <button className="btn primary big" onClick={start} disabled={busy || presets.length === 0}>
            {busy ? 'Starting…' : 'Start interview'}
          </button>
        </div>
        <a className="peerpromo" href="#/together">
          <span>
            <b>New: practice with a real person.</b>
            <span className="muted">Pair up with another student online now. One plays the patient from a role card, one takes the history; the AI coaches and scores you both.</span>
          </span>
          <span className="btn teal">Find a partner →</span>
        </a>
        {mode === 'voice' && !voiceOk ? <div className="notice">Voice needs the API key and online mode. Text mode always works.</div> : null}
        {err ? <div className="notice err">{err}</div> : null}
        <p className="muted" style={{ fontSize: 14 }}>
          Demo keys: <span className="kbd">F8</span> open board window · <span className="kbd">F9</span> reset to this screen
        </p>
      </main>
    </div>
  );
}
