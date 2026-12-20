import {when} from './account.js';
import {ApiError, api, explain} from './api.js';
import {dom} from './dom.js';
import {roleName} from './directory.js';

/** A code as invitations are made: nothing else is sent to the server. */
export const codePattern = /^join-[A-Za-z0-9-]{8,40}$/;

const unusable = 'This invitation cannot be used. It may have expired, been used up or been withdrawn. Ask for a new one.';

/**
 * The page behind an invitation link. Anyone may see what it offers; a signed-in person may accept it, and a signed-out
 * one signs in or makes an account on the same page (the sign-in panel beside it keeps the invitation).
 * `joined(organization, joinedNow)` runs after an invitation was accepted.
 */
export function createJoin({document, fetch, joined}) {
  const ui = dom(document);
  const {byId, h, notice} = ui;
  const call = api(fetch);
  const panel = byId('join');

  return {
    /** Shows the invitation `code`. `person` says whether someone is signed in. */
    async show(code, person) {
      const title = h('h2', {id: 'join-title', tabIndex: -1}, 'Invitation');
      panel.replaceChildren(title);
      if (!codePattern.test(code)) {
        panel.append(notice('error', unusable));
        return;
      }
      let offer;
      try {
        offer = await call('POST', '/v1/invitations/preview', {code});
      } catch (error) {
        panel.append(error instanceof ApiError && error.status === 404 ? notice('error', unusable) : notice('error', explain(error)));
        return;
      }
      const place = offer.workspace ? ', in the workspace ' + offer.workspace + ' as ' + roleName(offer.workspaceRole).toLowerCase() : '';
      const status = h('div', {});
      panel.replaceChildren(title,
        h('p', {}, 'You are invited to join ', h('strong', {}, offer.organization), ' as ', roleName(offer.role).toLowerCase(), place, '.'),
        h('p', {className: 'hint'}, 'This invitation ends ' + when(offer.expiresAt) + '.'),
        person ? h('button', {type: 'button', className: 'primary', on: {async click(event) {
          const button = event.target;
          button.disabled = true;
          status.replaceChildren();
          try {
            const result = await call('POST', '/v1/invitations/accept', {code});
            joined(result.organization, result.joined);
          } catch (error) {
            status.replaceChildren(notice('error', error instanceof ApiError && error.status === 404 ? unusable : explain(error)));
            button.disabled = false;
          }
        }}}, 'Join ' + offer.organization) : h('p', {}, 'Sign in or create an account to join.'),
        status);
    },
  };
}
