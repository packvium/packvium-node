/**
 * A Pareto report over caller-supplied results, one per profile.
 *
 * `docs/INTELLIGENCE-API.md` is the contract and `packvium.pareto` the reference. A result
 * dominates another only when it is no worse on every named axis and strictly better on at
 * least one; a profile's report is the set nothing dominates, never a blended score. When
 * exactly one result survives it is the named winner; when several survive the report says
 * so (`winner` is `null`) instead of breaking the tie.
 *
 * Messages are the reference's, quoting ids with Python's `repr()`, and every list of names is
 * sorted by code point, as Python's `sorted()` orders text.
 */

import { own, pythonListRepr, pythonRepr, sortedText, frozenList } from './intelligence-support.js';

/** Base class for every error this module throws. */
export class ParetoReportError extends Error {
  constructor(message) {
    super(message);
    this.name = new.target.name;
  }
}

/**
 * A compared side lacks an axis `higherIsBetter` names: it would silently drop out of the
 * dominance comparison rather than be caught.
 */
export class InconsistentAxesError extends ParetoReportError {}

/**
 * A metric is `NaN`, which `>` and `<` both answer false for, so it would count as a tie and
 * let garbage onto the frontier. Infinities are allowed: they are ends of the number line.
 */
export class NonFiniteMetricError extends ParetoReportError {}

const isNaNMetric = (value) => typeof value === 'number' && Number.isNaN(value);

/** Refuse a `NaN` among one side's metrics, naming the side. O(axes). */
function refuseNaN(metrics, where) {
  // Axes in code-point order, so the axis named is the same however the object was built and
  // in every engine; a metric that is not a number is refused with the same class.
  for (const axis of sortedText(Object.keys(metrics))) {
    const value = metrics[axis];
    if (typeof value !== 'number' && typeof value !== 'bigint') {
      throw new NonFiniteMetricError(`${where}: metric ${pythonRepr(axis)} is not a number`);
    }
    if (isNaNMetric(value)) {
      throw new NonFiniteMetricError(`${where}: metric ${pythonRepr(axis)} is NaN and cannot be compared`);
    }
  }
}

/** One engine's result on one profile, already validated by the caller. */
export class CandidateResult {
  constructor({ profile, engine, metrics }) {
    if (!profile) throw new RangeError('profile is required');
    if (!engine) throw new RangeError('engine is required');
    if (!metrics || Object.keys(metrics).length === 0) throw new RangeError('metrics cannot be empty');
    // At construction, so `generateReport` inherits the guarantee without paying per pair.
    refuseNaN(metrics, `${engine} on profile ${profile}`);
    this.profile = profile;
    this.engine = engine;
    this.metrics = Object.freeze({ ...metrics });
    Object.freeze(this);
  }
}

/**
 * One profile's frontier. `winner` is set only when exactly one candidate survived; a genuine
 * trade-off leaves it `null` and lists every surviving engine in `paretoOptimal`.
 */
export class ProfileReport {
  constructor({ profile, paretoOptimal, dominated, winner = null }) {
    if (!profile) throw new RangeError('profile is required');
    if (winner !== null && !paretoOptimal.includes(winner)) {
      throw new RangeError('winner, when set, must be one of the Pareto-optimal engines');
    }
    if (winner !== null && paretoOptimal.length !== 1) {
      throw new RangeError('winner can only be set when exactly one candidate is Pareto-optimal');
    }
    this.profile = profile;
    this.paretoOptimal = frozenList(paretoOptimal);
    this.dominated = frozenList(dominated);
    this.winner = winner;
    Object.freeze(this);
  }
}

/**
 * Whether `a` dominates `b` on every axis `higherIsBetter` names. A missing axis is an
 * `InconsistentAxesError` and a `NaN` a `NonFiniteMetricError`, because a silent partial
 * comparison is worse than an explicit error. O(axes) time and space.
 */
export function dominates(a, b, higherIsBetter) {
  const axes = Object.keys(higherIsBetter);
  const missing = axes.filter((axis) => !own(a, axis) || !own(b, axis));
  if (missing.length > 0) {
    throw new InconsistentAxesError(`missing metric axis/axes: ${pythonListRepr(sortedText(missing))}`);
  }
  refuseNaN(a, 'left candidate');
  refuseNaN(b, 'right candidate');
  let atLeastAsGood = true;
  let strictlyBetterSomewhere = false;
  for (const axis of axes) {
    const higherWins = higherIsBetter[axis];
    const [left, right] = [a[axis], b[axis]];
    if (higherWins ? left < right : left > right) atLeastAsGood = false;
    if (higherWins ? left > right : left < right) strictlyBetterSomewhere = true;
  }
  return atLeastAsGood && strictlyBetterSomewhere;
}

