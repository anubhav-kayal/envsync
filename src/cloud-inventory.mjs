import {EnvSyncError} from './errors.mjs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {keyPattern} from './scan.mjs';

const maxResources = 5000;
const scopePattern = /^[A-Za-z0-9][\w.-]{0,99}$/;
const resourcePatterns = {
  'gcp-secret-manager': /^[A-Za-z0-9_-]{1,255}$/,
  'azure-key-vault': /^[A-Za-z0-9-]{1,127}$/,
};

function providerCommand(config) {
  if (config.provider === 'gcp-secret-manager') {
    if (typeof config.project !== 'string' || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(config.project)) {
      throw new EnvSyncError('Invalid Google Cloud project ID.');
    }
    if (config.location !== undefined && (typeof config.location !== 'string'
      || !/^[a-z][a-z0-9-]{1,39}$/.test(config.location))) throw new EnvSyncError('Invalid Google Cloud location.');
    return {
      executable: process.env.ENVSYNC_GCLOUD ?? 'gcloud',
      args: ['secrets', 'list', '--project=' + config.project, '--format=json(name)',
        '--limit=' + (maxResources + 1), '--quiet', ...(config.location ? ['--location=' + config.location] : [])],
      name: record => {
        if (typeof record?.name !== 'string') return null;
        const location = record.name.match(/^projects\/[^/]+(?:\/locations\/([^/]+))?\/secrets\/([^/]+)$/);
        return location && (location[1] ?? '') === (config.location ?? '') ? location[2] : null;
      },
    };
  }
  if (config.provider !== 'azure-key-vault' || typeof config.vault !== 'string'
    || !/^[a-z][a-z0-9-]{1,22}[a-z0-9]$/i.test(config.vault)
    || (config.subscription !== undefined && (typeof config.subscription !== 'string'
      || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(config.subscription)))) {
    throw new EnvSyncError('Invalid Azure Key Vault configuration.');
  }
  return {
    executable: process.env.ENVSYNC_AZ ?? (process.platform === 'win32' ? 'az.exe' : 'az'),
    args: ['keyvault', 'secret', 'list', '--vault-name', config.vault,
      '--query', '[].{id:id,enabled:attributes.enabled}', '--output', 'json', '--only-show-errors',
      ...(config.subscription ? ['--subscription', config.subscription] : [])],
    name: record => {
      if (typeof record?.id !== 'string') return null;
      const url = new URL(record.id);
      const parts = /^\/secrets\/([^/]+)$/.exec(url.pathname);
      if (url.protocol !== 'https:' || url.hostname.split('.')[0] !== config.vault.toLowerCase() || !parts) return null;
      return parts[1].toLowerCase();
    },
    unavailable: record => record.enabled !== true,
  };
}

export function cloudInventory(config, execute = execFileSync) {
  const {provider, scope, mapping} = config;
  const pattern = resourcePatterns[provider];
  if (!Object.hasOwn(resourcePatterns, provider) || typeof scope !== 'string' || !scopePattern.test(scope)
    || !mapping || typeof mapping !== 'object' || Array.isArray(mapping)) {
    throw new EnvSyncError('Invalid cloud inventory configuration.');
  }
  const entries = Object.entries(mapping);
  const names = new Map();
  if (!entries.length || entries.length > maxResources) throw new EnvSyncError('Invalid cloud key mapping.');
  for (const [key, raw] of entries) {
    if (!keyPattern.test(key) || typeof raw !== 'string' || !pattern.test(raw)) throw new EnvSyncError('Invalid cloud key mapping.');
    const name = provider === 'azure-key-vault' ? raw.toLowerCase() : raw;
    if (names.has(name)) throw new EnvSyncError('Duplicate cloud key mapping.');
    names.set(name, key);
  }

  const command = providerCommand(config);
  const observedAt = new Date().toISOString();
  const response = JSON.parse(execute(command.executable, command.args, {
    cwd: tmpdir(), encoding: 'utf8', timeout: 30000, maxBuffer: 8 * 1024 * 1024,
    windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
    env: {...process.env, AZURE_EXTENSION_USE_DYNAMIC_INSTALL: 'no'},
  }));
  if (!Array.isArray(response)) throw new EnvSyncError('Invalid cloud inventory response.');
  const keys = new Set();
  const coveredKeys = new Set(names.values());
  let complete = response.length <= maxResources;
  for (const record of response.slice(0, maxResources)) {
    const name = command.name(record);
    if (!name) {
      complete = false;
      continue;
    }
    const key = names.get(name);
    if (!key) continue;
    if (command.unavailable?.(record)) coveredKeys.delete(key);
    else keys.add(key);
  }
  return {scope, observedAt, complete, keys: [...keys].sort(), coveredKeys: [...coveredKeys].sort()};
}
