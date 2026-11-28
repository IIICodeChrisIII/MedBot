import type { ReactNode } from 'react';
import type { BoardSnapshot } from './api';

/* ---------------------------------------------------------------- iceberg */

export const DEPTHS = ['Says it himself', 'If you ask', 'If you follow up', 'If he trusts you'];
export function depthLabels(sex: string) {
  return sex === 'female' ? ['Says it herself', 'If you ask', 'If you follow up', 'If she trusts you'] : DEPTHS;
}

export interface BergChip {
  key: string;
  label: string;
  state: 'hidden' | 'found' | 'new' | 'missed' | 'volunteered';
  redFlag?: boolean;
  title?: string;
}

/**
 * The iceberg: SVG stretched behind HTML rows (approach from the idea deck). The tip and the underwater body are
 * two stretched SVGs, so the rows can grow with their chips and the water line always sits between them.
 */
export function Iceberg(props: { rows: BergChip[][]; tip: ReactNode; drained?: boolean; labels?: string[]; className?: string; style?: React.CSSProperties }) {
  const labels = props.labels ?? DEPTHS;
  const weights = props.rows.map((r) => Math.max(1, Math.ceil(r.length / 6)));
  return (
    <div className={`berg ${props.drained ? 'drained' : ''} ${props.className ?? ''}`} style={props.style}>
      <div className="berg-top">
        <svg className="bg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <path className="ice" d="M40,101 L45,41 L51,9 L57,36 L62,101 Z" />
        </svg>
        <div className="brow r0">
          <span className="depth">{labels[0]}</span>
          {props.tip}
          <span />
        </div>
      </div>
      <div className="berg-body">
        <svg className="bg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <path className="ice" d="M40,0 L62,0 L79,10.3 L87,38.5 L90,67.9 L85,93.6 L66,100 L37,100 L23,93.6 L19,67.9 L21,38.5 L27,10.3 Z" />
          <rect className="sea" x="0" y="0" width="100" height="100" />
        </svg>
        {props.rows.map((chips, i) => (
          <div className={`brow r${i + 1}`} key={i} style={{ flexGrow: weights[i] }}>
            <span className="depth">{labels[i + 1]}</span>
            <div className="chips">
              {chips.map((c) =>
                c.state === 'hidden' ? (
                  <span key={c.key} className="chip hid" aria-label="hidden" title={c.title}>
                    · · ·
                  </span>
                ) : (
                  <span
                    key={c.key}
                    title={c.title}
                    className={`chip ${c.state === 'new' ? 'found new' : c.state === 'found' ? 'found' : c.state === 'volunteered' ? 'vol' : 'missed'} ${c.redFlag ? 'flag' : ''}`}
                  >
                    {c.label}
                  </span>
                ),
              )}
            </div>
            <span />
          </div>
        ))}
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
      redFlag: c.redFlag && c.state === 'hidden' ? false : c.redFlag,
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
  return (
    <header className="chead">
      <div className="left">
        <a className="ecgmark" href="#/">
          <EcgMark /> Frank
        </a>
        {left}
      </div>
      <div className="right">{right}</div>
    </header>
  );
}

export function latencyClass(ms: number | null | undefined) {
  if (ms == null) return '';
  return ms < 1000 ? 'ok' : ms < 1800 ? 'slow' : 'bad';
}
