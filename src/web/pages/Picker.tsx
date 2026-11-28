import { useEffect, useMemo, useState } from 'react';
import { api, go, openBoardWindow, type Config, type Preset, type Station } from '../api';
import { Face, TopBar } from '../components';
import { STATIONS, isStation } from '../../engine/station';
import { GoalChip } from './Learn';
import { prewarmVoice } from '../voice';
import { setFaceWanted } from '../face';
import { useDebug } from '../debug';
import '../peer.css';

const AREA_ORDER = ['neuroscience', 'dementia', 'cardiology', 'general_medicine'];

/** How the student talks to the patient. Video (voice plus the live face) is the default; voice and text are fallbacks. */
type Mode = 'video' | 'voice' | 'text';
const MODE_KEY = 'medbot.mode';
const MODES: { id: Mode; label: string; start: string }[] = [
  { id: 'video', label: 'Video', start: 'Start video interview' },
  { id: 'voice', label: 'Voice only', start: 'Start voice interview' },
  { id: 'text', label: 'Text only', start: 'Start text interview' },
];
function savedMode(): Mode {
  const m = localStorage.getItem(MODE_KEY);
  return m === 'voice' || m === 'text' ? m : 'video';
}

export function Picker() {
  const [allPresets, setPresets] = useState<Preset[]>([]);
  const [config, setConfig] = useState<Config | null>(null);
  const [area, setArea] = useState<string>('all');
  const [sel, setSel] = useState(() => sessionStorage.getItem('medbot.pick') ?? 'daniel');
  const [station, setStation] = useState<Station>(() => {
    const s = localStorage.getItem('medbot.station');
    return isStation(s) ? s : 'practice';
  });
  const [mode, setMode] = useState<Mode>(savedMode);
  // Team-only switches, shown and used only in debug mode: the pitch always runs the full voice model, online.
  const debug = useDebug();
  const [mini, setMini] = useState(() => localStorage.getItem('frank.mini') === '1');
  const [mock, setMock] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api.presets().then(setPresets).catch((e) => setErr(String(e)));
    api.config().then(setConfig).catch(() => undefined);
  }, []);
  useEffect(() => localStorage.setItem(MODE_KEY, mode), [mode]);
  useEffect(() => localStorage.setItem('frank.mini', mini ? '1' : '0'), [mini]);
  useEffect(() => localStorage.setItem('medbot.station', station), [station]);

  // Persona swaps (the same case with other dials) only in debug mode: Frank and Sabine already show one illness
  // with two personalities.
  const presets = useMemo(() => (debug ? allPresets : allPresets.filter((p) => !p.swap)), [allPresets, debug]);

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
  const useMock = (debug && mock) || offlineOnly;
  const voiceOk = !!config?.realtime.available && !useMock;
  const videoOk = voiceOk && !!config?.avatar?.available;
  // What Start will really open: video falls back to voice without a face key, voice to text without a voice key.
  const effective: Mode = !config ? mode : mode === 'video' && !videoOk ? (voiceOk ? 'voice' : 'text') : mode === 'voice' && !voiceOk ? 'text' : mode;
  // Voice: ask for the microphone while the student is still choosing, so Start connects without a permission pause.
  useEffect(() => {
    if (effective !== 'text' && voiceOk) prewarmVoice();
  }, [effective, voiceOk]);

  async function start() {
    setBusy(true);
    setErr(null);
    try {
      const realtimeModel = debug && mini ? 'gpt-realtime-2.1-mini' : config?.realtime.defaultModel;
      // The interview page reads this to decide whether to open the face (each face minute uses the Anam allowance).
      setFaceWanted(effective === 'video');
      const s = await api.start({ presetId: sel, mode: effective === 'text' ? 'text' : 'voice', mock: useMock, realtimeModel, station });
      go(`interview/${s.id}`);
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="page">
      <TopBar
        left={<span className="hide-sm">Virtual interview patient</span>}
        right={
          <>
            {/* Not judged, so only in debug mode: goals, the learn path, peer roleplay, replay of the last interview. */}
            {debug ? (
              <>
                <GoalChip />
                <a className="btn small" href="#/learn">Learn</a>
                <a className="btn small" href="#/together">Practice with a person</a>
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
              </>
            ) : null}
            <a className="btn small ghost" href="#/create">New patient</a>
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
                <Face persona={p.personaId} sex={p.sex} caseId={p.caseId} age={p.age} />
                <div>
                  <h3>{p.label}</h3>
                  <div className="tags" style={{ marginTop: 6 }}>
                    {p.specialtyLabel ? <span className="tag area">{p.specialtyLabel}</span> : null}
                    <span className="tag">{p.personaLabel.replace(/^The /, '')}</span>
                    {p.swap ? <span className="tag teal">persona swap</span> : null}
                    {p.focus?.length ? <span className="tag teal">made for you</span> : null}
                    {debug && !p.reviewed ? <span className="tag warn">case not yet reviewed</span> : null}
                  </div>
                </div>
              </div>
              <p className="say">“{p.openingLine}”</p>
              <p className="meta">{p.blurb}</p>
              {debug ? <p className="meta">Voice: {p.voice}</p> : null}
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
          <button className="btn primary big" onClick={start} disabled={busy || visiblePresets.length === 0}>
            {busy ? 'Starting…' : MODES.find((m) => m.id === effective)!.start}
          </button>
          <div className="seg tiny modeswitch" role="group" aria-label="How you talk to the patient">
            {MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                aria-pressed={effective === m.id}
                onClick={() => setMode(m.id)}
                disabled={!!config && (m.id === 'video' ? !videoOk : m.id === 'voice' ? !voiceOk : false)}
                title={m.id === 'video' ? 'Talk out loud and see the patient’s face' : m.id === 'voice' ? 'Talk out loud, no face' : 'Type your questions'}
              >
                {m.label}
              </button>
            ))}
          </div>
          <span className="grow" />
          <button
            type="button"
            className="btn small ghost hide-sm"
            onClick={openBoardWindow}
            title="Open the live iceberg board in its own window, for a second screen or the projector (F8)"
          >
            Board window ↗
          </button>
          {debug ? (
            <>
              {effective !== 'text' ? (
                <label className="check">
                  <input type="checkbox" checked={mini} onChange={(e) => setMini(e.target.checked)} /> cheaper voice model (rehearsal)
                </label>
              ) : null}
              <label className="check" title="Deterministic offline patient, no API calls">
                <input type="checkbox" checked={useMock} disabled={offlineOnly} onChange={(e) => setMock(e.target.checked)} /> offline mode
              </label>
              <span className="label hide-sm">{config ? `${config.provider.kind === 'mock' ? 'offline' : config.provider.model} · prompts ${config.promptVersion}` : ''}</span>
            </>
          ) : null}
        </div>
        {debug && effective === 'video' ? <p className="muted" style={{ fontSize: 14, margin: 0 }}>Video uses the team's Anam minutes for as long as the interview is open. Rehearse with Voice only.</p> : null}
        {config && mode !== 'text' && !voiceOk ? <div className="notice">Voice needs the API key and online mode. Text always works.</div> : null}
        {err ? <div className="notice err">{err}</div> : null}
        {debug ? (
          <p className="muted hide-sm" style={{ fontSize: 14 }}>
            Demo keys: <span className="kbd">F8</span> open board window · <span className="kbd">F9</span> reset to this screen · <span className="kbd">F10</span> theme · type “debug” to leave debug mode
          </p>
        ) : null}
      </main>
    </div>
  );
}
