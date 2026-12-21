/**
 * Scenario runs and the order-by-order comparison, ported from
 * packvium-python/tests/test_simulation.py.
 *
 * A scenario is compared per order, never as a blended delta: an aggregate would hide which
 * orders improved and which paid for the improvement.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  MismatchedOrderCorpusError, OrderRunResult, ProfileReport, ScenarioError, ScenarioResult, ScenarioVersionPin,
  compareScenarios, runScenario,
} from '@packvium/engine/simulation.js';
import { ProfileReport as reportedType } from '@packvium/engine/pareto.js';
import { proposeRecommendation } from '@packvium/engine/recommendations.js';

const PIN = new ScenarioVersionPin({ catalogVersion: 1 });
const DIRECTIONS = { cost: false, utilisation: true };

/** An evaluator that replays a table. `null` means the arm could not pack that order. */
function arm(byOrder) {
  return (orderId) => {
    const measured = byOrder[orderId];
    if (measured === null) return new OrderRunResult({ orderId, succeeded: false, failureReason: 'no carton fits' });
    const [cost, utilisation] = measured;
    return new OrderRunResult({ orderId, succeeded: true, metrics: { cost, utilisation } });
  };
}

test('every order is evaluated in the given sequence', () => {
  const seen = [];
  const result = runScenario('s', PIN, ['b', 'a', 'c'], (orderId) => {
    seen.push(orderId);
    return new OrderRunResult({ orderId, succeeded: true, metrics: { cost: 1 } });
  });
  assert.deepEqual(seen, ['b', 'a', 'c']);
  assert.deepEqual(result.orderIds, ['b', 'a', 'c']);
});

test('the pin reaches the evaluator unchanged', () => {
  const seen = [];
  runScenario('s', PIN, ['a'], (orderId, versionPin) => {
    seen.push(versionPin);
    return new OrderRunResult({ orderId, succeeded: true, metrics: { cost: 1 } });
  });
  assert.deepEqual(seen, [PIN]);
  assert.equal(seen[0], PIN);
});

test('the same arguments reproduce an equal result', () => {
  const first = runScenario('s', PIN, ['a', 'b'], arm({ a: [10, 0.7], b: [12, 0.8] }));
  const second = runScenario('s', PIN, ['a', 'b'], arm({ a: [10, 0.7], b: [12, 0.8] }));
  assert.deepEqual(first, second);
});

test('a failed order is carried rather than dropped', () => {
  const result = runScenario('s', PIN, ['a', 'b'], arm({ a: [10, 0.7], b: null }));
  assert.deepEqual(result.runs.map((run) => run.succeeded), [true, false]);
  assert.equal(result.runs[1].failureReason, 'no carton fits');
});

test('metrics are read-only once the run exists', () => {
  const run = new OrderRunResult({ orderId: 'a', succeeded: true, metrics: { cost: 1 } });
  assert.throws(() => { run.metrics.cost = 2; }, TypeError);
});

test('a succeeded run must report a metric', () => {
  assert.throws(() => new OrderRunResult({ orderId: 'a', succeeded: true, metrics: {} }),
    { name: 'RangeError', message: 'a succeeded run must report at least one metric' });
});

test('a failed run must say why', () => {
  assert.throws(() => new OrderRunResult({ orderId: 'a', succeeded: false }),
    { message: 'a failed run must record a failure_reason' });
});

for (const value of [NaN, Infinity, -Infinity]) {
  test(`a non-finite metric (${value}) is refused at the run`, () => {
    // Stricter than pareto.js, which keeps infinities: a *measured* infinite cost is a broken evaluator.
    assert.throws(() => new OrderRunResult({ orderId: 'a', succeeded: true, metrics: { cost: value } }),
      { message: 'metric values must be finite' });
  });
}

test('a boolean is not a metric', () => {
  assert.throws(() => new OrderRunResult({ orderId: 'a', succeeded: true, metrics: { cost: true } }),
    { message: 'metric values must be finite' });
});

