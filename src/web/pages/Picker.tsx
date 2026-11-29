import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { api, go, openBoardWindow, type Config, type Preset, type Station } from '../api';
import { Face, IconButton, TopBar } from '../components';
import { GradientOrb } from '../gradient-orb';
import { TextureOrb } from '../texture-orb';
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
  const [photos, setPhotos] = useState<Record<string, string>>({});

  useEffect(() => {
    api.presets().then(setPresets).catch((e) => setErr(String(e)));
    api.config().then(setConfig).catch(() => undefined);
    api.avatarPreviews().then(setPhotos).catch(() => undefined);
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
            <IconButton icon="plus" label="New patient" href="#/create" />
            <IconButton icon="history" label="Past sessions" href="#/sessions" />
            <IconButton icon="chart" label="Proof: stress-test results" href="#/proof" />
            <IconButton icon="board" label="Open the iceberg board in its own window (F8)" onClick={openBoardWindow} className="hide-sm" />
          </>
        }
      />
      <main className="picker">
        <section className="stage" aria-label="Choose a patient">
          <div className="stagetabs" role="tablist" aria-label="Medical area">
            <button type="button" role="tab" aria-selected={area === 'all'} onClick={() => selectArea('all')}>
              <span className="tabdot all" aria-hidden="true" />
              All patients
            </button>
            {areas.map((a) => (
              <button key={a.id} type="button" role="tab" aria-selected={area === a.id} onClick={() => selectArea(a.id)}>
                <GradientOrb caseId={presets.find((p) => (p.specialty || 'general_medicine') === a.id)?.caseId} className="tabdot" />
                {a.label}
              </button>
            ))}
          </div>

          <Carousel
            loaded={presets.length > 0}
            look={mode}
            photos={photos}
            items={visiblePresets}
            sel={sel}
            onSelect={setSel}
            onStart={start}
            busy={busy}
            debug={debug}
          />

          <div className="stagebar">
            <div className="pillgroup format" role="group" aria-label="Format">
              {(Object.keys(STATIONS) as Station[]).map((k) => (
                <button key={k} type="button" className="pill" aria-pressed={station === k} onClick={() => setStation(k)} title={STATIONS[k].description}>
                  {STATIONS[k].label}
                </button>
              ))}
            </div>
            <div className="pillgroup modes" role="group" aria-label="How you talk to the patient">
              {MODES.map((m) => {
                const off = !!config && (m.id === 'video' ? !videoOk : m.id === 'voice' ? !voiceOk : false);
                return (
                  <button
                    key={m.id}
                    type="button"
                    className={`pill ${off ? 'preview' : ''}`}
                    aria-pressed={mode === m.id}
                    onClick={() => setMode(m.id)}
                    title={off ? `Preview only here: Start opens a ${voiceOk ? 'voice' : 'text'} interview on this machine` : m.id === 'video' ? 'Talk out loud and see the patient’s face' : m.id === 'voice' ? 'Talk out loud, no face' : 'Type your questions'}
                  >
                    {m.label}
                  </button>
                );
              })}
            </div>
            <button className="pill go" onClick={start} disabled={busy || visiblePresets.length === 0}>
              {busy ? 'Starting…' : 'Start interview'}
            </button>
          </div>
        </section>

        {err ? <div className="notice err">{err}</div> : null}
        {debug ? (
          <div className="debugrow">
            {effective !== 'text' ? (
              <label className="check">
                <input type="checkbox" checked={mini} onChange={(e) => setMini(e.target.checked)} /> cheaper voice model (rehearsal)
              </label>
            ) : null}
            <label className="check" title="Deterministic offline patient, no API calls">
              <input type="checkbox" checked={useMock} disabled={offlineOnly} onChange={(e) => setMock(e.target.checked)} /> offline mode
            </label>
            <span className="label">{config ? `${config.provider.kind === 'mock' ? 'offline' : config.provider.model} · prompts ${config.promptVersion}` : ''}</span>
            {effective === 'video' ? <span className="label">Video uses the team's Anam minutes. Rehearse with Voice only.</span> : null}
            <span className="label">
              <span className="kbd">F8</span> board · <span className="kbd">F9</span> reset · <span className="kbd">F10</span> theme
            </span>
          </div>
        ) : null}
      </main>
    </div>
  );
}

