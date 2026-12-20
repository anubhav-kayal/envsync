import {when} from './account.js';
import {api, explain} from './api.js';
import {dom} from './dom.js';
import {makeField} from './forms.js';

/** One cell of a CSV file: always quoted, and never read as a formula by a spreadsheet. */
export function csvCell(value) {
  const text = value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  return '"' + (/^[=+\-@\t\r]/.test(text) ? "'" + text : text).replaceAll('"', '""') + '"';
}

export const csvColumns = ['id', 'time', 'actor_kind', 'actor', 'action', 'subject_kind', 'subject', 'address', 'detail'];

/** The rows of the ledger as CSV text, one line per entry, in the order given. */
export function toCsv(items) {
  const lines = items.map(item => [item.id, item.occurredAt, item.actor.kind, item.actor.label, item.action, item.subject.kind,
    item.subject.label ?? item.subject.id, item.address ?? '', item.detail ?? ''].map(csvCell).join(','));
  return [csvColumns.map(csvCell).join(','), ...lines].join('\r\n') + '\r\n';
}

const kinds = [['', 'Anyone'], ['person', 'A person'], ['file_credential', 'A file credential'], ['oidc', 'A provider session']];
const pageSize = 50;
/** An export stops at this many entries, and says so. */
const exportLimit = 5000;

/**
 * The project ledger: who did what and when, newest first, with filters and an export of what the filters select.
 * `download(name, text)` hands a file to the browser.
 */
export function createActivity({document, fetch, download = () => {}}) {
  const ui = dom(document);
  const {byId, h, notice} = ui;
  const call = api(fetch);
  const panel = byId('desk');

  return {
    /** Shows the ledger of project `id`. */
    show(id) {
      return ledger({heading: 'Activity', base: '/v1/projects/' + encodeURIComponent(id) + '/activity', caption: 'Activity in this project, newest first', file: 'activity-' + id + '.csv'});
    },

    /** Shows everything recorded in the organization with this address: its people, invitations, workspaces and projects. Administrators only. */
    async showOrganization(address) {
      const heading = h('h2', {id: 'desk-title', tabIndex: -1}, 'Activity');
      panel.replaceChildren(heading, notice('info', 'Loading…'));
      let org;
      try {
        org = (await call('GET', '/v1/organizations')).items.find(item => item.address === address);
      } catch (error) {
        panel.replaceChildren(heading, notice('error', explain(error)));
        return;
      }
      if (!org) return panel.replaceChildren(heading, notice('error', 'That organization does not exist, or you are not in it.'), h('a', {href: '#/'}, 'Back to the directory'));
      if (!['owner', 'administrator'].includes(org.role)) {
        return panel.replaceChildren(heading, notice('info', 'Only administrators see the record of an organization.'), h('a', {href: '#/org/' + address}, 'Back to the directory'));
      }
      return ledger({heading: 'Activity · ' + org.name, base: '/v1/organizations/' + encodeURIComponent(org.id) + '/activity',
        caption: 'Everything recorded in ' + org.name + ', newest first', file: 'activity-' + org.address + '.csv', back: '#/org/' + address});
    },
  };

  /** One ledger: filters, a table that loads older entries, and an export of what the filters select. */
  function ledger({heading, base, caption, file, back = null}) {
    const title = h('h2', {id: 'desk-title', tabIndex: -1}, heading);
    const action = makeField(ui, 'Action', 'action', {required: false, placeholder: 'policy.updated', autocomplete: 'off', spellcheck: false});
    const actor = h('select', {name: 'actor'}, ...kinds.map(([value, text]) => h('option', {value}, text)));
    const since = makeField(ui, 'From date', 'since', {required: false, type: 'date'});
    const until = makeField(ui, 'Until date', 'until', {required: false, type: 'date'});
    const body = h('tbody', {});
    const status = h('div', {role: 'status'});
    const more = h('button', {type: 'button', className: 'secondary', hidden: true}, 'Load older entries');
    let next = null;

    const query = cursor => {
      const params = new URLSearchParams({limit: String(pageSize)});
      if (action.input.value.trim()) params.set('action', action.input.value.trim());
      if (actor.value) params.set('actor', actor.value);
      if (since.input.value) params.set('since', since.input.value);
      // A date alone means its start, so the end of the day is spelled out to include that day.
      if (until.input.value) params.set('until', until.input.value + 'T23:59:59Z');
      if (cursor) params.set('before', cursor);
      return '?' + params;
    };

    const row = item => h('tr', {},
      h('td', {}, when(item.occurredAt)),
      h('td', {}, h('strong', {}, item.actor.label), h('div', {className: 'hint'}, (kinds.find(([value]) => value === item.actor.kind)?.[1] ?? item.actor.kind))),
      h('td', {}, h('code', {}, item.action)),
      h('td', {}, item.subject.label ?? item.subject.id, h('div', {className: 'hint'}, item.subject.kind)),
      h('td', {}, item.address ?? '–'));

    async function load(more_ = false) {
      status.replaceChildren();
      try {
        const page = await call('GET', base + query(more_ ? next : null));
        if (!more_) body.replaceChildren();
        body.append(...page.items.map(row));
        next = page.next;
        more.hidden = !next;
        if (!body.children.length) status.replaceChildren(notice('info', 'No activity matches these filters.'));
      } catch (error) {
        status.replaceChildren(notice('error', explain(error)));
      }
    }

    async function save() {
      status.replaceChildren();
      const items = [];
      let cursor = null;
      try {
        do {
          const page = await call('GET', base + query(cursor).replace('limit=' + pageSize, 'limit=100'));
          items.push(...page.items);
          cursor = page.next;
        } while (cursor && items.length < exportLimit);
      } catch (error) {
        status.replaceChildren(notice('error', explain(error)));
        return;
      }
      download(file, toCsv(items));
      status.replaceChildren(notice(cursor ? 'info' : 'ok', cursor
        ? 'The file holds the newest ' + items.length + ' entries. Narrow the dates to export older ones.'
        : 'The file holds ' + items.length + ' entries.'));
    }

    more.addEventListener('click', () => load(true));
    panel.replaceChildren(title, ...back ? [h('p', {}, h('a', {href: back}, 'Back to the directory'))] : [],
      h('form', {on: {submit: event => { event.preventDefault(); load(); }}},
        action.node, h('label', {}, 'Who', actor), since.node, until.node,
        h('button', {className: 'primary', type: 'submit'}, 'Show'),
        h('button', {className: 'secondary', type: 'button', on: {click: save}}, 'Export CSV')),
      status,
      h('div', {className: 'table-wrap'}, h('table', {}, h('caption', {className: 'sr'}, caption),
        h('thead', {}, h('tr', {}, ...['When', 'Who', 'What', 'About', 'From'].map(text => h('th', {scope: 'col'}, text)))), body)),
      more);
    title.focus();
    return load();
  }
}
