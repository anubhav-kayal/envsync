import {EnvSyncError, parseJson} from './errors.mjs';
import {contractChanges} from './contract-changes.mjs';
import {readKubernetesWiring} from './kubernetes.mjs';
import {readWiring, wiringEvidence} from './compose.mjs';
import { keyPattern } from './scan.mjs';

export function contract(tree) {
  const {targets} = parseJson(tree.read('envsync.json'), 'envsync.json');
  if (!Array.isArray(targets) || targets.length === 0 || targets.length > 100) throw new EnvSyncError('Invalid targets.');
  const seen = new Set();
  return targets.map(target => {
    const {component, environment, root, scope, schema, compose, service} = target;
    const id = component + '/' + environment;
    if (![component, environment, scope].every(value => typeof value === 'string' && /^[\w.-]+$/.test(value))
      || typeof root !== 'string' || (root !== '.' && root.split('/').some(part => !/^[\w.-]+$/.test(part) || part === '..' || part === '.'))
      || seen.has(id)) throw new EnvSyncError('Invalid target mapping.');
    seen.add(id);
    const definition = parseJson(tree.read(schema), 'The contract schema ' + JSON.stringify(schema));
    if (definition.type !== 'object' || !definition.properties || Array.isArray(definition.properties)) throw new EnvSyncError('Invalid contract schema.');
    const required = definition.required ?? [];
    if (!Array.isArray(required) || required.some(key => !Object.hasOwn(definition.properties, key))) throw new EnvSyncError('Invalid required keys.');
    const keys = Object.keys(definition.properties);
    for (const key of keys) {
      const rule = definition.properties[key];
      if (!keyPattern.test(key) || !rule || !['string', 'integer', 'boolean'].includes(rule.type)
        || Object.keys(rule).some(keyword => !['type', 'minLength', 'minimum', 'maximum', 'format', 'description', 'default', 'x-envsync-sensitive'].includes(keyword))
        || (rule.format !== undefined && (rule.format !== 'uri' || rule.type !== 'string'))
        || (rule.minLength !== undefined && (rule.type !== 'string' || !Number.isSafeInteger(rule.minLength) || rule.minLength < 0))
        || ['minimum', 'maximum'].some(keyword => rule[keyword] !== undefined && (rule.type !== 'integer' || !Number.isSafeInteger(rule[keyword])))) {
        throw new EnvSyncError('Unsupported contract property ' + JSON.stringify(key) + ' in ' + JSON.stringify(schema) + '.');
      }
    }
    if (Object.keys(definition).some(key => !['$schema', 'type', 'properties', 'required', 'title', 'description'].includes(key))) {
      throw new EnvSyncError('Unsupported contract keyword.');
    }
    if ((compose === undefined) !== (service === undefined)
      || (service !== undefined && (typeof service !== 'string' || !/^[\w.-]+$/.test(service)))) {
      throw new EnvSyncError('Compose requires a file and a service.');
    }
    if (target.kubernetes !== undefined && (!target.kubernetes || Array.isArray(target.kubernetes)
      || typeof target.kubernetes !== 'object' || compose !== undefined
      || Object.keys(target.kubernetes).some(key => !['file', 'workload', 'container'].includes(key)))) {
      throw new EnvSyncError('Invalid Kubernetes target.');
    }
    const wiring = target.kubernetes ? readKubernetesWiring(tree, target.kubernetes)
      : compose !== undefined ? readWiring(tree, compose, service) : new Map();
    return {...target, id, required, properties: definition.properties, wiring};
  });
}

export function inventory(input) {
  if (!input || typeof input.scope !== 'string' || typeof input.complete !== 'boolean'
    || typeof input.observedAt !== 'string' || !Number.isFinite(Date.parse(input.observedAt))
    || !Array.isArray(input.keys) || !input.keys.every(key => typeof key === 'string' && keyPattern.test(key))) {
    throw new EnvSyncError('Invalid inventory.');
  }
  if (input.coveredKeys !== undefined && (!Array.isArray(input.coveredKeys)
    || !input.coveredKeys.every(key => typeof key === 'string' && keyPattern.test(key)))) {
    throw new EnvSyncError('Invalid inventory coverage.');
  }
  return input;
}

export const defaultMaxAgeMs = 24 * 60 * 60 * 1000;

