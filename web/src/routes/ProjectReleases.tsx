import {when} from '../api';
import {Button} from '../components/Button';
import {ago} from '../readiness';
import {Cmd} from '../components/Cmd';
import {Empty} from '../components/Empty';
import {State} from '../components/State';
import {ButtonLink} from '../components/Button';
import {Tag} from '../components/Tag';
import {hrefFor} from '../router';
import type {Report, Scan} from '../types';

export interface Publication {
  occurredAt: string;
  scanId: string;
}

/** What a report found, in words: "5 checks: 3 present, 1 missing, 1 unknown". */
export function summaryOf(report: Report): string {
  const count = (status: string) => report.checks.filter(check => check.status === status).length;
  return report.checks.length + (report.checks.length === 1 ? ' check: ' : ' checks: ') + count('present') + ' present, ' + count('absent') + ' missing, ' + count('unknown') + ' unknown';
}

/**
 * The scans published for a project, newest first: each with its commit, the exact time and how long ago, the newest
 * marked, and the one on screen in Evidence marked with what it found. The Variables tab always reads the newest.
 */
export function ProjectReleases({scans, scanId, audit, project, report, onPick}: {scans: readonly Scan[]; scanId: string | null; audit: readonly Publication[]; project: string; report?: Report | null; onPick: (id: string) => void}) {
  if (!scans.length) {
    return (
      <Empty title="No scan has been published" action={<Cmd command={'envsync publish --project ' + project + ' --file report.json'} />}>
        Publish a scan from the EnvSync command line and it appears here with its commit.
      </Empty>
    );
  }
  return (
    <div className="stack-page">
      <section className="card" aria-labelledby="releases-title">
        <h3 id="releases-title">Published scans</h3>
        <div className="body">
          <ul className="arows">
            {scans.map(scan => (
              <li key={scan.id}>
                <span className="who2">
                  <b><span className="mono" title={scan.revision}>{scan.revision.slice(0, 12)}</span>
                    {scan.id === scans[0]?.id ? <Tag>Newest</Tag> : null}
                    {scan.id === scanId ? <State kind="stored">On screen</State> : null}</b>
                  <small>{when(scan.receivedAt)} · {ago(scan.receivedAt)}</small>
                  {scan.id === scanId && report ? <small>{summaryOf(report)}</small> : null}
                </span>
                {scan.id === scanId
                  ? <ButtonLink small href={hrefFor('project', project, 'evidence')}>Open its evidence</ButtonLink>
                  : <Button small aria-label={'Show the report of ' + scan.revision.slice(0, 12)} onClick={() => onPick(scan.id)}>Show this report</Button>}
              </li>
            ))}
          </ul>
        </div>
      </section>
      <section className="card" aria-labelledby="history-title">
        <h3 id="history-title">Publication history</h3>
        <div className="body">
          <ul className="findings">
            {audit.length
              ? audit.map(event => <li key={event.scanId + event.occurredAt}>{when(event.occurredAt) + ' · Scan ' + event.scanId.slice(0, 8) + ' published' + (scans.find(scan => scan.id === event.scanId) ? ' · commit ' + scans.find(scan => scan.id === event.scanId)!.revision.slice(0, 7) : '')}</li>)
              : <li>No publication events</li>}
          </ul>
        </div>
      </section>
    </div>
  );
}
