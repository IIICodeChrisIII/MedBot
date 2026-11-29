import { useId, type ReactNode } from 'react';
import type { BoardSnapshot } from './api';
import { toggleTheme, useTheme } from './theme';
import { setDebug, useDebug } from './debug';

/* ---------------------------------------------------------------- iceberg */

export const DEPTHS = ['Says it himself', 'If you ask', 'If you follow up', 'If he trusts you'];
export function depthLabels(sex: string) {
  return sex === 'female' ? ['Says it herself', 'If you ask', 'If you follow up', 'If she trusts you'] : DEPTHS;
}

export interface BergChip {
  key: string;
  label: string;
  state: 'hidden' | 'found' | 'new' | 'missed' | 'volunteered';
  /**
   * How important the fact is: 'flag' (red flag, a safety question) or 'key' (a teaching point). Shown only on
   * revealed or missed chips, so a hidden chip never gives away that something important is behind it.
   */
  tier?: 'flag' | 'key';
  title?: string;
  /** The fact this chip belongs to (lets the report spotlight every level of one fact). */
  factId?: string;
  /** Step back visually (report: routine facts the student missed). */
  dim?: boolean;
}

/** Tier of a fact for the iceberg: red flags first, then key teaching points. */
export function chipTier(c: { redFlag: boolean; key?: boolean }): BergChip['tier'] {
  return c.redFlag ? 'flag' : c.key ? 'key' : undefined;
}

/** A red warning triangle: the mark of a red flag on the iceberg. */
export function FlagMark({ className = 'mk' }: { className?: string }) {
  return (
    <svg className={`${className} flagmk`} viewBox="0 0 20 18" aria-hidden="true">
      <path className="tri" d="M10 1.2 L18.8 16.8 L1.2 16.8 Z" />
      <path className="bang" d="M10 6.6 V11.2" />
      <circle className="dot" cx="10" cy="14" r="1.15" />
    </svg>
  );
}

/** A small star: the mark of a key fact on the iceberg. */
export function KeyMark({ className = 'mk' }: { className?: string }) {
  return (
    <svg className={`${className} keymk`} viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 1.3 L10 5.6 L14.7 6.2 L11.3 9.4 L12.1 14.1 L8 11.8 L3.9 14.1 L4.7 9.4 L1.3 6.2 L6 5.6 Z" />
    </svg>
  );
}

/**
 * Ice outline of each underwater band. x is percent of the berg's width, y percent of the band's height. Every
 * band spans the full width and starts exactly where the band above ends, so the outline stays one continuous
 * shape whatever height each band grows to. `pad` keeps the chips inside the slanted sides.
 */
const BANDS = [
  { fill: 'M15,0 L85,0 L88.5,46 L92,100 L8,100 L11.5,54 Z', edge: ['M85,0 L88.5,46 L92,100', 'M15,0 L11.5,54 L8,100'], seam: '', pad: 16 },
  { fill: 'M8,0 L92,0 L95,48 L97,100 L3,100 L5,52 Z', edge: ['M92,0 L95,48 L97,100', 'M8,0 L5,52 L3,100'], seam: 'M8,0 L92,0', pad: 9 },
  {
    fill: 'M3,0 L97,0 L98.5,40 L94,76 L82,100 L67,95 L52,100 L37,96 L22,100 L7,78 L1.5,42 Z',
    edge: ['M97,0 L98.5,40 L94,76 L82,100 L67,95 L52,100 L37,96 L22,100 L7,78 L1.5,42 L3,0'],
    seam: 'M3,0 L97,0',
    pad: 11,
  },
];
/** The part above the water: a jagged peak whose base matches the top of the first band (15% to 85%). */
const PEAK_LINE = 'M15,100 L21,80 L27,73 L33,47 L39,40 L46,6 L51,0 L56,19 L61,15 L67,45 L73,57 L79,79 L85,100';
const PEAK = { fill: `${PEAK_LINE} Z`, edge: PEAK_LINE };

/** A vertical gradient for one layer (top colour to its deeper bottom colour, set in CSS). */
function Grad({ id, depth }: { id: string; depth: number }) {
  return (
    <defs>
      <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" className={`g${depth}a`} />
        <stop offset="1" className={`g${depth}b`} />
      </linearGradient>
    </defs>
  );
}

/**
 * The iceberg. Three layers under the water, each tinted deeper than the one above, with the opening line on
 * the tip. Chips keep their size from hidden to revealed, so nothing on the board moves when a fact comes up.
 */
