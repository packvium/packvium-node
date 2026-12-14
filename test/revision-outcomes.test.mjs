/**
 * Approved revisions feed historical evaluation without touching a plan, ported from
 * packvium-python/tests/test_revision_outcomes.py.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { pack, validate } from '@packvium/engine';
import { buildOperationalArtifact } from '@packvium/engine/artifacts.js';
import { OrderEvaluationArtifact, ValidationVerdict, evaluateOnHistory } from '@packvium/engine/holdout.js';
import { OutcomeEventType, OutcomeLedger } from '@packvium/engine/outcomes.js';
import { ExpectedDelta, Recommendation } from '@packvium/engine/recommendations.js';
import { recordRevision, revisionOutcomeEvents } from '@packvium/engine/revision-outcomes.js';
import { PlanRevisionError, deriveRevision, documentDigest, rootRevision } from '@packvium/engine/revisions.js';
import { OrderRunResult, ScenarioVersionPin } from '@packvium/engine/simulation.js';
import { packFallback } from '../fallback.js';

const BASELINE_PIN = new ScenarioVersionPin({ catalogVersion: 1 });
const TREATMENT_PIN = new ScenarioVersionPin({ catalogVersion: 2 });

// The chain test/revisions.test.mjs builds, which is the reference's `test_revisions.chain()`.
function cubeRequest() {
  return {
    items: [
      { id: 'cube', quantity: 4, weight: '1000', dimensions: { length: '100', width: '100', height: '100' } },
      { id: 'slab', quantity: 1, dimensions: { length: '200', width: '100', height: '50' } },
    ],
    containers: [
      { id: 'box', quantity: 3, inner_dimensions: { length: '200', width: '100', height: '200' } },
      { id: 'crate', inner_dimensions: { length: '300', width: '200', height: '200' } },
    ],
    configuration: { solver_profile: 'balanced', minimum_support_ratio: 1.0 },
  };
}

const artifactFor = (request) => buildOperationalArtifact(request, packFallback(request));

const locked = ({ kind = 'placement_locked', sequence = 1 } = {}) => ({
  sequence, type: kind, placement: { item_type: 'cube', container_type: 'box', position: { x: '0', z: '0' }, orientation: 'LWH' },
});

function chain() {
  const root = rootRevision(cubeRequest());
  const first = deriveRevision(root, artifactFor(root.request), [
    locked(), { sequence: 2, type: 'item_missing', item_type: 'cube', quantity: 1 },
  ]);
  const second = deriveRevision(first, artifactFor(first.request), [locked({ kind: 'placement_verified', sequence: 3 })]);
  return [root, first, second];
}

/** A result without its wall-clock fields, the only part a clock may change. */
function withoutDurations(value) {
  if (Array.isArray(value)) return value.map(withoutDurations);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'duration_ms')
    .map(([key, item]) => [key, withoutDurations(item)]));
}

test('each exception becomes one ledger event named by its revision', () => {
  const revisions = chain();
  const events = revisionOutcomeEvents(revisions[1], 'order-1', 500);
  const digest = documentDigest(revisions[1]);
  assert.deepEqual(events.map((event) => event.eventId), [`order-1@${digest}#1`, `order-1@${digest}#2`]);
  assert.deepEqual(events.map((event) => event.eventType), [OutcomeEventType.OPERATOR_OVERRIDE, OutcomeEventType.ITEM_MISSING]);
  assert.deepEqual(events[1].payload, { item_type: 'cube', quantity: 1 });
  assert.deepEqual(events[0].payload, { reason_code: 'placement_locked' });
});

test('a verified placement and a substituted container keep their identifying fields', () => {
  const [, , second] = chain();
  const [verified] = revisionOutcomeEvents(second, 'order-1', 500);
  assert.equal(verified.eventType, OutcomeEventType.PLACEMENT_VERIFIED);
  assert.deepEqual(verified.payload, { item_type: 'cube', container_type: 'box' });
  // The ledger reads only the replacement's id from a substitution.
  const substituted = { ...second, events: [{ sequence: 4, type: 'container_substituted', container_type: 'box', replacement: { id: 'tote' } }] };
  const [carton] = revisionOutcomeEvents(substituted, 'order-1', 500);
  assert.equal(carton.eventType, OutcomeEventType.ACTUAL_CARTON);
  assert.deepEqual(carton.payload, { carton_id: 'tote' });
});

