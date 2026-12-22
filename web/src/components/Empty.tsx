import type {ReactNode} from 'react';
import {HatchedFingerprint} from './Fingerprint';

/** A dashed box for something that is not there yet: what is missing, one sentence, and what fixes it. */
export function Empty({title, children, action}: {title: string; children: ReactNode; action?: ReactNode}) {
  return (
    <div className="empty">
      <div className="art"><HatchedFingerprint /></div>
      <p className="title">{title}</p>
      <p>{children}</p>
      {action}
    </div>
  );
}
