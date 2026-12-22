import {useCallback, useEffect, useRef, useState} from 'react';
import {ApiError, explain} from '../api';
import {ButtonLink} from '../components/Button';
import {Cmd} from '../components/Cmd';
import {EnvCard} from '../components/EnvCard';
import {Empty} from '../components/Empty';
import {Notice} from '../components/Form';
import {Glyph} from '../components/State';
import {Tabs} from '../components/Tabs';
import {Tag} from '../components/Tag';
import {ago, stripsOf} from '../readiness';
import {hrefFor} from '../router';
import {useServices} from '../services';
import type {ProjectRecord, Report as ReportData, Scan} from '../types';
import {Access} from './Access';
import {Activity} from './Activity';
import {GuardPolicy} from './GuardPolicy';
import {Report} from './Report';
import {Checks, Evidence} from './ReportParts';
import {ProjectPeople} from './ProjectPeople';
import {ProjectReleases} from './ProjectReleases';
import type {Publication} from './ProjectReleases';
import {ProjectValues, reportedTargets} from './ProjectValues';
import {ProjectVariables, variablesOf} from './ProjectVariables';
import {canWriteVault, useEnvironments} from '../vault';

export const tabs = ['evidence', 'variables', 'values', 'releases', 'activity', 'access'] as const;
export type Tab = typeof tabs[number];

type Loaded =
  | {state: 'loading'}
  | {state: 'error'; message: string}
  | {state: 'unlisted'}
  | {state: 'ready'; record: ProjectRecord; scans: Scan[]; audit: Publication[]};

/**
 * One project: its header, one card per environment with a fingerprint, and the tabs Evidence, Variables, Releases,
 * Activity and Access. The report comes from the newest scan, or from the one chosen under Releases.
 * A project that is not in the directory (it has file credentials only) opens the plain report at its bare address, as before.
 */
