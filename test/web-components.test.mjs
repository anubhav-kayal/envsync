// Runs the dashboard's component tests (web/test/*.test.tsx) inside npm test, with no Docker and no browser.
// esbuild compiles the TSX; React and the testing libraries are loaded from node_modules; happy-dom is the page.
import {build} from 'esbuild';
import {mkdir, readdir, rm} from 'node:fs/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';

const tests = new URL('../web/test/', import.meta.url);
const out = new URL('../node_modules/.cache/envsync-web-tests/', import.meta.url);
const entries = (await readdir(tests, {recursive: true})).filter(name => name.endsWith('.test.tsx')).sort();

await rm(out, {recursive: true, force: true});
await mkdir(out, {recursive: true});
await build({
  entryPoints: entries.map(name => fileURLToPath(new URL(name, tests))),
  outdir: fileURLToPath(out),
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
for (const name of entries) await import(pathToFileURL(fileURLToPath(new URL('test/' + name.replace(/\.tsx$/, '.js'), out))).href);
