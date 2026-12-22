import {useState} from 'react';
import type {FormEvent} from 'react';
import {Button, ButtonLink} from '../components/Button';
import {Field} from '../components/Field';
import {Notice} from '../components/Form';
import {State} from '../components/State';
import type {StateKind} from '../components/states';
import type {Check, Report} from '../types';

export const sample: Report = {
  checks: [
    {key: 'DATABASE_URL', target: 'billing/production', status: 'absent', evidence: [{file: 'src/billing/database.ts', line: 12}]},
    {key: 'DATABASE_URL', target: 'billing/staging', status: 'present', evidence: [{file: 'src/billing/database.ts', line: 12}]},
    {key: 'PAYMENT_API_KEY', target: 'billing/production', status: 'present', evidence: [{file: 'src/billing/payments.ts', line: 8}]},
    {key: 'REDIS_URL', target: 'billing/production', status: 'unknown', evidence: [{file: 'src/billing/queue.ts', line: 6}]},
  ],
  findings: [{rule: 'missing-required', target: 'billing/production', key: 'DATABASE_URL'}],
};

export const statusWords: Record<Check['status'], string> = {present: 'Present', absent: 'Missing', unknown: 'Unknown'};
export const statusKinds: Record<Check['status'], StateKind> = {present: 'ok', absent: 'miss', unknown: 'unk'};
const statusHelp: Record<Check['status'], string> = {
  present: 'The inventory contains this key.',
  absent: 'A complete inventory for this target is missing this required key.',
  unknown: 'The report has no conclusive inventory evidence for this key.',
};

/** The checks as a table, one row per variable and target; a variable name selects the row. */
export function Checks({checks, selected, onSelect}: {checks: readonly Check[]; selected: number; onSelect: (index: number) => void}) {
  if (!checks.length) return <p className="none">This scan recorded no required variables.</p>;
  return (
    <div className="table-wrap">
      <table className="rtable">
        <thead><tr><th scope="col">Variable</th><th scope="col">Target</th><th scope="col">Readiness</th></tr></thead>
        <tbody>
          {checks.map((check, index) => (
            <tr key={check.key + check.target} aria-selected={index === selected}>
              <td><button type="button" className="key" aria-current={index === selected ? 'true' : undefined} onClick={() => onSelect(index)}>{check.key}</button></td>
              <td className="mono">{check.target}</td>
              <td><State kind={statusKinds[check.status]}>{statusWords[check.status]}</State></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The evidence for the selected variable: its state in words, where it is deployed and which files read it. */
export function Evidence({check}: {check: Check}) {
  return (
    <aside className="rail" aria-live="polite" aria-label="Variable evidence">
      <div className="rail-head">
        <h2>{check.key}</h2>
        <p className="rail-state"><State kind={statusKinds[check.status]}>{statusHelp[check.status]}</State></p>
      </div>
      <div className="rail-sec"><h3>Deployment target</h3><p className="mono">{check.target}</p></div>
      <div className="rail-sec"><h3>Source references</h3>
        {check.evidence.length ? <ul className="refs">{check.evidence.map(ref => <li key={ref.file + ref.line}><code>{ref.file + ':' + ref.line}</code></li>)}</ul> : <span className="muted">No references recorded</span>}
      </div>
    </aside>
  );
}

/** Open a project's reports with its reader token, or with the session of a provider sign-in. */
export function Connect({oidc, signedInProjects, status, busy, onConnect, onOpen}: {
  oidc: boolean;
  signedInProjects: readonly {project: string; role: string}[];
  status: string;
  busy: boolean;
  onConnect: (project: string, token: string) => void;
  onOpen: (project: string) => void;
}) {
  const [project, setProject] = useState('');
  const [token, setToken] = useState('');
  function submit(event: FormEvent) {
    event.preventDefault();
    onConnect(project.trim(), token.trim());
    setToken('');
  }
  return (
    <section className="card connect" id="connection" aria-labelledby="connect-title">
      <h2 id="connect-title">Connect a project</h2>
      <div className="body">
        <p className="plain">Enter the project ID and reader token from your EnvSync administrator. Reports appear here after a scan is published.</p>
        <form className="stack-form" onSubmit={submit}>
          <Field label="Project ID" name="project" required placeholder="e.g. billing" autoComplete="off" value={project} onChange={event => setProject(event.target.value)} />
          <Field label="Reader token" name="token" type="password" required={!oidc} autoComplete="off" value={token} onChange={event => setToken(event.target.value)} />
          <Button type="submit" variant="primary" disabled={busy}>Open project reports</Button>
        </form>
        {oidc ? (
          <form className="rowx" action="/auth/logout" method="post">
            <ButtonLink href="/auth/login">Sign in with SSO</ButtonLink>
            <Button type="submit">Sign out</Button>
          </form>
        ) : null}
        {signedInProjects.length ? (
          <div><h3 className="part-title">Your projects</h3>
            <ul className="arows">{signedInProjects.map(item => (
              <li key={item.project}><Button small onClick={() => onOpen(item.project)}>{item.project}</Button><span className="muted">{item.role}</span></li>
            ))}</ul>
          </div>
        ) : null}
        {status ? <Notice kind={status === 'Loading…' ? 'info' : 'error'}>{status}</Notice> : null}
      </div>
    </section>
  );
}
