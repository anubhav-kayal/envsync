// Bundles the browser dashboard (React, TSX) into src/server/web/dist. The server itself stays plain JavaScript.
import {build} from 'esbuild';
import {cp, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';

const root = new URL('../', import.meta.url);
const source = new URL('web/src/', root);
const defaultOutput = new URL('src/server/web/dist/', root);

/**
 * Writes the bundle; a smaller, unminified one is kept for a watch run or for debugging. `output` is another folder
 * (a URL ending in a slash), so a test can build without touching the one the server reads.
 */
export async function buildWeb({minify = true, output = defaultOutput} = {}) {
  await rm(output, {recursive: true, force: true});
  await mkdir(new URL('fonts/', output), {recursive: true});
  const result = await build({
    entryPoints: {app: fileURLToPath(new URL('main.tsx', source))},
    outdir: fileURLToPath(output),
    bundle: true,
    format: 'esm',
    target: ['es2022', 'chrome110', 'firefox110', 'safari16'],
    jsx: 'automatic',
    minify,
    legalComments: 'none',
    logLevel: 'warning',
    metafile: true,
    // The fonts are copied beside the stylesheet below, so the url() in the CSS stays as written.
    external: ['*.woff2'],
    define: {'process.env.NODE_ENV': '"production"'},
  });
  await cp(new URL('fonts/', source), new URL('fonts/', output), {recursive: true});
  await writeFile(new URL('index.html', output), await readFile(new URL('index.html', source)));
  return result;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = await buildWeb({minify: !process.argv.includes('--dev')});
  const bytes = Object.entries(result.metafile.outputs).map(([name, {bytes}]) => name.split('/').pop() + ' ' + bytes + ' bytes');
  console.log('Dashboard bundle written to src/server/web/dist: ' + bytes.join(', '));
}
