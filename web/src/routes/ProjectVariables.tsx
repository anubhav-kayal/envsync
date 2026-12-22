import {useEffect, useMemo, useRef, useState} from 'react';
import type {CSSProperties, KeyboardEvent} from 'react';
import {explain} from '../api';
import {Chips} from '../components/Chips';
import {Empty} from '../components/Empty';
import {Notice} from '../components/Form';
import {State} from '../components/State';
import {ago, stripsOf} from '../readiness';
import {hrefFor, navigate} from '../router';
import {useServices} from '../services';
import type {Report, VariableRow, VariablesView} from '../types';
import {cellWords, inOrder, kindOfCell, reasonText} from '../variables';
import {VariableRail} from './VariableRail';

/** The names of a report, for the count on the tab before the matrix loads. */
export function variablesOf(report: Report): {environments: string[]; names: string[]} {
  return {environments: stripsOf(report).map(strip => strip.name), names: [...new Set(report.checks.map(check => check.key))]};
}

const filters: Record<string, (row: VariableRow) => boolean> = {
  all: () => true,
  differs: row => row.differs,
  attention: row => row.attention,
  unknown: row => row.state === 'unknown' || row.state === 'untracked',
};

/**
 * The matrix of variables by environment, from the project's variables route, and the evidence rail for the selected row.
 * The route answers in every mode, so this works without accounts too. `scan` reads the names of an older report. The arrow keys move between rows.
 */
export function ProjectVariables({project, selected, scan = null}: {project: string; selected: string | null; scan?: string | null}) {
  const {call} = useServices();
  const [view, setView] = useState<VariablesView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [chip, setChip] = useState('all');
  const [filter, setFilter] = useState('');
  const rows = useRef<(HTMLDivElement | null)[]>([]);

  useEffect(() => {
    let current = true;
    setView(null);
    setProblem(null);
    // `scan` is an older report chosen on Releases; without it the newest is read.
    call<VariablesView>('GET', '/v1/projects/' + encodeURIComponent(project) + '/variables' + (scan ? '?scan=' + encodeURIComponent(scan) : '')).then(
      data => { if (current) setView(data); },
      error => { if (current) setProblem(explain(error)); });
    return () => { current = false; };
  }, [call, project, scan]);

  const environments = useMemo(() => inOrder(view?.environments ?? []), [view]);
  const items = view?.items ?? [];
  const shown = items.filter(row => filters[chip]?.(row) && row.key.toLowerCase().includes(filter.trim().toLowerCase()));
  const current = items.find(row => row.key === selected) ?? shown[0] ?? items[0];
  useEffect(() => { rows.current.length = shown.length; }, [shown.length]);

  if (problem) return <Notice kind="error">{problem}</Notice>;
  if (!view) return <p className="muted" role="status">Loading…</p>;
  if (!items.length) {
    return <Empty title={view.scan ? 'No variables in this scan' : 'No variables yet'}>{view.scan ? 'The scan recorded no required variables. Publish a scan that reads the code to see them here.' : 'Variables appear here once a scan has been published.'}</Empty>;
  }

  function move(event: KeyboardEvent<HTMLDivElement>, index: number, key: string) {
    const target = {ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: shown.length - 1}[event.key];
    if (target !== undefined) {
      event.preventDefault();
      rows.current[Math.max(0, Math.min(shown.length - 1, target))]?.focus();
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      navigate(hrefFor('project', project, 'variables', key));
    }
  }
  // One row is a tab stop, so a long matrix is passed in one Tab; the arrow keys move between the rows.
  const stop = (shown.find(row => row.key === current?.key) ?? shown[0])?.key;
  const count = (id: string) => items.filter(filters[id] ?? filters.all!).length;
  const columns = {'--cols': environments.length} as CSSProperties;
  return (
    <>
      <Chips label="Show" value={chip} onChange={setChip} items={[
        {id: 'all', label: 'All', count: count('all')},
        {id: 'differs', label: 'Differs', count: count('differs'), kind: 'diff'},
        {id: 'attention', label: 'Needs attention', count: count('attention'), kind: 'miss'},
        {id: 'unknown', label: 'Unknown', count: count('unknown'), kind: 'unk'},
      ]} />
      <div className="filters"><input className="filter-input" type="search" placeholder="Filter names" aria-label="Filter names" autoComplete="off" value={filter} onChange={event => setFilter(event.target.value)} /></div>
      {view.olderCli ? <Notice kind="info">Some checks were published by an older EnvSync CLI, so they show as unknown. Publish again with the current CLI.</Notice> : null}
      <div className="desk">
        <div className="matrix" style={columns}>
          <div role="grid" aria-label="Variables by environment">
          <div className="mrow headrow" role="row"><span role="columnheader">VARIABLE</span>{environments.map(name => <span key={name} role="columnheader">{name}</span>)}</div>
          {shown.map((row, index) => (
            <div key={row.key} className="mrow" role="row" tabIndex={row.key === stop ? 0 : -1} aria-selected={row.key === current?.key} ref={element => { rows.current[index] = element; }}
              onClick={() => navigate(hrefFor('project', project, 'variables', row.key))} onKeyDown={event => move(event, index, row.key)}>
              <span className="key" role="gridcell"><b>{row.key}</b><small>{row.referenceCount} {row.referenceCount === 1 ? 'reference' : 'references'}{row.differs ? ' · differs' : ''}</small></span>
              {environments.map(name => {
                const cell = row.cells[name];
                const unknown = cell?.targets.find(target => target.status === 'unknown');
                return (
                  <span key={name} role="gridcell" title={unknown ? 'Unknown: ' + reasonText(unknown.reason) : undefined}>
                    <span className="cell-env">{name}</span><State kind={kindOfCell(cell)}>{cellWords(cell)}</State>
                  </span>
                );
              })}
            </div>
          ))}
          </div>
          {!shown.length ? <p className="none">No variable matches this filter.</p> : null}
          <div className="mfoot"><span>Showing {shown.length} of {items.length}</span><span>{view.scan ? 'Evidence from the scan, ' + ago(view.scan.receivedAt) : 'No scan yet'}</span></div>
        </div>
        {current ? <VariableRail row={current} environments={environments} project={project} /> : null}
      </div>
    </>
  );
}
