import type {ReactNode} from 'react';
import {stateWords} from './states';
import type {StateKind} from './states';

/** Only the shape. Always sits beside a word; see State. */
export function Glyph({kind}: {kind: StateKind}) {
  return <span className={'g ' + kind} aria-hidden="true" />;
}

/** A state as a shape plus a word. The word defaults to the state's name and can say more ("38 confirmed"). */
export function State({kind, children}: {kind: StateKind; children?: ReactNode}) {
  return <span className={'st ' + kind}><Glyph kind={kind} />{children ?? stateWords[kind]}</span>;
}
