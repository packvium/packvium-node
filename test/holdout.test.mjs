/**
 * Replaying a recommendation against history it has not seen, ported from
 * packvium-python/tests/test_holdout.py.
 *
 * A packing the injected validator rejects is that arm's failure at any cost -- its metrics
 * never reach the comparison. And a recommendation may not be scored on the evidence that
 * produced it, which is refused rather than warned about.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  HoldoutError, IMPROVED, OrderEvaluationArtifact, REGRESSED, SupportingEvidenceInHoldoutError, TRADED_OFF, UNPACKABLE,
  ValidationVerdict, evaluateOnHistory,
} from '@packvium/engine/holdout.js';
import { OutcomeEvent, OutcomeEventType, OutcomeLedger } from '@packvium/engine/outcomes.js';
import { ExpectedDelta, Recommendation } from '@packvium/engine/recommendations.js';
import { OrderRunResult, ScenarioVersionPin } from '@packvium/engine/simulation.js';

const BASELINE_PIN = new ScenarioVersionPin({ catalogVersion: 1 });
const TREATMENT_PIN = new ScenarioVersionPin({ catalogVersion: 2 });
const DIRECTIONS = { cost: false, utilisation: true };

const recommendation = (supporting = ['trained-1']) => new Recommendation({
  recommendationId: 'rec-1', proposal: 'cheaper cartons', supportingOrderIds: supporting,
  expectedDeltas: [new ExpectedDelta({ metric: 'cost', baselineMean: 10, treatmentMean: 8 })],
  confidence: 1, constraints: ['no rejected placement'], rollbackPlan: 'republish version 1',
});

/** `events` are `[decisionId, recordedAt]` shipments, with an optional event type third. */
function ledgerWith(...events) {
  const ledger = new OutcomeLedger();
  events.forEach(([decisionId, recordedAt, kind = OutcomeEventType.ACTUAL_CARTON], index) => {
    const payload = kind === OutcomeEventType.ACTUAL_CARTON
      ? { carton_id: 'box-a', catalog_version: 1 }
      : { reason_code: 'crushed_corner', severity: 'minor' };
    ledger.record(new OutcomeEvent({ eventId: `e${index + 1}`, decisionId, eventType: kind, payload, recordedAt }));
  });
  return ledger;
}

/** An evaluator over `{decisionId: {arm: [cost, utilisation]}}`; `invalid` names `decisionId arm` pairs to reject. */
function replay(table, invalid = []) {
  const evaluator = (decisionId, pin) => {
    const arm = pin.equals(BASELINE_PIN) ? 'baseline' : 'treatment';
    const [cost, utilisation] = table[decisionId][arm];
    const run = new OrderRunResult({ orderId: decisionId, succeeded: true, metrics: { cost, utilisation } });
    return new OrderEvaluationArtifact({ run, request: { decisionId }, result: { arm } });
  };
  const validator = (request, result) => (invalid.includes(`${request.decisionId} ${result.arm}`)
    ? new ValidationVerdict({ valid: false, codes: ['unsupported_item'] })
    : new ValidationVerdict({ valid: true }));
  return { evaluator, validator };
}

function evaluate(table, { ledger, invalid = [], decisionIds, splitAt = 500, rec = recommendation() }) {
  return evaluateOnHistory(rec, ledger, {
    decisionIds, baselinePin: BASELINE_PIN, treatmentPin: TREATMENT_PIN, ...replay(table, invalid),
    higherIsBetter: DIRECTIONS, splitAt,
  });
}

const TWO = {
  'trained-1': { baseline: [10, 0.7], treatment: [8, 0.8] },
  'held-1': { baseline: [10, 0.7], treatment: [8, 0.8] },
};

test('decisions recorded before the split are training', () => {
  const result = evaluate(TWO, { ledger: ledgerWith(['trained-1', 100], ['held-1', 900]), decisionIds: ['trained-1', 'held-1'] });
  assert.deepEqual(result.trainingDecisionIds, ['trained-1']);
  assert.deepEqual(result.holdoutDecisionIds, ['held-1']);
});

