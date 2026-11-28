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

/* ---------------------------------------------------------------- faces (from the idea deck) */

export function Face({ persona, sex }: { persona: string; sex?: string }) {
  const hat =
    sex === 'female' ? (
      <path className="hair" d="M22,78 C18,40 40,26 60,26 C82,26 102,40 98,78 C94,60 84,50 60,48 C38,50 28,60 22,78 Z" />
    ) : (
      <>
        <path className="hat" d="M34,36 C24,30 26,12 42,14 C44,2 62,0 66,10 C74,2 92,6 88,20 C98,24 94,36 86,36 Z" />
      </>
    );
  return (
    <svg className="face" viewBox="0 0 120 130" aria-hidden="true">
      {sex === 'female' ? null : hat}
      <circle className="skin" cx="60" cy="80" r="40" />
      {sex === 'female' ? hat : <rect className="hat" x="32" y="34" width="56" height="12" rx="3" />}
      {persona === 'worrier' ? (
        <>
          <path className="stroke" d="M40,68 L52,62 M68,62 L80,68" />
          <circle className="fill-ink" cx="47" cy="78" r="4.5" />
          <circle className="fill-ink" cx="73" cy="78" r="4.5" />
          <ellipse className="mouth-in" cx="60" cy="99" rx="6" ry="7" />
          <path className="drop" d="M92,60 Q98,70 92,74 Q86,70 92,60 Z" />
        </>
      ) : persona === 'storyteller' ? (
        <>
          <path className="stroke" d="M39,66 Q45,60 52,65 M68,65 Q75,60 81,66" />
          <circle className="fill-ink" cx="47" cy="77" r="3.5" />
          <circle className="fill-ink" cx="73" cy="77" r="3.5" />
          <path className="mouth-in" d="M44,90 Q60,110 76,90 Z" />
          <path className="stroke" d="M104,84 Q110,90 104,96 M110,78 Q120,90 110,102" />
        </>
      ) : (
        <>
          <path className="stroke" d="M40,66 L52,67 M68,67 L80,66" />
          <path className="stroke" d="M42,78 L51,78 M69,78 L78,78" />
          <path className="stroke" d="M48,99 Q60,102 74,94" />
        </>
      )}
    </svg>
  );
}

/** A face whose expression follows the patient's mood (board view). */
export function MoodFace({ mood, sex, talking, size = 92 }: { mood: string; sex?: string; talking?: boolean; size?: number }) {
  const female = sex === 'female';
  const brows: Record<string, string> = {
    guarded: 'M40,66 L52,67 M68,67 L80,66',
    neutral: 'M40,65 L52,65 M68,65 L80,65',
    relaxed: 'M39,64 Q45,60 52,63 M68,63 Q75,60 81,64',
    reassured: 'M39,64 Q45,60 52,63 M68,63 Q75,60 81,64',
    irritated: 'M40,62 L52,68 M68,68 L80,62',
    frightened: 'M40,64 L52,58 M68,58 L80,64',
    anxious: 'M40,66 L52,60 M68,60 L80,66',
  };
  const mouth: Record<string, React.ReactNode> = {
    guarded: <path className="stroke" d="M48,99 L72,99" />,
    neutral: <path className="stroke" d="M48,98 Q60,102 72,98" />,
    relaxed: <path className="mouth-in" d="M46,94 Q60,110 74,94 Z" />,
    reassured: <path className="stroke" d="M46,96 Q60,106 74,96" />,
    irritated: <path className="stroke" d="M48,101 Q60,95 72,101" />,
    frightened: <ellipse className="mouth-in" cx="60" cy="100" rx="7" ry="8" />,
    anxious: <path className="stroke" d="M48,100 Q54,96 60,100 Q66,104 72,100" />,
  };
  const wide = mood === 'frightened' || mood === 'anxious';
  return (
    <svg className={`face mood ${talking ? 'talking' : ''}`} viewBox="0 0 120 130" aria-label={`Patient looks ${mood}`} style={{ width: size, height: 'auto' }}>
      {female ? null : <path className="hat" d="M34,36 C24,30 26,12 42,14 C44,2 62,0 66,10 C74,2 92,6 88,20 C98,24 94,36 86,36 Z" />}
      <circle className="skin" cx="60" cy="80" r="40" />
      {female ? <path className="hair" d="M22,78 C18,40 40,26 60,26 C82,26 102,40 98,78 C94,60 84,50 60,48 C38,50 28,60 22,78 Z" /> : <rect className="hat" x="32" y="34" width="56" height="12" rx="3" />}
      <path className="stroke" d={brows[mood] ?? brows.neutral} />
      {mood === 'guarded' ? (
        <path className="stroke" d="M42,78 L51,78 M69,78 L78,78" />
      ) : (
        <>
          <circle className="fill-ink" cx="47" cy="78" r={wide ? 5 : 3.5} />
          <circle className="fill-ink" cx="73" cy="78" r={wide ? 5 : 3.5} />
        </>
      )}
      <g className="mouth">{mouth[mood] ?? mouth.neutral}</g>
      {wide ? <path className="drop" d="M92,60 Q98,70 92,74 Q86,70 92,60 Z" /> : null}
    </svg>
  );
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
  const next = theme === 'dark' ? 'Light' : 'Dark';
  return (
    <button type="button" className="btn small ghost themetoggle" onClick={() => toggleTheme()} title="Switch theme (F10)" aria-label={`Switch to ${next.toLowerCase()} theme (F10)`}>
      {theme === 'dark' ? (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="4.2" />
          <path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M5.3 18.7l1.6-1.6M17.1 6.9l1.6-1.6" />
        </svg>
      ) : (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M20.2 14.6A8.4 8.4 0 0 1 9.4 3.8a8.4 8.4 0 1 0 10.8 10.8Z" />
        </svg>
      )}
      <span className="tt-label">{next}</span>
    </button>
  );
}

export function latencyClass(ms: number | null | undefined) {
  if (ms == null) return '';
  return ms < 1000 ? 'ok' : ms < 1800 ? 'slow' : 'bad';
}
