import {useEffect, useMemo, useRef, useState} from 'react';
import type {CSSProperties, KeyboardEvent} from 'react';
import {Chips} from '../components/Chips';
import {Empty} from '../components/Empty';
import {Tag} from '../components/Tag';
import {State} from '../components/State';
import type {StateKind} from '../components/states';
import {stateWords} from '../components/states';
import {environmentOf, stripsOf} from '../readiness';
import {hrefFor, navigate} from '../router';
import type {Check, Report} from '../types';

export interface Variable {
  key: string;
  /** The state in each environment, in the order of `environments`. */
  cells: StateKind[];
  checks: Check[];
  references: {file: string; line: number}[];
}

const kindOf: Record<Check['status'], StateKind> = {present: 'ok', absent: 'miss', unknown: 'unk'};

/** One row per variable and one column per environment, from the checks of a report. A gap is never hidden: the worst state wins. */
export function variablesOf(report: Report): {environments: string[]; variables: Variable[]} {
  const strips = stripsOf(report);
  const keys = [...new Set(report.checks.map(check => check.key))];
  const variables = keys.map((key, index): Variable => {
    const checks = report.checks.filter(check => check.key === key);
    const seen = new Set<string>();
    const references = checks.flatMap(check => check.evidence).filter(ref => !seen.has(ref.file + ':' + ref.line) && seen.add(ref.file + ':' + ref.line));
    return {key, cells: strips.map(strip => strip.cells[index] ?? 'unk'), checks, references};
  });
  return {environments: strips.map(strip => strip.name), variables};
}

const worst = (cells: readonly StateKind[]): StateKind => cells.includes('miss') ? 'miss' : cells.includes('diff') ? 'diff' : cells.includes('unk') ? 'unk' : 'ok';

/** The sentence at the top of the rail: what is true of the variable, and where. */
export function verdictOf(variable: Variable, environments: readonly string[]): {kind: StateKind; text: string} {
  const missing = environments.filter((_, index) => variable.cells[index] === 'miss');
  const unknown = environments.filter((_, index) => variable.cells[index] === 'unk');
  if (missing.length) return {kind: 'miss', text: 'Missing in ' + missing.join(' and ') + '. A complete inventory for ' + (missing.length === 1 ? 'that environment does' : 'those environments do') + ' not contain it.'};
  if (unknown.length) return {kind: 'unk', text: 'Not confirmed in ' + unknown.join(' and ') + '. The report has no conclusive evidence there.'};
  return {kind: 'ok', text: 'Present wherever it was checked.'};
}

const words: Record<StateKind, string> = stateWords;

/** The matrix of variables by environment and the evidence rail for the selected row. The arrow keys move between rows. */
export function ProjectVariables({report, project, selected, received}: {report: Report; project: string; selected: string | null; received: string}) {
  const [chip, setChip] = useState('all');
  const [filter, setFilter] = useState('');
  const {environments, variables} = useMemo(() => variablesOf(report), [report]);
  const rows = useRef<(HTMLDivElement | null)[]>([]);
  const shown = variables.filter(variable => {
    const bad = worst(variable.cells);
    if (chip === 'attention' && bad !== 'miss') return false;
    if (chip === 'unknown' && bad !== 'unk') return false;
    return variable.key.toLowerCase().includes(filter.trim().toLowerCase());
  });
  const count = (id: string) => variables.filter(variable => id === 'all' || (id === 'attention' ? worst(variable.cells) === 'miss' : worst(variable.cells) === 'unk')).length;
  const current = variables.find(variable => variable.key === selected) ?? shown[0] ?? variables[0];
  useEffect(() => { rows.current.length = shown.length; }, [shown.length]);

  if (!variables.length) {
    return <Empty title="No variables in this scan">The scan recorded no required variables. Publish a scan that reads the code to see them here.</Empty>;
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
  const stop = (shown.find(variable => variable.key === current?.key) ?? shown[0])?.key;
  const verdict = current ? verdictOf(current, environments) : null;
  const columns = {'--cols': environments.length} as CSSProperties;
  return (
    <>
      <div className="filters" role="group" aria-label="Filter variables">
        <Chips label="Show" value={chip} onChange={setChip} items={[
          {id: 'all', label: 'All', count: count('all')},
          {id: 'attention', label: 'Needs attention', count: count('attention'), kind: 'miss'},
          {id: 'unknown', label: 'Unknown', count: count('unknown'), kind: 'unk'},
        ]} />
        <span className="spacer" />
        <input className="filter-input" type="search" placeholder="Filter names" aria-label="Filter names" autoComplete="off" value={filter} onChange={event => setFilter(event.target.value)} />
      </div>
      <p className="section-note">Today this view shows what the latest scan found. Stored values, editing and drift between environments arrive with the variables release (M5).</p>
      <div className="desk">
        <div className="matrix" role="grid" aria-label="Variables by environment" style={columns}>
          <div className="mrow headrow" role="row"><span role="columnheader">VARIABLE</span>{environments.map(name => <span key={name} role="columnheader">{name}</span>)}</div>
          {shown.map((variable, index) => (
            <div key={variable.key} className="mrow" role="row" tabIndex={variable.key === stop ? 0 : -1} aria-selected={variable.key === current?.key} ref={element => { rows.current[index] = element; }}
              onClick={() => navigate(hrefFor('project', project, 'variables', variable.key))} onKeyDown={event => move(event, index, variable.key)}>
              <span className="key" role="gridcell"><b>{variable.key}</b><small>{variable.references.length} {variable.references.length === 1 ? 'reference' : 'references'}</small></span>
              {variable.cells.map((cell, at) => <span key={environments[at]} role="gridcell"><span className="cell-env">{environments[at]}</span><State kind={cell}>{words[cell]}</State></span>)}
            </div>
          ))}
          {!shown.length ? <p className="none">No variable matches this filter.</p> : null}
          <div className="mfoot"><span>Showing {shown.length} of {variables.length}</span><span>Evidence from the scan, {received}</span></div>
        </div>
        {current && verdict ? (
          <aside className="rail" aria-label={'Evidence for ' + current.key}>
            <div className="rail-head">
              <h2>{current.key}</h2>
              <div className="tags"><Tag>{current.checks.length} {current.checks.length === 1 ? 'check' : 'checks'}</Tag></div>
              <p className={'verdict ' + verdict.kind}><span className={'g ' + verdict.kind} aria-hidden="true" /><span>{verdict.text}</span></p>
            </div>
            <div className="rail-sec">
              <h3>Where it is</h3>
              {environments.map((name, index) => (
                <div className="envblock" key={name}>
                  <div className="envline"><span className="lane-name">{name}</span><State kind={current.cells[index] ?? 'unk'}>{words[current.cells[index] ?? 'unk']}</State></div>
                  <ul className="targets">
                    {current.checks.filter(check => environmentOf(check.target) === name).map(check => (
                      <li key={check.target}><span className="mono">{check.target}</span><State kind={kindOf[check.status]}>{words[kindOf[check.status]]}</State></li>
                    ))}
                  </ul>
                  <div className="src">scan · {received}</div>
                </div>
              ))}
            </div>
            <div className="rail-sec">
              <h3>Read by</h3>
              {current.references.length
                ? <ul className="refs">{current.references.map(ref => <li key={ref.file + ref.line}><code>{ref.file + ':' + ref.line}</code></li>)}</ul>
                : <span className="muted">No references recorded</span>}
            </div>
            <div className="rail-actions"><span className="muted">Adding or changing a value arrives with the variables release (M5).</span></div>
          </aside>
        ) : null}
      </div>
    </>
  );
}
