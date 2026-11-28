import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { go } from '../api';
import { Iceberg, MoodFace, Speech, TopBar, chipTier, depthLabels, type BergChip } from '../components';
import { fmtLeft, peer, peerName, recordRound, setPeerName, useRoom, type Cue, type PeerMessage, type RoleCard, type RoomView, type Signal } from '../peer';
import { PeerVoice, type PeerVoiceStatus } from '../peer-voice';
import { recordSession, totalXp } from '../../engine/learner';
import { loadProfile, saveProfile } from '../learner-store';
import '../peer.css';

type V = RoomView;

/** One roleplay room: join, prepare, play (doctor or patient view), debrief, switch roles. */
export function Roleplay({ roomId }: { roomId: string }) {
  const { view, messages, signals, error, skew, refresh } = useRoom(roomId);

  if (error && !view) {
    if (error.status === 403 && error.body?.joinable) return <JoinScreen roomId={roomId} host={error.body.host} mode={error.body.mode} onJoined={refresh} />;
    return (
      <Shell>
        <div className="notice err">{error.status === 403 ? 'This room already has two people.' : error.message}</div>
        <a className="btn" href="#/together">
          Back to the lobby
        </a>
      </Shell>
    );
  }
  if (!view) return <Shell><p className="muted">Opening the room…</p></Shell>;

  const round = view.round;
  if (view.room.partnerLeft && round?.status !== 'ended' && round?.status !== 'scoring') {
    return (
      <Shell>
        <div className="notice">{view.partner?.name ?? 'Your partner'} left the room.</div>
        <a className="btn primary" href="#/together">
          Find a new partner
        </a>
      </Shell>
    );
  }
  if (!round) return <WaitingForFriend view={view} />;
  if (round.status === 'prep') return <Prep view={view} roomId={roomId} onAct={refresh} />;
  if (round.status === 'live') return <Live view={view} roomId={roomId} messages={messages} signals={signals} skew={skew} onAct={refresh} />;
  if (round.status === 'scoring' || !view.result)
    return (
      <Shell view={view}>
        <div className="scoring">
          <div className="pulse" aria-hidden="true">
            <span />
            <span />
          </div>
          <h2>{round.endReason === 'time' ? "Time's up." : 'Round over.'}</h2>
          <p className="muted">The AI is going through the conversation: what was uncovered, how it was asked, how well the patient was played…</p>
        </div>
      </Shell>
    );
  return <Result view={view} roomId={roomId} onAct={refresh} />;
}

function Shell({ children, view, right }: { children: React.ReactNode; view?: V; right?: React.ReactNode }) {
  return (
    <div className="page">
      <TopBar
        left={
          <>
            <a href="#/together">Practice with a person</a>
            {view?.round ? <b>Round {view.round.no}</b> : null}
            {view?.partner ? <span>with {view.partner.name}</span> : null}
          </>
        }
        right={right}
      />
      <main className="room-main">{children}</main>
    </div>
  );
}

/* ---------------------------------------------------------------- join / waiting */

function JoinScreen({ roomId, host, mode, onJoined }: { roomId: string; host?: string; mode?: string; onJoined: () => void }) {
  const [name, setName] = useState(peerName);
  const [err, setErr] = useState<string | null>(null);
  async function join() {
    setPeerName(name.trim());
    try {
      await peer.join(roomId, name.trim() || 'Student');
      onJoined();
    } catch (e) {
      setErr((e as Error).message);
    }
  }
  return (
    <Shell>
      <section className="card narrow">
        <p className="kicker">Invitation</p>
        <h2>{host ?? 'A fellow student'} invited you to a history-taking roleplay.</h2>
        <p className="muted">
          One of you plays the patient, the other the doctor, by {mode === 'voice' ? 'voice' : 'text chat'}. The AI coaches the patient and scores you both. Then you switch.
        </p>
        <label className="field">
          <span className="label">Your name</span>
          <input value={name} onChange={(e) => setName(e.target.value.slice(0, 24))} placeholder="First name or nickname" autoFocus />
        </label>
        <button className="btn primary big" onClick={join}>
          Join
        </button>
        {err ? <div className="notice err">{err}</div> : null}
      </section>
    </Shell>
  );
}

