import {when} from './account.js';
import {api, explain} from './api.js';
import {dom} from './dom.js';
import {makeField, makeForm} from './forms.js';

const states = {
  open: ['✓', 'Open', 'present'],
  used: ['◆', 'Used up', 'stored'],
  expired: ['?', 'Expired', 'unknown'],
  revoked: ['✕', 'Revoked', 'absent'],
};
const lifetimes = [[24, 'One day'], [168, 'One week'], [720, 'One month']];
const workspaceRoles = ['viewer', 'consumer', 'maintainer'];

/** The invitations of an organization: make one (its link is shown once), see the latest ones, revoke an open one. */
export function createInvitations({document, fetch}) {
  const ui = dom(document);
  const {h, notice} = ui;
  const call = api(fetch);

  const choice = (label, name, options) => {
    const select = h('select', {name}, ...options.map(([value, text]) => h('option', {value}, text)));
    return {select, node: h('label', {}, label, select)};
  };

  function row(org, invitation, names, again, slot) {
    const [shape, word, tone] = states[invitation.status] ?? states.revoked;
    const target = invitation.workspaceId ? (names.get(invitation.workspaceId) ?? 'a workspace') + ' as ' + invitation.workspaceRole : 'no workspace';
    return h('li', {},
      h('span', {className: 'device'},
        h('strong', {}, invitation.role === 'administrator' ? 'Administrator' : 'Member', ' · ', target),
        h('span', {className: 'hint'}, invitation.uses + ' of ' + invitation.maxUses + ' used · until ' + when(invitation.expiresAt)
          + (invitation.createdByName ? ' · made by ' + invitation.createdByName : ''))),
      h('span', {className: 'marked badge ' + tone}, h('span', {'aria-hidden': 'true'}, shape + ' '), word),
      invitation.status === 'open' && h('button', {
        type: 'button', className: 'secondary', 'aria-label': 'Revoke the invitation made ' + when(invitation.createdAt),
        on: {async click() {
          slot.replaceChildren();
          try {
            await call('DELETE', '/v1/organizations/' + encodeURIComponent(org.id) + '/invitations/' + encodeURIComponent(invitation.id));
            await again([notice('ok', 'The invitation is revoked.')]);
          } catch (error) {
            slot.replaceChildren(notice('error', explain(error)));
          }
        }},
      }, 'Revoke'));
  }

  /** The invitation part of the people page. The caller is an owner or an administrator. */
  async function section(org) {
    const body = h('div', {});
    const draw = async (notes = []) => {
      const base = '/v1/organizations/' + encodeURIComponent(org.id);
      let workspaces;
      let items;
      try {
        [{items: workspaces}, {items}] = await Promise.all([call('GET', base + '/workspaces'), call('GET', base + '/invitations')]);
      } catch (error) {
        body.replaceChildren(notice('error', explain(error)));
        return;
      }
      const slot = h('div', {});
      const names = new Map(workspaces.map(item => [item.id, item.name]));
      const role = choice('Joins as', 'role', [['member', 'Member'], ...(org.role === 'owner' ? [['administrator', 'Administrator']] : [])]);
      const life = choice('Valid for', 'hours', lifetimes.map(([hours, text]) => [String(hours), text]));
      const space = choice('Workspace', 'workspace', [['', 'None'], ...workspaces.map(item => [item.id, item.name])]);
      const place = choice('Role in the workspace', 'workspaceRole', workspaceRoles.map(name => [name, name[0].toUpperCase() + name.slice(1)]));
      const uses = makeField(ui, 'People who may use it', 'uses', {type: 'number', min: 1, max: 100, value: 1, inputMode: 'numeric'});
      const create = makeForm(ui, {
        fields: [role.node, uses.node, life.node, space.node, place.node], label: 'Make invitation', busy: 'Making…',
        run: async () => {
          const workspaceId = space.select.value;
          const input = {role: role.select.value, maxUses: Number(uses.input.value), expiresInHours: Number(life.select.value),
            ...(workspaceId && role.select.value === 'member' ? {workspaceId, workspaceRole: place.select.value} : {})};
          const result = await call('POST', base + '/invitations', input);
          // The link is shown only here: the server keeps just a digest of the code.
          await draw([notice('ok', 'The invitation is made. Copy the link now; it is not shown again.'),
            h('label', {}, 'Invitation link', h('input', {readOnly: true, name: 'link', value: result.link, on: {focus: event => event.target.select?.()}}))]);
        },
      });
      body.replaceChildren(...notes, h('h4', {}, 'Make an invitation'), create,
        h('h4', {}, 'Latest invitations'), slot,
        items.length ? h('ul', {className: 'rows'}, ...items.map(item => row(org, item, names, draw, slot))) : h('p', {className: 'hint'}, 'No invitations yet.'));
    };
    await draw();
    return h('section', {className: 'part', 'aria-labelledby': 'people-invitations'}, h('h3', {id: 'people-invitations'}, 'Invitations'), body);
  }

  return {section};
}
