import {Fragment, useEffect, useId, useState} from 'react';
import type {FormEvent, KeyboardEvent, RefObject} from 'react';
import {hrefFor, navigate} from '../router';
import type {FindAnswer} from '../types';
import {searchable} from '../variables';

const maxOptions = 8;
const wait = 200;

const search = <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.8" fill="none" stroke="currentColor" strokeWidth="1.6" /><path d="M10.6 10.6L14 14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>;

interface Option {
  project: string;
  projectName: string;
  key: string;
}

/** The matches as one flat list, in the order they are shown, at most eight. */
function optionsOf(answer: FindAnswer | null): Option[] {
  return (answer?.items ?? []).flatMap(item => item.matches.map(match => ({project: item.project.id, projectName: item.project.name, key: match.key}))).slice(0, maxOptions);
}

/**
 * The top bar's search field. Typing a name shows the matching variables under the field, grouped by project; the
 * arrow keys choose one and Enter opens that variable. Enter with none chosen opens the Find screen with the search.
 * Escape closes the list. Without a lookup it only submits.
 */
export function FindBox({inputRef, onFind, lookup}: {inputRef: RefObject<HTMLInputElement | null>; onFind: (query: string) => void; lookup?: (query: string) => Promise<FindAnswer>}) {
  const [text, setText] = useState('');
  const [answer, setAnswer] = useState<FindAnswer | null>(null);
  const [active, setActive] = useState(-1);
  const [open, setOpen] = useState(false);
  const id = useId();
  const query = text.trim();

  useEffect(() => {
    setAnswer(null);
    setActive(-1);
    if (!lookup || !searchable(query)) return;
    let current = true;
    const timer = setTimeout(() => {
      lookup(query).then(data => { if (current) setAnswer(data); }, () => {});
    }, wait);
    return () => { current = false; clearTimeout(timer); };
  }, [lookup, query]);

  const options = optionsOf(answer);
  const shown = open && options.length > 0;
  function choose(option: Option) {
    setOpen(false);
    navigate(hrefFor('project', option.project, 'variables', option.key));
  }
  function key(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape') { setOpen(false); setActive(-1); return; }
    if (!options.length || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
    event.preventDefault();
    setOpen(true);
    setActive(at => event.key === 'ArrowDown' ? Math.min(options.length - 1, at + 1) : Math.max(-1, at - 1));
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    const chosen = shown ? options[active] : undefined;
    if (chosen) return choose(chosen);
    setOpen(false);
    if (query) onFind(query);
  }
  return (
    <form className="find" role="search" onSubmit={submit}>
      {search}
      <input ref={inputRef} type="search" value={text} onChange={event => { setText(event.target.value); setOpen(true); }} onKeyDown={key} onBlur={() => setOpen(false)} onFocus={() => setOpen(true)}
        placeholder="Find a variable in any project" aria-label="Find a variable in any project" aria-keyshortcuts="/" autoComplete="off"
        aria-autocomplete="list" aria-controls={shown ? id : undefined} aria-activedescendant={shown && active >= 0 ? id + '-' + active : undefined} />
      <kbd aria-hidden="true">/</kbd>
      {shown ? (
        <ul className="suggest" id={id} role="listbox" aria-label="Matching variables">
          {options.map((option, index) => (
            <Fragment key={option.project + option.key}>
              {options[index - 1]?.project !== option.project ? <li role="presentation" className="group">{option.projectName}</li> : null}
              <li id={id + '-' + index} role="option" aria-selected={index === active} onMouseDown={event => { event.preventDefault(); choose(option); }}>
                <b className="mono">{option.key}</b>
              </li>
            </Fragment>
          ))}
        </ul>
      ) : null}
    </form>
  );
}
