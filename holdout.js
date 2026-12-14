/**
 * Historical replay and holdout evaluation for a recommendation.
 *
 * `docs/INTELLIGENCE-API.md` is the contract and `packvium.holdout` the reference. The question
 * is whether a recommendation *would have* improved past decisions, scored on a slice it was
 * not derived from. Three rules make it a backtest rather than a story about one:
 *
 * - **The split is by time.** A decision is held out when its earliest recorded event is at or
 *   after `splitAt`. A recommendation citing a held-out decision is refused rather than scored:
 *   it would be marking its own answer sheet.
 * - **Most of the ledger cannot be scored counterfactually.** Damage, returns, repacks and
 *   operator overrides happened under the carton that actually shipped; they are reported
 *   against the baseline and never credited to the treatment.
 * - **The validator runs first, and its verdict is not an input to a score.** An arm the
 *   injected validator rejects has failed for that decision, at any cost; the validator is
 *   handed the request/result pair, never a score.
 *
 * The aggregate is a count of decisions, never a mean delta.
 */

import { OutcomeEventType } from './outcomes.js';
import { OrderRunResult, ScenarioResult, compareScenarios } from './simulation.js';
import {
  frozenList, pythonListRepr, pythonRepr, requireInteger, requireOptions, sortedText,
} from './intelligence-support.js';

/** Ledger facts realised under the carton that shipped: negative evidence about the baseline only. */
const NOT_COUNTERFACTUAL = new Set([
  OutcomeEventType.DAMAGE, OutcomeEventType.RETURN, OutcomeEventType.REPACK, OutcomeEventType.OPERATOR_OVERRIDE,
]);

export const IMPROVED = 'improved';
export const REGRESSED = 'regressed';
export const TRADED_OFF = 'traded_off';
export const UNPACKABLE = 'unpackable';

const VERDICTS = [IMPROVED, REGRESSED, TRADED_OFF, UNPACKABLE];

/** Base class for every error this module throws. */
export class HoldoutError extends Error {
  constructor(message) {
    super(message);
    this.name = new.target.name;
  }
}

/** The recommendation cites a decision the split holds out: scoring it would measure memory. */
export class SupportingEvidenceInHoldoutError extends HoldoutError {}

/** An independent validator's answer about one packing. It carries no score, deliberately. */
export class ValidationVerdict {
  constructor({ valid, codes = [] }) {
    if (valid && codes.length > 0) throw new RangeError('a valid verdict cannot carry rejection codes');
    if (!valid && codes.length === 0) throw new RangeError('a rejection must say which rules it failed');
    this.valid = Boolean(valid);
    this.codes = frozenList(codes);
    Object.freeze(this);
  }
}

/**
 * One arm's run of one decision, plus the request/result pair the validator reads: a run
 * summary alone cannot be independently validated.
 */
export class OrderEvaluationArtifact {
  constructor({ run, request, result }) {
    if (request === null || request === undefined || result === null || result === undefined) {
      throw new RangeError(
        'a holdout artifact must carry the request/result pair the validator reads; '
        + 'a run summary alone cannot be independently validated',
      );
    }
    this.run = run;
    this.request = request;
    this.result = result;
    Object.freeze(this);
  }
}

/** What the replay found for one held-out decision, with the codes and risks behind it. */
export class DecisionOutcome {
  constructor({
    decisionId, verdict, baselineValid, treatmentValid, baselineCodes = [], treatmentCodes = [],
    baselineRealisedRisk = [],
  }) {
    if (!decisionId) throw new RangeError('decision_id is required');
    if (!VERDICTS.includes(verdict)) throw new RangeError(`unknown verdict ${pythonRepr(verdict)}`);
    if (verdict === IMPROVED && !treatmentValid) {
      throw new RangeError('a packing the validator rejected can never be recorded as an improvement');
    }
    this.decisionId = decisionId;
    this.verdict = verdict;
    this.baselineValid = Boolean(baselineValid);
    this.treatmentValid = Boolean(treatmentValid);
    this.baselineCodes = frozenList(baselineCodes);
    this.treatmentCodes = frozenList(treatmentCodes);
    this.baselineRealisedRisk = frozenList(baselineRealisedRisk);
    Object.freeze(this);
  }
}

/**
 * The complete record of one evaluation: the split, both pins and every per-decision verdict,
 * so the run can be argued with rather than merely believed. Each count is O(d).
 */
export class HoldoutEvaluation {
  constructor({
    recommendationId, splitAt, baselinePin, treatmentPin, trainingDecisionIds, holdoutDecisionIds, decisions = [],
  }) {
    this.recommendationId = recommendationId;
    this.splitAt = splitAt;
    this.baselinePin = baselinePin;
    this.treatmentPin = treatmentPin;
    this.trainingDecisionIds = frozenList(trainingDecisionIds);
    this.holdoutDecisionIds = frozenList(holdoutDecisionIds);
    this.decisions = frozenList(decisions);
    Object.freeze(this);
  }

  #count(verdict) {
    return this.decisions.filter((decision) => decision.verdict === verdict).length;
  }

  get improved() {
    return this.#count(IMPROVED);
  }

  get regressed() {
    return this.#count(REGRESSED);
  }

  get tradedOff() {
    return this.#count(TRADED_OFF);
  }

  get unpackable() {
    return this.#count(UNPACKABLE);
  }
}

