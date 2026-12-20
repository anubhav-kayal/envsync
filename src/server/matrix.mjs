import {readiness} from '../policy.mjs';

const dayMs = 24 * 60 * 60 * 1000;

/** The plain sentence for each reason a cell can be unknown; the screen shows it after the word Unknown. */
export const reasons = {
  'older-cli': 'published by an older EnvSync CLI',
  'no-inventory-for-scope': 'no inventory has been published for this scope',
  'stale-inventory': 'the evidence is more than 24 hours old',
  'stale-evidence': 'the evidence is more than 24 hours old',
  'inventory-dated-in-future': 'the inventory is dated in the future',
  'partial-inventory': 'the inventory is partial, so a missing name proves nothing',
  'key-not-covered': 'the inventory does not cover this name',
  'binding-not-checkable': 'the name is set in a way that cannot be checked',
};

const word = status => status === 'absent' ? 'missing' : status;
const environmentOf = target => target.slice(target.indexOf('/') + 1);

/**
 * What the scan said about one check, with time applied: evidence that has aged is unknown, never present.
 * @returns {{source: string, status: string, reason?: string, observedAt?: string}}
 */
function fromScan(check, now, maxAgeMs) {
  const old = {source: 'scan', status: 'unknown', reason: 'older-cli'};
  if (check.scope === undefined) return old;
  const observedAt = check.observedAt;
  if (check.status === 'unknown' || !observedAt) return {source: 'scan', status: 'unknown', reason: check.reason ?? 'no-inventory-for-scope', observedAt};
  const age = now - Date.parse(observedAt);
  if (age < 0) return {source: 'scan', status: 'unknown', reason: 'inventory-dated-in-future', observedAt};
  if (age > maxAgeMs) return {source: 'scan', status: 'unknown', reason: 'stale-evidence', observedAt};
  return {source: 'scan', status: word(check.status), observedAt};
}

/** The same check against the newest inventory of its scope, under the name the target really reads. */
function fromInventory(check, snapshots, now, maxAgeMs) {
  const snapshot = snapshots.get(check.scope);
  const binding = check.binding;
  if (!snapshot || check.scope === undefined || (binding && binding.kind !== 'inventory')) return null;
  const found = readiness(snapshot, check.scope, binding?.key ?? check.key, now, maxAgeMs);
  return {source: 'inventory', status: word(found.status), ...(found.reason && {reason: found.reason}), observedAt: snapshot.observedAt};
}

function targetCell(check, snapshots, now, maxAgeMs) {
  const scan = fromScan(check, now, maxAgeMs);
  const inventory = fromInventory(check, snapshots, now, maxAgeMs);
  const sources = inventory ? [scan, inventory] : [scan];
  // The newer observation decides; with equal times the inventory is the fresher read of the same source.
  const chosen = inventory && !(scan.observedAt && Date.parse(scan.observedAt) > Date.parse(inventory.observedAt)) ? inventory : scan;
  const checkedAs = check.binding?.key && check.binding.key !== check.key ? check.binding.key : undefined;
  return {
    target: check.target, status: chosen.status, ...(chosen.reason && {reason: chosen.reason}),
    ...(chosen.observedAt && {observedAt: chosen.observedAt}), ...(checkedAs && {checkedAs}),
    sources, disagree: Boolean(inventory) && inventory.status !== scan.status,
  };
}

/** Missing if any target is missing, otherwise unknown if any is unknown, otherwise present. */
function cell(targets) {
  const status = targets.some(item => item.status === 'missing') ? 'missing'
    : targets.some(item => item.status === 'unknown') ? 'unknown' : 'present';
  const count = targets.filter(item => item.status === status).length;
  const label = status[0].toUpperCase() + status.slice(1);
  return {status, summary: label + ' in ' + count + ' of ' + targets.length, targets, disagree: targets.some(item => item.disagree)};
}

/**
 * The names a project uses against its environments, from its newest scan report and the newest inventory of each
 * scope. A column is an environment (the half of a target after the slash), so several components may share one;
 * `cells[environment]` is null where nothing tracks the name. Nothing here holds a value.
 * @param {{report: any, inventories?: any[], now?: number, maxAgeMs?: number}} input
 */
export function buildMatrix({report, inventories = [], now = Date.now(), maxAgeMs = dayMs}) {
  const snapshots = new Map(inventories.map(snapshot => [snapshot.scope, snapshot]));
  const items = [...(report?.checks ?? []), ...(report?.findings ?? [])];
  const environments = [...new Set(items.map(item => environmentOf(item.target)))].sort();
  const byKey = new Map();
  for (const item of items) {
    if (!item.key) continue;
    if (!byKey.has(item.key)) byKey.set(item.key, {checks: [], findings: [], references: new Map()});
    const entry = byKey.get(item.key);
    (item.status ? entry.checks : entry.findings).push(item);
    for (const ref of item.evidence ?? []) entry.references.set(ref.file + ':' + ref.line + ':' + ref.column, ref);
  }
  const rows = [...byKey].sort(([a], [b]) => a < b ? -1 : 1).map(([key, entry]) => {
    const cells = Object.fromEntries(environments.map(name => {
      const checks = entry.checks.filter(check => environmentOf(check.target) === name);
      return [name, checks.length ? cell(checks.map(check => targetCell(check, snapshots, now, maxAgeMs))) : null];
    }));
    const tracked = Object.values(cells).filter(Boolean);
    const state = !tracked.length ? 'untracked' : tracked.some(item => item.status === 'missing') ? 'missing'
      : tracked.some(item => item.status === 'unknown') ? 'unknown' : 'present';
    const findings = entry.findings.map(finding => ({rule: finding.rule, target: finding.target}));
    const differs = tracked.length > 0 && (tracked.length < environments.length || new Set(tracked.map(item => item.status)).size > 1);
    return {
      key, declared: entry.checks.length > 0, state, cells, findings, differs,
      attention: state !== 'present' || findings.length > 0 || tracked.some(item => item.disagree),
      referenceCount: entry.references.size, references: [...entry.references.values()].slice(0, 10),
    };
  });
  return {environments, rows, olderCli: (report?.checks ?? []).some(check => check.scope === undefined)};
}
