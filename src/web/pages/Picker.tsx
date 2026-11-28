import { useEffect, useMemo, useState } from 'react';
import { api, go, openBoardWindow, type Config, type Preset, type Station } from '../api';
import { Face, TopBar } from '../components';
import { STATIONS, isStation } from '../../engine/station';
import { GoalChip } from './Learn';
import { prewarmVoice } from '../voice';
import { faceWanted, setFaceWanted } from '../face';
import '../peer.css';

const AREA_ORDER = ['neuroscience', 'dementia', 'cardiology', 'general_medicine'];

export function Picker() {
  const [presets, setPresets] = useState<Preset[]>([]);
  const [config, setConfig] = useState<Config | null>(null);
  const [area, setArea] = useState<string>('all');
  const [sel, setSel] = useState(() => sessionStorage.getItem('medbot.pick') ?? 'lukas');
  const [station, setStation] = useState<Station>(() => {
    const s = localStorage.getItem('medbot.station');
    return isStation(s) ? s : 'practice';
  });
  const [mode, setMode] = useState<'voice' | 'text'>(() => (localStorage.getItem('frank.mode') as 'voice' | 'text') ?? 'text');
  const [mini, setMini] = useState(() => localStorage.getItem('frank.mini') === '1');
  const [face, setFace] = useState(faceWanted);
  const [mock, setMock] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api.presets().then(setPresets).catch((e) => setErr(String(e)));
    api.config().then(setConfig).catch(() => undefined);
  }, []);
  useEffect(() => localStorage.setItem('frank.mode', mode), [mode]);
  useEffect(() => localStorage.setItem('frank.mini', mini ? '1' : '0'), [mini]);
  useEffect(() => setFaceWanted(face), [face]);
  useEffect(() => localStorage.setItem('medbot.station', station), [station]);

  const areas = useMemo(() => {
    const map = new Map<string, { id: string; label: string; count: number }>();
    for (const p of presets) {
      const id = p.specialty || 'general_medicine';
      const existing = map.get(id);
      if (existing) existing.count += 1;
      else map.set(id, { id, label: p.specialtyLabel || id, count: 1 });
    }
    return Array.from(map.values()).sort((a, b) => {
      const ai = AREA_ORDER.indexOf(a.id);
      const bi = AREA_ORDER.indexOf(b.id);
      if (ai !== -1 || bi !== -1) return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi);
      return a.label.localeCompare(b.label);
    });
  }, [presets]);

  const visiblePresets = useMemo(
    () => (area === 'all' ? presets : presets.filter((p) => (p.specialty || 'general_medicine') === area)),
    [presets, area],
  );

  useEffect(() => {
    // Keep selection valid on initial load (if a stored preset id is absent) and when filtering by medical area.
    if (visiblePresets.length && !visiblePresets.some((p) => p.id === sel)) {
      setSel(visiblePresets[0]!.id);
    }
  }, [visiblePresets, sel]);

  function selectArea(next: string) {
    setArea(next);
    const nextList = next === 'all' ? presets : presets.filter((p) => (p.specialty || 'general_medicine') === next);
    if (nextList.length && !nextList.some((p) => p.id === sel)) {
      setSel(nextList[0]!.id);
    }
  }

  const offlineOnly = config?.provider.kind === 'mock';
  const voiceOk = !!config?.realtime.available && !mock;
  // Voice: ask for the microphone while the student is still choosing, so Start connects without a permission pause.
  useEffect(() => {
    if (mode === 'voice' && voiceOk) prewarmVoice();
  }, [mode, voiceOk]);

  async function start() {
    setBusy(true);
    setErr(null);
    try {
      const realtimeModel = mini ? 'gpt-realtime-2.1-mini' : config?.realtime.defaultModel;
      const s = await api.start({ presetId: sel, mode: voiceOk ? mode : 'text', mock: mock || offlineOnly, realtimeModel, station });
      go(`interview/${s.id}`);
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="page">
      <TopBar
        left={<span className="hide-sm">Virtual interview patient · HackaTUM 2026</span>}
        right={
          <>
            <GoalChip />
            <a className="btn small" href="#/learn">Learn</a>
            <a className="btn small" href="#/together">Practice with a person</a>
            <button className="btn small ghost hide-sm" onClick={openBoardWindow}>Board window ↗</button>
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

        <section className="areabar" aria-labelledby="medical-area-heading">
          <div className="areabar-head">
            <h2 id="medical-area-heading" className="label">Medical area</h2>
            {presets.length > 0 ? (
              <span className="areabar-meta">
                {area === 'all'
                  ? `${presets.length} ${presets.length === 1 ? 'patient' : 'patients'} across ${areas.length} ${areas.length === 1 ? 'area' : 'areas'}`
                  : `${visiblePresets.length} ${visiblePresets.length === 1 ? 'patient' : 'patients'} in ${areas.find((a) => a.id === area)?.label ?? area}`}
              </span>
            ) : null}
          </div>
          <div className="areapills" role="group" aria-label="Medical area">
            <button type="button" className="areapill" aria-pressed={area === 'all'} onClick={() => selectArea('all')}>
              <span>All areas</span>
              {presets.length > 0 ? <span className="count num">{presets.length}</span> : null}
            </button>
            {areas.map((a) => (
              <button key={a.id} type="button" className="areapill" aria-pressed={area === a.id} onClick={() => selectArea(a.id)}>
                <span>{a.label}</span>
                <span className="count num">{a.count}</span>
              </button>
            ))}
          </div>
        </section>

        <div className="people" role="group" aria-label="Patients">
          {visiblePresets.map((p) => (
            <button key={p.id} type="button" className="pcard" aria-pressed={sel === p.id} onClick={() => setSel(p.id)} onDoubleClick={start}>
              <div className="facewrap">
                <Face persona={p.personaId} sex={p.sex} />
                <div>
                  <h3>{p.label}</h3>
                  <div className="tags" style={{ marginTop: 6 }}>
                    {p.specialtyLabel ? <span className="tag area">{p.specialtyLabel}</span> : null}
                    <span className="tag">{p.personaLabel.replace(/^The /, '')}</span>
                    {p.swap ? <span className="tag teal">persona swap</span> : null}
                    {p.focus?.length ? <span className="tag teal">made for you</span> : null}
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

        <div className="stations" role="group" aria-label="Format">
          {(Object.keys(STATIONS) as Station[]).map((k) => (
            <button key={k} type="button" className="station" aria-pressed={station === k} onClick={() => setStation(k)}>
              <b>{STATIONS[k].label}</b>
              <span>{STATIONS[k].description}</span>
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
          {mode === 'voice' && config?.avatar?.available ? (
            <label className="check" title="Live, lip-synced face for the patient. Every minute uses the team's small Anam allowance: keep it off except for the presentation.">
              <input type="checkbox" checked={face} onChange={(e) => setFace(e.target.checked)} /> patient face (uses avatar minutes, save for the demo)
            </label>
          ) : null}
          <label className="check" title="Deterministic offline patient, no API calls">
            <input type="checkbox" checked={mock || offlineOnly} disabled={offlineOnly} onChange={(e) => setMock(e.target.checked)} /> offline mode
          </label>
          <span className="grow" />
          <span className="label hide-sm">{config ? `${config.provider.kind === 'mock' ? 'offline' : config.provider.model} · prompts ${config.promptVersion}` : ''}</span>
          <button className="btn primary big" onClick={start} disabled={busy || visiblePresets.length === 0}>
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
        <p className="muted hide-sm" style={{ fontSize: 14 }}>
          Demo keys: <span className="kbd">F8</span> open board window · <span className="kbd">F9</span> reset to this screen
        </p>
      </main>
    </div>
  );
}