function WaitingForFriend({ view }: { view: V }) {
  const link = `${window.location.origin}${window.location.pathname}#/room/${view.room.id}`;
  const [copied, setCopied] = useState(false);
  return (
    <Shell view={view} right={<LeaveButton roomId={view.room.id} />}>
      <section className="card narrow">
        <p className="kicker">Invite link</p>
        <h2>Send this link to your friend.</h2>
        <div className="linkbox">
          <input readOnly value={link} onFocus={(e) => e.currentTarget.select()} aria-label="Invite link" />
          <button
            className="btn teal"
            onClick={async () => {
              await navigator.clipboard?.writeText(link).catch(() => undefined);
              setCopied(true);
              setTimeout(() => setCopied(false), 1600);
            }}
          >
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
        <div className="waiting inline">
          <div className="pulse small" aria-hidden="true">
            <span />
            <span />
          </div>
          <span className="muted">Waiting for your friend to open it… ({view.room.mode}, {Math.round(view.room.durationMs / 60000)} min)</span>
        </div>
      </section>
    </Shell>
  );
}

function LeaveButton({ roomId, label = 'Leave' }: { roomId: string; label?: string }) {
  return (
    <ConfirmButton
      className="btn small ghost"
      confirm="Sure? Leave"
      onConfirm={async () => {
        await peer.leave(roomId).catch(() => undefined);
        go('together');
      }}
    >
      {label}
    </ConfirmButton>
  );
}

/** A button that asks "Sure?" on the first click instead of a browser dialog. */
function ConfirmButton({ children, confirm, onConfirm, className }: { children: React.ReactNode; confirm: string; onConfirm: () => void | Promise<void>; className?: string }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 3500);
    return () => clearTimeout(t);
  }, [armed]);
  return (
    <button className={`${className ?? ''} ${armed ? 'armed' : ''}`} onClick={() => (armed ? void onConfirm() : setArmed(true))}>
      {armed ? confirm : children}
    </button>
  );
}

/* ---------------------------------------------------------------- prep */

function Prep({ view, roomId, onAct }: { view: V; roomId: string; onAct: () => void }) {
  const role = view.me.role;
  const partner = view.partner;
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [view.round?.no]);
  async function ready() {
    await peer.ready(roomId).catch(() => undefined);
    onAct();
  }
  return (
    <Shell view={view} right={<LeaveButton roomId={roomId} />}>
      <section className="prep">
        <div className="rolehead">
          <p className="kicker">Round {view.round!.no} · {Math.round(view.round!.durationMs / 60000)} minutes · {view.room.mode}</p>
          <h1>{role === 'patient' ? 'You are the patient.' : 'You are the doctor.'}</h1>
          <p className="lead">
            {role === 'patient'
              ? `Read your role card. ${partner?.name ?? 'Your partner'} will take your history. Tell only what they ask for, the way your character would. The AI will whisper hints as you go.`
              : `${partner?.name ?? 'Your partner'} is reading a secret role card. Take their history as you would in an OSCE station. Every fact you uncover scores points: deeper layers score more.`}
          </p>
        </div>
        {role === 'patient' && view.patient ? <RoleCardView card={view.patient.card} told={{}} permitted={{}} early={[]} /> : null}
        {role === 'doctor' && view.doctor ? (
          <div className="card brief">
            <span className="label">Your patient</span>
            <h3>
              {view.doctor.brief.name}, {view.doctor.brief.age}
            </h3>
            <p>{view.doctor.brief.setting}</p>
            <p className="muted">{view.doctor.brief.task}</p>
            <ul className="tips">
              <li>Introduce yourself and start open: “What brings you in today?”</li>
              <li>Follow up: how much, how long, what exactly happened.</li>
              <li>Show empathy and explain why you ask: trust opens the deeper layers.</li>
              <li>Ask about ideas, concerns and expectations. Avoid jargon.</li>
            </ul>
          </div>
        ) : null}
        <div className="readybar">
          <span className="muted">
            {partner ? (partner.ready ? `${partner.name} is ready.` : role === 'doctor' ? `${partner.name} is reading the role card…` : `${partner.name} is getting ready…`) : 'Waiting for your partner…'}
          </span>
          <button className="btn primary big" onClick={ready} disabled={view.me.ready}>
            {view.me.ready ? 'Waiting for partner…' : role === 'patient' ? "I'm ready, start" : 'Ready, start'}
          </button>
        </div>
      </section>
    </Shell>
  );
}

/* ---------------------------------------------------------------- live */

