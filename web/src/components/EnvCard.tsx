import {Fingerprint} from './Fingerprint';
import {State} from './State';
import {readiness} from './states';
import type {StateKind} from './states';

/**
 * One environment of a project: its name, its worst state in words, "38 of 42 confirmed", the strip and where the
 * evidence came from. A gap makes the card's border red as well, but the words already say it.
 */
export function EnvCard({name, cells, sources, reported}: {name: string; cells: readonly StateKind[]; sources: string; reported: string}) {
  const {kind, confirmed, total, summary} = readiness(cells);
  return (
    <article className={'lane' + (kind === 'miss' ? ' bad' : '')} aria-label={name}>
      <div className="lane-top"><span className="lane-name">{name}</span><State kind={kind}>{summary}</State></div>
      <div className="lane-num"><b>{confirmed}</b><span>of {total} confirmed{kind === 'miss' ? ' · not ready' : ''}</span></div>
      <Fingerprint cells={cells} />
      <div className="lane-foot"><span>{sources}</span><span>{reported}</span></div>
    </article>
  );
}
