import assert from 'node:assert/strict';
import test from 'node:test';

import { exactInteger, nonFinitePointer, parseExact, parseRequest, stringifyExact } from '../exact-json.js';
import { InvalidRequestError, pack, packJsonWith } from '../index.js';

test('a weight past the safe range round-trips exactly, and nothing else changes', () => {
  const result = { weight: { ticks: 2n ** 63n - 1n, value: '1', unit: 'g' }, small: { ticks: 7 }, list: [1.5, null, 'x'] };
  const text = stringifyExact(result);
  assert.equal(text, '{"weight":{"ticks":9223372036854775807,"value":"1","unit":"g"},"small":{"ticks":7},"list":[1.5,null,"x"]}');
  assert.deepEqual(parseExact(text), result);
  assert.deepEqual(parseExact(JSON.stringify({ id: '"ticks":12345678901234567890' })), { id: '"ticks":12345678901234567890' });
});

test('ticks stay a Number up to 2^53 - 1 and become a BigInt past it', () => {
  assert.equal(exactInteger(String(Number.MAX_SAFE_INTEGER)), Number.MAX_SAFE_INTEGER);
  assert.equal(exactInteger('-9007199254740993'), -9007199254740993n);
  assert.equal(parseExact('{"ticks": 9007199254740993}').ticks, 9007199254740993n);
  assert.equal(parseExact('{"ticks":9007199254740991}').ticks, 9007199254740991);
});

test('any integer past the safe range is read exactly, wherever it stands, and no other number moves', () => {
  const text = '{"score":[1,3747987187107132459,-9007199254740993],"f":12345678901234567.5,"e":1e300,"s":"12345678901234567890","n":-0.5}';
  const parsed = parseExact(text);
  assert.deepEqual(parsed.score, [1, 3747987187107132459n, -9007199254740993n]);
  assert.equal(parsed.f, 12345678901234567.5);
  assert.equal(parsed.e, 1e300);
  assert.equal(parsed.s, '12345678901234567890');
  assert.equal(parsed.n, -0.5);
  assert.equal(stringifyExact(parsed), '{"score":[1,3747987187107132459,-9007199254740993],"f":12345678901234568,"e":1e+300,"s":"12345678901234567890","n":-0.5}');
});

// Past what a double holds an integer literal is not an infinity, which `1e999` is.
const literal = (digits, sign = '') => `${sign}1${'0'.repeat(digits - 1)}`;

test('a request integer longer than a double holds is read as 1e308 with its sign', () => {
  const long = literal(400);
  const text = `["${'7'.repeat(400)}","a\\"${long}",${long}.5,${long}e1,${long},-${long},${literal(308)},12]`;
  assert.deepEqual(parseRequest(text), ['7'.repeat(400), `a"${long}`, Infinity, Infinity, 1e308, -1e308, 1e307, 12]);
  assert.deepEqual(parseRequest('{"a":[1,-2.5e3]}'), { a: [1, -2500] });
});

test('packJson refuses a long quantity by its sign at any length, in linear time', () => {
  const request = (quantity) => `{"items":[{"id":"cube","quantity":${quantity},"weight":"1000","dimensions":`
    + '{"length":"100","width":"100","height":"100"}}],"containers":[{"id":"box","quantity":2,'
    + '"inner_dimensions":{"length":"200","width":"100","height":"200"}}],"configuration":{"solver_profile":"fast"}}';
  for (const digits of [21, 309, 4301, 1 << 20]) {
    for (const [sign, reason] of [['', 'above_maximum'], ['-', 'below_minimum']]) {
      const started = performance.now();
      assert.throws(() => packJsonWith(null, request(literal(digits, sign))), (error) =>
        error instanceof InvalidRequestError && error.reason === reason && error.field === '/items/0/quantity');
      assert.ok(performance.now() - started < 2000, `${sign}${digits} digits in linear time`);
    }
  }
});

test('nonFinitePointer names the first infinity or NaN, escaped, and nothing else', () => {
  assert.equal(nonFinitePointer({ a: [1, { 'b/c~': Infinity }], d: NaN }), '/a/1/b~1c~0');
  assert.equal(nonFinitePointer([-Infinity]), '/0');
  assert.equal(nonFinitePointer({ a: 1e308, b: 2n ** 70n, c: null, d: 'Infinity', e: true }), null);
});

const request = (item) => ({
  items: [{ id: 'a', quantity: 1, dimensions: { length: 10, width: 10, height: 10 }, weight: 1, ...item }],
  containers: [{ id: 'c', quantity: 1, inner_dimensions: { length: 100, width: 100, height: 100 }, max_weight: 1000 }],
});

test('pack refuses an infinity or NaN as Python does instead of sending it on as null', () => {
  // JSON.stringify writes all three as null, and a null quantity packed one item.
  for (const quantity of [Infinity, -Infinity, NaN]) {
    assert.throws(() => pack(request({ quantity })), (error) => error instanceof InvalidRequestError
      && error.reason === 'wrong_type' && error.field === '/items/0/quantity');
  }
  assert.throws(() => pack(request({ dimensions: { length: Infinity, width: 10, height: 10 } })),
    (error) => error.reason === 'wrong_type' && error.field === '/items/0/dimensions/length');
});

test('a non-finite number no rule of the shape check reaches is the pointer-less invalid_value', () => {
  assert.throws(() => pack(request({ priority: Infinity })), (error) => error instanceof InvalidRequestError
    && error.reason === 'invalid_value' && !error.field && /\/items\/0\/priority must be a finite number/.test(error.message));
});

test('a non-finite fixed coordinate is refused as admission refuses it, as Python does', () => {
  for (const x of [Infinity, -Infinity, NaN]) {
    const fixed = { ...request({}), fixed_placements: [{ item_type: 'a', container_type: 'c', orientation: 'LWH', position: { x } }] };
    assert.throws(() => pack(fixed), (error) => error.code === 'invalid_fixed_placement' && error.reason === 'malformed'
      && error.field === '/fixed_placements/0/position/x' && /position\.x is a measure/.test(error.message));
  }
});

test('a string holding the exact-integer marker is refused, never turned into a number', () => {
  const marker = '\u0000packvium-exact-integer:5';
  assert.throws(() => stringifyExact({ id: marker, weight: 10n ** 20n }), TypeError);
  assert.throws(() => stringifyExact({ id: `a"${marker}` }), TypeError);
  assert.throws(() => parseExact(JSON.stringify({ id: marker })), TypeError);
  assert.deepEqual(parseExact(stringifyExact({ id: 'box', weight: 10n ** 20n })), { id: 'box', weight: 10n ** 20n });
});
