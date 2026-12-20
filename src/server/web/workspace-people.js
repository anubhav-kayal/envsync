import {api, explain} from './api.js';
import {roleName} from './directory.js';
import {dom} from './dom.js';
import {makeForm} from './forms.js';

/** The roles a person can have in a workspace, most powerful first. */
const spaceRoles = ['maintainer', 'consumer', 'viewer'];

/**
 * Who is in each workspace of an organization, for its administrators: add an ordinary member, change their role
 * in the workspace, or take them out. Owners and administrators reach every workspace without being listed.
 */
export function createWorkspacePeople({document, fetch}) {
  const ui = dom(document);
  const {h, notice} = ui;
  const call = api(fetch);
  const person = item => item.name || item.email || 'Unnamed person';
  const roleSelect = (name, label, value) => h('select', {name, 'aria-label': label}, ...spaceRoles.map(role => h('option', {value: role, selected: role === value}, roleName(role))));

  /** One workspace: its people, and a form to add another. It draws itself again after each change. */
  function workspace(space, people) {
    const base = '/v1/workspaces/' + encodeURIComponent(space.id) + '/members';
    const heading = 'workspace-people-' + space.id;
    const holder = h('section', {className: 'part', 'aria-labelledby': heading});
    const slot = h('div', {role: 'status'});

    async function draw() {
      let members;
      try {
        members = (await call('GET', base)).items;
      } catch (error) {
        holder.replaceChildren(h('h4', {id: heading}, space.name), notice('error', explain(error)));
        return;
      }
      const listed = new Set(members.map(member => member.userId));
      const free = people.filter(item => item.role === 'member' && !listed.has(item.userId));
      const change = (method, user, body) => async () => {
        slot.replaceChildren();
        try {
          await call(method, base + '/' + encodeURIComponent(user), body);
          await draw();
        } catch (error) {
          slot.replaceChildren(notice('error', explain(error)));
        }
      };
      const rows = members.map(member => {
        const picked = roleSelect('role', 'Role of ' + person(member) + ' in ' + space.name, member.role);
        return h('li', {'data-workspace-member': member.userId},
          h('span', {className: 'device'}, h('strong', {}, person(member)), member.email && h('span', {className: 'hint'}, member.email)),
          h('span', {className: 'marked badge stored'}, h('span', {'aria-hidden': 'true'}, '◆ '), roleName(member.role)),
          picked,
          h('button', {type: 'button', className: 'secondary', 'aria-label': 'Change the role of ' + person(member) + ' in ' + space.name,
            on: {click: () => change('PUT', member.userId, {role: picked.value})()}}, 'Change role'),
          h('button', {type: 'button', className: 'secondary', 'aria-label': 'Take ' + person(member) + ' out of ' + space.name,
            on: {click: change('DELETE', member.userId)}}, 'Remove'));
      });
      const who = h('select', {name: 'person'}, ...free.map(item => h('option', {value: item.userId}, person(item))));
      const role = roleSelect('role', 'Role in ' + space.name, 'viewer');
      holder.replaceChildren(h('h4', {id: heading}, space.name),
        rows.length ? h('ul', {className: 'rows'}, ...rows) : h('p', {className: 'hint'}, 'No ordinary member is listed here yet.'),
        slot,
        free.length ? makeForm(ui, {
          fields: [h('label', {}, 'Person', who), h('label', {}, 'Role', role)], label: 'Add to ' + space.name, busy: 'Adding…', className: 'inline',
          run: async () => {
            await call('PUT', base + '/' + encodeURIComponent(who.value), {role: role.value});
            await draw();
          },
        }) : h('p', {className: 'hint'}, 'Every ordinary member of the organization is listed here.'));
    }
    draw();
    return holder;
  }

  return {
    /**
     * The section for the people page: a block for each workspace.
     * @param {{id: string}} org
     * @param {{userId: string, name: string, email: string | null, role: string}[]} people everyone in the organization
     */
    async section(org, people) {
      let spaces;
      try {
        spaces = (await call('GET', '/v1/organizations/' + encodeURIComponent(org.id) + '/workspaces')).items;
      } catch (error) {
        return h('section', {className: 'part'}, h('h3', {}, 'Workspaces'), notice('error', explain(error)));
      }
      return h('section', {className: 'part', 'aria-labelledby': 'people-workspaces'}, h('h3', {id: 'people-workspaces'}, 'Workspaces'),
        h('p', {className: 'hint'}, 'Owners and administrators reach every workspace. An ordinary member reaches only the workspaces they are listed in, with the role given here.'),
        ...spaces.length ? spaces.map(space => workspace(space, people)) : [h('p', {className: 'hint'}, 'This organization has no workspace yet.')]);
    },
  };
}
