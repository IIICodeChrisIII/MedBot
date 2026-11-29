import { Fragment, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { api, go, rememberSession, useSessionStream, fmtClock, type TurnView } from '../api';
import { IconButton, TopBar, latencyClass } from '../components';
import { useDebug } from '../debug';
import { Orb, orbColors, orbSeed, type AgentState } from '../orb-lazy';
import { TextureOrb } from '../texture-orb';
import { VoiceClient, pttWanted, setPttWanted, prerecallWanted, setPrerecallWanted, fastFaceWanted, setFastFaceWanted, subtitlesWanted, setSubtitlesWanted, type LiveItem, type MicKind, type VoiceStatus } from '../voice';
import '../subtitles.css';
import { faceWanted, setFaceWanted, type FaceState } from '../face';
import { transcriptRows } from '../transcript';
import { STATIONS } from '../../engine/station';
import type { Emotion } from '../../engine/trust';

const FACE_VIDEO_ID = 'patient-face';

/** Student view: captions, mic, text fallback, latency HUD. No iceberg here: the student should not see it. */
export function Interview({ sessionId }: { sessionId: string }) {
  const { view } = useSessionStream(sessionId);
  // OSCE: reading time before the interview (the clock starts when the student enters the room).
  const [reading, setReading] = useState<boolean | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [hintBusy, setHintBusy] = useState(false);
  const autoEnded = useRef(false);
  const [text, setText] = useState('');
  const [pending, setPending] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [lat, setLat] = useState<number[]>([]);
  const [, tick] = useState(0);
  // voice
  const [vStatus, setVStatus] = useState<VoiceStatus>('idle');
  const [vDetail, setVDetail] = useState('');
  const [ptt, setPtt] = useState(pttWanted);
  const [level, setLevel] = useState(0);
  const [speaking, setSpeaking] = useState<'patient' | 'student' | null>(null);
  const [live, setLive] = useState<LiveItem[]>([]);
  const [liveBase, setLiveBase] = useState(0);
  const [mic, setMic] = useState<MicKind>(() => (localStorage.getItem('frank.mic') === 'laptop' ? 'laptop' : 'headset'));
  const [logLines, setLogLines] = useState<string[]>([]);
  const [recentReply, setRecentReply] = useState(false);
  const [connectNo, setConnectNo] = useState(0);
  const [showLog, setShowLog] = useState(false);
  // The patient's face (voice mode, when the server has an Anam key)
  const [faceAvail, setFaceAvail] = useState(false);
  const [voiceAvail, setVoiceAvail] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [faceOn, setFaceOn] = useState(faceWanted);
  const [face, setFace] = useState<{ state: FaceState; detail?: string }>({ state: 'off' });
  const [clientNo, setClientNo] = useState(0);
  const [pace, setPace] = useState<{ wpm: number; fast: boolean } | null>(null);
  // Speed and subtitles (voice options)
  const [fastAnswers, setFastAnswers] = useState(prerecallWanted);
  const [fastFace, setFastFace] = useState(fastFaceWanted);
  const [subsOn, setSubsOn] = useState(subtitlesWanted);
  const [subtitle, setSubtitle] = useState<string | null>(null);
  const voice = useRef<VoiceClient | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const inputRef = useRef<HTMLInputElement>(null);
  const talking = useRef(false);
  // Team-only readouts (latency, pace, voice options, log) are shown in debug mode only.
  const debug = useDebug();
  const levelRef = useRef(0);
  levelRef.current = level;
  const getMicLevel = useRef(() => levelRef.current).current;

  const s = view?.snapshot;
  const isVoice = s?.mode === 'voice';
  const turns: TurnView[] = view?.turns ?? [];
  const rows = transcriptRows(turns, live, liveBase);

  useEffect(() => rememberSession(sessionId), [sessionId]);
  useEffect(() => {
    if (!s || reading !== null) return;
    setReading(s.station === 'osce' && s.studentTurns === 0 && s.status === 'active' && sessionStorage.getItem(`medbot.read.${sessionId}`) !== '1');
  }, [s, reading, sessionId]);
  useEffect(() => {
    const t = setInterval(() => tick((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, []);
  // Follow the conversation, unless the student scrolled up to reread something.
  const lastRow = rows[rows.length - 1];
  // The face: on when the server offers it and the student has not switched it off. The video element is in the
  // page before this runs (effects run after the render that shows it).
  const showFace = !!isVoice && faceAvail && faceOn && s?.status === 'active' && reading === false;
  // Every new message (a question, the patient thinking, the reply) locks the view to the bottom again; while a
  // reply streams in it keeps following, unless the student scrolled up in between to reread something.
  const lastPatientKey = [...rows].reverse().find((r) => r.role === 'patient')?.key;
  useLayoutEffect(() => {
    stick.current = true;
  }, [rows.length, pending, lastPatientKey]);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [rows.length, lastRow?.text, pending, showFace, lastPatientKey]);
  useEffect(() => localStorage.setItem('frank.mic', mic), [mic]);
  useEffect(() => setPttWanted(ptt), [ptt]);
  useEffect(() => setFaceWanted(faceOn), [faceOn]);
  useEffect(() => setPrerecallWanted(fastAnswers), [fastAnswers]);
  useEffect(() => setFastFaceWanted(fastFace), [fastFace]);
  useEffect(() => setSubtitlesWanted(subsOn), [subsOn]);
  useEffect(() => {
    api
      .config()
      .then((c) => {
        setFaceAvail(!!c.avatar?.available);
        setVoiceAvail(!!c.realtime?.available && c.provider?.kind !== 'mock');
      })
      .catch(() => undefined);
  }, []);
  const patientCount = turns.filter((t) => t.role === 'patient').length;
  useEffect(() => {
    if (patientCount <= 1) return;
    setRecentReply(true);
    const id = setTimeout(() => setRecentReply(false), 2500);
    return () => clearTimeout(id);
  }, [patientCount]);
  useEffect(() => {
    if (s?.mode === 'text') {
      const fromServer = turns.filter((t) => t.role === 'patient' && typeof t.latencyMs === 'number').map((t) => t.latencyMs!);
      setLat(fromServer);
    }
  }, [turns.length, s?.mode]);

  // Voice connection lifecycle (not during OSCE reading time)
  useEffect(() => {
    if (!isVoice || !s || s.status !== 'active' || reading !== false) return;
    setLive([]);
    setLiveBase(turns.reduce((m, t) => Math.max(m, t.index + 1), 0));
    // A new interview: the patient says its greeting aloud, once (not after a reconnect or a switch back to voice).
    const greeting = () => {
      const key = `medbot.greeted.${sessionId}`;
      const fresh = turns.length === 1 && turns[0]!.role === 'patient' && s.studentTurns === 0;
      if (!fresh || sessionStorage.getItem(key) === '1') return undefined;
      sessionStorage.setItem(key, '1');
      return turns[0]!.text;
    };
    const client = new VoiceClient(
      sessionId,
      {
        pushToTalk: ptt,
        eagerness: (localStorage.getItem('frank.eagerness') as 'low') ?? 'low',
        mic,
        prerecall: fastAnswers,
        // The WebSocket path only pays off with the face (its audio goes straight in); voice alone keeps WebRTC.
        // (localStorage medbot.transport=ws forces it, for testing the player without spending face minutes.)
        transport: (fastFace && faceOn && faceAvail) || localStorage.getItem('medbot.transport') === 'ws' ? 'ws' : 'webrtc',
        greet: greeting(),
      },
      {
        status: (st, d) => {
          setVStatus(st);
          setVDetail(d ?? '');
        },
        items: setLive,
        latency: (ms) => setLat((l) => [...l, ms]),
        speaking: setSpeaking,
        level: setLevel,
        log: (line) => setLogLines((l) => [...l.slice(-40), `${new Date().toLocaleTimeString()} ${line}`]),
        face: (state, detail) => setFace({ state, detail }),
        pace: (wpm, fast) => setPace({ wpm, fast }),
        subtitle: setSubtitle,
      },
    );
    voice.current = client;
    setClientNo((n) => n + 1);
    client.connect();
    return () => {
      client.close();
      voice.current = null;
    };
    // connect once per session; ptt changes are sent over the open connection
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isVoice, sessionId, s?.status === 'active', connectNo, reading]);

  useEffect(() => {
    voice.current?.setFace(showFace ? FACE_VIDEO_ID : null);
    if (!showFace) setFace({ state: 'off' });
  }, [showFace, clientNo]);

  // Timed stations: end automatically when the clock runs out.
  const remaining = s?.timeLimitMs != null && s.status === 'active' && reading === false ? s.startedAt + s.timeLimitMs - Date.now() : null;
  useEffect(() => {
    if (remaining !== null && remaining <= 0 && !autoEnded.current) {
      autoEnded.current = true;
      void end();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remaining !== null && remaining <= 0]);

  async function askHint() {
    setHintBusy(true);
    try {
      const h = await api.hint(sessionId);
      setHint(h.text);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setHintBusy(false);
    }
  }

  useEffect(() => {
    voice.current?.setPushToTalk(ptt);
  }, [ptt]);

  // Space bar = push to talk (when not typing)
  useEffect(() => {
    if (!isVoice || !ptt) return;
    const down = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat || document.activeElement === inputRef.current) return;
      e.preventDefault();
      talking.current = true;
      voice.current?.pttDown();
    };
    const up = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || !talking.current) return;
      e.preventDefault();
      talking.current = false;
      voice.current?.pttUp();
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, [isVoice, ptt]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const q = text.trim();
    if (!q || !s || s.status !== 'active') return;
    setText('');
    setErr(null);
    if (isVoice && voice.current && vStatus === 'live') {
      voice.current.sendText(q);
      return;
    }
    setPending(q);
    try {
      await api.say(sessionId, q);
    } catch (e2) {
      const msg = (e2 as Error).message;
      if (/time is up/i.test(msg)) {
        go(`report/${sessionId}`);
        return;
      }
      setErr(msg);
    } finally {
      setPending(null);
      inputRef.current?.focus();
    }
  }

  async function end() {
    // Save the last captions before the report is made.
    await voice.current?.drain().catch(() => undefined);
    voice.current?.close();
    await api.end(sessionId).catch(() => undefined);
    go(`report/${sessionId}`);
  }

  if (!s) {
    return (
      <div className="page">
        <TopBar />
        <p className="muted">Loading interview…</p>
      </div>
    );
  }
  if (reading) {
    return (
      <ReadingRoom
        sessionId={sessionId}
        onEnter={async () => {
          sessionStorage.setItem(`medbot.read.${sessionId}`, '1');
          await api.begin(sessionId).catch(() => undefined);
          setReading(false);
        }}
      />
    );
  }

  const sorted = [...lat].sort((a, b) => a - b);
  const median = sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)]! : null;
  const last = lat.length ? lat[lat.length - 1]! : null;
  const latestPatientKey = [...rows].reverse().find((r) => r.role === 'patient' && !r.failed)?.key;
  const latestExamRow = [...rows].reverse().find((r) => r.exams?.length);
  const talkingNow = speaking === 'patient' || (!isVoice && recentReply);
  const first = s.patientName.split(' ')[0];
  const colors = orbColors(s.caseId);
  const seed = orbSeed(s.caseId);
  const waitingForPatient =
    !!pending || (isVoice && vStatus === 'live' && speaking === null && lastRow?.role === 'student' && !lastRow.partial && !lastRow.failed);
  const agent: AgentState =
    s.status !== 'active'
      ? null
      : talkingNow
        ? 'talking'
        : speaking === 'student'
          ? 'listening'
          : waitingForPatient
            ? 'thinking'
            : isVoice && vStatus === 'live' && !ptt
              ? 'listening'
              : null;
  const stateText =
    agent === 'talking'
      ? `${first} is talking`
      : agent === 'thinking'
        ? `${first} is thinking…`
        : speaking === 'student'
          ? 'Listening…'
          : s.status !== 'active'
            ? 'Interview ended'
            : isVoice
              ? vStatus === 'live'
                ? ptt
                  ? 'Hold space or the mic to talk'
                  : 'Listening, just talk'
                : vStatus === 'connecting'
                  ? 'Connecting…'
                  : ' '
              : ' ';
  const statusText =
    s.status !== 'active'
      ? 'Interview ended'
      : vStatus === 'live'
      ? speaking === 'patient'
        ? `${first} is talking`
        : speaking === 'student'
          ? 'Listening…'
          : ptt
            ? 'Hold space or the mic to talk'
            : 'Listening, just talk'
      : vStatus === 'connecting'
        ? 'Connecting…'
        : vStatus === 'error'
          ? 'Voice problem'
          : vStatus === 'closed'
            ? 'Voice off'
            : 'Starting…';

  return (
    <div className={`interview ${showFace ? 'hasface' : ''}`}>
      <TopBar
        left={
          <>
            <b>
              {s.patientName}, {s.patientAge}
            </b>
            {debug ? <span className="hide-sm">{s.personaLabel}</span> : null}
            {remaining !== null ? (
              <span className={`countdown num ${remaining < 60_000 ? 'low' : ''}`} title={`${STATIONS[s.station].label}: time left`}>
                {fmtClock(Math.max(0, remaining))} left
              </span>
            ) : (
              <span className="num">{fmtClock((s.endedAt ?? Date.now()) - s.startedAt)}</span>
            )}
            {s.station === 'sprint' ? (
              <span className="tag red num" title="Red flags found">
                red flags {s.redFlags.found}/{s.redFlags.total}
              </span>
            ) : null}
          </>
        }
        right={
          <>
            {debug ? (
            <span className="hud hide-sm">
              <span className={latencyClass(last)}>
                last <b className="num">{last != null ? `${last} ms` : '–'}</b>
              </span>
              <span className={latencyClass(median)}>
                median <b className="num">{median != null ? `${median} ms` : '–'}</b>
              </span>
              {isVoice ? (
                <span className={pace?.fast ? 'slow' : 'ok'} title="Your pace on your last longer question, in words a minute. About 130 to 160 is easy for a patient to follow.">
                  your pace <b className="num">{pace ? `${pace.wpm}/min` : '–'}</b>
                </span>
              ) : null}
            </span>
            ) : null}
            <IconButton icon="slides" label="Slides" href="/deck.html" className="hide-sm" />
            {s.status === 'active' ? (
              <button className="btn small danger" onClick={end}>
                End interview
              </button>
            ) : (
              <>
                <button className="btn small" onClick={() => api.resume(sessionId).catch((e) => setErr((e as Error).message))}>
                  Continue
                </button>
                <a className="btn small teal" href={`#/report/${sessionId}`}>
                  See report
                </a>
              </>
            )}
          </>
        }
      />

      {s.status === 'active' ? (
        <MediumTabs
          current={!isVoice ? 'text' : faceOn && faceAvail ? 'video' : 'voice'}
          voiceAvail={voiceAvail}
          faceAvail={faceAvail}
          busy={switching}
          onPick={async (m) => {
            if (m === 'video') setFaceOn(true);
            if (m === 'voice') setFaceOn(false);
            const wantVoice = m !== 'text';
            if (wantVoice === isVoice) return;
            setSwitching(true);
            try {
              await api.setMode(sessionId, wantVoice ? 'voice' : 'text');
            } catch (e) {
              setErr((e as Error).message);
            } finally {
              setSwitching(false);
            }
          }}
        />
      ) : (
        <span />
      )}
      <div className={`convo ${showFace ? 'withface' : isVoice ? 'voiceonly' : ''}`}>
        {showFace ? (
          <FaceStage
            first={first}
            name={s.patientName}
            mood={s.emotion}
            sex={s.patientSex}
            caseId={s.caseId}
            age={s.patientAge}
            talking={speaking === 'patient'}
            face={face}
            exam={latestExamRow?.exams?.length ? { key: latestExamRow.key, items: latestExamRow.exams } : null}
            onUnblock={() => void voice.current?.unblockFace()}
            onRetry={() => voice.current?.retryFace()}
            subtitle={subsOn ? subtitle : null}
          />
        ) : (
          <>
            {isVoice ? (
              <div className="voicestage">
                <div className="orbwell">
                  <div className="orbdisc">
                    <Orb colors={colors} seed={seed} agentState={agent} getInputVolume={getMicLevel} />
                  </div>
                </div>
                <div className="vname">{s.patientName}</div>
                <div className={`vstate ${agent === 'thinking' ? 'shimmer' : ''}`}>{stateText}</div>
              </div>
            ) : (
              <div className="patientcard">
                <TextureOrb caseId={s.caseId} className={`mini ${agent ?? 'idle'}`} />
                <div className="who">
                  <b>{s.patientName}</b>
                  <span className="muted sub">{agent === 'talking' || agent === 'thinking' ? stateText : ' '}</span>
                </div>
              </div>
            )}
            <div
              className="transcript"
              ref={scroller}
              aria-live="polite"
              onScroll={(e) => {
                const el = e.currentTarget;
                stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
              }}
            >
              {rows.map((r) => (
                <Fragment key={r.key}>
                  <div className={`bubble ${r.role} ${r.key === latestPatientKey ? 'latest' : ''} ${r.partial ? 'partial' : ''} ${r.failed ? 'failed' : ''}`}>
                    <span className="who">
                      {r.role === 'student' ? 'You' : first}
                      {r.role === 'patient' && r.latencyMs != null && s.mode === 'text' ? <span className="lat">{r.latencyMs} ms</span> : null}
                    </span>
                    {r.text ? r.text : <span className="dots" aria-label="still listening"><i /><i /><i /></span>}
                  </div>
                  {r.exams?.length ? (
                    <div className="examcard">
                      <span className="label">Examination findings</span>
                      {r.exams.map((e) => (
                        <div key={e.id}>
                          <b>{e.label}:</b> {e.finding}
                        </div>
                      ))}
                    </div>
                  ) : null}
                </Fragment>
              ))}
              {pending ? (
                <>
                  <div className="bubble student">
                    <span className="who">You</span>
                    {pending}
                  </div>
                  <div className="bubble patient partial">
                    <span className="who">{first}</span>
                    <span className="dots" aria-label="thinking"><i /><i /><i /></span>
                  </div>
                </>
              ) : null}
            </div>
          </>
        )}
      </div>

      <div className="composer">
        {isVoice ? (
          <div className="voicebar">
            {ptt ? (
              <button
                className={`mic ${talking.current ? 'talking' : 'live'}`}
                aria-label="Hold to talk"
                onPointerDown={() => {
                  talking.current = true;
                  voice.current?.pttDown();
                }}
                onPointerUp={() => {
                  talking.current = false;
                  voice.current?.pttUp();
                }}
                onPointerLeave={() => {
                  if (talking.current) {
                    talking.current = false;
                    voice.current?.pttUp();
                  }
                }}
              >
                <MicIcon />
              </button>
            ) : (
              <span className={`mic ${speaking === 'student' ? 'talking' : 'live'}`} aria-hidden="true">
                <MicIcon />
              </span>
            )}
            <div className="vstatus">
              <span className="line">
                <span className={`status-dot ${vStatus === 'live' ? 'on' : vStatus === 'connecting' ? 'warn' : vStatus === 'error' ? 'err' : ''}`} />
                <span className="label">{statusText}</span>
              </span>
              {debug ? (
                <span className="meter" aria-hidden="true">
                  <span style={{ transform: `scaleX(${level.toFixed(3)})` }} />
                </span>
              ) : null}
            </div>
            <div className="seg" role="group" aria-label="Microphone mode">
              <button aria-pressed={ptt} onClick={() => setPtt(true)}>
                Push-to-talk
              </button>
              <button aria-pressed={!ptt} onClick={() => setPtt(false)}>
                Hands-free
              </button>
            </div>
          </div>
        ) : null}
        {isVoice && debug ? (
          <div className="voiceopts">
            <label title="Headset: mic close to the mouth. Laptop: built-in or desk mic (stronger noise filter).">
              mic
              <select
                value={mic}
                onChange={(e) => {
                  const m = e.target.value as MicKind;
                  setMic(m);
                  voice.current?.setMic(m);
                }}
              >
                <option value="headset">headset</option>
                <option value="laptop">laptop / desk</option>
              </select>
            </label>
            {!ptt ? (
              <label title="How long a pause the patient waits for before deciding you have finished talking">
                waits
                <select
                  defaultValue={localStorage.getItem('frank.eagerness') ?? 'low'}
                  onChange={(e) => {
                    localStorage.setItem('frank.eagerness', e.target.value);
                    voice.current?.setEagerness(e.target.value as 'low');
                  }}
                >
                  <option value="low">long (pauses ok)</option>
                  <option value="medium">medium</option>
                  <option value="high">short (fast)</option>
                </select>
              </label>
            ) : null}
            {faceAvail ? (
              <label title="Show the patient's face, lip-synced to the voice. Every minute uses the team's small Anam allowance: keep it off except for the presentation.">
                <input type="checkbox" aria-label="Show the patient's face" checked={faceOn} onChange={(e) => setFaceOn(e.target.checked)} />
                face (uses avatar minutes)
              </label>
            ) : null}
            <label title="The patient's facts are decided while you are still talking, so the answer starts sooner. Switch off to use the older look-up (reconnects).">
              <input
                type="checkbox"
                checked={fastAnswers}
                onChange={(e) => {
                  setFastAnswers(e.target.checked);
                  setConnectNo((n) => n + 1);
                }}
              />
              fast answers
            </label>
            {faceAvail ? (
              <label title="With the face on: the voice goes straight into the face instead of through the browser's audio, so the face starts talking sooner (reconnects).">
                <input
                  type="checkbox"
                  checked={fastFace}
                  onChange={(e) => {
                    setFastFace(e.target.checked);
                    setConnectNo((n) => n + 1);
                  }}
                />
                fast face
              </label>
            ) : null}
            {faceAvail ? (
              <label title="Subtitles under the patient's face while they talk">
                <input type="checkbox" checked={subsOn} onChange={(e) => setSubsOn(e.target.checked)} />
                subtitles
              </label>
            ) : null}
            <button className="btn small ghost" onClick={() => setShowLog((x) => !x)}>
              {showLog ? 'hide log' : 'log'}
            </button>
          </div>
        ) : null}
        {isVoice && s.status === 'active' && (vStatus === 'error' || vStatus === 'closed') ? (
          <div className="notice err" style={{ display: 'flex', gap: 12, alignItems: 'center', justifyContent: 'space-between' }}>
            <span>Voice {vStatus === 'error' ? `problem: ${vDetail}` : 'connection closed'}. You can keep typing below, or reconnect.</span>
            <button className="btn small" onClick={() => setConnectNo((n) => n + 1)}>
              Reconnect
            </button>
          </div>
        ) : null}
        {showLog ? (
          <pre className="card mono" style={{ fontSize: 12, maxHeight: 160, overflow: 'auto', margin: 0 }}>
            {logLines.join('\n')}
          </pre>
        ) : null}
        {hint ? (
          <div className="hintcard" role="status">
            <span className="label">Tutor hint</span>
            <span>{hint}</span>
            <button className="btn small ghost" onClick={() => setHint(null)} aria-label="Close hint">
              ×
            </button>
          </div>
        ) : null}
        {/* Video: the student talks to the face, so no text box (it comes back if the voice fails). */}
        {showFace && vStatus !== 'error' && vStatus !== 'closed' ? null : (
        <form onSubmit={submit}>
          {STATIONS[s.station].hints && s.status === 'active' ? (
            <button type="button" className="btn ghost hintbtn" onClick={askHint} disabled={hintBusy} title="A Socratic nudge from the tutor (costs 5 XP)">
              {hintBusy ? '…' : `Hint${s.hintsUsed ? ` (${s.hintsUsed})` : ''}`}
            </button>
          ) : null}
          <input
            ref={inputRef}
            type="text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={isVoice ? `Or type a question for ${first}…` : `Ask ${first} a question…`}
            disabled={s.status !== 'active'}
            autoFocus={!isVoice}
            aria-label="Your question"
          />
          <button className="btn primary" type="submit" disabled={!text.trim() || !!pending || s.status !== 'active'}>
            Ask
          </button>
        </form>
        )}
        {err ? <div className="notice err">{err}</div> : null}
      </div>
    </div>
  );
}

/** OSCE reading time: the door note for 60 seconds, then the student enters the room and the 8 minutes start. */
function ReadingRoom({ sessionId, onEnter }: { sessionId: string; onEnter: () => void }) {
  const [note, setNote] = useState<Awaited<ReturnType<typeof api.doorNote>> | null>(null);
  const [left, setLeft] = useState(60_000);
  const entered = useRef(false);
  const onEnterRef = useRef(onEnter);
  onEnterRef.current = onEnter;
  useEffect(() => {
    api.doorNote(sessionId).then((n) => {
      setNote(n);
      setLeft(n.readingMs);
    }).catch(() => undefined);
  }, [sessionId]);
  useEffect(() => {
    if (!note) return;
    const t0 = Date.now();
    const id = setInterval(() => {
      const l = note.readingMs - (Date.now() - t0);
      setLeft(l);
      if (l <= 0 && !entered.current) {
        entered.current = true;
        onEnterRef.current();
      }
    }, 250);
    return () => clearInterval(id);
  }, [note]);
  const enter = () => {
    if (entered.current) return;
    entered.current = true;
    onEnterRef.current();
  };
  return (
    <div className="page">
      <TopBar left={<b>OSCE station · reading time</b>} right={<span className="countdown num">{fmtClock(Math.max(0, left))}</span>} />
      <main className="doornote">
        <p className="kicker">Door note</p>
        {note ? (
          <>
            <h2>{note.patient}</h2>
            <p className="lead">{note.setting}</p>
            <div className="card">
              <p className="label">Your task</p>
              <p style={{ margin: '6px 0 0', fontSize: 20 }}>{note.task}</p>
              <p className="muted" style={{ margin: '10px 0 0' }}>
                You will have {Math.round((note.limitMs ?? 0) / 60_000)} minutes with the patient. The interview ends on its own when the time is up.
              </p>
            </div>
          </>
        ) : (
          <p className="muted">Loading the door note…</p>
        )}
        <div className="readbar" aria-hidden="true">
          <span style={{ width: `${note ? Math.max(0, Math.min(100, (100 * left) / note.readingMs)) : 100}%` }} />
        </div>
        <button className="btn primary big" onClick={enter} style={{ alignSelf: 'flex-start' }}>
          Enter the room now
        </button>
      </main>
    </div>
  );
}

/**
 * The patient's face: live video from the face service, with the drawn face as a stand-in while it connects or
 * when it is not available (the voice works either way).
 */
function FaceStage(p: {
  first: string;
  name: string;
  mood: Emotion;
  sex: string;
  caseId: string;
  age: number;
  talking: boolean;
  face: { state: FaceState; detail?: string };
  exam: { key: string; items: NonNullable<TurnView['exams']> } | null;
  onUnblock: () => void;
  onRetry: () => void;
  /** What the patient is saying now (null: no subtitle). */
  subtitle?: string | null;
}) {
  const [ratio, setRatio] = useState<number | null>(null);
  const [dismissedExam, setDismissedExam] = useState<string | null>(null);
  const { state, detail } = p.face;
  const live = state === 'live';
  const updateRatio = (v: HTMLVideoElement) => {
    if (v.videoWidth > 0 && v.videoHeight > 0) setRatio(Math.max(0.75, Math.min(2.2, v.videoWidth / v.videoHeight)));
  };
  const msg =
    state === 'connecting'
      ? detail === 'reconnecting'
        ? `Reconnecting ${p.first}'s face…`
        : detail === 'waiting'
          ? `Waiting for the last face session to close…`
          : `Connecting ${p.first}'s face…`
      : state === 'blocked'
        ? 'The browser paused the video until you click.'
        : state === 'failed'
          ? `No face right now${detail ? ` (${detail})` : ''}. ${p.first} still talks.`
          : '';
  const showExam = p.exam && p.exam.key !== dismissedExam;
  return (
    <div className={`facestage ${live ? 'live' : ''}`} style={ratio ? ({ '--face-ratio': String(ratio) } as CSSProperties) : undefined}>
      <video
        id={FACE_VIDEO_ID}
        autoPlay
        playsInline
        aria-label={`${p.name}, live video`}
        onLoadedMetadata={(e) => updateRatio(e.currentTarget)}
        onResize={(e) => updateRatio(e.currentTarget)}
      />
      {!live ? (
        <div className="faceveil">
          <div className="orbwell" style={{ width: 150, height: 150 }}>
            <div className="orbdisc">
              <Orb colors={orbColors(p.caseId)} seed={orbSeed(p.caseId)} agentState={p.talking ? 'talking' : 'thinking'} />
            </div>
          </div>
          {msg ? <span className="facemsg">{msg}</span> : null}
          {state === 'blocked' ? (
            <button className="btn small primary" onClick={p.onUnblock}>
              Show {p.first}
            </button>
          ) : null}
          {state === 'failed' ? (
            <button className="btn small" onClick={p.onRetry}>
              Try the face again
            </button>
          ) : null}
        </div>
      ) : null}
      {live && p.subtitle ? (
        <div className="facesub" aria-hidden="true">
          <span>{p.subtitle}</span>
        </div>
      ) : null}
      {showExam ? (
        <div className="faceexam" role="status">
          <div className="fhead">
            <span className="label">Examination findings</span>
            <button className="btn small ghost" onClick={() => setDismissedExam(p.exam!.key)} aria-label="Close examination findings">
              ×
            </button>
          </div>
          {p.exam!.items.map((e) => (
            <div key={e.id}>
              <b>{e.label}:</b> {e.finding}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function MicIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
    </svg>
  );
}

type Medium = 'video' | 'voice' | 'text';
const MEDIA: { id: Medium; label: string }[] = [
  { id: 'video', label: 'Video' },
  { id: 'voice', label: 'Voice' },
  { id: 'text', label: 'Text' },
];

/**
 * Switch medium mid-interview (Video · Voice · Text): a sliding pill, also swipeable. The conversation, the clock and
 * the patient's state carry on; video is voice with the face on.
 */
function MediumTabs(p: { current: Medium; voiceAvail: boolean; faceAvail: boolean; busy: boolean; onPick: (m: Medium) => void }) {
  const idx = MEDIA.findIndex((m) => m.id === p.current);
  const ok = (m: Medium) => (m === 'text' ? true : m === 'voice' ? p.voiceAvail : p.voiceAvail && p.faceAvail);
  const start = useRef<number | null>(null);
  const step = (d: number) => {
    for (let i = idx + d; i >= 0 && i < MEDIA.length; i += d) {
      if (ok(MEDIA[i]!.id)) return p.onPick(MEDIA[i]!.id);
    }
  };
  return (
    <div className="mediumrow">
      <div
        className={`mtabs ${p.busy ? 'busy' : ''}`}
        role="tablist"
        aria-label="How you talk to the patient"
        style={{ '--i': idx } as CSSProperties}
        onPointerDown={(e) => (start.current = e.clientX)}
        onPointerUp={(e) => {
          if (start.current == null) return;
          const dx = e.clientX - start.current;
          start.current = null;
          if (Math.abs(dx) > 30) step(dx > 0 ? 1 : -1);
        }}
      >
        <span className="mthumb" aria-hidden="true" />
        {MEDIA.map((m) => (
          <button
            key={m.id}
            type="button"
            role="tab"
            aria-selected={p.current === m.id}
            disabled={!ok(m.id) || p.busy}
            title={ok(m.id) ? undefined : m.id === 'video' ? 'Video needs the face key on the server' : 'Voice needs the API key and online mode'}
            onClick={() => p.current !== m.id && p.onPick(m.id)}
          >
            {m.label}
          </button>
        ))}
      </div>
    </div>
  );
}
