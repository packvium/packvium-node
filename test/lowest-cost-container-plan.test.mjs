/**
 * Under `lowest_cost` the box that seats the most pieces is not always the cheapest
 * plan. The greedy plan is built both ways -- pieces seated, then projected cost -- and the
 * cheaper kept, as the Python reference does.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { packFallback } from '../fallback.js';

const request = profile => ({
  units: { length: 'mm' },
  configuration: { solver_profile: profile, objective: 'lowest_cost', time_limit_ms: 60000,
    effort_budget: { max_candidates_evaluated: 1000000 } },
  items: [{ id: 'cube', quantity: 8, dimensions: { length: '100', width: '100', height: '100' } }],
  containers: [
    { id: 'dear', cost_minor: 1000, inner_dimensions: { length: '200', width: '200', height: '200' } },
    { id: 'cheap', cost_minor: 100, inner_dimensions: { length: '200', width: '200', height: '100' } },
  ],
});

for (const profile of ['fast', 'balanced', 'quality']) {
  test(`lowest_cost opens two cheap boxes rather than one dear one (${profile})`, () => {
    const result = packFallback(request(profile));
    assert.deepEqual(result.unpacked_items, []);
    assert.deepEqual(result.containers.map(container => container.container_type), ['cheap', 'cheap']);
  });
}

test('same-priced types keep the one plan the pieces choose', () => {
  const alike = request('balanced');
  alike.containers[1].cost_minor = 1000;
  const result = packFallback(alike);
  assert.deepEqual(result.containers.map(container => container.container_type), ['dear']);
});
