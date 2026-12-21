/**
 * The result validator re-checks the request's policy rules. These pin the resolution
 * (which rules participate, which supersedes which, citation order) and each rule form's
 * `policy_rule_broken` detail, on plain documents, as the reference words them.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { PyDict } from '../result-validation/json.js';
import { checkPolicyRules, resolvePolicyRules } from '../result-validation/policy-rules.js';

const SHIPMENT = { facility: 'A' };

function policyRequest(rules, overrides = {}) {
  return { policy: { as_of: 10, shipment: SHIPMENT, rules, ...overrides } };
}

function separation(id, version, effectiveAt, priority, applies = null) {
  return {
    id, version, effective_at: effectiveAt, priority, applies_to: applies,
    separate_tags: { tag: 'hazmat', from_tag: 'food' },
  };
}

test('a policy rule resolves to the newest version of each id, citing by priority then code point', () => {
  const request = policyRequest([
    separation('apart', 1, 0, 1),
    separation('apart', 2, 5, 1),
    separation('apart', 3, 11, 1),
    { ...separation('other', 1, 0, 9), applies_to: { facility: 'B' } },
    { ...separation('dual', 1, 0, 9), limit_tag_per_container: { tag: 'x', max: 1 } },
    { ...separation('flagged', 1, 0, 9), version: true },
    { id: 'hazmat-box', version: 1, effective_at: 0, priority: 3, limit_tag_per_container: { tag: 'hazmat', max: 2 } },
    { id: '\u{1F600}', version: 1, effective_at: 0, priority: 1, limit_tag_per_container: { tag: 'x', max: 0 } },
    { id: '～', version: 1, effective_at: 0, priority: 1, limit_tag_per_container: { tag: 'x', max: 0 } },
  ]);
  const resolved = resolvePolicyRules(request).map((rule) => `${rule.id}@${rule.version}`);
  assert.deepEqual(resolved, ['hazmat-box@1', 'apart@2', '～@1', '\u{1F600}@1']);
});

test('a policy with no readable as_of or shipment participates no rule', () => {
  const rules = [separation('apart', 1, 0, 1)];
  assert.deepEqual(resolvePolicyRules({ policy: { as_of: true, shipment: SHIPMENT, rules } }), []);
  assert.deepEqual(resolvePolicyRules({ policy: { as_of: 10, shipment: ['A'], rules } }), []);
  assert.deepEqual(resolvePolicyRules({ policy: { as_of: 10, shipment: { facility: '' }, rules } }), []);
});

test('a container is checked against each rule it breaks, in citation order, with the reference detail', () => {
  const items = new PyDict();
  items.set('hazmat', { tags: new Set(['hazmat']) });
  items.set('food', { tags: new Set(['food']) });
  items.set('plain', { tags: new Set() });
  const packed = {
    id: 'box#1',
    placements: [
      { item_type: 'hazmat' }, { item_type: 'food' }, { item_type: 'hazmat' }, { item_type: 'hazmat' },
      { item_type: 'unknown' },
    ],
  };
  const rules = [
    separation('apart', 1, 0, 3),
    { id: 'cap', version: 1, effective_at: 0, priority: 2, limit_tag_per_container: { tag: 'hazmat', max: 2 } },
    {
      id: 'hazmat-box', version: 1, effective_at: 0, priority: 1,
      require_container_tag: { item_tag: 'hazmat', container_tag: 'hazmat-ok' },
    },
  ];
  const issues = [];
  checkPolicyRules(packed, { tags: new Set() }, items, rules, issues);
  assert.deepEqual(issues, [
    { code: 'policy_rule_broken', detail: 'box#1: apart@1: hazmat shares a container with food' },
    { code: 'policy_rule_broken', detail: 'box#1: cap@1: 3 item(s) tagged hazmat > max 2' },
    {
      code: 'policy_rule_broken',
      detail: 'box#1: hazmat-box@1: 3 item(s) tagged hazmat in a container not tagged hazmat-ok',
    },
  ]);
});

test('a container tagged as a policy requires keeps its tagged items, and a lone tagged item is not paired', () => {
  const items = new PyDict();
  items.set('hazmat', { tags: new Set(['hazmat']) });
  items.set('food', { tags: new Set(['food']) });
  const rules = [
    separation('apart', 1, 0, 1),
    { id: 'hazmat-box', version: 1, effective_at: 0, priority: 1,
      require_container_tag: { item_tag: 'hazmat', container_tag: 'hazmat-ok' } },
  ];
  const issues = [];
  checkPolicyRules({ id: 'box#2', placements: [{ item_type: 'hazmat' }] },
    { tags: new Set(['hazmat-ok']) }, items, rules, issues);
  checkPolicyRules({ id: 'box#3', placements: [{ item_type: 'hazmat' }] }, { tags: new Set() }, items,
    [rules[0]], issues);
  assert.deepEqual(issues, []);
});
