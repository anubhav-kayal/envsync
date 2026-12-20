import './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {render, screen} from './support';

test('the component harness renders React into a happy-dom page', () => {
  render(<button type="button">Copy</button>);
  assert.equal(screen.getByRole('button', {name: 'Copy'}).tagName, 'BUTTON');
  assert.equal(document.body.children.length, 1);
});
