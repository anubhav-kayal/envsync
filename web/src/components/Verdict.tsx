import type {ReactNode} from 'react';
import {Glyph} from './State';
import type {StateKind} from './states';

/**
 * A tinted sentence that says what is true and, for a problem, how to fix it. The shape repeats the tone, so colour
 * is never the only signal. Use alert for an error that has just happened, so a screen reader announces it.
 */
export function Verdict({tone = 'miss', alert, fix, children}: {tone?: StateKind; alert?: boolean; fix?: ReactNode; children: ReactNode}) {
  return (
    <p className={'verdict ' + tone} role={alert ? 'alert' : undefined}>
      <Glyph kind={tone} />
      <span className="what"><span>{children}</span>{fix ? <span className="fix">{fix}</span> : null}</span>
    </p>
  );
}
