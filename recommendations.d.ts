// Types for `@packvium/engine/recommendations.js` — proposals and the route to publishing one.
//
// `docs/INTELLIGENCE-API.md` is the contract. A proposal is built from a paired comparison and
// is never itself a mutation; only an `approve*` call publishes.
import type { ExactInteger, ScenarioResult } from './simulation.js';

export { MismatchedOrderCorpusError } from './simulation.js';

export class RecommendationError extends Error {}

/** One metric's paired means; `delta` is treatment minus baseline. */
export class ExpectedDelta {
  constructor(fields: {metric: string; baselineMean: number; treatmentMean: number});
  readonly metric: string;
  readonly baselineMean: number;
  readonly treatmentMean: number;
  readonly delta: number;
}

/** One reviewable proposal. */
export class Recommendation {
  constructor(fields: {
    recommendationId: string; proposal: string; supportingOrderIds: readonly string[];
    expectedDeltas: readonly ExpectedDelta[]; confidence: number; constraints: readonly string[]; rollbackPlan: string;
  });
  readonly recommendationId: string;
  readonly proposal: string;
  readonly supportingOrderIds: readonly string[];
  readonly expectedDeltas: readonly ExpectedDelta[];
  readonly confidence: number;
  readonly constraints: readonly string[];
  readonly rollbackPlan: string;
}

/** One approval and the version publishing produced. */
export class ApprovalRecord {
  constructor(fields: {recommendationId: string; approvedAt: ExactInteger; publishedVersion: ExactInteger});
  readonly recommendationId: string;
  readonly approvedAt: ExactInteger;
  readonly publishedVersion: ExactInteger;
}

/** Every option is required: what counts as enough evidence is the caller's decision. */
export interface ProposalTerms {
  constraints: readonly string[];
  rollbackPlan: string;
  minimumCohortSize: number;
  minimumConfidence: number;
}

/** A recommendation, or `null` when the paired cohort is too small or too unreliable. */
export function proposeRecommendation(
  recommendationId: string, proposal: string, baseline: ScenarioResult, treatment: ScenarioResult, terms: ProposalTerms,
): Recommendation | null;

/** Calls `publish` exactly once and records the version it returns. */
export function approve(recommendation: Recommendation, options: {at: ExactInteger; publish: () => ExactInteger}): ApprovalRecord;

/** A canonical commerce document (docs/COMMERCE-API.md). */
export type CommerceDocument = Record<string, unknown>;

/** Appends `snapshot` as the next version of catalog `catalogId`; the given document is unchanged. */
export function approveCatalog(recommendation: Recommendation, document: CommerceDocument, options: {
  catalogId: string; snapshot: Record<string, unknown>; approvedAt: ExactInteger; effectiveAt: ExactInteger;
}): {record: ApprovalRecord; document: CommerceDocument};

/** Appends the next version of policy rule `ruleId`; the given document is unchanged. */
export function approvePolicy(recommendation: Recommendation, document: CommerceDocument, options: {
  ruleId: string; scope: string; action: string; predicates: readonly Record<string, unknown>[]; priority: number;
  approvedAt: ExactInteger; effectiveAt: ExactInteger;
}): {record: ApprovalRecord; document: CommerceDocument};
