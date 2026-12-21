import {useEffect, useState} from 'react';
import {Button} from './Button';
import {State} from './State';

/** How a value is shown: hidden behind dots, revealed, or changed and waiting to be stored. */
export type SecretMode = 'masked' | 'revealed' | 'edited';

/** A fixed mask, so the dots never hint at how long the value is. */
const mask = '••••••••••••••••';

/**
 * One value of one environment as a row: the environment, the value and what can be done with it. While hidden the
 * value is not in the page at all, only the mask; it is passed in once revealed. Every mode is a shape plus a word
 * (Hidden, Shown, Edited), and every action says which value it acts on. The parent decides what each action does, so
 * revealing can ask for a second factor first.
 */
export function SecretValue({lane, mode, value, busy, onReveal, onHide, onEdit, onUndo, onRemove}: {
  lane: string;
  mode: SecretMode;
  /** The value; only read when it is shown or edited. */
  value?: string;
  /** Revealing is under way, so the button says so and waits. */
  busy?: boolean;
  onReveal?: () => void;
  onHide?: () => void;
  onEdit?: () => void;
  onUndo?: () => void;
  /** Marks the name for removal; offered while hidden or shown. */
  onRemove?: () => void;
}) {
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (copy === 'idle') return;
    const timer = setTimeout(() => setCopy('idle'), 2000);
    return () => clearTimeout(timer);
  }, [copy]);
  async function copyValue() {
    try {
      await navigator.clipboard.writeText(value ?? '');
      setCopy('copied');
    } catch {
      setCopy('failed');
    }
  }
  const masked = mode === 'masked';
  return (
    <div className="vrow">
      <span className="lane-name">{lane}</span>
      <span className={'secret' + (masked ? ' masked' : mode === 'edited' ? ' edited' : '')} title={masked ? undefined : value}>{masked ? mask : value}</span>
      <span className="rowx">
        {masked ? <State kind="stored">Hidden</State> : mode === 'edited' ? <State kind="diff">Edited</State> : <State kind="ok">Shown</State>}
        {masked ? <Button small disabled={busy} aria-label={'Reveal the value in ' + lane} onClick={onReveal}>{busy ? 'Revealing…' : 'Reveal'}</Button> : null}
        {masked && onEdit ? <Button small variant="ghost" aria-label={'Edit the value in ' + lane} onClick={onEdit}>Edit</Button> : null}
        {mode === 'revealed' ? <>
          <Button small aria-label={'Copy the value in ' + lane} onClick={() => void copyValue()}>{copy === 'copied' ? 'Copied' : copy === 'failed' ? 'Copy failed' : 'Copy'}</Button>
          <Button small variant="ghost" aria-label={'Edit the value in ' + lane} onClick={onEdit}>Edit</Button>
          <Button small variant="ghost" aria-label={'Hide the value in ' + lane} onClick={onHide}>Hide</Button>
        </> : null}
        {mode !== 'edited' && onRemove ? <Button small variant="ghost" aria-label={'Remove ' + lane} onClick={onRemove}>Remove</Button> : null}
        {mode === 'edited' ? <Button small variant="ghost" aria-label={'Undo the edit in ' + lane} onClick={onUndo}>Undo</Button> : null}
      </span>
      <span className="sr" role="status">{copy === 'copied' ? 'Value copied' : copy === 'failed' ? 'Copying failed' : ''}</span>
    </div>
  );
}