/** Two arms over orders a and b whose only metric is `cost`, taken from the two lists. */
const costRuns = (baselineCosts, treatmentCosts) => [baselineCosts, treatmentCosts].map((costs, side) =>
  runScenario(side ? 'treat' : 'base', PIN, ['a', 'b'],
    (orderId) => new OrderRunResult({ orderId, succeeded: true, metrics: { cost: costs[orderId === 'a' ? 0 : 1] } })));

test('a BigInt metric is kept, as the reference keeps an int, and averaged as a double', () => {
  const run = new OrderRunResult({ orderId: 'a', succeeded: true, metrics: { cost: 2n ** 80n } });
  assert.equal(run.metrics.cost, 2n ** 80n);
  const [baseline, treatment] = costRuns([5n, 7n], [4, 4]);
  const recommendation = proposeRecommendation('r', 'p', baseline, treatment,
    { constraints: ['c'], rollbackPlan: 'x', minimumCohortSize: 1, minimumConfidence: 0 });
  assert.equal(recommendation.expectedDeltas[0].baselineMean, 6);
});

// replaces 's refusal of a Number past 2^53 - 1 by the comparison: it is compared by exact value.
test('a metric past 2^53 - 1 is compared by exact value, a Number against a BigInt included', () => {
  const [baseline, treatment] = costRuns([2n ** 53n + 1n, 1], [2 ** 53, 1]);
  assert.equal(compareScenarios(baseline, treatment, { cost: false })[0].winner, 'treatment');
  const [numberBaseline, numberTreatment] = costRuns([2 ** 53, 1], [2n ** 53n + 1n, 1]);
  assert.equal(compareScenarios(numberBaseline, numberTreatment, { cost: false })[0].winner, 'baseline');
});

const pair = (baselineTable, treatmentTable, orders = ['a', 'b']) => [
  runScenario('base', PIN, orders, arm(baselineTable)), runScenario('treat', PIN, orders, arm(treatmentTable)),
];

test('one report per order', () => {
  const [base, treat] = pair({ a: [10, 0.7], b: [12, 0.8] }, { a: [8, 0.9], b: [11, 0.85] });
  assert.deepEqual(compareScenarios(base, treat, DIRECTIONS).map((report) => report.profile), ['a', 'b']);
});

test('a dominant arm is named per order', () => {
  const [base, treat] = pair({ a: [10, 0.7], b: [12, 0.8] }, { a: [8, 0.9], b: [14, 0.6] });
  const winners = Object.fromEntries(compareScenarios(base, treat, DIRECTIONS).map((r) => [r.profile, r.winner]));
  assert.deepEqual(winners, { a: 'treatment', b: 'baseline' });
});

test('a real trade-off on one order leaves that order without a winner', () => {
  const [base, treat] = pair({ a: [10, 0.7], b: [12, 0.8] }, { a: [8, 0.9], b: [14, 0.9] });
  const [first, second] = compareScenarios(base, treat, DIRECTIONS);
  assert.equal(first.winner, 'treatment');
  assert.equal(second.winner, null);
  assert.deepEqual(second.paretoOptimal, ['baseline', 'treatment']);
});

test('an order only one arm could pack reports that arm alone', () => {
  const [base, treat] = pair({ a: [10, 0.7], b: [12, 0.8] }, { a: [8, 0.9], b: null });
  const report = compareScenarios(base, treat, DIRECTIONS)[1];
  assert.deepEqual(report.paretoOptimal, ['baseline']);
  // Named winner, and not a win: there was only one candidate to be optimal.
  assert.equal(report.winner, 'baseline');
});

test('an order neither arm could pack produces no report', () => {
  const [base, treat] = pair({ a: [10, 0.7], b: null }, { a: [8, 0.9], b: null });
  assert.deepEqual(compareScenarios(base, treat, DIRECTIONS).map((report) => report.profile), ['a']);
});

test('two different corpora are refused rather than intersected', () => {
  const base = runScenario('base', PIN, ['a', 'b'], arm({ a: [10, 0.7], b: [12, 0.8] }));
  const treat = runScenario('treat', PIN, ['a', 'c'], arm({ a: [8, 0.9], c: [9, 0.9] }));
  assert.throws(() => compareScenarios(base, treat, DIRECTIONS), {
    name: 'MismatchedOrderCorpusError',
    message: 'baseline and treatment must have run the identical order corpus, in the same order',
  });
});

