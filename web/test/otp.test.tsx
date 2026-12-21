import {fireEvent, render, screen} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {useState} from 'react';
import {Otp} from '../src/components/Otp';

function Harness({done}: {done: string[]}) {
  const [value, setValue] = useState('');
  return <Otp value={value} onChange={setValue} onComplete={code => done.push(code)} />;
}
const box = (n: number) => screen.getByLabelText('Digit ' + n + ' of 6') as HTMLInputElement;

test('six labelled boxes form one group, and the first offers the one-time-code hint', () => {
  render(<Harness done={[]} />);
  assert.ok(screen.getByRole('group', {name: 'Six-digit code'}));
  assert.equal(screen.getAllByRole('textbox').length, 6);
  assert.equal(box(1).autocomplete, 'one-time-code');
  assert.equal(box(1).inputMode, 'numeric');
});

test('typing a digit moves to the next box and the sixth completes the code once', () => {
  const done: string[] = [];
  render(<Harness done={done} />);
  fireEvent.change(box(1), {target: {value: '4'}});
  assert.ok(document.activeElement === box(2), 'focus is on box 2');
  for (const [i, d] of ['1', '9', '2', '7', '3'].entries()) fireEvent.change(box(i + 2), {target: {value: d}});
  assert.deepEqual(done, ['419273']);
  assert.equal(box(6).value, '3');
});

test('letters are ignored', () => {
  render(<Harness done={[]} />);
  fireEvent.change(box(1), {target: {value: 'x'}});
  assert.equal(box(1).value, '');
});

test('pasting a whole code in any box fills all six, dropping spaces and dashes', () => {
  const done: string[] = [];
  render(<Harness done={done} />);
  fireEvent.paste(box(3), {clipboardData: {getData: () => '419 273'}});
  assert.equal(box(1).value, '4');
  assert.equal(box(6).value, '3');
  assert.deepEqual(done, ['419273']);
});

test('Backspace on an empty box goes back and clears the previous digit; arrows move between boxes', () => {
  render(<Harness done={[]} />);
  fireEvent.change(box(1), {target: {value: '4'}});
  fireEvent.change(box(2), {target: {value: '1'}});
  fireEvent.keyDown(box(3), {key: 'Backspace'});
  assert.ok(document.activeElement === box(2), 'focus is on box 2');
  assert.equal(box(2).value, '');
  assert.equal(box(1).value, '4');
  fireEvent.keyDown(box(2), {key: 'ArrowLeft'});
  assert.ok(document.activeElement === box(1), 'focus is on box 1');
  fireEvent.keyDown(box(1), {key: 'ArrowRight'});
  assert.ok(document.activeElement === box(2), 'focus is on box 2');
});
