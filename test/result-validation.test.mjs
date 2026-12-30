/**
 * `validate(request, result)`: the reference validator, through the compiled addon.
 *
 * The addon returns one JSON document, `{issues}` or `{refusal: {kind, message}}`, so a
 * refusal's `kind` survives the boundary; `validateWith` turns that into the package's own
 * `MalformedResult`. Without an addon the package's JavaScript port answers.
 * Issue-for-issue agreement with `packvium.validate` over the whole conformance corpus is
 * `conformance/result_validation/run.py`'s job; this pins the wrapper.
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { cuboid } from '../result-validation/geometry.js';
import { checkRouteRemovalOrder, supportGraph } from '../result-validation/stacking.js';

import {
  MalformedResult,
  ValidatorUnavailableError,
  backend,
  pack,
  validate,
  validateWith,
} from '@packvium/engine';

const REQUEST = {
  items: [{ id: 'cube', quantity: 2, dimensions: { length: '10', width: '10', height: '10' } }],
  containers: [{ id: 'box', inner_dimensions: { length: '20', width: '10', height: '10' } }],
};

const require = createRequire(import.meta.url);

test('route removal does not rescan old support edges after each removal', () => {
  const width = 8;
  const side = BigInt(width);
  const entries = Array.from({ length: 2 * width }, (_, index) => {
    const lower = index < width;
    const offset = BigInt(index % width);
    const envelope = lower
      ? cuboid(offset, 0n, 0n, 1n, side, 1n)
      : cuboid(0n, offset, 1n, side, 1n, 1n);
    return [`item#${index}`, { envelope, spec: { nestingHeight: null, stopIndex: lower ? 2n : 1n } }];
  });
  const graph = supportGraph(entries);
  let visited = 0;
  for (const above of graph.directAbove) {
    const original = above[Symbol.iterator].bind(above);
    above[Symbol.iterator] = function* () {
      for (const index of original()) {
        visited += 1;
        yield index;
      }
    };
  }
  const issues = [];
  checkRouteRemovalOrder('box#1', entries, graph, [side, side, 2n], ['+z'], issues);
  assert.deepEqual(issues, []);
  assert.ok(visited <= width * width, `visited ${visited} support edges`);
});

test('route removal lowers a counted exit when its blocker leaves', () => {
  // A row facing the only door: `a` is counted blocked by `b`, and leaves only once that
  // count drops with `b`'s removal.
  const spec = { nestingHeight: null, stopIndex: 1n };
  const entries = ['a', 'b', 'c'].map((id, index) => [id, { envelope: cuboid(BigInt(index), 0n, 0n, 1n, 1n, 1n), spec }]);
  const issues = [];
  checkRouteRemovalOrder('box#1', entries, supportGraph(entries), [3n, 1n, 1n], ['+x'], issues);
  assert.deepEqual(issues, []);
});

test('route removal through a floor door sweeps down to the floor', () => {
  // A stack over the only door, which is in the floor: the lower box carries the upper one,
  // and the upper one's way down runs through the lower one, so neither can leave first.
  const spec = { nestingHeight: null, stopIndex: 1n };
  const entries = ['lower', 'upper'].map((id, index) => [id, { envelope: cuboid(0n, 0n, BigInt(index), 1n, 1n, 1n), spec }]);
  const issues = [];
  checkRouteRemovalOrder('box#1', entries, supportGraph(entries), [1n, 1n, 2n], ['-z'], issues);
  assert.deepEqual(issues.map(({ code }) => code), ['unloading_order_violation']);
});

test('route removal only compares malformed IDs if the items can leave together', () => {
  const spec = { nestingHeight: null, stopIndex: 1n };
  const entries = [
    ['lower', { envelope: cuboid(0n, 0n, 0n, 1n, 1n, 1n), spec }],
    [1n, { envelope: cuboid(0n, 0n, 1n, 1n, 1n, 1n), spec }],
  ];
  const issues = [];
  checkRouteRemovalOrder('box#1', entries, supportGraph(entries), [1n, 1n, 2n], ['+z'], issues);
  assert.deepEqual(issues, []);
});

/** The compiled addon when one is loadable, else `null`. */
function loadNative() {
  // The same specifiers `force-fallback.cjs` blocks, so a run pinned to the fallback never
  // loads the addon here.
  for (const candidate of ['./packvium-native.node', '../../packvium-rust/bindings/node']) {
    try { return require(candidate); } catch { /* not built or blocked */ }
  }
  return null;
}