test('the root revision records nothing', () => {
  assert.deepEqual(revisionOutcomeEvents(chain()[0], 'order-1', 500), []);
});

test('a document that is not a revision is refused', () => {
  for (const document of [{ events: [] }, null, [], { format: 'packvium-execution-plan/v1', events: [] }]) {
    assert.throws(() => revisionOutcomeEvents(document, 'order-1', 500),
      (error) => error instanceof PlanRevisionError && error.code === 'invalid_revision'
        && error.message === 'not a packvium-plan-revision/v1 document');
  }
});

test('an event type the ledger has no outcome for is refused', () => {
  const [, first] = chain();
  const unknown = { ...first, events: [{ sequence: 1, type: 'delivered' }] };
  assert.throws(() => revisionOutcomeEvents(unknown, 'order-1', 500),
    (error) => error instanceof PlanRevisionError && error.code === 'invalid_event');
});

test('recording a revision twice changes nothing', () => {
  const revisions = chain();
  const ledger = new OutcomeLedger();
  const first = recordRevision(ledger, revisions[2], 'order-1', 500);
  const again = recordRevision(ledger, revisions[2], 'order-1', 500);
  assert.deepEqual(first, again);
  assert.equal(ledger.eventsForDecision('order-1').length, 1);
});

test('recording never changes the revision or its plan', () => {
  const revisions = chain();
  const before = JSON.parse(JSON.stringify(revisions));
  recordRevision(new OutcomeLedger(), revisions[1], 'order-1', 500);
  assert.deepEqual(revisions, before);
});

test('a locked placement is reported against the baseline in holdout', () => {
  const revisions = chain();
  const ledger = new OutcomeLedger();
  recordRevision(ledger, revisions[1], 'trained-1', 100);
  recordRevision(ledger, revisions[1], 'held-1', 900);
  recordRevision(ledger, revisions[2], 'held-1', 950);

  const evaluator = (decisionId, pin) => {
    const { request } = revisions[revisions.length - 1];
    const run = new OrderRunResult({ orderId: decisionId, succeeded: true, metrics: { cost: pin.equals(BASELINE_PIN) ? 10 : 8 } });
    return new OrderEvaluationArtifact({ run, request, result: pack(request) });
  };
  // The package's own validator, independent of the evaluator's metrics. The reference's test
  // reads `not result["warnings"]`, which the JavaScript fallback always fails: it warns that it
  // is the fallback.
  const validator = (request, result) => {
    const codes = validate(request, result).map((issue) => issue.code);
    return new ValidationVerdict({ valid: codes.length === 0, codes });
  };
  const recommendation = new Recommendation({
    recommendationId: 'rec-1', proposal: 'cheaper cartons', supportingOrderIds: ['trained-1'],
    expectedDeltas: [new ExpectedDelta({ metric: 'cost', baselineMean: 10, treatmentMean: 8 })],
    confidence: 1, constraints: ['no rejected placement'], rollbackPlan: 'republish',
  });
  const evaluation = evaluateOnHistory(recommendation, ledger, {
    decisionIds: ['trained-1', 'held-1'], baselinePin: BASELINE_PIN, treatmentPin: TREATMENT_PIN, evaluator, validator,
    higherIsBetter: { cost: false }, splitAt: 800,
  });
  assert.deepEqual(evaluation.trainingDecisionIds, ['trained-1']);
  assert.equal(evaluation.decisions.length, 1);
  const [decision] = evaluation.decisions;
  assert.equal(decision.verdict, 'improved');
  assert.deepEqual(decision.baselineRealisedRisk, ['operator_override']);
});

test('the ledger cannot change a packing', () => {
  const revisions = chain();
  const { request } = revisions[revisions.length - 1];
  const before = pack(request);
  recordRevision(new OutcomeLedger(), revisions[1], 'order-1', 500);
  assert.deepEqual(withoutDurations(pack(request)), withoutDurations(before));
});
