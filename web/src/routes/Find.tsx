import {useEffect, useRef, useState} from 'react';
import type {FormEvent, KeyboardEvent} from 'react';
import {explain} from '../api';
import {Empty} from '../components/Empty';
import {Notice} from '../components/Form';
import {State} from '../components/State';
import {ago} from '../readiness';
import {hrefFor, navigate} from '../router';
import {useServices} from '../services';
import type {FindAnswer} from '../types';
import {cellWords, inOrder, kindOfCell, searchable} from '../variables';

/**
 * Find a variable name in every project the person can open. Results are grouped by project, each name shows its
 * state in every environment, and a name opens that project's variables with it selected. The arrow keys move
 * between results and Enter opens one; the search box takes the arrow down to the first.
 */
export function Find({query}: {query: string}) {
  const {call} = useServices();
  const [text, setText] = useState(query);
  const [answer, setAnswer] = useState<FindAnswer | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => setText(query), [query]);

  useEffect(() => {
    setAnswer(null);
    setProblem(null);
    if (!searchable(query)) return;
    let current = true;
    call<FindAnswer>('GET', '/v1/find?q=' + encodeURIComponent(query)).then(
      data => { if (current) setAnswer(data); },
      error => { if (current) setProblem(explain(error)); });
    return () => { current = false; };
  }, [call, query]);

  const hits = () => [...list.current?.querySelectorAll<HTMLAnchorElement>('a.hit') ?? []];
  function move(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const all = hits();
    const at = all.indexOf(document.activeElement as HTMLAnchorElement);
    const next = event.key === 'ArrowDown' ? at + 1 : at - 1;
    if (!all.length || next < 0 || next >= all.length) return;
    event.preventDefault();
    all[next]?.focus();
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    const next = text.trim();
    if (next) navigate(hrefFor('find') + '?q=' + encodeURIComponent(next));
  }

  return (
    <div onKeyDown={move}>
      <div className="head"><div><h1>Find a variable</h1><p>Search names across every project you can open. Values are never shown.</p></div></div>
      <form className="finder" role="search" onSubmit={submit}>
        <input type="search" className="filter-input" aria-label="Variable name" placeholder="DATABASE_URL" autoComplete="off" value={text} onChange={event => setText(event.target.value)}
          onKeyDown={event => { if (event.key === 'ArrowDown') { event.preventDefault(); event.stopPropagation(); hits()[0]?.focus(); } }} />
        <button type="submit" className="btn primary sm">Find</button>
      </form>
      <div ref={list} className="stack-page" aria-live="polite">
        {!query ? <Empty title="Type a variable name">Part of a name is enough, in any case.</Empty> : null}
        {query && !searchable(query) ? <Notice kind="error">A name has letters, digits and underscores only, up to 100 characters. Remove anything else and search again.</Notice> : null}
        {problem ? <Notice kind="error">{problem}</Notice> : null}
        {answer && !answer.items.length ? <Empty title={'No project has a name like ' + query}>Only projects you can open are searched. Check the spelling, or a project may not have published a report yet.</Empty> : null}
        {answer?.truncated ? <Notice kind="info">There are more projects than one search reads, so some were left out. Search for more of the name to narrow it.</Notice> : null}
        {answer?.items.map(item => (
          <section key={item.project.id} className="card" aria-label={item.project.name}>
            <div className="card-head"><h2><a href={hrefFor('project', item.project.id, 'variables')}>{item.project.name}</a></h2><span className="muted">{item.scan ? 'Last report ' + ago(item.scan.receivedAt) : 'No report yet'}</span></div>
            <ul className="hits">
              {item.matches.map(match => (
                <li key={match.key}>
                  <a className="hit" href={hrefFor('project', item.project.id, 'variables', match.key)}>
                    <b className="mono">{match.key}</b>
                    <span className="states">{inOrder(item.environments).map(name => (
                      <span key={name}><span className="mono">{name}</span> <State kind={kindOfCell(match.cells[name])}>{cellWords(match.cells[name])}</State></span>))}</span>
                    {match.differs ? <State kind="diff" /> : null}
                  </a>
                </li>
              ))}
            </ul>
            {item.moreMatches ? <p className="muted pad">and {item.moreMatches} more names in this project</p> : null}
          </section>
        ))}
        {query && searchable(query) && !answer && !problem ? <p className="muted" role="status">Searching…</p> : null}
      </div>
    </div>
  );
}
