import {useState} from 'react';
import {Fingerprint} from '../components/Fingerprint';
import {State} from '../components/State';
import {readiness} from '../components/states';
import type {StateKind} from '../components/states';

/** The sample project the hero checks: 42 variables, in the same order in every environment. */
function strip(missing: number[], differs: number[], unknown: number[]): StateKind[] {
  return Array.from({length: 42}, (_, index) => missing.includes(index) ? 'miss' : differs.includes(index) ? 'diff'
    : unknown.includes(index) ? 'unk' : index % 9 === 4 ? 'stored' : 'ok');
}

/**
 * The hero: a readiness check that can be run again after the missing variables are added. Pressing the button is the
 * whole product in one step: Guard blocks the deploy, the two names are added, and production reads Ready.
 */
export function HeroCheck() {
  const [fixed, setFixed] = useState(false);
  const lanes: {name: string; cells: StateKind[]}[] = [
    {name: 'development', cells: strip([], [], [38])},
    {name: 'staging', cells: strip([], [14, 23], [])},
    {name: 'production', cells: fixed ? strip([], [], []) : strip([3, 9], [], [])},
  ];
  return (
    <figure className="hero-check" aria-labelledby="hero-check-cap">
      <figcaption id="hero-check-cap" className="l-cap"><span>billing · 42 variables</span><span>checked just now</span></figcaption>
      {lanes.map(lane => {
        const state = readiness(lane.cells);
        return (
          <div className="l-lane" key={lane.name}>
            <span className="lane-name">{lane.name}</span>
            <Fingerprint cells={lane.cells} />
            <State kind={state.kind === 'stored' ? 'ok' : state.kind}>{state.kind === 'ok' || state.kind === 'stored' ? 'Ready' : state.summary}</State>
          </div>
        );
      })}
      <div className={'verdict-line ' + (fixed ? 'ok' : 'miss')}>
        <div role="status" aria-live="polite">
          {fixed
            ? <p><State kind="ok">Guard passed.</State> Every required variable is in production. Staging differs in two values: worth a look, not a blocker.</p>
            : <p><State kind="miss">Guard blocked the deploy.</State> <code>PAYMENT_API_KEY</code> and <code>STRIPE_WEBHOOK_SECRET</code> are required in production and missing.</p>}
        </div>
        <button type="button" className="btn sm" aria-pressed={fixed} onClick={() => setFixed(value => !value)}>
          {fixed ? 'Show the blocked deploy again' : 'Add the two variables and check again'}
        </button>
      </div>
    </figure>
  );
}

/** A terminal with a command and what EnvSync printed for it. The output is what the command prints, with the unrelated sections left out (landing.test.tsx checks it against the CLI's formatter). */
export function Terminal({title, command, lines}: {title: string; command: string; lines: {text: string; tone?: 'miss' | 'ok' | 'dim'}[]}) {
  return (
    <figure className="term">
      <figcaption>{title}</figcaption>
      <pre><code><span className="prompt" aria-hidden="true">$ </span>{command}{'\n'}{lines.map((line, index) => (
        <span key={index} className={line.tone ?? undefined}>{line.text}{'\n'}</span>
      ))}</code></pre>
    </figure>
  );
}

const matrix: {name: string; files: string; cells: [StateKind, StateKind, StateKind]; note?: string}[] = [
  {name: 'DATABASE_URL', files: 'src/db/client.ts:12', cells: ['ok', 'ok', 'ok']},
  {name: 'STRIPE_WEBHOOK_SECRET', files: 'src/billing/webhook.ts:8', cells: ['ok', 'ok', 'miss']},
  {name: 'PAYMENT_API_KEY', files: 'src/billing/charge.ts:3', cells: ['ok', 'diff', 'miss']},
  {name: 'REDIS_URL', files: 'src/queue.ts:5', cells: ['ok', 'ok', 'unk'], note: 'Inventory older than 24 hours'},
  {name: 'SENTRY_DSN', files: 'src/main.ts:2', cells: ['stored', 'stored', 'stored']},
];

/** The variables view in miniature: one row per name, one column per environment, a word in every cell. */
export function MatrixPreview() {
  return (
    <figure className="preview matrix-preview" tabIndex={0} role="region" aria-label="Example project matrix, scrolls sideways on a narrow screen">
      <table>
        <caption className="sr">An example project: five variables across development, staging and production</caption>
        <thead><tr><th scope="col">Variable</th><th scope="col">development</th><th scope="col">staging</th><th scope="col">production</th></tr></thead>
        <tbody>
          {matrix.map(row => (
            <tr key={row.name}>
              <th scope="row"><b>{row.name}</b><span>{row.note ?? row.files}</span></th>
              {row.cells.map((kind, index) => <td key={index}><State kind={kind} /></td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

/** Stored values in miniature: names with their values hidden, one edit waiting, and the bar that stores it. */
export function VaultPreview() {
  const rows: {name: string; edited?: string}[] = [{name: 'DATABASE_URL'}, {name: 'STRIPE_WEBHOOK_SECRET'}, {name: 'LOG_LEVEL', edited: 'debug'}];
  return (
    <figure className="preview vault-preview">
      <figcaption className="sr">An example environment with two hidden values and one edit waiting to be stored</figcaption>
      <div aria-hidden="true">
        {rows.map(row => (
          <div className="l-vrow" key={row.name}>
            <code>{row.name}</code>
            {row.edited ? <span className="val l-edited">{row.edited}</span> : <span className="val">••••••••••••••</span>}
            {row.edited ? <State kind="diff">Edited</State> : <State kind="stored">Hidden</State>}
          </div>
        ))}
        <div className="l-pending"><span><b>1 edit</b> in production, not stored yet</span><span className="fake-btn">Review and store</span></div>
      </div>
    </figure>
  );
}

/** A handoff link with its two halves named: the token the server sees, and the key it never does. */
export function HandoffPreview() {
  return (
    <figure className="preview handoff-preview">
      <figcaption className="sr">A handoff link. The part after the # sign holds the key and stays in the browser.</figcaption>
      <div className="url" aria-hidden="true">
        <span className="host">envsync.example.org/</span><span className="token">#/handoff/hand-7Qm2fX9aLkP0sV4tYw8eRb/</span><span className="l-key">N3qT0vZ8rC5yH1mW6dJ9sF2bK4xL7pA0gE3uQ8iO5nR</span>
      </div>
      <div className="legend" aria-hidden="true">
        <span><i className="t" />The token: the server finds the sealed text by it</span>
        <span><i className="k" />The key: stays in the browser, never sent</span>
      </div>
      <div className="handoff-card" aria-hidden="true">
        <State kind="ok">Ready</State><span>Opens once · ends in 2 hours</span><span className="fake-btn">Withdraw</span>
      </div>
    </figure>
  );
}