export function Project({id, tab, explicit = true, selected, onRecord, focus}: {id: string; tab: Tab; explicit?: boolean; selected: string | null; onRecord?: (record: ProjectRecord) => void; focus?: {action: string; revision: string; environment?: string} | null}) {
  const {call} = useServices();
  const [loaded, setLoaded] = useState<Loaded>({state: 'loading'});
  const [scanId, setScanId] = useState<string | null>(null);
  const [report, setReport] = useState<ReportData | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [row, setRow] = useState(0);
  const [version, setVersion] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const announce = useRef(onRecord);
  announce.current = onRecord;
  const {environments, problem: valuesProblem, reload: reloadEnvironments} = useEnvironments(id);
  const reload = useCallback(() => setVersion(value => value + 1), []);
  const base = '/v1/projects/' + encodeURIComponent(id);

  useEffect(() => {
    let current = true;
    (async () => {
      let record: ProjectRecord;
      try {
        record = await call<ProjectRecord>('GET', base);
      } catch (error) {
        if (!current) return;
        setLoaded(error instanceof ApiError && error.status === 404 ? {state: 'unlisted'} : {state: 'error', message: explain(error)});
        return;
      }
      try {
        const [{items: scans}, {items: audit}] = await Promise.all([
          call<{items: Scan[]}>('GET', base + '/scans'), call<{items: Publication[]}>('GET', base + '/audit-events').catch(() => ({items: []}))]);
        if (!current) return;
        announce.current?.(record);
        setLoaded({state: 'ready', record, scans, audit});
        setScanId(previous => previous && scans.some(scan => scan.id === previous) ? previous : scans[0]?.id ?? null);
      } catch (error) {
        if (current) setLoaded({state: 'ready', record, scans: [], audit: []});
        if (current) setProblem(explain(error));
      }
    })();
    return () => { current = false; };
  }, [call, base, version]);

  useEffect(() => {
    if (!scanId) { setReport(null); return; }
    let current = true;
    call<ReportData>('GET', base + '/scans/' + encodeURIComponent(scanId)).then(
      data => { if (current) { setReport(data); setProblem(null); } },
      error => { if (current) setProblem(explain(error)); });
    return () => { current = false; };
  }, [call, base, scanId]);

  const ready = loaded.state === 'ready';
  useEffect(() => { if (ready) heading.current?.focus(); }, [ready, id]);

  if (loaded.state === 'loading') return <div className="head"><div><h1>Project</h1><p role="status">Loading…</p></div></div>;
  if (loaded.state === 'error') return <><div className="head"><div><h1>Project</h1></div></div><Notice kind="error">{loaded.message}</Notice><p><a href="#/">Back to the directory</a></p></>;
  if (loaded.state === 'unlisted') {
    // Only the bare address falls back to the report, as before; a tab on a project nobody can see is the same answer as a missing one.
    if (!explicit) return <Report project={id} />;
    return <><div className="head"><div><h1>Project</h1></div></div><Notice kind="error">That project does not exist, or you cannot open it.</Notice><p><a href="#/">Back to the directory</a></p></>;
  }
  const {record, scans, audit} = loaded;
  const scan = scans.find(item => item.id === scanId);
  const strips = report ? stripsOf(report) : [];
  const received = scan ? ago(scan.receivedAt) : '';
  const variables = report ? variablesOf(report).names.length : 0;
  const admin = ['owner', 'administrator'].includes(record.role);
  const check = report ? report.checks[row] ?? report.checks[0] : undefined;
  const missing = report ? report.checks.filter(check => check.status === 'absent').length : 0;
  return (
    <>
      <div className="head">
        <div>
          <h1 tabIndex={-1} ref={heading}>{record.name}{record.restricted ? <Tag restricted><Glyph kind="stored" />Restricted</Tag> : null}</h1>
          {record.description ? <p>{record.description}</p> : null}
        </div>
        <div className="meta">
          {scan ? <span>Last report <b>{received}</b></span> : <span>No report yet</span>}
          {scan ? <span className="mono" title={scan.revision}>{scan.revision.slice(0, 7)}</span> : null}
          <ProjectPeople project={record} />
          {admin ? <ButtonLink href={hrefFor('project', record.id, 'access')}>Share access</ButtonLink> : null}
        </div>
      </div>
      {problem ? <Notice kind="error">{problem}</Notice> : null}
      {strips.length ? (
        <section className="lanes" aria-label="Readiness by environment">
          {strips.map(strip => <EnvCard key={strip.name} name={strip.name} cells={strip.cells} sources="Scan report" reported={received} />)}
        </section>
      ) : problem ? null : (
        <Empty title="No report has been published yet" action={<Cmd command={'envsync publish --project ' + record.id + ' --file report.json'} />}>
          Publish a scan from the EnvSync command line and the three environments appear here, each with its readiness.
        </Empty>
      )}
      <Tabs label="Project" current={tab} items={[
        {id: 'evidence', label: 'Evidence', href: hrefFor('project', record.id, 'evidence'), count: missing || undefined},
        {id: 'variables', label: 'Variables', href: hrefFor('project', record.id, 'variables'), count: variables},
        ...(environments || valuesProblem ? [{id: 'values', label: 'Values', href: hrefFor('project', record.id, 'values'), count: environments?.length}] : []),
        {id: 'releases', label: 'Releases', href: hrefFor('project', record.id, 'releases'), count: scans.length},
        {id: 'activity', label: 'Activity', href: hrefFor('project', record.id, 'activity')},
        {id: 'access', label: 'Access', href: hrefFor('project', record.id, 'access')},
      ]} />
      {tab === 'evidence' ? <>{report ? (
        <>
          <div className="report-grid">
            <section className="card" aria-labelledby="required-title">
              <h3 id="required-title">Required configuration</h3>
              <Checks checks={report.checks} selected={row} onSelect={setRow} />
            </section>
            {check ? <Evidence check={check} /> : null}
          </div>
          <section className="report-section card" aria-labelledby="findings-title">
            <h3 id="findings-title">Findings</h3>
            <div className="body"><ul className="findings">
              {report.findings.length
                ? report.findings.map((finding, index) => <li key={index}>{[finding.rule.replaceAll('-', ' '), finding.key, finding.target].filter(Boolean).join(' · ')}</li>)
                : <li>No findings recorded</li>}
            </ul></div>
          </section>
        </>
      ) : problem ? null : <p className="muted">There is no scan to show evidence from yet.</p>}
      <GuardPolicy project={record.id} canEdit={['owner', 'administrator', 'maintainer'].includes(record.role)} /></> : null}
      {tab === 'variables' ? <ProjectVariables project={record.id} selected={selected} scan={scanId && scanId !== scans[0]?.id ? scanId : null} /> : null}
      {tab === 'values' && environments ? <ProjectValues project={record.id} environments={environments} reported={report ? reportedTargets(report) : []} selected={selected} canWrite={canWriteVault(record.role)} onChanged={reloadEnvironments} /> : null}
      {tab === 'values' && !environments && valuesProblem ? <Notice kind="error">{valuesProblem}</Notice> : null}
      {tab === 'values' && !environments && !valuesProblem ? <Notice kind="info">This server keeps no stored values.</Notice> : null}
      {tab === 'releases' && !(problem && !scans.length) ? <ProjectReleases scans={scans} scanId={scanId} audit={audit} project={record.id} report={report} onPick={setScanId} /> : null}
      {tab === 'activity' ? <Activity base={base + '/activity'} file={'activity-' + record.id + '.csv'} label="Activity in this project, newest first" focus={focus} /> : null}
      {tab === 'access' ? <Access project={record} onChanged={reload} /> : null}
    </>
  );
}
