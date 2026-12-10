import {EnvSyncError} from './errors.mjs';
import {keyPattern} from './scan.mjs';

export function impact(report, key) {
  if (!keyPattern.test(key ?? '')) throw new EnvSyncError('Invalid key.');
  const references = report.references.filter(ref => ref.key === key);
  const targets = report.checks.filter(check => check.key === key);
  return {
    references,
    targets: targets.map(check => ({
      target: check.target,
      key,
      status: check.status,
      ...(check.reason && {reason: check.reason}),
      binding: check.binding,
    })),
    skipped: report.skipped,
  };
}

const recipes = [
  {
    rule: 'redis-localhost-refused',
    key: 'REDIS_URL',
    pattern: /\bECONNREFUSED\s+(?:127\.0\.0\.1|localhost):6379\b/,
    remediation: 'Check whether the Redis client falls back to localhost when REDIS_URL is missing.',
  },
  {
    rule: 'database-url-missing',
    key: 'DATABASE_URL',
    pattern: /\b(?:environment variable not found|missing environment variable):\s*DATABASE_URL\b/i,
    remediation: 'Check that DATABASE_URL is wired to the process that starts the database client.',
  },
];

export function diagnose(log, checks) {
  const findings = [];
  for (const recipe of recipes) {
    if (!recipe.pattern.test(log)) continue;
    const relevant = checks.filter(check => check.key === recipe.key);
    for (const check of relevant) {
      if (check.status === 'present') continue;
      findings.push({
        rule: recipe.rule,
        target: check.target,
        key: check.key,
        status: check.status,
        confidence: 'inferred',
        remediation: recipe.remediation,
        evidence: check.evidence,
      });
    }
  }
  return findings;
}

export function correlate(events, deployment, windowMs = 30 * 60 * 1000) {
  const time = Date.parse(deployment.occurredAt);
  if (!Number.isFinite(time) || !Number.isSafeInteger(windowMs) || windowMs <= 0) throw new EnvSyncError('Invalid deployment time.');
  return events.flatMap(event => {
    const eventTime = Date.parse(event.occurredAt);
    if (!Number.isFinite(eventTime) || !keyPattern.test(event.key ?? '')) return [];
    const exact = deployment.id && event.deploymentId === deployment.id;
    const near = eventTime <= time && eventTime >= time - windowMs;
    if (!exact && !near) return [];
    return [{
      occurredAt: new Date(eventTime).toISOString(),
      key: event.key,
      confidence: exact ? 'deployment-id' : 'time-window',
    }];
  }).sort((a, b) => b.occurredAt.localeCompare(a.occurredAt) || a.key.localeCompare(b.key));
}

export function dependencyGraph(references, checks) {
  const nodes = new Map();
  const edges = new Map();
  function node(kind, label) {
    const id = kind + ':' + label;
    nodes.set(id, {id, kind, label});
    return id;
  }
  function connect(source, relation, target) {
    edges.set(JSON.stringify([source, relation, target]), {source, relation, target});
  }
  for (const ref of references) {
    if (ref.key) connect(node('source', ref.file), 'reads', node('variable', ref.key));
  }
  for (const check of checks) {
    const variable = node('variable', check.key);
    connect(node('target', check.target), 'requires', variable);
    if (check.binding?.file) {
      const manifest = node('manifest', check.binding.file);
      connect(manifest, 'wires', variable);
      if (check.binding.kind === 'inventory') connect(variable, 'maps-to', node('input', check.binding.key));
      if (check.binding.resourceKind) {
        const {resourceKind, resourceName, resourceKey} = check.binding;
        connect(variable, 'maps-to', node('resource', [resourceKind, resourceName, resourceKey].join('/')));
      }
    }
  }
  return {nodes: [...nodes.values()], edges: [...edges.values()]};
}
