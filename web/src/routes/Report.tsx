import {useCallback, useEffect, useRef, useState} from 'react';
import {EnvCard} from '../components/EnvCard';
import {Notice} from '../components/Form';
import {Button} from '../components/Button';
import {State} from '../components/State';
import {ago, stripsOf} from '../readiness';
import {useServices} from '../services';
import type {Report as ReportData} from '../types';
import {Checks, Connect, Evidence, sample, statusKinds, statusWords} from './ReportParts';

interface Scan {
  id: string;
  revision: string;
  receivedAt: string;
}

interface Publication {
  occurredAt: string;
  scanId: string;
}

interface Shown {
  project: string | null;
  report: ReportData;
  scans: Scan[];
  scanId: string;
  audit: Publication[];
}

const denied = 'Access denied. Check the project ID and use its reader token or sign in with SSO if configured.';

/**
 * The configuration report. With no project it is the sample, which needs no sign-in and no request; a project can be
 * opened with its reader token, or by name with a provider session. `project` opens a project of the signed-in person
 * as soon as the page appears, so the session is the credential.
 */
export function Report({project = null}: {project?: string | null}) {
  const {fetch, methods} = useServices();
  const [shown, setShown] = useState<Shown | null>(null);
  const [selected, setSelected] = useState(0);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [memberships, setMemberships] = useState<{project: string; role: string}[]>([]);
  const operation = useRef<AbortController | null>(null);
  const credentials = useRef<{project: string; token: string} | null>(null);

  const get = useCallback(async <T,>(path: string, signal: AbortSignal): Promise<T> => {
    const connection = credentials.current;
    if (!connection) throw new Error(denied);
    const response = await fetch('/v1/projects/' + encodeURIComponent(connection.project) + path, {
      headers: connection.token ? {authorization: 'Bearer ' + connection.token} : {}, cache: 'no-store', signal,
    });
    if (response.status === 401) throw new Error(denied);
    if (!response.ok) throw new Error('The server could not load this report. Try again.');
    return await response.json() as T;
  }, [fetch]);

  /** Chooses what to show first: the first missing variable, else the first. */
  const choose = (report: ReportData) => setSelected(Math.max(0, report.checks.findIndex(check => check.status === 'absent')));

  const connect = useCallback((name: string, token: string) => {
    operation.current?.abort();
    const controller = new AbortController();
    operation.current = controller;
    const {signal} = controller;
    setShown(null);
    credentials.current = {project: name, token};
    setStatus('Loading…');
    setBusy(true);
    (async () => {
      try {
        const [{items}, audit] = await Promise.all([get<{items: Scan[]}>('/scans', signal), get<{items: Publication[]}>('/audit-events', signal)]);
        if (signal.aborted) return;
        const first = items[0];
        if (!first) throw new Error('No reports published yet. Publish a scan from the EnvSync CLI, then try again.');
        const report = await get<ReportData>('/scans/' + first.id, signal);
        if (signal.aborted) return;
        choose(report);
        setShown({project: name, report, scans: items, scanId: first.id, audit: audit.items});
        setStatus('');
      } catch (error) {
        if (!signal.aborted) setStatus(error instanceof Error ? error.message : 'The server could not load this report. Try again.');
      } finally {
        if (!signal.aborted) setBusy(false);
      }
    })();
  }, [get]);

  async function pick(scanId: string) {
    if (!shown) return;
    operation.current?.abort();
    const controller = new AbortController();
    operation.current = controller;
    setStatus('Loading…');
    try {
      const report = await get<ReportData>('/scans/' + scanId, controller.signal);
      if (controller.signal.aborted) return;
      choose(report);
      setShown({...shown, report, scanId});
      setStatus('');
    } catch (error) {
      if (!controller.signal.aborted) setStatus(error instanceof Error ? error.message : 'The server could not load this report. Try again.');
    }
  }

  useEffect(() => {
    if (project) connect(project, '');
    return () => operation.current?.abort();
  }, [project, connect]);

  useEffect(() => {
    if (!methods.oidc) return;
    let current = true;
    fetch('/v1/me/projects', {cache: 'no-store'}).then(async response => {
      if (!response.ok || !current) return;
      const {items} = await response.json() as {items: {project: string; role: string}[]};
      if (current) setMemberships(items);
    }, () => {});
    return () => { current = false; };
  }, [fetch, methods.oidc]);

  const report = shown?.report ?? sample;
  const counts = {absent: 0, present: 0, unknown: 0};
  for (const check of report.checks) counts[check.status]++;
  const strips = stripsOf(report);
  const check = report.checks[selected] ?? report.checks[0];
  const received = shown?.scans.find(scan => scan.id === shown.scanId)?.receivedAt;
  return (
    <>
      <div className="head">
        <div>
          <p className="scope">{shown ? 'Connected project / ' + shown.project : 'Sample project / Billing'}</p>
          <h1>Configuration review</h1>
          <p>{shown ? 'Select a scan to review its required variables, findings, and source references.'
            : 'See how a missing database setting can reach production. Select a variable to follow its evidence.'}</p>
        </div>
        {shown ? <div className="meta"><Button onClick={() => { operation.current?.abort(); credentials.current = null; setShown(null); setStatus(''); choose(sample); }}>Sample report</Button></div> : null}
      </div>
      {shown ? (
        <label className="scan-picker">Published scan{' '}
          <select className="input" value={shown.scanId} onChange={event => void pick(event.target.value)}>
            {shown.scans.map(scan => <option key={scan.id} value={scan.id}>{scan.revision.slice(0, 12) + ' · ' + new Date(scan.receivedAt).toLocaleString()}</option>)}
          </select>
        </label>
      ) : null}
      {status && (shown || project) ? <Notice kind={status === 'Loading…' ? 'info' : 'error'}>{status}</Notice> : null}
      <section aria-label="Configuration report">
        <div className="counts" role="group" aria-label="Summary">
          {(['absent', 'present', 'unknown'] as const).map(name => <State key={name} kind={statusKinds[name]}><b>{counts[name]}</b>&nbsp;{statusWords[name]}</State>)}
        </div>
        <div className="lanes">
          {strips.map(strip => <EnvCard key={strip.name} name={strip.name} cells={strip.cells} sources={shown ? 'Scan report' : 'Sample report'} reported={shown ? ago(received) : 'sample'} />)}
        </div>
        <div className="report-grid">
          <section className="card" aria-labelledby="required-title">
            <h3 id="required-title">Required configuration</h3>
            <Checks checks={report.checks} selected={selected} onSelect={setSelected} />
          </section>
          {check ? <Evidence check={check} /> : null}
        </div>
        <section className="report-section card" aria-labelledby="findings-title">
          <h3 id="findings-title">Findings</h3>
          <div className="body">
            <ul className="findings">
              {report.findings.length
                ? report.findings.map((finding, index) => <li key={index}>{[finding.rule.replaceAll('-', ' '), finding.key, finding.target].filter(Boolean).join(' · ')}</li>)
                : <li>No findings recorded</li>}
            </ul>
          </div>
        </section>
        {shown ? (
          <section className="report-section card" aria-labelledby="history-title">
            <h3 id="history-title">Publication history</h3>
            <div className="body"><ul className="findings">
              {shown.audit.length
                ? shown.audit.map(event => <li key={event.scanId + event.occurredAt}>{new Date(event.occurredAt).toLocaleString() + ' · Scan ' + event.scanId.slice(0, 8) + ' published'}</li>)
                : <li>No publication events</li>}
            </ul></div>
          </section>
        ) : null}
      </section>
      {project ? null : <Connect oidc={methods.oidc === true} signedInProjects={memberships} status={shown ? '' : status} busy={busy} onConnect={connect} onOpen={name => connect(name, '')} />}
    </>
  );
}
