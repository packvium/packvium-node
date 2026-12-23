/**
 * First-party shipment-outcome and packing-exception events.
 *
 * `docs/INTELLIGENCE-API.md` is the contract and `packvium.outcomes` the reference. Closing the
 * operating loop -- which alternative was chosen, the carton really used, a repack, damage, a
 * return, an operator override -- needs an append-only ledger rather than a mutable row:
 *
 * - every event names its decision and is keyed by its own `eventId`, so a duplicate delivery
 *   of the same event is idempotent (`OutcomeLedger#record`);
 * - a correction never rewrites an earlier event: it is a new event naming the one it
 *   supersedes, so `eventsForDecision` keeps everything and `currentView` folds corrections in;
 * - every payload is checked against a closed field list per event type (`ALLOWED_FIELDS`), so
 *   a free-text field that might carry a name or an address is refused rather than stored;
 * - nothing here reads or overrides a packing's validation: it only appends facts about a
 *   decision some other, already-validated system produced.
 *
 * An in-memory reference implementation of the contract, not a durable store.
 */

import { isDeepStrictEqual } from 'node:util';

import { admittedNumber, own, pythonListRepr, pythonRepr, requireInteger, sameInteger, sortedText } from './intelligence-support.js';

/** Base class for every outcome-domain error this module throws. */
export class OutcomeError extends Error {
  constructor(message) {
    super(message);
    this.name = new.target.name;
  }
}

/** A payload field outside its event type's closed vocabulary: the module's PII guard. */
export class UnsupportedOutcomeFieldError extends OutcomeError {}

/** The same `eventId` recorded again with different content. */
export class DuplicateEventMismatchError extends OutcomeError {}

/** No event is recorded under the given event id. */
export class OutcomeEventNotFoundError extends OutcomeError {}

/** The closed set of event types; each value is the type's wire spelling. */
export const OutcomeEventType = Object.freeze({
  ALTERNATIVE_CHOSEN: 'alternative_chosen',
  ACTUAL_CARTON: 'actual_carton',
  MEASURED_DIMENSIONS: 'measured_dimensions',
  MEASURED_WEIGHT: 'measured_weight',
  REPACK: 'repack',
  DAMAGE: 'damage',
  RETURN: 'return',
  OPERATOR_OVERRIDE: 'operator_override',
  // Recorded from an approved plan revision (`revision-outcomes.js`).
  ITEM_MISSING: 'item_missing',
  PLACEMENT_VERIFIED: 'placement_verified',
});

const fields = (...names) => Object.freeze(sortedText(names));

/**
 * The closed payload vocabulary per event type, each list sorted: ids, measurements and
 * enumerated reason codes, nothing a caller could smuggle free text through.
 */
export const ALLOWED_FIELDS = Object.freeze(Object.assign(Object.create(null), {
  [OutcomeEventType.ALTERNATIVE_CHOSEN]: fields('alternative_index', 'objective_score'),
  [OutcomeEventType.ACTUAL_CARTON]: fields('carton_id', 'catalog_version'),
  [OutcomeEventType.MEASURED_DIMENSIONS]: fields('length_mm', 'width_mm', 'height_mm'),
  [OutcomeEventType.MEASURED_WEIGHT]: fields('weight_g'),
  [OutcomeEventType.REPACK]: fields('reason_code', 'new_carton_id'),
  [OutcomeEventType.DAMAGE]: fields('reason_code', 'severity'),
  [OutcomeEventType.RETURN]: fields('reason_code'),
  [OutcomeEventType.OPERATOR_OVERRIDE]: fields('reason_code', 'operator_id'),
  [OutcomeEventType.ITEM_MISSING]: fields('item_type', 'quantity'),
  [OutcomeEventType.PLACEMENT_VERIFIED]: fields('item_type', 'container_type'),
}));

/** Refuse an unknown event type, or a payload field its type does not define. O(fields). */
function validatePayload(eventType, payload) {
  const allowed = typeof eventType === 'string' && own(ALLOWED_FIELDS, eventType) ? ALLOWED_FIELDS[eventType] : null;
  if (allowed === null) throw new UnsupportedOutcomeFieldError(`unsupported event type ${pythonRepr(eventType)}`);
  const unsupported = Object.keys(payload).filter((name) => !allowed.includes(name));
  if (unsupported.length > 0) {
    throw new UnsupportedOutcomeFieldError(
      `event type ${pythonRepr(eventType)} does not support field(s) ${pythonListRepr(sortedText(unsupported))}; `
      + `allowed: ${pythonListRepr(allowed)}`,
    );
  }
}

/**
 * A copy of `payload` with every number read as the admission reads it, so `5`, `5.0` and `5n`
 * are one value and `-0` is `0` (D-6). A number past plus or minus 2^53 - 1 is kept as
 * given, a BigInt as a BigInt and a Number as a Number, and two are one value when their exact
 * values are equal (the owner's decision of 2026-12-19: no range refusal). A NaN at any
 * depth is refused: it equals nothing, itself included, so no redelivery of the event could ever
 * match. O(payload).
 */
function admittedPayload(payload) {
  for (const name of sortedText(Object.keys(payload))) {
    if (holdsNaN(payload[name])) throw new RangeError(`payload field ${pythonRepr(name)} is not a number`);
  }
  return Object.fromEntries(Object.entries(payload).map(([name, value]) => [name, admittedValue(value)]));
}

