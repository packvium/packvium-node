/**
 * Scenario simulation and what-if comparison.
 *
 * `docs/INTELLIGENCE-API.md` is the contract and `packvium.simulation` the reference. A
 * scenario runs a fixed order corpus against one version pin -- an explicit, recorded set of
 * catalog, tariff and policy versions -- and records what happened, order by order. It prices,
 * validates and packs nothing itself: `runScenario` calls an injected evaluator, which in a
 * caller's code calls `pack` and the commerce functions. Given a deterministic evaluator, a
 * scenario replays to an equal result from its own pin and order ids.
 *
 * Two scenarios compare only when they ran the identical corpus, and the comparison is a
 * Pareto report per order (`pareto.js`), never a single blended number.
 */

import { CandidateResult, generateReport } from './pareto.js';
import {
  compareCodePoints, frozenList, isExactInteger, pythonRepr, requireInteger, sameCorpus, sameInteger,
} from './intelligence-support.js';

export { ProfileReport } from './pareto.js';

/** Base class for every scenario-domain error this module throws. */
export class ScenarioError extends Error {
  constructor(message) {
    super(message);
    this.name = new.target.name;
  }
}

/**
 * Baseline and treatment did not run the identical order corpus, in the same order: comparing
 * them would not isolate the effect of the version pin, so it is refused.
 */
export class MismatchedOrderCorpusError extends ScenarioError {
  constructor(message = 'baseline and treatment must have run the identical order corpus, in the same order') {
    super(message);
  }
}

const positive = (value) => value > 0;
// Rule ids are unique by the time this sorts, so the version never breaks a tie.
const comparePolicyPins = ([leftRule], [rightRule]) => compareCodePoints(leftRule, rightRule);
const PIN_FIELDS = ['catalogVersion', 'tariffVersion', 'policyVersion', 'solverVersion'];
const sameField = (left, right) => (left === null || right === null || typeof left === 'string'
  ? left === right : sameInteger(left, right));

/**
 * The exact configuration one scenario ran against. Every field is an explicit version, or
 * `null` when that registry was not consulted -- never "current", so a stored result replays
 * regardless of what any registry's history has grown to since. `policyVersions` is a list of
 * `[ruleId, version]` pairs, kept sorted.
 */
export class ScenarioVersionPin {
  constructor({
    catalogVersion = null, tariffVersion = null, policyVersion = null, policyVersions = [], solverVersion = null,
  } = {}) {
    const numeric = [
      ['catalog_version', catalogVersion], ['tariff_version', tariffVersion], ['policy_version', policyVersion],
    ];
    for (const [name, value] of numeric) if (value !== null) requireInteger(value, name);
    if (numeric.every(([, value]) => value === null) && solverVersion === null && policyVersions.length === 0) {
      throw new RangeError('a version pin must set at least one of its fields');
    }
    if (numeric.some(([, value]) => value !== null && !positive(value))) {
      throw new RangeError('version numbers must be positive');
    }
    if (policyVersions.some(([ruleId, version]) => !ruleId || !isExactInteger(version) || !positive(version))) {
      throw new RangeError('policy version pins require a rule id and positive version');
    }
    if (new Set(policyVersions.map(([ruleId]) => ruleId)).size !== policyVersions.length) {
      throw new RangeError('a version pin cannot name the same policy rule twice');
    }
    if (solverVersion !== null && !solverVersion) {
      throw new RangeError('solver_version must be non-empty when supplied');
    }
    this.catalogVersion = catalogVersion;
    this.tariffVersion = tariffVersion;
    this.policyVersion = policyVersion;
    this.policyVersions = Object.freeze(
      policyVersions.map((pin) => Object.freeze([pin[0], pin[1]])).sort(comparePolicyPins),
    );
    this.solverVersion = solverVersion;
    Object.freeze(this);
  }

  /** Field-by-field equality, as the reference's dataclass compares; a BigInt equals its number. O(policy pins). */
  equals(other) {
    return other instanceof ScenarioVersionPin
      && PIN_FIELDS.every((field) => sameField(this[field], other[field]))
      && this.policyVersions.length === other.policyVersions.length
      && this.policyVersions.every(([ruleId, version], index) => (
        ruleId === other.policyVersions[index][0] && sameInteger(version, other.policyVersions[index][1])
      ));
  }
}

