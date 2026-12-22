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
  assert.match(css, /\.card-head h2 \{[^}]*text-transform: uppercase;/);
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

test('the rows of the stored environments share one set of columns, so their columns start at the same place at every width', async () => {
  const css = await readFile('web/src/styles/vault.css', 'utf8');
  assert.match(css, /\.envlist \{[^}]*display: grid;[^}]*grid-template-columns: minmax\(0, 1\.2fr\) minmax\(0, 1fr\) auto;/);
  assert.match(css, /\.envrow \{[^}]*grid-column: 1 \/ -1;[^}]*grid-template-columns: subgrid;/);
  assert.match(css, /@media \(max-width: 900px\) \{ \.envlist \{ grid-template-columns: minmax\(0, 1fr\); \}/);
});

test('the handoff card sits on the page surface, so its primary button and state read clearly', async () => {
  const css = await readFile('web/src/styles/pages.css', 'utf8');
  assert.match(css, /\.offer\.handoff-offer \{[^}]*background: var\(--surface\);[^}]*color: var\(--ink\);/);
  const source = await readFile('web/src/routes/OpenHandoff.tsx', 'utf8');
  assert.match(source, /className="offer handoff-offer"/);
});

test('the sample project on the dark entry panel keeps its unknown state readable in the light theme too', async () => {
  const css = await readFile('web/src/styles/screens.css', 'utf8');
  assert.match(css, /\.specimen \.st\.unk \{ color: #a3acba; \}/);
});

test('a command box stays dark in both themes, so its light text keeps its contrast', async () => {
  const css = await readFile('web/src/styles/system.css', 'utf8');
  assert.match(css, /\.cmd \{[^}]*background: #0e131c;/);
  assert.doesNotMatch(css, /\.cmd \{[^}]*background: var\(--ink\)/);
});

test('the Find field shows keyboard focus with the same 2px accent outline as every other input', async () => {
  const overlay = await readFile('web/src/styles/overlay.css', 'utf8');
  const screens = await readFile('web/src/styles/screens.css', 'utf8');
  const find = /\.find:focus-within \{ outline: (2px solid var\(--accent\)); outline-offset: (-1px);/.exec(overlay);
  assert.ok(find, 'the field draws the outline round itself while its input has focus');
  assert.ok(screens.includes('.input:focus { outline: ' + find[1] + '; outline-offset: ' + find[2] + ';'), 'the same outline as .input');
  assert.match(overlay, /\.find input \{[^}]*outline: 0;/, 'the inner input adds no second outline');
});
