/**
 * Every refusal the intelligence surface makes, fired at least once; ported from
 * packvium-python/tests/test_intelligence_guards.py.
 *
 * A guard is the one kind of code whose absence looks exactly like its presence: delete the
 * check and every test that supplies valid input still passes. So each test here builds one
 * object that is wrong in exactly one way and asserts the refusal, message included.
 *
 * The reference's last class tests `packvium.locks._placed`, which is not an intelligence
 * module and has no counterpart in this package.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DecisionOutcome, HoldoutEvaluation, IMPROVED, REGRESSED, TRADED_OFF, UNPACKABLE, ValidationVerdict, evaluateOnHistory,
} from '@packvium/engine/holdout.js';
import {
  ALLOWED_FIELDS, OutcomeEvent, OutcomeEventType, OutcomeLedger, UnsupportedOutcomeFieldError,
} from '@packvium/engine/outcomes.js';
import { CandidateResult, ProfileReport } from '@packvium/engine/pareto.js';
import {
  ApprovalRecord, ExpectedDelta, MismatchedOrderCorpusError, Recommendation, proposeRecommendation,
} from '@packvium/engine/recommendations.js';
import { OrderRunResult, ScenarioResult, ScenarioVersionPin } from '@packvium/engine/simulation.js';

const PIN = new ScenarioVersionPin({ catalogVersion: 1 });

const run = (orderId, cost = 10, overrides = {}) => new OrderRunResult({ orderId, succeeded: true, metrics: { cost }, ...overrides });
const scenario = (scenarioId, runs) => new ScenarioResult({
  scenarioId, versionPin: PIN, orderIds: runs.map((entry) => entry.orderId), runs,
});
const refuses = (build, message, name = 'RangeError') => assert.throws(build, { name, message });

// ------------------------------------------------------------------ a version pin is unambiguous

test('a version number below one is refused', () => {
  refuses(() => new ScenarioVersionPin({ catalogVersion: 0 }), 'version numbers must be positive');
});

test('a tariff version below one is refused', () => {
  refuses(() => new ScenarioVersionPin({ tariffVersion: -1 }), 'version numbers must be positive');
  refuses(() => new ScenarioVersionPin({ policyVersion: 0n }), 'version numbers must be positive');
});

test('a policy pin without a rule id is refused', () => {
  refuses(() => new ScenarioVersionPin({ policyVersions: [['', 2]] }), 'policy version pins require a rule id and positive version');
});

test('a policy pin with a non-positive version is refused', () => {
  refuses(() => new ScenarioVersionPin({ policyVersions: [['carrier-rules', 0]] }),
    'policy version pins require a rule id and positive version');
});

test('the same policy rule cannot be pinned twice', () => {
  refuses(() => new ScenarioVersionPin({ policyVersions: [['carrier-rules', 1], ['carrier-rules', 2]] }),
    'a version pin cannot name the same policy rule twice');
});

test('an empty solver version is refused but an absent one is not', () => {
  refuses(() => new ScenarioVersionPin({ catalogVersion: 1, solverVersion: '' }), 'solver_version must be non-empty when supplied');
  assert.equal(new ScenarioVersionPin({ catalogVersion: 1, solverVersion: null }).solverVersion, null);
  // An empty solver version is "supplied", so it reaches its own refusal rather than "pins nothing".
  refuses(() => new ScenarioVersionPin({ solverVersion: '' }), 'solver_version must be non-empty when supplied');
});

test('a pin that pins nothing is refused', () => {
  refuses(() => new ScenarioVersionPin(), 'a version pin must set at least one of its fields');
});

test('a version that is not an exact integer is refused', () => {
  refuses(() => new ScenarioVersionPin({ catalogVersion: 1.5 }), 'catalog_version must be an integer (a BigInt past 2^53 - 1)', 'TypeError');
  refuses(() => new ScenarioVersionPin({ catalogVersion: 2 ** 60 }), 'catalog_version must be an integer (a BigInt past 2^53 - 1)', 'TypeError');
  assert.equal(new ScenarioVersionPin({ catalogVersion: 2n ** 60n }).catalogVersion, 2n ** 60n);
});

// ------------------------------------------------------------------ a run names its numbers

test('a run without an order id is refused', () => {
  refuses(() => new OrderRunResult({ orderId: '', succeeded: true, metrics: { cost: 1 } }), 'order_id is required');
});

test('a metric with an empty name is refused', () => {
  refuses(() => new OrderRunResult({ orderId: 'order-1', succeeded: true, metrics: { '': 1 } }), 'metric names must be non-empty');
});

// ------------------------------------------------------------------ a scenario describes its corpus

test('a scenario without an id is refused', () => {
  refuses(() => new ScenarioResult({ scenarioId: '', versionPin: PIN, orderIds: ['order-1'], runs: [run('order-1')] }),
    'scenario_id is required');
});

test('a scenario over no orders is refused', () => {
  refuses(() => new ScenarioResult({ scenarioId: 's', versionPin: PIN, orderIds: [], runs: [] }), 'order_ids cannot be empty');
});

test('runs that do not line up with the orders are refused', () => {
  refuses(() => new ScenarioResult({ scenarioId: 's', versionPin: PIN, orderIds: ['order-1', 'order-2'], runs: [run('order-1')] }),
    'runs must correspond 1:1 to order_ids, in the same order');
});

test('runs in a different order than the ids are refused', () => {
  refuses(() => new ScenarioResult({
    scenarioId: 's', versionPin: PIN, orderIds: ['order-1', 'order-2'], runs: [run('order-2'), run('order-1')],
  }), 'runs must correspond 1:1 to order_ids, in the same order');
});

// ------------------------------------------------------------------ a Pareto candidate is named

test('a candidate without a profile is refused', () => {
  refuses(() => new CandidateResult({ profile: '', engine: 'python', metrics: { cost: 1 } }), 'profile is required');
});

test('a candidate without an engine is refused', () => {
  refuses(() => new CandidateResult({ profile: 'fast', engine: '', metrics: { cost: 1 } }), 'engine is required');
});

test('a candidate with no metrics is refused', () => {
  refuses(() => new CandidateResult({ profile: 'fast', engine: 'python', metrics: {} }), 'metrics cannot be empty');
});

// ------------------------------------------------------------------ a report is consistent

test('a report without a profile is refused', () => {
  refuses(() => new ProfileReport({ profile: '', paretoOptimal: ['python'], dominated: [] }), 'profile is required');
});

test('a winner that is not on the frontier is refused', () => {
  refuses(() => new ProfileReport({ profile: 'fast', paretoOptimal: ['python'], dominated: ['php'], winner: 'php' }),
    'winner, when set, must be one of the Pareto-optimal engines');
});

test('a winner alongside a genuine trade-off is refused', () => {
  refuses(() => new ProfileReport({ profile: 'fast', paretoOptimal: ['php', 'python'], dominated: [], winner: 'python' }),
    'winner can only be set when exactly one candidate is Pareto-optimal');
});

// ------------------------------------------------------------------ a recommendation is accountable

const valid = (overrides = {}) => new Recommendation({
  recommendationId: 'rec-1', proposal: 'cheaper cartons', supportingOrderIds: ['order-1'],
  expectedDeltas: [new ExpectedDelta({ metric: 'cost', baselineMean: 10, treatmentMean: 8 })],
  confidence: 0.8, constraints: ['no placement the validator rejects'], rollbackPlan: 'republish v1', ...overrides,
});

test('the valid shape is actually valid', () => {
  assert.equal(valid().recommendationId, 'rec-1');
});

test('a delta on an unnamed metric is refused', () => {
  refuses(() => new ExpectedDelta({ metric: '', baselineMean: 1, treatmentMean: 2 }), 'metric is required');
});

test('a recommendation without an id is refused', () => {
  refuses(() => valid({ recommendationId: '' }), 'recommendation_id is required');
});

test('a recommendation without a proposal is refused', () => {
  refuses(() => valid({ proposal: '' }), 'proposal is required');
});

test('a recommendation citing no orders is refused', () => {
  refuses(() => valid({ supportingOrderIds: [] }), 'a recommendation must cite at least one supporting order');
});

for (const confidence of [-0.1, 1.1, 4.0, NaN]) {
  test(`a confidence of ${confidence} is refused`, () => {
    refuses(() => valid({ confidence }), 'confidence must be between 0 and 1');
  });
}

test('a recommendation stating no constraint is refused', () => {
  refuses(() => valid({ constraints: [] }), 'a recommendation must state at least one non-empty constraint');
});

test('a recommendation whose only constraint is blank is refused', () => {
  refuses(() => valid({ constraints: [''] }), 'a recommendation must state at least one non-empty constraint');
});

test('a recommendation without a rollback plan is refused', () => {
  refuses(() => valid({ rollbackPlan: '' }), 'a recommendation must state its rollback plan');
});

// ------------------------------------------------------------------ an approval is dated and versioned

test('an approval without a recommendation is refused', () => {
  refuses(() => new ApprovalRecord({ recommendationId: '', approvedAt: 1, publishedVersion: 1 }), 'recommendation_id is required');
});

test('an approval before the epoch is refused', () => {
  refuses(() => new ApprovalRecord({ recommendationId: 'rec-1', approvedAt: -1, publishedVersion: 1 }), 'approved_at cannot be negative');
});

test('an approval naming version zero is refused', () => {
  refuses(() => new ApprovalRecord({ recommendationId: 'rec-1', approvedAt: 1, publishedVersion: 0 }), 'published_version must be positive');
});

test('an approval whose instant or version is not an integer is refused', () => {
  refuses(() => new ApprovalRecord({ recommendationId: 'rec-1', approvedAt: '1', publishedVersion: 1 }),
    'approved_at must be an integer (a BigInt past 2^53 - 1)', 'TypeError');
  refuses(() => new ApprovalRecord({ recommendationId: 'rec-1', approvedAt: 1, publishedVersion: 1.5 }),
    'published_version must be an integer (a BigInt past 2^53 - 1)', 'TypeError');
});

// ------------------------------------------------------------------ proposing from thin evidence

const propose = (baseline, treatment, overrides = {}) => proposeRecommendation('rec-1', 'p', baseline, treatment, {
  constraints: [], rollbackPlan: 'back', minimumCohortSize: 1, minimumConfidence: 0, ...overrides,
});

test('two different corpora are refused rather than intersected', () => {
  assert.throws(() => propose(scenario('b', [run('order-1')]), scenario('t', [run('order-2')])), MismatchedOrderCorpusError);
});

for (const minimumCohortSize of [0, -1, NaN]) {
  test(`a cohort floor of ${minimumCohortSize} is refused`, () => {
    refuses(() => propose(scenario('b', [run('order-1')]), scenario('t', [run('order-1')]), { minimumCohortSize }),
      'minimum_cohort_size must be positive');
  });
}

for (const minimumConfidence of [-0.5, 1.5, NaN]) {
  test(`a confidence floor of ${minimumConfidence} is refused`, () => {
    refuses(() => propose(scenario('b', [run('order-1')]), scenario('t', [run('order-1')]), { minimumConfidence }),
      'minimum_confidence must be between 0 and 1');
  });
}

test('arms that share no metric produce no recommendation', () => {
  const baseline = scenario('b', [new OrderRunResult({ orderId: 'order-1', succeeded: true, metrics: { cost: 10 } })]);
  const treatment = scenario('t', [new OrderRunResult({ orderId: 'order-1', succeeded: true, metrics: { utilisation: 0.8 } })]);
  assert.equal(propose(baseline, treatment), null);
});

// ------------------------------------------------------------------ a ledger event is well formed

test('an event without an id is refused', () => {
  refuses(() => new OutcomeEvent({
    eventId: '', decisionId: 'd1', eventType: OutcomeEventType.MEASURED_WEIGHT, payload: { weight_g: 100 }, recordedAt: 1,
  }), 'event_id is required');
});

test('an event recorded before the epoch is refused', () => {
  refuses(() => new OutcomeEvent({
    eventId: 'e1', decisionId: 'd1', eventType: OutcomeEventType.MEASURED_WEIGHT, payload: { weight_g: 100 }, recordedAt: -1,
  }), 'recorded_at cannot be negative');
});

test('a view at a negative instant is refused', () => {
  refuses(() => new OutcomeLedger().viewAsOf('d1', -1), 'as-of time cannot be negative');
});

for (const [eventType, payload, message] of [
  [OutcomeEventType.DAMAGE, { carton_id: 'box-a' },
    "event type 'damage' does not support field(s) ['carton_id']; allowed: ['reason_code', 'severity']"],
  [OutcomeEventType.MEASURED_WEIGHT, { weight_g: 1, severity: 'high' },
    "event type 'measured_weight' does not support field(s) ['severity']; allowed: ['weight_g']"],
  [OutcomeEventType.RETURN, { operator_id: 'op-7' },
    "event type 'return' does not support field(s) ['operator_id']; allowed: ['reason_code']"],
  [OutcomeEventType.RETURN, { z: 1, 'é': 2, a: 3 },
    "event type 'return' does not support field(s) ['a', 'z', 'é']; allowed: ['reason_code']"],
]) {
  test(`a field the event type does not define is refused: ${message}`, () => {
    refuses(() => new OutcomeEvent({ eventId: 'e1', decisionId: 'd1', eventType, payload, recordedAt: 1 }),
      message, 'UnsupportedOutcomeFieldError');
  });
}

// ------------------------------------------------------------------ every event type declares its fields

test('no event type is missing from the allowed set', () => {
  const undeclared = Object.entries(OutcomeEventType).filter(([, value]) => !(value in ALLOWED_FIELDS)).map(([name]) => name);
  assert.deepEqual(undeclared, []);
});

test('the allowed set declares nothing that is not an event type', () => {
  assert.deepEqual(new Set(Object.keys(ALLOWED_FIELDS)), new Set(Object.values(OutcomeEventType)));
});

for (const eventType of ['delivered', 'constructor', '__proto__', 7, null]) {
  test(`an undeclared event type (${String(eventType)}) is refused rather than waved through`, () => {
    const spelled = typeof eventType === 'string' ? `'${eventType}'` : String(eventType === null ? 'None' : eventType);
    refuses(() => new OutcomeEvent({ eventId: 'e1', decisionId: 'd1', eventType, payload: {}, recordedAt: 1 }),
      `unsupported event type ${spelled}`, 'UnsupportedOutcomeFieldError');
  });
}

// ------------------------------------------------------------------ a verdict is not self-contradictory

test('a valid verdict carrying rejection codes is refused', () => {
  refuses(() => new ValidationVerdict({ valid: true, codes: ['unsupported_item'] }), 'a valid verdict cannot carry rejection codes');
});

test('a rejection naming no rule is refused', () => {
  refuses(() => new ValidationVerdict({ valid: false, codes: [] }), 'a rejection must say which rules it failed');
});

// ------------------------------------------------------------------ a decision outcome reports its arm

test('a decision without an id is refused', () => {
  refuses(() => new DecisionOutcome({ decisionId: '', verdict: IMPROVED, baselineValid: true, treatmentValid: true }),
    'decision_id is required');
});

test('a verdict outside the four is refused', () => {
  refuses(() => new DecisionOutcome({ decisionId: 'd1', verdict: 'better', baselineValid: true, treatmentValid: true }),
    "unknown verdict 'better'");
});

test('an improvement whose treatment was rejected is refused', () => {
  refuses(() => new DecisionOutcome({
    decisionId: 'd1', verdict: IMPROVED, baselineValid: true, treatmentValid: false, treatmentCodes: ['unstable'],
  }), 'a packing the validator rejected can never be recorded as an improvement');
});

for (const verdict of [IMPROVED, REGRESSED, TRADED_OFF, UNPACKABLE]) {
  test(`the verdict ${verdict} is accepted`, () => {
    assert.equal(new DecisionOutcome({ decisionId: 'd1', verdict, baselineValid: true, treatmentValid: true }).verdict, verdict);
  });
}

test('all four counters report their own verdict', () => {
  const evaluation = new HoldoutEvaluation({
    recommendationId: 'rec-1', splitAt: 10, baselinePin: PIN, treatmentPin: PIN, trainingDecisionIds: [],
    holdoutDecisionIds: ['a', 'b', 'c', 'd'],
    decisions: [['a', IMPROVED], ['b', REGRESSED], ['c', TRADED_OFF], ['d', UNPACKABLE]].map(
      ([decisionId, verdict]) => new DecisionOutcome({ decisionId, verdict, baselineValid: true, treatmentValid: true }),
    ),
  });
  assert.deepEqual([evaluation.improved, evaluation.regressed, evaluation.tradedOff, evaluation.unpackable], [1, 1, 1, 1]);
  assert.deepEqual(new HoldoutEvaluation({
    recommendationId: 'rec-1', splitAt: 10, baselinePin: PIN, treatmentPin: PIN, trainingDecisionIds: [], holdoutDecisionIds: [],
  }).decisions, []);
});

// ------------------------------------------------------------------ replay refuses an unanswerable request

const replay = (overrides = {}) => evaluateOnHistory(valid({ confidence: 1 }), new OutcomeLedger(), {
  decisionIds: ['d1'], baselinePin: PIN, treatmentPin: PIN, evaluator: () => null,
  validator: () => new ValidationVerdict({ valid: true }), higherIsBetter: { cost: false }, splitAt: 10, ...overrides,
});

test('a negative split is refused', () => {
  refuses(() => replay({ splitAt: -1 }), 'split_at cannot be negative');
});

test('a split that is not an exact integer is refused', () => {
  refuses(() => replay({ splitAt: 0.5 }), 'split_at must be an integer (a BigInt past 2^53 - 1)', 'TypeError');
});

test('an empty decision list is refused', () => {
  refuses(() => replay({ decisionIds: [] }), 'at least one decision id is required');
});

test('a decision with no recorded events is refused', () => {
  refuses(() => replay({ decisionIds: ['never-shipped'] }), "decision 'never-shipped' has no recorded events, so it cannot be split by time");
});

test('every replay option is required: none has a default', () => {
  for (const missing of ['decisionIds', 'baselinePin', 'treatmentPin', 'evaluator', 'validator', 'higherIsBetter', 'splitAt']) {
    refuses(() => replay({ [missing]: undefined }), `evaluateOnHistory() missing required option '${missing}'`, 'TypeError');
  }
});
