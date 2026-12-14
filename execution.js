/**
 * An execution plan derived from an already validated packing result.
 *
 * `docs/EXECUTION-PLAN.md` is the contract. A packing result answers *what goes where*; an
 * operator needs *what to do first, and why this carton*. This module turns the first into
 * the second and is built so that it cannot do anything else: it imports no solver and no
 * validator, holds no registry and reads no clock, so the same result yields the same plan
 * forever. It shares only the Python formatter (`pyfmt.js`) with the validator port, a leaf
 * that validates nothing, to spell a refused value as the reference does.
 *
 * Held to byte-identical output with `packvium.execution`, `Packvium\Execution\Plan` and
 * `packvium_core::execution`. The spelling they are compared on is RFC 8785
 * (`canonical-json.js`), which sorts keys by UTF-16 code units in every engine, so a key
 * outside the Basic Multilingual Plane no longer orders differently here.
 *
 * Two rules do the work, and both are about not quietly becoming a decision-maker.
 * Authoritative solver facts and human text are separated in the *output*, under `facts`
 * and `presentation`, and every presentation string names the fields it came from. A
 * placement is referenced by container index, `item_type`, `orientation` and
 * `position.*.ticks` -- never by `item_id`, which `conformance/canonical.py` drops as "an
 * instance count rather than a semantic property".
 */

import { canonicalJson } from './canonical-json.js';
import { floatRepr, pyStr, strRepr } from './pyfmt.js';

/** The plan's own format tag; not the packing schema's version, and it does not move with it. */
export const FORMAT = 'packvium-execution-plan/v1';

/**
 * What a `score` index means is a property of the request's objective, which this adapter
 * does not know. Naming an index it cannot explain would be inventing meaning.
 */
export const UNNAMED_AXIS = 'unnamed objective axis';

/** The adapter was handed something it cannot describe. */
export class ExecutionPlanError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ExecutionPlanError';
  }
}

// A score or a position is exact integers, a BigInt past 2^53 - 1 included. Anything else is
// refused, as Python refuses it, rather than truncated into a different number.
const exactInteger = (value, what) => {
  if (typeof value === 'bigint' || Number.isSafeInteger(value)) return value;
  throw new ExecutionPlanError(`${what} must be an exact integer, got ${strRepr(pythonStr(value))}`);
};

// Python's `str()` of a refused value. A refused number is spelled as the float the reference
// reads (`1.5`, `1e+16`). That is exact for a result read with `parseExact`, which keeps every
// long integer literal a BigInt; after plain `JSON.parse` a whole number past 2^53 - 1 is a
// float here too, refused where the reference would accept the integer.
const pythonStr = (value) => (typeof value === 'number' ? floatRepr(value) : pyStr(value ?? null));

// A result's or an alternative's score: absent or null reads as empty, a list as its exact
// integers, and anything else is refused rather than read as empty. O(n) in the entries.
const scores = (value) => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new ExecutionPlanError('score must be a list of exact integers');
  return value.map((entry) => exactInteger(entry, 'score'));
};

// The refusal every engine gives for a field the reference is built from, named by its path
// inside the placement, so a null axis and a missing tick each name the field that is wrong.
const missing = (path) =>
  new ExecutionPlanError(`placement is missing a field the reference is built from: '${path}'`);

const field = (holder, key, path) => {
  if (!Object.prototype.hasOwnProperty.call(holder, key) || holder[key] === undefined) throw missing(path);
  return holder[key];
};

// A JSON object; a null, a list or any other value is missing.
const object = (value, path) => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw missing(path);
  return value;
};

/**
 * A reference two languages agree on, for one placement in one container. Checked in the
 * reference's order: the placement, `position`, `item_type`, `orientation`, then each axis and
 * its `ticks`, so a placement broken twice is refused for the same field in every engine.
 */
export function placementReference(containerIndex, placement) {
  const position = object(field(object(placement, 'placement'), 'position', 'position'), 'position');
  const itemType = field(placement, 'item_type', 'item_type');
  const orientation = field(placement, 'orientation', 'orientation');
  const ticks = {};
  for (const axis of ['x', 'y', 'z']) {
    const holder = object(field(position, axis, `position.${axis}`), `position.${axis}`);
    // `ticks` is the exact integer; `value`, which the same `exactScalar` also carries, is
    // a rendering, and a reference built on it would depend on how a number was printed.
    ticks[axis] = exactInteger(field(holder, 'ticks', `position.${axis}.ticks`), `position.${axis}.ticks`);
  }
  return {
    container_index: containerIndex,
    item_type: itemType,
    orientation,
    position_ticks: ticks,
  };
}

/** How Python's `repr` spells the values a malformed `placement_id` can be. */
const reprOf = (value) => {
  if (value === null) return 'None';
  if (typeof value === 'boolean') return value ? 'True' : 'False';
  return typeof value === 'string' ? `'${value}'` : JSON.stringify(value);
};

/**
 * `placementReference` plus the result placement's `placement_id` (1.10), copied rather than
 * derived, when the result carries one. A canonical projection (a golden) has no ids, so its
 * plan keeps the bytes it always had.
 */
function stepReference(containerIndex, placement) {
  const reference = placementReference(containerIndex, placement);
  if (!Object.prototype.hasOwnProperty.call(placement, 'placement_id')) return reference;
  const identifier = placement.placement_id;
  if (typeof identifier !== 'string' || !identifier) {
    throw new ExecutionPlanError(`placement_id ${reprOf(identifier)} is not a non-empty string`);
  }
  return { ...reference, placement_id: identifier };
}

