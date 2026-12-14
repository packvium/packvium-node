/**
 * Approved plan revisions as labelled evidence for historical evaluation.
 *
 * `packvium.revision_outcomes` is the reference. A revision records what differed from an
 * approved plan; this module appends those records to an `OutcomeLedger`, where `holdout.js`
 * already evaluates recommendations on untouched history. It adds no second evaluator and no
 * second store.
 *
 * - **Traceable.** An event's id is the decision, the SHA-256 of the revision that recorded it
 *   and the event's sequence, so evidence names one hashed, versioned document.
 * - **Append-only.** Recording only calls `OutcomeLedger#record`; neither the plan nor the
 *   revision is read back or changed, and re-recording a revision is idempotent.
 * - **Learning cannot reach a result.** No solver, validator or request reads the ledger.
 *
 * A revision carries no clock, so the integrator passes `recordedAt` from its own system.
 */

import { OutcomeEvent, OutcomeEventType } from './outcomes.js';
import { FORMAT, PlanRevisionError, documentDigest } from './revisions.js';
import { own } from './intelligence-support.js';

// A lock is an operator deciding where an item goes instead of the plan -- an override, which
// is why holdout reports it against the baseline and never credits the treatment with it.
const OUTCOMES = new Map([
  ['item_missing', [OutcomeEventType.ITEM_MISSING, (event) => ({ item_type: event.item_type, quantity: event.quantity })]],
  ['container_substituted', [OutcomeEventType.ACTUAL_CARTON, (event) => ({ carton_id: event.replacement.id })]],
  ['placement_locked', [OutcomeEventType.OPERATOR_OVERRIDE, () => ({ reason_code: 'placement_locked' })]],
  ['placement_verified', [OutcomeEventType.PLACEMENT_VERIFIED, (event) => ({
    item_type: event.placement.item_type, container_type: event.placement.container_type,
  })]],
]);

const isMapping = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * The ledger events one revision's exceptions become; the root records none. A document that
 * is not a revision is a `PlanRevisionError`. O(size of the revision) for its digest.
 */
export function revisionOutcomeEvents(revision, decisionId, recordedAt) {
  if (!isMapping(revision) || !own(revision, 'format') || revision.format !== FORMAT) {
    throw new PlanRevisionError('invalid_revision', `not a ${FORMAT} document`);
  }
  const digest = documentDigest(revision);
  return Object.freeze(revision.events.map((event) => {
    const outcome = OUTCOMES.get(event.type);
    if (outcome === undefined) throw new PlanRevisionError('invalid_event', 'a revision event has no outcome type');
    const [eventType, payload] = outcome;
    return new OutcomeEvent({
      eventId: `${decisionId}@${digest}#${event.sequence}`,
      decisionId,
      eventType,
      payload: payload(event),
      recordedAt,
    });
  }));
}

/** Append one revision's exceptions to `ledger`, and return what the ledger holds for them. */
export function recordRevision(ledger, revision, decisionId, recordedAt) {
  return Object.freeze(revisionOutcomeEvents(revision, decisionId, recordedAt).map((event) => ledger.record(event)));
}
