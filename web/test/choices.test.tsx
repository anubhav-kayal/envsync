import {fireEvent, render, screen} from './support';
import assert from 'node:assert/strict';
import {useState} from 'react';
import {test} from 'node:test';
import {Choices} from '../src/components/Field';

function Harness({onChange}: {onChange: (next: string[]) => void}) {
  const [chosen, setChosen] = useState<string[]>(['a']);
  return <Choices legend="What it may do" hint="Pick some." options={[{value: 'a', label: 'Alpha'}, {value: 'b', label: 'Beta', note: 'Later.'}]} chosen={chosen}
    onChange={next => { setChosen(next); onChange(next); }} />;
}

test('choices are checkboxes under a legend, each named by its label, and they report the whole selection', () => {
  const seen: string[][] = [];
  render(<Harness onChange={next => seen.push(next)} />);
  const group = screen.getByRole('group', {name: 'What it may do'});
  assert.match(group.textContent ?? '', /Pick some/);
  const alpha = screen.getByRole('checkbox', {name: /Alpha/}) as HTMLInputElement;
  const beta = screen.getByRole('checkbox', {name: /Beta/}) as HTMLInputElement;
  assert.deepEqual([alpha.checked, beta.checked], [true, false]);
  fireEvent.click(beta);
  fireEvent.click(alpha);
  assert.deepEqual(seen, [['a', 'b'], ['b']]);
  assert.match(group.textContent ?? '', /Later\./);
});
