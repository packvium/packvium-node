import assert from 'node:assert/strict';
import test from 'node:test';

import { packFallback } from '../fallback.js';
import { validate } from './validate.mjs';

/**
 * An order the effort budget cut while choosing among boxes is finished.
 *
 * The finishing step gets the budget once more, never touches an answer that is whole, and
 * never lifts a reported counter past its limit.
 */

// The JavaScript search counts an order's nodes differently from the other engines and needs
// fewer for this one, so its budget is tighter than theirs.
const BUDGET = 60;
const sides = (length, width, height) => ({ length: String(length), width: String(width), height: String(height) });
const order = (profile, configuration = {}) => ({
  units: { length: 'mm' },
  configuration: { solver_profile: profile, time_limit_ms: 60_000, effort_budget: { max_search_nodes: BUDGET }, ...configuration },
  items: [
    { id: 'book', quantity: 3, dimensions: sides(180, 130, 40) },
    { id: 'mug', quantity: 3, dimensions: sides(110, 100, 90) },
    { id: 'lamp', quantity: 2, dimensions: sides(190, 110, 100) },
  ],
  containers: Array.from({ length: 40 }, (_, index) => ({
    id: `box-${String(index).padStart(2, '0')}`, quantity: 4,
    inner_dimensions: sides(200 + 6 * index, 160 + 4 * index, 120 + 3 * index),
  })),
});
const reasons = (result) => [...new Set(result.unpacked_items.map((unit) => unit.reason))];

for (const profile of ['fast', 'balanced', 'quality']) {
  test(`a budget spent choosing a box leaves no unit behind under ${profile}`, () => {
    const request = order(profile), result = packFallback(request);

    assert.deepEqual(result.unpacked_items, []);
    assert.equal(result.containers.reduce((total, container) => total + container.placements.length, 0), 8);
    assert.deepEqual(validate(request, result), []);
    assert.ok(result.algorithm.metrics.search_nodes_expanded <= BUDGET);
  });
}

test('the answer still says the budget stopped it, and the plan it continued stays private', () => {
  const result = packFallback(order('fast'));

  assert.equal(result.algorithm.effort_limit_reached, true);
  assert.equal(result.termination.code, 'effort_limit');
  assert.equal(result.status, 'feasible');
  for (const profile of ['fast', 'quality']) {
    const cut = packFallback(order(profile, { max_containers: 1, alternatives: 5 }));
    for (const returned of [cut, ...(cut.alternatives ?? [])]) assert.equal('cutPlan' in returned, false);
  }
});

test('a box count limit stops the finishing step', () => {
  const result = packFallback(order('fast', { max_containers: 1 }));

  assert.equal(result.containers.length, 1);
  assert.deepEqual(reasons(result), ['effort_limit']);
});

test('no box is opened past its stock', () => {
  const request = order('fast');
  for (const container of request.containers) container.quantity = 1;
  const result = packFallback(request), opened = result.containers.map((container) => container.container_type);

  assert.deepEqual(result.unpacked_items, []);
  assert.equal(new Set(opened).size, opened.length);
});

test('a budget that stops mid-box does not open a second one', () => {
  // The crate still has room. The step refills it first, and its own five nodes end there.
  const request = order('fast', { effort_budget: { max_search_nodes: 5 } });
  request.containers = [{ id: 'crate', inner_dimensions: sides(900, 900, 900) }];
  const result = packFallback(request);

  assert.equal(result.containers.length, 1);
  assert.notEqual(result.unpacked_items.length, 0);
});

test('the same request gives the same finished order', () => {
  for (const profile of ['fast', 'quality']) {
    const answer = () => JSON.stringify(packFallback(order(profile)), (key, value) => (key === 'duration_ms' ? 0 : value));
    assert.equal(answer(), answer());
  }
});

test('a box its rate table cannot price is not opened: the units stay, the request is not refused', () => {
  const result = packFallback({
    units: { length: 'mm' },
    configuration: {
      solver_profile: 'fast', time_limit_ms: 60_000, effort_budget: { max_search_nodes: 3 },
      objective: 'lowest_landed_cost', dimensional_weight_divisor: 139,
    },
    items: [
      { id: 'sleeve', quantity: 5, dimensions: sides(37, 99, 44), weight: { value: '200', unit: 'g' } },
      { id: 'case', quantity: 3, dimensions: sides(163, 210, 90), weight: { value: '200', unit: 'g' }, allowed_rotations: ['LWH', 'WLH'] },
    ],
    containers: [
      { id: 'low-tariff', quantity: 4, inner_dimensions: sides(380, 254, 313), rate_table: { weight_brackets_g: [1500, 3000], prices_minor: [386, 1039] } },
      { id: 'small', inner_dimensions: sides(166, 177, 195), rate_table: { weight_brackets_g: [3000, 6000], prices_minor: [620, 1455] } },
    ],
  });

  assert.deepEqual(result.containers.filter((container) => container.container_type === 'low-tariff'), []);
  assert.notEqual(result.unpacked_items.length, 0);
});

test('an item that fits no box stays explained and the rest ship', () => {
  const request = order('fast');
  request.items.push({ id: 'mast', quantity: 1, dimensions: sides(5000, 10, 10) });
  const result = packFallback(request);

  assert.deepEqual(result.unpacked_items.map((unit) => [unit.item_id, unit.reason]), [['mast#1', 'no_compatible_container_dimensions']]);
});
