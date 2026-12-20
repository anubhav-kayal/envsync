import {fireEvent, render, screen, waitFor, within} from './support';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {useState} from 'react';
import {test} from 'node:test';
import {Button} from '../src/components/Button';
import {Field} from '../src/components/Field';
import {Sheet} from '../src/components/Sheet';
import {ToastProvider, useToast} from '../src/components/Toast';

function Harness({onClose}: {onClose?: () => void}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>New project</button>
      <Sheet open={open} title="New project" purpose="It starts empty." onClose={() => { onClose?.(); setOpen(false); }}
        footer={<><Button onClick={() => setOpen(false)}>Cancel</Button><Button variant="primary">Create project</Button></>}>
        <Field label="Name" />
        <Field label="Description" />
      </Sheet>
    </>
  );
}

function open() {
  const opener = screen.getByRole('button', {name: 'New project'});
  opener.focus();
  fireEvent.click(opener);
  return opener;
}

test('a sheet is a named dialog with a purpose, a body and a footer, and nothing renders while closed', () => {
  render(<Harness />);
  assert.equal(screen.queryByRole('dialog'), null);
  open();
  const dialog = screen.getByRole('dialog', {name: 'New project'});
  assert.equal(dialog.getAttribute('aria-modal'), 'true');
  assert.ok(within(dialog).getByText('It starts empty.'));
  assert.ok(within(dialog).getByRole('button', {name: 'Create project'}));
  assert.equal(document.body.classList.contains('sheet-open'), true);
});

test('focus moves to the first field when a sheet opens', () => {
  render(<Harness />);
  open();
  assert.equal(document.activeElement, screen.getByLabelText('Name'));
});

test('Escape closes the sheet and focus goes back to the button that opened it', () => {
  let closed = 0;
  render(<Harness onClose={() => { closed += 1; }} />);
  const opener = open();
  fireEvent.keyDown(screen.getByLabelText('Name'), {key: 'Escape'});
  assert.equal(closed, 1);
  assert.equal(screen.queryByRole('dialog'), null);
  assert.equal(document.activeElement, opener);
  assert.equal(document.body.classList.contains('sheet-open'), false);
});

test('the close button, Cancel and the scrim each close it', () => {
  render(<Harness />);
  for (const close of [
    () => fireEvent.click(screen.getByRole('button', {name: 'Close'})),
    () => fireEvent.click(screen.getByRole('button', {name: 'Cancel'})),
    () => fireEvent.click(document.querySelector('.scrim') as Element),
  ]) {
    open();
    assert.ok(screen.getByRole('dialog'));
    close();
    assert.equal(screen.queryByRole('dialog'), null);
  }
});

test('Tab stays inside the sheet, wrapping from the last control to the first and back', () => {
  render(<Harness />);
  open();
  const close = screen.getByRole('button', {name: 'Close'});
  const create = screen.getByRole('button', {name: 'Create project'});
  create.focus();
  assert.equal(fireEvent.keyDown(create, {key: 'Tab'}), false, 'the browser must not move focus out of the sheet');
  assert.equal(document.activeElement, close);
  assert.equal(fireEvent.keyDown(close, {key: 'Tab', shiftKey: true}), false);
  assert.equal(document.activeElement, create);
});

test('the page behind a sheet is inert while it is open and reachable again after', () => {
  const {container} = render(<Harness />);
  open();
  assert.equal(container.hasAttribute('inert'), true);
  assert.equal(document.querySelector('.sheet-root')?.closest('[inert]'), null);
  fireEvent.keyDown(screen.getByLabelText('Name'), {key: 'Escape'});
  assert.equal(container.hasAttribute('inert'), false);
});

test('on a phone the sheet becomes a full-width bottom sheet', () => {
  const css = readFileSync('web/src/styles/overlay.css', 'utf8');
  const phone = css.slice(css.indexOf('@media (max-width: 900px)'));
  assert.match(phone, /\.sheet\.docked\s*\{[^}]*width:\s*100%[^}]*border-radius:\s*14px 14px 0 0/);
  assert.match(phone, /\.sheet-root\s*\{\s*align-items:\s*flex-end/);
});

function Notifier({options}: {options: Parameters<ReturnType<typeof useToast>>[0]}) {
  const notify = useToast();
  return <button type="button" onClick={() => notify(options)}>Notify</button>;
}

test('the notice region is on the page before anything is said, so a screen reader announces what arrives', () => {
  render(<ToastProvider><p>app</p></ToastProvider>);
  const region = screen.getByRole('status');
  assert.equal(region.getAttribute('aria-live'), 'polite');
  assert.equal(region.textContent, '');
});

test('a notice appears in the live region with a shape and its words, then goes away', async () => {
  render(<ToastProvider><Notifier options={{message: 'Stored 2 changes in production', duration: 30}} /></ToastProvider>);
  fireEvent.click(screen.getByRole('button', {name: 'Notify'}));
  const region = screen.getByRole('status');
  assert.ok(within(region).getByText('Stored 2 changes in production'));
  assert.ok(region.querySelector('.toast .g.ok'));
  await waitFor(() => assert.equal(region.textContent, ''));
});

test('Undo runs the callback and dismisses the notice', () => {
  let undone = 0;
  render(<ToastProvider><Notifier options={{message: 'Deleted Billing', undo: () => { undone += 1; }}} /></ToastProvider>);
  fireEvent.click(screen.getByRole('button', {name: 'Notify'}));
  fireEvent.click(screen.getByRole('button', {name: 'Undo'}));
  assert.equal(undone, 1);
  assert.equal(screen.queryByText('Deleted Billing'), null);
});

test('only the three newest notices are kept', () => {
  render(<ToastProvider><Notifier options={{message: 'Saved', duration: 0}} /></ToastProvider>);
  for (let i = 0; i < 5; i++) fireEvent.click(screen.getByRole('button', {name: 'Notify'}));
  assert.equal(screen.getAllByText('Saved').length, 3);
});

test('a notice from inside the app is still announced while a sheet is open', () => {
  render(<ToastProvider><Harness /></ToastProvider>);
  open();
  assert.equal(screen.getByRole('status').closest('[inert]'), null);
});

test('useToast without a provider says what to do', () => {
  const quiet = console.error;
  console.error = () => {};
  try {
    assert.throws(() => render(<Notifier options={{message: 'x'}} />), /ToastProvider/);
  } finally {
    console.error = quiet;
  }
});
