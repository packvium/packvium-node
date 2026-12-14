/**
 * Prove a carton change is better before you publish it.
 *
 * Run it:
 *
 *     node examples/intelligence.mjs
 *
 * Every other example asks the engine to pack one shipment. This one asks a different
 * question, the one that comes up when you already pack well and want to change something:
 * *is the new carton set actually an improvement, and how would I know?*
 *
 * Four functions answer it, and none of them returns a single blended number. A score that
 * folds cost and utilisation together can name a "winner" that is worse on the axis you
 * actually care about, so what you get back is a per-order Pareto report: which orders
 * improved, which regressed, and which genuinely traded one axis for another.
 *
 * Nothing here reads the clock or the network. The scenarios are pinned to catalog versions
 * you supply, so the same comparison replays to the same answer next year.
 */

import assert from 'node:assert/strict';

import {
  OrderEvaluationArtifact, SupportingEvidenceInHoldoutError, ValidationVerdict, evaluateOnHistory,
} from '../holdout.js';
import { OutcomeEvent, OutcomeEventType, OutcomeLedger } from '../outcomes.js';
import { proposeRecommendation } from '../recommendations.js';
import { OrderRunResult, ScenarioVersionPin, compareScenarios, runScenario } from '../simulation.js';

// ----------------------------------------------------------------------------------------
// Two carton sets over the same five orders. You would measure these by packing each order
// twice; they are written out here so the example has nothing to hide.
//
// `cost_minor` is in cents and lower is better. `utilisation` is filled volume over
// container volume and higher is better. Order 5 is the interesting one: the proposed
// cartons cannot pack it at all.
// ----------------------------------------------------------------------------------------
const MEASURED = {
  'order-1': { baseline: [1240, 0.71], treatment: [1120, 0.76] },
  'order-2': { baseline: [980, 0.68], treatment: [910, 0.72] },
  'order-3': { baseline: [1500, 0.80], treatment: [1600, 0.83] },
  'order-4': { baseline: [2100, 0.64], treatment: [1890, 0.69] },
  'order-5': { baseline: [1350, 0.70], treatment: null },
};
const ORDER_IDS = Object.keys(MEASURED);

// Both directions are stated explicitly. There is no default, because guessing that runtime
// or cost is "higher is better" would silently invert the whole report.
const HIGHER_IS_BETTER = { cost_minor: false, utilisation: true };

// A pin is what makes a comparison replayable: it names the catalog version each arm was run
// against rather than whatever is current when you happen to run it.
const BASELINE_PIN = new ScenarioVersionPin({ catalogVersion: 1 });
const TREATMENT_PIN = new ScenarioVersionPin({ catalogVersion: 2 });

const RULE = '='.repeat(78);
const heading = (title) => console.log(`${RULE}\n${title}\n${RULE}\n`);

/**
 * An evaluator for one arm. In your code this packs the order with `pack` from the package;
 * here it replays the measurements above so the example teaches the comparison, not packing.
 */
function arm(name) {
  return (orderId) => {
    const measured = MEASURED[orderId][name];
    if (measured === null) {
      return new OrderRunResult({
        orderId, succeeded: false, failureReason: 'no carton in the proposed set fits this order',
      });
    }
    const [cost, utilisation] = measured;
    return new OrderRunResult({ orderId, succeeded: true, metrics: { cost_minor: cost, utilisation } });
  };
}

heading('1. Two scenarios, compared order by order');

const baseline = runScenario('current-cartons', BASELINE_PIN, ORDER_IDS, arm('baseline'));
const treatment = runScenario('proposed-cartons', TREATMENT_PIN, ORDER_IDS, arm('treatment'));

for (const report of compareScenarios(baseline, treatment, HIGHER_IS_BETTER)) {
  if (report.winner !== null) {
    console.log(`  ${report.profile}: ${report.winner}`);
  } else {
    console.log(`  ${report.profile}: no winner — ${report.paretoOptimal.join(' and ')} are both Pareto-optimal`);
  }
}

