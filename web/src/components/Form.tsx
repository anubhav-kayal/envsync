import {useState} from 'react';
import type {FormEvent, ReactNode} from 'react';
import {explain} from '../api';
import {Glyph} from './State';
import {Button} from './Button';

/** A tinted message that says what happened with a shape and a word; errors interrupt a screen reader. */
export function Notice({kind, children}: {kind: 'error' | 'ok' | 'info'; children: ReactNode}) {
  const tone = kind === 'error' ? 'miss' : kind === 'ok' ? 'ok' : 'stored';
  const word = kind === 'error' ? 'Problem. ' : kind === 'ok' ? 'Done. ' : 'Note. ';
  return (
    <p className={'verdict ' + tone} role={kind === 'error' ? 'alert' : 'status'}>
      <Glyph kind={tone} /><span className="what"><span><strong>{word}</strong>{children}</span></span>
    </p>
  );
}

/**
 * A form that disables its button while it waits and says what went wrong. `run` throws to report a failure.
 * `settle(ok)` runs after each attempt so the screen can empty typed secrets; `handle(error)` may take a failure
 * over by returning true, for example to ask for a recent sign-in.
 */
export function Form({label, busy, run, settle, handle, className = 'stack-form', children, hideButton, id}: {
  label: string;
  busy: string;
  run: () => Promise<void>;
  settle?: (ok: boolean) => void;
  handle?: (error: unknown) => boolean;
  className?: string;
  children?: ReactNode;
  hideButton?: boolean;
  id?: string;
}) {
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(event: FormEvent) {
    event.preventDefault();
    setWaiting(true);
    setError(null);
    try {
      await run();
      settle?.(true);
    } catch (failure) {
      if (!handle?.(failure)) {
        setError(explain(failure));
        settle?.(false);
      }
    } finally {
      setWaiting(false);
    }
  }
  return (
    <form id={id} className={className} onSubmit={submit}>
      {children}
      {error ? <Notice kind="error">{error}</Notice> : null}
      {hideButton ? null : <Button type="submit" variant="primary" disabled={waiting}>{waiting ? busy : label}</Button>}
    </form>
  );
}