/** Every validator this host can run: the JavaScript port always, the addon when built. */
function validators() {
  const native = loadNative();
  return [['javascript', null], ...(native?.validateJson ? [['addon', native]] : [])];
}

const answering = (outcome) => ({ validateJson: () => JSON.stringify(outcome) });

test('the addon\'s issues are returned as they came', () => {
  const issues = [{ code: 'collision', detail: 'cube#1 with cube#2 in box#1' }];
  assert.deepEqual(validateWith(answering({ issues }), REQUEST, {}), issues);
});

test('a refusal becomes a MalformedResult carrying its kind', () => {
  const binding = answering({ refusal: { kind: 'contract', message: "result is missing 'status'" } });
  assert.throws(() => validateWith(binding, REQUEST, {}), (error) => {
    assert.ok(error instanceof MalformedResult);
    assert.equal(error.message, "result is missing 'status'");
    assert.equal(error.kind, 'contract');
    return true;
  });
});

test('without the addon, the JavaScript port answers', () => {
  const result = pack(REQUEST);
  assert.deepEqual(validateWith(null, REQUEST, result), []);
  assert.deepEqual(validateWith({}, REQUEST, result), []);
  const broken = JSON.parse(JSON.stringify(result));
  const placements = broken.containers[0].placements;
  placements[1].position = JSON.parse(JSON.stringify(placements[0].position));
  // Two cubes in one place name the same placement, so the restated id is a repeat (1.10).
  placements[1].placement_id = placements[0].placement_id;
  assert.deepEqual(validateWith(null, REQUEST, broken).map((issue) => issue.code), ['collision', 'duplicate_placement_id']);
  if (backend() === 'javascript') assert.deepEqual(validate(REQUEST, result), []);
});

test('the port refuses what it cannot judge as a MalformedResult carrying its kind', () => {
  assert.throws(() => validateWith(null, REQUEST, {}), (error) => {
    assert.ok(error instanceof MalformedResult);
    assert.equal(error.message, "result is missing 'status'");
    assert.equal(error.kind, 'contract');
    return true;
  });
  assert.throws(() => validateWith(null, undefined, pack(REQUEST)), (error) => error.kind === 'shape');
});

test('ValidatorUnavailableError is still exported, though nothing throws it', () => {
  const error = new ValidatorUnavailableError();
  assert.equal(error.code, 'validator_unavailable');
  assert.equal(error.name, 'ValidatorUnavailableError');
});

test('the real addon judges a packed result valid and a broken one not', (t) => {
  const native = loadNative();
  if (!native?.validateJson) {
    t.skip('no native addon exporting validateJson is loadable here');
    return;
  }
  const result = pack(REQUEST);
  assert.deepEqual(validateWith(native, REQUEST, result), []);
  const broken = structuredClone(result);
  const placements = broken.containers[0].placements;
  placements[1].position = structuredClone(placements[0].position);
  // As above: two cubes in one place name the same placement.
  placements[1].placement_id = placements[0].placement_id;
  assert.deepEqual(validateWith(native, REQUEST, broken).map((issue) => issue.code), ['collision', 'duplicate_placement_id']);
});

// (audit F5): the void-fill reserve is `floor(volume * ppm / 10^6)` with the solvers'
// double conversion of the ratio. `0.0001245` is 124 ppm there where the exact decimal rounds
// to 125, so a 10^7 cubic tick container reserves 1240 ticks, not 1250.
for (const [name, native] of validators()) test(`the ${name} validator judges the void-fill reserve by the solvers' ppm rule`, () => {
  const request = {
    units: { length: 'tick' },
    items: [{ id: 'bar', quantity: 1, allowed_rotations: ['LWH'], dimensions: { length: '1', width: '1', height: '1' } }],
    containers: [{ id: 'box', void_fill_reserve_ratio: 0.0001245,
      inner_dimensions: { length: '1', width: '10000000', height: '1' } }],
  };
  const result = pack(request);
  assert.equal(result.containers[0].void_fill_reserve_ticks3, '1240');
  assert.deepEqual(validateWith(native, request, result), []);
  const widened = (width) => {
    const edited = structuredClone(result);
    const container = edited.containers[0];
    container.placements[0].dimensions.width = { ticks: width, value: String(width), unit: 'tick' };
    container.used_volume_ticks3 = String(width);
    const widenedRequest = structuredClone(request);
    widenedRequest.items[0].dimensions.width = String(width);
    return validateWith(native, widenedRequest, edited)
      .filter((issue) => issue.code.startsWith('void_fill_reserve'))
      .map((issue) => `${issue.code}: ${issue.detail}`);
  };
  assert.deepEqual(widened(9_998_760), []);
  assert.deepEqual(widened(9_998_761), ['void_fill_reserve_exceeded: box#1: used 9998761 > usable 9998760']);
});

