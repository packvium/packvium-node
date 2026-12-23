/**
 * The request, read independently of the engine's own model (the reference's `ItemSpec`,
 * `ContainerSpec` and `MachineSpec`).
 */

import { BOX_ROTATIONS, ROTATIONS, UPRIGHT_ROTATIONS, cuboid } from './geometry.js';
import {
  PyDict, at, compareCodePoints, flag, field, getNull, getOr, hashKey, int, isDict, list, optInt, pyEq, pyInt, text, truthy,
  wholeField,
} from './json.js';
import { ratioPpm } from './num.js';
import { contract, shape } from './outcome.js';
import { LENGTH, WEIGHT, dimensions, ratioOf, toTicks } from './units.js';

/** The six axis-aligned exit directions a placement could be slid out through. */
export const EXIT_DIRECTIONS = Object.freeze(['+x', '-x', '+y', '-y', '+z', '-z']);

/** `ROTATIONS[orientation]`. */
export function rotationAxes(orientation) {
  const found = ROTATIONS.find(([name]) => name === orientation);
  if (found === undefined) throw shape(`unknown orientation ${JSON.stringify(orientation)}`);
  return found[1];
}

/** `orientation in ROTATIONS`, for any document value; an unhashable one is Python's `TypeError`. */
export function isRotation(orientation) {
  hashKey(orientation);
  return typeof orientation === 'string' && ROTATIONS.some(([name]) => name === orientation);
}

/** `value in tags` for a frozenset of strings; an unhashable value is Python's `TypeError`. */
export function holds(tags, value) {
  hashKey(value);
  return typeof value === 'string' && tags.has(value);
}

export function intersectsTags(left, right) {
  for (const tag of left) {
    if (right.has(tag)) return true;
  }
  return false;
}

/** `sorted(tags)`, by code point. */
export const sortedTags = (tags) => Array.from(tags).sort(compareCodePoints);

export const allows = (spec, orientation) => spec.allowedRotations.some((allowed) => pyEq(allowed, orientation));

export function rotated(spec, orientation) {
  const axes = rotationAxes(orientation);
  return [spec.dimensions[axes[0]], spec.dimensions[axes[1]], spec.dimensions[axes[2]]];
}

/** `frozenset(value)` of a request's tag list. The contract's tags are strings. */
function tagSet(value, what) {
  return new Set(list(value, what).map((tag) => text(tag, what)));
}

/** `None if raw.get(key) is None else read(raw[key])`. */
function optional(raw, key, read) {
  const value = getNull(raw, key);
  return value === null ? null : read(value);
}

const weightTicks = (value) => toTicks(value, 'g', WEIGHT);

/**
 * The codes an item may be placed in: its list, or the six legacy codes, narrowed to the upright
 * ones under `keep_upright`. A signed code counts only on a hull -- the engines refuse it
 * anywhere else -- so a box placed in one reads as a forbidden rotation (1.10).
 */
function allowedRotations(raw, keepUpright) {
  const listed = getNull(raw, 'allowed_rotations');
  let rotations = listed === null ? BOX_ROTATIONS.slice() : list(listed, 'allowed_rotations').slice();
  if (!pyEq(getNull(raw, 'shape_type'), 'convex_hull')) {
    rotations = rotations.filter((code) => BOX_ROTATIONS.some((name) => pyEq(code, name)));
  }
  if (keepUpright) rotations = rotations.filter((code) => UPRIGHT_ROTATIONS.some((name) => pyEq(code, name)));
  return rotations;
}

function hullVertices(value, unit) {
  return list(value, 'hull_vertices').map((vertex) => ['x', 'y', 'z'].map((axis) => toTicks(at(vertex, axis), unit, LENGTH)));
}

