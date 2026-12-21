/**
 * Dominance and the report built from it, ported from packvium-python/tests/test_pareto.py.
 *
 * The module's one job: never collapse a trade-off into a single number. A result dominates
 * another only when it is no worse on every named axis and strictly better on at least one,
 * and when two results survive that, the report says so instead of picking.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CandidateResult, InconsistentAxesError, NonFiniteMetricError, ParetoReportError, ProfileReport, dominates,
  generateReport,
} from '@packvium/engine/pareto.js';

import { oneBoxScore } from './one-box-score.mjs';

// Cost is cheaper-is-better, utilisation higher-is-better. Both directions are mandatory.
const DIRECTIONS = { cost: false, utilisation: true };

const candidate = (engine, cost, utilisation, profile = 'balanced') => new CandidateResult({
  profile, engine, metrics: { cost, utilisation },
});

test('better on both axes dominates', () => {
  assert.equal(dominates({ cost: 8, utilisation: 0.9 }, { cost: 10, utilisation: 0.7 }, DIRECTIONS), true);
});

test('worse on both axes does not', () => {
  assert.equal(dominates({ cost: 12, utilisation: 0.6 }, { cost: 10, utilisation: 0.7 }, DIRECTIONS), false);
});

test('a genuine trade-off dominates in neither direction', () => {
  const cheap = { cost: 8, utilisation: 0.6 };
  const dense = { cost: 12, utilisation: 0.9 };
  assert.equal(dominates(cheap, dense, DIRECTIONS), false);
  assert.equal(dominates(dense, cheap, DIRECTIONS), false);
});

test('identical metrics dominate in neither direction', () => {
  const same = { cost: 10, utilisation: 0.8 };
  assert.equal(dominates(same, { ...same }, DIRECTIONS), false);
});

test('equal on one axis and better on the other dominates', () => {
  assert.equal(dominates({ cost: 10, utilisation: 0.9 }, { cost: 10, utilisation: 0.8 }, DIRECTIONS), true);
});

test('direction is read from the map rather than guessed', () => {
  const [low, high] = [{ cost: 8 }, { cost: 12 }];
  assert.equal(dominates(low, high, { cost: false }), true);
  assert.equal(dominates(high, low, { cost: true }), true);
});

test('an axis missing from either side is refused', () => {
  assert.throws(() => dominates({ cost: 8 }, { cost: 10, utilisation: 0.7 }, DIRECTIONS),
    { name: 'InconsistentAxesError', message: "missing metric axis/axes: ['utilisation']" });
  assert.throws(() => dominates({ cost: 8, utilisation: 0.9 }, { cost: 10 }, DIRECTIONS), InconsistentAxesError);
});

test('an axis absent from the direction map is simply not compared', () => {
  assert.equal(dominates({ cost: 8, weight: 99 }, { cost: 10, weight: 1 }, { cost: false }), true);
});

test('a NaN on either side is refused rather than counted equal', () => {
  assert.throws(() => dominates({ cost: NaN }, { cost: 1 }, { cost: false }),
    { name: 'NonFiniteMetricError', message: "left candidate: metric 'cost' is NaN and cannot be compared" });
  assert.throws(() => dominates({ cost: 1 }, { cost: NaN }, { cost: false }),
    { message: "right candidate: metric 'cost' is NaN and cannot be compared" });
});

test('a metric that is not a number is refused by name, as in every engine', () => {
  for (const value of ['10', null, true, undefined, {}]) {
    assert.throws(() => dominates({ cost: value }, { cost: 1 }, { cost: false }),
      { name: 'NonFiniteMetricError', message: "left candidate: metric 'cost' is not a number" });
  }
  assert.throws(() => new CandidateResult({ profile: 'p', engine: 'a', metrics: { cost: '1' } }),
    { name: 'NonFiniteMetricError', message: "a on profile p: metric 'cost' is not a number" });
});

test('the refusal names the first bad axis in code-point order, however the object was built', () => {
  const bad = { b: NaN, '\u{1F600}': NaN, '\uFF5E': NaN, 10: NaN };
  const good = { b: 1, '\u{1F600}': 1, '\uFF5E': 1, 10: 1 };
  assert.throws(() => dominates(bad, good, { b: true }), { message: "left candidate: metric '10' is NaN and cannot be compared" });
  delete bad[10]; delete bad.b;
  assert.throws(() => dominates(bad, good, { '\uFF5E': true }), { message: /metric '\uFF5E' is NaN/u });
});

test('infinities compare as the ends of the number line', () => {
  assert.equal(dominates({ cost: 5 }, { cost: Infinity }, { cost: false }), true);
  assert.equal(dominates({ cost: Infinity }, { cost: 5 }, { cost: false }), false);
  assert.equal(dominates({ cost: Infinity }, { cost: Infinity }, { cost: false }), false);
});

test('one dominant candidate becomes the named winner', () => {
  const reports = generateReport([candidate('python', 10, 0.7), candidate('php', 8, 0.9)], DIRECTIONS);
  assert.equal(reports.length, 1);
  assert.equal(reports[0].winner, 'php');
  assert.deepEqual(reports[0].paretoOptimal, ['php']);
  assert.deepEqual(reports[0].dominated, ['python']);
});

test('a trade-off leaves no winner and lists both', () => {
  const [report] = generateReport([candidate('python', 8, 0.6), candidate('php', 12, 0.9)], DIRECTIONS);
  assert.equal(report.winner, null);
  assert.deepEqual(report.paretoOptimal, ['php', 'python']);
  assert.deepEqual(report.dominated, []);
});

test('a single candidate is optimal by default', () => {
  const [report] = generateReport([candidate('python', 10, 0.7)], DIRECTIONS);
  assert.deepEqual(report.paretoOptimal, ['python']);
  assert.equal(report.winner, 'python');
});

test('three candidates split into frontier and dominated', () => {
  const [report] = generateReport([
    candidate('cheap', 8, 0.6), candidate('dense', 12, 0.9), candidate('worse', 14, 0.5),
  ], DIRECTIONS);
  assert.deepEqual(report.paretoOptimal, ['cheap', 'dense']);
  assert.deepEqual(report.dominated, ['worse']);
  assert.equal(report.winner, null);
});

test('each profile gets its own report sorted by name', () => {
  const reports = generateReport([
    candidate('python', 10, 0.7, 'quality'), candidate('php', 8, 0.9, 'fast'),
  ], DIRECTIONS);
  assert.deepEqual(reports.map((report) => report.profile), ['fast', 'quality']);
});

test('frontier and dominated are each sorted', () => {
  const forward = generateReport([candidate('zeta', 8, 0.6), candidate('alpha', 12, 0.9)], DIRECTIONS);
  const reverse = generateReport([candidate('alpha', 12, 0.9), candidate('zeta', 8, 0.6)], DIRECTIONS);
  assert.deepEqual(forward[0].paretoOptimal, ['alpha', 'zeta']);
  assert.deepEqual(reverse[0].paretoOptimal, ['alpha', 'zeta']);
});

test('names sort by code point, as Python orders text, not by UTF-16 unit', () => {
  // `Array.prototype.sort` puts the astral U+1F680 (lead unit 0xD83D) before U+FF21.
  const [report] = generateReport([candidate('🚀', 8, 0.6), candidate('Ａ', 12, 0.9)], DIRECTIONS);
  assert.deepEqual(report.paretoOptimal, ['Ａ', '🚀']);
  const reports = generateReport([candidate('x', 1, 1, '🚀'), candidate('x', 1, 1, 'Ａ')], DIRECTIONS);
  assert.deepEqual(reports.map((entry) => entry.profile), ['Ａ', '🚀']);
});

test('no candidates produces no reports', () => {
  assert.deepEqual(generateReport([], DIRECTIONS), []);
});

test('two results for one engine in one profile are refused', () => {
  assert.throws(() => generateReport([candidate('python', 10, 0.7), candidate('python', 8, 0.9)], DIRECTIONS),
    { name: 'ParetoReportError', message: "profile 'balanced' has more than one result for the same engine" });
});

test('an empty direction map is refused', () => {
  assert.throws(() => generateReport([candidate('python', 10, 0.7)], {}),
    { name: 'RangeError', message: 'higher_is_better must name at least one metric axis' });
});

test('a NaN candidate cannot reach the frontier', () => {
  assert.throws(() => generateReport([candidate('python', 10, 0.7), candidate('broken', NaN, NaN)], DIRECTIONS),
    { name: 'NonFiniteMetricError', message: "broken on profile balanced: metric 'cost' is NaN and cannot be compared" });
});

test('the domain errors share one base', () => {
  assert.ok(new InconsistentAxesError('x') instanceof ParetoReportError);
  assert.ok(new NonFiniteMetricError('x') instanceof ParetoReportError);
});

test('a winner must be on the frontier', () => {
  assert.throws(() => new ProfileReport({ profile: 'fast', paretoOptimal: ['php'], dominated: ['python'], winner: 'python' }),
    { name: 'RangeError', message: 'winner, when set, must be one of the Pareto-optimal engines' });
});

test('a winner cannot be named when two survive', () => {
  assert.throws(() => new ProfileReport({ profile: 'fast', paretoOptimal: ['php', 'python'], dominated: [], winner: 'php' }),
    { message: 'winner can only be set when exactly one candidate is Pareto-optimal' });
});

test('no winner alongside a frontier of two is well formed', () => {
  const report = new ProfileReport({ profile: 'fast', paretoOptimal: ['php', 'python'], dominated: [] });
  assert.equal(report.winner, null);
});

test('a report and its candidate are frozen', () => {
  const entry = candidate('python', 10, 0.7);
  assert.throws(() => { entry.metrics.cost = 1; }, TypeError);
  const [report] = generateReport([entry], DIRECTIONS);
  assert.throws(() => { report.paretoOptimal.push('php'); }, TypeError);
});

test('a candidate the fast paths cannot read takes the public comparison', () => {
  // A BigInt metric is exact but not a plain number, so the report compares pair by pair.
  const [report] = generateReport([
    new CandidateResult({ profile: 'p', engine: 'a', metrics: { cost: 1n } }),
    new CandidateResult({ profile: 'p', engine: 'b', metrics: { cost: 0 } }),
  ], { cost: false });
  assert.deepEqual(report.paretoOptimal, ['b']);
  assert.throws(() => generateReport([
    new CandidateResult({ profile: 'p', engine: 'a', metrics: { cost: 1 } }),
    new CandidateResult({ profile: 'p', engine: 'b', metrics: { weight: 1 } }),
  ], { cost: false }), InconsistentAxesError);
});

/** Mulberry32, a fixed-seed 32-bit generator: the generated scenes are the same on every run. */
function generator(seed) {
  let state = seed >>> 0;
  return (bound) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) % bound;
  };
}

