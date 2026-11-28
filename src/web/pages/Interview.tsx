import { Fragment, useEffect, useRef, useState } from 'react';
import { api, go, openBoardWindow, rememberSession, useSessionStream, fmtClock, type TurnView } from '../api';
import { MoodFace, TopBar, latencyClass } from '../components';
import { VoiceClient, type VoiceStatus } from '../voice';

/** Student view: captions, mic, text fallback, latency HUD. No iceberg here: the student should not see it. */
export function Interview({ sessionId }: { sessionId: string }) {
  const { view } = useSessionStream(sessionId);
  const [text, setText] = useState('');
  const [pending, setPending] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [lat, setLat] = useState<number[]>([]);
  const [, tick] = useState(0);
  // voice
  const [vStatus, setVStatus] = useState<VoiceStatus>('idle');
  const [vDetail, setVDetail] = useState('');
  const [ptt, setPtt] = useState(() => localStorage.getItem('frank.ptt') === '1');
  const [level, setLevel] = useState(0);
  const [speaking, setSpeaking] = useState<'patient' | 'student' | null>(null);
  const [studentPartial, setStudentPartial] = useState('');
  const [patientPartial, setPatientPartial] = useState('');
  const [logLines, setLogLines] = useState<string[]>([]);
  const [recentReply, setRecentReply] = useState(false);
  const [connectNo, setConnectNo] = useState(0);
  const [showLog, setShowLog] = useState(false);
  const voice = useRef<VoiceClient | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const talking = useRef(false);

  const s = view?.snapshot;
  const isVoice = s?.mode === 'voice';
  const turns: TurnView[] = view?.turns ?? [];

  useEffect(() => rememberSession(sessionId), [sessionId]);
  useEffect(() => {
    const t = setInterval(() => tick((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [turns.length, pending, studentPartial, patientPartial]);
  useEffect(() => localStorage.setItem('frank.ptt', ptt ? '1' : '0'), [ptt]);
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

  // Voice connection lifecycle
  useEffect(() => {
    if (!isVoice || !s || s.status !== 'active') return;
    const client = new VoiceClient(
      sessionId,
      { pushToTalk: ptt, eagerness: (localStorage.getItem('frank.eagerness') as 'low') ?? 'low' },
      {
        status: (st, d) => {
          setVStatus(st);
          setVDetail(d ?? '');
        },
        studentPartial: setStudentPartial,
        studentFinal: () => setStudentPartial(''),
        patientPartial: setPatientPartial,
        patientFinal: () => setPatientPartial(''),
        latency: (ms) => setLat((l) => [...l, ms]),
        speaking: setSpeaking,
        level: setLevel,
        log: (line) => setLogLines((l) => [...l.slice(-40), `${new Date().toLocaleTimeString()} ${line}`]),
      },
    );
    voice.current = client;
    client.connect();
    return () => {
      client.close();
      voice.current = null;
    };
    // connect once per session; ptt changes are sent over the open connection
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isVoice, sessionId, s?.status === 'active', connectNo]);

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
      setErr((e2 as Error).message);
    } finally {
      setPending(null);
      inputRef.current?.focus();
    }
  }

  async function end() {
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

  const sorted = [...lat].sort((a, b) => a - b);
  const median = sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)]! : null;
  const last = lat.length ? lat[lat.length - 1]! : null;
  const lastPatientIdx = [...turns].reverse().find((t) => t.role === 'patient')?.index;
  const talkingNow = speaking === 'patient' || (!isVoice && recentReply);
  const first = s.patientName.split(' ')[0];

  return (
    <div className="interview">
      <TopBar
        left={
          <>
            <b>
              {s.patientName}, {s.patientAge}
            </b>
            <span>{s.personaLabel}</span>
            <span className="num">{fmtClock((s.endedAt ?? Date.now()) - s.startedAt)}</span>
          </>
        }
        right={
          <>
            <span className="hud">
              <span className={latencyClass(last)}>
                last <b className="num">{last != null ? `${last} ms` : '–'}</b>
              </span>
              <span className={latencyClass(median)}>
                median <b className="num">{median != null ? `${median} ms` : '–'}</b>
              </span>
            </span>
            <button className="btn small ghost" onClick={openBoardWindow}>
              Board ↗
            </button>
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

      <div style={{ display: 'flex', flexDirection: 'column', minHeight: 0, gap: 8 }}>
      <div className="patientcard">
        <MoodFace mood={s.emotion} sex={s.patientSex} talking={talkingNow} size={76} />
        <div className="who">
          <b>{s.patientName}</b>
          <span className="muted" style={{ fontSize: 14 }}>
            {pending ? `${first} is thinking…` : speaking === 'patient' ? `${first} is talking` : ''}
          </span>
        </div>
      </div>
      <div className="transcript" ref={scroller} aria-live="polite" style={{ flex: 1, minHeight: 0 }}>
        {turns.map((t) => (
          <Fragment key={t.index}>
            <div className={`bubble ${t.role} ${t.index === lastPatientIdx && !patientPartial ? 'latest' : ''}`}>
              <span className="who">
                {t.role === 'student' ? 'You' : first}
                {t.role === 'patient' && t.latencyMs != null && s.mode === 'text' ? <span className="lat">{t.latencyMs} ms</span> : null}
              </span>
              {t.text}
            </div>
            {t.exams?.length ? (
              <div className="examcard">
                <span className="label">Examination findings</span>
                {t.exams.map((e) => (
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
            <div className="bubble patient pending">
              <span className="who">{first}</span>…
            </div>
          </>
        ) : null}
        {studentPartial ? (
          <div className="bubble student pending">
            <span className="who">You</span>
            {studentPartial}
          </div>
        ) : null}
        {patientPartial ? (
          <div className="bubble patient latest">
            <span className="who">{first}</span>
            {patientPartial}
          </div>
        ) : null}
      </div>
      </div>

      <div className="composer">
        {isVoice ? (
          <div className="voicebar">
            <span className={`status-dot ${vStatus === 'live' ? 'on' : vStatus === 'connecting' ? 'warn' : vStatus === 'error' ? 'err' : ''}`} />
            <span className="label">
              {vStatus === 'live' ? (speaking === 'patient' ? `${first} is talking` : speaking === 'student' ? 'listening…' : ptt ? 'hold space or the mic to talk' : 'listening, just talk') : vStatus}
            </span>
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
            <span className="meter" aria-hidden="true">
              <span style={{ width: `${Math.round(level * 100)}%` }} />
            </span>
            <div className="seg" role="group" aria-label="Microphone mode">
              <button aria-pressed={!ptt} onClick={() => setPtt(false)}>
                Hands-free
              </button>
              <button aria-pressed={ptt} onClick={() => setPtt(true)}>
                Push-to-talk
              </button>
            </div>
            {!ptt ? (
              <label className="check" title="How quickly the patient decides you have finished talking">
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
        <form onSubmit={submit}>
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
        {err ? <div className="notice err">{err}</div> : null}
      </div>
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
