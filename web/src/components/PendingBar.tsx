import {Button} from './Button';

/**
 * The bar that says edits exist that are not stored yet: how many, where, and one button to review them. It is announced
 * politely when the count changes, and it is a plain sentence, so nothing depends on its colour.
 */
export function PendingBar({count, where, onReview, busy}: {count: number; where: string; onReview: () => void; busy?: boolean}) {
  if (count < 1) return null;
  return (
    <div className="pending" role="status">
      <span><b>{count + (count === 1 ? ' edit' : ' edits')}</b> in {where}, not stored yet</span>
      <Button small disabled={busy} onClick={onReview}>{busy ? 'Storing…' : 'Review and store'}</Button>
    </div>
  );
}
