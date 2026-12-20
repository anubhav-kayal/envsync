import {api, explain} from './api.js';
import {dom} from './dom.js';
import {makeField, makeForm} from './forms.js';

const titles = {
  'sign-in': 'Sign in',
  register: 'Create your account',
  recover: 'Reset your password',
  choose: 'Choose how to continue',
};

/**
 * The sign-in panel of accounts mode: password sign-in, registration with a setup code, recovery with a
 * recovery code, and the choice offered when a provider's address is already in use. `signedIn` runs
 * once the server has started a session; it is given the organization joined by the way, if the sign-up used an invitation.
 * `returnTo` says which page a provider sign-in should come back to, if any. `invitation` is the code of the invitation
 * being answered, if any: the account is then made with it instead of a setup code, and `go` takes the browser to the provider.
 */
export function createSignIn({document, fetch, methods, signedIn, returnTo = () => null, invitation = () => null, go = () => {}}) {
  const ui = dom(document);
  const {byId, h, notice} = ui;
  const call = api(fetch);
  const panel = byId('sign-in');
  /** The field a person types into first, so a link to the panel can put the cursor there. */
  let entry;

  const form = options => makeForm(ui, options);
  const field = (...args) => makeField(ui, ...args);
  const emailField = (value = '') => field('Email address', 'email', {type: 'email', autocomplete: 'username', value});
  const link = (text, go) => h('button', {type: 'button', className: 'link', on: {click: go}}, text);

  function render(mode, extra = [], focus = true) {
    const heading = h('h2', {id: 'sign-in-title', tabIndex: -1}, titles[mode]);
    panel.setAttribute('aria-labelledby', 'sign-in-title');
    panel.replaceChildren(heading, ...extra.filter(Boolean));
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
      methods.oidc && (invitation()
        ? h('button', {type: 'button', className: 'secondary action', on: {async click() {
          try {
            const started = await call('POST', '/auth/oidc/start', {invitation: invitation(), ...(returnTo() ? {returnTo: returnTo()} : {})});
            if (typeof started?.url === 'string') go(started.url);
          } catch (error) {
            signIn([notice('error', explain(error))]);
          }
        }}}, 'Sign in with your provider')
        : h('a', {className: 'secondary action', href: '/auth/login' + (returnTo() ? '?return=' + encodeURIComponent(returnTo()) : '')}, 'Sign in with your provider')),
      h('p', {className: 'alternatives'},
        link(invitation() ? 'Create an account with this invitation' : open ? 'Create an account' : 'I have a setup code', () => register()),
        link('I forgot my password', () => recover())),
    ], focus);
  }

  function register() {
    const open = methods.signup === 'open';
    const name = field('Name', 'name', {required: false, autocomplete: 'name'}, 'Optional. Shown to your teammates.');
    const email = emailField();
    const password = field('Password', 'password', {type: 'password', autocomplete: 'new-password'}, 'At least 12 characters.');
    entry = name.input;
    const invited = invitation();
    const code = field(open ? 'Setup code (optional)' : 'Setup code', 'code', {required: !open, autocomplete: 'off', spellcheck: false},
      open ? 'Leave it empty unless your administrator gave you one.' : 'Your administrator gives you this code.');
    render('register', [
      form({
        fields: [name.node, email.node, password.node, ...(invited ? [] : [code.node])], secrets: [password.input], label: 'Create account', busy: 'Creating…',
        run: async () => {
          const given = code.input.value.trim();
          const made = await call('POST', '/auth/register', {
            name: name.input.value.trim(), email: email.input.value.trim(), password: password.input.value,
            ...(invited ? {invitation: invited} : given ? {code: given} : {}),
          });
          await signedIn(made?.organization);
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
    /** Empties the panel, so nothing typed into it outlives the sign-in. */
    clear() {
      entry = undefined;
      panel.replaceChildren();
    },
    /** Shows the panel. `reason` is what the provider redirect said, if anything. */
    show(reason, focus = false) {
      if (reason === 'choose') return choose();
      if (reason === 'unavailable') {
        return signIn([notice('error', 'EnvSync could not check whether you are signed in. Try again shortly.')], focus);
      }
      if (reason === 'invite_only') {
        return signIn([notice('error', 'Your provider signed you in, but this server only accepts invited people. Ask your administrator for an invitation or a setup code.')], focus);
      }
      signIn([], focus);
    },
  };
}
