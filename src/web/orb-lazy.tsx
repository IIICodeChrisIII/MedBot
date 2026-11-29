import { lazy, Suspense, type ComponentProps } from 'react';
import type { Orb as OrbImpl } from './orb';

export type { AgentState } from './orb';
export { orbColors, orbSeed } from './orb-colors';

/** The ElevenLabs Orb, loaded on first use so three.js stays out of the main bundle. */
const LazyOrb = lazy(() => import('./orb').then((m) => ({ default: m.Orb })));

export function Orb(props: ComponentProps<typeof OrbImpl>) {
  return (
    <Suspense fallback={<div className={props.className ?? 'orb'} />}>
      <LazyOrb {...props} />
    </Suspense>
  );
}
