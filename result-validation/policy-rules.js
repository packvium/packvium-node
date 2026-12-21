/**
 * The request's policy rules as the reference resolves them, and the per-container check they
 * drive (docs/POLICY-RULES.md).
 */

import {
  at, compareCodePoints, getNull, has, isDict, list, pyCmp, pyIntInstance,
} from './json.js';
import { issue } from './outcome.js';
import { pyStr } from '../pyfmt.js';
import { holds } from './spec.js';

/** The rule forms and the keys each takes, in the request's own spelling. */
const POLICY_FORMS = Object.freeze({
  separate_tags: Object.freeze(['tag', 'from_tag']),
  require_container_tag: Object.freeze(['item_tag', 'container_tag']),
  limit_tag_per_container: Object.freeze(['tag', 'max']),
});
const FORM_NAMES = Object.keys(POLICY_FORMS);
const SHIPMENT_FACTS = Object.freeze(['facility', 'customer', 'carrier', 'service']);

/** `isinstance(value, int) and not isinstance(value, bool) and value >= minimum`. */
function whole(value, minimum) {
  if (typeof value === 'boolean') return false;
  const found = pyIntInstance(value);
  return found !== null && found >= minimum;
}

const nonEmptyText = (value) => typeof value === 'string' && value !== '';

function readableShipment(raw) {
  if (raw === null) return true;
  return isDict(raw)
    && Object.keys(raw).every((fact) => SHIPMENT_FACTS.includes(fact) && nonEmptyText(raw[fact]));
}

function readableForm(name, raw) {
  const keys = POLICY_FORMS[name];
  if (!isDict(raw) || Object.keys(raw).length !== keys.length) return false;
  return keys.every((key) => has(raw, key)
    && (key === 'max' ? whole(raw[key], 0n) : nonEmptyText(raw[key])));
}

/** Whether an engine would admit this rule as written; one it would refuse is skipped. */
function readableRule(rule) {
  if (!isDict(rule)) return false;
  const named = FORM_NAMES.filter((name) => has(rule, name));
  return named.length === 1
    && nonEmptyText(getNull(rule, 'id'))
    && whole(getNull(rule, 'version'), 1n)
    && whole(getNull(rule, 'effective_at'), 0n)
    && whole(getNull(rule, 'priority'), 0n)
    && readableShipment(getNull(rule, 'applies_to'))
    && readableForm(named[0], rule[named[0]]);
}

/** Whether a rule's `applies_to` facts all equal the shipment's. */
function appliesToShipment(rule, facts) {
  const scope = getNull(rule, 'applies_to') ?? {};
  return Object.keys(scope).every((fact) => getNull(facts, fact) === scope[fact]);
}

/** Citation order: priority descending, then id by code point. */
function citationOrder(left, right) {
  const byPriority = pyCmp(getNull(right, 'priority'), getNull(left, 'priority'));
  return byPriority !== 0 ? byPriority : compareCodePoints(getNull(left, 'id'), getNull(right, 'id'));
}

/**
 * The participating policy rules, in citation order. A policy without a readable `as_of` or
 * `shipment` participates no rule. A second implementation of docs/POLICY-RULES.md, so a
 * resolution bug shared with an engine cannot hide behind agreement with it.
 */
export function resolvePolicyRules(request) {
  const policy = getNull(request, 'policy');
  if (!isDict(policy)) return [];
  const declared = getNull(policy, 'rules');
  if (!Array.isArray(declared) || declared.length === 0) return [];
  const asOf = getNull(policy, 'as_of');
  const shipment = getNull(policy, 'shipment');
  if (!whole(asOf, 0n) || !readableShipment(shipment)) return [];
  const facts = shipment ?? {};
  const latest = new Map();
  for (const rule of declared) {
    if (!readableRule(rule) || pyCmp(getNull(rule, 'effective_at'), asOf) > 0) continue;
    if (!appliesToShipment(rule, facts)) continue;
    const id = getNull(rule, 'id');
    const current = latest.get(id);
    if (current === undefined || pyCmp(
      [getNull(rule, 'effective_at'), getNull(rule, 'version')],
      [getNull(current, 'effective_at'), getNull(current, 'version')],
    ) > 0) {
      latest.set(id, rule);
    }
  }
  return [...latest.values()].sort(citationOrder);
}

/** The participating rules whose form is `require_container_tag`. */
export function containerTagRules(policyRules) {
  return policyRules.filter((rule) => has(rule, 'require_container_tag'));
}

function countTagged(tagSets, tag) {
  return tagSets.filter((tags) => holds(tags, tag)).length;
}

function brokenContainerTag(form, tagSets, containerTags) {
  const itemTag = getNull(form, 'item_tag');
  const containerTag = getNull(form, 'container_tag');
  const holding = countTagged(tagSets, itemTag);
  if (holding === 0 || holds(containerTags, containerTag)) return null;
  return `${holding} item(s) tagged ${itemTag} in a container not tagged ${containerTag}`;
}

function brokenSeparation(form, tagSets) {
  const tag = getNull(form, 'tag');
  const fromTag = getNull(form, 'from_tag');
  const tagged = countTagged(tagSets, tag);
  const fromTagged = countTagged(tagSets, fromTag);
  // Two different items, one carrying each tag. An item carrying both is not a pair with itself.
  const both = tagSets.filter((tags) => holds(tags, tag) && holds(tags, fromTag)).length;
  return tagged * fromTagged - both > 0 ? `${tag} shares a container with ${fromTag}` : null;
}

function brokenLimit(form, tagSets) {
  const tag = getNull(form, 'tag');
  const max = getNull(form, 'max');
  const count = countTagged(tagSets, tag);
  return pyCmp(count, max) > 0 ? `${count} item(s) tagged ${tag} > max ${pyStr(max)}` : null;
}

/** Why one container's contents break `rule`, or null when they keep it. */
function brokenRule(rule, tagSets, containerTags) {
  if (has(rule, 'require_container_tag')) {
    return brokenContainerTag(getNull(rule, 'require_container_tag'), tagSets, containerTags);
  }
  if (has(rule, 'separate_tags')) return brokenSeparation(getNull(rule, 'separate_tags'), tagSets);
  return brokenLimit(getNull(rule, 'limit_tag_per_container'), tagSets);
}

/** A placement's tags: those of its item type, none for a type the request does not declare. */
function placementTags(placement, items) {
  const spec = items.get(at(placement, 'item_type'));
  return spec === undefined ? new Set() : spec.tags;
}

/** One issue per participating rule the container breaks, in citation order. */
export function checkPolicyRules(packed, spec, items, rules, issues) {
  if (rules.length === 0) return;
  const tagSets = list(at(packed, 'placements'), 'placements').map((placement) => placementTags(placement, items));
  const packedId = pyStr(at(packed, 'id'));
  for (const rule of rules) {
    const why = brokenRule(rule, tagSets, spec.tags);
    if (why !== null) {
      issues.push(issue('policy_rule_broken',
        `${packedId}: ${pyStr(getNull(rule, 'id'))}@${pyStr(getNull(rule, 'version'))}: ${why}`));
    }
  }
}
