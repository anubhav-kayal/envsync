import type {ReactNode} from 'react';
import {when} from '../api';
import {State} from './State';

export interface FeedEntry {
  id: string;
  /** An ISO time. The list shows it exactly, so two people read the same moment. */
  time: string;
  /** Who did it, in bold. */
  who: string;
  /** The machine name of the action, in code. */
  action: string;
  /** About what, and from where, in small text. */
  note?: ReactNode;
  /** A word shown beside the action when this is the entry the reader came for. */
  mark?: string;
}

/** A list of things that happened, newest first: the time, who did it, what it was and what it was about. */
export function Feed({entries, label}: {entries: readonly FeedEntry[]; label: string}) {
  return (
    <ol className="feed" aria-label={label}>
      {entries.map(entry => (
        <li key={entry.id}>
          <time dateTime={entry.time}>{when(entry.time).slice(5, 16)}</time>
          <span className="avatar av5" aria-hidden="true">{entry.who.slice(0, 1).toUpperCase()}</span>
          <span className="what"><b>{entry.who}</b> <code>{entry.action}</code>{entry.mark ? <> <State kind="ok">{entry.mark}</State></> : null}{entry.note ? <small>{entry.note}</small> : null}</span>
        </li>
      ))}
    </ol>
  );
}
