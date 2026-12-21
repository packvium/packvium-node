/**
 * Proposing a change, and the single route from a proposal to a published one, ported from
 * packvium-python/tests/test_recommendations.py.
 *
 * A proposal is built from a paired comparison, so an order only one arm could pack
 * contributes to neither mean. And a `Recommendation` is never itself a mutation: it is handed
 * nothing it could write to, and the only path to a published version is an explicit approval.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { CommerceInputError, commerce } from '@packvium/engine';
import {
  ApprovalRecord, ExpectedDelta, MismatchedOrderCorpusError, Recommendation, RecommendationError, approve,
  approveCatalog, approvePolicy, proposeRecommendation,
} from '@packvium/engine/recommendations.js';
import { OrderRunResult, ScenarioResult, ScenarioVersionPin } from '@packvium/engine/simulation.js';

const PIN = new ScenarioVersionPin({ catalogVersion: 1 });
const CONSTRAINTS = ['no placement the validator rejects'];
const ROLLBACK = 'republish catalog version 1';

function scenario(name, table) {
  const runs = Object.entries(table).map(([orderId, measured]) => (measured === null
    ? new OrderRunResult({ orderId, succeeded: false, failureReason: 'no carton fits' })
    : new OrderRunResult({ orderId, succeeded: true, metrics: { cost: measured[0], utilisation: measured[1] } })));
  return new ScenarioResult({ scenarioId: name, versionPin: PIN, orderIds: Object.keys(table), runs });
}

const single = (name, metrics) => new ScenarioResult({
  scenarioId: name, versionPin: PIN, orderIds: ['a'], runs: [new OrderRunResult({ orderId: 'a', succeeded: true, metrics })],
});

const propose = (baseline, treatment, overrides = {}) => proposeRecommendation('rec-1', 'cheaper cartons', baseline, treatment, {
  constraints: CONSTRAINTS, rollbackPlan: ROLLBACK, minimumCohortSize: 1, minimumConfidence: 0, ...overrides,
});

test('the deltas are the means of the paired orders', () => {
  const proposal = propose(scenario('b', { a: [10, 0.6], b: [20, 0.8] }), scenario('t', { a: [8, 0.7], b: [16, 0.9] }));
  assert.notEqual(proposal, null);
  const deltas = Object.fromEntries(proposal.expectedDeltas.map((d) => [d.metric, [d.baselineMean, d.treatmentMean]]));
  assert.deepEqual(deltas.cost, [15, 12]);
  // (0.6 + 0.8) / 2 and (0.7 + 0.9) / 2, summed left to right as the reference does.
  assert.deepEqual(deltas.utilisation, [0.7, 0.8]);
});

test('deltas are sorted by metric name', () => {
  const proposal = propose(scenario('b', { a: [10, 0.6] }), scenario('t', { a: [8, 0.7] }));
  assert.deepEqual(proposal.expectedDeltas.map((d) => d.metric), ['cost', 'utilisation']);
});

test('deltas are sorted by code point, not by UTF-16 unit', () => {
  const proposal = propose(single('b', { '🚀': 1, 'Ａ': 2 }), single('t', { '🚀': 1, 'Ａ': 2 }));
  assert.deepEqual(proposal.expectedDeltas.map((d) => d.metric), ['Ａ', '🚀']);
});

test('an order only one arm packed is excluded from both means', () => {
  const proposal = propose(scenario('b', { a: [10, 0.6], b: [100, 0.1] }), scenario('t', { a: [8, 0.7], b: null }));
  assert.deepEqual(proposal.supportingOrderIds, ['a']);
  assert.equal(proposal.expectedDeltas.find((d) => d.metric === 'cost').baselineMean, 10);
});

test('confidence is the paired share of the whole corpus', () => {
  const proposal = propose(
    scenario('b', { a: [10, 0.6], b: [10, 0.6], c: [10, 0.6], d: [10, 0.6] }),
    scenario('t', { a: [8, 0.7], b: [8, 0.7], c: [8, 0.7], d: null }),
  );
  assert.equal(proposal.confidence, 0.75);
});

test('only metrics both arms reported become deltas', () => {
  const proposal = propose(single('b', { cost: 10, weight: 5 }), single('t', { cost: 8, volume: 3 }));
  assert.deepEqual(proposal.expectedDeltas.map((d) => d.metric), ['cost']);
});

test('a cohort below the floor produces nothing', () => {
  assert.equal(propose(scenario('b', { a: [10, 0.6] }), scenario('t', { a: [8, 0.7] }), { minimumCohortSize: 2 }), null);
});

test('a confidence below the floor produces nothing', () => {
  assert.equal(propose(scenario('b', { a: [10, 0.6], b: [10, 0.6] }), scenario('t', { a: [8, 0.7], b: null }),
    { minimumConfidence: 0.9 }), null);
});

test('arms that share no metric produce nothing', () => {
  assert.equal(propose(single('b', { cost: 10 }), single('t', { utilisation: 0.9 })), null);
});

test('two different corpora are refused', () => {
  assert.throws(() => propose(scenario('b', { a: [10, 0.6] }), scenario('t', { z: [8, 0.7] })), MismatchedOrderCorpusError);
});

const recommendation = () => new Recommendation({
  recommendationId: 'rec-1', proposal: 'cheaper cartons', supportingOrderIds: ['a'],
  expectedDeltas: [new ExpectedDelta({ metric: 'cost', baselineMean: 10, treatmentMean: 8 })],
  confidence: 1, constraints: CONSTRAINTS, rollbackPlan: ROLLBACK,
});

test('approve calls the injected publisher exactly once', () => {
  const calls = [];
  const record = approve(recommendation(), { at: 1000, publish: () => { calls.push(1); return 7; } });
  assert.deepEqual(calls, [1]);
  assert.deepEqual(record, new ApprovalRecord({ recommendationId: 'rec-1', approvedAt: 1000, publishedVersion: 7 }));
});

test('a catalog approval publishes through the commerce document', () => {
  const { record, document } = approveCatalog(recommendation(), {}, {
    catalogId: 'cartons', snapshot: {}, approvedAt: 1000, effectiveAt: 2000,
  });
  assert.equal(record.publishedVersion, 1);
  assert.equal(record.recommendationId, 'rec-1');
  // The published document is one `commerce` itself reads, with the approval as its note.
  assert.equal(document.catalogs[0].versions[0].note, 'approved recommendation rec-1');
  const info = commerce.catalogVersionInfo(document, { catalog_id: 'cartons', as_of: 2000, resolved_at: 2000 });
  assert.deepEqual([info.status, info.catalog.version, info.catalog.published_at], ['ok', 1, 1000]);
});

test('a second catalog approval appends a new version', () => {
  const empty = {};
  const first = approveCatalog(recommendation(), empty, { catalogId: 'cartons', snapshot: {}, approvedAt: 1000, effectiveAt: 2000 });
  const second = approveCatalog(recommendation(), first.document, {
    catalogId: 'cartons', snapshot: {}, approvedAt: 3000, effectiveAt: 4000,
  });
  assert.deepEqual([first.record.publishedVersion, second.record.publishedVersion], [1, 2]);
  // Append-only, and the document handed in is never edited.
  assert.deepEqual(empty, {});
  assert.equal(first.document.catalogs[0].versions.length, 1);
  assert.equal(second.document.catalogs[0].versions.length, 2);
});

test('a catalog approval leaves other catalogs untouched', () => {
  const { document } = approveCatalog(recommendation(), {}, { catalogId: 'pallets', snapshot: {}, approvedAt: 1, effectiveAt: 1 });
  const next = approveCatalog(recommendation(), document, { catalogId: 'cartons', snapshot: {}, approvedAt: 2, effectiveAt: 2 });
  assert.deepEqual(next.document.catalogs.map((entry) => [entry.catalog_id, entry.versions.length]), [['pallets', 1], ['cartons', 1]]);
  assert.equal(next.document.catalogs[0], document.catalogs[0]);
});

test('an approval reads the whole document, so an invalid earlier version is refused', () => {
  // Every other engine reads the document before approving into it; reading only the appended
  // version let this one through.
  const document = { catalogs: [{ catalog_id: 'cartons', versions: [{ effective_at: 1, published_at: 1, snapshot: { cartons: [{ id: 'box' }] } }] }] };
  assert.throws(() => approveCatalog(recommendation(), document, {
    catalogId: 'pallets', snapshot: {}, approvedAt: 2, effectiveAt: 2,
  }), CommerceInputError);
  const rules = { policy_rules: [{ rule_id: 'old', versions: [{ scope: 'nowhere', action: 'reject', predicates: [], priority: 0, effective_at: 1 }] }] };
  assert.throws(() => approvePolicy(recommendation(), rules, {
    ruleId: 'new', scope: 'carrier', action: 'reject', predicates: [], priority: 0, approvedAt: 2, effectiveAt: 2,
  }), CommerceInputError);
});

test('an approval that would publish an invalid version publishes nothing', () => {
  assert.throws(() => approveCatalog(recommendation(), {}, {
    catalogId: 'cartons', snapshot: { cartons: [{ id: 'box' }] }, approvedAt: 1, effectiveAt: 1,
  }), CommerceInputError);
  assert.throws(() => approveCatalog(recommendation(), { catalogs: 'nope' }, {
    catalogId: 'cartons', snapshot: {}, approvedAt: 1, effectiveAt: 1,
  }), { name: 'CommerceInputError' });
});

test('a policy approval publishes a versioned rule', () => {
  const change = {
    ruleId: 'no-hazmat-air', scope: 'hazmat', action: 'reject',
    predicates: [{ scope: 'hazmat', field: 'class', operator: 'equals', value: '1.4' }],
    priority: 10, approvedAt: 1000, effectiveAt: 2000,
  };
  const { record, document } = approvePolicy(recommendation(), {}, change);
  assert.equal(record.publishedVersion, 1);
  assert.equal(record.recommendationId, 'rec-1');
  assert.equal(document.policy_rules[0].versions[0].reason, 'approved recommendation rec-1');
  assert.equal(approvePolicy(recommendation(), document, change).record.publishedVersion, 2);
});

test('a negative approval time publishes nothing', () => {
  // A registry append cannot be taken back, so the time is checked before the publisher runs.
  const calls = [];
  const refused = { name: 'RangeError', message: 'approved_at cannot be negative' };
  assert.throws(() => approve(recommendation(), { at: -1, publish: () => { calls.push(1); return 7; } }), refused);
  assert.deepEqual(calls, []);
  assert.throws(() => approveCatalog(recommendation(), {}, {
    catalogId: 'cartons', snapshot: {}, approvedAt: -1, effectiveAt: 2000,
  }), refused);
  assert.throws(() => approvePolicy(recommendation(), {}, {
    ruleId: 'no-hazmat-air', scope: 'hazmat', action: 'reject', predicates: [], priority: 10,
    approvedAt: -1, effectiveAt: 2000,
  }), refused);
});

test('a proposal is handed no registry of its own', () => {
  // Structural, not a convention: the proposal path takes two scenarios and its terms, nothing
  // it could publish through, so it cannot reach a mutation even by mistake.
  const source = proposeRecommendation.toString();
  const parameters = source.slice(source.indexOf('(') + 1, source.indexOf(')'));
  assert.deepEqual(parameters.split(',').map((name) => name.trim()),
    ['recommendationId', 'proposal', 'baseline', 'treatment', 'options']);
  assert.doesNotMatch(source, /registry|publish|document/i);
});

test('a recommendation cannot exist without its terms: none has a default', () => {
  const [baseline, treatment] = [scenario('b', { a: [10, 0.6] }), scenario('t', { a: [8, 0.7] })];
  for (const missing of ['constraints', 'rollbackPlan', 'minimumCohortSize', 'minimumConfidence']) {
    assert.throws(() => propose(baseline, treatment, { [missing]: undefined }),
      { name: 'TypeError', message: `proposeRecommendation() missing required option '${missing}'` });
  }
  assert.throws(() => proposeRecommendation('rec-1', 'p', baseline, treatment), TypeError);
});

test('every approval route requires its options', () => {
  assert.throws(() => approve(recommendation(), { at: 1 }), { message: "approve() missing required option 'publish'" });
  assert.throws(() => approveCatalog(recommendation(), {}, { catalogId: 'c' }), TypeError);
  assert.throws(() => approvePolicy(recommendation(), {}, {}), TypeError);
});

test('delta is treatment minus baseline', () => {
  const cheaper = new ExpectedDelta({ metric: 'cost', baselineMean: 10, treatmentMean: 8 });
  const denser = new ExpectedDelta({ metric: 'utilisation', baselineMean: 0.7, treatmentMean: 0.9 });
  assert.equal(cheaper.delta, -2);
  assert.ok(Math.abs(denser.delta - 0.2) < 1e-12);
});

test('a recommendation must report at least one delta', () => {
  assert.throws(() => new Recommendation({
    recommendationId: 'rec-1', proposal: 'p', supportingOrderIds: ['a'], expectedDeltas: [], confidence: 1,
    constraints: CONSTRAINTS, rollbackPlan: ROLLBACK,
  }), { message: 'a recommendation must report at least one expected delta' });
});

test('the recommendation error base is exported', () => {
  assert.equal(new RecommendationError('x').name, 'RecommendationError');
});
