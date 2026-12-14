import assert from 'node:assert/strict';
import test from 'node:test';

import { packFallback } from '../fallback.js';

/**
 * The one `balanced` start ranked by the reference engine's key.
 *
 * Every own start ranks candidates by the far corner, which stands the second carton beside
 * the first along the wall it is shortest against and leaves no floor for a third. Python's
 * residual key keeps that floor row whole. The added start runs last, on the first order,
 * and wins only by strictly beating every other answer.
 */

const carton = (quantity) => ({
  id: 'carton', quantity, weight: { value: '5375', unit: 'g' },
  dimensions: { length: '165', width: '160', height: '262' },
});
// Tags keep the request off the uniform grid.
const tag = (quantity) => ({
  id: 'tag', quantity, weight: { value: '10', unit: 'g' },
  dimensions: { length: '20', width: '20', height: '20' },
});
const box = (length = '376', width = '480', height = '336') => ({
  id: 'box', quantity: 1, max_payload: { value: '31500', unit: 'g' },
  inner_dimensions: { length, width, height },
});
const scene = (configuration = {}, items = [carton(6), tag(3)], containers = [box()]) => ({
  units: { length: 'mm' },
  configuration: { time_limit_ms: 60_000, ...configuration },
  items,
  containers,
});
const ids = (result) => result.termination.starts.map((start) => start.id);
const residual = (result) => ids(result).filter((id) => id.endsWith(':least_residual'));

test('balanced adds a least-residual start that wins outright where the far corner strands a row', () => {
  const result = packFallback(scene());
  assert.equal(result.summary.packed_item_count, 8);
  assert.equal(result.algorithm.solver, 'javascript_fallback:least_residual');
  assert.deepEqual(residual(result), ['javascript_fallback:least_residual']);
  assert.equal(result.termination.starts.find((start) => start.selected).id, 'javascript_fallback:least_residual');

  const own = packFallback(scene({ solvers: ['extreme_points'] }));
  assert.equal(own.summary.packed_item_count, 7);
  assert.deepEqual(residual(own), []);
});

test('a least-residual start that only ties keeps the own answer and its record', () => {
  const result = packFallback(scene({}, [carton(2)]));
  assert.equal(result.summary.packed_item_count, 2);
  assert.equal(result.algorithm.solver, 'javascript_fallback');
  assert.deepEqual(residual(result), ['javascript_fallback:least_residual']);
});

test('fast, quality, a single order, an explicit solver list and a spent restart budget add no such start', () => {
  for (const configuration of [
    { solver_profile: 'fast' },
    { solver_profile: 'quality' },
    { multi_start_orders: 1 },
    { solvers: ['extreme_points'] },
    { container_plan_beam_width: 2 },
    { effort_budget: { max_restarts: 8 } },
  ]) assert.deepEqual(residual(packFallback(scene(configuration))), [], JSON.stringify(configuration));
});

test('the residual key compares exactly past 2^53', () => {
  // A 9 km box: the residual footprint rx*ry in ticks leaves Number's exact range, so a
  // rounded product would tie two candidates the reference engine tells apart.
  const far = box('9000000', '9000000', '336');
  const result = packFallback(scene({}, [carton(6), tag(3)], [far]));
  assert.equal(result.summary.packed_item_count, 8);
  assert.ok(residual(result).length === 1, JSON.stringify(ids(result)));
});