test('the same orders in a different sequence are refused', () => {
  const base = runScenario('base', PIN, ['a', 'b'], arm({ a: [10, 0.7], b: [12, 0.8] }));
  const treat = runScenario('treat', PIN, ['b', 'a'], arm({ a: [8, 0.9], b: [11, 0.9] }));
  assert.throws(() => compareScenarios(base, treat, DIRECTIONS), MismatchedOrderCorpusError);
  assert.ok(new MismatchedOrderCorpusError() instanceof ScenarioError);
});

test('the arms may be pinned to different catalog versions', () => {
  const base = runScenario('base', PIN, ['a'], arm({ a: [10, 0.7] }));
  const treat = new ScenarioResult({
    scenarioId: 'treat', versionPin: new ScenarioVersionPin({ catalogVersion: 2 }), orderIds: ['a'],
    runs: [new OrderRunResult({ orderId: 'a', succeeded: true, metrics: { cost: 8, utilisation: 0.9 } })],
  });
  assert.equal(compareScenarios(base, treat, DIRECTIONS)[0].winner, 'treatment');
});

const mixed = () => runScenario('s', PIN, ['a', 'b', 'c', 'd'], arm({ a: [10, 0.7], b: null, c: [12, 0.8], d: [9, 0.9] }));

test('the counts partition the runs', () => {
  const result = mixed();
  assert.deepEqual([result.succeededCount, result.failedCount], [3, 1]);
  assert.equal(result.succeededCount + result.failedCount, result.runs.length);
});

test('confidence is the usable share', () => {
  assert.equal(mixed().confidence, 0.75);
});

test('a wholly successful scenario has full confidence', () => {
  const result = runScenario('s', PIN, ['a'], arm({ a: [10, 0.7] }));
  assert.equal(result.confidence, 1);
  assert.equal(result.failedCount, 0);
});

test('a wholly failed scenario has no confidence', () => {
  const result = runScenario('s', PIN, ['a'], arm({ a: null }));
  assert.equal(result.confidence, 0);
  assert.equal(result.succeededCount, 0);
});

test('the run for a known order comes back', () => {
  const result = runScenario('s', PIN, ['a', 'b'], arm({ a: [10, 0.7], b: [12, 0.8] }));
  assert.equal(result.rawArtifact('b').metrics.cost, 12);
});

test('an unknown order is refused by name', () => {
  const result = runScenario('s', PIN, ['a'], arm({ a: [10, 0.7] }));
  assert.throws(() => result.rawArtifact('zzz'), { name: 'ScenarioError', message: "no run recorded for order 'zzz'" });
  // Quoted as Python's repr() quotes it, escapes for non-printable code points included.
  assert.throws(() => result.rawArtifact("it's\t\u200b🚀"), { message: 'no run recorded for order "it\'s\\t\\u200b🚀"' });
});

test('the comparison type a caller receives is the one pareto.js exports', () => {
  assert.equal(ProfileReport, reportedType);
});

test('pins compare field by field, a BigInt equal to its number', () => {
  assert.ok(PIN.equals(new ScenarioVersionPin({ catalogVersion: 1n })));
  assert.ok(!PIN.equals(new ScenarioVersionPin({ catalogVersion: 2 })));
  assert.ok(!PIN.equals({ catalogVersion: 1 }));
  const policy = new ScenarioVersionPin({ policyVersions: [['b', 1], ['a', 2]], solverVersion: '1.13.0' });
  assert.deepEqual(policy.policyVersions, [['a', 2], ['b', 1]]);
  assert.ok(policy.equals(new ScenarioVersionPin({ policyVersions: [['a', 2n], ['b', 1]], solverVersion: '1.13.0' })));
  assert.ok(!policy.equals(new ScenarioVersionPin({ policyVersions: [['a', 3], ['b', 1]], solverVersion: '1.13.0' })));
  assert.ok(!policy.equals(new ScenarioVersionPin({ policyVersions: [['a', 2]], solverVersion: '1.13.0' })));
  assert.ok(!policy.equals(new ScenarioVersionPin({ policyVersions: [['a', 2], ['b', 1]] })));
});
