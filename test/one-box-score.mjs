/**
 * The score the JavaScript fallback really emits for one box under a billed-weight objective
 *. Its second component is 3628738960000000000n, an exact integer far past 2^53 that
 * a caller reads from the result and may keep as a metric or an event's objective score. It is
 * taken from the real answer, not typed in, so a change to the score changes the test.
 */

import { packFallback } from '../fallback.js';

export const oneBoxScore = () => packFallback({
  items: [{ id: 'cube', quantity: 3, weight: '1000', dimensions: { length: '100', width: '100', height: '100' } }],
  containers: [{ id: 'box', quantity: 1, inner_dimensions: { length: '1000', width: '1000', height: '1000' } }],
  configuration: {
    solver_profile: 'fast', objective: 'shipping_cost', max_containers: 1,
    dimensional_weight_divisor: 1, dimensional_weight_length_unit: 'mm', dimensional_weight_weight_unit: 'lb',
  },
}).score;