function Live({ view, roomId, messages, signals, skew, onAct }: { view: V; roomId: string; messages: PeerMessage[]; signals: Signal[]; skew: number; onAct: () => void }) {
  const round = view.round!;
  const role = view.me.role!;
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [, tick] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  const ended = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const partnerName = view.partner?.name ?? 'Partner';
  const voiceOn = view.room.mode === 'voice';

  useEffect(() => {
    const id = setInterval(() => tick((x) => x + 1), 500);
    return () => clearInterval(id);
  }, []);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length]);

  const left = (round.startedAt ?? Date.now()) + round.durationMs - (Date.now() + skew);
  useEffect(() => {
    if (left <= 0 && !ended.current) {
      ended.current = true;
      peer.end(roomId).finally(onAct);
    }
  }, [left <= 0]);

  async function send(e?: React.FormEvent, override?: string) {
    e?.preventDefault();
    const t = (override ?? text).trim();
    if (!t || sending) return;
    setSending(true);
    setErr(null);
    try {
      await peer.say(roomId, t);
      setText('');
      onAct();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setSending(false);
      inputRef.current?.focus();
    }
  }

  // Voice: direct audio between the browsers, and captions of my own microphone into the chat.
  const [vStatus, setVStatus] = useState<PeerVoiceStatus>('idle');
  const [vDetail, setVDetail] = useState('');
  const [muted, setMuted] = useState(false);
  const [interim, setInterim] = useState('');
  const voice = useRef<PeerVoice | null>(null);
  const sigRef = useRef(signals);
  sigRef.current = signals;
  useEffect(() => {
    if (!voiceOn) return;
    const v = new PeerVoice({
      roomId,
      role,
      onStatus: (s, d) => {
        setVStatus(s);
        setVDetail(d ?? '');
      },
      onCaption: (t) => {
        setInterim('');
        peer.say(roomId, t, 'caption').then(onAct, () => undefined);
      },
      onInterim: setInterim,
    });
    v.markHistory(sigRef.current.length);
    voice.current = v;
    v.start();
    return () => {
      v.stop();
      voice.current = null;
    };
  }, [voiceOn, roomId, role, round.no]);
  useEffect(() => {
    voice.current?.handleSignals(signals);
  }, [signals.length]);

  const p = view.patient;
  const d = view.doctor;
  const latestCue = p?.cues[p.cues.length - 1];

  return (
    <div className="roomlive">
      <TopBar
        left={
          <>
            <a href="#/together">Roleplay</a>
            <b>Round {round.no}</b>
            <span>{role === 'doctor' ? `You: doctor · ${partnerName}: patient` : `You: patient (${round.label}) · ${partnerName}: doctor`}</span>
            <span className={`timer num ${left < 60_000 ? 'low' : ''}`} aria-label="Time left">
              {fmtLeft(left)}
            </span>
            <span className="partner-dot">
              <span className={`status-dot ${view.partner?.online ? 'on' : 'warn'}`} /> {view.partner?.online ? partnerName : `${partnerName} (connection?)`}
            </span>
          </>
        }
        right={
          <>
            <button
              className="btn small ghost"
              onClick={async () => {
                const reason = window.prompt('What happened? (This ends the round and is logged for the team.)');
                if (reason == null) return;
                await peer.report(roomId, reason).catch(() => undefined);
                go('together');
              }}
            >
              Report a problem
            </button>
            <ConfirmButton
              className="btn small danger"
              confirm="Sure? End now"
              onConfirm={async () => {
                ended.current = true;
                await peer.end(roomId).catch(() => undefined);
                onAct();
              }}
            >
              End round
            </ConfirmButton>
          </>
        }
      />
      <div className={`livegrid ${role}`}>
        <section className="chatcol" aria-label="Conversation">
          <div className="transcript" ref={scroller} aria-live="polite">
            {messages.length === 0 ? (
              <p className="muted empty">{role === 'doctor' ? `Start the consultation: greet ${partnerName.split(' ')[0]} and introduce yourself.` : `Wait for the doctor to greet you, then answer with your opening line: “${p?.card.opening ?? ''}”`}</p>
            ) : null}
            {messages.map((m) => (
              <div key={m.seq} className={`bubble ${m.from === role ? 'student' : 'patient'}`}>
                <span className="who">
                  {m.from === role ? 'You' : partnerName} · {m.from}
                  {m.kind === 'caption' ? <span className="lat">🎙 caption</span> : null}
                </span>
                {m.text}
              </div>
            ))}
            {interim ? (
              <div className="bubble student partial">
                <span className="who">You · speaking</span>
                {interim}
              </div>
            ) : null}
          </div>
          <div className="composer">
            {voiceOn ? (
              <div className="voicebar peer">
                <span className={`status-dot ${vStatus === 'live' ? 'on' : vStatus === 'connecting' || vStatus === 'waiting' ? 'warn' : vStatus === 'error' ? 'err' : ''}`} />
                <span className="label">{voiceText(vStatus, partnerName)}</span>
                {vDetail ? <span className="muted small">{vDetail}</span> : null}
                <span className="grow" />
                <button
                  className="btn small"
                  onClick={() => {
                    const m = !muted;
                    setMuted(m);
                    voice.current?.setMuted(m);
                  }}
                >
                  {muted ? 'Unmute' : 'Mute'}
                </button>
                <button className="btn small ghost" onClick={() => voice.current?.reconnect()}>
                  Reconnect
                </button>
              </div>
            ) : null}
            <form onSubmit={send}>
              <input
                ref={inputRef}
                type="text"
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder={voiceOn ? 'Talk, or type here…' : role === 'doctor' ? `Ask ${partnerName} a question…` : 'Answer as your character…'}
                autoFocus
                aria-label="Your message"
                maxLength={600}
              />
              <button className="btn primary" type="submit" disabled={!text.trim() || sending}>
                Send
              </button>
            </form>
            {err ? <div className="notice err">{err}</div> : null}
          </div>
        </section>
        <aside className="sidecol">
          {role === 'patient' && p ? <PatientPanel p={p} roomId={roomId} latestCue={latestCue} onUse={(s) => {
                setText(s);
                inputRef.current?.focus();
              }} onAct={onAct} analyzing={round.analyzed < messages.length} /> : null}
          {role === 'doctor' && d ? <DoctorPanel d={d} analyzing={round.analyzed < messages.length} /> : null}
        </aside>
      </div>
    </div>
  );
}

