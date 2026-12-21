/**
 * What the six intelligence modules share: Python's spelling of a quoted value, code-point
 * order, and the integer and option guards a dataclass's type annotations give the reference.
 *
 * The reference interpolates caller-supplied ids into its messages with `repr()`, so a message
 * here quotes them the same way, character for character. Text is sorted by code point, as
 * Python's `sorted()` does; `Array.prototype.sort` compares UTF-16 code units and puts an
 * astral character before U+FF21.
 *
 * Package-internal: published in `files` because the intelligence modules import it, absent
 * from `exports` on purpose.
 */

import { compareCodePoints } from './commerce-model.js';
import { list, pyRepr, strRepr } from './pyfmt.js';

export { compareCodePoints };

/**
 * Python's `repr()`, from the validator port's formatter: text single-quoted unless it holds a
 * single quote and no double quote, with the reference's escapes for every code point Python
 * 3.11's `str.isprintable` rejects (an embedded Unicode 14.0.0 table, not the runtime's). An
 * absent value is `None`. O(length).
 */
export const pythonRepr = (value) => pyRepr(value ?? null);

/** Python's `repr()` of a list of strings, `['a', 'b']`. O(total length). */
export const pythonListRepr = (values) => list(values.map(strRepr));

/** A sorted copy, by code point as Python's `sorted()` orders str. O(n log n) comparisons. */
export function sortedText(values) {
  return [...values].sort(compareCodePoints);
}

/**
 * Whether `value` is an integer this layer can hold exactly: a safe integer number, or a
 * BigInt for anything past 2^53 - 1, where a number has already lost digits.
 */
export function isExactInteger(value) {
  return typeof value === 'bigint' || Number.isSafeInteger(value);
}

const MAX_EXACT = 2n ** 53n - 1n;

/**
 * A number as the admission commerce and revisions use reads it (D-6): an exact BigInt within
 * plus or minus 2^53 - 1 is the number it is and `-0` is `0`, so identical content compares
 * identical. A BigInt past that range has no number to be read as and is kept exactly. Any
 * other value is returned as it is.
 */
export function admittedNumber(value) {
  if (typeof value === 'bigint') return value > MAX_EXACT || value < -MAX_EXACT ? value : Number(value);
  return value === 0 ? 0 : value;
}

/** Refuse a value that is not an exact integer, naming the Python field it stands for. */
export function requireInteger(value, name) {
  if (!isExactInteger(value)) {
    throw new TypeError(`${name} must be an integer (a BigInt past 2^53 - 1)`);
  }
  return value;
}

/**
 * Refuse an options object missing an option the reference takes as a required keyword-only
 * argument: there is no default, so absence is a caller error rather than a silent choice.
 */
export function requireOptions(options, names, where) {
  const given = options ?? {};
  for (const name of names) {
    if (given[name] === undefined) throw new TypeError(`${where}() missing required option '${name}'`);
  }
  return given;
}

/** Whether two exact integers (number or BigInt) name the same value. */
export const sameInteger = (left, right) => BigInt(left) === BigInt(right);

/** Whether two scenarios ran the identical order corpus, in the same order. O(o). */
export function sameCorpus(baseline, treatment) {
  return baseline.orderIds.length === treatment.orderIds.length
    && baseline.orderIds.every((orderId, index) => orderId === treatment.orderIds[index]);
}

/** A frozen copy of a caller's array, so a stored value cannot be edited through it later. */
export const frozenList = (values) => Object.freeze([...values]);

/** Whether a caller's mapping holds `key` itself; a key like `constructor` must not resolve. */
export const own = (mapping, key) => Object.prototype.hasOwnProperty.call(mapping, key);
