import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {keyPattern} from './scan.mjs';

const scopePattern = /^[A-Za-z0-9][\w.-]{1,100}$/;
const prefixPattern = /^(?:[A-Za-z0-9_-]+\/)+$/;
const regionPattern = /^[a-z]{2}(?:-[a-z0-9]+)+-\d+$/;
const MAX_ITEMS = 5000;

export function awsInventory(config, execute = execFileSync) {
  const {region, prefix, scope, profile} = config;
  if (typeof region !== 'string' || !regionPattern.test(region)
    || typeof prefix !== 'string' || !prefixPattern.test(prefix) || prefix.length > 256
    || typeof scope !== 'string' || !scopePattern.test(scope)
    || (profile !== undefined && (typeof profile !== 'string' || !scopePattern.test(profile)))) {
    throw new Error('Invalid AWS inventory configuration.');
  }

  const observedAt = new Date().toISOString();
  const args = [
    'secretsmanager', 'list-secrets', '--region', region,
    '--filters', JSON.stringify([{Key: 'name', Values: [prefix]}]),
    '--max-items', String(MAX_ITEMS), '--output', 'json', '--no-cli-pager', '--no-cli-auto-prompt',
    '--query', '{SecretList:SecretList[].Name,NextToken:NextToken}',
  ];
  if (profile) args.push('--profile', profile);

  const raw = execute(process.env.ENVSYNC_AWS ?? 'aws', args, {
    cwd: tmpdir(),
    encoding: 'utf8',
    timeout: 30000,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
    env: {...process.env, AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: 'true'},
  });
  const output = JSON.parse(raw);
  if (!Array.isArray(output?.SecretList) || output.SecretList.length > MAX_ITEMS
    || output.SecretList.some(name => typeof name !== 'string')
    || (output.NextToken != null && (typeof output.NextToken !== 'string' || !output.NextToken))) {
    throw new Error('Invalid AWS inventory response.');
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