/** The earliest instant recorded for a decision, or `null`. A loop, since an instant may be a BigInt. O(n). */
function earliestEventTime(ledger, decisionId) {
  let earliest = null;
  for (const event of ledger.eventsForDecision(decisionId)) {
    if (earliest === null || event.recordedAt < earliest) earliest = event.recordedAt;
  }
  return earliest;
}

/** The baseline's realised bad outcomes, as recorded, sorted. O(n log n). */
function realisedRisk(ledger, decisionId) {
  const kinds = new Set(ledger.currentView(decisionId)
    .map((event) => event.eventType)
    .filter((eventType) => NOT_COUNTERFACTUAL.has(eventType)));
  return sortedText(kinds);
}

/** Run one arm and validate it; a rejected arm's metrics are discarded, not down-weighted. */
function arm(decisionId, pin, evaluator, validator) {
  const artifact = evaluator(decisionId, pin);
  const verdict = validator(artifact.request, artifact.result);
  if (verdict.valid) return [artifact.run, verdict];
  const failureReason = `independent validation rejected the placement: ${verdict.codes.join(', ')}`;
  return [new OrderRunResult({ orderId: decisionId, succeeded: false, failureReason }), verdict];
}

/** The per-decision verdict: validity first, then the same one-order Pareto report the forward path uses. */
function verdictFor(decisionId, [baselineRun, treatmentRun], pins, higherIsBetter) {
  if (!baselineRun.succeeded && !treatmentRun.succeeded) return UNPACKABLE;
  if (!treatmentRun.succeeded) return REGRESSED;
  // The treatment packed what the baseline could not, and its packing passed the validator.
  if (!baselineRun.succeeded) return IMPROVED;
  const scenario = (scenarioId, versionPin, run) => new ScenarioResult({
    scenarioId, versionPin, orderIds: [decisionId], runs: [run],
  });
  const [report] = compareScenarios(
    scenario('baseline', pins.baselinePin, baselineRun), scenario('treatment', pins.treatmentPin, treatmentRun),
    higherIsBetter,
  );
  if (report.winner === 'treatment') return IMPROVED;
  if (report.winner === 'baseline') return REGRESSED;
  return TRADED_OFF;
}

/** Training and held-out decision ids, by each decision's earliest recorded instant. O(n). */
function splitByTime(ledger, decisionIds, splitAt) {
  const training = [];
  const holdout = [];
  for (const decisionId of decisionIds) {
    const earliest = earliestEventTime(ledger, decisionId);
    if (earliest === null) {
      throw new RangeError(`decision ${pythonRepr(decisionId)} has no recorded events, so it cannot be split by time`);
    }
    (earliest >= splitAt ? holdout : training).push(decisionId);
  }
  return [training, holdout];
}

/**
 * Score `recommendation` against the decisions `splitAt` holds out. Every option is required;
 * `splitAt` has no default because how much history is enough is a claim about a business this
 * library cannot see. `evaluator(decisionId, pin)` returns an `OrderEvaluationArtifact` and
 * `validator(request, result)` a `ValidationVerdict`, both synchronously.
 *
 * Throws `SupportingEvidenceInHoldoutError` when the recommendation cites a held-out decision,
 * and a `RangeError` for a negative split, no decision ids, or a decision with no recorded
 * events. O(n) over the decisions' ledger events plus 2 evaluator and validator calls per
 * held-out decision.
 */
export function evaluateOnHistory(recommendation, ledger, options) {
  const {
    decisionIds, baselinePin, treatmentPin, evaluator, validator, higherIsBetter, splitAt,
  } = requireOptions(
    options,
    ['decisionIds', 'baselinePin', 'treatmentPin', 'evaluator', 'validator', 'higherIsBetter', 'splitAt'],
    'evaluateOnHistory',
  );
  if (requireInteger(splitAt, 'split_at') < 0) throw new RangeError('split_at cannot be negative');
  const ids = [...decisionIds];
  if (ids.length === 0) throw new RangeError('at least one decision id is required');

  const [training, holdout] = splitByTime(ledger, ids, splitAt);
  const held = new Set(holdout);
  const cited = sortedText(new Set(recommendation.supportingOrderIds.filter((orderId) => held.has(orderId))));
  if (cited.length > 0) {
    throw new SupportingEvidenceInHoldoutError(
      `recommendation ${pythonRepr(recommendation.recommendationId)} cites held-out `
      + `decision(s) ${pythonListRepr(cited)}; it may not be scored on its own evidence`,
    );
  }

  const pins = { baselinePin, treatmentPin };
  const decisions = holdout.map((decisionId) => {
    const [baselineRun, baselineVerdict] = arm(decisionId, baselinePin, evaluator, validator);
    const [treatmentRun, treatmentVerdict] = arm(decisionId, treatmentPin, evaluator, validator);
    return new DecisionOutcome({
      decisionId,
      verdict: verdictFor(decisionId, [baselineRun, treatmentRun], pins, higherIsBetter),
      baselineValid: baselineVerdict.valid,
      treatmentValid: treatmentVerdict.valid,
      baselineCodes: baselineVerdict.codes,
      treatmentCodes: treatmentVerdict.codes,
      baselineRealisedRisk: realisedRisk(ledger, decisionId),
    });
  });

  return new HoldoutEvaluation({
    recommendationId: recommendation.recommendationId,
    splitAt,
    baselinePin,
    treatmentPin,
    trainingDecisionIds: training,
    holdoutDecisionIds: holdout,
    decisions,
  });
}