/**
 * The operator sequence for one container, or an honest absence of one.
 *
 * The engines compute a loading order from geometry this adapter never sees, so it is
 * injected. Falling back to the order placements happen to appear in would present an
 * artifact of how the solver walked its candidates as a safe order to lift boxes in.
 */
function steps(containerIndex, placements, loadingOrder) {
  if (loadingOrder === undefined) {
    return {
      order: 'unavailable',
      steps: placements.map((placement) => ({
        placement: stepReference(containerIndex, placement),
      })),
    };
  }
  const sorted = [...loadingOrder].sort((a, b) => a - b);
  const expected = placements.map((_, index) => index);
  if (sorted.length !== expected.length || sorted.some((v, i) => v !== expected[i])) {
    throw new ExecutionPlanError(
      `loading order for container ${containerIndex} is not a permutation of its `
      + `${placements.length} placements`);
  }
  return {
    order: 'loading',
    steps: loadingOrder.map((index, step) => ({
      sequence: step + 1,
      placement: stepReference(containerIndex, placements[index]),
    })),
  };
}

/**
 * The first index at which two score vectors differ, and by how much.
 *
 * Never a blended number. The portfolio compared these lexicographically, so the first
 * differing index *is* the decision; weighting the vector would replace a decision that was
 * made with one that was not.
 */
function firstDifference(winner, loser) {
  const shared = Math.min(winner.length, loser.length);
  for (let index = 0; index < shared; index += 1) {
    if (winner[index] !== loser[index]) {
      return {
        index,
        winner: winner[index],
        alternative: loser[index],
        difference: loser[index] - winner[index],
      };
    }
  }
  if (winner.length !== loser.length) {
    throw new ExecutionPlanError(
      'score vectors of different length cannot be compared lexicographically');
  }
  return null;
}

function alternativeOf(index, winnerScore, alternative) {
  const score = scores(alternative?.score);
  const difference = firstDifference(winnerScore, score);
  const summary = difference === null
    ? 'This option scored identically to the chosen one on every objective axis; '
      + 'the score does not record why one was taken.'
    : `This option differs first at objective axis ${difference.index} (${UNNAMED_AXIS}): `
      + `chosen ${difference.winner}, this ${difference.alternative}.`;
  return {
    facts: {
      alternative_index: index,
      score,
      status: alternative?.status ?? null,
      first_difference: difference,
    },
    // Deliberately not "it lost because it is taller". The solver recorded a score, not a
    // cause; naming a cause would be a claim nothing in the result supports.
    presentation: { summary, cites: ['score', 'alternatives[].score'] },
  };
}

/**
 * Derive the execution plan for one validated result.
 *
 * `loadingOrders` maps a container index to the engine-computed order its placements load
 * in, and is optional for the reason `steps` gives.
 */
export function buildExecutionPlan(request, result, { loadingOrders = {} } = {}) {
  if (result?.status === undefined || result.status === null) {
    throw new ExecutionPlanError('a result without a status is not a validated result');
  }
  const containers = result.containers ?? [];
  const winnerScore = scores(result.score);

  const planContainers = containers.map((container, index) => ({
    container_index: index,
    facts: {
      container_type: container.container_type ?? null,
      placement_count: (container.placements ?? []).length,
      volume_utilization: container.volume_utilization ?? null,
    },
    ...steps(index, container.placements ?? [], loadingOrders[index]),
  }));

  const unplaced = (result.unpacked_items ?? []).map((item) => ({
    facts: {
      item_type: item.item_type ?? null,
      reason: item.reason ?? null,
      // Carried through unchanged. Softening `observed` into "could not fit" would turn an
      // honest limit into a false certainty.
      proof_level: item.proof?.level ?? null,
      details: item.details ?? [],
    },
    presentation: {
      summary: `Not packed: ${item.reason ?? ''} (${item.proof?.level ?? ''}).`,
      cites: ['unpacked_items[].reason', 'unpacked_items[].proof.level'],
    },
  }));

  const alternatives = (result.alternatives ?? [])
    .map((alternative, index) => alternativeOf(index, winnerScore, alternative));

  return {
    format: FORMAT,
    objective: result.objective ?? null,
    facts: {
      status: result.status,
      score: winnerScore,
      feasibility: result.feasibility ?? null,
      optimality: result.optimality ?? null,
      container_count: containers.length,
    },
    containers: planContainers,
    // Often empty, and not for one reason. Four produce an empty list: the `fast` profile
    // runs a single solver, stops the start loop once the grid lattice packs
    // everything, only one start completed, or `alternatives: 1` -- the cap counts the
    // winner. Measured over the corpus, 165 of 399 requests do carry one, so this is not
    // the rare case an earlier draft of this comment claimed. An empty list is
    // well-formed and is never an error.
    alternatives,
    unplaced,
  };
}

/**
 * The one byte-comparable spelling of a plan: RFC 8785, shared with the operational artifact
 *. Objects are key-sorted and arrays keep their order, so steps are never reordered.
 *
 * Until 1.3.0 this was `JSON.stringify` over recursively sorted keys. That is the same bytes
 * for every plan an engine emits, but it wrote `null` for a non-finite number and escaped a
 * lone surrogate, where the canonical form refuses both with a `CanonicalJsonError`.
 */
export function canonicalPlanJson(plan) {
  return canonicalJson(plan);
}
