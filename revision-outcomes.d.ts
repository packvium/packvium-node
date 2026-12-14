// Types for `@packvium/engine/revision-outcomes.js` — approved plan revisions as ledger evidence.
//
// An event's id is `<decision>@<revision digest>#<sequence>`, so the evidence names one hashed
// document. Recording only appends; re-recording a revision is idempotent.
import type { OutcomeEvent, OutcomeLedger } from './outcomes.js';
import type { PlanRevision } from './revisions.js';
import type { ExactInteger } from './simulation.js';

/** The ledger events one revision's exceptions become; the root records none. Throws `PlanRevisionError` for a non-revision. */
export function revisionOutcomeEvents(revision: PlanRevision, decisionId: string, recordedAt: ExactInteger): readonly OutcomeEvent[];
/** Append one revision's exceptions to `ledger`, and return what the ledger holds for them. */
export function recordRevision(ledger: OutcomeLedger, revision: PlanRevision, decisionId: string, recordedAt: ExactInteger): readonly OutcomeEvent[];