test('only held-out decisions are scored', () => {
  const result = evaluate(TWO, { ledger: ledgerWith(['trained-1', 100], ['held-1', 900]), decisionIds: ['trained-1', 'held-1'] });
  assert.deepEqual(result.decisions.map((decision) => decision.decisionId), ['held-1']);
});

test('the split uses the earliest event for a decision', () => {
  const ledger = ledgerWith(['held-1', 900, OutcomeEventType.DAMAGE], ['held-1', 100]);
  const result = evaluate({ 'held-1': TWO['held-1'] }, { ledger, decisionIds: ['held-1'], rec: recommendation(['other']) });
  assert.deepEqual(result.trainingDecisionIds, ['held-1']);
  assert.deepEqual(result.decisions, []);
});

test('a split instant past 2^53 - 1 is a BigInt and splits exactly', () => {
  const ledger = ledgerWith(['held-1', 2n ** 60n]);
  const result = evaluate({ 'held-1': TWO['held-1'] }, { ledger, decisionIds: ['held-1'], splitAt: 2n ** 60n, rec: recommendation(['other']) });
  assert.deepEqual(result.holdoutDecisionIds, ['held-1']);
  assert.equal(result.splitAt, 2n ** 60n);
});

test('a decision with no recorded events is refused', () => {
  assert.throws(() => evaluate({}, { ledger: new OutcomeLedger(), decisionIds: ['never-shipped'] }), {
    name: 'RangeError', message: "decision 'never-shipped' has no recorded events, so it cannot be split by time",
  });
});

test('a negative split is refused', () => {
  assert.throws(() => evaluate({}, { ledger: ledgerWith(['held-1', 900]), decisionIds: ['held-1'], splitAt: -1 }),
    { message: 'split_at cannot be negative' });
});

test('an empty decision list is refused', () => {
  assert.throws(() => evaluate({}, { ledger: new OutcomeLedger(), decisionIds: [] }), { message: 'at least one decision id is required' });
});

test('a cited decision in the holdout is refused by name', () => {
  assert.throws(() => evaluate({ 'trained-1': TWO['trained-1'] }, { ledger: ledgerWith(['trained-1', 900]), decisionIds: ['trained-1'] }), {
    name: 'SupportingEvidenceInHoldoutError',
    message: "recommendation 'rec-1' cites held-out decision(s) ['trained-1']; it may not be scored on its own evidence",
  });
});

test('every cited held-out decision is named once, by code point', () => {
  const ledger = ledgerWith(['🚀', 900], ['Ａ', 910]);
  assert.throws(() => evaluate({}, { ledger, decisionIds: ['🚀', 'Ａ', '🚀'], rec: recommendation(['🚀', 'Ａ', '🚀']) }),
    { message: "recommendation 'rec-1' cites held-out decision(s) ['Ａ', '🚀']; it may not be scored on its own evidence" });
});

test('the same decision on the training side is fine', () => {
  const result = evaluate({ 'trained-1': TWO['trained-1'] }, { ledger: ledgerWith(['trained-1', 100]), decisionIds: ['trained-1'] });
  assert.deepEqual(result.trainingDecisionIds, ['trained-1']);
});

test('the refusal is a holdout error', () => {
  assert.ok(new SupportingEvidenceInHoldoutError('x') instanceof HoldoutError);
});

const verdict = (baseline, treatment, invalid = []) => evaluate({ 'held-1': { baseline, treatment } }, {
  ledger: ledgerWith(['held-1', 900]), invalid, decisionIds: ['held-1'],
}).decisions[0];

test('better on every axis is an improvement', () => {
  assert.equal(verdict([10, 0.7], [8, 0.9]).verdict, IMPROVED);
});

test('worse on every axis is a regression', () => {
  assert.equal(verdict([8, 0.9], [10, 0.7]).verdict, REGRESSED);
});

