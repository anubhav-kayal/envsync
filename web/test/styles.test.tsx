import './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';

// happy-dom has no layout, so these guard the rules a real browser needed (found in the browser pass of the variables release).
test('a checkbox in a group of choices keeps its own width, so its label sits beside it', async () => {
  const css = await readFile('web/src/styles/screens.css', 'utf8');
  assert.match(css, /\.choice input \{[^}]*flex: none;[^}]*width: auto;/);
});

test('a card whose head holds a title and an action has its own padding, rule and title type', async () => {
  const css = await readFile('web/src/styles/pages.css', 'utf8');
  assert.match(css, /\.card > \.card-head \{[^}]*padding: 10px 18px;[^}]*border-bottom/);
  assert.match(css, /\.card-head h3 \{[^}]*text-transform: uppercase;/);
});

test('a long key name wraps inside its row instead of widening the page at 375px', async () => {
  const css = await readFile('web/src/styles/pages.css', 'utf8');
  assert.match(css, /\.arows \.who2 b \{[^}]*min-width: 0;[^}]*overflow-wrap: anywhere;/);
});

test('a choice inside a field keeps its radio or box beside its words instead of spreading to both edges', async () => {
  const css = await readFile('web/src/styles/screens.css', 'utf8');
  assert.match(css, /\.field \.choice \{[^}]*justify-content: flex-start;/);
});

test('the name and address of a stored environment line up at the left of their row', async () => {
  const css = await readFile('web/src/styles/vault.css', 'utf8');
  assert.match(css, /\.envrow \.who \{[^}]*flex-direction: column;[^}]*align-items: flex-start;/);
});