function voiceText(s: PeerVoiceStatus, partner: string) {
  switch (s) {
    case 'live':
      return `Talking with ${partner}`;
    case 'connecting':
      return 'Connecting audio…';
    case 'waiting':
      return `Waiting for ${partner}'s audio…`;
    case 'error':
      return 'Audio problem: keep typing, or reconnect';
    case 'closed':
      return 'Audio off';
    default:
      return 'Starting microphone…';
  }
}

/* ---------------------------------------------------------------- patient panel */

const CUE_ICON: Record<string, string> = { allow: '✓', volunteer: '+', wait: '…', followup: '?', repeat: '↺', jargon: '?!', mood: '☺', kind: '♥', scared: '!', early: '!', exam: '⚕', info: 'i' };

function PatientPanel({ p, roomId, latestCue, onUse, onAct, analyzing }: { p: NonNullable<V['patient']>; roomId: string; latestCue?: Cue; onUse: (s: string) => void; onAct: () => void; analyzing: boolean }) {
  const [tab, setTab] = useState<'story' | 'who' | 'act'>('story');
  const cues = [...p.cues].reverse().slice(0, 6);
  return (
    <div className="panel patientpanel">
      <div className="moodcard">
        <MoodFace mood={p.emotion} sex={p.card.sex} caseId={p.card.caseId} age={p.card.age} size={64} />
        <div>
          <span className="label">How you feel</span>
          <b>{p.emotionLabel}</b>
          <span className="howto">{p.howToTalk}</span>
          <div className="minibar" aria-label={`Trust ${p.trust}`}>
            <span style={{ width: `${p.trust}%` }} />
          </div>
          <span className="label">Trust in the doctor: {p.trust}</span>
        </div>
      </div>
      <div className="cues" aria-live="polite">
        <span className="label">AI coach {analyzing ? <span className="dots inline" aria-label="listening"><i /><i /><i /></span> : null}</span>
        {cues.length === 0 ? <p className="muted small">Hints appear here as the doctor asks questions: what you may tell, how you feel, when they used a word you would not know.</p> : null}
        {cues.map((c) => (
          <div key={c.id} className={`cue ${c.kind} ${c.id === latestCue?.id ? 'fresh' : ''}`}>
            <span className="ci" aria-hidden="true">
              {CUE_ICON[c.kind] ?? 'i'}
            </span>
            <span>
              {c.text}
              {c.says ? (
                <button className="says" onClick={() => onUse(c.says!)} title="Put these words in the message box">
                  “{c.says}”
                </button>
              ) : null}
            </span>
          </div>
        ))}
      </div>
      <div className="seg tabs" role="tablist">
        <button aria-pressed={tab === 'story'} onClick={() => setTab('story')}>
          Your story
        </button>
        <button aria-pressed={tab === 'who'} onClick={() => setTab('who')}>
          Who you are
        </button>
        <button aria-pressed={tab === 'act'} onClick={() => setTab('act')}>
          How to act
        </button>
      </div>
      {tab === 'story' ? (
        <StoryList
          card={p.card}
          told={p.told}
          permitted={p.permitted}
          early={p.early}
          onMark={async (factId, level) => {
            await peer.mark(roomId, factId, level).catch(() => undefined);
            onAct();
          }}
          onUse={onUse}
        />
      ) : tab === 'who' ? (
        <WhoYouAre card={p.card} />
      ) : (
        <HowToAct card={p.card} />
      )}
    </div>
  );
}

function factState(key: string, level: number, factId: string, told: Record<string, number>, permitted: Record<string, number>, early: string[]) {
  if ((told[factId] ?? 0) >= level) return early.includes(key) ? 'early' : 'told';
  if ((permitted[factId] ?? 0) >= level) return 'allowed';
  return 'locked';
}

