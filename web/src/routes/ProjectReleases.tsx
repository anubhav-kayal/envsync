import {when} from '../api';
import {Button} from '../components/Button';
import {Cmd} from '../components/Cmd';
import {Empty} from '../components/Empty';
import {State} from '../components/State';
import type {Scan} from '../types';

export interface Publication {
  occurredAt: string;
  scanId: string;
}

/** The scans published for a project, newest first, with the one on screen marked, and when each was published. */
export function ProjectReleases({scans, scanId, audit, project, onPick}: {scans: readonly Scan[]; scanId: string | null; audit: readonly Publication[]; project: string; onPick: (id: string) => void}) {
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
                <span className="who2"><b><span className="mono">{scan.revision.slice(0, 12)}</span>{scan.id === scanId ? <State kind="stored">On screen</State> : null}</b><small>{when(scan.receivedAt)}</small></span>
                {scan.id === scanId ? null : <Button small aria-label={'Show the report of ' + scan.revision.slice(0, 12)} onClick={() => onPick(scan.id)}>Show this report</Button>}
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
              ? audit.map(event => <li key={event.scanId + event.occurredAt}>{when(event.occurredAt) + ' · Scan ' + event.scanId.slice(0, 8) + ' published'}</li>)
              : <li>No publication events</li>}
          </ul>
        </div>
      </section>
    </div>
  );
}
