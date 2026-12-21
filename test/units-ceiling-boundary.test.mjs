import assert from 'node:assert/strict';
import test from 'node:test';

import { InvalidRequestError, checkRequestShape, packFallback } from '../fallback.js';

/**
 * The 1,000,000-unit ceiling, checked at admission and never by expanding units.
 * Nothing here packs a million units: admitting tests stop at `checkRequestShape`, and the
 * refusing tests run the whole fallback to show the refusal comes before any expansion, which
 * would hold a million instances. Mirrors `packvium-python/tests/test_units_ceiling_boundary.py`.
 */

const CEILING = 1_000_000;
const DETAIL = 'must hold at most 1000000 units in all';

function request(...quantities) {
  return {
    items: quantities.map((quantity, index) => ({ id: `cube-${index}`, quantity, weight: '1000',
      dimensions: { length: '100', width: '100', height: '100' } })),
    containers: [{ id: 'box', inner_dimensions: { length: '200', width: '200', height: '200' } }],
    configuration: { solver_profile: 'fast' },
  };
}

function split(total, lines) {
  return Array.from({ length: lines }, (_, line) => Math.floor(total / lines) + (line < total % lines ? 1 : 0));
}

function assertUnitsRefused(call, name) {
  assert.throws(call, (error) => {
    assert.ok(error instanceof InvalidRequestError, name);
    assert.deepEqual([error.code, error.reason, error.field, error.detail], ['invalid_request', 'above_maximum', '/items', DETAIL], name);
    return true;
  }, name);
}

test('a total at or below the ceiling is admitted, as one line and across lines', () => {
  for (const total of [CEILING - 1, CEILING]) {
    for (const lines of [1, 2, 3]) assert.doesNotThrow(() => checkRequestShape(request(...split(total, lines))), `${total} in ${lines}`);
  }
});

test('a total one past the ceiling is refused before any expansion', () => {
  for (const lines of [1, 2, 3]) {
    const document = request(...split(CEILING + 1, lines));
    const before = process.memoryUsage().heapUsed;
    assertUnitsRefused(() => packFallback(document), `${lines} lines`);
    assert.ok(process.memoryUsage().heapUsed - before < 64 * 1024 * 1024, `${lines} lines allocated like an expansion`);
  }
});

test('the pair 1.13.0 admitted is refused at /items', () => {
  assertUnitsRefused(() => checkRequestShape(request(600_000, 400_001)), 'pair');
});

test('the units ceiling follows the total weight and precedes the billed weight', () => {
  const heavy = request(600_000, 400_001);
  for (const item of heavy.items) item.weight = { value: '4611686018427387904', unit: 'ticks' };
  assert.throws(() => checkRequestShape(heavy), (error) => {
    assert.deepEqual([error.reason, error.field], ['above_maximum', '/items']);
    assert.equal(error.detail, 'must weigh at most 9223372036854775807 ticks in all, with the heaviest tare');
    return true;
  });
  const billed = request(600_000, 400_001);
  Object.assign(billed.configuration, { objective: 'shipping_cost', dimensional_weight_divisor: 1,
    dimensional_weight_length_unit: 'mm', dimensional_weight_weight_unit: 'lb' });
  Object.assign(billed.containers[0], { quantity: 1, inner_dimensions: { length: '2000', width: '2000', height: '2000' } });
  assertUnitsRefused(() => checkRequestShape(billed), 'units before billed weight');
});