function StoryList({ card, told, permitted, early, onMark, onUse }: { card: RoleCard; told: Record<string, number>; permitted: Record<string, number>; early: string[]; onMark?: (f: string, l: number) => void; onUse?: (s: string) => void }) {
  const groups: { title: string; rule: string; hint: string }[] = [
    { title: 'Tell when asked', rule: 'asked', hint: 'Answer these when the doctor asks about the topic.' },
    { title: 'Only if they dig deeper', rule: 'followup', hint: 'Only when they ask a specific follow-up (how much, how long, what exactly).' },
    { title: 'Only once you trust them', rule: 'trust', hint: 'Keep these back until the doctor has earned your trust.' },
  ];
  const ready = card.facts.filter((f) => factState(f.key, f.level, f.factId, told, permitted, early) === 'allowed');
  return (
    <div className="story">
      {ready.length ? (
        <div className="storygroup ready">
          <span className="label">You may tell now</span>
          {ready.map((f) => (
            <FactRow key={f.key} f={f} state="allowed" onMark={onMark} onUse={onUse} />
          ))}
        </div>
      ) : null}
      {groups.map((g) => (
        <div className="storygroup" key={g.rule}>
          <span className="label" title={g.hint}>
            {g.title}
          </span>
          {card.facts
            .filter((f) => f.rule === g.rule)
            .map((f) => (
              <FactRow key={f.key} f={f} state={factState(f.key, f.level, f.factId, told, permitted, early)} onMark={onMark} onUse={onUse} />
            ))}
        </div>
      ))}
    </div>
  );
}

