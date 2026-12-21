import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import test from 'node:test';
import {buildWeb} from '../scripts/build-web.mjs';
import {bundleMissingMessage, loadBundle} from '../src/server/web-assets.mjs';

test('the dashboard bundle builds and is served under /app/ with nothing inline and no third-party address', async () => {
  // Built into its own folder, so two test runs at once cannot overwrite each other's bundle.
  const folder = await mkdtemp(tmpdir() + '/envsync-dashboard-');
  const output = pathToFileURL(folder + '/');
  let assets;
  try {
    await buildWeb({output});
    assets = await loadBundle(output);
  } finally {
    await rm(folder, {recursive: true, force: true});
  }
  for (const path of ['/', '/app/', '/app/app.js', '/app/app.css', '/app/fonts/instrument-sans.woff2', '/app/fonts/jetbrains-mono.woff2',
    '/app/fonts/OFL-instrument-sans.txt', '/app/fonts/OFL-jetbrains-mono.txt']) {
    assert.ok(assets.has(path), path + ' is not served');
  }
  assert.equal(assets.get('/app/fonts/instrument-sans.woff2')?.type, 'font/woff2');
  assert.match(assets.get('/app/app.js')?.type ?? '', /^text\/javascript/);
  assert.equal(assets.get('/'), assets.get('/app/'), 'the page is served at the root and at /app/');
  const page = assets.get('/')?.body.toString() ?? '';
  assert.match(page, /<script src="\/app\/app\.js" type="module"><\/script>/);
  assert.doesNotMatch(page, /<script(?![^>]*\bsrc=)/);
  assert.doesNotMatch(page, /\sstyle=|\son[a-z]+=/);
  assert.doesNotMatch(page, /https?:\/\/(?!www\.w3\.org)/);
  const css = assets.get('/app/app.css')?.body.toString() ?? '';
  assert.match(css, /url\(fonts\/instrument-sans\.woff2\)/);
  assert.doesNotMatch(css, /url\(["']?https?:/);
  assert.doesNotMatch(assets.get('/app/app.js')?.body.toString() ?? '', /dangerouslySetInnerHTML:\s*\{/);
});

test('a missing bundle is an empty map and the startup message says how to build it', async () => {
  const empty = await mkdtemp(tmpdir() + '/envsync-bundle-');
  try {
    assert.equal((await loadBundle(pathToFileURL(empty + '/missing/'))).size, 0);
  } finally {
    await rm(empty, {recursive: true, force: true});
  }
  assert.match(bundleMissingMessage, /npm run build:web/);
});
