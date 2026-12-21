import {useId} from 'react';
import type {InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes} from 'react';
import {Glyph} from './State';

interface Frame {
  label: string;
  hint?: ReactNode;
  /** What went wrong and how to fix it. Shown with a shape and a word, and announced to a screen reader. */
  error?: ReactNode;
  /** A small link on the label's right, such as "Forgot it?". */
  aside?: ReactNode;
}

function Wrapper({id, label, hint, error, aside, children}: Frame & {id: string; children: ReactNode}) {
  return (
    <div className="field">
      {label ? <label htmlFor={id}>{label}{aside ? <span>{aside}</span> : null}</label> : null}
      {children}
      {error ? <div className="hint err" id={id + '-error'}><Glyph kind="miss" />{error}</div> : null}
      {hint ? <div className="hint" id={id + '-hint'}>{hint}</div> : null}
    </div>
  );
}

function describedBy(id: string, {hint, error}: Frame): string | undefined {
  const ids = [error ? id + '-error' : '', hint ? id + '-hint' : ''].filter(Boolean);
  return ids.length ? ids.join(' ') : undefined;
}

/** A labelled text input with an optional hint and error. Everything else passes through to the input. */
export function Field({label, hint, error, aside, className, ...rest}: Frame & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <Wrapper id={id} label={label} hint={hint} error={error} aside={aside}>
      <input {...rest} id={id} className={'input' + (error ? ' err' : '') + (className ? ' ' + className : '')}
        aria-invalid={error ? true : undefined} aria-describedby={describedBy(id, {label, hint, error})} />
    </Wrapper>
  );
}

export interface Option {
  value: string;
  label: string;
}

/** A labelled multi-line text box, for a value that may run over several lines. Everything else passes through to it. */
export function Area({label, hint, error, aside, className, ...rest}: Frame & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const id = useId();
  return (
    <Wrapper id={id} label={label} hint={hint} error={error} aside={aside}>
      <textarea {...rest} id={id} className={'input area' + (error ? ' err' : '') + (className ? ' ' + className : '')}
        aria-invalid={error ? true : undefined} aria-describedby={describedBy(id, {label, hint, error})} />
    </Wrapper>
  );
}

/** A labelled native select, so the keyboard, the phone picker and the screen reader all behave as expected. */
export function Select({label, hint, error, aside, options, className, ...rest}: Frame & {options: readonly Option[]} & SelectHTMLAttributes<HTMLSelectElement>) {
  const id = useId();
  return (
    <Wrapper id={id} label={label} hint={hint} error={error} aside={aside}>
      <select {...rest} id={id} className={'input' + (error ? ' err' : '') + (className ? ' ' + className : '')}
        aria-invalid={error ? true : undefined} aria-describedby={describedBy(id, {label, hint, error})}>
        {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    </Wrapper>
  );
}

/** A group of checkboxes under one legend: each is a native checkbox with its own label, so the keyboard and screen readers work as usual. */
export function Choices({legend, hint, options, chosen, onChange}: {
  legend: string;
  hint?: ReactNode;
  options: readonly {value: string; label: string; note?: string}[];
  chosen: readonly string[];
  onChange: (next: string[]) => void;
}) {
  return (
    <fieldset className="field choices">
      <legend>{legend}</legend>
      {options.map(option => (
        <label key={option.value} className="choice">
          <input type="checkbox" checked={chosen.includes(option.value)}
            onChange={event => onChange(event.target.checked ? [...chosen, option.value] : chosen.filter(item => item !== option.value))} />
          <span>{option.label}{option.note ? <small>{option.note}</small> : null}</span>
        </label>
      ))}
      {hint ? <div className="hint">{hint}</div> : null}
    </fieldset>
  );
}
