/**
 * Carton-catalog and rule-change recommendations.
 *
 * `docs/INTELLIGENCE-API.md` is the contract and `packvium.recommendations` the reference. A
 * recommendation proposes a change backed by a baseline-versus-treatment comparison over a real
 * order cohort: which orders support it, what changed per metric, how confident the evidence
 * is, what bounds it and how to undo it. It is never itself a mutation. `proposeRecommendation`
 * is handed nothing it could write to; only an explicit `approve*` call can publish, through an
 * injected `publish` callback or by appending one version to a commerce document.
 *
 * Thin evidence is suppressed: `proposeRecommendation` returns `null` when the paired successful
 * cohort is too small, or its share of the corpus too low -- not an exception, and not a
 * recommendation wearing a low confidence.
 */

import { loadDocument } from './commerce.js';
import { MismatchedOrderCorpusError } from './simulation.js';
import { frozenList, requireInteger, requireOptions, sameCorpus, sortedText } from './intelligence-support.js';

export { MismatchedOrderCorpusError };

/** Base class for every recommendation-domain error. */
export class RecommendationError extends Error {
  constructor(message) {
    super(message);
    this.name = new.target.name;
  }
}

/**
 * One metric's change, averaged over the orders both scenarios succeeded on. `delta` is signed
 * on purpose: whether lower is better depends on the axis, which this type does not know.
 */
export class ExpectedDelta {
  constructor({ metric, baselineMean, treatmentMean }) {
    if (!metric) throw new RangeError('metric is required');
    this.metric = metric;
    this.baselineMean = baselineMean;
    this.treatmentMean = treatmentMean;
    Object.freeze(this);
  }

  /** Treatment minus baseline. */
  get delta() {
    return this.treatmentMean - this.baselineMean;
  }
}

/** One reviewable proposal. Existing is never a mutation. */
export class Recommendation {
  constructor({
    recommendationId, proposal, supportingOrderIds, expectedDeltas, confidence, constraints, rollbackPlan,
  }) {
    if (!recommendationId) throw new RangeError('recommendation_id is required');
    if (!proposal) throw new RangeError('proposal is required');
    if (supportingOrderIds.length === 0) throw new RangeError('a recommendation must cite at least one supporting order');
    if (expectedDeltas.length === 0) throw new RangeError('a recommendation must report at least one expected delta');
    if (!(confidence >= 0 && confidence <= 1)) throw new RangeError('confidence must be between 0 and 1');
    if (constraints.length === 0 || constraints.some((constraint) => !constraint)) {
      throw new RangeError('a recommendation must state at least one non-empty constraint');
    }
    if (!rollbackPlan) throw new RangeError('a recommendation must state its rollback plan');
    this.recommendationId = recommendationId;
    this.proposal = proposal;
    this.supportingOrderIds = frozenList(supportingOrderIds);
    this.expectedDeltas = frozenList(expectedDeltas);
    this.confidence = confidence;
    this.constraints = frozenList(constraints);
    this.rollbackPlan = rollbackPlan;
    Object.freeze(this);
  }
}

/** The record of one approval: which recommendation, when, and the version publishing produced. */
export class ApprovalRecord {
  constructor({ recommendationId, approvedAt, publishedVersion }) {
    if (!recommendationId) throw new RangeError('recommendation_id is required');
    if (requireInteger(approvedAt, 'approved_at') < 0) throw new RangeError('approved_at cannot be negative');
    if (requireInteger(publishedVersion, 'published_version') <= 0) {
      throw new RangeError('published_version must be positive');
    }
    this.recommendationId = recommendationId;
    this.approvedAt = approvedAt;
    this.publishedVersion = publishedVersion;
    Object.freeze(this);
  }
}

// Left to right, as Python 3.11's `sum()` adds floats, so the mean is the same double.
// (CPython 3.12 compensates its float sums and can differ in the last place.) A run metric may
// be a BigInt, as Python's may be an int, so each value is read as a double first.
const mean = (values) => values.reduce((total, value) => total + Number(value), 0) / values.length;

/**
 * The orders both arms succeeded on, and per metric both reported, the paired values. A delta
 * is a paired comparison: averaging each arm's survivors separately would let cohort mix
 * manufacture an improvement. O(o · k) time and space for o orders and k metrics.
 */
function pairedEvidence(baseline, treatment) {
  const paired = new Map();
  const supportingOrderIds = [];
  baseline.runs.forEach((baselineRun, index) => {
    const treatmentRun = treatment.runs[index];
    if (!baselineRun.succeeded || !treatmentRun.succeeded) return;
    supportingOrderIds.push(baselineRun.orderId);
    for (const [metric, value] of Object.entries(baselineRun.metrics)) {
      if (!Object.prototype.hasOwnProperty.call(treatmentRun.metrics, metric)) continue;
      if (!paired.has(metric)) paired.set(metric, [[], []]);
      const [baselineValues, treatmentValues] = paired.get(metric);
      baselineValues.push(value);
      treatmentValues.push(treatmentRun.metrics[metric]);
    }
  });
  return { paired, supportingOrderIds };
}

/**
 * A `Recommendation` from a baseline/treatment pair, or `null` when the evidence is too thin.
 * `minimumCohortSize` and `minimumConfidence` have no defaults: what counts as enough evidence
 * is a product decision this module does not make. Different corpora are a
 * `MismatchedOrderCorpusError`. O(o · k + k log k) time, O(o · k) space.
 */
