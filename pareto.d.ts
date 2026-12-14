// Types for `@packvium/engine/pareto.js` — a Pareto report over caller-supplied results.
//
// `docs/INTELLIGENCE-API.md` is the contract. A report never blends axes into one number:
// when several results survive dominance, `winner` is `null` and `paretoOptimal` lists them.

/** Metric name to value. Every metric is a number; `NaN` is refused, infinities are kept. */
export type Metrics = Readonly<Record<string, number>>;
/** Axis name to direction: `true` when a higher value is better. There is no default. */
export type Directions = Readonly<Record<string, boolean>>;

export class ParetoReportError extends Error {}
/** A compared side lacks an axis the directions name. */
export class InconsistentAxesError extends ParetoReportError {}
/** A metric is `NaN`, which no comparison can order. */
export class NonFiniteMetricError extends ParetoReportError {}

/** One engine's result on one profile. Throws `RangeError` for an empty field, `NonFiniteMetricError` for a `NaN`. */
export class CandidateResult {
  constructor(fields: {profile: string; engine: string; metrics: Metrics});
  readonly profile: string;
  readonly engine: string;
  readonly metrics: Metrics;
}

/** One profile's frontier; both lists sorted by code point. */
export class ProfileReport {
  constructor(fields: {profile: string; paretoOptimal: readonly string[]; dominated: readonly string[]; winner?: string | null});
  readonly profile: string;
  readonly paretoOptimal: readonly string[];
  readonly dominated: readonly string[];
  /** Set only when exactly one engine is Pareto-optimal. */
  readonly winner: string | null;
}

/** Whether `a` is no worse than `b` on every axis and strictly better on one. O(axes). */
export function dominates(a: Metrics, b: Metrics, higherIsBetter: Directions): boolean;
/** One report per profile, sorted by profile. O(c log c) per profile with two axes, O(c^2 · axes) otherwise. */
export function generateReport(candidates: readonly CandidateResult[], higherIsBetter: Directions): readonly ProfileReport[];
