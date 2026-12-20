import {readdir, readFile} from 'node:fs/promises';
import {extname} from 'node:path';

const types = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
]);

/**
 * Reads every page, script and stylesheet in the web directory, so a new module can never be left out
 * of the list. The page is served at "/" and everything else at its own name.
 * @param {URL} [directory]
 * @returns {Promise<Map<string, {type: string, body: Buffer}>>}
 */
export async function loadAssets(directory = new URL('./web/', import.meta.url)) {
  const assets = new Map();
  for (const name of (await readdir(directory)).sort()) {
    const type = types.get(extname(name));
    if (type) assets.set(name === 'index.html' ? '/' : '/' + name, {type, body: await readFile(new URL(name, directory))});
  }
  return assets;
}

const bundleTypes = new Map([...types, ['.woff2', 'font/woff2'], ['.txt', 'text/plain; charset=utf-8']]);

/**
 * Reads the built dashboard bundle (see scripts/build-web.mjs) and maps its files under /app/. The page is served at "/"
 * and also at /app/. Returns an empty map when the bundle has not been built, so the caller can say so.
 * @param {URL} [directory]
 * @returns {Promise<Map<string, {type: string, body: Buffer}>>}
 */
export async function loadBundle(directory = new URL('./web/dist/', import.meta.url)) {
  const assets = new Map();
  let names;
  try {
    names = /** @type {string[]} */ (await readdir(directory, {recursive: true}));
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return assets;
    throw error;
  }
  for (const name of names.map(entry => entry.split('\\').join('/')).sort()) {
    const type = bundleTypes.get(extname(name));
    if (!type) continue;
    const asset = {type, body: await readFile(new URL(name, directory))};
    if (name === 'index.html') {
      assets.set('/', asset);
      assets.set('/app/', asset);
    } else assets.set('/app/' + name, asset);
  }
  return assets;
}

/** What to tell the operator when the bundle is absent. */
export const bundleMissingMessage =
  'EnvSync: the dashboard bundle (src/server/web/dist) has not been built, so the dashboard page is not served and "/" will answer not found. The API still works. Run "npm run build:web" and restart.';