function parseItem(raw, unit, index) {
  const owner = `items[${index}]`;
  const keepUpright = flag(raw, 'keep_upright', false, owner);
  const stackable = flag(raw, 'stackable', true, owner);
  const mustBeOnFloor = flag(raw, 'must_be_on_floor', false, owner);
  const rotations = allowedRotations(raw, keepUpright);
  if (rotations.length === 0) {
    throw contract(`${owner}.allowed_rotations must allow at least one rotation after keep_upright`);
  }
  const groups = getNull(raw, 'accepts_stacking_groups');
  return Object.freeze({
    allowedRotations: rotations,
    id: text(at(raw, 'id'), 'an item id'),
    dimensions: dimensions(at(raw, 'dimensions'), unit),
    weight: weightTicks(field(raw, 'weight', 0)),
    quantity: wholeField(raw, 'quantity', 1n, owner),
    stackable,
    mustBeOnFloor,
    maxTopLoad: optional(raw, 'max_top_load', weightTicks),
    minimumSupportRatio: ratioOf(field(raw, 'minimum_support_ratio', 0)),
    tags: tagSet(field(raw, 'tags', []), 'tags'),
    eligibleContainerTags: tagSet(field(raw, 'eligible_container_tags', []), 'eligible_container_tags'),
    maxStackedItems: wholeField(raw, 'max_stacked_items', null, owner),
    groundContactRule: getNull(raw, 'ground_contact_rule'),
    nestingHeight: optional(raw, 'nesting_height', (value) => toTicks(value, unit, LENGTH)),
    incompatibleTags: tagSet(field(raw, 'incompatible_tags', []), 'incompatible_tags'),
    stopIndex: wholeField(raw, 'stop_index', null, owner),
    value: wholeField(raw, 'value', null, owner),
    shapeType: getOr(raw, 'shape_type', 'rigid_cuboid'),
    hullVertices: optional(raw, 'hull_vertices', (value) => hullVertices(value, unit)),
    // The solvers' ratio rule, applied once: floor(ratio * 1000000 + 0.5) on the double.
    compressionRatioPpm: optional(raw, 'compression_ratio', (value) => ratioPpm(ratioOf(value))),
    maxCompressionPressureKpa: optInt(getNull(raw, 'max_compression_pressure_kpa'), 'max_compression_pressure_kpa'),
    stackingGroup: getNull(raw, 'stacking_group'),
    acceptsStackingGroups: truthy(groups) ? tagSet(groups, 'accepts_stacking_groups') : new Set(),
  });
}

/** The request's item types by id, in request order; a repeated id keeps its first place. */
export function parseItems(request, unit) {
  const items = new PyDict();
  for (const [index, raw] of list(at(request, 'items'), 'request.items').entries()) {
    const spec = parseItem(raw, unit, index);
    items.set(at(raw, 'id'), spec);
  }
  return items;
}

function accessDirections(raw) {
  const declared = list(field(raw, 'access_directions', []), 'access_directions');
  declared.forEach(hashKey);
  return EXIT_DIRECTIONS.filter((direction) => declared.some((value) => value === direction));
}

function obstacles(raw, unit) {
  const boxes = [];
  for (const obstacle of list(field(raw, 'obstacles', []), 'obstacles')) {
    const additional = list(field(obstacle, 'additional_boxes', []), 'additional_boxes');
    for (const component of [obstacle, ...additional]) {
      const origin = getOr(component, 'origin', {});
      const [length, width, height] = dimensions(at(component, 'dimensions'), unit);
      const [x, y, z] = ['x', 'y', 'z'].map((axis) => toTicks(getOr(origin, axis, 0), unit, LENGTH));
      boxes.push(cuboid(x, y, z, length, width, height));
    }
  }
  return boxes;
}

/** `{str(tag): int(limit)}`, then sorted by tag as the reference iterates it. */
function tagLimits(raw) {
  const declared = field(raw, 'tag_limits', {});
  if (!isDict(declared)) throw shape('tag_limits must be an object');
  return Object.keys(declared)
    .map((tag) => [tag, pyInt(declared[tag], 'tag_limits')])
    .sort(([left], [right]) => compareCodePoints(left, right));
}

function parseMachine(raw, unit) {
  const sides = (name) => {
    const value = getNull(raw, name);
    return value === null ? [0n, 0n, 0n] : dimensions(value, unit);
  };
  const price = getNull(raw, 'cost_per_square_metre_minor');
  return Object.freeze({
    minimum: sides('minimum'),
    increment: sides('increment'),
    pricePerSquareMetreMinor: truthy(price) ? int(price, 'cost_per_square_metre_minor') : 0n,
    tarePerSquareMetre: optional(raw, 'tare_per_square_metre', weightTicks) ?? 0n,
    allowance: sides('outer_allowance'),
  });
}

function axles(value, unit) {
  return list(value, 'axles').map((axle) => Object.freeze({
    position: toTicks(at(axle, 'position'), unit, LENGTH),
    maxLoad: optional(axle, 'max_load', weightTicks),
  }));
}

/** A pallet's solving frame and the deck `[x, y, length, width]` inside it, else the declared size. */
function frameAndDeck(declared, limit, unit) {
  if (limit === null) return [declared, null];
  const overhangX = toTicks(at(limit, 'length'), unit, LENGTH);
  const overhangY = toTicks(at(limit, 'width'), unit, LENGTH);
  return [[declared[0] + 2n * overhangX, declared[1] + 2n * overhangY, declared[2]],
    Object.freeze([overhangX, overhangY, declared[0], declared[1]])];
}

