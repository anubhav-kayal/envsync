// Runs the dashboard's component tests (web/test/*.test.tsx) inside npm test, with no Docker and no browser.
// esbuild compiles the TSX; React and the testing libraries are loaded from node_modules; happy-dom is the page.
import {build} from 'esbuild';
import {mkdir, mkdtemp, readdir, realpath, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const tests = new URL('../web/test/', import.meta.url);
const entries = (await readdir(tests, {recursive: true})).filter(name => name.endsWith('.test.tsx')).sort();

// A fresh folder per run, so two runs at once never overwrite or delete each other's files.
// It sits under the repo's node_modules so the compiled tests still find React and the testing libraries.
const cache = fileURLToPath(new URL('../node_modules/.cache/', import.meta.url));
await mkdir(cache, {recursive: true});
const outDir = await mkdtemp(join(await realpath(cache), 'envsync-web-tests-'));
const out = pathToFileURL(outDir + '/');
try {
  await build({
    entryPoints: entries.map(name => fileURLToPath(new URL(name, tests))),
    outdir: outDir,
    outbase: fileURLToPath(new URL('../web/', import.meta.url)),
    bundle: true,
    splitting: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    jsx: 'automatic',
    packages: 'external',
    // Styles are not needed to test behaviour.
    loader: {'.css': 'empty'},
    logLevel: 'warning',
  });

  // Each file registers its own tests with node:test as it is imported.
  for (const name of entries) await import(new URL('test/' + name.replace(/\.tsx$/, '.js'), out).href);
} finally {
  // Importing has read every file by now; the tests only use what is already loaded.
  await rm(outDir, {recursive: true, force: true});
}
