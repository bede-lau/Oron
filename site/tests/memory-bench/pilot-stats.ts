/** PROTOCOL v0.3 §8 executable inference: scenario-level paired sign-flip p-values (R draws), Holm step-down, Bonferroni simultaneous lower bounds via scenario-clustered paired bootstrap. */
export function mulberry(seed: number) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
export const mean = (xs: number[]) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
/** Two-sided sign-flip randomization p-value for mean(d), (1+#{|m*|>=|m|})/(R+1); zero differences are kept. */
export function signFlipP(d: number[], draws = 10_000, seed = 7): number {
  if (!d.length) return 1;
  const rnd = mulberry(seed), observed = Math.abs(mean(d));
  let extreme = 0;
  for (let r = 0; r < draws; r++) { let s = 0; for (const x of d) s += rnd() < 0.5 ? -x : x; if (Math.abs(s / d.length) >= observed - 1e-12) extreme++; }
  return (1 + extreme) / (draws + 1);
}
/** Holm step-down: returns adjusted p-values aligned with the input order. */
export function holm(ps: number[]): number[] {
  const order = ps.map((p, i) => [p, i] as const).sort((a, b) => a[0] - b[0]);
  const m = ps.length, out = new Array<number>(m); let running = 0;
  order.forEach(([p, i], k) => { running = Math.max(running, Math.min(1, (m - k) * p)); out[i] = running; });
  return out;
}
/** Scenario-clustered paired percentile bootstrap lower bound of mean(d) at level 1-alpha (one-sided). */
export function bootstrapLowerBound(d: number[], alpha: number, draws = 10_000, seed = 7): number {
  if (!d.length) return 0;
  const rnd = mulberry(seed), means: number[] = [];
  for (let r = 0; r < draws; r++) { let s = 0; for (let i = 0; i < d.length; i++) s += d[Math.floor(rnd() * d.length)]!; means.push(s / d.length); }
  means.sort((a, b) => a - b);
  return means[Math.min(means.length - 1, Math.max(0, Math.floor(alpha * means.length)))]!;
}
export type Contrast = { name: string; pilot: string; d: number[] };
export function qualityFamily(contrasts: Contrast[], alphaQ = 0.0125, draws = 10_000) {
  const m = contrasts.length;
  const ps = contrasts.map(c => signFlipP(c.d, draws));
  const adjusted = holm(ps);
  return contrasts.map((c, i) => {
    const gain = mean(c.d) * 100, lower = bootstrapLowerBound(c.d, alphaQ / m, draws) * 100;
    const discordant = c.d.filter(x => x !== 0).length;
    return { name: c.name, pilot: c.pilot, scenarios: c.d.length, gainPoints: Number(gain.toFixed(2)), p: ps[i]!, holmP: adjusted[i]!, lowerBound: Number(lower.toFixed(2)), discordant, G1: gain >= 5, G3: adjusted[i]! <= alphaQ && lower > 0 };
  });
}
