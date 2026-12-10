import {EnvSyncError} from './errors.mjs';
import { parseDocument } from 'yaml';
import { keyPattern } from './scan.mjs';

export function readWiring(tree, compose, service) {
  const document = parseDocument(tree.read(compose), {prettyErrors: false, merge: false});
  if (document.errors.length || document.warnings.length) throw new EnvSyncError('Invalid Compose document.');
  const config = document.toJS({maxAliasCount: 0, mapAsMap: true});
  const services = config instanceof Map && config.get('services');
  const definition = services instanceof Map && services.get(service);
  if (!(definition instanceof Map)) throw new EnvSyncError('Compose service is unavailable.');
  const environment = definition.get('environment');
  if (environment == null) return new Map();

  if (!(environment instanceof Map) && !Array.isArray(environment)) throw new EnvSyncError('Invalid Compose environment.');
  const entries = environment instanceof Map
    ? environment
    : environment.map(entry => {
      if (typeof entry !== 'string') throw new EnvSyncError('Invalid Compose environment entry.');
      const separator = entry.indexOf('=');
      return separator === -1 ? [entry, null] : [entry.slice(0, separator), entry.slice(separator + 1)];
    });

  const wiring = new Map();
  for (const [key, value] of entries) {
    if (typeof key !== 'string' || !keyPattern.test(key) || wiring.has(key)) {
      throw new EnvSyncError('Invalid or duplicate Compose environment key.');
    }
    if (value === null) {
      wiring.set(key, {kind: 'inventory', key});
      continue;
    }
    const reference = typeof value === 'string' && /^\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))$/.exec(value);
    if (reference) {
      wiring.set(key, {kind: 'inventory', key: reference[1] ?? reference[2]});
      continue;
    }
    wiring.set(key, {kind: typeof value === 'string' && value.includes('$') ? 'unknown' : 'literal'});
  }
  return wiring;
}

export function wiringEvidence(target, key) {
  if (target.kubernetes) {
    const {file, workload, container} = target.kubernetes;
    return {...(target.wiring.get(key) ?? {kind: 'unknown'}), file, workload, container};
  }
  if (!target.compose) return {kind: 'inventory', key};
  const binding = target.wiring.get(key) ?? {kind: 'unknown'};
  return {...binding, file: target.compose, service: target.service};
}
