import {SheetForm} from '../components/SheetForm';
import {State} from '../components/State';
import type {Pending} from './PendingRail';

/** The words for one waiting change. Always a name and a word, never a value. */
export const words = (change: Pending) => change.kind === 'remove' ? 'To be removed' : change.added ? 'To be added' : 'To be changed';

/**
 * The last look before anything is stored: each change listed by name and what happens to it. Values are not shown here
 * and are not sent anywhere until the button is pressed; the server records the names, never a value.
 */
export function ReviewSheet({open, where, pending, onClose, store}: {
  open: boolean;
  where: string;
  pending: Record<string, Pending>;
  onClose: () => void;
  store: () => Promise<void>;
}) {
  const names = Object.keys(pending).sort();
  const count = names.length + (names.length === 1 ? ' change' : ' changes');
  return (
    <SheetForm open={open} title={'Review changes to ' + where} purpose="Values are not shown here. Nothing is stored until you press the button." submit={'Store ' + count} busy="Storing…"
      onClose={onClose} onDone={onClose} run={store}>
      <ul className="changes review" aria-label={'Changes to ' + where}>
        {names.map(name => (
          <li key={name}><code>{name}</code><State kind={pending[name]?.kind === 'remove' ? 'miss' : 'diff'}>{words(pending[name]!)}</State></li>
        ))}
      </ul>
    </SheetForm>
  );
}
