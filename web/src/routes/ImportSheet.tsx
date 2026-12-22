import {useEffect, useId, useMemo, useState} from 'react';
import {ApiError} from '../api';
import {Notice} from '../components/Form';
import {Area, Choices} from '../components/Field';
import {SheetForm} from '../components/SheetForm';
import {State} from '../components/State';
import {parseDotenv} from '../../../src/dotenv.mjs';
import {maxEnvironmentBytes, maxValueLength, nameShape} from '../../../src/vault-limits.mjs';

/** What a flagged line means, in words. Lines are named by number and name; the value is never quoted. */
const flags: Record<string, (key: string | undefined) => string> = {
  'unsupported-dotenv-line': key => (key ? key + ' is' : 'This is') + ' not plain dotenv (a $ reference, an unknown escape, an unclosed quote or no NAME=value), so it is skipped.',
  'unquoted-hash': key => key + ' has a # with no space before it. Some loaders read the rest as a comment and others keep it. Quote the value to be sure.',
  'duplicate-key': key => key + ' appears more than once; the last one wins.',
};
const hashOption = [{value: 'hash', label: 'Also add the names whose value has an unquoted #'}];

/**
 * Adds names and values from dotenv text, pasted or read from a file, as pending edits: nothing is stored until they are
 * reviewed. The preview lists names and what would happen to each, and every line the reader could not be sure of, by
 * line number and name; it never shows a value. Text lives in this sheet's memory only and is dropped when it closes.
 */
export function ImportSheet({open, stored, onClose, onAdd}: {
  open: boolean;
  /** The names already in the environment, so the preview can tell new names from replacements. */
  stored: string[];
  onClose: () => void;
  onAdd: (entries: [string, string][]) => void;
}) {
  const fileId = useId();
  const [text, setText] = useState('');
  const [hash, setHash] = useState<string[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => { if (!open) { setText(''); setHash([]); setProblem(null); } }, [open]);
  const read = useMemo(() => parseDotenv(text, {flagHash: true, backticks: true}), [text]);
  const held = new Set(read.findings.filter(item => item.rule === 'unquoted-hash' && item.key).map(item => item.key));
  const skipped = [...read.values].filter(([name, value]) => !nameShape.test(name) || value.length > maxValueLength || value.includes('\0') || (held.has(name) && !hash.length));
  const entries = [...read.values].filter(entry => !skipped.some(([name]) => name === entry[0]));
  async function pick(file: File | undefined) {
    if (!file) return;
    if (file.size > maxEnvironmentBytes) { setProblem('That file is larger than the 4 MiB an environment holds.'); return; }
    setProblem(null);
    setText(await file.text());
  }
  return (
    <SheetForm open={open} title="Import from a dotenv file" purpose="Paste NAME=value lines or choose a file. They wait as pending edits until you review and store them."
      submit={'Add ' + entries.length + (entries.length === 1 ? ' edit' : ' edits')} busy="Adding…" onClose={onClose} onDone={onClose}
      run={async () => {
        if (!entries.length) throw new ApiError(400, 'empty', 'There is nothing to add yet. Paste lines or choose a file.');
        onAdd(entries);
      }}>
      <Area label="Dotenv text" name="dotenv" autoComplete="off" spellCheck={false} value={text} onChange={event => setText(event.target.value)} />
      <div className="field"><label htmlFor={fileId}>Or choose a file</label>
        <input id={fileId} type="file" className="input" accept=".env,.txt,text/plain" onChange={event => void pick(event.target.files?.[0])} /></div>
      {problem ? <Notice kind="error">{problem}</Notice> : null}
      {held.size ? <Choices legend="Unquoted #" options={hashOption} chosen={hash} onChange={setHash} hint="The value is kept only up to the #. Quote it in the file to keep the whole value." /> : null}
      {read.findings.length ? (
        <ul className="changes flags" aria-label="Lines to check">
          {read.findings.map((item, index) => <li key={index}><span>Line {item.line}: {flags[item.rule]?.(item.key) ?? item.rule}</span></li>)}
        </ul>
      ) : null}
      {entries.length ? (
        <ul className="changes review" aria-label="Names to add">
          {entries.map(([name]) => <li key={name}><code>{name}</code><State kind="diff">{stored.includes(name) ? 'Replaces the stored value' : 'To be added'}</State></li>)}
        </ul>
      ) : null}
      {skipped.length ? <p className="muted">Skipped: {skipped.map(([name]) => name).join(', ')}.</p> : null}
    </SheetForm>
  );
}