export function assess(snapshot, scope, key, now = Date.now(), maxAgeMs = defaultMaxAgeMs) {
  const unknown = reason => ({status: 'unknown', reason});
  if (!snapshot || snapshot.scope !== scope) return unknown('no-inventory-for-scope');
  const age = now - Date.parse(snapshot.observedAt);
  if (age < 0) return unknown('inventory-dated-in-future');
  if (age > maxAgeMs) return unknown('stale-inventory');
  if (snapshot.keys.includes(key)) return {status: 'present'};
  if (!snapshot.complete) return unknown('partial-inventory');
  if (snapshot.coveredKeys && !snapshot.coveredKeys.includes(key)) return unknown('key-not-covered');
  return {status: 'absent'};
}

export function readiness(snapshot, scope, key, now, maxAgeMs) {
  return assess(snapshot, scope, key, now, maxAgeMs).status;
}

// Prefixes that common bundlers inline into code shipped to the browser or app.
const publicPrefix = /^(NEXT_PUBLIC_|VITE_|REACT_APP_|EXPO_PUBLIC_|NUXT_PUBLIC_|GATSBY_|PUBLIC_)/;

export function doctor(scan, targets, snapshots, {maxAgeMs = defaultMaxAgeMs} = {}) {
  /** @type {any[]} Callers append findings from other sources, which have their own fields. */
  const findings = [];
  const checks = [];
  for (const target of targets) {
    const references = scan.references.filter(ref => ref.key && !ref.runtime?.startsWith('github-') && (target.root === '.' || ref.file.startsWith(target.root + '/')));
    const snapshot = snapshots.get(target.scope);
    for (const key of target.required) {
      const binding = wiringEvidence(target, key);
      const {status, reason} = binding.kind === 'inventory'
        ? assess(snapshot, target.scope, binding.key, Date.now(), maxAgeMs)
        : {status: 'unknown', reason: 'binding-not-checkable'};
      const evidence = references.filter(ref => ref.key === key);
      checks.push({target: target.id, key, status, ...(reason && {reason}), observedAt: snapshot?.observedAt, evidence, binding});
      if (status === 'absent') findings.push({rule: 'missing-required', target: target.id, key, evidence, binding});
    }
    for (const ref of references) {
      if (!Object.hasOwn(target.properties, ref.key)) {
        findings.push({rule: 'undeclared-reference', target: target.id, key: ref.key, evidence: [ref]});
      } else if (target.properties[ref.key]['x-envsync-sensitive'] === true
        && publicPrefix.test(ref.key)) {
        findings.push({rule: 'potential-public-sensitive-key', target: target.id, key: ref.key, evidence: [ref]});
      }
    }
  }
  return {checks, findings, skipped: scan.skipped};
}

function workloadIdentity(target) {
  const binding = target.kubernetes;
  return binding && JSON.stringify([binding.file, binding.workload, binding.container]);
}

export function guard(base, head, before, after, references = []) {
  const fingerprint = finding => JSON.stringify([finding.rule, finding.target, finding.key, finding.binding?.key]);
  const existing = new Set(before.findings.map(fingerprint));
  const findings = after.findings.filter(finding => !existing.has(fingerprint(finding)));
  const proposed = new Map(head.map(target => [target.id, target]));
  for (const target of base) {
    const next = proposed.get(target.id);
    if (!next || next.scope !== target.scope || next.root !== target.root
      || next.compose !== target.compose || next.service !== target.service
      || workloadIdentity(next) !== workloadIdentity(target)) {
      findings.push({rule: 'protected-mapping-change', target: target.id});
      continue;
    }
    const scoped = references.filter(ref => !ref.runtime?.startsWith('github-')
      && (next.root === '.' || ref.file.startsWith(next.root + '/')));
    findings.push(...contractChanges(target, next, scoped));
    for (const key of target.required) {
      if (!next.required.includes(key)) {
        findings.push({rule: 'required-key-removed', target: target.id, key});
        continue;
      }
      const previous = wiringEvidence(target, key);
      const proposed = wiringEvidence(next, key);
      if ((previous.kind === 'inventory' && proposed.kind !== 'inventory')
        || (previous.resourceKind && ['resourceKind', 'resourceName', 'resourceKey'].some(field => previous[field] !== proposed[field]))) {
        findings.push({rule: 'protected-binding-changed', target: target.id, key});
      }
    }
  }
  return findings;
}

