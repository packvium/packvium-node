/**
 * `validate` keeps exact integers.
 *
 * A weight past 2^53 - 1 ticks and a `shipping_cost` score position that sums weights are a
 * `BigInt` in the fallback's own result (R19-01). The port used to read its documents through
 * `JSON.parse(JSON.stringify(value))`, which throws `TypeError` on a `BigInt`, so with the addon
 * absent `validate(request, pack(request))` threw on a valid answer. The documents now go through
 * the package's exact JSON, which this file pins: the one-box control of the 2026-12-19 audit,
 * weights past the safe range, a one-tick mutation above 2^53 on the port, on the binding's text
 * and (when `PACKVIUM_NODE_ADDON` names a build) on the compiled addon, and the non-JSON inputs.
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { MalformedResult, pack, parseExact, stringifyExact, validateWith } from '@packvium/engine';
import { packageWithNativeAddon } from './native-stand-in.mjs';

const CONTROL = {
  items: [{ id: 'cube', quantity: 3, weight: '1000', dimensions: { length: '100', width: '100', height: '100' } }],
  containers: [{ id: 'box', quantity: 1, inner_dimensions: { length: '1000', width: '1000', height: '1000' } }],
  configuration: {
    solver_profile: 'fast', objective: 'shipping_cost', max_containers: 1, dimensional_weight_divisor: 1,
    dimensional_weight_length_unit: 'mm', dimensional_weight_weight_unit: 'lb',
  },
};

// 10^12 g is 8 * 10^18 ticks: past 2^53 - 1 and inside the i64 ceiling.
const HEAVY = {
  items: [{ id: 'ingot', quantity: 1, weight: '1000000000000', dimensions: { length: '10', width: '10', height: '10' } }],
  containers: [{ id: 'crate', inner_dimensions: { length: '20', width: '20', height: '20' } }],
};

const SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const validateOnPort = (request, result) => validateWith(null, request, result);
const codes = (issues) => issues.map(({ code }) => code);

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(deepFreeze);
  }
  return value;
}

/** A copy of `result` whose `BigInt` at `pointer` is one tick off. */
function mutated(result, pointer, delta) {
  const copy = structuredClone(result);
  const keys = pointer.split('/').filter(Boolean);
  const last = keys.pop();
  const holder = keys.reduce((node, key) => node[key], copy);
  assert.equal(typeof holder[last], 'bigint', `${pointer} is not a BigInt in the result`);
  holder[last] += delta;
  return copy;
}

test('the control validates on the port: a BigInt score position no longer throws TypeError', () => {
  const result = pack(CONTROL);
  assert.equal(result.score[1], 3628738960000000000n);
  assert.deepEqual(validateOnPort(CONTROL, result), []);
});

test('weight ticks past 2^53 - 1 validate, and stay BigInt in the caller\'s result', () => {
  const result = pack(HEAVY);
  const { payload_weight: payload } = result.containers[0];
  assert.equal(typeof payload.ticks, 'bigint');
  assert.ok(payload.ticks > SAFE);
  assert.deepEqual(validateOnPort(HEAVY, result), []);
  assert.equal(typeof result.containers[0].payload_weight.ticks, 'bigint');
});

test('validation does not mutate the caller\'s request or result', () => {
  const request = deepFreeze(structuredClone(CONTROL));
  const result = deepFreeze(pack(CONTROL));
  const before = stringifyExact(result);
  assert.deepEqual(validateOnPort(request, result), []);
  assert.equal(stringifyExact(result), before);
  assert.equal(typeof result.score[1], 'bigint');
});

for (const [name, request, pointers] of [
  ['the score position', CONTROL, ['/score/1']],
  ['the payload weight', HEAVY, ['/containers/0/payload_weight/ticks']],
]) {
  test(`a one-tick mutation above 2^53 of ${name} is an issue, either way`, () => {
    const result = pack(request);
    for (const pointer of pointers) {
      for (const delta of [1n, -1n]) {
        const issues = validateOnPort(request, mutated(result, pointer, delta));
        assert.notDeepEqual(issues, [], `${pointer} ${delta > 0 ? '+' : '-'}1 went unnoticed`);
      }
    }
  });
}

