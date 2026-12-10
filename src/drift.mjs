import {EnvSyncError, parseJson} from './errors.mjs';
import {keyPattern} from './scan.mjs';

const scopePattern = /^[\w.-]{1,100}$/;
const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

export function driftPolicy(source) {
  const {exceptions} = parseJson(source, 'The drift exceptions file');
  if (!Array.isArray(exceptions) || exceptions.length > 1000) throw new EnvSyncError('Invalid drift exceptions.');
  const seen = new Set();
  return exceptions.map(entry => {
    const {key, presentIn, absentIn, expiresAt, owner, reason} = entry;
    if (typeof key !== 'string' || !keyPattern.test(key)
      || ![presentIn, absentIn, owner].every(value => typeof value === 'string' && scopePattern.test(value))
      || presentIn === absentIn || typeof expiresAt !== 'string' || !timestamp.test(expiresAt)
      || !Number.isFinite(Date.parse(expiresAt))
      || typeof reason !== 'string' || !reason.trim() || reason.length > 300) {
      throw new EnvSyncError('Invalid drift exception.');
    }
    const identity = JSON.stringify([key, presentIn, absentIn]);
    if (seen.has(identity)) throw new EnvSyncError('Duplicate drift exception.');
    seen.add(identity);
    return {key, presentIn, absentIn, expiresAt, owner, reason};
  });
}

export function compareInventories(left, right, exceptions = [], now = Date.now()) {
  if (left.scope === right.scope && exceptions.length) throw new EnvSyncError('Exceptions require distinct scopes.');
  const first = new Set(left.keys);
  const second = new Set(right.keys);
  const approved = new Map(exceptions.map(entry => [
    JSON.stringify([entry.key, entry.presentIn, entry.absentIn]), entry,
  ]));
  const checks = [];
  for (const key of [...new Set([...first, ...second])].sort()) {
    if (first.has(key) === second.has(key)) continue;
    const [present, missing] = first.has(key) ? [left, right] : [right, left];
    const exception = approved.get(JSON.stringify([key, present.scope, missing.scope]));
    const status = !missing.complete || (missing.coveredKeys && !missing.coveredKeys.includes(key)) ? 'unknown'
      : exception && Date.parse(exception.expiresAt) > now ? 'approved-difference' : 'absent-at-snapshot';
    checks.push({
      key, target: missing.scope, presentIn: present.scope, status,
      observations: {present: present.observedAt, missing: missing.observedAt},
      ...(status === 'approved-difference' ? {approval: {owner: exception.owner, expiresAt: exception.expiresAt}} : {}),
    });
  }
  return checks;
}
