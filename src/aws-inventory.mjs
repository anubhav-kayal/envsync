import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {EnvSyncError} from './errors.mjs';
import {keyPattern} from './scan.mjs';

const scopePattern = /^[A-Za-z0-9][\w.-]{1,100}$/;
const prefixPattern = /^(?:[A-Za-z0-9_-]+\/)+$/;
const regionPattern = /^[a-z]{2}(?:-[a-z0-9]+)+-\d+$/;
const MAX_ITEMS = 5000;

function awsTarget(config) {
  const {region, prefix, scope, profile} = config;
  if (typeof region !== 'string' || !regionPattern.test(region)
    || typeof prefix !== 'string' || !prefixPattern.test(prefix) || prefix.length > 256
    || typeof scope !== 'string' || !scopePattern.test(scope)
    || (profile !== undefined && (typeof profile !== 'string' || !scopePattern.test(profile)))) {
    throw new EnvSyncError('Invalid AWS inventory configuration.');
  }

  return {region, prefix, scope, profile};
}

function runSecretsManager(target, operation, args, execute) {
  const command = [
    'secretsmanager', operation, '--region', target.region,
    '--output', 'json', '--no-cli-pager', '--no-cli-auto-prompt', ...args,
  ];
  if (target.profile) command.push('--profile', target.profile);
  const raw = execute(process.env.ENVSYNC_AWS ?? 'aws', command, {
    cwd: tmpdir(),
    encoding: 'utf8',
    timeout: 30000,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
    env: {...process.env, AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: 'true'},
  });
  return JSON.parse(raw);
}

export function awsInventory(config, execute = execFileSync) {
  const target = awsTarget(config);
  const {prefix, scope} = target;
  const observedAt = new Date().toISOString();
  const output = runSecretsManager(target, 'list-secrets', [
    '--filters', JSON.stringify([{Key: 'name', Values: [prefix]}]),
    '--max-items', String(MAX_ITEMS), '--query', '{SecretList:SecretList[].Name,NextToken:NextToken}',
  ], execute);
  if (!Array.isArray(output?.SecretList) || output.SecretList.length > MAX_ITEMS
    || output.SecretList.some(name => typeof name !== 'string')
    || (output.NextToken != null && (typeof output.NextToken !== 'string' || !output.NextToken))) {
    throw new EnvSyncError('Invalid AWS inventory response.');
  }
  const keys = new Set();
  let complete = output.NextToken == null;
  for (const name of output.SecretList) {
    const key = name.startsWith(prefix) ? name.slice(prefix.length) : '';
    if (keyPattern.test(key)) keys.add(key);
    else complete = false;
  }
  return {scope, observedAt, complete, keys: [...keys].sort()};
}


export function rotateAwsSecret(config, {key, apply, requestId}, execute = execFileSync) {
  const target = awsTarget(config);
  const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
  if (typeof key !== 'string' || !keyPattern.test(key) || key.length > 256
    || (apply && !uuid.test(requestId ?? ''))) {
    throw new EnvSyncError('Select a secret key and provide a UUID when applying rotation.');
  }
  const name = target.prefix + key;
  const description = runSecretsManager(target, 'describe-secret', [
    '--secret-id', name, '--query', '{Name:Name,RotationEnabled:RotationEnabled,DeletedDate:DeletedDate}',
  ], execute);
  if (description?.Name !== name || description.RotationEnabled !== true || description.DeletedDate != null) {
    throw new EnvSyncError('Rotation must already be enabled for the selected secret.');
  }
  const plan = {scope: target.scope, key, region: target.region, status: 'planned'};
  if (!apply) return plan;

  const output = runSecretsManager(target, 'rotate-secret', [
    '--secret-id', name, '--client-request-token', requestId,
    '--query', '{Name:Name,VersionId:VersionId}',
  ], execute);
  if (output?.Name !== name || output.VersionId !== requestId) {
    throw new EnvSyncError('Rotation could not be confirmed. Inspect provider events before retrying.');
  }
  return {...plan, status: 'requested', requestId};
}
