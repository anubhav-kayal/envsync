import {ApiError, api, explain} from './api.js';
import {roleName} from './directory.js';
import {dom} from './dom.js';
import {makeField, makeForm} from './forms.js';
import {withRecentSignIn} from './recent.js';

/**
 * Who reaches a project, and what each of them can read, worked out from the roles. The owner and administrators reach
 * every project; a workspace member reaches an unrestricted one, and a restricted one only when listed for it. A viewer
 * sees names and readiness, a consumer and a maintainer can also read stored values.
 * @param {{restricted: boolean}} project
 * @param {{userId: string, name: string, email: string | null, role: string}[]} organization
 * @param {{userId: string, name: string, email: string | null, role: string}[]} workspace
 * @param {Set<string>} listed
 */
export function reach(project, organization, workspace, listed) {
  const reaching = [];
  const waiting = [];
  for (const person of organization) {
    if (person.role === 'owner' || person.role === 'administrator') {
      reaching.push({...person, why: roleName(person.role) + ' of the organization, who reaches every project', values: true});
    }
  }
  for (const person of workspace) {
    const can = !project.restricted || listed.has(person.userId);
    const row = {...person, why: roleName(person.role) + ' in the workspace' + (project.restricted ? ', listed for this project' : ''), values: person.role !== 'viewer'};
    if (can) reaching.push(row);
    else waiting.push({...person, why: roleName(person.role) + ' in the workspace, not listed for this restricted project'});
  }
  return {reaching, waiting};
}