test('the binding is handed the exact digits, so the addon sees what the port sees', () => {
  const result = pack(CONTROL);
  const seen = [];
  const binding = { validateJson: (requestText, resultText) => { seen.push([requestText, resultText]); return '{"issues":[]}'; } };
  assert.deepEqual(validateWith(binding, CONTROL, result), []);
  const [[requestText, resultText]] = seen;
  assert.ok(resultText.includes('"score":[0,3628738960000000000,'), resultText.slice(0, 40));
  assert.deepEqual(JSON.parse(requestText), CONTROL);
});

test('an integer literal past 2^53 in a parsed result is judged by its digits, not rounded', () => {
  const text = stringifyExact(pack(HEAVY));
  const literal = '"payload_weight":{"ticks":8000000000000000000';
  assert.ok(text.includes(literal));
  assert.deepEqual(validateOnPort(HEAVY, parseExact(text)), []);
  const oneTickOff = parseExact(text.replace(literal, `${literal.slice(0, -1)}1`));
  assert.deepEqual(codes(validateOnPort(HEAVY, oneTickOff)), ['payload_weight_mismatch']);
});

test('non-JSON and malformed inputs are refusals, as before', () => {
  const result = pack(CONTROL);
  for (const [what, request, answer] of [
    ['the result', CONTROL, undefined],
    ['the result', CONTROL, () => 1],
    ['the result', CONTROL, Symbol('x')],
    ['the result', CONTROL, { toJSON: () => undefined }],
    ['the request', undefined, result],
    ['the request', () => 1, result],
  ]) {
    assert.throws(() => validateOnPort(request, answer), (error) => error instanceof MalformedResult
      && error.message === `${what} is not JSON`, `${what}: ${String(answer)}`);
  }
  assert.throws(() => validateOnPort(CONTROL, { ...result, score: undefined, status: 'feasible' }), MalformedResult);
  const { score, ...withoutScore } = result;
  assert.ok(score);
  assert.throws(() => validateOnPort(CONTROL, withoutScore), MalformedResult);
  const refusing = new Error('toJSON refused');
  assert.throws(() => validateOnPort(CONTROL, { toJSON() { throw refusing; } }), (error) => error === refusing);
  const cyclic = {};
  cyclic.self = cyclic;
  assert.throws(() => validateOnPort(CONTROL, cyclic), TypeError);
});

test('ordinary documents give the issues they gave when read as plain JSON', () => {
  const request = { ...HEAVY, items: [{ ...HEAVY.items[0], weight: '1' }] };
  const result = pack(request);
  assert.deepEqual(validateOnPort(request, result), []);
  const broken = structuredClone(result);
  broken.containers[0].placements[0].position.x.ticks += 1;
  assert.notDeepEqual(codes(validateOnPort(request, broken)), []);
});

const ADDON = process.env.PACKVIUM_NODE_ADDON;

test('the compiled addon detects the same one-tick mutations as the port', { skip: !ADDON && 'PACKVIUM_NODE_ADDON is not set' }, () => {
  const root = packageWithNativeAddon(ADDON);
  try {
    const cases = [[CONTROL, '/score/1'], [HEAVY, '/containers/0/payload_weight/ticks']].map(([request, pointer]) => {
      const result = pack(request);
      return { request, valid: result, off: mutated(result, pointer, 1n) };
    });
    const source = `import {backend, validate, parseExact} from './index.js';
      const cases = parseExact(${JSON.stringify(stringifyExact(cases))});
      process.stdout.write(JSON.stringify({backend: backend(), answers: cases.map((c) => [validate(c.request, c.valid), validate(c.request, c.off)])}));`;
    fs.writeFileSync(path.join(root, 'probe.mjs'), source);
    const native = JSON.parse(execFileSync(process.execPath, [path.join(root, 'probe.mjs')], { cwd: root, encoding: 'utf8' }));
    assert.equal(native.backend, 'rust', 'the addon was not loaded');
    cases.forEach(({ request, valid, off }, index) => {
      assert.deepEqual(native.answers[index][0], []);
      assert.deepEqual(native.answers[index][1], validateOnPort(request, off));
      assert.ok(native.answers[index][1].length > 0);
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
