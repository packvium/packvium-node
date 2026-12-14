// Types for `@packvium/engine/holdout.js` — historical replay and holdout evaluation.
//
// `docs/INTELLIGENCE-API.md` is the contract. The split is by recorded time, the validator runs
// before any metric is compared, and the aggregate is a count of decisions, never a mean.
import type { Directions } from './pareto.js';
import type { OutcomeLedger } from './outcomes.js';
import type { Recommendation } from './recommendations.js';
import type { ExactInteger, OrderRunResult, ScenarioVersionPin } from './simulation.js';

export const IMPROVED: 'improved';
export const REGRESSED: 'regressed';
export const TRADED_OFF: 'traded_off';
export const UNPACKABLE: 'unpackable';
export type Verdict = 'improved' | 'regressed' | 'traded_off' | 'unpackable';

export class HoldoutError extends Error {}
/** The recommendation cites a decision the split holds out. */
export class SupportingEvidenceInHoldoutError extends HoldoutError {}

/** An independent validator's answer. A rejection names the rules it failed; it carries no score. */
export class ValidationVerdict {
  constructor(fields: {valid: boolean; codes?: readonly string[]});
  readonly valid: boolean;
  readonly codes: readonly string[];
}

/** One arm's run plus the request/result pair the validator reads; both are required. */
export class OrderEvaluationArtifact {
  constructor(fields: {run: OrderRunResult; request: unknown; result: unknown});
  readonly run: OrderRunResult;
  readonly request: unknown;
  readonly result: unknown;
}

export class DecisionOutcome {
  constructor(fields: {
    decisionId: string; verdict: Verdict; baselineValid: boolean; treatmentValid: boolean;
    baselineCodes?: readonly string[]; treatmentCodes?: readonly string[]; baselineRealisedRisk?: readonly string[];
  });
  readonly decisionId: string;
  readonly verdict: Verdict;
  readonly baselineValid: boolean;
  readonly treatmentValid: boolean;
  readonly baselineCodes: readonly string[];
  readonly treatmentCodes: readonly string[];
  /** Damage, returns, repacks and overrides the shipped carton incurred, sorted. */
  readonly baselineRealisedRisk: readonly string[];
}

export class HoldoutEvaluation {
  constructor(fields: {
    recommendationId: string; splitAt: ExactInteger; baselinePin: ScenarioVersionPin; treatmentPin: ScenarioVersionPin;
    trainingDecisionIds: readonly string[]; holdoutDecisionIds: readonly string[]; decisions?: readonly DecisionOutcome[];
  });
  readonly recommendationId: string;
  readonly splitAt: ExactInteger;
  readonly baselinePin: ScenarioVersionPin;
  readonly treatmentPin: ScenarioVersionPin;
  readonly trainingDecisionIds: readonly string[];
  readonly holdoutDecisionIds: readonly string[];
  readonly decisions: readonly DecisionOutcome[];
  readonly improved: number;
  readonly regressed: number;
  readonly tradedOff: number;
  readonly unpackable: number;
}

/** `(decisionId, pin) -> OrderEvaluationArtifact`, synchronous. */
export type HoldoutEvaluator = (decisionId: string, versionPin: ScenarioVersionPin) => OrderEvaluationArtifact;
/** `(request, result) -> ValidationVerdict`, synchronous; never handed a score. */
export type IndependentValidator = (request: unknown, result: unknown) => ValidationVerdict;

/** Every option is required; `splitAt` has no default. */
export interface Replay {
  decisionIds: Iterable<string>;
  baselinePin: ScenarioVersionPin;
  treatmentPin: ScenarioVersionPin;
  evaluator: HoldoutEvaluator;
  validator: IndependentValidator;
  higherIsBetter: Directions;
  splitAt: ExactInteger;
}

/** Score `recommendation` on the decisions `splitAt` holds out. Throws `SupportingEvidenceInHoldoutError` when it cites one. */
export function evaluateOnHistory(recommendation: Recommendation, ledger: OutcomeLedger, replay: Replay): HoldoutEvaluation;
