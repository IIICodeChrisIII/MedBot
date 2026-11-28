/** Small statistics helpers shared by the harness and the Proof page. */

export interface Interval {
  /** Observed proportion x / n. */
  p: number;
  lo: number;
  hi: number;
  x: number;
  n: number;
}

/**
 * Wilson score interval for a proportion (95% by default). Behaves well for small n and for 0 or n successes,
 * which is exactly the situation of a hackathon evaluation ("0 leaks in 40 interviews").
 */
export function wilson(x: number, n: number, z = 1.96): Interval {
  if (n <= 0) return { p: 0, lo: 0, hi: 0, x: 0, n: 0 };
  const p = x / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return { p, lo: Math.max(0, centre - half), hi: Math.min(1, centre + half), x, n };
}

export function pct(x: number, digits = 0): string {
  return `${(x * 100).toFixed(digits)}%`;
}

/** "92% (80–97%)" */
export function fmtInterval(i: Interval, digits = 0): string {
  return `${pct(i.p, digits)} (${pct(i.lo, digits)}–${pct(i.hi, digits)})`;
}
