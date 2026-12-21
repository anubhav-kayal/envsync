import {ago} from '../readiness';
import {Tag} from '../components/Tag';
import {Glyph, State} from '../components/State';
import {stateWords} from '../components/states';
import {ButtonLink} from '../components/Button';
import {hrefFor} from '../router';
import {kindOfCell, kindOfTarget, reasonText, verdictOf} from '../variables';
import type {VariableRow} from '../types';

const wording = {present: 'Present', missing: 'Missing', unknown: 'Unknown'} as const;

/** The evidence for one variable: the verdict, each environment and target with its sources and times, and the files that read it. */
export function VariableRail({row, environments, project}: {row: VariableRow; environments: readonly string[]; project: string}) {
  const verdict = verdictOf(row, environments);
  return (
    <aside className="rail" aria-label={'Evidence for ' + row.key}>
      <div className="rail-head">
        <h2>{row.key}</h2>
        <div className="tags">
          {row.declared ? <Tag>Required</Tag> : <Tag>Not required</Tag>}
          {row.differs ? <Tag><Glyph kind="diff" />Differs</Tag> : null}
        </div>
        <p className={'verdict ' + verdict.kind}><span className={'g ' + verdict.kind} aria-hidden="true" /><span>{verdict.text}</span></p>
      </div>
      <div className="rail-sec">
        <h3>Where it is</h3>
        {environments.map(name => {
          const cell = row.cells[name];
          return (
            <div className="envblock" key={name}>
              <div className="envline"><span className="lane-name">{name}</span><State kind={kindOfCell(cell)}>{cell ? wording[cell.status] : 'Not tracked'}</State></div>
              <ul className="targets">
                {(cell?.targets ?? []).map(target => (
                  <li key={target.target}>
                    <span className="mono">{target.target}{target.checkedAs ? ' as ' + target.checkedAs : ''}</span>
                    <span><State kind={kindOfTarget(target)}>{stateWords[kindOfTarget(target)]}</State></span>
                  </li>
                ))}
              </ul>
              {(cell?.targets ?? []).flatMap(target => target.status === 'unknown' ? [<div className="src" key={target.target + 'why'}>{reasonText(target.reason)}</div>] : [])}
              {(cell?.targets ?? []).flatMap(target => target.sources.map(source => (
                <div className="src" key={target.target + source.source}>{source.source + ' · ' + wording[source.status].toLowerCase() + (source.observedAt ? ' · ' + ago(source.observedAt) : '')}{cell?.disagree && target.disagree ? ' · the sources disagree' : ''}</div>)))}
              {!cell ? <div className="src">Nothing checks this name in {name}.</div> : null}
            </div>
          );
        })}
      </div>
      {row.findings.length ? (
        <div className="rail-sec">
          <h3>Findings</h3>
          <ul className="refs">{row.findings.map((finding, index) => <li key={index}><span>{finding.rule.replaceAll('-', ' ')}</span><code>{finding.target}</code></li>)}</ul>
        </div>
      ) : null}
      <div className="rail-sec">
        <h3>Read by</h3>
        {row.references.length
          ? <ul className="refs">{row.references.map(ref => <li key={ref.file + ':' + ref.line}><code>{ref.file + ':' + ref.line}</code></li>)}</ul>
          : <span className="muted">No references recorded</span>}
        {row.referenceCount > row.references.length ? <p className="muted">and {row.referenceCount - row.references.length} more</p> : null}
      </div>
      <div className="rail-actions"><ButtonLink small href={hrefFor('project', project, 'evidence')}>See the checks</ButtonLink></div>
    </aside>
  );
}
