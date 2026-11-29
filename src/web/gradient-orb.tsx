import type { CSSProperties } from 'react';
import { palette } from './orb-colors';

/**
 * A soft, slowly moving gradient sphere in a patient's colours (CSS only, no WebGL): four blurred colour blobs
 * drifting inside a circle, with light from the top left and shade at the bottom right so it reads as a ball.
 */
export function GradientOrb({ caseId, className = '', style }: { caseId?: string | null; className?: string; style?: CSSProperties }) {
  const [a, b, c, d] = palette(caseId).blobs;
  // Each patient's blobs start at a different point of their loop, so two spheres never move in step.
  let seed = 0;
  for (const ch of caseId ?? '') seed = (seed * 31 + ch.charCodeAt(0)) % 997;
  const vars = { '--o1': a, '--o2': b, '--o3': c, '--o4': d, '--odelay': `-${seed % 23}s`, ...style } as CSSProperties;
  return (
    <span className={`gorb ${className}`} style={vars} aria-hidden="true">
      <span className="gorb-blob b1" />
      <span className="gorb-blob b2" />
      <span className="gorb-blob b3" />
      <span className="gorb-blob b4" />
      <span className="gorb-shade" />
    </span>
  );
}
