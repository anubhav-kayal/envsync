import {useEffect, useId, useState} from 'react';
import type {FormEvent, ReactNode} from 'react';
import {explain} from '../api';
import {Button} from './Button';
import {Notice} from './Form';
import {Sheet} from './Sheet';

/**
 * A form in a sheet: the fields in the body, Cancel and the primary action in the sunken footer. Enter in a field submits.
 * `run` throws to report a failure, which is shown in the body; on success the sheet closes itself through `onDone`.
 * A destructive action passes `danger`, and the button then names the thing ("Delete Billing").
 */
export function SheetForm({open, title, purpose, submit, busy, danger, run, onClose, onDone, children}: {
  open: boolean;
  title: string;
  purpose?: string;
  submit: string;
  busy: string;
  danger?: boolean;
  run: () => Promise<void>;
  onClose: () => void;
  onDone?: () => void;
  children: ReactNode;
}) {
  const id = useId();
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) {
      setError(null);
      setWaiting(false);
    }
  }, [open]);
  async function go(event?: FormEvent) {
    event?.preventDefault();
    if (waiting) return;
    setWaiting(true);
    setError(null);
    try {
      await run();
      setWaiting(false);
      onDone?.();
    } catch (failure) {
      setError(explain(failure));
      setWaiting(false);
    }
  }
  return (
    <Sheet open={open} title={title} purpose={purpose} onClose={onClose} footer={<>
      <Button onClick={onClose}>Cancel</Button>
      <Button variant={danger ? 'danger-solid' : 'primary'} disabled={waiting} onClick={() => void go()}>{waiting ? busy : submit}</Button>
    </>}>
      <form id={id} className="stack-form" onSubmit={go} onKeyDown={event => {
        // Ctrl or Command with Enter submits from anywhere in the form, a multi-line box included, where plain Enter adds a line.
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); event.stopPropagation(); void go(); }
      }}>
        {children}
        {error ? <Notice kind="error">{error}</Notice> : null}
        <button type="submit" hidden tabIndex={-1} aria-hidden="true" />
      </form>
    </Sheet>
  );
}
