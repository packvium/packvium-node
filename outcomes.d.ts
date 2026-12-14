// Types for `@packvium/engine/outcomes.js` — the append-only outcome ledger.
//
// `docs/INTELLIGENCE-API.md` is the contract. Every payload is checked against a closed field
// list per event type; a correction is a new event naming the one it supersedes.
import type { ExactInteger } from './simulation.js';

export class OutcomeError extends Error {}
/** A payload field, or an event type, outside the closed vocabulary. */
export class UnsupportedOutcomeFieldError extends OutcomeError {}
/** The same event id recorded again with different content. */
export class DuplicateEventMismatchError extends OutcomeError {}
/** A correction supersedes an event the ledger has never seen. */
export class OutcomeEventNotFoundError extends OutcomeError {}

export const OutcomeEventType: {
  readonly ALTERNATIVE_CHOSEN: 'alternative_chosen'; readonly ACTUAL_CARTON: 'actual_carton';
  readonly MEASURED_DIMENSIONS: 'measured_dimensions'; readonly MEASURED_WEIGHT: 'measured_weight';
  readonly REPACK: 'repack'; readonly DAMAGE: 'damage'; readonly RETURN: 'return';
  readonly OPERATOR_OVERRIDE: 'operator_override'; readonly ITEM_MISSING: 'item_missing';
  readonly PLACEMENT_VERIFIED: 'placement_verified';
};
export type OutcomeEventType = typeof OutcomeEventType[keyof typeof OutcomeEventType];

/** Each event type's allowed payload fields, sorted. */
export const ALLOWED_FIELDS: Readonly<Record<OutcomeEventType, readonly string[]>>;

/** One immutable fact about one decision. */
export class OutcomeEvent {
  constructor(fields: {
    eventId: string; decisionId: string; eventType: OutcomeEventType; payload: Readonly<Record<string, unknown>>;
    recordedAt: ExactInteger; supersedes?: string | null;
  });
  readonly eventId: string;
  readonly decisionId: string;
  readonly eventType: OutcomeEventType;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly recordedAt: ExactInteger;
  readonly supersedes: string | null;
}

/** Append-only store of events, indexed by decision. Every read is O(events of that decision). */
export class OutcomeLedger {
  /** Append, or return the identical event already recorded under this id. */
  record(event: OutcomeEvent): OutcomeEvent;
  /** Every event ever recorded for the decision, in recorded order. */
  eventsForDecision(decisionId: string): readonly OutcomeEvent[];
  /** What was believed at `at`: events recorded strictly before it, with the corrections known by then. */
  viewAsOf(decisionId: string, at: ExactInteger): readonly OutcomeEvent[];
  /** Every recorded event no recorded correction supersedes. */
  currentView(decisionId: string): readonly OutcomeEvent[];
}
