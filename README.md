# @packvium/engine

Deterministic 3D bin packing and cartonization for Node.js, with TypeScript declarations
and no dependencies. It runs a bundled JavaScript engine, and a compiled native engine
instead when one is built beside it.

Use it to pick the smallest carton for an order, build a pallet, load a shipping container,
or load a truck within its axle ratings and delivery-stop order. Every answer comes back as
coordinates and rotations for each item, with a reason for anything that did not fit.

## Install

```bash
npm install @packvium/engine
```

Node.js 16 or later is required. Use a currently supported Node.js release in
production.

## Quick start

```js
import { backend, commerce, pack } from '@packvium/engine';

const result = pack({
  units: { length: 'mm' },
  configuration: {
    // Stop by counted work, not by the clock, so the answer is the same on any machine.
    // The time limit is only a safety fuse; see "Getting the same answer every time" below.
    effort_budget: { max_candidates_evaluated: 1000000 },
    time_limit_ms: 60000,
  },
  items: [{
    id: 'book', quantity: 4, weight: '450 g',
    dimensions: { length: '210', width: '140', height: '30' },
  }],
  containers: [{
    id: 'carton',
    inner_dimensions: { length: '400', width: '300', height: '250' },
  }],
});

console.log(backend());       // "rust" or "javascript"
console.log(result.status);   // "feasible"
console.log(result.containers[0].placements.length); // 4

const commerceDocument = { tariffs: [{
  carrier_id: 'acme', service_id: 'ground',
  versions: [{
    effective_at: 0, dimensional_weight_divisor: 5000,
    cost_per_dimensional_kg_minor: { 'zone-a': 450 },
    minimum_charge_minor: 900, fuel_surcharge_permille: 120,
  }],
}] };
const quote = commerce.quote(commerceDocument, {
  carrier_id: 'acme', service_id: 'ground', tariff_version: 1,
  zone: 'zone-a', actual_weight_g: 1200, volume_mm3: 6000000,
});
console.log(quote.quote.total_minor);
```

Lengths and weights are strings on purpose: they are parsed into exact integers, so `'0.1'`
is a tenth of a millimetre and never `0.09999999999999999`. Every measurement in the result
comes back as `{ ticks, value, unit }`: `ticks` is the exact integer the engine reasoned
with, `value` the same number written for a person.

## Using it in your project

Two examples are written the way application code is written, with your own product and
order records on one side and the library call in the middle. `pack` is synchronous and
takes a plain object, so both drop into an Express handler, a Next.js server action or a
queue worker. Start from the one closer to what you are building.

| You are building | Start from | What it does |
| --- | --- | --- |
| A checkout or cart endpoint | [`checkout.mjs`](examples/checkout.mjs) | Maps a cart onto a request, picks the cheapest cartons, and reads the parcels back for the page. Two functions hold everything Packvium-specific. |
| A warehouse or fulfilment job | [`fulfilment.mjs`](examples/fulfilment.mjs) | Runs an order from paid to labelled: a shipping rule picks the carrier service, the order is packed under its constraints, `validate` checks the plan, and every parcel is priced from a pinned tariff. |
| An HTTP endpoint that packs | [`errors.mjs`](examples/errors.mjs) | Shows what each kind of refused request throws, and which fields to branch on. |
| A dock or driver screen | [`execution.mjs`](examples/execution.mjs), [`trucking.mjs`](examples/trucking.mjs) | Turns a result into numbered loading steps, and loads a van by stop and axle rating. |

Rules that most projects need on day one:

- An item that does not fit is not an error. The result lists it in `unpacked_items` with a
  reason, and everything else is still packed.
- Support is not required by default: `minimum_support_ratio` is 0, so an item may rest on
  nothing above the container floor, and the result then says so in `warnings`
  (`unsupported_placements: N placement(s) rest on nothing above the container floor; ...`).
  To require support, set it above 0: `configuration: { minimum_support_ratio: 0.75 }` for
  three quarters of the base.
