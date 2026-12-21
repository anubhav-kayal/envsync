import {useCallback, useEffect, useRef, useState} from 'react';
import type {FormEvent} from 'react';
import {explain} from '../api';
import {Button} from '../components/Button';
import {Empty} from '../components/Empty';
import {Feed} from '../components/Feed';
import {Field, Select} from '../components/Field';
import {Notice} from '../components/Form';
import {useServices} from '../services';
import type {ActivityItem} from '../types';

/** One cell of a CSV file: always quoted, and never read as a formula by a spreadsheet. */
export function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  return '"' + (/^[=+\-@\t\r]/.test(text) ? "'" + text : text).replaceAll('"', '""') + '"';
}

export const csvColumns = ['id', 'time', 'actor_kind', 'actor', 'action', 'subject_kind', 'subject', 'address', 'detail'];

/** The rows of the ledger as CSV text, one line per entry, in the order given. */
export function toCsv(items: readonly ActivityItem[]): string {
  const lines = items.map(item => [item.id, item.occurredAt, item.actor.kind, item.actor.label, item.action, item.subject.kind,
    item.subject.label ?? item.subject.id, item.address ?? '', item.detail ?? ''].map(csvCell).join(','));
  return [csvColumns.map(csvCell).join(','), ...lines].join('\r\n') + '\r\n';
}

const kinds = [{value: '', label: 'Anyone'}, {value: 'person', label: 'A person'}, {value: 'file_credential', label: 'A file credential'}, {value: 'oidc', label: 'A provider session'}];
const pageSize = 50;
/** An export stops at this many entries, and says so. */
const exportLimit = 5000;

interface Page {
  items: ActivityItem[];
  next: string | null;
}

/**
 * One ledger: filters, the newest entries first, older ones on request, and an export of exactly what the filters select.
 * `base` is the route that lists it; `file` names the download.
 */
export function Activity({base, file, label, focus}: {base: string; file: string; label: string; focus?: {action: string; revision: string; environment?: string} | null}) {
  const {call, download} = useServices();
  const [action, setAction] = useState(focus?.action ?? '');
  const [actor, setActor] = useState('');
  const [since, setSince] = useState('');
  const [until, setUntil] = useState('');
  const [items, setItems] = useState<ActivityItem[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const filters = useRef({action, actor, since, until});
  filters.current = {action, actor, since, until};

  const query = useCallback((limit: number, cursor: string | null) => {
    const f = filters.current;
    const params = new URLSearchParams({limit: String(limit)});
    if (f.action.trim()) params.set('action', f.action.trim());
    if (f.actor) params.set('actor', f.actor);
    if (f.since) params.set('since', f.since);
    // A date alone means its start, so the end of the day is spelled out to include that day.
    if (f.until) params.set('until', f.until + 'T23:59:59Z');
    if (cursor) params.set('before', cursor);
    return '?' + params;
  }, []);

  const load = useCallback(async (more: boolean, cursor: string | null) => {
    setError(null);
    setNote(null);
    setBusy(true);
    try {
      const page = await call<Page>('GET', base + query(pageSize, more ? cursor : null));
      setItems(current => more && current ? [...current, ...page.items] : page.items);
      setNext(page.next);
    } catch (failure) {
      setError(explain(failure));
      if (!more) setItems(current => current ?? []);
    } finally {
      setBusy(false);
    }
  }, [call, base, query]);

  useEffect(() => { void load(false, null); }, [load]);

  async function save() {
    setError(null);
    setNote(null);
    const all: ActivityItem[] = [];
    let cursor: string | null = null;
    try {
      do {
        const page: Page = await call<Page>('GET', base + query(100, cursor));
        all.push(...page.items);
        cursor = page.next;
      } while (cursor && all.length < exportLimit);
    } catch (failure) {
      setError(explain(failure));
      return;
    }
    download(file, toCsv(all));
    setNote(cursor ? 'The file holds the newest ' + all.length + ' entries. Narrow the dates to export older ones.' : 'The file holds ' + all.length + ' entries.');
  }

  function show(event: FormEvent) {
    event.preventDefault();
    void load(false, null);
  }

  return (
    <section aria-label={label}>
      <form className="filter-row" onSubmit={show}>
        <Field label="Action" name="action" placeholder="policy.updated" autoComplete="off" spellCheck={false} value={action} onChange={event => setAction(event.target.value)} />
        <Select label="Who" name="actor" options={kinds} value={actor} onChange={event => setActor(event.target.value)} />
        <Field label="From date" name="since" type="date" value={since} onChange={event => setSince(event.target.value)} />
        <Field label="Until date" name="until" type="date" value={until} onChange={event => setUntil(event.target.value)} />
        <div className="rowx"><Button type="submit" variant="primary" disabled={busy}>Show</Button><Button onClick={() => void save()}>Export CSV</Button></div>
      </form>
      {error ? <Notice kind="error">{error}</Notice> : null}
      {note ? <Notice kind="ok">{note}</Notice> : null}
      {items && items.length ? (
        <div className="card ledger">
          <Feed label={label} entries={items.map(item => ({
            id: item.id, time: item.occurredAt, who: item.actor.label, action: item.action,
            mark: focus && item.action === focus.action && (!focus.environment || item.subject.id === focus.environment) && (item.detail as {revision?: unknown} | undefined)?.revision === Number(focus.revision) ? 'The save you just made' : undefined,
            note: (item.subject.label ?? item.subject.id ?? item.subject.kind) + ' · ' + item.subject.kind + (item.address ? ' · from ' + item.address : ''),
          }))} />
        </div>
      ) : items && !error ? <Empty title="No activity matches these filters">Nothing was recorded for this choice. Widen the dates or clear the action.</Empty> : null}
      {next ? <Button onClick={() => void load(true, next)} disabled={busy}>Load older entries</Button> : null}
      {items === null && !error ? <p role="status" className="muted">Loading…</p> : null}
    </section>
  );
}