const isPlainObject = (value) => value !== null && typeof value === 'object'
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));

function holdsNaN(value) {
  if (typeof value === 'number') return Number.isNaN(value);
  if (Array.isArray(value)) return value.some(holdsNaN);
  return isPlainObject(value) && Object.values(value).some(holdsNaN);
}

/**
 * One payload value, its nested lists and maps copied and frozen: the caller keeps the ones it
 * passed, and changing them must not rewrite a recorded event.
 */
function admittedValue(value) {
  if (Array.isArray(value)) return Object.freeze(value.map(admittedValue));
  if (isPlainObject(value)) {
    return Object.freeze(Object.fromEntries(Object.entries(value).map(([name, entry]) => [name, admittedValue(entry)])));
  }
  return admittedNumber(value);
}

/**
 * One immutable fact about one decision. A correction is a new event whose `supersedes` names
 * this one's `eventId`. `recordedAt` is an integer instant from the caller's own system.
 */
export class OutcomeEvent {
  constructor({ eventId, decisionId, eventType, payload, recordedAt, supersedes = null }) {
    if (!eventId) throw new RangeError('event_id is required');
    if (!decisionId) throw new RangeError('decision_id is required');
    if (requireInteger(recordedAt, 'recorded_at') < 0) throw new RangeError('recorded_at cannot be negative');
    if (supersedes === eventId) throw new RangeError('an event cannot supersede itself');
    validatePayload(eventType, payload);
    this.eventId = eventId;
    this.decisionId = decisionId;
    this.eventType = eventType;
    this.payload = Object.freeze(admittedPayload(payload));
    this.recordedAt = recordedAt;
    this.supersedes = supersedes;
    Object.freeze(this);
  }
}

/**
 * Payload equality: the same fields, and two numbers equal when their exact values are, a Number
 * against a BigInt included (`2 ** 60 == 2n ** 60n`), where `isDeepStrictEqual` calls them different.
 */
function samePayload(left, right) {
  const names = Object.keys(left);
  if (!isDeepStrictEqual(names.sort(), Object.keys(right).sort())) return false;
  return names.every((name) => {
    const [a, b] = [left[name], right[name]];
    const numeric = (typeof a === 'number' || typeof a === 'bigint') && (typeof b === 'number' || typeof b === 'bigint');
    // `==` between a Number and a BigInt compares the mathematical values; NaN is never equal.
    // eslint-disable-next-line eqeqeq
    return numeric ? a == b : isDeepStrictEqual(a, b);
  });
}

/** Content equality, as the reference's dataclass compares: payloads deeply, key order aside. */
function sameEvent(left, right) {
  return left.eventId === right.eventId && left.decisionId === right.decisionId
    && left.eventType === right.eventType && sameInteger(left.recordedAt, right.recordedAt)
    && left.supersedes === right.supersedes && samePayload(left.payload, right.payload);
}

/** The events of a fold that no other event among them supersedes. O(n). */
function unsuperseded(events) {
  const superseded = new Set(events.filter((event) => event.supersedes !== null).map((event) => event.supersedes));
  return Object.freeze(events.filter((event) => !superseded.has(event.eventId)));
}

/** Append-only store of `OutcomeEvent`s, indexed by decision. */
export class OutcomeLedger {
  #byId = new Map();

  #byDecision = new Map();

  /**
   * Append `event`, or return the one already recorded under its id when the content is
   * identical (idempotent duplicate delivery). Different content under a recorded id is a
   * `DuplicateEventMismatchError`; superseding an unrecorded event an `OutcomeEventNotFoundError`.
   * O(payload) time.
   */
  record(event) {
    const existing = this.#byId.get(event.eventId);
    if (existing !== undefined) {
      if (!sameEvent(existing, event)) {
        throw new DuplicateEventMismatchError(
          `event id ${pythonRepr(event.eventId)} was already recorded with different content`,
        );
      }
      return existing;
    }
    if (event.supersedes !== null && !this.#byId.has(event.supersedes)) {
      throw new OutcomeEventNotFoundError(
        `event ${pythonRepr(event.eventId)} supersedes unknown event ${pythonRepr(event.supersedes)}`,
      );
    }
    this.#byId.set(event.eventId, event);
    if (!this.#byDecision.has(event.decisionId)) this.#byDecision.set(event.decisionId, []);
    this.#byDecision.get(event.decisionId).push(event.eventId);
    return event;
  }

  /** Every event ever recorded for one decision, in recorded order, superseded ones included. O(n). */
  eventsForDecision(decisionId) {
    return Object.freeze((this.#byDecision.get(decisionId) ?? []).map((eventId) => this.#byId.get(eventId)));
  }

  /**
   * What was believed about one decision at `at`: events recorded strictly before it, with only
   * the corrections also recorded by then. `currentView` would pull later knowledge backwards
   * through time. O(n).
   */
  viewAsOf(decisionId, at) {
    if (requireInteger(at, 'at') < 0) throw new RangeError('as-of time cannot be negative');
    return unsuperseded(this.eventsForDecision(decisionId).filter((event) => event.recordedAt < at));
  }

  /** The current understanding: every event no recorded correction supersedes. O(n). */
  currentView(decisionId) {
    return unsuperseded(this.eventsForDecision(decisionId));
  }
}
