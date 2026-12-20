import {api, explain} from './api.js';
import {roleName} from './directory.js';
import {dom} from './dom.js';
import {createInvitations} from './invitations.js';
import {createWorkspacePeople} from './workspace-people.js';
import {withRecentSignIn} from './recent.js';

/** Whether someone in `mine` may change or remove a member in `theirs`: the owner anyone else, an administrator only ordinary members. */
export function canManage(mine, theirs) {
  return mine === 'owner' ? theirs !== 'owner' : mine === 'administrator' && theirs === 'member';
}

/**
 * The people of an organization: who is in it, search, role changes, removal, leaving, and handing over ownership.
 * Administrators and the owner see the list; an ordinary member sees only how to leave.
 */
export function createPeople({document, fetch, go}) {
  const ui = dom(document);
  const {byId, h, notice} = ui;
  const call = api(fetch);
  const invitations = createInvitations({document, fetch});
  const workspaces = createWorkspacePeople({document, fetch});
  const panel = byId('desk');
  const draw = (...nodes) => panel.replaceChildren(...nodes.filter(Boolean));
  const part = (title, id, ...children) => h('section', {className: 'part', 'aria-labelledby': id}, h('h3', {id}, title), ...children);

  /** A button that asks again in place before it acts, so a slip of the finger removes nobody. */
  function twice(label, question, confirmLabel, act, extra = {}) {
    const holder = h('span', {className: 'twice'});
    const ask = h('button', {type: 'button', className: 'secondary', ...extra, on: {click() {
      holder.replaceChildren(h('span', {role: 'group', 'aria-label': question}, question, ' ',
        h('button', {type: 'button', className: 'primary', on: {click: act}}, confirmLabel), ' ',
        h('button', {type: 'button', className: 'secondary', on: {click: () => holder.replaceChildren(ask)}}, 'Keep')));
      holder.querySelector?.('button')?.focus();
    }}}, label);
    holder.append(ask);
    return holder;
  }

  function row(org, member, mine, again, slot) {
    const name = member.name || member.email || 'Unnamed person';
    const change = member.role === 'administrator' ? 'member' : 'administrator';
    const manage = canManage(mine, member.role);
    const act = (path, method, body) => () => withRecentSignIn({document, fetch}, slot, async () => {
      await call(method, path, body);
      await again();
    });
    const base = '/v1/organizations/' + encodeURIComponent(org.id) + '/members/' + encodeURIComponent(member.userId);
    return h('li', {'data-member': member.userId},
      h('span', {className: 'device'}, h('strong', {}, name), member.email && h('span', {className: 'hint'}, member.email)),
      h('span', {className: 'marked badge stored'}, h('span', {'aria-hidden': 'true'}, '◆ '), roleName(member.role)),
      manage && h('button', {type: 'button', className: 'secondary', 'aria-label': 'Make ' + name + ' ' + (change === 'member' ? 'an ordinary member' : 'an administrator'),
        on: {click: act(base, 'PATCH', {role: change})}}, change === 'member' ? 'Make member' : 'Make administrator'),
      manage && twice('Remove', 'Remove ' + name + '?', 'Yes, remove', act(base, 'DELETE'), {'aria-label': 'Remove ' + name}),
      mine === 'owner' && member.role !== 'owner' && twice('Make owner', 'Hand ownership to ' + name + '? You become an administrator.', 'Yes, transfer',
        act('/v1/organizations/' + encodeURIComponent(org.id) + '/transfer', 'POST', {userId: member.userId}), {'aria-label': 'Hand ownership to ' + name}));
  }

  function list(org, items, again, slot) {
    const search = h('input', {type: 'search', name: 'search', autocomplete: 'off', placeholder: 'Name or email'});
    const rows = items.map(member => ({member, node: row(org, member, org.role, again, slot)}));
    const empty = h('p', {className: 'hint', role: 'status', hidden: true}, 'Nobody matches that search.');
    search.addEventListener('input', () => {
      const word = search.value.trim().toLowerCase();
      let shown = 0;
      for (const {member, node} of rows) {
        node.hidden = !(member.name + ' ' + (member.email ?? '')).toLowerCase().includes(word);
        if (!node.hidden) shown++;
      }
      empty.hidden = shown > 0;
    });
    return [h('label', {}, 'Search people', search), h('ul', {className: 'rows'}, ...rows.map(({node}) => node)), empty];
  }

  return {
    /** Shows the people page of the organization with this address. */
    async show(address) {
      const heading = h('h2', {id: 'desk-title', tabIndex: -1}, 'People');
      draw(heading, notice('info', 'Loading…'));
      let org;
      try {
        org = (await call('GET', '/v1/organizations')).items.find(item => item.address === address);
      } catch (error) {
        draw(heading, notice('error', explain(error)));
        return;
      }
      if (!org) {
        draw(heading, notice('error', 'That organization does not exist, or you are not in it.'), h('a', {href: '#/'}, 'Back to the directory'));
        return;
      }
      const slot = h('div', {});
      const admin = ['owner', 'administrator'].includes(org.role);
      const again = () => this.show(address);
      let body;
      let everyone = [];
      if (admin) {
        try {
          everyone = (await call('GET', '/v1/organizations/' + encodeURIComponent(org.id) + '/members')).items;
          body = list(org, everyone, again, slot);
        } catch (error) {
          body = [notice('error', explain(error))];
        }
      } else body = [h('p', {className: 'hint'}, 'Only administrators see who else is in this organization.')];
      const leave = org.role === 'owner'
        ? h('p', {className: 'hint'}, 'You own this organization. Hand it to someone else before you leave.')
        : twice('Leave this organization', 'Leave ' + org.name + '?', 'Yes, leave', () => withRecentSignIn({document, fetch}, slot, async () => {
          await call('POST', '/v1/organizations/' + encodeURIComponent(org.id) + '/leave');
          go('#/', true);
        }));
      const title = h('h2', {id: 'desk-title', tabIndex: -1}, 'People · ' + org.name);
      draw(title, h('p', {}, h('a', {href: '#/org/' + org.address}, 'Back to the directory')),
        part('Members', 'people-members', ...body), slot, admin && everyone.length > 0 && await workspaces.section(org, everyone), admin && await invitations.section(org), part('Your place', 'people-you', leave));
      title.focus();
    },
  };
}
