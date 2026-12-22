import {spawn} from 'node:child_process';
import {EnvSyncError} from './errors.mjs';
import {parseDotenv, validate} from './policy.mjs';

const inherited = [
  'PATH', 'HOME', 'USERPROFILE', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT',
  'TMPDIR', 'TEMP', 'TMP', 'LANG', 'LC_ALL', 'TERM',
];

export function runtimeEnvironment(target, contents, parent = process.env) {
  return environmentFromInput(target, parseDotenv(contents), parent);
}

/**
 * The child's environment from values already read (`input.values`), for a target: the inherited basics plus the keys
 * the contract declares, once they validate. `reserved` names a key that must never be passed on even if declared.
 * @param {any} target
 * @param {{values: Map<string, string>, findings: any[]}} input
 * @param {Record<string, string | undefined>} [parent]
 * @param {string[]} [reserved]
 */
export function environmentFromInput(target, input, parent = process.env, reserved = []) {
  const findings = validate(target, input);
  if (findings.length) return {findings};
  const env = Object.create(null);
  for (const allowed of inherited) {
    const actual = Object.keys(parent).find(key => key.toUpperCase() === allowed);
    if (actual && parent[actual] !== undefined) env[actual] = parent[actual];
  }
  for (const [key, value] of input.values) {
    if (!Object.hasOwn(target.properties, key)) continue;
    if (inherited.includes(key.toUpperCase()) || reserved.includes(key.toUpperCase()) || /^(NODE_OPTIONS|LD_PRELOAD|LD_LIBRARY_PATH|DYLD_)/i.test(key)) {
      findings.push({rule: 'unsafe-process-environment', key});
      continue;
    }
    if (value.includes('\0')) {
      findings.push({rule: 'invalid-value', key});
      continue;
    }
    env[key] = value;
  }
  return {env, findings};
}

export function runChild(argv, env, start = spawn) {
  const [file, ...args] = argv;
  if (!file) throw new EnvSyncError('Expected a command after --.');
  return new Promise((resolve, reject) => {
    const child = start(file, args, {env, stdio: 'inherit', shell: false});
    /** @type {NodeJS.Signals[]} */
    const signals = ['SIGINT', 'SIGTERM'];
    const listeners = signals.map(signal => () => { child.kill(signal); });
    for (const [index, signal] of signals.entries()) process.on(signal, listeners[index]);
    function cleanup() {
      for (const [index, signal] of signals.entries()) process.off(signal, listeners[index]);
    }
    child.once('error', error => {
      cleanup();
      reject(error);
    });
    child.once('exit', (code, signal) => {
      cleanup();
      resolve(code ?? (signal === 'SIGINT' ? 130 : signal === 'SIGTERM' ? 143 : 1));
    });
  });
}
