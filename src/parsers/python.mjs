import {fileURLToPath} from 'node:url';
import {parseSources} from './process.mjs';

const script = fileURLToPath(new URL('./python.py', import.meta.url));

export function scanPython(files) {
  const binary = process.env.ENVSYNC_PYTHON ?? (process.platform === 'win32' ? 'py' : 'python3');
  const options = process.platform === 'win32' && binary === 'py' ? ['-3'] : [];
  return parseSources(files, {
    binary, args: [...options, '-I', '-B', script], language: 'python', timeout: 10000,
  });
}
