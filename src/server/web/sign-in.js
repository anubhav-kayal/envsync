import {api, explain} from './api.js';
import {dom} from './dom.js';

const titles = {
  'sign-in': 'Sign in',
  register: 'Create your account',
  recover: 'Reset your password',
  choose: 'Choose how to continue',
};

/**
 * The sign-in panel of accounts mode: password sign-in, registration with a setup code, recovery with a
 * recovery code, and the choice offered when a provider's address is already in use. `signedIn` runs
 * once the server has started a session.
 */
export function createSignIn({document, fetch, methods, signedIn}) {
  const {byId, h, notice} = dom(document);
  const call = api(fetch);
  const panel = byId('sign-in');
  /** The field a person types into first, so a link to the panel can put the cursor there. */
  let entry;

  /** A form that disables its button while it waits, shows what went wrong, and clears typed passwords on failure. */
  function form({fields, secrets = [], label, busy, run}) {
    const status = h('div', {});
    const button = h('button', {className: 'primary', type: 'submit'}, label);
    const node = h('form', {
      className: 'stack',
      on: {
        async submit(event) {
          event.preventDefault();
          button.disabled = true;
          button.textContent = busy;
          status.replaceChildren();
          try {
            await run();
          } catch (error) {
            status.replaceChildren(notice('error', explain(error)));
            for (const input of secrets) input.value = '';
          } finally {
            button.disabled = false;
            button.textContent = label;
          }
        },
      },
    }, ...fields, status, button);
    return node;
  }

  /** A labelled input: `node` goes on the page, `input` is read from. */
  function field(text, name, props = {}, hint = undefined) {
    const input = h('input', {name, required: true, ...props});
    return {input, node: h('label', {}, text, input, hint && h('small', {className: 'hint'}, hint))};
  }
  const emailField = (value = '') => field('Email address', 'email', {type: 'email', autocomplete: 'username', value});
  const link = (text, go) => h('button', {type: 'button', className: 'link', on: {click: go}}, text);

  function render(mode, extra = [], focus = true) {
    const heading = h('h2', {id: 'sign-in-title', tabIndex: -1}, titles[mode]);
    panel.setAttribute('aria-labelledby', 'sign-in-title');
    panel.replaceChildren(heading, ...extra);
    if (focus) heading.focus();
  }

  function signIn(messages = [], focus = true) {
    const email = emailField();
    const password = field('Password', 'password', {type: 'password', autocomplete: 'current-password'});
    entry = email.input;
    const open = methods.signup === 'open';
    render('sign-in', [
      ...messages,
      form({
        fields: [email.node, password.node], secrets: [password.input], label: 'Sign in', busy: 'Signing in…',
        run: async () => {
          await call('POST', '/auth/password', {email: email.input.value.trim(), password: password.input.value});
          await signedIn();
        },
      }),
      methods.oidc && h('a', {className: 'secondary action', href: '/auth/login'}, 'Sign in with your provider'),
      h('p', {className: 'alternatives'},
        link(open ? 'Create an account' : 'I have a setup code', () => register()),
        link('I forgot my password', () => recover())),
    ], focus);
  }

  function register() {
    const open = methods.signup === 'open';
    const name = field('Name', 'name', {required: false, autocomplete: 'name'}, 'Optional. Shown to your teammates.');
    const email = emailField();
    const password = field('Password', 'password', {type: 'password', autocomplete: 'new-password'}, 'At least 12 characters.');
    entry = name.input;
    const code = field(open ? 'Setup code (optional)' : 'Setup code', 'code', {required: !open, autocomplete: 'off', spellcheck: false},
      open ? 'Leave it empty unless your administrator gave you one.' : 'Your administrator gives you this code.');
    render('register', [
      form({
        fields: [name.node, email.node, password.node, code.node], secrets: [password.input], label: 'Create account', busy: 'Creating…',
        run: async () => {
          const given = code.input.value.trim();
          await call('POST', '/auth/register', {
            name: name.input.value.trim(), email: email.input.value.trim(), password: password.input.value, ...(given ? {code: given} : {}),
          });
          await signedIn();
        },
      }),
      h('p', {className: 'alternatives'}, link('I already have an account', () => signIn())),
    ]);
  }

  function recover() {
    const code = field('Recovery code', 'code', {autocomplete: 'off', spellcheck: false}, 'Your administrator creates this code for you.');
    const password = field('New password', 'password', {type: 'password', autocomplete: 'new-password'}, 'At least 12 characters.');
    entry = code.input;
    render('recover', [
      form({
        fields: [code.node, password.node], secrets: [password.input], label: 'Set new password', busy: 'Saving…',
        run: async () => {
          await call('POST', '/auth/recover', {code: code.input.value.trim(), password: password.input.value});
          signIn([notice('ok', 'Your password is changed. Sign in with the new one.')]);
        },
      }),
      h('p', {className: 'alternatives'}, link('Back to sign in', () => signIn())),
    ]);
  }

  /** The provider's address is already held by another account: link it by password, or keep it separate. */
  async function choose() {
    let waiting;
    try {
      waiting = await call('GET', '/v1/auth/oidc/pending');
    } catch (error) {
      signIn([notice('error', error?.status === 404 ? 'That provider sign-in has expired. Sign in again.' : explain(error))]);
      return;
    }
    const email = emailField(waiting.email ?? '');
    const password = field('Password of that account', 'password', {type: 'password', autocomplete: 'current-password'});
    entry = password.input;
    const who = [waiting.name, waiting.email].filter(Boolean).join(' · ');
    render('choose', [
      notice('info', 'Your provider signed you in' + (who ? ' as ' + who : '') + (waiting.verified ? '' : ' (address not verified)')
        + ', but an EnvSync account already uses that address. Nothing is linked until you choose.'),
      h('h3', {}, 'Link it to the account I already have'),
      form({
        fields: [email.node, password.node], secrets: [password.input], label: 'Link and sign in', busy: 'Linking…',
        run: async () => {
          await call('POST', '/auth/oidc/link', {email: email.input.value.trim(), password: password.input.value});
          await signedIn();
        },
      }),
      h('h3', {}, 'Or keep it separate'),
      form({
        fields: [h('p', {}, 'You get a new account that only this provider signs in to.')], label: 'Continue as a separate account', busy: 'Creating…',
        run: async () => {
          await call('POST', '/auth/oidc/continue', {});
          await signedIn();
        },
      }),
    ]);
  }

  return {
    focus: () => entry?.focus(),
    /** Shows the panel. `reason` is what the provider redirect said, if anything. */
    show(reason, focus = false) {
      if (reason === 'choose') return choose();
      if (reason === 'invite_only') {
        return signIn([notice('error', 'Your provider signed you in, but this server only accepts invited people. Ask your administrator for an invitation or a setup code.')], focus);
      }
      signIn([], focus);
    },
  };
}