test('cheaper but sparser is a trade-off rather than a win', () => {
  assert.equal(verdict([10, 0.9], [8, 0.7]).verdict, TRADED_OFF);
});

test('identical metrics are a trade-off rather than a win', () => {
  assert.equal(verdict([10, 0.8], [10, 0.8]).verdict, TRADED_OFF);
});

test('a rejected treatment is a regression however cheap it was', () => {
  const outcome = verdict([16, 0.6], [10, 0.9], ['held-1 treatment']);
  assert.equal(outcome.verdict, REGRESSED);
  assert.equal(outcome.treatmentValid, false);
  assert.deepEqual(outcome.treatmentCodes, ['unsupported_item']);
});

test('a rejected baseline leaves a valid treatment an improvement', () => {
  const outcome = verdict([8, 0.9], [10, 0.7], ['held-1 baseline']);
  assert.equal(outcome.verdict, IMPROVED);
  assert.equal(outcome.baselineValid, false);
});

test('both arms rejected is unpackable rather than a tie', () => {
  assert.equal(verdict([10, 0.7], [8, 0.9], ['held-1 baseline', 'held-1 treatment']).verdict, UNPACKABLE);
});

test('recorded damage is attached to the baseline', () => {
  const ledger = ledgerWith(['held-1', 900], ['held-1', 950, OutcomeEventType.DAMAGE]);
  const result = evaluate({ 'held-1': { baseline: [10, 0.7], treatment: [8, 0.9] } }, { ledger, decisionIds: ['held-1'] });
  assert.deepEqual(result.decisions[0].baselineRealisedRisk, ['damage']);
});

test('a clean history carries no realised risk', () => {
  const result = evaluate({ 'held-1': { baseline: [10, 0.7], treatment: [8, 0.9] } }, {
    ledger: ledgerWith(['held-1', 900]), decisionIds: ['held-1'],
  });
  assert.deepEqual(result.decisions[0].baselineRealisedRisk, []);
});

test('each verdict is counted once', () => {
  const table = {
    up: { baseline: [10, 0.7], treatment: [8, 0.9] },
    down: { baseline: [8, 0.9], treatment: [10, 0.7] },
    sideways: { baseline: [10, 0.9], treatment: [8, 0.7] },
  };
  const result = evaluate(table, { ledger: ledgerWith(['up', 900], ['down', 910], ['sideways', 920]), decisionIds: ['up', 'down', 'sideways'] });
  assert.deepEqual([result.improved, result.regressed, result.tradedOff, result.unpackable], [1, 1, 1, 0]);
});

test('the evaluation records both pins it compared', () => {
  const result = evaluate({ 'held-1': { baseline: [10, 0.7], treatment: [8, 0.9] } }, {
    ledger: ledgerWith(['held-1', 900]), decisionIds: ['held-1'],
  });
  assert.equal(result.baselinePin, BASELINE_PIN);
  assert.equal(result.treatmentPin, TREATMENT_PIN);
  assert.equal(result.splitAt, 500);
});

const run = () => new OrderRunResult({ orderId: 'd1', succeeded: true, metrics: { cost: 1 } });

test('a complete artifact is accepted', () => {
  const artifact = new OrderEvaluationArtifact({ run: run(), request: { a: 1 }, result: { b: 2 } });
  assert.equal(artifact.run.orderId, 'd1');
});

for (const missing of ['request', 'result']) {
  for (const absent of [null, undefined]) {
    test(`an artifact without its ${missing} (${absent}) is refused`, () => {
      const fields = { run: run(), request: { a: 1 }, result: { b: 2 }, [missing]: absent };
      assert.throws(() => new OrderEvaluationArtifact(fields), {
        name: 'RangeError',
        message: 'a holdout artifact must carry the request/result pair the validator reads; '
          + 'a run summary alone cannot be independently validated',
      });
    });
  }
}
