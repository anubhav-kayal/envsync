import {useRef} from 'react';
import {Cmd} from './Cmd';

/**
 * A secret that exists only now: the server keeps a digest, so this is the only time it can be read. It says so,
 * lets the person copy it or select it by hand, and never puts it in an address or storage.
 */
export function KeyOnce({label, value, onDone}: {label: string; value: string; onDone?: () => void}) {
  const field = useRef<HTMLInputElement>(null);
  return (
    <div className="keybox" role="group" aria-label={label}>
      <p>{label}. Copy it now: it is not shown again.</p>
      <input ref={field} className="input secret" readOnly value={value} aria-label={label} onFocus={() => field.current?.select()} />
      <Cmd command={value} prompt="" />
      {onDone ? <button type="button" className="btn sm" onClick={onDone}>I have copied it</button> : null}
    </div>
  );
}
