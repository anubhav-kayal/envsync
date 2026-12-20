import {useState} from 'react';
import {ApiError} from '../api';
import {Field} from './Field';
import {SheetForm} from './SheetForm';

/**
 * Deleting by typing the name: the sheet says what goes with it, the solid red button names the thing ("Delete Billing"),
 * and nothing is sent until the name is typed exactly.
 */
export function ConfirmSheet({open, name, verb = 'Delete', consequence, run, onClose, onDone}: {
  open: boolean;
  name: string;
  verb?: string;
  consequence: string;
  run: () => Promise<void>;
  onClose: () => void;
  onDone: () => void;
}) {
  const [typed, setTyped] = useState('');
  return (
    <SheetForm open={open} danger title={verb + ' ' + name} purpose={consequence} submit={verb + ' ' + name} busy="Working…"
      onClose={() => { setTyped(''); onClose(); }}
      run={async () => {
        if (typed.trim() !== name) throw new ApiError(400, 'confirm', 'Type the name exactly as shown to continue. Nothing was changed.');
        await run();
        setTyped('');
      }}
      onDone={onDone}>
      <Field label={'Type ' + name + ' to confirm'} name="confirm" autoComplete="off" spellCheck={false} value={typed} onChange={event => setTyped(event.target.value)} />
    </SheetForm>
  );
}
