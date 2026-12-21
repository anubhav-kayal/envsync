import {Button} from '../components/Button';
import {PendingBar} from '../components/PendingBar';
import {State} from '../components/State';
import {words} from './ReviewSheet';

/** A change waiting to be stored: a new or changed value, or a removal. Held in the page's memory only. */
export type Pending = {kind: 'set'; value: string; added: boolean} | {kind: 'remove'};

/**
 * The rail beside an environment's names: how many edits are waiting and which names they touch. It lists names and
 * what happens to each, never a value, and each can be undone. "Review and store" opens the review.
 */
export function PendingRail({where, pending, onUndo, onDiscard, onReview}: {where: string; pending: Record<string, Pending>; onUndo: (name: string) => void; onDiscard: () => void; onReview: () => void}) {
  const names = Object.keys(pending).sort();
  return (
    <aside className="rail" aria-label={'Pending edits in ' + where}>
      <div className="rail-head">
        <h2 id="pending-title">Pending edits</h2>
        {names.length
          ? <PendingBar count={names.length} where={where} onReview={onReview} />
          : <p className="muted">Nothing is waiting. Edits you make here wait in this page until you store them.</p>}
      </div>
      {names.length ? (
        <div className="rail-sec">
          <ul className="changes" aria-labelledby="pending-title">
            {names.map(name => (
              <li key={name}>
                <code>{name}</code>
                <State kind={pending[name]?.kind === 'remove' ? 'miss' : 'diff'}>{words(pending[name]!)}</State>
                <Button small variant="ghost" aria-label={'Undo the change to ' + name} onClick={() => onUndo(name)}>Undo</Button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {names.length ? <div className="rail-actions"><Button small variant="danger" onClick={onDiscard}>Discard all</Button></div> : null}
    </aside>
  );
}