const engines = (candidates, keep) => sortedText(candidates.filter((_, index) => keep(index)).map((c) => c.engine));

/** The public comparison, pair by pair: O(c^2 · axes). Its errors are the ones a caller sees. */
function pairwiseFrontier(candidates, higherIsBetter) {
  const dominatedAt = candidates.map((candidate) => candidates.some(
    (other) => other !== candidate && dominates(other.metrics, candidate.metrics, higherIsBetter),
  ));
  return [engines(candidates, (index) => !dominatedAt[index]), engines(candidates, (index) => dominatedAt[index])];
}

/** Whether every candidate carries every axis as a non-NaN number, so the prepared paths apply. */
function plainNumbers(candidates, axes) {
  return candidates.every((candidate) => axes.every(([axis]) => own(candidate.metrics, axis))
    && Object.values(candidate.metrics).every((value) => typeof value === 'number' && !Number.isNaN(value)));
}

// Lexicographic on oriented vectors with `<`, never subtraction: `Infinity - Infinity` is NaN.
function compareVectors(left, right) {
  for (let axis = 0; axis < left.length; axis += 1) {
    if (left[axis] < right[axis]) return -1;
    if (left[axis] > right[axis]) return 1;
  }
  return 0;
}

const sameVector = (left, right) => left.every((value, axis) => value === right[axis]);

/**
 * Two axes, minimised: sort by the vector and sweep once, O(c log c). A group sharing `x`
 * survives only at its least `y`, and only when that `y` beats every smaller `x`'s best.
 */
function twoAxisFrontier(vectors) {
  const ordered = vectors.map((_, index) => index).sort((i, j) => compareVectors(vectors[i], vectors[j]));
  const optimal = new Set();
  let bestY = null;
  let position = 0;
  while (position < ordered.length) {
    const [x, y] = vectors[ordered[position]];
    const survives = bestY === null || y < bestY;
    let end = position;
    while (end < ordered.length && vectors[ordered[end]][0] === x) {
      if (survives && vectors[ordered[end]][1] === y) optimal.add(ordered[end]);
      end += 1;
    }
    if (survives) bestY = y;
    position = end;
  }
  return optimal;
}

/**
 * One profile's split into non-dominated and dominated engines, each sorted. Two axes take the
 * sweep, O(c log c); other axis counts compare oriented vectors pairwise, O(c^2 · axes). A
 * candidate the comparison would refuse takes the public pairwise path, so the error is the one
 * `dominates` throws, in the reference's order.
 */
function paretoFrontier(candidates, higherIsBetter) {
  const axes = Object.entries(higherIsBetter);
  if (candidates.length < 2 || !plainNumbers(candidates, axes)) return pairwiseFrontier(candidates, higherIsBetter);
  const vectors = candidates.map((candidate) => axes.map(
    ([axis, higher]) => (higher ? -candidate.metrics[axis] : candidate.metrics[axis]),
  ));
  const optimal = axes.length === 2 ? twoAxisFrontier(vectors) : new Set(vectors
    .map((vector, index) => [vector, index])
    .filter(([vector]) => !vectors.some((other) => !sameVector(other, vector)
      && other.every((value, axis) => value <= vector[axis])))
    .map(([, index]) => index));
  return [engines(candidates, (index) => optimal.has(index)), engines(candidates, (index) => !optimal.has(index))];
}

/**
 * One `ProfileReport` per distinct profile, sorted by profile name. `higherIsBetter` must name
 * every axis's direction: guessing one would silently invert the report. O(c log c) per profile
 * with two axes, O(c^2 · axes) otherwise; O(c) space.
 */
export function generateReport(candidates, higherIsBetter) {
  if (Object.keys(higherIsBetter).length === 0) {
    throw new RangeError('higher_is_better must name at least one metric axis');
  }
  const byProfile = new Map();
  for (const candidate of candidates) {
    if (!byProfile.has(candidate.profile)) byProfile.set(candidate.profile, []);
    byProfile.get(candidate.profile).push(candidate);
  }
  return Object.freeze(sortedText(byProfile.keys()).map((profile) => {
    const group = byProfile.get(profile);
    if (new Set(group.map((candidate) => candidate.engine)).size !== group.length) {
      throw new ParetoReportError(`profile ${pythonRepr(profile)} has more than one result for the same engine`);
    }
    const [paretoOptimal, dominated] = paretoFrontier(group, higherIsBetter);
    const winner = paretoOptimal.length === 1 ? paretoOptimal[0] : null;
    return new ProfileReport({ profile, paretoOptimal, dominated, winner });
  }));
}
