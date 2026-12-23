import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluatePolicy } from '../commerce.js';

function decision(operator, value, context) {
  const document = { policy_rules: [{ rule_id: 'restriction', versions: [{
    scope: 'facility', action: 'reject', priority: 1, effective_at: 0,
    predicates: [{ scope: 'facility', field: 'x', operator, value }],
  }] }] };
  return evaluatePolicy(document, { scope: 'facility', context, as_of: 0 }).decision;
}

const cases = [
  ['equals', { a: [1, { flag: true }], b: null }, { b: null, a: [true, { flag: 1 }] }, false],
  ['not_equals', { a: null }, { b: null }, false],
  ['equals', { a: null }, { b: null }, true],
  ['equals', { a: [1, 2] }, { a: [2, 1] }, true],
  ['in', [{ a: 1, b: true }], { b: 1, a: true }, false],
  ['not_in', [{ a: 1 }], { a: 2 }, false],
  ['in', { a: null }, 'a', false],
  ['in', { a: 'b' }, 'b', true],
  ['not_in', { a: 1 }, 'missing', false],
  ['in', { a: 1 }, ['a'], true],
  ['in', { a: 1 }, 'toString', true],
];

for (const [index, [operator, value, actual, allowed]] of cases.entries()) {
  test(`structured policy value ${index}: ${operator}`, () => {
    const result = decision(operator, value, { x: actual });
    assert.equal(result.allowed, allowed);
    assert.equal(result.citation === null, allowed);
  });
}

test('missing fields never match binary operators', () => {
  for (const operator of ['equals', 'not_equals', 'in', 'not_in']) {
    assert.equal(decision(operator, { a: 1 }, {}).citation, null);
  }
});

const PREDICATE_VALUE = 'document.policy_rules[0].versions[0].predicates[0].value';

test('a number that is not an exact integer is refused at its path', () => {
  for (const [value, context, path] of [
    [2.5, { x: 1 }, PREDICATE_VALUE],
    [[1, 2.5], { x: 1 }, `${PREDICATE_VALUE}[1]`],
    [{ b: 0.5, a: [1.5] }, { x: 1 }, `${PREDICATE_VALUE}[a][0]`],
    [2 ** 53, { x: 1 }, PREDICATE_VALUE],
    [1, { x: 2.5 }, 'request.context[x]'],
    [1, { x: { y: [0, 0.1] } }, 'request.context[x][y][1]'],
    [1, { x: -(2 ** 53) }, 'request.context[x]'],
  ]) {
    assert.throws(() => decision('equals', value, context), {
      name: 'CommerceInputError',
      message: `${path}: expected an exact integer`,
    });
  }
});

test('a whole float is the integer it spells', () => {
  const parsed = JSON.parse('{"value": [1, 2.0], "context": {"x": 2.0}}');
  assert.equal(decision('in', parsed.value, parsed.context).allowed, false);
  assert.equal(decision('equals', { a: [2] }, { x: { a: [2.0] } }).allowed, false);
});

test('a __proto__ key in a walked object stays an own key', () => {
  const value = JSON.parse('{"__proto__": 1}');
  assert.equal(decision('in', value, { x: '__proto__' }).allowed, false);
  assert.equal(decision('equals', value, { x: JSON.parse('{"__proto__": 1.0}') }).allowed, false);
});

test('membership in a value that holds nothing is refused once reached', () => {
  // An answer would let `not_in 5` allow everything. A rule nobody reaches still changes nothing.
  for (const operator of ['in', 'not_in']) {
    for (const value of [5, true]) {
      assert.throws(() => decision(operator, value, { x: 1 }), {
        name: 'CommerceInputError',
        message: 'document.policy_rules: an in/not_in predicate needs a list, object or string value',
      });
      assert.equal(decision(operator, value, {}).allowed, true);
    }
  }
});
