import {useState} from 'react';
import {ApiError} from '../api';
import {SheetForm} from '../components/SheetForm';
import {State} from '../components/State';
import type {Pending} from './PendingRail';

/** The words for one waiting change. Always a name and a word, never a value. */
export const words = (change: Pending) => change.kind === 'remove' ? 'To be removed' : change.added ? 'To be added' : 'To be changed';

/** A save that found the environment at a newer revision, and the waiting names that someone else changed as well. */
export class Conflict extends Error {
  readonly revision: number;
  readonly overlaps: string[];
  constructor(revision: number, overlaps: string[]) {
    super('moved');
    this.revision = revision;
    this.overlaps = overlaps;
  }
}

/**
 * The last look before anything is stored: each change listed by name and what happens to it. Values are not shown here
 * and are not sent anywhere until the button is pressed; the server records the names, never a value.
 * When the environment moved in the meantime, the changes to names nobody else touched go in on top of the new
 * revision as they are, and only the names both of you changed ask for a choice: keep my edit or keep what is stored.
 */
export function ReviewSheet({open, where, pending, onClose, store}: {
  open: boolean;
  where: string;
  pending: Record<string, Pending>;
  onClose: () => void;
  /** Stores the waiting changes except the names listed, which keep what is stored. Throws a Conflict if it moved. */
  store: (dropped: string[]) => Promise<void>;
}) {
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [choice, setChoice] = useState<Record<string, 'mine' | 'stored'>>({});
  const names = Object.keys(pending).sort();
  const overlaps = conflict ? conflict.overlaps.filter(name => names.includes(name)) : [];
  const dropped = overlaps.filter(name => choice[name] === 'stored');
  const count = names.length - dropped.length;
  const close = () => { setConflict(null); setChoice({}); onClose(); };
  return (
    <SheetForm open={open} title={'Review changes to ' + where} purpose="Values are not shown here. Nothing is stored until you press the button."
      submit={count ? 'Store ' + count + (count === 1 ? ' change' : ' changes') : 'Keep what is stored'} busy="Storing…"
      onClose={close} onDone={close}
      run={async () => {
        if (overlaps.some(name => !choice[name])) throw new ApiError(400, 'choice', 'Choose what to keep for each name that changed twice. Nothing was stored.');
        try {
          await store(dropped);
        } catch (error) {
          if (!(error instanceof Conflict)) throw error;
          setConflict(error);
          setChoice({});
          throw new ApiError(412, 'revision_stale', where + ' moved to revision ' + error.revision + ' while you were editing.' + (error.overlaps.length ? ' Choose what to keep for the names that changed twice.' : ' None of your names changed there, so storing again applies your changes on top.'));
        }
      }}>
      <ul className="changes review" aria-label={'Changes to ' + where}>
        {names.map(name => (
          <li key={name}><code>{name}</code><State kind={pending[name]?.kind === 'remove' ? 'miss' : 'diff'}>{words(pending[name]!)}</State></li>
        ))}
      </ul>
      {overlaps.map(name => (
        <fieldset key={name} className="field choices overlap">
          <legend>{name} was changed by someone else as well</legend>
          <label className="choice"><input type="radio" name={'keep-' + name} checked={choice[name] === 'mine'} onChange={() => setChoice(current => ({...current, [name]: 'mine'}))} /><span>Keep my edit</span></label>
          <label className="choice"><input type="radio" name={'keep-' + name} checked={choice[name] === 'stored'} onChange={() => setChoice(current => ({...current, [name]: 'stored'}))} /><span>Keep what is stored</span></label>
        </fieldset>
      ))}
    </SheetForm>
  );
}
