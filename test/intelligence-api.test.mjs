/**
 * The exported simulation and recommendations API, ported from
 * packvium-python/tests/test_intelligence_api.py.
 *
 * Packaging, not behaviour: every name docs/INTELLIGENCE-API.md tables as exported is reachable
 * by package name. The reference's shim-identity tests have nothing to guard here -- this
 * package has no workspace re-export shims -- so the identity this file holds is the one a
 * JavaScript consumer can break: a type re-exported by two modules must be one class.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

const load = (module) => import(`@packvium/engine/${module}.js`);

const hasAll = (module, names) => {
  for (const name of names) assert.ok(name in module, name);
};

test('simulation exports the scenario surface', async () => {
  hasAll(await load('simulation'), ['ScenarioVersionPin', 'OrderRunResult', 'ScenarioResult', 'runScenario',
    'compareScenarios', 'ScenarioError', 'MismatchedOrderCorpusError']);
});

test('recommendations exports the proposal surface', async () => {
  hasAll(await load('recommendations'), ['ExpectedDelta', 'Recommendation', 'ApprovalRecord', 'proposeRecommendation',
    'approve', 'approveCatalog', 'approvePolicy', 'RecommendationError']);
});

test('the comparison type a caller receives is importable, and is one class', async () => {
  // `compareScenarios` returns `ProfileReport`s, so the type is part of a public signature.
  assert.equal((await load('simulation')).ProfileReport, (await load('pareto')).ProfileReport);
  assert.equal((await load('recommendations')).MismatchedOrderCorpusError, (await load('simulation')).MismatchedOrderCorpusError);
});

test('the ledger and the replay are both importable', async () => {
  const holdout = await load('holdout');
  const outcomes = await load('outcomes');
  assert.equal(typeof holdout.evaluateOnHistory, 'function');
  assert.ok(Object.getOwnPropertyDescriptor(holdout.HoldoutEvaluation.prototype, 'improved').get);
  assert.equal(typeof new outcomes.OutcomeLedger().record, 'function');
  assert.ok(outcomes.OutcomeEvent && outcomes.OutcomeEventType);
});

test('the ledger public surface stays closed', async () => {
  // A new method on the ledger is a decision to widen a published surface, made deliberately.
  const { OutcomeLedger } = await load('outcomes');
  const names = Object.getOwnPropertyNames(OutcomeLedger.prototype).filter((name) => name !== 'constructor');
  assert.deepEqual(new Set(names), new Set(['record', 'eventsForDecision', 'currentView', 'viewAsOf']));
  assert.deepEqual(Object.keys(new OutcomeLedger()), []);
});

test('the validator gate survives the move', async () => {
  // A rejected packing can never be recorded as an improvement, in the package too.
  const { IMPROVED, DecisionOutcome } = await load('holdout');
  assert.throws(() => new DecisionOutcome({
    decisionId: 'd1', verdict: IMPROVED, baselineValid: true, treatmentValid: false, treatmentCodes: ['unsupported_overhang'],
  }), { message: 'a packing the validator rejected can never be recorded as an improvement' });
});

test('a proposal is handed no registry', async () => {
  const { proposeRecommendation } = await load('recommendations');
  const source = proposeRecommendation.toString();
  assert.doesNotMatch(source.slice(0, source.indexOf(')')), /registry|document|publish/i);
});

test('a recommendation cannot exist without a rollback plan', async () => {
  const { proposeRecommendation } = await load('recommendations');
  const { OrderRunResult, ScenarioResult, ScenarioVersionPin } = await load('simulation');
  const scenario = new ScenarioResult({
    scenarioId: 's', versionPin: new ScenarioVersionPin({ catalogVersion: 1 }), orderIds: ['a'],
    runs: [new OrderRunResult({ orderId: 'a', succeeded: true, metrics: { cost: 1 } })],
  });
  assert.throws(() => proposeRecommendation('rec-1', 'p', scenario, scenario, {
    constraints: ['c'], minimumCohortSize: 1, minimumConfidence: 0,
  }), { name: 'TypeError', message: "proposeRecommendation() missing required option 'rollbackPlan'" });
});
