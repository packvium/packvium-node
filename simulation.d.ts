// Types for `@packvium/engine/simulation.js` — scenario runs and their comparison.
//
// `docs/INTELLIGENCE-API.md` is the contract. A scenario runs an order corpus against one
// version pin through a caller-supplied evaluator; two scenarios compare only over the
// identical corpus, order by order, as a Pareto report.
import type { Directions, Metrics, ProfileReport } from './pareto.js';

export { ProfileReport } from './pareto.js';

/** An exact integer: a safe-integer number, or a BigInt past 2^53 - 1. */
export type ExactInteger = number | bigint;

export class ScenarioError extends Error {}
/** Baseline and treatment did not run the identical order corpus, in the same order. */
export class MismatchedOrderCorpusError extends ScenarioError {
  constructor(message?: string);
}

/** Explicit versions an arm ran against; at least one is set. `policyVersions` is kept sorted by rule id. */
export class ScenarioVersionPin {
  constructor(fields?: {
    catalogVersion?: ExactInteger | null; tariffVersion?: ExactInteger | null; policyVersion?: ExactInteger | null;
    policyVersions?: ReadonlyArray<readonly [string, ExactInteger]>; solverVersion?: string | null;
  });
  readonly catalogVersion: ExactInteger | null;
  readonly tariffVersion: ExactInteger | null;
  readonly policyVersion: ExactInteger | null;
  readonly policyVersions: ReadonlyArray<readonly [string, ExactInteger]>;
  readonly solverVersion: string | null;
  /** Field-by-field equality; a BigInt equals the number naming the same version. */
  equals(other: unknown): boolean;
}

/** One order's outcome. A succeeded run reports at least one finite metric; a failed one says why. */
export class OrderRunResult {
  constructor(fields: {orderId: string; succeeded: boolean; metrics?: Metrics; failureReason?: string | null; artifact?: unknown});
  readonly orderId: string;
  readonly succeeded: boolean;
  readonly metrics: Metrics;
  readonly failureReason: string | null;
  readonly artifact: unknown;
}

/** `(orderId, versionPin) -> OrderRunResult`, synchronous. In a caller's code it packs and prices the order. */
export type OrderEvaluator = (orderId: string, versionPin: ScenarioVersionPin) => OrderRunResult;

/** One scenario: its pin, its corpus and every order's run, 1:1 and in order. */
export class ScenarioResult {
  constructor(fields: {scenarioId: string; versionPin: ScenarioVersionPin; orderIds: readonly string[]; runs: readonly OrderRunResult[]});
  readonly scenarioId: string;
  readonly versionPin: ScenarioVersionPin;
  readonly orderIds: readonly string[];
  readonly runs: readonly OrderRunResult[];
  readonly succeededCount: number;
  readonly failedCount: number;
  /** The share of orders that produced a usable outcome. */
  readonly confidence: number;
  /** The run recorded for `orderId`; throws `ScenarioError` for an unknown order. */
  rawArtifact(orderId: string): OrderRunResult;
}

/** Run every order through `evaluator`, in order. O(o) evaluator calls. */
export function runScenario(scenarioId: string, versionPin: ScenarioVersionPin, orderIds: Iterable<string>, evaluator: OrderEvaluator): ScenarioResult;
/** One report per order, `baseline` against `treatment`. Throws `MismatchedOrderCorpusError` for different corpora. */
export function compareScenarios(baseline: ScenarioResult, treatment: ScenarioResult, higherIsBetter: Directions): readonly ProfileReport[];
