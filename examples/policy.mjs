/**
 * Policy rules: named, versioned packing rules that depend on where a shipment leaves from.
 *
 * Run it:
 *
 *     node examples/policy.mjs
 *
 * `incompatible_tags` and `eligible_container_tags` already say "keep these apart" and
 * "this item needs that kind of box". They cannot say which policy said so, from when, or
 * that a rule holds at one warehouse only. The request's `policy` block adds exactly that:
 *
 * - `separate_tags: { tag, from_tag }`: the two tags never share a container;
 * - `require_container_tag: { item_tag, container_tag }`: a tagged item enters only a
 *   container carrying the other tag;
 * - `applies_to` limits a rule to shipment facts such as `facility`, declared once in
 *   `policy.shipment`;
 * - `as_of` picks which versions are in force. It is request data, never the clock, so
 *   the same request packs the same way on any day.
 *
 * This is the packing side. `commerce.evaluatePolicy` in fulfilment.mjs answers a
 * different question: which carrier service an order may use at all.
 */

import { pack } from '../index.js';

const RULES = [
  { id: 'hazmat-food', version: 2, effective_at: 0, priority: 100,
    separate_tags: { tag: 'hazmat', from_tag: 'food' } },
  // Only SEA1 ships frozen goods in coolers. Every other site may use a plain carton.
  { id: 'sea1-cold-chain', version: 1, effective_at: 0, priority: 50,
    applies_to: { facility: 'SEA1' },
    require_container_tag: { item_tag: 'frozen', container_tag: 'insulated' } },
];

const ITEMS = [
  { id: 'ice-cream', quantity: 2, weight: '1 kg', tags: ['food', 'frozen'],
    dimensions: { length: '150', width: '100', height: '100' } },
  { id: 'cleaner', quantity: 1, weight: '1 kg', tags: ['hazmat'],
    dimensions: { length: '100', width: '100', height: '200' } },
];

const carton = { id: 'carton', cost_minor: 80, inner_dimensions: { length: '400', width: '300', height: '300' } };
const cooler = { id: 'cooler', cost_minor: 400, tags: ['insulated'],
  inner_dimensions: { length: '400', width: '300', height: '300' } };

const solve = (label, policyBlock, containers) => {
  const result = pack({
    units: { length: 'mm' },
    configuration: {
      // Counted work decides where the search stops; the wall clock is only a safety fuse.
      effort_budget: { max_candidates_evaluated: 1000000 },
      time_limit_ms: 60000,
    },
    items: ITEMS,
    containers,
    ...policyBlock,
  });
  const parcels = result.containers.map((container) =>
    `${container.id} [${container.placements.map((placement) => placement.item_type).join(', ')}]`);
  console.log(`  ${label.padEnd(24)} ${parcels.join('  ')}`);
  for (const unpacked of result.unpacked_items) {
    console.log(`      ${unpacked.item_id} ${unpacked.reason} (${unpacked.proof.level})`);
    console.log(`      ${' '.repeat(unpacked.item_id.length)} ${unpacked.details.join('; ')}`);
  }
};

const policy = (shipment) => ({ policy: { as_of: 0, shipment, rules: RULES } });

console.log('the same order, three ways to ship it');
solve('no policy', {}, [carton, cooler]);
// The segregation rule applies everywhere, so the cleaner gets its own carton. The cold
// chain rule names SEA1, and this shipment leaves PDX2, so the ice cream rides in a plain
// carton.
solve('from PDX2', policy({ facility: 'PDX2' }), [carton, cooler]);
solve('from SEA1', policy({ facility: 'SEA1' }), [carton, cooler]);

// A fact the shipment does not declare is not a wildcard. A rule naming a facility never
// participates when no facility is given, so an unstated site cannot match a rule written
// for a specific one.
console.log('\nno facility declared');
solve('shipment {}', policy({}), [carton, cooler]);

// When the rule rules an item out of every container offered, the refusal is proven and
// cites the rule as id@version. That is a statement about the request alone. A
// segregation rule never produces it: whether it displaces an item depends on the search.
console.log('\nSEA1 with no cooler in stock');
solve('from SEA1, cartons only', policy({ facility: 'SEA1' }), [carton]);
