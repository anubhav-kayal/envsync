import type {CSSProperties} from 'react';
import {readiness} from './states';
import type {StateKind} from './states';

/**
 * One thin bar per variable, in the same variable order in every environment, so a gap lines up across a row of strips.
 * Height carries severity, so the strip reads without colour. It is decorative: the words beside it carry the meaning.
 * The stagger index is a custom property, set through the page's style object rather than a style attribute in the HTML.
 */
export function Fingerprint({cells, mini}: {cells: readonly StateKind[]; mini?: boolean}) {
  return (
    <span className={'fp' + (mini ? ' mini' : '')} aria-hidden="true">
      {cells.map((kind, index) => <i key={index} className={kind} style={{'--i': index} as CSSProperties} />)}
    </span>
  );
}

/** A strip with the plain-words summary next to it ("2 missing"), for places that have no number of their own. */
export function FingerprintSummary({cells, mini}: {cells: readonly StateKind[]; mini?: boolean}) {
  return <span className="rowx"><Fingerprint cells={cells} mini={mini} /><span className="muted">{readiness(cells).summary}</span></span>;
}

/** A hatched strip for an empty state: it shows where bars will appear. */
export function HatchedFingerprint({length = 12}: {length?: number}) {
  return <Fingerprint cells={Array.from({length}, () => 'unk' as const)} />;
}
