import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';

export function parseSources(files, {binary, args, language, timeout, env = undefined, serialize = JSON.stringify}) {
  if (!files.size) return {references: [], skipped: []};
  const entries = [...files];
  const result = spawnSync(binary, args, {
    input: serialize(entries.map(([, source]) => source)),
    cwd: tmpdir(), timeout, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8',
    windowsHide: true, env,
  });
  function incomplete(reason) {
    return {references: [], skipped: entries.map(([file]) => ({file, reason}))};
  }
  if (result.status !== 0) {
    return incomplete(language + (/** @type {NodeJS.ErrnoException | undefined} */ (result.error)?.code === 'ENOENT' ? '-unavailable' : '-parser-failed'));
  }
  try {
    const parsed = JSON.parse(result.stdout);
    if (!Array.isArray(parsed) || parsed.length !== entries.length) throw new Error();
    const references = [];
    const skipped = [];
    for (const [index, [file]] of entries.entries()) {
      const item = parsed[index];
      if (item.reason) skipped.push({file, reason: item.reason});
      else for (const ref of item.references) references.push({file, ...ref});
    }
    return {references, skipped};
  } catch {
    return incomplete(language + '-parser-invalid-output');
  }
}