export function proposeRecommendation(recommendationId, proposal, baseline, treatment, options) {
  const { constraints, rollbackPlan, minimumCohortSize, minimumConfidence } = requireOptions(
    options, ['constraints', 'rollbackPlan', 'minimumCohortSize', 'minimumConfidence'], 'proposeRecommendation',
  );
  if (!sameCorpus(baseline, treatment)) throw new MismatchedOrderCorpusError();
  if (!(minimumCohortSize > 0)) throw new RangeError('minimum_cohort_size must be positive');
  if (!(minimumConfidence >= 0 && minimumConfidence <= 1)) {
    throw new RangeError('minimum_confidence must be between 0 and 1');
  }
  const { paired, supportingOrderIds } = pairedEvidence(baseline, treatment);
  // Evidence size is the paired cohort, not the orders either arm attempted.
  const confidence = supportingOrderIds.length / baseline.orderIds.length;
  if (supportingOrderIds.length < minimumCohortSize || confidence < minimumConfidence) return null;
  if (paired.size === 0) return null;
  const expectedDeltas = sortedText(paired.keys()).map((metric) => {
    const [baselineValues, treatmentValues] = paired.get(metric);
    return new ExpectedDelta({ metric, baselineMean: mean(baselineValues), treatmentMean: mean(treatmentValues) });
  });
  return new Recommendation({
    recommendationId, proposal, supportingOrderIds, expectedDeltas, confidence, constraints, rollbackPlan,
  });
}

// A registry append cannot be taken back, so a time the record would refuse is refused first.
function requireApprovalTime(approvedAt) {
  if (requireInteger(approvedAt, 'approved_at') < 0) throw new RangeError('approved_at cannot be negative');
}

/**
 * The generic route from a recommendation to a registry change: calls `publish()` exactly once
 * and records the version it returns. Nothing in `proposeRecommendation` can reach this.
 */
export function approve(recommendation, options) {
  const { at, publish } = requireOptions(options, ['at', 'publish'], 'approve');
  requireApprovalTime(at);
  const publishedVersion = publish();
  return new ApprovalRecord({ recommendationId: recommendation.recommendationId, approvedAt: at, publishedVersion });
}

const approvalNote = (recommendation) => `approved recommendation ${recommendation.recommendationId}`;

const isMapping = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * `document` with one version appended to the history `listKey` keys by `idKey` = `id` (created
 * when absent), and that version's number. Only the new version is validated, through the
 * commerce loader, as the reference's registry admits one version per publish; the histories
 * already in the document are what they are. A document whose shape cannot hold a history is
 * handed to the loader whole, for its own refusal. The input is not changed and untouched
 * entries are shared: O(entries + versions of that history) plus the new version's size.
 */
function appendVersion(document, listKey, idKey, id, version) {
  // The whole document is read first, as every other engine reads it before approving into it:
  // checking only its shape let an invalid earlier version through.
  loadDocument(document);
  const entries = document[listKey] ?? [];
  loadDocument({ [listKey]: [{ [idKey]: id, versions: [version] }] });
  const at = entries.findIndex((entry) => entry[idKey] === id);
  const history = at < 0 ? [] : entries[at].versions;
  const next = at < 0
    ? [...entries, { [idKey]: id, versions: [version] }]
    : entries.map((entry, index) => (index === at ? { ...entry, versions: [...history, version] } : entry));
  return { document: { ...document, [listKey]: next }, number: history.length + 1 };
}

/**
 * Publish an approved catalog proposal by appending `snapshot` to catalog `catalogId` of a
 * canonical commerce document (docs/COMMERCE-API.md), the JavaScript package's append-only
 * catalog history. Returns the approval and the new document; the given one is unchanged. An
 * invalid snapshot, or an invalid document, is a `CommerceInputError`, and nothing is published.
 * O(document + the snapshot): the whole document is read, as the other engines read it before
 * approving into it, so n approvals of one growing history cost O(n^2) in all, the price of an
 * immutable document; the reference's registry appends in place.
 */
export function approveCatalog(recommendation, document, options) {
  const { catalogId, snapshot, approvedAt, effectiveAt } = requireOptions(
    options, ['catalogId', 'snapshot', 'approvedAt', 'effectiveAt'], 'approveCatalog',
  );
  requireApprovalTime(approvedAt);
  const { document: next, number } = appendVersion(document, 'catalogs', 'catalog_id', catalogId, {
    effective_at: effectiveAt, published_at: approvedAt, snapshot, note: approvalNote(recommendation),
  });
  return {
    record: new ApprovalRecord({ recommendationId: recommendation.recommendationId, approvedAt, publishedVersion: number }),
    document: next,
  };
}

/**
 * Publish an approved policy proposal by appending a version of rule `ruleId` to a canonical
 * commerce document, with the scope, action, predicates and priority in the document's own
 * spelling. Returns the approval and the new document, as `approveCatalog` does, at the same
 * cost: O(document + the new version).
 */
export function approvePolicy(recommendation, document, options) {
  const {
    ruleId, scope, action, predicates, priority, approvedAt, effectiveAt,
  } = requireOptions(
    options, ['ruleId', 'scope', 'action', 'predicates', 'priority', 'approvedAt', 'effectiveAt'], 'approvePolicy',
  );
  requireApprovalTime(approvedAt);
  const { document: next, number } = appendVersion(document, 'policy_rules', 'rule_id', ruleId, {
    scope, action, predicates: [...predicates], priority, effective_at: effectiveAt, reason: approvalNote(recommendation),
  });
  return {
    record: new ApprovalRecord({ recommendationId: recommendation.recommendationId, approvedAt, publishedVersion: number }),
    document: next,
  };
}
