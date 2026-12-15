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
