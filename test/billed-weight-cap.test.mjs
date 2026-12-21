import assert from 'node:assert/strict';
import test from 'node:test';

import { InvalidRequestError, checkRequestShape, packFallback } from '../fallback.js';

/**
 * `max_containers` caps the boxes the billed-weight ceiling charges. Three 1,000 mm
 * boxes bill past 2^63 - 1 weight ticks together (divisor 1, in mm and lb); only as many boxes
 * as `max_containers` can open, so the charge is that many of the dearest boxes. Mirrors
 * `packvium-python/tests/test_billed_weight_cap.py`.
 */

const BILLED = 'must bill at most 9223372036854775807 weight ticks in all across the containers the items can open';
const UNLIMITED = Symbol('unlimited stock');

function request(boxes, objective = 'shipping_cost', limit = undefined) {
  const side = (value) => ({ length: `${value}`, width: `${value}`, height: `${value}` });
  const containers = boxes.map(([size, stock], index) => {
    const entry = { id: `box-${index}`, inner_dimensions: side(size) };
    if (stock !== UNLIMITED) entry.quantity = stock;
    if (objective === 'lowest_landed_cost') {
      entry.rate_table = { weight_brackets_g: [1000, 500_000_000_000], prices_minor: [500, 900] };
    }
    return entry;
  });
  const configuration = { solver_profile: 'fast', objective, dimensional_weight_divisor: 1,
    dimensional_weight_length_unit: 'mm', dimensional_weight_weight_unit: 'lb' };
  if (limit !== undefined) configuration.max_containers = limit;
  return { items: [{ id: 'cube', quantity: 3, weight: '1000', dimensions: side(100) }], containers, configuration };
}

function assertBilled(document, name) {
  assert.throws(() => checkRequestShape(document), (error) => {
    assert.ok(error instanceof InvalidRequestError, name);
    assert.deepEqual([error.reason, error.field, error.detail], ['above_maximum', '/containers', BILLED], name);
    return true;
  }, name);
}

test('a limit below the boxes the stock could open is admitted, and its answer is one box', () => {
  for (const objective of ['shipping_cost', 'lowest_landed_cost']) {
    for (const limit of [1, 2]) {
      const document = request([[1000, 3]], objective, limit);
      assert.doesNotThrow(() => checkRequestShape(document), `${objective} ${limit}`);
      assert.equal(packFallback(document).containers.length, 1, `${objective} ${limit}`);
    }
  }
});

test('a limit that lets three boxes open is still refused, whether it is equal, above the stock or null', () => {
  for (const objective of ['shipping_cost', 'lowest_landed_cost']) {
    for (const limit of [3, 5, null, undefined]) assertBilled(request([[1000, 3]], objective, limit), `${objective} ${limit}`);
  }
});

test('unlimited stock is charged only up to the limit', () => {
  assert.doesNotThrow(() => checkRequestShape(request([[1000, UNLIMITED]], 'shipping_cost', 1)));
  for (const limit of [3, null, undefined]) assertBilled(request([[1000, UNLIMITED]], 'shipping_cost', limit), `${limit}`);
});

test('the dearest types are charged first whatever the catalogue order', () => {
  for (const order of [[[1300, 1], [1000, 3]], [[1000, 3], [1300, 1]]]) {
    assert.doesNotThrow(() => checkRequestShape(request(order, 'shipping_cost', 1)));
    assertBilled(request(order, 'shipping_cost', 2), 'two');
  }
  assertBilled(request([[1000, 3], [2000, 1]], 'shipping_cost', 1), 'dearest listed last');
  assertBilled(request([[2000, 3]], 'shipping_cost', 1), 'one box over the ceiling');
});

test('the item weight, the outer size and the overhang still count under a limit', () => {
  const heavy = request([[1300, 1]], 'shipping_cost', 1);
  heavy.items[0].weight = { value: '500000000000000000', unit: 'ticks' };
  assertBilled(heavy, 'item weight');
  const outer = request([[1000, 3]], 'shipping_cost', 1);
  outer.containers[0].outer_dimensions = { length: '1400', width: '1400', height: '1400' };
  assertBilled(outer, 'outer size');
  const overhang = request([[1000, 3]], 'shipping_cost', 1);
  overhang.containers[0].pallet_overhang_limit = { length: '300', width: '300' };
  assertBilled(overhang, 'overhang');
});
