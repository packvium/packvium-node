/**
 * The append-only outcome ledger, ported from packvium-python/tests/test_outcomes.py.
 *
 * The distinction worth reading twice is `viewAsOf` against `currentView`. Both fold the same
 * immutable events; only one of them is safe to reconstruct a past belief with.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DuplicateEventMismatchError, OutcomeError, OutcomeEvent, OutcomeEventNotFoundError, OutcomeEventType, OutcomeLedger,
} from '@packvium/engine/outcomes.js';

import { oneBoxScore } from './one-box-score.mjs';

const SHIPPED = OutcomeEventType.ACTUAL_CARTON;
const DAMAGE = OutcomeEventType.DAMAGE;

const shipped = (eventId, decisionId, recordedAt, { carton = 'box-a', ...extra } = {}) => new OutcomeEvent({
  eventId, decisionId, eventType: SHIPPED, payload: { carton_id: carton, catalog_version: 1 }, recordedAt, ...extra,
});

const ids = (events) => events.map((event) => event.eventId);

test('a recorded event comes back for its decision', () => {
  const ledger = new OutcomeLedger();
  ledger.record(shipped('e1', 'd1', 100));
  assert.deepEqual(ids(ledger.eventsForDecision('d1')), ['e1']);
});

test('an unknown decision has an empty history rather than throwing', () => {
  assert.deepEqual(new OutcomeLedger().eventsForDecision('never-shipped'), []);
});

test('recording the identical event twice is a no-op', () => {
  const ledger = new OutcomeLedger();
  const first = ledger.record(shipped('e1', 'd1', 100));
  const again = ledger.record(shipped('e1', 'd1', 100));
  assert.equal(again, first);
  assert.equal(ledger.eventsForDecision('d1').length, 1);
});

test('an identical duplicate compares payloads by content, key order aside', () => {
  const ledger = new OutcomeLedger();
  const first = ledger.record(shipped('e1', 'd1', 100));
  const reordered = new OutcomeEvent({
    eventId: 'e1', decisionId: 'd1', eventType: SHIPPED, payload: { catalog_version: 1, carton_id: 'box-a' }, recordedAt: 100n,
  });
  assert.equal(ledger.record(reordered), first);
});

test('reusing an event id for different content is refused', () => {
  const ledger = new OutcomeLedger();
  ledger.record(shipped('e1', 'd1', 100, { carton: 'box-a' }));
  assert.throws(() => ledger.record(shipped('e1', 'd1', 100, { carton: 'box-b' })),
    { name: 'DuplicateEventMismatchError', message: "event id 'e1' was already recorded with different content" });
  for (const different of [shipped('e1', 'd2', 100), shipped('e1', 'd1', 101)]) {
    assert.throws(() => ledger.record(different), DuplicateEventMismatchError);
  }
});

test('events come back in recorded order', () => {
  const ledger = new OutcomeLedger();
  [300, 100, 200].forEach((at, index) => ledger.record(shipped(`e${index + 1}`, 'd1', at)));
  assert.deepEqual(ids(ledger.eventsForDecision('d1')), ['e1', 'e2', 'e3']);
});

test('decisions are kept apart', () => {
  const ledger = new OutcomeLedger();
  ledger.record(shipped('e1', 'd1', 100));
  ledger.record(shipped('e2', 'd2', 100));
  assert.deepEqual(ids(ledger.eventsForDecision('d1')), ['e1']);
  assert.deepEqual(ids(ledger.eventsForDecision('d2')), ['e2']);
});

function corrected() {
  const ledger = new OutcomeLedger();
  ledger.record(shipped('e1', 'd1', 100, { carton: 'box-a' }));
  ledger.record(shipped('e2', 'd1', 200, { carton: 'box-b', supersedes: 'e1' }));
  return ledger;
}

test('the correction replaces the original in the current view', () => {
  assert.deepEqual(ids(corrected().currentView('d1')), ['e2']);
});

test('the original is still in the unfolded history', () => {
  assert.deepEqual(ids(corrected().eventsForDecision('d1')), ['e1', 'e2']);
});

test('superseding an event the ledger has never seen is refused', () => {
  assert.throws(() => new OutcomeLedger().record(shipped('e2', 'd1', 200, { supersedes: 'ghost' })),
    { name: 'OutcomeEventNotFoundError', message: "event 'e2' supersedes unknown event 'ghost'" });
});

test('an event cannot supersede itself', () => {
  assert.throws(() => shipped('e1', 'd1', 100, { supersedes: 'e1' }),
    { name: 'RangeError', message: 'an event cannot supersede itself' });
});

function timeline() {
  const ledger = new OutcomeLedger();
  ledger.record(shipped('e1', 'd1', 100, { carton: 'box-a' }));
  ledger.record(shipped('e2', 'd1', 300, { carton: 'box-b', supersedes: 'e1' }));
  return ledger;
}

test('before anything was recorded the view is empty', () => {
  assert.deepEqual(timeline().viewAsOf('d1', 50), []);
});

test('between the event and its correction the original still stands', () => {
  const view = timeline().viewAsOf('d1', 200);
  assert.deepEqual(ids(view), ['e1']);
  assert.equal(view[0].payload.carton_id, 'box-a');
});

test('after the correction the correction applies', () => {
  assert.deepEqual(ids(timeline().viewAsOf('d1', 400)), ['e2']);
});

test('the boundary is strictly before', () => {
  assert.deepEqual(timeline().viewAsOf('d1', 100), []);
});

test('the current view disagrees with the past one on purpose', () => {
  const ledger = timeline();
  assert.deepEqual(ids(ledger.viewAsOf('d1', 200)), ['e1']);
  assert.deepEqual(ids(ledger.currentView('d1')), ['e2']);
});

test('a negative instant is refused', () => {
  assert.throws(() => timeline().viewAsOf('d1', -1), { message: 'as-of time cannot be negative' });
});

test('an instant past 2^53 - 1 is a BigInt and compares exactly', () => {
  const ledger = new OutcomeLedger();
  ledger.record(shipped('e1', 'd1', 2n ** 60n));
  assert.deepEqual(ledger.viewAsOf('d1', 2n ** 60n), []);
  assert.deepEqual(ids(ledger.viewAsOf('d1', 2n ** 60n + 1n)), ['e1']);
  assert.throws(() => shipped('e2', 'd1', 2 ** 60), { name: 'TypeError', message: 'recorded_at must be an integer (a BigInt past 2^53 - 1)' });
  assert.throws(() => ledger.viewAsOf('d1', 1.5), TypeError);
});

test('a shipment and its damage both stand', () => {
  const ledger = new OutcomeLedger();
  ledger.record(shipped('e1', 'd1', 100));
  ledger.record(new OutcomeEvent({
    eventId: 'e2', decisionId: 'd1', eventType: DAMAGE, payload: { reason_code: 'crushed_corner', severity: 'minor' }, recordedAt: 200,
  }));
  assert.deepEqual(ledger.currentView('d1').map((event) => event.eventType).sort(), ['actual_carton', 'damage']);
});

test('an event without a decision id is refused', () => {
  assert.throws(() => new OutcomeEvent({
    eventId: 'e1', decisionId: '', eventType: SHIPPED, payload: { carton_id: 'box-a', catalog_version: 1 }, recordedAt: 100,
  }), { message: 'decision_id is required' });
});

test('an event and its payload are frozen, and the caller keeps its own payload', () => {
  const payload = { carton_id: 'box-a', catalog_version: 1 };
  const event = new OutcomeEvent({ eventId: 'e1', decisionId: 'd1', eventType: SHIPPED, payload, recordedAt: 1 });
  payload.carton_id = 'box-z';
  assert.equal(event.payload.carton_id, 'box-a');
  assert.throws(() => { event.payload.carton_id = 'box-b'; }, TypeError);
});

test('the domain errors share one base', () => {
  assert.ok(new OutcomeEventNotFoundError('x') instanceof OutcomeError);
  assert.ok(new DuplicateEventMismatchError('x') instanceof OutcomeError);
});

//, D-6: identical content is compared after the integer admission commerce and revisions use.
const missing = (quantity) => new OutcomeEvent({
  eventId: 'e1', decisionId: 'd1', eventType: OutcomeEventType.ITEM_MISSING,
  payload: { item_type: 'cube', quantity }, recordedAt: 100,
});

test('a whole number, its BigInt and negative zero are the content they stand for', () => {
  const ledger = new OutcomeLedger();
  const first = ledger.record(missing(5));
  assert.equal(ledger.record(missing(5n)), first);
  const zero = new OutcomeLedger();
  zero.record(missing(0));
  zero.record(missing(-0));
  assert.equal(zero.eventsForDecision('d1').length, 1);
});

test('a different number is still a mismatch', () => {
  const ledger = new OutcomeLedger();
  ledger.record(missing(5));
  assert.throws(() => ledger.record(missing(5.5)), DuplicateEventMismatchError);
});

// replaces 's "a number integral past the exact range is refused" test: it is admitted as given.
test('a number past the exact range is admitted as given, its edge too', () => {
  for (const quantity of [2 ** 53, -(2 ** 53), 1e300, 2n ** 53n, 2n ** 70n]) {
    assert.equal(missing(quantity).payload.quantity, quantity);
  }
  assert.equal(missing(2n ** 53n - 1n).payload.quantity, Number.MAX_SAFE_INTEGER);
});

const chosen = (score, eventId = 'e1') => new OutcomeEvent({
  eventId, decisionId: 'd1', eventType: OutcomeEventType.ALTERNATIVE_CHOSEN, payload: { objective_score: score }, recordedAt: 0,
});

test('a stored event with a BigInt score past the range replays losslessly', () => {
  const score = oneBoxScore()[1];
  assert.equal(score, 3628738960000000000n);
  for (const value of [2n ** 53n, -(2n ** 53n), 2n ** 53n + 1n, -(2n ** 53n) - 1n, score, score + 1n, 2n ** 63n - 1n]) {
    assert.equal(chosen(value).payload.objective_score, value);
  }
});

test('an equal repeat of a big score is idempotent and a neighbour is different content', () => {
  const ledger = new OutcomeLedger();
  const first = ledger.record(chosen(3628738960000000000n));
  assert.equal(ledger.record(chosen(3628738960000000000n)), first);
  for (const other of [3628738960000000001n, 3628738959999999999n, -3628738960000000000n]) {
    assert.throws(() => ledger.record(chosen(other)), DuplicateEventMismatchError);
  }
  assert.deepEqual(ledger.eventsForDecision('d1'), [first]);
});

test('a refused event, of any kind, leaves the ledger unchanged', () => {
  const ledger = new OutcomeLedger();
  const kept = ledger.record(chosen(3628738960000000000n));
  assert.throws(() => new OutcomeEvent({ eventId: 'e2', decisionId: 'd1', eventType: OutcomeEventType.ALTERNATIVE_CHOSEN,
    payload: { unsupported: 1 }, recordedAt: 0 }), { name: 'UnsupportedOutcomeFieldError' });
  assert.throws(() => ledger.record(chosen(3628738960000000001n)), DuplicateEventMismatchError);
  assert.throws(() => ledger.record(new OutcomeEvent({
    eventId: 'e3', decisionId: 'd1', eventType: OutcomeEventType.ALTERNATIVE_CHOSEN,
    payload: { objective_score: 3628738960000000000n }, recordedAt: 0, supersedes: 'missing',
  })), OutcomeEventNotFoundError);
  assert.deepEqual(ledger.eventsForDecision('d1'), [kept]);
});

test('a Number equal to the BigInt is one content, a neighbouring Number is a mismatch', () => {
  for (const [integer, number] of [[3628738960000000000n, 3628738960000000000], [2n ** 60n, 2 ** 60], [-(2n ** 60n), -(2 ** 60)]]) {
    const ledger = new OutcomeLedger();
    const first = ledger.record(chosen(integer));
    assert.equal(ledger.record(chosen(number)), first);
    assert.deepEqual(ledger.eventsForDecision('d1'), [first]);
    assert.throws(() => ledger.record(chosen(number + 1024)), DuplicateEventMismatchError);
  }
});

test('events with big scores replay in recorded order', () => {
  const ledger = new OutcomeLedger();
  [3628738960000000000n, 5n, 2n ** 53n + 1n].forEach((score, index) => ledger.record(chosen(score, `e${index}`)));
  assert.deepEqual(ids(ledger.eventsForDecision('d1')), ['e0', 'e1', 'e2']);
});


const scored = (score) => new OutcomeEvent({
  eventId: 'e1', decisionId: 'd1', eventType: OutcomeEventType.ALTERNATIVE_CHOSEN,
  payload: { alternative_index: 0, objective_score: score }, recordedAt: 1,
});

test('a NaN is refused at any depth and an infinity is a number', () => {
  for (const score of [NaN, [1, NaN], { a: [NaN] }]) {
    assert.throws(() => scored(score), { name: 'RangeError', message: "payload field 'objective_score' is not a number" });
  }
  assert.equal(scored(Infinity).payload.objective_score, Infinity);
});

test('nested values are copied, frozen and read like top-level numbers', () => {
  const score = [-0, { deep: [2n] }];
  const event = scored(score);
  score.push(3);
  score[1].deep.push(4);
  const recorded = event.payload.objective_score;
  assert.deepEqual(recorded, [0, { deep: [2] }]);
  assert.ok(Object.isFrozen(recorded) && Object.isFrozen(recorded[1]) && Object.isFrozen(recorded[1].deep));
});
