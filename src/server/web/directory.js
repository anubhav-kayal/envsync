import {api, explain} from './api.js';
import {dom} from './dom.js';

/** Where a project stands, as a shape and a word. `rank` sorts the worst first. */
export function readiness(report) {
  if (!report) return {state: 'none', rank: 3, label: 'No report yet', shape: '○'};
  const count = status => report.checks.filter(check => check.status === status).length;
  const missing = count('absent');
  const unknown = count('unknown');
  if (missing) return {state: 'absent', rank: 0, label: 'Missing ' + missing, shape: '✕'};
  if (unknown) return {state: 'unknown', rank: 1, label: 'Unknown ' + unknown, shape: '?'};
  return {state: 'present', rank: 2, label: 'Ready', shape: '✓'};
}

const roleNames = {owner: 'Owner', administrator: 'Administrator', member: 'Member', maintainer: 'Maintainer', consumer: 'Consumer', viewer: 'Viewer'};
export const roleName = role => roleNames[role] ?? role;

/** The page of the directory: the organizations you belong to, their workspaces and projects by readiness. */
export function createDirectory({document, fetch, storage}) {
  const ui = dom(document);
  const {byId, h, notice} = ui;
  const call = api(fetch);
  const panel = byId('desk');
  const remembered = 'envsync-organization';

  /** The newest scan of a project as a readiness, or null when it has none or cannot be read. */
  async function latest(project) {
    try {
      const {items} = await call('GET', '/v1/projects/' + encodeURIComponent(project) + '/scans');
      return items.length ? await call('GET', '/v1/projects/' + encodeURIComponent(project) + '/scans/' + items[0].id) : null;
    } catch {
      return null;
    }
  }

  function badge(state) {
    return h('span', {className: 'marked badge ' + state.state}, h('span', {'aria-hidden': 'true'}, state.shape + ' '), state.label);
  }

  function projectRow({project, state}) {
    return h('li', {},
      h('span', {className: 'device'},
        h('a', {href: '#/project/' + encodeURIComponent(project.id)}, h('strong', {}, project.name)),
        project.description && h('span', {className: 'hint'}, project.description)),
      project.restricted && h('span', {className: 'marked badge stored'}, h('span', {'aria-hidden': 'true'}, '◆ '), 'Restricted'),
      badge(state));
  }

  async function workspaceSection(workspace) {
    const {items} = await call('GET', '/v1/workspaces/' + encodeURIComponent(workspace.id) + '/projects');
    const rows = await Promise.all(items.map(async project => ({project, state: readiness(await latest(project.id))})));
    rows.sort((a, b) => a.state.rank - b.state.rank || a.project.name.localeCompare(b.project.name));
    return h('section', {className: 'part', 'aria-labelledby': 'w-' + workspace.id},
      h('h3', {id: 'w-' + workspace.id}, workspace.name, ' ', h('span', {className: 'hint'}, roleName(workspace.role))),
      workspace.description && h('p', {className: 'hint'}, workspace.description),
      rows.length ? h('ul', {className: 'rows'}, ...rows.map(projectRow)) : h('p', {className: 'hint'}, 'No projects here yet.'));
  }

  /** Picks the organization the address names, else the one used last, else the first. */
  function pick(organizations, address) {
    return organizations.find(item => item.address === address)
      ?? organizations.find(item => item.address === storage?.read(remembered)) ?? organizations[0];
  }

  return {
    /** Shows the directory. `address` is the organization the page asked for, if any; `notes` are messages to show first. */
    async show(address = null, notes = []) {
      panel.replaceChildren(h('h2', {id: 'desk-title', tabIndex: -1}, 'Directory'), notice('info', 'Loading…'));
      let organizations;
      try {
        ({items: organizations} = await call('GET', '/v1/organizations'));
      } catch (error) {
        panel.replaceChildren(h('h2', {id: 'desk-title', tabIndex: -1}, 'Directory'), notice('error', explain(error)));
        return;
      }
      const current = pick(organizations, address);
      if (current) storage?.write(remembered, current.address);
      const heading = h('h2', {id: 'desk-title', tabIndex: -1}, current ? current.name : 'Directory');
      panel.setAttribute('aria-labelledby', 'desk-title');
      let sections;
      try {
        const {items} = current ? await call('GET', '/v1/organizations/' + encodeURIComponent(current.id) + '/workspaces') : {items: []};
        sections = await Promise.all(items.map(workspaceSection));
        if (current && !items.length) sections = [h('p', {className: 'hint'}, 'This organization has no workspace you can open yet.')];
      } catch (error) {
        sections = [notice('error', explain(error))];
      }
      panel.replaceChildren(heading, ...notes,
        organizations.length > 1 && h('nav', {'aria-label': 'Organizations'}, h('ul', {className: 'rows'},
          ...organizations.map(item => h('li', {}, h('a', {href: '#/org/' + item.address, ...(item === current ? {'aria-current': 'page'} : {})}, item.name),
            h('span', {className: 'hint'}, roleName(item.role)))))),
        current && h('p', {}, h('span', {className: 'marked badge stored'}, roleName(current.role)), ' ', h('a', {href: '#/org/' + current.address + '/people'}, 'People')),
        ...sections);
      heading.focus();
    },
  };
}