// `compression_ratio` goes through the same conversion. A 5 kg brick holds a 1 m
// compressible pad at half its 10 kPa limit, where one ppm moves the occupied height by about
// eight ticks, so 0.0001245 must compress exactly as 0.000124 does.
for (const [name, native] of validators()) test(`the ${name} validator judges compression by the solvers' ppm rule`, () => {
  const request = (ratio) => ({
    items: [
      { id: 'pad', quantity: 1, must_be_on_floor: true, allowed_rotations: ['LWH'],
        dimensions: { length: '100', width: '100', height: '1000' },
        shape_type: 'compressible', compression_ratio: ratio, max_compression_pressure_kpa: 10 },
      { id: 'brick', quantity: 1, allowed_rotations: ['LWH'],
        dimensions: { length: '100', width: '100', height: '10' }, weight: { value: '5', unit: 'kg' } },
    ],
    containers: [{ id: 'box', inner_dimensions: { length: '100', width: '100', height: '2000' } }],
  });
  const result = pack(request(0.0001245));
  assert.equal(result.containers[0].used_volume_ticks3, pack(request(0.000124)).containers[0].used_volume_ticks3);
  assert.deepEqual(validateWith(native, request(0.0001245), result), []);
});

const portCodes = (request, result) => validateWith(null, request, result).map((issue) => `${issue.code}: ${issue.detail}`);

test('the port accepts only the whole `<id>@<version>` as a policy citation', () => {
  const request = {
    policy: {
      as_of: 1,
      rules: [{ id: 'cold-chain', version: 1, effective_at: 1, priority: 1,
        require_container_tag: { item_tag: 'food', container_tag: 'reefer' } }],
    },
    items: [{ ...REQUEST.items[0], quantity: 1, tags: ['food'] }],
    containers: REQUEST.containers,
  };
  const result = pack(request);
  for (const citation of ['cold-chain@1', 'cold-chain@1: reefer only']) {
    result.unpacked_items[0].details = [citation];
    assert.deepEqual(portCodes(request, result), []);
  }
  for (const citation of ['not-cold-chain@1: a longer id', 'cold-chain@12: a longer version']) {
    result.unpacked_items[0].details = [citation];
    assert.deepEqual(portCodes(request, result), [
      `invalid_proven_reason: cube#1: cites '${citation}', which names no rule that actually blocks it`,
    ]);
  }
});

test('the port holds a reported gross weight to the tare plus the payload', () => {
  const request = {
    items: [{ ...REQUEST.items[0], weight: '1000 g' }],
    containers: [{ ...REQUEST.containers[0], tare_weight: '300 g' }],
  };
  const result = JSON.parse(JSON.stringify(pack(request)));
  assert.deepEqual(portCodes(request, result), []);
  const { ticks } = result.containers[0].gross_weight;
  result.containers[0].gross_weight.ticks = ticks - 1;
  assert.deepEqual(portCodes(request, result), [`gross_weight_mismatch: box#1: reported ${ticks - 1}, computed ${ticks}`]);
  delete result.containers[0].gross_weight;
  assert.deepEqual(portCodes(request, result), []);
  result.containers[0].gross_weight = ticks;
  assert.throws(() => validateWith(null, request, result), (error) => error instanceof MalformedResult && error.kind === 'shape');
});

test('the port reports two containers that share an id', () => {
  const request = { items: [{ ...REQUEST.items[0], quantity: 3 }], containers: REQUEST.containers };
  const result = JSON.parse(JSON.stringify(pack(request)));
  result.containers[1].id = result.containers[0].id;
  assert.ok(portCodes(request, result).includes('duplicate_container_id: box#1'));
});

test('the port judges a request quantity by value and refuses one that is not an integer', () => {
  const result = pack(REQUEST);
  const asking = (quantity) => ({ ...REQUEST, items: [{ ...REQUEST.items[0], quantity }] });
  assert.deepEqual(portCodes(asking(2.0), result), []);
  for (const quantity of [2.5, '2', true]) {
    assert.throws(() => validateWith(null, asking(quantity), result), (error) => error instanceof MalformedResult
      && error.message.includes('items[0].quantity must be an integer'));
  }
});
