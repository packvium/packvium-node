/**
 * Stacking groups: which kinds of item may rest directly on which.
 *
 * Run it:
 *
 *     node examples/stacking_groups.mjs
 *
 * `stackable: false` says "nothing on top of me". Real rules are narrower: a tray of
 * eggs carries more trays, a paint bucket carries more buckets, and neither carries the
 * other. Two item fields say that:
 *
 * - `stacking_group` names the item's class;
 * - `accepts_stacking_groups` lists the classes it may carry on its top face.
 *
 * An empty list accepts anything. A non-empty list refuses every class it does not name,
 * and an item with no class at all. The rule is checked contact by contact, never
 * transitively: what rests on the tray above is that tray's business.
 */

import { pack } from '../index.js';

const request = (items) => ({
  units: { length: 'mm' },
  configuration: {
    // Counted work decides where the search stops; the wall clock is only a safety fuse.
    effort_budget: { max_candidates_evaluated: 1000000 },
    time_limit_ms: 60000,
  },
  items,
  // One item wide and deep, so the only way to share a bay is to stack.
  containers: [{ id: 'bay', inner_dimensions: { length: '410', width: '310', height: '900' } }],
});

const tray = (rule) => ({ id: 'tray', quantity: 2, weight: '4 kg', stacking_group: 'tray',
  dimensions: { length: '400', width: '300', height: '200' }, ...rule });
const bucket = (rule) => ({ id: 'bucket', quantity: 2, weight: '6 kg', stacking_group: 'paint',
  dimensions: { length: '400', width: '300', height: '250' }, ...rule });

/** Each bay bottom to top, so a reader sees what rests on what. */
const show = (label, items) => {
  const result = pack(request(items));
  console.log(`${label}: ${result.containers.length} bay(s), ${result.unpacked_items.length} left out`);
  for (const container of result.containers) {
    const column = [...container.placements].sort((a, b) => a.position.z.ticks - b.position.z.ticks);
    const stack = column.map((placement) => `${placement.item_type} at z = ${placement.position.z.value}`);
    console.log(`    ${container.id.padEnd(6)} ${stack.join(', ')}`);
  }
};

// Without the rule the solver stacks whatever fits. Here that puts trays on paint.
show('classes named, nothing refused', [tray({}), bucket({})]);

// The same items, each accepting only its own class. A tray may not carry a bucket and a
// bucket may not carry a tray, so the four items need two bays. Nothing is refused: the
// price of the rule is a second bay.
console.log('');
show('each class carries only itself', [
  tray({ accepts_stacking_groups: ['tray'] }),
  bucket({ accepts_stacking_groups: ['paint'] }),
]);

console.log('\nA refused contact is `stacking_group_incompatible` in search traces and in `validate`.');
console.log('`stackable: false` still wins: it refuses every class, named or not.');