- Set an `effort_budget` for any answer you store or show twice. See
  [Getting the same answer every time](#getting-the-same-answer-every-time).

## Errors

A request that no engine may answer throws `InvalidRequestError`, a `RangeError`, before anything
is solved, whichever backend is running. It names the problem instead of describing it:

```js
import { InvalidRequestError, pack } from '@packvium/engine';

try {
  const result = pack(request);
} catch (error) {
  if (!(error instanceof InvalidRequestError)) throw error;
  error.code;    // 'invalid_request'
  error.reason;  // 'below_minimum'
  error.field;   // '/items/0/quantity' -- a JSON Pointer into your request
  error.message; // 'invalid_request: /items/0/quantity: must be at least 1'
}
```

`reason` is one of `missing_field`, `wrong_type`, `below_minimum`, `above_maximum`,
`negative_measure`, `invalid_unit`, `duplicate_id`, `not_allowed` or `invalid_value`. Branch on
`reason` and `field` in code, and show the message to a person.

`field` is an RFC 6901 JSON Pointer: `~1` stands for `/` and `~0` for `~` inside a key such as
a tag name, and `''` means the request as a whole. The message is
`invalid_request: <field>: <detail>`, the same in every Packvium engine.

A request that breaks several rules gets the first one, in a fixed order that does not depend
on how the request was written: an unsupported field first, then `units`, `output`, `currency`,
`configuration`, each item, each container and the fixed placements. The full order is in
[ERRORS.md](https://github.com/packvium/packvium-node/blob/main/docs/ERRORS.md#when-a-request-breaks-several-rules).

The other errors:

- `FixedPlacementError` extends `InvalidRequestError`, so one `catch` covers both. Its code is
  `invalid_fixed_placement` and its message `invalid_fixed_placement: <detail>`. The reason is
  `malformed` (`field` points at the bad value), `invalid_value` (a `placement_id` that is not
  the one the entry's own fields spell, or a signed orientation on an item that is not a
  `convex_hull`) or `cannot_hold` (the fixed items are not a valid packing on their own, and
  `field` is `/fixed_placements`).
- `UnsupportedFeatureError` is separate, with code `unsupported_feature` and a `fields` list.
  The request uses a field, or a combination of fields, this engine does not implement yet,
  such as `container.pallet_overhang_limit+axles`. It is refused instead of silently ignored.
- `CommerceInputError` comes from `commerce` when a document or request is malformed. See
  [Pricing a shipment](#pricing-a-shipment).
- Text that is not JSON makes `packJson()` throw the `SyntaxError` from `JSON.parse`.

Numbers are judged by value, as the other engines judge them. `2.0` is the integer `2`, while
`2.5` and `'2'` are not integers. An integer above `Number.MAX_SAFE_INTEGER` (2^53 - 1) is
`above_maximum`, also when it arrives as JSON text, which `JSON.parse` would otherwise round.

A request that is valid but does not fit completely is not an error. The result lists what was
left out, and why, in `unpacked_items`. [`examples/errors.mjs`](examples/errors.mjs) walks every
case above, and [ERRORS.md](https://github.com/packvium/packvium-node/blob/main/docs/ERRORS.md)
has every reason and how to handle each.

## Checking a result

*New in 1.7.0.*

`validate(request, result)` checks a result against the request it answers, from the JSON alone:
geometry, support and load, accounting, the result's facts and its score. It is the same
reference validator every Packvium package exports, so it returns the same list.

It answers on every backend: through the compiled addon when one is loaded, and otherwise
through the package's own JavaScript port of the same validator, so a plain `npm install` checks
results too (since 1.8.0; before that it threw `ValidatorUnavailableError` without the addon).

```js
import { MalformedResult, pack, validate } from '@packvium/engine';

const issues = validate(request, pack(request)); // [] -- valid
// [{ code: 'collision', detail: 'cube#1 with cube#2 in box#1' }] for two boxes in one place
```

It judges any engine's result, not only this package's. A result without the documented shape
throws `MalformedResult`, whose `kind` is `contract` or `shape`.

## Getting the same answer every time

A solve stops when it finishes or when a limit stops it, and which limit matters:

- `configuration.time_limit_ms` is a wall clock. How far a search gets in it depends on the
  machine and its load, so an answer the clock cut short can differ on the next run. The
  JavaScript engine uses **1000 ms** when you set nothing.
- `configuration.effort_budget` counts work (`max_candidates_evaluated`,
  `max_placement_attempts`, `max_search_nodes`, `max_restarts`) and stops at the same point
  on every machine, so even a partial answer repeats exactly.

For anything you store, compare or audit, set an `effort_budget` and a `time_limit_ms` far above
what that work takes, as a fuse rather than a limit. The result says which one stopped it:

```js
const result = pack({ ...request, configuration: {
  effort_budget: { max_candidates_evaluated: 200000 },
  time_limit_ms: 60000,
} });

result.termination.code;               // "complete", "effort_limit" or "time_limit"
result.algorithm.effort_limit_reached; // true: partial, but a rerun gives the same answer
result.algorithm.time_limit_reached;   // true: the clock decided -- do not cache it as the answer
```

Items the search never reached are listed in `unpacked_items` with reason `effort_limit` or
`time_limit`, not as items that do not fit.
[`examples/reproducibility.mjs`](examples/reproducibility.mjs) shows both.

`effort_limit` means the budget stopped work the search still had: a search that finishes on
exactly its budget reads `complete`, and `termination.any_start_truncated` says whether the
budget cut a start that might have won.

## Solver profiles

`configuration.solver_profile` picks how hard the search tries. It is `balanced` when the
request leaves it out. In the JavaScript engine:

- `fast` runs one ordering.
- `balanced` runs eight orderings (`multi_start_orders`, 8 by default).
- `fast` and `balanced` also try a block-filling start when the order has more than one item
  type, and keep it only when it scores better.
- `quality` runs four searches (homogeneous blocks, extreme points, maximal spaces and layer)
  and a beam over container plans (`container_plan_beam_width`, 16 by default).
- `exact_small` starts no exhaustive search here. It runs the eight orderings.

The JavaScript engine has an exact branch and bound, but only a solver list starts it:
`configuration: { solvers: ['exact_small'] }`. It refuses an order of more than
`exact_item_limit` items (7 by default).

Every profile stops at `time_limit_ms`, 1000 ms when you set nothing. For a profile per use
case, and how the other engines read them, see
[GUIDE.md](https://github.com/packvium/packvium-node/blob/main/docs/GUIDE.md#choosing-a-solver-profile).

## Two backends

`pack()` uses a compiled native addon when one is built beside `index.js` and loads,
and the bundled JavaScript engine otherwise. The published package ships no binary, so an
`npm install` runs the JavaScript engine. `backend()` says which one answered.

- Packing: both return a valid packing that honours every rule in the request, and each is
  deterministic on its own. They are independent searches, so for the same request they may
  choose a different arrangement, a different container, or a differently worded reason for an
  item left out. Do not compare results across backends byte for byte.
- Commerce: the two are held to the same answer. A quote's price is one exact integer and
  both compute the same one, and an unanswerable request is rejected by both with the same
  code and fields.

## Pricing a shipment

Packvium prices a shipment in two separate ways, with different tariff shapes:

- `commerce.quote` answers what one parcel costs with one carrier, from a tariff document.
- A `rate_table` on each container lets the packer choose the boxes the carrier bills least.

A typical checkout uses both: it packs with a `rate_table` objective, then quotes the chosen
parcels. [GUIDE.md](https://github.com/packvium/packvium-node/blob/main/docs/GUIDE.md#pricing-a-shipment)
compares them.

### Choosing boxes by carrier charge

Give every container a `rate_table` and use the `lowest_landed_cost` objective. It needs a
dimensional-weight divisor. From [`examples/objectives.mjs`](examples/objectives.mjs), where
`box()` builds a 20 kg cube container and `solve()` packs eight widgets into the given ones:

```js
const weightPricing = {
  dimensional_weight_divisor: 5000,
  dimensional_weight_length_unit: 'cm',
  dimensional_weight_weight_unit: 'kg',
};
const dearPerGram = box('snug', '300', {
  rate_table: { weight_brackets_g: [6000, 20000], prices_minor: [2400, 3100] },
});
const cheapPerGram = box('roomy', '400', {
  rate_table: { weight_brackets_g: [6000, 20000], prices_minor: [900, 1500] },
});
const byMoney = { seed: 42, objective: 'lowest_landed_cost', time_limit_ms: SAFETY_FUSE_MS, ...weightPricing };
console.log('lowest_landed_cost  ', solve(byMoney, [dearPerGram, cheapPerGram]));
// lowest_landed_cost   roomy  score=[0,1500,1,875000,250000]
```

The roomy box bills heavier (12,800 g dimensional against 5,400 g) and still wins, because the
snug box's carrier charges a steep first bracket. The carrier charge, in minor units, is
`score[1]`.

`weight_brackets_g` are ascending upper bounds in grams, with one price per bracket in
`prices_minor`. A billed weight above the last bracket is refused instead of charged at the top
price. A request may declare a `currency`, and the result echoes it without converting.

### Quotes, policy and catalog versions

`commerce` has three functions, all deterministic and all over one document you supply:
no clock, no network, no hidden state. A history is a list and a version's number is its
position in that list starting at 1, so `tariff_version: 2` always means "the second
entry under this carrier and service".

```js
import { commerce } from '@packvium/engine';

// Which version applies: pin it, or ask what was in force at an instant. Never both.
commerce.quote(document, { /* ... */ tariff_version: 1 });
commerce.quote(document, { /* ... */ as_of: 1500 });

// The decision, and the rule id and version that made it.
const { decision } = commerce.evaluatePolicy(document, {
  scope: 'hazmat', context: { un_class: '1.4' }, as_of: 0,
});
decision.allowed;              // false
decision.citation.rule_id;     // "no-hazmat-air"

// Which catalog version a pin resolves to, what it holds, whether it was a rollback.
const { catalog } = commerce.catalogVersionInfo(document, {
  catalog_id: 'dc-12', version: 2, resolved_at: 1700,
});
catalog.entry_counts;          // { items: 1, cartons: 1, pallets: 0, ... }
catalog.rolled_back_from;      // 1, or null for an ordinary publication

// Store, log and compare results in the canonical form, not JSON.stringify.
commerce.canonicalJson(result);
```

Two kinds of failure, and they are not interchangeable:

- a **malformed** document or request is your bug and throws `CommerceInputError`;
- a request the model **cannot answer** (no tariff effective at that instant, no
  rate for that zone) is a successful call returning `"status": "rejected"` with a code
  from a closed set and structured fields naming what was missing.

`commerce.backend()` reports whether the native addon or the JavaScript implementation
answered; both give the same price and the same rejection for the same input. A runnable
walk-through of all three functions is in [examples/commerce.mjs](examples/commerce.mjs), and
the full contract (document format, every result shape, all ten rejection codes, complexity
and limitations) is [COMMERCE-API.md](https://github.com/packvium/packvium-node/blob/main/docs/COMMERCE-API.md).

## Packaging that is not a rigid box

Three container fields change what "fits" means. The JavaScript engine implements all three.
[GUIDE.md](https://github.com/packvium/packvium-node/blob/main/docs/GUIDE.md#packaging-that-is-not-a-rigid-box)
has every rule and every refused combination.

### Pallet overhang

`pallet_overhang_limit: { length, width }` lets a load pass the deck by `length` at each end
and `width` at each side. Only the deck carries weight. Placements are measured from the
corner of the overhang zone, not from the corner of the deck.

In [`examples/limits.mjs`](examples/limits.mjs) a 50 mm limit puts the deck at (50, 50), and a
1250 x 850 mm crate centred on it sits at (25, 25). The pallet keeps its declared 1200 x 800 mm
`inner_dimensions` and reports the 1250 x 850 mm the load reached in `achieved_dimensions`.

### Bags

`deformable_boundary` makes a container a bag whose film folds around the load. Its `kind` is
`flat_bag` or `gusseted_bag`. A gusseted bag takes `side_gusset_depth`, `bottom_gusset_depth`
or both, and a bag with a bottom gusset may stand on it with `orientation: 'standing'`.

[`examples/limits.mjs`](examples/limits.mjs) packs books into a flat bag and into one with a
25 mm side gusset: the flat bag closes over two books, the gusset takes a third.

### Boxes cut to measure

`made_to_measure` turns a container into a box machine. Its `inner_dimensions` is the largest
box it can cut, and `minimum` and `increment` set its grid. `cost_per_square_metre_minor`,
`tare_per_square_metre` and `outer_allowance` price and size each box it cuts.

A `void_fill_reserve_ratio` keeps a share of the box free for dunnage. In
[`examples/revisions.mjs`](examples/revisions.mjs) four 100 mm cubes get a 210 x 210 x 110 mm
box, and 210 x 210 x 210 mm with a 30% reserve. No optimality bound is stated for a request
with a made-to-measure container.

## Revising a plan

A revision records what changed after a plan was approved and derives the next request from it.
Each revision names its parent by SHA-256 digest, so the chain can be audited later. The module
is plain JavaScript and works without the compiled addon:

```js
import {
  PlanRevisionError, applyEvents, deriveRevision, rootRevision, stockCutBoxes,
  verifyRevisionChain,
} from '@packvium/engine/revisions.js';
```

`rootRevision(request)` starts the chain. `deriveRevision(parent, approvedArtifact, events)`
applies the events and returns the next revision, whose `request` you pack as usual.
`verifyRevisionChain(revisions, artifacts)` returns a list of issues, empty for an intact chain.
`applyEvents` and `stockCutBoxes` are single steps of a derivation, and a refused event throws
`PlanRevisionError` with a `code` such as `event_conflict`.

An event is one of `item_missing`, `container_substituted`, `placement_locked` or
`placement_verified`, each with a `sequence` that continues the chain. From
[`examples/revisions.mjs`](examples/revisions.mjs):

```js
const events = [
  { sequence: 1, type: 'placement_locked', placement: {
    item_type: 'cube', container_type: 'tote', container_instance: 1,
    position: { x: loaded.position.x.value, y: loaded.position.y.value, z: loaded.position.z.value },
    orientation: loaded.orientation,
  } },
  { sequence: 2, type: 'item_missing', item_type: 'slab', quantity: 1 },
];
const revision = deriveRevision(root, approved, events);
```

The example also replans around the locked cube, catches an edited revision
(`request_mismatch`), and turns a box already cut to measure into stock. See
[GUIDE.md](https://github.com/packvium/packvium-node/blob/main/docs/GUIDE.md#revising-a-plan).

## Comparing a change before you publish it

Six modules answer "is the new carton set actually better?" without returning one blended
number: a per-order Pareto report, a proposal built only from orders both arms answered (or
`null` when the evidence is too thin), an append-only outcome ledger, and a holdout replay that
refuses to score a proposal on its own evidence. They are plain JavaScript over your own
evaluator, which calls `pack` however you like, so they work on either backend:

```js
import { ScenarioVersionPin, OrderRunResult, runScenario, compareScenarios } from '@packvium/engine/simulation.js';
import { proposeRecommendation, approve } from '@packvium/engine/recommendations.js';
import { OutcomeLedger, OutcomeEvent } from '@packvium/engine/outcomes.js';
import { evaluateOnHistory } from '@packvium/engine/holdout.js';
import { generateReport } from '@packvium/engine/pareto.js';
import { recordRevision } from '@packvium/engine/revision-outcomes.js';
```

Every direction is stated (`{ cost_minor: false, utilisation: true }`), every threshold and the
holdout `splitAt` are required, and a packing your validator rejects counts as a regression at
any cost. Instants and versions past 2^53 - 1 are BigInts.
[`examples/intelligence.mjs`](examples/intelligence.mjs) walks through all four steps.

## Subpath modules

The main entry point has packing, sequencing, explanations, rebalancing and `commerce`. Five
more modules are separate imports, so an application that only packs never loads them:

```js
import { buildExecutionPlan, canonicalPlanJson } from '@packvium/engine/execution.js';
import { buildOperationalArtifact, canonicalArtifactJson } from '@packvium/engine/artifacts.js';
import { exportCsv, exportJson, exportWorkOrderHtml } from '@packvium/engine/artifact-exports.js';
import { deriveRevision, rootRevision, verifyRevisionChain } from '@packvium/engine/revisions.js';
import { artifactToScene, resultToScenes, sceneItemId } from '@packvium/engine/scene.js';
```

Six more, `pareto.js`, `simulation.js`, `recommendations.js`, `outcomes.js`,
`revision-outcomes.js` and `holdout.js`, are the comparison layer
[Comparing a change before you publish it](#comparing-a-change-before-you-publish-it) describes.

`execution.js` turns a result into numbered work-order steps. It never computes a loading order
itself: pass one from `safeLoadingOrder()` as `loadingOrders`, or the plan says its order is
`unavailable` rather than guessing.

`artifacts.js` and `artifact-exports.js` package a result for a system with no engine.
`revisions.js` records changes against an approved plan, as
[Revising a plan](#revising-a-plan) shows.

`scene.js` turns a result into one drawable scene per container
(`packvium-visualization-scene/v1`). Every length is an exact tick string beside a display-only
`mm` value, items come already rotated, and each id is spelled from the placement's type,
position and orientation.

`resultToScenes(request, result)` returns them all. `artifactToScene(artifact, index)` reads one
from an operational artifact, with a loading sequence when the artifact's plan carries one.
`sceneItemId(reference)` spells a plan step's placement the way its scene item is named, to
match one to the other.

## Examples

Runnable, in [`examples/`](examples). Each one is a single file you can read top to bottom
and execute without a project around it, and each prints what it teaches.

| File | What it shows |
| --- | --- |
| [`checkout.mjs`](examples/checkout.mjs) | A shop's checkout: a cart mapped onto a request and the parcels read back, with the cheapest cartons chosen. |
| [`fulfilment.mjs`](examples/fulfilment.mjs) | An order from paid to labelled: a policy rule picks the service, the order is packed under its constraints, `validate` checks the plan, and each parcel is priced from a pinned tariff. |
| [`basic.mjs`](examples/basic.mjs) | Pack an order, read placements, and see why an item was refused. |
| [`objectives.mjs`](examples/objectives.mjs) | Six of the seven objectives (all but `maximum_volume`) on scenes where they disagree about which container to open, a declared `currency` echoed on the answer, and the `optimality.lower_bound` five of them state. |
| [`constraints.mjs`](examples/constraints.mjs) | Rotations and `keep_upright`, support ratio, top load, stacking caps, incompatible tags, atomic groups, `ground_contact_rule` and `max_stack_density`, each with and without the rule, and `explainUnpackedItem` turning a refusal into a sentence. |
| [`stacking_groups.mjs`](examples/stacking_groups.mjs) | `stacking_group` and `accepts_stacking_groups`: the same trays and buckets in one bay without the rule, and in two when each class carries only itself. |
| [`policy.mjs`](examples/policy.mjs) | A request's `policy` block: a `separate_tags` rule everywhere, a `require_container_tag` rule scoped to one `facility`, a shipment with no facility declared, and the proven `policy_rule` refusal that cites the rule as `id@version`. |
| [`limits.mjs`](examples/limits.mjs) | Wheel arches as `obstacles` with `additional_boxes`, `max_items` and `tag_limits` per container, what happens when container stock or `max_containers` runs out, a crate overhanging its pallet under `pallet_overhang_limit`, a flat bag against a gusseted one, and a bag with `bottom_gusset_depth` standing up (`orientation: "standing"`) to hold upright jars. |
| [`trucking.mjs`](examples/trucking.mjs) | A multi-drop van: `stop_index` and a rear door in `access_directions`, two `axles` with load limits, and a safe loading order fed into `buildExecutionPlan`. |
| [`shapes.mjs`](examples/shapes.mjs) | Items that are not their box: complementary wedges sharing one crate as `convex_hull`, two identical wedges that need one of the 18 signed rotations to share it, and a cushion that compresses under load until the crush limit refuses it. |
| [`units.mjs`](examples/units.mjs) | Why lengths travel as strings: fractional inches kept exact, one tick deciding a fit, and the point where a JavaScript number stops being exact and a quote is refused rather than rounded. |
| [`serialization.mjs`](examples/serialization.mjs) | `packJson` with JSON text in and out, runners-up through `alternatives`, and exactly which mistakes are refused and which are ignored. |
| [`reproducibility.mjs`](examples/reproducibility.mjs) | `effort_budget` against `time_limit_ms`: a budget that never binds, one that cuts the search short and still repeats exactly, and how to tell from the result which one stopped it. |
| [`errors.mjs`](examples/errors.mjs) | `InvalidRequestError`'s `code`, `reason`, `field` and message for each kind of bad request, JavaScript's integer range, `FixedPlacementError` and `UnsupportedFeatureError`, and a valid request that does not fit. |
| [`fixed_placements.mjs`](examples/fixed_placements.mjs) | Pack around items already loaded, lock half of an earlier plan by quoting its placements and their `placement_id`, a fixed set that cannot hold, and an id that names another placement. |
| [`rebalancing.mjs`](examples/rebalancing.mjs) | `rebalanceWeight` evening out payload between packed crates, the moves it made, and `maxMoves`. |
| [`commerce.mjs`](examples/commerce.mjs) | Rate a shipment, apply an eligibility rule, and pin a catalog version. |
| [`execution.mjs`](examples/execution.mjs) | Turn a result into dock instructions, and what "byte-identical" does and does not promise: the four adapters agree on any given result, while this engine is free to reach a different packing than Python does. |
| [`artifacts.mjs`](examples/artifacts.mjs) | Hand a result to a system with no engine: one document with the plan, geometry and the request that produced it, exported as CSV and a printable HTML work order, and a refusal for a format it does not know. |
| [`revisions.mjs`](examples/revisions.mjs) | Replan a half-loaded job: a missing item and a locked placement recorded against the approved plan, a replan that keeps the locked item in place, a hash-chained record that notices an edit, and a box cut to measure (with a void-fill reserve) that a revision turns into stock. |
| [`intelligence.mjs`](examples/intelligence.mjs) | Prove a carton change is better before publishing it: two scenarios compared order by order, a proposal refused when the evidence is thin, a holdout replay where the validator's rejection outweighs any saving, and a proposal that cannot be scored on its own evidence. |
| [`nested.mjs`](examples/nested.mjs) | `packNested`: cartons, then a pallet, and the carton set the greedy chain picks against the one `levelBeamWidth: 2` finds the pallet can take. |

```bash
node examples/basic.mjs
```

## What it covers

- Exact, deterministic placement with no floating-point geometry decisions.
- Rotation, payload, stackability, support, clearance, obstacle and tag constraints; a
  `convex_hull` item may also take the 18 signed rotations (`-L-W+H` and the rest), 24 in all.
- Pallets a load may overhang (`pallet_overhang_limit`), flat and gusseted mailer bags
  (`deformable_boundary`), and boxes cut to measure (`made_to_measure`), with a void-fill
  reserve if you want one.
- A declared `currency` on the request and its rate tables, echoed on the result, so a price is
  never read in the wrong money.
- A `placement_id` on every placement, the same string in every engine, to key a lock or match a
  plan step to the box it places.
- Multiple container types and clear explanations for unpacked items.
- A proof, or the distance to one. Under every built-in objective a result states
  `optimality.lower_bound`, except for a made-to-measure container. A complete result that
  attains it reports `status: optimal` with `code: proven_optimal`, and any other carries the
  gap to the bound.
- `validate(request, result)`, the reference validator, on every backend: a plain `npm install`
  checks results without the compiled addon.
- JSON input/output through `pack()` or `packJson()`.
- Optional payload rebalancing with `rebalanceWeight()`.
- Nested packing with `packNested({ levels, levelBeamWidth })`: cartons, then pallets, each
  level a JSON request; a width above 1 carries the best carton sets up a level so the pallet
  decides between them.
- Loading and removal sequence helpers for already placed boxes.
- Execution plans through `buildExecutionPlan()` / `canonicalPlanJson()`: a work-order view of a
  result, with solver facts separated from the text that cites them.
- Portable operational artifacts through `buildOperationalArtifact()` from `artifacts.js`, exported
  by `artifact-exports.js` as canonical JSON, CSV or a self-contained HTML work order, the same
  bytes the Python, PHP and Rust packages write.
- Fixed placements (`fixed_placements`): items already loaded stay where they are and the solve
  packs around them; plan revisions from `revisions.js` record exceptions against an approved
  plan and derive the next request, hash-chained with the same bytes in all four engines.
- Deterministic carrier quotes, policy evaluation and effective-dated catalog lookup
  through `commerce`.

The native addon is optional. `npm install` works on unsupported platforms too; call
`backend()` if your application needs to know which implementation handled a request.

## Documentation

TypeScript declarations are included. See the package's `index.d.ts` for the complete
request and result types. The documentation is in the source repository, not in the npm
package:

- [GUARANTEES.md](https://github.com/packvium/packvium-node/blob/main/docs/GUARANTEES.md): what is promised and what is not;
- [PUBLIC-API.md](https://github.com/packvium/packvium-node/blob/main/docs/PUBLIC-API.md): every request field, result shape and status;
- [UNITS-AND-NUMERICS.md](https://github.com/packvium/packvium-node/blob/main/docs/UNITS-AND-NUMERICS.md): units, accepted input forms, exact
  arithmetic and the 2^53 ceiling;
- [COMMERCE-API.md](https://github.com/packvium/packvium-node/blob/main/docs/COMMERCE-API.md): the commercial/control-plane contract;
- [GUIDE.md](https://github.com/packvium/packvium-node/blob/main/docs/GUIDE.md): solver profiles, pricing, non-rigid packaging
  and plan revisions, by task;
- [ERRORS.md](https://github.com/packvium/packvium-node/blob/main/docs/ERRORS.md): every error a malformed request gets, and
  how to handle it;
- [UPGRADING.md](https://github.com/packvium/packvium-node/blob/main/docs/UPGRADING.md): what can change for a caller in each
  1.x release.

Report security issues through [SECURITY.md](SECURITY.md).

The constraint reference and the benchmarks are at [packvium.com](https://packvium.com).

## The Packvium family

One request and result contract, implemented independently in four engines (Rust,
Python, PHP, JavaScript) and checked against each other on a shared fixture set: Python and
PHP to identical placements, Rust and JavaScript to a valid packing that scores no worse
than a per-fixture floor.
Pick the package for your stack; mixing them in one system is safe.

| Package | Install | Source |
| --- | --- | --- |
| Python: [`packvium`](https://pypi.org/project/packvium/) | `pip install packvium` | [packvium-python](https://github.com/packvium/packvium-python) |
| PHP: [`packvium/packvium`](https://packagist.org/packages/packvium/packvium) | `composer require packvium/packvium` | [packvium-php](https://github.com/packvium/packvium-php) |
| Rust: [`packvium`](https://crates.io/crates/packvium) | `packvium = "1.14"` | [packvium-rust](https://github.com/packvium/packvium-rust) |
| Node.js: [`@packvium/engine`](https://www.npmjs.com/package/@packvium/engine) | `npm install @packvium/engine` | [packvium-node](https://github.com/packvium/packvium-node) |
| Browser / WebAssembly: [`@packvium/browser`](https://www.npmjs.com/package/@packvium/browser) | `npm install @packvium/browser` | [packvium-wasm](https://github.com/packvium/packvium-wasm) |
| PHP FFI bridge: [`packvium/native-bridge`](https://packagist.org/packages/packvium/native-bridge) | `composer require packvium/native-bridge` | [packvium-php-bridge](https://github.com/packvium/packvium-php-bridge) |
| Python native selector: [`packvium-native`](https://pypi.org/project/packvium-native/) | `pip install 'packvium-native[native]'` | [packvium-python-adapter](https://github.com/packvium/packvium-python-adapter) |

## Citation

If Packvium supports your research, cite it as software. GitHub's **Cite this repository**
button reads [`CITATION.cff`](https://github.com/packvium/packvium-node/blob/main/CITATION.cff), and
[`codemeta.json`](https://github.com/packvium/packvium-node/blob/main/codemeta.json) carries the same record in
CodeMeta form.

```bibtex
@software{packvium_node,
  author  = {{Packvium contributors}},
  title   = {Packvium for Node.js},
  version = {1.14.1},
  license = {MIT},
  url     = {https://packvium.com}
}
```

## License

MIT. See [LICENSE](LICENSE).