console.log();
console.log('  order-3 has no winner because the trade-off is real: the proposed cartons cost');
console.log('  more and pack denser. A blended score would have picked one and hidden that.');
console.log();
console.log('  order-5 names `baseline` as winner for a duller reason — the proposed cartons');
console.log('  produced no answer there, so there was only one candidate to be optimal. That');
console.log('  is not a baseline win, and the next step is careful not to count it as one.');
console.log();

heading('2. A proposal, or an explicit refusal to make one');

// The paired cohort is four orders out of five, so confidence is 0.8. Ask for more than the
// evidence supports and you get `null` rather than a proposal with a caveat attached.
const proposalTerms = {
  constraints: ['no placement the validator would reject'],
  rollbackPlan: 'republish catalog version 1',
  minimumCohortSize: 4,
};
const strict = proposeRecommendation(
  'rec-cartons-2024', 'adopt the proposed carton set', baseline, treatment,
  { ...proposalTerms, minimumConfidence: 0.9 },
);
console.log(`  minimum_confidence=0.9 -> ${strict}`);
console.log('  Four of five orders are comparable, so confidence is 0.80 and the bar is not');
console.log('  met. `null` is the whole answer: there is no low-confidence proposal to weigh.');
console.log();

const recommendation = proposeRecommendation(
  'rec-cartons-2024', 'adopt the proposed carton set', baseline, treatment,
  { ...proposalTerms, minimumConfidence: 0.75 },
);
assert.ok(recommendation !== null);
console.log(`  minimum_confidence=0.75 -> ${recommendation.recommendationId}`);
console.log(`  supported by: ${recommendation.supportingOrderIds.join(', ')}`);
console.log(`  confidence:   ${recommendation.confidence.toFixed(2)}`);
for (const delta of recommendation.expectedDeltas) {
  const [before, after] = [delta.baselineMean, delta.treatmentMean].map((value) => value.toFixed(3).padStart(8));
  console.log(`    ${delta.metric.padEnd(12)} ${before} -> ${after}`);
}
console.log();
console.log('  order-5 is absent from the supporting orders. A delta is a paired comparison,');
console.log('  so an order only one arm could pack contributes to neither mean.');
console.log();

heading('3. Replay against history the proposal has never seen');

// The ledger is append-only and records what actually happened to a shipment. Its timestamps
// are what a holdout split is made of.
//
// Each event type accepts a closed set of fields and nothing else -- `damage` takes a reason
// and a severity, not a carton id. A ledger that accepted arbitrary payloads would be a log;
// the point of this one is that a replay can rely on what it finds there.
const SHIPPED = OutcomeEventType.ACTUAL_CARTON;
const ledger = new OutcomeLedger();
const HISTORY = [
  ['order-1', SHIPPED, 100, { carton_id: 'box-a', catalog_version: 1 }],
  ['order-2', SHIPPED, 120, { carton_id: 'box-a', catalog_version: 1 }],
  ['shipment-101', SHIPPED, 900, { carton_id: 'box-b', catalog_version: 1 }],
  ['shipment-102', SHIPPED, 910, { carton_id: 'box-a', catalog_version: 1 }],
  ['shipment-103', SHIPPED, 920, { carton_id: 'box-c', catalog_version: 1 }],
  ['shipment-104', SHIPPED, 930, { carton_id: 'box-b', catalog_version: 1 }],
  // A real bad outcome under the carton that actually shipped. It is reported against the
  // baseline and never credited to the treatment, because it happened.
  ['shipment-104', OutcomeEventType.DAMAGE, 940, { reason_code: 'crushed_corner', severity: 'minor' }],
];
HISTORY.forEach(([decisionId, eventType, recordedAt, payload], index) => {
  ledger.record(new OutcomeEvent({ eventId: `e${index + 1}`, decisionId, eventType, payload, recordedAt }));
});

