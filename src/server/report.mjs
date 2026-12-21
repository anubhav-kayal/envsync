import {inventory} from '../policy.mjs';
import {keyPattern} from '../scan.mjs';

const MAX_ITEMS = 5000;
const identifier = /^[\w.-]{1,100}$/;
const targetPattern = /^[\w.-]{1,100}\/[\w.-]{1,100}$/;
const supportedChanges = new Set(['type', 'minLength', 'minimum', 'maximum', 'format', 'sensitivity']);
const revisionPattern = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;
const knownRules = new Set([
  'missing-required', 'undeclared-reference', 'potential-public-sensitive-key',
  'protected-mapping-change', 'required-key-removed', 'protected-binding-changed',
  'required-inventory-unknown', 'contract-tightened', 'referenced-key-removed', 'possible-secret-exposure',
]);

function list(value, transform) {
  if (!Array.isArray(value) || value.length > MAX_ITEMS) throw new TypeError();
  return value.map(transform);
}

function field(value, pattern) {
  if (typeof value !== 'string' || !pattern.test(value)) throw new TypeError();
  return value;
}

function location(ref) {
  const file = field(ref.file, /^[^\\\x00-\x1f]{1,512}$/);
  if (file.split('/').some(part => !part || part === '.' || part === '..')) throw new TypeError();
  for (const coordinate of [ref.line, ref.column]) {
    if (!Number.isSafeInteger(coordinate) || coordinate < 1) throw new TypeError();
  }
  return {file, line: ref.line, column: ref.column};
}

function evidence(value) {
  return list(value ?? [], location);
}

const workloadName = /^[\w.-]{1,253}$/;
const bindingKinds = new Set(['inventory', 'literal', 'unknown']);

function softField(name, value, pattern) {
  return typeof value === 'string' && pattern.test(value) ? {[name]: value} : {};
}

/** How a check found its name: only the kind and the names the dashboard shows, never a value. */
function binding(value) {
  if (!value || typeof value !== 'object' || !bindingKinds.has(value.kind)) return undefined;
  // A malformed optional name is left out; it never rejects a report the CLI could publish.
  const optional = (name, pattern) => typeof value[name] === 'string' && pattern.test(value[name]) ? {[name]: value[name]} : {};
  return {
    kind: value.kind, ...optional('key', keyPattern), ...optional('file', /^[^\\\x00-\x1f]{1,512}$/),
    ...optional('service', identifier), ...optional('workload', workloadName), ...optional('container', identifier),
    ...optional('resourceKind', /^(?:Secret|ConfigMap)$/),
  };
}

export function safeReport(input) {
  if (input.version !== 1) throw new TypeError();
  const revision = field(input.revision, revisionPattern);
  const findings = list(input.findings, finding => {
    if (!knownRules.has(finding.rule)) throw new TypeError();
    return {
      rule: finding.rule,
      target: field(finding.target, targetPattern),
      ...(finding.key === undefined ? {} : {key: field(finding.key, keyPattern)}),
      evidence: evidence(finding.evidence),
      ...(finding.rule === 'possible-secret-exposure' && finding.detector ? {
        detector: field(finding.detector, /^[\w.-]{1,96}$/),
      } : {}),
      ...(finding.rule === 'contract-tightened' && finding.changes ? {
        changes: list(finding.changes, change => {
          if (!supportedChanges.has(change)) throw new TypeError();
          return change;
        }),
      } : {}),
    };
  });
  const checks = list(input.checks, check => {
    if (!['present', 'absent', 'unknown'].includes(check.status)) throw new TypeError();
    // Reports from an older CLI carry none of the optional fields; the dashboard says so rather than guessing.
    return {
      target: field(check.target, targetPattern), key: field(check.key, keyPattern),
      status: check.status, evidence: evidence(check.evidence),
      ...softField('scope', check.scope, /^[\w.-]{1,253}$/),
      ...softField('reason', check.reason, /^[a-z-]{1,64}$/),
      ...(typeof check.observedAt === 'string' && Number.isFinite(Date.parse(check.observedAt))
        ? {observedAt: new Date(check.observedAt).toISOString()} : {}),
      ...(binding(check.binding) ? {binding: binding(check.binding)} : {}),
    };
  });
  return {version: 1, revision, findings, checks};
}

export function readProjects(raw) {
  const projects = new Map();
  const credentials = new Set();
  for (const item of list(JSON.parse(raw), item => item)) {
    const id = field(item.id, identifier);
    const reader = field(item.reader, /^[a-zA-Z0-9_-]{32,128}$/);
    const writer = field(item.writer, /^[a-zA-Z0-9_-]{32,128}$/);
    const maintainer = item.maintainer === undefined ? undefined : field(item.maintainer, /^[a-zA-Z0-9_-]{32,128}$/);
    const tokens = [reader, writer, ...(maintainer ? [maintainer] : [])];
    if (projects.has(id) || tokens.some(token => credentials.has(token))
      || new Set(tokens).size !== tokens.length) throw new TypeError();
    for (const token of tokens) credentials.add(token);
    projects.set(id, {reader, writer, maintainer});
  }
  if (!projects.size) throw new TypeError();
  return projects;
}

export function graph(report, key) {
  const targets = new Set();
  const files = new Set();
  for (const item of [...report.checks, ...report.findings]) {
    if (item.key !== key) continue;
    targets.add(item.target);
    for (const ref of item.evidence) files.add(ref.file);
  }
  return {key, targets: [...targets].sort(), files: [...files].sort()};
}


export function safeInventory(input) {
  const snapshot = inventory(input);
  return {
    scope: field(snapshot.scope, identifier),
    observedAt: new Date(snapshot.observedAt).toISOString(),
    complete: snapshot.complete,
    keys: [...new Set(list(snapshot.keys, key => field(key, keyPattern)))].sort(),
    ...(snapshot.coveredKeys && {
      coveredKeys: [...new Set(list(snapshot.coveredKeys, key => field(key, keyPattern)))].sort(),
    }),
  };
}


export function safeDeployment(input) {
  if (input?.version !== 1 || !['started', 'succeeded', 'failed', 'cancelled'].includes(input.status)) {
    throw new TypeError('Invalid deployment event.');
  }
  return {
    version: 1,
    deploymentId: field(input.deploymentId, identifier),
    revision: field(input.revision, revisionPattern),
    target: field(input.target, targetPattern),
    status: input.status,
    occurredAt: new Date(field(input.occurredAt,
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/)).toISOString(),
  };
}
