/**
 * JSON text for results whose integers can pass 2^53 - 1 (R19-01).
 *
 * A weight is admitted up to `2^63 - 1` ticks, and a `Number` holds only 2^53 - 1 exactly, so a
 * result carries such a weight's `ticks`, and a score position that sums weights, as a `BigInt`.
 * `JSON.stringify` refuses a `BigInt` and `JSON.parse` rounds a long integer, so this package
 * moves results through text with these two instead: a `BigInt` is written as the integer it
 * is, and an integer past the safe range is read back as a `BigInt`; every other value is what
 * `JSON` would make of it. O(text).
 */

const MARK = '\u0000packvium-exact-integer:';
const SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const MARKED = /"\\u0000packvium-exact-integer:(-?\d+)"/g;
const LONG_INTEGER = /-?\d{16,}(?![.\deE])/y;

/** An integer as this package returns it: a `Number` while exact, a `BigInt` past 2^53 - 1. */
export function exactInteger(digits) {
  const value = BigInt(digits);
  return value <= SAFE && value >= -SAFE ? Number(value) : value;
}

/**
 * A string that holds the marker could not be told from a marked integer on the way back, and
 * would come out as a number, so it is refused rather than rewritten.
 */
function refuseMarker(member) {
  if (typeof member === 'string' && member.includes(MARK)) {
    throw new TypeError('a string holds the exact-integer marker, so it cannot be carried exactly');
  }
}

export function stringifyExact(value) {
  return JSON.stringify(value, (_, member) => {
    if (typeof member === 'bigint') return MARK + member;
    refuseMarker(member);
    return member;
  }).replace(MARKED, '$1');
}

/**
 * The JSON pointer of the first number in `value` that JSON text cannot hold, an infinity or
 * NaN, or null when there is none. `JSON.stringify` writes such a number as `null`, so a request
 * holding one would reach an engine as a different request, and be packed as one. O(value).
 */
export function nonFinitePointer(value, pointer = '') {
  if (typeof value === 'number') return Number.isFinite(value) ? null : pointer;
  if (value === null || typeof value !== 'object') return null;
  for (const [key, member] of Object.entries(value)) {
    const found = nonFinitePointer(member, `${pointer}/${key.replaceAll('~', '~0').replaceAll('/', '~1')}`);
    if (found !== null) return found;
  }
  return null;
}

export function parseExact(text) {
  let marked = 0;
  const rewritten = rewriteIntegerLiterals(text, LONG_INTEGER, (digits) => {
    marked++;
    return `"\\u0000packvium-exact-integer:${digits}"`;
  });
  let decoded = 0;
  const value = JSON.parse(rewritten, (_, member) => {
    if (typeof member !== 'string' || !member.startsWith(MARK)) return member;
    decoded++;
    return exactInteger(member.slice(MARK.length));
  });
  // More marked strings than rewritten literals: the text itself held one.
  if (decoded > marked) {
    throw new TypeError('a string holds the exact-integer marker, so it cannot be read exactly');
  }
  return value;
}

const LARGEST_FINITE_INTEGER = `1${'0'.repeat(308)}`;
const NOT_FINITE_DIGIT_RUN = /\d{309}/;
const NOT_FINITE_INTEGER = /-?\d{309,}(?![.\deE])/y;

/**
 * A request's JSON text as `JSON.parse` reads it, except that an integer literal of more than
 * 308 digits is read as `1e308` with its sign rather than as an infinity, which `1e999` also
 * becomes. Every request rule judges an integer by value and both are past every
 * bound, so the answer is the literal's own, `above_maximum` or `below_minimum`, at any length.
 * A text without such a run of digits, every ordinary request, costs one extra scan. O(text).
 */
export function parseRequest(text) {
  if (!NOT_FINITE_DIGIT_RUN.test(text)) return JSON.parse(text);
  return JSON.parse(rewriteIntegerLiterals(text, NOT_FINITE_INTEGER, (digits) =>
    (digits.startsWith('-') ? '-' : '') + LARGEST_FINITE_INTEGER));
}

/**
 * `text` with every integer literal outside a string that `literal` matches replaced by
 * `rewrite(match)`. The mark parseExact writes is escaped: JSON text may not hold a raw control
 * character. One pass, skipping string contents and their escapes.
 */
function rewriteIntegerLiterals(text, literal, rewrite) {
  let rewritten = '';
  let copied = 0;
  for (let index = 0; index < text.length; index++) {
    const character = text[index];
    if (character === '"') {
      for (index++; index < text.length && text[index] !== '"'; index++) {
        if (text[index] === '\\') index++;
      }
      continue;
    }
    if (character !== '-' && (character < '0' || character > '9')) continue;
    literal.lastIndex = index;
    const match = literal.exec(text);
    if (match === null) {
      while (index + 1 < text.length && /[-+.\deE]/.test(text[index + 1])) index++;
      continue;
    }
    rewritten += text.slice(copied, index) + rewrite(match[0]);
    copied = index + match[0].length;
    index = copied - 1;
  }
  return rewritten + text.slice(copied);
}
