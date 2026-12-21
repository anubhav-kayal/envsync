import type {CSSProperties, ReactNode} from 'react';
import {Fingerprint} from './Fingerprint';
import {State} from './State';
import type {StateKind} from './states';

/** The sample billing project drawn on the entry screens: one strip per environment, the same 42 variables in each. */
function sample(missing: number[], differs: number[], unknown: number[]): StateKind[] {
  return Array.from({length: 42}, (_, index) => missing.includes(index) ? 'miss' : differs.includes(index) ? 'diff' : unknown.includes(index) ? 'unk' : index % 9 === 4 ? 'stored' : 'ok');
}
const environments: {name: string; cells: StateKind[]; kind: StateKind; words: string}[] = [
  {name: 'development', cells: sample([], [], [38]), kind: 'unk', words: '1 unknown'},
  {name: 'staging', cells: sample([], [14, 23], []), kind: 'diff', words: '2 differ'},
  {name: 'production', cells: sample([3, 9], [], []), kind: 'miss', words: '2 missing'},
];

/** The faint production strip behind the headline: tall bars where something is missing, short where it is fine. */
function Ambient() {
  const cells = sample([5, 19, 41, 58], [11, 30, 47], []).concat(sample([8, 22], [3], []));
  return (
    <div className="ambient" aria-hidden="true">
      {cells.map((kind, index) => <i key={index} className={kind} style={{'--h': (kind === 'miss' ? 100 : kind === 'diff' ? 70 : 18 + ((index * 37) % 50)) + '%'} as CSSProperties} />)}
    </div>
  );
}

/** The dark side of the entry screens: what EnvSync is for, shown rather than described. */
export function Showcase({headline, children}: {headline?: string; children?: ReactNode}) {
  return (
    <section className="showcase">
      <Ambient />
      <a className="brand" href="#/" aria-label="EnvSync home">
        <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><rect width="24" height="24" rx="7" fill="#fff" /><rect x="6" y="8" width="12" height="2.6" rx="1.3" fill="#0b0f17" /><rect x="6" y="13.4" width="7" height="2.6" rx="1.3" fill="#0b0f17" /><circle cx="16.7" cy="14.7" r="1.7" fill="#2ccb8c" /></svg>
        EnvSync
      </a>
      <h1>{headline ?? 'Know every environment is ready before you ship.'}</h1>
      <p>EnvSync reads your code, your config and your cloud, and shows which variable is missing, where, and who reads it.</p>
      <div className="specimen" role="group" aria-label="Sample project: Billing">
        <div className="cap"><span>billing · 42 variables</span><span>sample report</span></div>
        {environments.map(env => (
          <div className="row" key={env.name}>
            <span className="lane-name">{env.name}</span>
            <Fingerprint cells={env.cells} />
            <State kind={env.kind}>{env.words}</State>
          </div>
        ))}
      </div>
      {children}
      <p className="fine">Self-hosted. Your values never leave your servers.</p>
    </section>
  );
}