export function Iceberg(props: {
  rows: BergChip[][];
  tip: ReactNode;
  drained?: boolean;
  labels?: string[];
  fixedTip?: boolean;
  className?: string;
  style?: React.CSSProperties;
  /** Report: revealed and missed chips become buttons. */
  onChipClick?: (key: string) => void;
  selectedKey?: string | null;
  /** Report: ring every chip of this fact (the red flag open in the safety checklist). */
  highlightFactId?: string | null;
  /** Report: something to show after the chips of each band (the "+N more" pill). */
  rowExtras?: ReactNode[];
}) {
  const labels = props.labels ?? DEPTHS;
  const weights = props.rows.map((r) => Math.max(1, Math.ceil(r.length / 5)));
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const click = props.onChipClick;
  return (
    <div className={`berg ${props.drained ? 'drained' : ''} ${props.fixedTip ? 'fixed-tip' : ''} ${props.className ?? ''}`} style={props.style}>
      <div className="berg-sky">
        <span className="cap above">{labels[0]}</span>
        <div className="tipline">{props.tip}</div>
        <svg className="peak" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <Grad id={`${uid}-g0`} depth={0} />
          <path className="ice d0" d={PEAK.fill} fill={`url(#${uid}-g0)`} />
          <path className="edge" d={PEAK.edge} />
        </svg>
      </div>
      <div className="berg-sea">
        <div className="water" aria-hidden="true" />
        {props.rows.map((chips, i) => {
          const band = BANDS[Math.min(i, BANDS.length - 1)]!;
          return (
            <section className={`band b${i + 1}`} key={i} style={{ flexGrow: weights[i], paddingInline: `${band.pad}%` }} aria-label={labels[i + 1]}>
              <svg className="bg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                <Grad id={`${uid}-g${i + 1}`} depth={Math.min(i + 1, 3)} />
                <path className={`ice d${i + 1}`} d={band.fill} fill={`url(#${uid}-g${i + 1})`} />
                {band.edge.map((d) => (
                  <path key={d} className="edge" d={d} />
                ))}
                {band.seam ? <path className="seam" d={band.seam} /> : null}
              </svg>
              <span className="cap">
                <b>{i + 1}</b>
                {labels[i + 1]}
              </span>
              <div className="chips">
                {chips.map((c) => {
                  if (c.state === 'hidden')
                    return (
                      <span key={c.key} className="chip hid" title={c.title}>
                        <span className="ghost" aria-hidden="true">
                          {c.label}
                        </span>
                        <span className="sr">hidden</span>
                      </span>
                    );
                  const cls = [
                    'chip',
                    c.state === 'new' ? 'found new' : c.state === 'found' ? 'found' : c.state === 'volunteered' ? 'vol' : 'missed',
                    c.tier ? `t-${c.tier}` : '',
                    c.dim ? 'dim' : '',
                    props.selectedKey === c.key ? 'sel' : '',
                    props.highlightFactId && c.factId === props.highlightFactId ? 'spot' : '',
                  ]
                    .filter(Boolean)
                    .join(' ');
                  const body = (
                    <>
                      {c.tier === 'flag' ? <FlagMark /> : c.tier === 'key' ? <KeyMark /> : null}
                      {c.label}
                      {c.tier ? <span className="sr">{c.tier === 'flag' ? ' (red flag)' : ' (key fact)'}</span> : null}
                    </>
                  );
                  return click ? (
                    <button key={c.key} type="button" title={c.title} className={`${cls} clickable`} aria-pressed={props.selectedKey === c.key} onClick={() => click(c.key)}>
                      {body}
                    </button>
                  ) : (
                    <span key={c.key} title={c.title} className={cls}>
                      {body}
                    </span>
                  );
                })}
                {props.rowExtras?.[i] ?? null}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}

export function snapshotRows(s: BoardSnapshot): BergChip[][] {
  return s.rows.map((r) =>
    r.chips.map((c) => ({
      key: `${c.factId}:${c.level}`,
      label: c.label,
      state: c.state === 'hidden' ? 'hidden' : c.state === 'new' ? 'new' : c.via === 'volunteered' ? 'volunteered' : 'found',
      tier: c.state === 'hidden' ? undefined : chipTier(c),
    })),
  );
}

export function Speech({ you, said }: { you?: string | null; said: string }) {
  return (
    <div className={`speech ${said.length > 170 ? 'long' : ''}`}>
      {you ? <span className="you">You: {you}</span> : null}
      <span className="bub">“{said}”</span>
    </div>
  );
}

/* ---------------------------------------------------------------- trust */

export function TrustMeter({ trust, thresholds, big }: { trust: number; thresholds: { trust: number; label: string }[]; big?: boolean }) {
  const uniq = [...new Map(thresholds.map((t) => [t.trust, t])).values()];
  return (
    <div className="trust">
      <div className="top">
        <span className="label">Trust</span>
        <span className={big ? 'val num' : 'num'}>{trust}</span>
      </div>
      <div className="trustbar" aria-hidden="true">
        <span style={{ width: `${trust}%` }} />
        {uniq.map((t) => (
          <i key={t.trust} style={{ left: `${t.trust}%` }} data-label={`${t.trust}: ${t.label}`} />
        ))}
      </div>
      <div className="thresholds">
        {thresholds.map((t, i) => (
          <span key={i} className={trust >= t.trust ? 'met' : ''}>
            {trust >= t.trust ? `● ${t.trust} · ${t.label.replace(/"/g, '')}` : `○ ${t.trust} · · · ·`}
          </span>
        ))}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- faces */

/**
 * Each patient has their own drawn face: hair, beard, glasses or hat, so the picker, the board and the interview
 * show a recognisable person. The expression (brows, eyes, mouth) follows the patient's mood. Patients made with
 * the case creator get a plain face by sex and age.
 */
type HairTone = 'dark' | 'brown' | 'grey' | 'blond';
interface Look {
  hair: 'crop' | 'ponytail' | 'bun' | 'bob' | 'long' | 'toque';
  tone: HairTone;
  beard?: 'trimmed';
  moustache?: boolean;
  glasses?: 'round' | 'square';
  earrings?: boolean;
}

const LOOKS: Record<string, Look> = {
  daniel: { hair: 'crop', tone: 'dark', beard: 'trimmed' }, // 41, engineer: short dark hair, trimmed beard
  lena: { hair: 'ponytail', tone: 'grey' }, // 34, teacher and mum: grey ponytail
  margot: { hair: 'bun', tone: 'grey', glasses: 'round', earrings: true }, // 74, retired teacher: grey bun, round glasses
  frank: { hair: 'toque', tone: 'grey', moustache: true }, // 61, baker: baker's hat, grey moustache
  sabine: { hair: 'bob', tone: 'brown', glasses: 'square' }, // 57, tax accountant: bob, square glasses
};
const FIRST_NAMES: Record<string, string> = { daniel: 'daniel', lena: 'lena', margot: 'margot', frank: 'frank', sabine: 'sabine' };

export function lookFor(o: { caseId?: string; sex?: string; age?: number; name?: string }): Look {
  const byCase = o.caseId ? LOOKS[o.caseId] : undefined;
  if (byCase) return byCase;
  const first = o.name?.split(' ')[0]?.toLowerCase();
  if (first && FIRST_NAMES[first]) return LOOKS[FIRST_NAMES[first]!]!;
  const old = (o.age ?? 40) >= 65;
  return o.sex === 'female' ? { hair: old ? 'bun' : 'long', tone: old ? 'grey' : 'brown' } : { hair: 'crop', tone: old ? 'grey' : 'brown' };
}

const BROWS: Record<string, string> = {
  guarded: 'M40,66 L52,67 M68,67 L80,66',
  neutral: 'M40,65 L52,65 M68,65 L80,65',
  relaxed: 'M39,64 Q45,60 52,63 M68,63 Q75,60 81,64',
  reassured: 'M39,64 Q45,60 52,63 M68,63 Q75,60 81,64',
  irritated: 'M40,62 L52,68 M68,68 L80,62',
  frightened: 'M40,64 L52,58 M68,58 L80,64',
  anxious: 'M40,66 L52,60 M68,60 L80,66',
};
const MOUTHS: Record<string, ReactNode> = {
  guarded: <path className="stroke" d="M48,101 L72,101" />,
  neutral: <path className="stroke" d="M48,100 Q60,104 72,100" />,
  relaxed: <path className="mouth-in" d="M46,96 Q60,112 74,96 Z" />,
  reassured: <path className="stroke" d="M46,98 Q60,108 74,98" />,
  irritated: <path className="stroke" d="M48,103 Q60,97 72,103" />,
  frightened: <ellipse className="mouth-in" cx="60" cy="102" rx="7" ry="8" />,
  anxious: <path className="stroke" d="M48,102 Q54,98 60,102 Q66,106 72,102" />,
};

/** Hair or hat behind the head (drawn first). */
function HairBack({ look }: { look: Look }) {
  const t = `hair ${look.tone}`;
  switch (look.hair) {
    case 'ponytail':
      return (
        <>
          <path className={t} d="M86,44 C110,44 114,76 106,100 C102,110 94,114 90,110 C100,94 100,70 84,56 Z" />
          <rect className="tie" x="84" y="42" width="10" height="9" rx="3" transform="rotate(28 89 46)" />
        </>
      );
    case 'bun':
      return <circle className={t} cx="60" cy="34" r="14" />;
    case 'bob':
      return <path className={t} d="M14,100 C8,46 32,26 60,26 C88,26 112,46 106,100 C100,106 92,104 90,98 L30,98 C28,104 20,106 14,100 Z" />;
    case 'long':
      return <path className={t} d="M16,112 C8,50 32,28 60,28 C88,28 112,50 104,112 C96,116 90,112 90,104 L30,104 C30,112 24,116 16,112 Z" />;
    case 'toque':
      return <path className="hat" d="M34,36 C24,30 26,12 42,14 C44,2 62,0 66,10 C74,2 92,6 88,20 C98,24 94,36 86,36 Z" />;
    default:
      return null;
  }
}

/** Hair, fringe or hat band over the forehead (drawn after the head). */
function HairFront({ look }: { look: Look }) {
  const t = `hair ${look.tone}`;
  switch (look.hair) {
    case 'crop':
      return <path className={t} d="M21,74 C19,46 38,36 60,36 C82,36 101,46 99,74 C97,64 93,58 88,56 C78,52 70,54 60,52 C50,55 38,52 31,58 C26,62 23,68 21,74 Z" />;
    case 'ponytail':
      return <path className={t} d="M21,76 C18,48 38,36 60,36 C84,36 102,48 99,74 C94,60 84,52 70,52 C64,58 52,62 40,60 C30,62 24,68 21,76 Z" />;
    case 'bun':
      return <path className={t} d="M21,78 C18,48 38,38 60,38 C82,38 102,48 99,78 C96,62 84,54 60,52 C36,54 24,62 21,78 Z" />;
    case 'bob':
      return <path className={t} d="M22,72 C22,46 40,36 60,36 C80,36 98,46 98,72 C96,64 92,60 86,58 L34,58 C28,60 24,64 22,72 Z" />;
    case 'long':
      return <path className={t} d="M21,80 C18,46 38,36 60,36 C82,36 102,46 99,80 C94,62 82,54 66,54 L60,48 L54,54 C38,54 26,62 21,80 Z" />;
    case 'toque':
      return <rect className="hat" x="32" y="34" width="56" height="12" rx="3" />;
    default:
      return null;
  }
}

function FaceDetails({ look }: { look: Look }) {
  return (
    <>
      {look.beard ? (
        <path className={`hair beard ${look.tone}`} d="M20.5,86 A40,40 0 0 0 99.5,86 Q80,94 60,90 Q40,94 20.5,86 Z" />
      ) : null}
      {look.moustache ? <path className={`hair ${look.tone}`} d="M42,95 Q51,86 60,91 Q69,86 78,95 Q71,99 60,95 Q49,99 42,95 Z" /> : null}
      {look.earrings ? (
        <>
          <circle className="pearl" cx="20" cy="92" r="3.2" />
          <circle className="pearl" cx="100" cy="92" r="3.2" />
        </>
      ) : null}
    </>
  );
}

function Glasses({ kind }: { kind: Look['glasses'] }) {
  if (!kind) return null;
  return kind === 'round' ? (
    <g className="glasses">
      <circle cx="47" cy="79" r="9.5" />
      <circle cx="73" cy="79" r="9.5" />
      <path d="M56.5,78 Q60,75 63.5,78 M37.5,77 L22,73 M82.5,77 L98,73" />
    </g>
  ) : (
    <g className="glasses">
      <rect x="36" y="71" width="21" height="15" rx="3.5" />
      <rect x="63" y="71" width="21" height="15" rx="3.5" />
      <path d="M57,77 Q60,74.5 63,77 M36,76 L21,72 M84,76 L99,72" />
    </g>
  );
}

function PatientFace(p: { look: Look; mood: string; talking?: boolean; waves?: boolean; className?: string; label?: string; size?: number }) {
  const { look, mood } = p;
  const wide = mood === 'frightened' || mood === 'anxious';
  return (
    <svg
      className={`face ${p.className ?? ''} ${p.talking ? 'talking' : ''}`}
      viewBox="0 0 120 130"
      role={p.label ? 'img' : undefined}
      aria-label={p.label}
      aria-hidden={p.label ? undefined : true}
      style={p.size ? { width: p.size, height: 'auto' } : undefined}
    >
      <HairBack look={look} />
      <circle className="skin" cx="60" cy="80" r="40" />
      <HairFront look={look} />
      <FaceDetails look={look} />
      <path className="stroke" d={BROWS[mood] ?? BROWS.neutral} />
      {mood === 'guarded' ? (
        <path className="stroke" d="M42,79 L51,79 M69,79 L78,79" />
      ) : (
        <>
          <circle className="fill-ink" cx="47" cy="79" r={wide ? 5 : 3.5} />
          <circle className="fill-ink" cx="73" cy="79" r={wide ? 5 : 3.5} />
        </>
      )}
      <Glasses kind={look.glasses} />
      <g className="mouth">{MOUTHS[mood] ?? MOUTHS.neutral}</g>
      {wide ? <path className="drop" d="M26,58 Q32,68 26,72 Q20,68 26,58 Z" /> : null}
      {p.waves ? <path className="stroke" d="M106,84 Q112,90 106,96 M112,78 Q121,90 112,102" /> : null}
    </svg>
  );
}

/** The picker's face: the patient's own look with the personality's typical expression. */
export function Face({ persona, sex, caseId, age }: { persona: string; sex?: string; caseId?: string; age?: number }) {
  const mood = persona === 'worrier' ? 'anxious' : persona === 'storyteller' ? 'relaxed' : persona === 'downplayer' ? 'guarded' : 'neutral';
  return <PatientFace look={lookFor({ caseId, sex, age })} mood={mood} waves={persona === 'storyteller'} />;
}


/* ---------------------------------------------------------------- icons (top bar) */

const ICONS: Record<string, ReactNode> = {
  plus: <path d="M12 5v14M5 12h14" />,
  history: (
    <>
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5M12 7v5l3 2" />
    </>
  ),
  chart: <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />,
  slides: (
    <>
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M12 16v4M8 20h8M9.5 8.5l3 1.75-3 1.75z" />
    </>
  ),
  board: (
    <>
      <rect x="3" y="4" width="18" height="14" rx="2" />
      <path d="M8 21h8M12 18v3" />
    </>
  ),
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </>
  ),
  moon: <path d="M20.2 14.6A8.4 8.4 0 0 1 9.4 3.8a8.4 8.4 0 1 0 10.8 10.8Z" />,
  // Report: communication skills, coaching and the clinical note.
  ask: (
    <>
      <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z" />
      <path d="M9.8 9.6a2.3 2.3 0 0 1 4.4.8c0 1.5-2.2 2-2.2 2M12 15.5h.01" />
    </>
  ),
  ear: (
    <>
      <path d="M6 8.5a6.5 6.5 0 1 1 13 0c0 6-6 6-6 10a3.5 3.5 0 1 1-7 0" />
      <path d="M15 8.5a2.5 2.5 0 0 0-5 0v1a2 2 0 1 1 0 4" />
    </>
  ),
  heart: <path d="M19 14c1.5-1.5 3-3.2 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.8 0-3 .5-4.5 2-1.5-1.5-2.7-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4 3 5.5l7 7Z" />,
  bulb: (
    <>
      <path d="M15 14c.2-1 .7-1.7 1.5-2.5A6 6 0 1 0 6 8c0 1.3.4 2.5 1.5 3.5.8.8 1.3 1.5 1.5 2.5" />
      <path d="M9 18h6M10 22h4" />
    </>
  ),
  signpost: (
    <>
      <path d="M12 3v3M12 14v7M9 21h6" />
      <path d="M5 6h12l3 4-3 4H5z" />
    </>
  ),
  type: <path d="M4 7V5h16v2M9 19h6M12 5v14" />,
  check: <path d="M20 6 9 17l-5-5" />,
  target: (
    <>
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="5" />
      <circle cx="12" cy="12" r="1" />
    </>
  ),
  chat: <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z" />,
  trend: (
    <>
      <path d="m3 17 6-6 4 4 8-8" />
      <path d="M15 7h6v6" />
    </>
  ),
  lock: (
    <>
      <rect x="4" y="11" width="16" height="10" rx="2" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
    </>
  ),
  chevDown: <path d="m6 9 6 6 6-6" />,
  chevLeft: <path d="m15 18-6-6 6-6" />,
  chevRight: <path d="m9 18 6-6-6-6" />,
  copy: (
    <>
      <rect x="9" y="9" width="12" height="12" rx="2" />
      <path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" />
    </>
  ),
  download: <path d="M12 3v12M7 10l5 5 5-5M5 21h14" />,
  file: (
    <>
      <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
      <path d="M14 3v6h6M8 13h8M8 17h5" />
    </>
  ),
  eye: (
    <>
      <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  award: (
    <>
      <circle cx="12" cy="9" r="6" />
      <path d="m8.5 14-1.5 8 5-3 5 3-1.5-8" />
    </>
  ),
  alert: (
    <>
      <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
      <path d="M12 9v4M12 17h.01" />
    </>
  ),
  stetho: (
    <>
      <path d="M5 3v6a5 5 0 0 0 10 0V3" />
      <path d="M10 14v2a5 5 0 0 0 10 0v-3" />
      <circle cx="20" cy="11" r="2" />
    </>
  ),
  pill: (
    <>
      <path d="m10.5 20.5 10-10a5 5 0 0 0-7-7l-10 10a5 5 0 0 0 7 7Z" />
      <path d="m8.5 8.5 7 7" />
    </>
  ),
  home: (
    <>
      <path d="m3 11 9-7 9 7" />
      <path d="M5 10v10h14V10" />
    </>
  ),
  user: (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21a8 8 0 0 1 16 0" />
    </>
  ),
};

export type IconName = keyof typeof ICONS;

export function Icon({ name }: { name: keyof typeof ICONS }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {ICONS[name]}
    </svg>
  );
}

/** A round icon button for the top bar; the label is its tooltip and its name for screen readers. */
export function IconButton({ icon, label, href, onClick, className = '' }: { icon: keyof typeof ICONS; label: string; href?: string; onClick?: () => void; className?: string }) {
  return href ? (
    <a className={`iconbtn ${className}`} href={href} title={label} aria-label={label}>
      <Icon name={icon} />
    </a>
  ) : (
    <button type="button" className={`iconbtn ${className}`} onClick={onClick} title={label} aria-label={label}>
      <Icon name={icon} />
    </button>
  );
}

/** A face whose expression follows the patient's mood (board, interview, roleplay). */
export function MoodFace({ mood, sex, talking, size = 92, caseId, age, name }: { mood: string; sex?: string; talking?: boolean; size?: number; caseId?: string; age?: number; name?: string }) {
  return <PatientFace look={lookFor({ caseId, sex, age, name })} mood={mood} talking={talking} className="mood" size={size} label={`Patient looks ${mood}`} />;
}

export function EcgMark() {
  return (
    <svg width="34" height="18" viewBox="0 0 34 18" aria-hidden="true">
      <polyline points="1,10 8,10 11,3 15,16 18,1 21,10 33,10" fill="none" stroke="var(--accent)" strokeWidth="2.4" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

export function TopBar({ left, right }: { left?: ReactNode; right?: ReactNode }) {
  const debug = useDebug();
  return (
    <header className="chead">
      <div className="left">
        <a className="ecgmark" href="#/">
          <EcgMark /> MedBot
        </a>
        {left}
        {debug ? (
          <button type="button" className="tag warn debugtag" onClick={() => setDebug(false)} title="Debug mode is on (type “debug” to toggle). Click to switch it off.">
            debug ×
          </button>
        ) : null}
      </div>
      <div className="right">
        {right}
        <ThemeToggle />
      </div>
    </header>
  );
}

/** Light paper / dark ECG switch (same as F10). The label names the theme it switches to. */
export function ThemeToggle() {
  const theme = useTheme();
  const next = theme === 'dark' ? 'light' : 'dark';
  return <IconButton icon={theme === 'dark' ? 'sun' : 'moon'} label={`Switch to ${next} theme (F10)`} onClick={() => toggleTheme()} className="themetoggle" />;
}

export function latencyClass(ms: number | null | undefined) {
  if (ms == null) return '';
  return ms < 1000 ? 'ok' : ms < 1800 ? 'slow' : 'bad';
}