test('prepared frontiers match independent pairwise comparison', () => {
  const next = generator(914);
  // The exact range's own edges: an integral metric past them is refused (D-6).
  const values = [-Infinity, -Number.MAX_SAFE_INTEGER, -1, -0, 0, 1, Number.MAX_SAFE_INTEGER, Infinity];
  for (const dimension of [1, 2, 3, 5]) {
    for (let scene = 0; scene < 30; scene += 1) {
      const directions = {};
      for (let axis = 0; axis < dimension; axis += 1) directions[`axis${axis}`] = next(2) === 1;
      const candidates = Array.from({ length: 2 + scene * 2 }, (_, index) => {
        const metrics = {};
        for (const axis of Object.keys(directions)) metrics[axis] = values[next(values.length)];
        return new CandidateResult({ profile: 'p', engine: String(index), metrics });
      });
      const optimal = candidates.filter((entry) => !candidates.some(
        (other) => other !== entry && dominates(other.metrics, entry.metrics, directions),
      )).map((entry) => entry.engine);
      const expected = [...optimal].sort();
      const [report] = generateReport(candidates, directions);
      assert.deepEqual(report.paretoOptimal, expected);
      assert.deepEqual(report.dominated, candidates.map((entry) => entry.engine).filter((engine) => !optimal.includes(engine)).sort());
      assert.deepEqual(generateReport([...candidates].reverse(), directions), [report]);
    }
  }
});