function FactRow({ f, state, onMark, onUse }: { f: RoleCard['facts'][number]; state: string; onMark?: (f: string, l: number) => void; onUse?: (s: string) => void }) {
  return (
    <div className={`fact ${state}`}>
      <div className="fhead">
        <b>{f.label.replace(/"/g, '')}</b>
        {f.redFlag ? <span className="tag red">warning sign</span> : null}
        <span className="fstate">{state === 'told' ? '✓ told' : state === 'early' ? '! told early' : state === 'allowed' ? 'you may tell' : f.rule === 'trust' ? `trust ${f.minTrust}+` : ''}</span>
      </div>
      <button className="fsays" onClick={() => onUse?.(f.says)} disabled={!onUse} title={onUse ? 'Put these words in the message box' : undefined}>
        “{f.says}”
      </button>
      <div className="fwhen">
        <span>{f.when}</span>
        {onMark && state !== 'told' && state !== 'early' ? (
          <button className="linkish" onClick={() => onMark(f.factId, f.level)} title="Mark as told if the AI missed it">
            I told this
          </button>
        ) : null}
      </div>
    </div>
  );
}

function WhoYouAre({ card }: { card: RoleCard }) {
  return (
    <dl className="who kv">
      <dt>You are</dt>
      <dd>
        {card.name}, {card.age} ({card.pronouns})
      </dd>
      <dt>Work</dt>
      <dd>{card.occupation}</dd>
      <dt>Family</dt>
      <dd>{card.family}</dd>
      <dt>Daily life</dt>
      <dd>{card.dailyLife}</dd>
      <dt>Where</dt>
      <dd>{card.setting}</dd>
      <dt>Opening line</dt>
      <dd>“{card.opening}”</dd>
      {card.anecdotes.length ? (
        <>
          <dt>Little stories</dt>
          <dd>
            {card.anecdotes.map((a) => (
              <div key={a}>“{a}”</div>
            ))}
          </dd>
        </>
      ) : null}
    </dl>
  );
}

function HowToAct({ card }: { card: RoleCard }) {
  return (
    <div className="act">
      <span className="label">Your character: {card.personaLabel}</span>
      <ul>
        {card.personality.map((x) => (
          <li key={x}>{x}</li>
        ))}
      </ul>
      {card.wordsYouDontKnow.length ? (
        <>
          <span className="label">Words you don't understand (ask what they mean)</span>
          <p className="small">{card.wordsYouDontKnow.join(', ')}</p>
        </>
      ) : null}
      <span className="label">You can make up</span>
      <ul>
        {card.improvise.map((x) => (
          <li key={x}>{x}</li>
        ))}
      </ul>
      <span className="label">Never</span>
      <ul>
        {card.never.map((x) => (
          <li key={x}>{x}</li>
        ))}
      </ul>
      <p className="small muted">{card.negatives}</p>
    </div>
  );
}

function RoleCardView({ card, told, permitted, early }: { card: RoleCard; told: Record<string, number>; permitted: Record<string, number>; early: string[] }) {
  return (
    <div className="rolecard">
      <div className="card">
        <WhoYouAre card={card} />
      </div>
      <div className="card">
        <HowToAct card={card} />
      </div>
      <div className="card wide">
        <span className="label">Your story, in layers</span>
        <p className="small muted">Don't learn it by heart: during the roleplay this list stays next to the chat, and the AI tells you when the doctor has earned each part.</p>
        <StoryList card={card} told={told} permitted={permitted} early={early} />
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- doctor panel */

function DoctorPanel({ d, analyzing }: { d: NonNullable<V['doctor']>; analyzing: boolean }) {
  const [hints, setHints] = useState(() => localStorage.getItem('frank.peerHints') !== '0');
  useEffect(() => localStorage.setItem('frank.peerHints', hints ? '1' : '0'), [hints]);
  const labels = ['If you ask', 'If you follow up', 'If they trust you'];
  return (
    <div className="panel doctorpanel">
      <div className="card brief small">
        <span className="label">Your patient</span>
        <b>
          {d.brief.name}, {d.brief.age}
        </b>
        <span className="muted small">{d.brief.setting}</span>
      </div>
      <label className="check">
        <input type="checkbox" checked={hints} onChange={(e) => setHints(e.target.checked)} /> coach hints (turn off for exam mode)
      </label>
      {hints ? (
        <div className="moodcard">
          <MoodFace mood={d.emotion} sex={d.brief.sex} age={d.brief.age} name={d.brief.name} size={60} />
          <div>
            <span className="label">Rapport {analyzing ? <span className="dots inline" aria-label="listening"><i /><i /><i /></span> : null}</span>
            <b>
              {d.emotionLabel} · {d.trust}
            </b>
            <div className="minibar">
              <span style={{ width: `${d.trust}%` }} />
            </div>
            <div className="deltas">
              {d.lastDeltas.map((x, i) => (
                <span key={i} className={`delta ${x.amount > 0 ? 'up' : x.amount < 0 ? 'down' : ''}`}>
                  {x.amount > 0 ? '+' : ''}
                  {x.amount} {x.reason}
                </span>
              ))}
            </div>
          </div>
        </div>
      ) : null}
      <div className="progress">
        <div className="phead">
          <span className="label">Uncovered</span>
          <b className="num">
            {d.counts.found}/{d.counts.total}
          </b>
          <span className="pts num">{d.livePoints} pts</span>
        </div>
        {d.rows.map((row, i) => (
          <div className="miniband" key={i}>
            <span className="label">{labels[i]}</span>
            <div className="chips left">
              {row.map((c) =>
                c.state === 'hidden' ? (
                  <span key={c.key} className="chip hid mini" aria-label="hidden">
                    <span className="ghost">{c.label}</span>
                  </span>
                ) : (
                  <span key={c.key} className={`chip mini ${c.state === 'volunteered' ? 'vol' : 'found'} ${c.redFlag ? 'flag' : ''}`}>
                    {c.label.replace(/"/g, '')}
                  </span>
                ),
              )}
            </div>
          </div>
        ))}
      </div>
      {d.exams.length ? (
        <div className="examcard">
          <span className="label">Examination findings</span>
          {d.exams.map((e) => (
            <div key={e.id}>
              <b>{e.label}:</b> {e.finding}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/* ---------------------------------------------------------------- result */

function Result({ view, roomId, onAct }: { view: V; roomId: string; onAct: () => void }) {
  const r = view.result!;
  const round = view.round!;
  const role = view.me.role!;
  const [drained, setDrained] = useState(false);
  const [stars, setStars] = useState(r.ratingByMe?.stars ?? 0);
  const [note, setNote] = useState(r.ratingByMe?.note ?? '');
  const [rated, setRated] = useState(!!r.ratingByMe);
  const [showCase, setShowCase] = useState(false);
  const [showChat, setShowChat] = useState(false);
  const [fresh, setFresh] = useState(false);
  const [xp, setXp] = useState<{ gained: number; total: number } | null>(null);
  useEffect(() => {
    window.scrollTo(0, 0);
    const t = setTimeout(() => setDrained(true), 700);
    setFresh(recordRound(`${roomId}:${round.no}`, role, round.label, r.score));
    // The doctor's round counts in the learner profile like an AI interview: XP, streak, review cards.
    if (role === 'doctor' && r.outcome) {
      const before = loadProfile();
      const had = before.sessions.some((x) => x.sessionId === r.outcome!.sessionId);
      const { profile, record } = recordSession(before, r.outcome);
      if (!had) saveProfile(profile);
      setXp({ gained: record.xp.total, total: totalXp(had ? before : profile) });
    }
    return () => clearTimeout(t);
  }, [roomId, round.no]);

  const rows: BergChip[][] = useMemo(
    () =>
      [1, 2, 3].map((dep) =>
        r.report.chips
          .filter((c) => c.depth === dep)
          .map((c) => ({ key: `${c.factId}:${c.level}`, label: c.label, state: !drained && c.state === 'missed' ? 'hidden' : c.state === 'missed' ? 'missed' : c.state === 'volunteered' ? 'volunteered' : 'found', tier: chipTier(c) })),
      ),
    [r, drained],
  );
  const sd = r.score.doctor;
  const sp = r.score.patient;
  const partner = view.partner;
  const myBadges = role === 'doctor' ? sd.badges : sp.badges;
  const canSwap = !view.room.closed && !!partner;

  return (
    <Shell view={view} right={<LeaveButton roomId={roomId} label="Leave room" />}>
      <section className="result">
        <div className="rhead">
          <p className="kicker">
            Round {round.no} · {round.label} · {round.endReason === 'time' ? "time's up" : round.endReason === 'left' ? 'partner left' : 'ended'}
          </p>
          <h1>The water drains away.</h1>
          {fresh && myBadges.length ? <p className="newbadges">New: {myBadges.map((b) => b.label).join(', ')} ★</p> : null}
          {xp ? (
            <p className="xpline">
              +{xp.gained} XP in your <a href="#/learn">learning profile</a> ({xp.total} total){r.outcome?.cards.length ? ` · ${r.outcome.cards.length} missed warning sign${r.outcome.cards.length > 1 ? 's' : ''} added to your review cards` : ''}
            </p>
          ) : null}
        </div>

        <div className="scorecards">
          <div className={`card scorecard ${role === 'doctor' ? 'mine' : ''}`}>
            <span className="label">{r.doctorName ?? 'Doctor'} · as the doctor</span>
            <div className="big">
              <span className="v num">{sd.points}</span>
              <span className="muted">points · {Math.round(sd.uncovered * 100)}% of the story uncovered</span>
            </div>
            <Breakdown items={sd.breakdown} />
            <Badges list={sd.badges} />
          </div>
          <div className={`card scorecard ${role === 'patient' ? 'mine' : ''}`}>
            <span className="label">{r.patientName ?? 'Patient'} · as the patient</span>
            <div className="big">
              <span className="v num">{sp.score}</span>
              <span className="muted">/ 100 acting · {sp.label}</span>
            </div>
            <Breakdown items={sp.breakdown.length ? sp.breakdown : [{ label: 'Nothing to take off: stayed in role', points: 0 }]} />
            <Badges list={sp.badges} />
          </div>
        </div>

        <div className="split">
          <div style={{ minWidth: 0 }}>
            <Iceberg rows={rows} drained={drained} labels={depthLabels(r.patientSex)} tip={<Speech said={r.opening} />} />
            <p className="legend">
              <span className="lf">uncovered</span>
              <span className="lv">came up by itself</span>
              <span className="lm">still hidden</span>
            </p>
          </div>
          <div className="coach">
            <p className="label">AI feedback {r.feedback.source === 'rules' ? '(rules)' : ''}</p>
            <div className="fb">
              <b>For {r.doctorName ?? 'the doctor'}:</b> {r.feedback.doctor.summary}
              <ul>
                {r.feedback.doctor.strengths.map((x, i) => (
                  <li key={`s${i}`} className="good">
                    {x}
                  </li>
                ))}
                {r.feedback.doctor.improve.map((x, i) => (
                  <li key={`i${i}`} className="bad">
                    {x}
                  </li>
                ))}
              </ul>
              <p className="trynext">
                <span className="label">Try next time</span> {r.feedback.doctor.tryNext}
              </p>
            </div>
            <div className="fb">
              <b>For {r.patientName ?? 'the patient'}:</b> {r.feedback.patient.summary} <span className="muted">{r.feedback.patient.tip}</span>
            </div>
            {r.report.redFlagsMissed.map((x) => (
              <div className="redflag" key={x.factId}>
                <b>Red flag missed</b>
                <span>
                  {x.label}: {x.why}
                </span>
              </div>
            ))}
            <p className="label">Coaching notes</p>
            {r.report.notes.slice(0, 5).map((n, i) => (
              <div key={i} className={`cn ${n.kind} show`}>
                <span className="mk">{n.kind === 'bad' ? '!' : n.kind === 'good' ? '✓' : '?'}</span>
                <span>
                  <b>{n.title}.</b> {n.text}
                </span>
              </div>
            ))}
          </div>
        </div>

        <div className="card rate">
          {rated ? (
            <p>
              You gave {partner?.name ?? 'your partner'} {'★'.repeat(stars)}
              {note ? ` · “${note}”` : ''}. Thanks!
            </p>
          ) : (
            <>
              <span className="label">Rate {partner?.name ?? 'your partner'} as the {role === 'doctor' ? 'patient' : 'doctor'}</span>
              <div className="stars" role="radiogroup" aria-label="Stars">
                {[1, 2, 3, 4, 5].map((n) => (
                  <button key={n} role="radio" aria-checked={stars === n} className={n <= stars ? 'on' : ''} onClick={() => setStars(n)}>
                    ★
                  </button>
                ))}
              </div>
              <input value={note} onChange={(e) => setNote(e.target.value.slice(0, 200))} placeholder="One thing they did well (optional)" />
              <button
                className="btn"
                disabled={!stars}
                onClick={async () => {
                  await peer.rate(roomId, stars, note).catch(() => undefined);
                  setRated(true);
                  onAct();
                }}
              >
                Send rating
              </button>
            </>
          )}
          {r.ratingForMe ? (
            <p className="fromp">
              {partner?.name ?? 'Your partner'} gave you {'★'.repeat(r.ratingForMe.stars)}
              {r.ratingForMe.note ? `: “${r.ratingForMe.note}”` : ''}
            </p>
          ) : null}
        </div>

        <div className="nextbar">
          {canSwap ? (
            <>
              <button
                className="btn primary big"
                disabled={view.me.swapVote}
                onClick={async () => {
                  await peer.swap(roomId).catch(() => undefined);
                  onAct();
                }}
              >
                {view.me.swapVote ? `Waiting for ${partner!.name}…` : `Switch roles: you play the ${role === 'doctor' ? 'patient' : 'doctor'}`}
              </button>
              {partner!.swapVote && !view.me.swapVote ? <span className="tag teal">{partner!.name} wants to switch</span> : null}
            </>
          ) : (
            <span className="muted">{partner ? 'The room is closed.' : 'Your partner has left.'}</span>
          )}
          <a className="btn" href="#/together">
            Back to the lobby
          </a>
        </div>

        {view.history.length > 1 ? (
          <div className="card">
            <span className="label">This match</span>
            <table className="hist">
              <thead>
                <tr>
                  <th>Round</th>
                  <th>Patient case</th>
                  <th>Doctor</th>
                  <th>Points</th>
                  <th>Patient</th>
                  <th>Acting</th>
                </tr>
              </thead>
              <tbody>
                {view.history.map((h) => (
                  <tr key={h.no}>
                    <td className="num">{h.no}</td>
                    <td>{h.label}</td>
                    <td>{h.doctor}</td>
                    <td className="num">
                      {h.doctorPoints} ({Math.round(h.uncovered * 100)}%)
                    </td>
                    <td>{h.patient}</td>
                    <td className="num">{h.patientScore}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}

        <div className="toggles">
          <button className="btn small ghost" onClick={() => setShowChat((x) => !x)}>
            {showChat ? 'Hide' : 'Show'} the conversation
          </button>
          <button className="btn small ghost" onClick={() => setShowCase((x) => !x)}>
            {showCase ? 'Hide' : 'Show'} the full case
          </button>
        </div>
        {showChat ? (
          <div className="card transcript-static">
            {r.transcript.map((t, i) => (
              <p key={i}>
                <b>{t.role === 'doctor' ? r.doctorName ?? 'Doctor' : r.patientName ?? 'Patient'}:</b> {t.text}
              </p>
            ))}
          </div>
        ) : null}
        {showCase ? (
          <div className="card">
            <p>
              <b>Hidden diagnosis:</b> {r.hiddenDiagnosis}
            </p>
            <dl className="kv">
              {r.truths.map((t) => (
                <div key={t.id} style={{ display: 'contents' }}>
                  <dt>{t.category.replace(/_/g, ' ')}</dt>
                  <dd>{t.truth}</dd>
                </div>
              ))}
            </dl>
          </div>
        ) : null}
      </section>
    </Shell>
  );
}

function Breakdown({ items }: { items: { label: string; points: number }[] }) {
  return (
    <ul className="breakdown">
      {items.map((x) => (
        <li key={x.label}>
          <span>{x.label}</span>
          <b className={`num ${x.points < 0 ? 'neg' : ''}`}>
            {x.points > 0 ? '+' : ''}
            {x.points}
          </b>
        </li>
      ))}
    </ul>
  );
}

function Badges({ list }: { list: { id: string; label: string; why: string }[] }) {
  if (!list.length) return null;
  return (
    <div className="badges">
      {list.map((b) => (
        <span key={b.id} className="badge got" title={b.why}>
          <span className="medal" aria-hidden="true">
            ★
          </span>
          {b.label}
        </span>
      ))}
    </div>
  );
}