const interpolation = /\$[{(A-Za-z_]/;
const escapes = {'"': '"', '\\': '\\', $: '$', n: '\n', r: '\r', t: '\t'};

// Returns undefined for syntax whose value would depend on the shell or loader.
function dotenvValue(raw) {
  if (raw.startsWith("'")) return /^'([^']*)'(?:\s*#.*)?$/.exec(raw)?.[1];
  if (raw.startsWith('"')) {
    const quoted = /^"((?:[^"\\]|\\.)*)"(?:\s*#.*)?$/.exec(raw);
    if (!quoted) return;
    let supported = true;
    const value = quoted[1].replace(/\\(.)|\$(?=[{(A-Za-z_])/g, (match, escaped) => {
      if (escaped !== undefined && Object.hasOwn(escapes, escaped)) return escapes[escaped];
      supported = false;
      return match;
    });
    return supported ? value : undefined;
  }
  const bare = /^([^"'#`]*?)(?:\s*#.*)?$/.exec(raw)?.[1];
  return bare === undefined || interpolation.test(bare) ? undefined : bare.trim();
}

export function parseDotenv(text) {
  const values = new Map();
  const findings = [];
  const lines = text.split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const match = /^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=\s*(.*?)\s*$/.exec(line);
    const value = match ? dotenvValue(match[2]) : undefined;
    if (value === undefined) {
      findings.push({rule: 'unsupported-dotenv-line', ...(match && {key: match[1]}), line: index + 1});
      continue;
    }
    const key = match[1];
    if (values.has(key)) findings.push({rule: 'duplicate-key', key, line: index + 1});
    values.set(key, value);
  }
  return {values, findings};
}

export function validate(target, {values, findings}) {
  const rejected = new Set();
  for (const finding of findings) {
    if (finding.rule !== 'unsupported-dotenv-line' || finding.key === undefined) continue;
    // A rejected line can be part of a multiline secret, so only echo declared names.
    if (Object.hasOwn(target.properties, finding.key)) rejected.add(finding.key);
    else delete finding.key;
  }
  for (const key of target.required) {
    if (!values.has(key) && !rejected.has(key)) findings.push({rule: 'missing-required', key});
  }
  for (const [key, value] of values) {
    if (!Object.hasOwn(target.properties, key)) continue;
    const rule = target.properties[key];
    let valid = true;
    if (rule.type === 'integer') {
      const number = Number(value);
      valid = /^[+-]?\d+$/.test(value) && Number.isSafeInteger(number)
        && number >= (rule.minimum ?? -Infinity) && number <= (rule.maximum ?? Infinity);
    } else if (rule.type === 'boolean') {
      valid = value === 'true' || value === 'false';
    } else {
      valid = [...value].length >= (rule.minLength ?? 0) && (rule.format !== 'uri' || URL.canParse(value));
    }
    if (!valid) findings.push({rule: 'invalid-value', key});
  }
  return findings;
}

// A starting point for the owner to review, guessed from the name alone.
export function suggestRule(key) {
  if (/(^|_)PORT$/.test(key)) return {type: 'integer', minimum: 1, maximum: 65535};
  if (/(^|_)(URL|URI)$/.test(key)) return {type: 'string', format: 'uri'};
  if (/^(ENABLE|DISABLE)_|_(ENABLED|DISABLED)$/.test(key)) return {type: 'boolean'};
  return {type: 'string'};
}

const defaultBlockingRules = [
  'missing-required', 'protected-mapping-change', 'required-key-removed', 'protected-binding-changed',
  'contract-tightened', 'referenced-key-removed',
];
const configurableRules = new Set([...defaultBlockingRules, 'undeclared-reference', 'potential-public-sensitive-key', 'possible-secret-exposure']);

export function readPolicy(text) {
  const value = parseJson(text, 'The guard policy');
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !['mode', 'blockingRules', 'requireFreshInventory'].includes(key))) {
    throw new EnvSyncError('Invalid guard policy.');
  }
  const {mode = 'advisory', blockingRules = defaultBlockingRules, requireFreshInventory = false} = value;
  if (!['advisory', 'blocking'].includes(mode) || typeof requireFreshInventory !== 'boolean'
    || !Array.isArray(blockingRules) || blockingRules.some(rule => !configurableRules.has(rule))) {
    throw new EnvSyncError('Invalid guard policy.');
  }
  return {
    mode,
    requireFreshInventory,
    blockingRules: requireFreshInventory ? [...blockingRules, 'required-inventory-unknown'] : blockingRules,
  };
}