/** The caption under a sphere: the first two sentences of the blurb ("41, engineer. A headache that started at the gym."). */
function caption(x: Preset): string {
  const parts = x.blurb.match(/[^.!?]+[.!?]+/g) ?? [x.blurb];
  return parts.slice(0, 2).join('').trim();
}

/** How far item i sits from the selected one (the row stops at both ends, like elevenlabs.io). */
function offsetOf(i: number, c: number): number {
  return i - c;
}

/** The patients as a row of spheres: the chosen one large in the middle, its neighbours smaller to each side. */
function Carousel(p: { loaded: boolean; look: Mode; photos: Record<string, string>; items: Preset[]; sel: string; onSelect: (id: string) => void; onStart: () => void; busy: boolean; debug: boolean }) {
  const n = p.items.length;
  const c = Math.max(0, p.items.findIndex((x) => x.id === p.sel));
  const step = (d: number) => {
    const next = c + d;
    if (next >= 0 && next < n) p.onSelect(p.items[next]!.id);
  };
  const drag = useRef<number | null>(null);
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (e.key === 'ArrowLeft') step(-1);
      else if (e.key === 'ArrowRight') step(1);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  });
  return (
    <div
      className={`carousel ${p.loaded ? 'ready' : ''}`}
      onPointerDown={(e) => (drag.current = e.clientX)}
      onPointerUp={(e) => {
        if (drag.current == null) return;
        const dx = e.clientX - drag.current;
        drag.current = null;
        if (Math.abs(dx) > 50) step(dx < 0 ? 1 : -1);
      }}
    >
      <div className="ctrack">
      {p.items.map((x, i) => {
        const off = offsetOf(i, c);
        const pos = off === 0 ? 'center' : Math.abs(off) === 1 ? 'near' : Math.abs(off) === 2 ? 'far' : 'gone';
        return (
          <div key={x.id} className={`citem ${pos}`} style={{ '--off': off } as CSSProperties} aria-hidden={pos === 'gone' || pos === 'far'}>
            <button
              type="button"
              className={`corb ${p.look === 'text' ? '' : 'withpfp'}`}
              onClick={() => (off === 0 ? p.onStart() : p.onSelect(x.id))}
              disabled={off === 0 && p.busy}
              aria-label={off === 0 ? `Start the interview with ${x.name}` : `Choose ${x.name}`}
              tabIndex={pos === 'center' || pos === 'near' ? 0 : -1}
              title={off === 0 ? `“${x.openingLine}”` : undefined}
            >
              <Portrait x={x} look={p.look} photo={p.photos[x.caseId]} still={pos === 'gone'} />
              {off === 0 ? (
                <span className="play" aria-hidden="true">
                  <svg viewBox="0 0 24 24">
                    <path d="M8.5 6.2v11.6a1 1 0 0 0 1.5.86l9.3-5.8a1 1 0 0 0 0-1.72L10 5.34a1 1 0 0 0-1.5.86z" />
                  </svg>
                </span>
              ) : null}
            </button>
            <div className="ctext">
              <b>{x.name.split(' ')[0]}</b>
              <span>
                {caption(x)}
                {p.debug && !x.reviewed ? ' (not reviewed)' : ''}
              </span>
            </div>
          </div>
        );
      })}
      </div>
      <span className="cedge left" aria-hidden="true" />
      <span className="cedge right" aria-hidden="true" />
      {n > 1 ? (
        <>
          <button type="button" className="carrow prev" onClick={() => step(-1)} disabled={c === 0} aria-label="Previous patient">
            <svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6" /></svg>
          </button>
          <button type="button" className="carrow next" onClick={() => step(1)} disabled={c === n - 1} aria-label="Next patient">
            <svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6" /></svg>
          </button>
        </>
      ) : null}
    </div>
  );
}

/** What stands for the patient in the row: the living sphere (text), the drawn face (voice), the video face's photo (video). */
function Portrait({ x, look, photo, still }: { x: Preset; look: Mode; photo?: string; still: boolean }) {
  if (look === 'video' && photo) {
    return (
      <span className="pfp photo">
        <img src={photo} alt="" draggable={false} loading="lazy" />
      </span>
    );
  }
  if (look === 'voice' || look === 'video') {
    return (
      <span className="pfp drawn">
        <Face persona={x.personaId} sex={x.sex} caseId={x.caseId} age={x.age} />
      </span>
    );
  }
  return still ? <GradientOrb caseId={x.caseId} /> : <TextureOrb caseId={x.caseId} />;
}
