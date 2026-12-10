import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';

const script = fileURLToPath(new URL('./python.py', import.meta.url));

export function scanPython(files) {
  if (!files.size) return {references: [], skipped: []};
  const entries = [...files];
  const binary = process.env.ENVSYNC_PYTHON ?? (process.platform === 'win32' ? 'py' : 'python3');
  const options = process.platform === 'win32' && binary === 'py' ? ['-3'] : [];
  const result = spawnSync(binary, [...options, '-I', '-B', script], {
    input: JSON.stringify(entries.map(([, source]) => source)),
    cwd: tmpdir(), timeout: 10000, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8',
    windowsHide: true,
  });

  if (result.status !== 0) {
    const reason = result.error?.code === 'ENOENT' ? 'python-unavailable' : 'python-parser-failed';
    return {references: [], skipped: entries.map(([file]) => ({file, reason}))};
  }
  const references = [];
  const skipped = [];
  const parsed = JSON.parse(result.stdout);
  for (const [index, [file]] of entries.entries()) {
    const item = parsed[index];
    if (item.reason) skipped.push({file, reason: item.reason});
    else for (const ref of item.references) references.push({file, ...ref});
  }
  return {references, skipped};
}
