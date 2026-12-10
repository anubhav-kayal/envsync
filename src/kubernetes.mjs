import {parseAllDocuments} from 'yaml';
import {EnvSyncError} from './errors.mjs';
import {keyPattern} from './scan.mjs';

export function readKubernetesWiring(tree, config) {
  const {file, workload, container} = config;
  if (![workload, container].every(value => typeof value === 'string' && /^[a-z0-9.-]{1,253}$/.test(value))) {
    throw new EnvSyncError('Invalid Kubernetes workload mapping.');
  }
  const docs = parseAllDocuments(tree.read(file), {prettyErrors: false, merge: false});
  if (docs.length > 100 || docs.some(doc => doc.errors.length || doc.warnings.length)) {
    throw new EnvSyncError('Invalid Kubernetes manifest.');
  }
  const resources = docs.map(doc => doc.toJS({maxAliasCount: 0}));
  const workloads = resources.filter(resource =>
    resource?.kind === 'Deployment' && resource?.metadata?.name === workload);
  if (workloads.length !== 1) throw new EnvSyncError('Expected one named Deployment.');
  const containers = workloads[0].spec?.template?.spec?.containers;
  if (!Array.isArray(containers)) throw new EnvSyncError('Invalid Deployment containers.');
  const matches = containers.filter(item => item?.name === container);
  if (matches.length !== 1) throw new EnvSyncError('Expected one named container.');
  const entries = matches[0].env ?? [];
  if (!Array.isArray(entries)) throw new EnvSyncError('Invalid container environment.');
  const wiring = new Map();
  for (const item of entries) {
    const key = item?.name;
    if (typeof key !== 'string' || !keyPattern.test(key) || wiring.has(key)) {
      throw new EnvSyncError('Invalid or duplicate container environment key.');
    }
    const secret = item.valueFrom?.secretKeyRef;
    const configMap = item.valueFrom?.configMapKeyRef;
    const resource = secret ?? configMap;
    if (resource && typeof resource.name === 'string' && /^[a-z0-9.-]{1,253}$/.test(resource.name)
      && typeof resource.key === 'string' && keyPattern.test(resource.key)) {
      wiring.set(key, {kind: 'unknown', resourceKind: secret ? 'Secret' : 'ConfigMap',
        resourceName: resource.name, resourceKey: resource.key});
    } else {
      wiring.set(key, {kind: 'unknown'});
    }
  }
  return wiring;
}