//, the owner's decision of 2026-12-19: every finite metric is admitted and compared by exact
// value. This replaces 's "a number integral past the exact range is refused by value" test, which
// pinned the refusal of 2 ** 53, 1e300 and 3628738960000000000 as a Number.
test('every finite metric is admitted as given, a Number or a BigInt past the range included', () => {
  const score = oneBoxScore()[1];
  assert.equal(score, 3628738960000000000n);
  for (const value of [2n ** 53n, -(2n ** 53n), 2n ** 53n + 1n, -(2n ** 53n) - 1n, score, score + 1n, 2n ** 63n - 1n,
    2 ** 53, -(2 ** 53), 1e300, Number(score), Number.MAX_SAFE_INTEGER, 0.5, Infinity, -Infinity]) {
    assert.equal(new CandidateResult({ profile: 'fast', engine: 'test', metrics: { cost: value } }).metrics.cost, value);
  }
});

test('values are ordered by exact value across Number and BigInt', () => {
  const lowerIsBetter = { cost: false };
  const pairs = [[2n ** 53n - 1n, 2n ** 53n], [2n ** 53n, 2n ** 53n + 1n], [-(2n ** 53n) - 1n, -(2n ** 53n)],
    [3628738960000000000n, 3628738960000000001n], [2n ** 53n - 1n, 3628738960000000000n],
    [Number.MAX_SAFE_INTEGER, 2n ** 53n], [-(2n ** 53n), -Number.MAX_SAFE_INTEGER],
    // A Number against a BigInt: the float is exact, so the order is the mathematical one.
    [2 ** 53, 2n ** 53n + 1n], [-(2n ** 53n) - 1n, -(2 ** 53)], [Number(3628738960000000000n), 3628738960000000001n],
    [3628738959999999999n, Number(3628738960000000000n) + 1024], [2 ** 53, 2 ** 54], [0.5, 1n], [2.5, 2n ** 53n + 1n],
    [2n ** 53n + 1n, Infinity], [-Infinity, -(2n ** 53n) - 1n]];
  for (const [smaller, larger] of pairs) {
    assert.equal(dominates({ cost: smaller }, { cost: larger }, lowerIsBetter), true, `${smaller} < ${larger}`);
    assert.equal(dominates({ cost: larger }, { cost: smaller }, lowerIsBetter), false);
    assert.equal(dominates({ cost: larger }, { cost: larger }, lowerIsBetter), false);
  }
});

test('a Number equal to a BigInt ties it', () => {
  for (const [integer, number] of [[2n ** 60n, 2 ** 60], [3628738960000000000n, 3628738960000000000], [5n, 5],
    [-(2n ** 53n), -(2 ** 53)]]) {
    assert.equal(dominates({ cost: integer }, { cost: number }, { cost: false }), false);
    assert.equal(dominates({ cost: number }, { cost: integer }, { cost: false }), false);
  }
});

test('a report ranks by the exact BigInt', () => {
  const [report] = generateReport([
    new CandidateResult({ profile: 'p', engine: 'a', metrics: { cost: 3628738960000000001n } }),
    new CandidateResult({ profile: 'p', engine: 'b', metrics: { cost: 3628738960000000000n } }),
  ], { cost: false });
  assert.deepEqual([report.paretoOptimal, report.dominated, report.winner], [['b'], ['a'], 'b']);
});

test('a non-number beside a BigInt past the range names the first axis in code-point order', () => {
  assert.throws(() => new CandidateResult({ profile: 'p', engine: 'e', metrics: { b: 3628738960000000000n, a: 'bad' } }),
    { name: 'NonFiniteMetricError', message: "e on profile p: metric 'a' is not a number" });
});

