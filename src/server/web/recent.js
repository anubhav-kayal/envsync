import {ApiError, api, explain} from './api.js';
import {dom} from './dom.js';
import {makeField, makeForm} from './forms.js';

/**
 * Runs `run`; when the server wants a sign-in within the last 10 minutes, asks for the password in `slot` and then
 * runs it again. A person without a password is sent to their provider instead. Any other failure is shown in `slot`.
 */
export async function withRecentSignIn({document, fetch}, slot, run) {
  const ui = dom(document);
  const {h, notice} = ui;
  const call = api(fetch);
  slot.replaceChildren();
  try {
    await run();
  } catch (error) {
    if (!(error instanceof ApiError) || error.code !== 'recent_signin') {
      slot.replaceChildren(notice('error', explain(error)));
      return;
    }
    const why = notice('info', 'Confirm it is you first. This needs a sign-in within the last 10 minutes.');
    const account = await call('GET', '/v1/me').catch(() => null);
    if (!account?.hasPassword) {
      slot.replaceChildren(why, h('a', {className: 'secondary action', href: '/auth/login'}, 'Sign in again with your provider'));
      return;
    }
    const password = makeField(ui, 'Your current password', 'confirm', {type: 'password', autocomplete: 'current-password'});
    slot.replaceChildren(why, makeForm(ui, {
      fields: [password.node], secrets: [password.input], label: 'Confirm and continue', busy: 'Confirming…',
      run: async () => {
        await call('POST', '/v1/me/reauth', {password: password.input.value});
        await withRecentSignIn({document, fetch}, slot, run);
      },
    }));
  }
}