/** A gusseted bag's side or bottom gusset depth in ticks, else 0n. */
function gusset(boundary, name, unit) {
  if (boundary === null) return 0n;
  const depth = getNull(boundary, name);
  return depth === null ? 0n : toTicks(depth, unit, LENGTH);
}

/**
 * How a bag's package of extents `(a, b, c)` breaks a loop of film, or null.
 *
 * Lying flat on an `L x W` bag: `2(a + c) <= 2L + K` and `b + c <= W + G`. Standing in its
 * `W x H x L` frame: `2(b + c) <= 2L + K` and `a + b <= W + G` (1.10). `G`
 * and `K` are the side and bottom gussets, 0n where none is declared.
 */
export function girthBreach(spec, a, b, c) {
  const [length, width] = spec.standing ? [spec.inner[2], spec.inner[0]] : [spec.inner[0], spec.inner[1]];
  const [along, across] = spec.standing ? [b + c, a + b] : [a + c, b + c];
  if (2n * along <= 2n * length + spec.bottomGusset && across <= width + spec.sideGusset) return null;
  const sums = spec.standing
    ? `b + c = ${b + c}, a + b = ${a + b}, standing, length ${length}, width ${width}`
    : `a + c = ${a + c}, b + c = ${b + c}, flat size ${length} x ${width}`;
  return sums + (spec.sideGusset ? `, side gusset ${spec.sideGusset}` : '')
    + (spec.bottomGusset ? `, bottom gusset ${spec.bottomGusset}` : '');
}

function parseContainer(raw, unit) {
  const boundary = getNull(raw, 'deformable_boundary');
  const standing = boundary !== null && getNull(boundary, 'orientation') === 'standing';
  const declared = dimensions(at(raw, 'inner_dimensions'), unit);
  // A standing bag's placements are in its `W x H x L` frame, which `inner` then is.
  const [inner, deck] = frameAndDeck(standing ? [declared[1], declared[2], declared[0]] : declared,
    getNull(raw, 'pallet_overhang_limit'), unit);
  return Object.freeze({
    id: at(raw, 'id'),
    inner,
    accessDirections: accessDirections(raw),
    outer: optional(raw, 'outer_dimensions', (value) => dimensions(value, unit)),
    costMinor: wholeField(raw, 'cost_minor', 0n, 'container'),
    maxPayload: optional(raw, 'max_payload', weightTicks),
    maxItems: wholeField(raw, 'max_items', null, 'container'),
    quantity: wholeField(raw, 'quantity', null, 'container'),
    obstacles: obstacles(raw, unit),
    tags: tagSet(field(raw, 'tags', []), 'tags'),
    tagLimits: tagLimits(raw),
    voidFillReserveRatio: ratioOf(field(raw, 'void_fill_reserve_ratio', 0)),
    tareWeight: weightTicks(field(raw, 'tare_weight', 0)),
    axles: optional(raw, 'axles', (value) => axles(value, unit)),
    maxStackDensity: optional(raw, 'max_stack_density', weightTicks),
    rateTable: getNull(raw, 'rate_table'),
    flatBag: boundary !== null,
    // 1.10: a gusseted bag's side gusset depth G in ticks, widening the width girth to
    // b + c <= W + G; 0n for a flat bag and every rigid container.
    sideGusset: gusset(boundary, 'side_gusset_depth', unit),
    // Its bottom gusset depth K, lengthening the length girth to 2(a + c) <= 2L + K;
    // 0n where none is declared.
    bottomGusset: gusset(boundary, 'bottom_gusset_depth', unit),
    // A bag standing on its bottom gusset, whose `inner` is then `W x H x L`.
    standing,
    reportsAchievedExtent: getNull(raw, 'deformable_boundary') !== null || getNull(raw, 'made_to_measure') !== null
      || deck !== null,
    madeToMeasure: optional(raw, 'made_to_measure', (machine) => parseMachine(machine, unit)),
    // The weight-bearing deck inside a pallet's frame, which `inner` then is; else null.
    deck,
  });
}

/** The request's container types by id, in request order. */
export function parseContainers(request, unit) {
  const containers = new PyDict();
  for (const raw of list(at(request, 'containers'), 'request.containers')) {
    containers.set(at(raw, 'id'), parseContainer(raw, unit));
  }
  return containers;
}

export const volumeOf = (container) => container.inner[0] * container.inner[1] * container.inner[2];
