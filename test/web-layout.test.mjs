// Long evidence paths, finding keys and workspace names must wrap instead of scrolling the page sideways at 375px.
// A component test has no layout engine, so this checks the stylesheet rules that make them wrap.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';

const css = async name => readFile(new URL('../web/src/styles/' + name, import.meta.url), 'utf8');
const rule = (source, selector) => {
  const match = source.split('\n').find(line => line.startsWith(selector + ' {'));
  assert.ok(match, selector + ' has a rule');
  return match;
};

test('long file references, findings and group headers wrap rather than widen the page', async () => {
  const screens = await css('screens.css');
  const pages = await css('pages.css');
  for (const selector of ['.refs li', '.refs code', '.group-head h2', '.group-head p']) {
    assert.match(rule(screens, selector), /overflow-wrap: anywhere/, selector);
    assert.match(rule(screens, selector), /min-width: 0/, selector);
  }
  assert.match(rule(pages, '.findings li'), /overflow-wrap: anywhere/);
  assert.match(rule(pages, '.findings li'), /min-width: 0/);
  assert.match(rule(screens, '.group-head'), /flex-wrap: wrap/);
});
