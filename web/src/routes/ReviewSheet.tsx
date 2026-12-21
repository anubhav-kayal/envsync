import {useEffect, useState} from 'react';
import {ApiError} from '../api';
import {SheetForm} from '../components/SheetForm';
import {State} from '../components/State';
import {useServices} from '../services';
import type {VariableRow, VariablesView} from '../types';
import type {Pending} from './PendingRail';

/** How many files are named for one change before the rest are counted. */
const shownFiles = 3;

/** Where a name is read: the files a scan found it in, as plain text, or why that is not known. */
export function filesWords(row: VariableRow | undefined, known: boolean): string {
  if (!known) return 'Where it is used could not be read.';
  const files = [...new Set((row?.references ?? []).map(item => item.file + ':' + item.line))];
  if (!files.length) return 'No scanned file reads this name.';
  return 'Read by ' + files.slice(0, shownFiles).join(', ') + (files.length > shownFiles ? ' and ' + (files.length - shownFiles) + ' more' : '') + '.';
}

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
export function ReviewSheet({open, project, where, targets, pending, onClose, store}: {
  open: boolean;
  project: string;
  where: string;
  /** The targets this environment holds values for: what a stored change reaches. */
  targets: readonly string[];
  pending: Record<string, Pending>;
  onClose: () => void;
  /** Stores the waiting changes except the names listed, which keep what is stored. Throws a Conflict if it moved. */
  store: (dropped: string[]) => Promise<void>;
}) {
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [choice, setChoice] = useState<Record<string, 'mine' | 'stored'>>({});
  const {call} = useServices();
  // The files that read each name come from the latest scan, read while the sheet is open; a name changes nothing without them.
  const [rows, setRows] = useState<Map<string, VariableRow> | 'failed' | null>(null);
  useEffect(() => {
    if (!open) return;
    let current = true;
    setRows(null);
    call<VariablesView>('GET', '/v1/projects/' + encodeURIComponent(project) + '/variables').then(
      view => { if (current) setRows(new Map(view.items.map(item => [item.key, item]))); },
      () => { if (current) setRows('failed'); });
    return () => { current = false; };
  }, [call, open, project]);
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
          <li key={name}>
            <code>{name}</code><State kind={pending[name]?.kind === 'remove' ? 'miss' : 'diff'}>{words(pending[name]!)}</State>
            <small className="reach">
              {targets.length ? 'Reaches ' + targets.join(', ') + '. ' : 'No targets are set for ' + where + '. '}
              {rows === null ? 'Reading where it is used…' : filesWords(rows === 'failed' ? undefined : rows.get(name), rows !== 'failed')}
            </small>
          </li>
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