/** The access page of a project: who can see its names, who can read its values and why, and the controls of an administrator. */
export function createAccess({document, fetch, go}) {
  const ui = dom(document);
  const {byId, h, notice} = ui;
  const call = api(fetch);
  const panel = byId('desk');
  const draw = (...nodes) => panel.replaceChildren(...nodes.filter(Boolean));
  const mark = (yes, yesText, noText) => h('span', {className: 'marked badge ' + (yes ? 'present' : 'unknown')}, h('span', {'aria-hidden': 'true'}, yes ? '✓ ' : '○ '), yes ? yesText : noText);

  /** Moving a project to another workspace, and deleting it after typing its name. */
  async function changes(project, slot, again) {
    const base = '/v1/projects/' + encodeURIComponent(project.id);
    let spaces = [];
    try {
      spaces = (await call('GET', '/v1/organizations/' + encodeURIComponent(project.organizationId) + '/workspaces')).items.filter(item => item.id !== project.workspaceId);
    } catch {
      // Without the list there is nothing to move to; deleting is still offered.
    }
    const target = h('select', {name: 'workspace'}, ...spaces.map(item => h('option', {value: item.id}, item.name)));
    const typed = makeField(ui, 'Type the project name to delete it', 'confirm', {autocomplete: 'off', spellcheck: false}, project.name);
    return h('section', {className: 'part', 'aria-labelledby': 'access-changes'}, h('h3', {id: 'access-changes'}, 'Move or delete'),
      spaces.length > 0 && makeForm(ui, {
        fields: [h('label', {}, 'Move to the workspace', target)], label: 'Move project', busy: 'Moving…', className: 'inline',
        run: () => withRecentSignIn({document, fetch}, slot, async () => {
          await call('POST', base + '/move', {workspaceId: target.value});
          await again();
        }),
      }),
      makeForm(ui, {
        fields: [typed.node], label: 'Delete project', busy: 'Deleting…',
        run: async () => {
          if (typed.input.value.trim() !== project.name) throw new ApiError(400, 'confirm', 'Type the name exactly as shown to delete the project');
          await call('DELETE', base);
          go('#/', true);
        },
      }));
  }

  return {
    /** Shows the access page of `id`. */
    async show(id) {
      const heading = h('h2', {id: 'desk-title', tabIndex: -1}, 'Access');
      draw(heading, notice('info', 'Loading…'));
      const base = '/v1/projects/' + encodeURIComponent(id);
      let project;
      try {
        project = await call('GET', base);
      } catch (error) {
        draw(heading, notice('error', error.status === 404 ? 'That project does not exist, or you cannot open it.' : explain(error)), h('a', {href: '#/'}, 'Back to the directory'));
        return;
      }
      const admin = ['owner', 'administrator'].includes(project.role);
      const slot = h('div', {});
      const again = () => this.show(id);
      const title = h('h2', {id: 'desk-title', tabIndex: -1}, 'Access to ' + project.name);
      const state = h('p', {}, project.restricted
        ? h('span', {className: 'marked badge stored'}, h('span', {'aria-hidden': 'true'}, '◆ '), 'Restricted') : mark(false, '', 'Open to the workspace'), ' ',
      project.restricted ? 'Only the owner, administrators and the people listed below reach this project.' : 'Everyone in the workspace reaches this project, as their role in the workspace allows.');
      if (!admin) {
        draw(title, state, h('p', {}, 'Your role here is ', h('strong', {}, roleName(project.role)), '. Only administrators see who else has access.'));
        title.focus();
        return;
      }
      let table;
      try {
        const [org, space, listed] = await Promise.all([
          call('GET', '/v1/organizations/' + encodeURIComponent(project.organizationId) + '/members'),
          call('GET', '/v1/workspaces/' + encodeURIComponent(project.workspaceId) + '/members'),
          call('GET', base + '/people'),
        ]);
        const {reaching, waiting} = reach(project, org.items, space.items, new Set(listed.items.map(item => item.userId)));
        const act = (path, method, body) => () => withRecentSignIn({document, fetch}, slot, async () => {
          await call(method, path, body);
          await again();
        });
        const person = item => item.name || item.email || 'Unnamed person';
        table = [
          h('div', {className: 'table-wrap'}, h('table', {}, h('caption', {className: 'sr'}, 'Who can reach ' + project.name),
            h('thead', {}, h('tr', {}, ...['Person', 'Why they reach it', 'Names and readiness', 'Stored values'].map(text => h('th', {scope: 'col'}, text)),
              project.restricted && h('th', {scope: 'col'}, h('span', {className: 'sr'}, 'Action')))),
            h('tbody', {}, ...reaching.map(item => h('tr', {},
              h('td', {}, h('strong', {}, person(item)), item.email && h('div', {className: 'hint'}, item.email)),
              h('td', {}, item.why), h('td', {}, mark(true, 'Yes', '')), h('td', {}, mark(item.values, 'Yes', 'No')),
              project.restricted && h('td', {}, listed.items.some(entry => entry.userId === item.userId) && h('button', {
                type: 'button', className: 'secondary', 'aria-label': 'Take ' + person(item) + ' off this project',
                on: {click: act(base + '/people/' + encodeURIComponent(item.userId), 'DELETE')}}, 'Take off'))))))),
          waiting.length > 0 && h('div', {}, h('h4', {}, 'In the workspace, not listed'), h('ul', {className: 'rows'}, ...waiting.map(item => h('li', {},
            h('span', {className: 'device'}, h('strong', {}, person(item)), h('span', {className: 'hint'}, item.why)),
            h('button', {type: 'button', className: 'secondary', 'aria-label': 'List ' + person(item) + ' for this project',
              on: {click: act(base + '/people/' + encodeURIComponent(item.userId), 'PUT')}}, 'List for project'))))),
        ];
      } catch (error) {
        table = [notice('error', explain(error))];
      }
      const toggle = h('button', {type: 'button', className: 'secondary', on: {click: () => withRecentSignIn({document, fetch}, slot, async () => {
        await call('PUT', base + '/restriction', {restricted: !project.restricted});
        await again();
      })}}, project.restricted ? 'Lift the restriction' : 'Restrict to listed people');
      draw(title, state, toggle, slot, ...table, await changes(project, slot, again));
      title.focus();
    },
  };
}
