import {EnvSyncError} from './errors.mjs';
import {spawn} from 'node:child_process';
import {parseDotenv, validate} from './policy.mjs';

const inherited = [
  'PATH', 'HOME', 'USERPROFILE', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT',
  'TMPDIR', 'TEMP', 'TMP', 'LANG', 'LC_ALL', 'TERM',
];

export function runtimeEnvironment(target, contents, parent = process.env) {
  const input = parseDotenv(contents);
  const findings = validate(target, input);
  if (findings.length) return {findings};
  const env = Object.create(null);
  for (const allowed of inherited) {
    const actual = Object.keys(parent).find(key => key.toUpperCase() === allowed);
    if (actual && parent[actual] !== undefined) env[actual] = parent[actual];
  }
  for (const [key, value] of input.values) {
    if (!Object.hasOwn(target.properties, key)) continue;
    if (inherited.includes(key.toUpperCase()) || /^(NODE_OPTIONS|LD_PRELOAD|LD_LIBRARY_PATH|DYLD_)/i.test(key)) {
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
