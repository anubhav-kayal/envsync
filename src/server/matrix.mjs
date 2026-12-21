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
const halfOf = target => target.slice(target.indexOf('/') + 1);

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

/** The same check against the names the vault holds for the environment of its target, which are read now and are complete. */
function fromStored(check, stored, now) {
  const held = stored.byTarget.get(check.target);
  if (!held || (check.binding && check.binding.kind !== 'inventory')) return null;
  return {source: 'stored', status: held.names.has(check.binding?.key ?? check.key) ? 'present' : 'missing', reason: undefined, observedAt: new Date(now).toISOString()};
}

function targetCell(check, snapshots, stored, now, maxAgeMs) {
  const scan = fromScan(check, now, maxAgeMs);
  const inventory = fromInventory(check, snapshots, now, maxAgeMs);
  const vault = fromStored(check, stored, now);
  const sources = [scan, ...(inventory ? [inventory] : []), ...(vault ? [vault] : [])];
  // The newer observation decides; with equal times the inventory is the fresher read of the same source. What the vault
  // holds is read at this moment and is what a job will receive, so it decides over both.
  const chosen = vault ?? (inventory && !(scan.observedAt && Date.parse(scan.observedAt) > Date.parse(inventory.observedAt)) ? inventory : scan);
  const checkedAs = check.binding?.key && check.binding.key !== check.key ? check.binding.key : undefined;
  return {
    target: check.target, status: chosen.status, ...(chosen.reason && {reason: chosen.reason}),
    ...(chosen.observedAt && {observedAt: chosen.observedAt}), ...(checkedAs && {checkedAs}),
    sources, disagree: new Set(sources.map(item => item.status)).size > 1,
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
 * @param {{report: any, inventories?: any[], stored?: {slug: string, targets: string[], names: string[]}[], now?: number, maxAgeMs?: number}} input
 */
export function buildMatrix({report, inventories = [], stored = [], now = Date.now(), maxAgeMs = dayMs}) {
  const snapshots = new Map(inventories.map(snapshot => [snapshot.scope, snapshot]));
  const items = [...(report?.checks ?? []), ...(report?.findings ?? [])];
  // With a vault, its environments decide which column a target is in; any other target falls back to the half after the slash.
  const kept = {
    byTarget: new Map(stored.flatMap(env => env.targets.map(target => [target, {slug: env.slug, names: new Set(env.names)}]))),
    byEnvironment: new Map(stored.map(env => [env.slug, new Set(env.names)])),
  };
  const environmentOf = target => kept.byTarget.get(target)?.slug ?? halfOf(target);
  const environments = [...new Set([...items.map(item => environmentOf(item.target)),
    ...stored.filter(env => env.targets.length || env.names.length).map(env => env.slug)])].sort();
  const byKey = new Map();
  for (const item of items) {
    if (!item.key) continue;
    if (!byKey.has(item.key)) byKey.set(item.key, {checks: [], findings: [], references: new Map()});
    const entry = byKey.get(item.key);
    (item.status ? entry.checks : entry.findings).push(item);
    for (const ref of item.evidence ?? []) entry.references.set(ref.file + ':' + ref.line + ':' + ref.column, ref);
  }
  // A name only the vault holds is a row too, so Find and the variables view can show what is stored.
  for (const names of kept.byEnvironment.values()) {
    for (const name of names) if (!byKey.has(name)) byKey.set(name, {checks: [], findings: [], references: new Map()});
  }
  const rows = [...byKey].sort(([a], [b]) => a < b ? -1 : 1).map(([key, entry]) => {
    const cells = Object.fromEntries(environments.map(name => {
      const checks = entry.checks.filter(check => environmentOf(check.target) === name);
      if (checks.length) return [name, cell(checks.map(check => targetCell(check, snapshots, kept, now, maxAgeMs)))];
      // Nothing checks the name here, but the vault holds it: that is shown as stored, not as present.
      return [name, kept.byEnvironment.get(name)?.has(key) ? {status: 'present', summary: 'Stored', targets: [], disagree: false} : null];
    }));
    const tracked = Object.values(cells).filter(Boolean);
    const state = !entry.checks.length ? 'untracked' : tracked.some(item => item.status === 'missing') ? 'missing'
      : tracked.some(item => item.status === 'unknown') ? 'unknown' : 'present';
    const findings = entry.findings.map(finding => ({rule: finding.rule, target: finding.target}));
    const differs = entry.checks.length > 0 && (tracked.length < environments.length || new Set(tracked.map(item => item.status)).size > 1);
    return {
      key, declared: entry.checks.length > 0, state, cells, findings, differs,
      attention: (state !== 'present' && (entry.checks.length > 0 || entry.findings.length > 0)) || findings.length > 0 || tracked.some(item => item.disagree),
      referenceCount: entry.references.size, references: [...entry.references.values()].slice(0, 10),
    };
  });
  return {environments, rows, olderCli: (report?.checks ?? []).some(check => check.scope === undefined)};
}