const REPLAY = {
  'shipment-101': { baseline: [1400, 0.66], treatment: [1210, 0.73] },
  'shipment-102': { baseline: [1150, 0.74], treatment: [1180, 0.77] },
  // Cheaper under the proposed cartons -- and unstackable, which the validator catches.
  'shipment-103': { baseline: [1600, 0.62], treatment: [1050, 0.81] },
  'shipment-104': { baseline: [990, 0.69], treatment: [940, 0.71] },
};
const INVALID = new Map([['shipment-103 treatment', ['unsupported_item']]]);

/** Re-pack one historical decision under whichever carton set the pin names. */
function replay(decisionId, versionPin) {
  const name = versionPin.equals(BASELINE_PIN) ? 'baseline' : 'treatment';
  const [cost, utilisation] = REPLAY[decisionId][name];
  const run = new OrderRunResult({
    orderId: decisionId, succeeded: true, metrics: { cost_minor: cost, utilisation },
  });
  // The request/result pair is what the validator is handed. It deliberately carries no
  // score, so nothing it decides can be influenced by how good the packing looked.
  return new OrderEvaluationArtifact({ run, request: { decisionId }, result: { arm: name } });
}

/** Your own independent check, run over the packing rather than over its score. */
function validator(request, result) {
  const codes = INVALID.get(`${request.decisionId} ${result.arm}`) ?? [];
  return new ValidationVerdict({ valid: codes.length === 0, codes });
}

const replayTerms = {
  baselinePin: BASELINE_PIN, treatmentPin: TREATMENT_PIN, evaluator: replay, validator, higherIsBetter: HIGHER_IS_BETTER,
};
const evaluation = evaluateOnHistory(recommendation, ledger, {
  ...replayTerms,
  decisionIds: ['order-1', 'order-2', 'shipment-101', 'shipment-102', 'shipment-103', 'shipment-104'],
  splitAt: 500,
});

console.log('  split_at=500 — required, with no default, because how much history is enough');
console.log('  is a claim about your business that this library cannot make for you.');
console.log();
console.log(`  training: ${evaluation.trainingDecisionIds.join(', ')}`);
console.log(`  held out: ${evaluation.holdoutDecisionIds.join(', ')}`);
console.log();
for (const decision of evaluation.decisions) {
  let note = '';
  if (decision.treatmentCodes.length > 0) {
    note = `  (treatment rejected: ${decision.treatmentCodes.join(', ')})`;
  } else if (decision.baselineRealisedRisk.length > 0) {
    note = `  (baseline actually suffered: ${decision.baselineRealisedRisk.join(', ')})`;
  }
  console.log(`    ${decision.decisionId.padEnd(14)} ${decision.verdict}${note}`);
}
console.log();
console.log(`  improved ${evaluation.improved}, regressed ${evaluation.regressed}, `
  + `traded off ${evaluation.tradedOff}, unpackable ${evaluation.unpackable}`);
console.log();
console.log("  shipment-104's note is negative evidence about the baseline, not a reason the");
console.log('  treatment won. Damage, returns, repacks and operator overrides happened under');
console.log('  the carton that actually shipped, so they are reported against that arm and');
console.log('  never credited to the one that was never tried.');
console.log();
console.log('  shipment-103 is the one to read twice. The proposed cartons packed it for 1050');
console.log('  against 1600 and denser besides — and the independent validator rejected the');
console.log('  placement, so it counts as a regression. There is no cost at which a packing');
console.log('  your validator refuses becomes an improvement; the metrics are discarded, not');
console.log('  discounted.');
console.log();

heading('4. A proposal cannot be scored on its own evidence');

// Move the split earlier and order-1 -- which the recommendation cites -- lands in the
// held-out set. That is marking your own homework, so it is refused rather than reported.
try {
  evaluateOnHistory(recommendation, ledger, { ...replayTerms, decisionIds: ['order-1', 'shipment-101'], splitAt: 50 });
} catch (refusal) {
  assert.ok(refusal instanceof SupportingEvidenceInHoldoutError);
  console.log(`  refused: ${refusal.message}`);
}
console.log();
console.log('  The refusal is the feature. A holdout score is worth exactly as much as the');
console.log('  separation between the evidence that produced the proposal and the evidence');
console.log('  that tests it, and nothing else in the call can enforce that separation.');