/**
 * One order's outcome under one pin. `metrics` are Pareto axes the caller's evaluator measured
 * -- this module never computes or invents one -- and each is a finite number.
 */
export class OrderRunResult {
  constructor({ orderId, succeeded, metrics = {}, failureReason = null, artifact = null }) {
    if (!orderId) throw new RangeError('order_id is required');
    const entries = Object.entries(metrics);
    if (succeeded && entries.length === 0) throw new RangeError('a succeeded run must report at least one metric');
    if (!succeeded && !failureReason) throw new RangeError('a failed run must record a failure_reason');
    if (entries.some(([name]) => !name)) throw new RangeError('metric names must be non-empty');
    // A BigInt is finite, as Python's int is: one past 2^53 - 1 is refused by the comparison,
    // which names it, not here.
    if (entries.some(([, value]) => typeof value !== 'bigint' && (typeof value !== 'number' || !Number.isFinite(value)))) {
      throw new RangeError('metric values must be finite');
    }
    this.orderId = orderId;
    this.succeeded = Boolean(succeeded);
    this.metrics = Object.freeze(Object.fromEntries(entries));
    this.failureReason = failureReason;
    this.artifact = artifact;
    Object.freeze(this);
  }
}

/**
 * The complete record of one scenario: its pin, the corpus itself (not just its length) and
 * every order's raw outcome, retained in full.
 */
export class ScenarioResult {
  constructor({ scenarioId, versionPin, orderIds, runs }) {
    const ids = frozenList(orderIds);
    const recorded = frozenList(runs);
    if (!scenarioId) throw new RangeError('scenario_id is required');
    if (ids.length === 0) throw new RangeError('order_ids cannot be empty');
    if (recorded.length !== ids.length || recorded.some((run, index) => run.orderId !== ids[index])) {
      throw new RangeError('runs must correspond 1:1 to order_ids, in the same order');
    }
    this.scenarioId = scenarioId;
    this.versionPin = versionPin;
    this.orderIds = ids;
    this.runs = recorded;
    Object.freeze(this);
  }

  /** Orders that produced a usable outcome. O(o). */
  get succeededCount() {
    return this.runs.filter((run) => run.succeeded).length;
  }

  /** Orders that did not. O(o). */
  get failedCount() {
    return this.runs.length - this.succeededCount;
  }

  /** The fraction of orders that produced a usable outcome, always computed. O(o). */
  get confidence() {
    return this.succeededCount / this.runs.length;
  }

  /** The run recorded for `orderId`; an unknown order is a `ScenarioError`, never `undefined`. O(o). */
  rawArtifact(orderId) {
    const run = this.runs.find((candidate) => candidate.orderId === orderId);
    if (run === undefined) throw new ScenarioError(`no run recorded for order ${pythonRepr(orderId)}`);
    return run;
  }
}

/**
 * Run every order through the synchronous `evaluator(orderId, versionPin)`, in order. With a
 * deterministic evaluator, the same arguments reproduce an equal result. O(o) evaluator calls.
 */
export function runScenario(scenarioId, versionPin, orderIds, evaluator) {
  const ids = [...orderIds];
  const runs = ids.map((orderId) => evaluator(orderId, versionPin));
  return new ScenarioResult({ scenarioId, versionPin, orderIds: ids, runs });
}

/**
 * Compare two scenarios order by order: each order is its own profile, `baseline` and
 * `treatment` its two engines, so a caller sees which orders improved, regressed or traded off.
 * An order an arm failed on has no metrics for that arm and is reported from the other alone.
 * O(o) to pair the runs, then `generateReport`'s bound over o two-candidate profiles.
 */
export function compareScenarios(baseline, treatment, higherIsBetter) {
  if (!sameCorpus(baseline, treatment)) throw new MismatchedOrderCorpusError();
  const candidates = [];
  baseline.runs.forEach((baseRun, index) => {
    const treatRun = treatment.runs[index];
    const profile = baseRun.orderId;
    if (baseRun.succeeded) candidates.push(new CandidateResult({ profile, engine: 'baseline', metrics: baseRun.metrics }));
    if (treatRun.succeeded) candidates.push(new CandidateResult({ profile, engine: 'treatment', metrics: treatRun.metrics }));
  });
  return generateReport(candidates, higherIsBetter);
}
