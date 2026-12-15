import {ApiError, api, explain} from './api.js';
import {dom} from './dom.js';
import {makeField, makeForm} from './forms.js';
import {savedTheme, themeNames, themes} from './theme.js';

/** A moment as exact text, so two people read the same time. */
export function when(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'unknown time' : date.toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
}

/** A browser's own description can be long, and only its start tells devices apart. */
const device = label => !label ? 'Unknown device' : label.length > 60 ? label.slice(0, 60) + '…' : label;

const host = issuer => {
  try {
    return new URL(issuer).host;
  } catch {
    return String(issuer);
  }
};

const linkResults = {
  done: ['ok', 'The provider sign-in is added to your account.'],
  taken: ['error', 'That provider sign-in already belongs to someone else, so nothing was changed.'],
  failed: ['error', 'The provider sign-in could not be added. Start again from this page.'],
};

/**
 * The account panel: your name and addresses, the ways you can sign in, your sessions and the colour
 * theme, in one panel with a rule between the parts. Changes to how you sign in ask for a recent sign-in,
 * and the panel asks for it in place and then repeats what you were doing.
 * `left` runs after this browser's own session ends; `changed` after the name changes; `go` sends the browser to a provider.
 */
export function createAccount({document, fetch, methods, storage, chooseTheme, left, changed, go}) {
  const ui = dom(document);
  const {byId, h, notice} = ui;
  const call = api(fetch);
  const panel = byId('account');
  const field = (...args) => makeField(ui, ...args);
  const form = options => makeForm(ui, options);

  /** Asks for the password (or a new provider sign-in) when the server wants a recent one, then runs `retry`. */
  function confirm(slot, account, retry) {
    const why = notice('info', 'Confirm it is you first. Changing how you sign in needs a sign-in within the last 10 minutes.');
    if (!account.hasPassword) {
      slot.replaceChildren(why, h('a', {className: 'secondary action', href: '/auth/login'}, 'Sign in again with your provider'));
      return;
    }
    const password = field('Your current password', 'confirm', {type: 'password', autocomplete: 'current-password'});
    slot.replaceChildren(why, form({
      fields: [password.node], secrets: [password.input], label: 'Confirm and continue', busy: 'Confirming…',
      run: async () => {
        await call('POST', '/v1/me/reauth', {password: password.input.value});
        slot.replaceChildren(notice('ok', 'Confirmed. Repeating your change.'));
        await retry();
      },
    }));
  }

  /** Runs an action that needs a recent sign-in and shows the outcome in `slot`. */
  async function act(slot, account, run) {
    slot.replaceChildren();
    try {
      await run();
    } catch (error) {
      if (error instanceof ApiError && error.code === 'recent_signin') confirm(slot, account, () => act(slot, account, run));
      else slot.replaceChildren(notice('error', explain(error)));
    }
  }

  const part = (title, id, ...children) => h('section', {className: 'part', 'aria-labelledby': id}, h('h3', {id}, title), ...children);

  function profile(account, refresh) {
    const name = field('Name', 'name', {required: false, autocomplete: 'name', maxLength: 100, value: account.name ?? ''}, 'Shown to your teammates.');
    return part('You', 'account-you',
      h('dl', {className: 'facts'},
        h('dt', {}, 'Email'),
        h('dd', {}, account.email ?? 'None', ' ', account.email && h('span', {className: 'marked badge ' + (account.emailVerified ? 'present' : 'unknown')},
          h('span', {'aria-hidden': 'true'}, account.emailVerified ? '✓ ' : '◆ '), account.emailVerified ? 'Verified' : 'Not verified')),
        h('dt', {}, 'Password sign-in address'),
        h('dd', {}, account.signInEmail ?? 'None yet')),
      form({
        fields: [name.node], label: 'Save name', busy: 'Saving…',
        run: async () => {
          await call('PATCH', '/v1/me', {name: name.input.value.trim()});
          changed();
          await refresh([notice('ok', 'Your name is saved.')]);
        },
      }));
  }

  function methodRows(account, refresh) {
    const slot = h('div', {});
    const alone = !account.hasPassword && account.identities.length < 2;
    const rows = [
      h('li', {}, h('span', {}, h('strong', {}, 'Password'), ' ',
        h('span', {className: 'marked badge ' + (account.hasPassword ? 'present' : 'unknown')},
          h('span', {'aria-hidden': 'true'}, account.hasPassword ? '✓ ' : '○ '), account.hasPassword ? 'Set' : 'Not set'))),
      ...account.identities.map(identity => h('li', {},
        h('span', {}, h('strong', {}, 'Provider'), ' ', h('code', {}, host(identity.issuer)), ' ', h('span', {className: 'hint'}, 'added ' + when(identity.createdAt))),
        alone
          ? h('span', {className: 'hint'}, 'Your only way to sign in')
          : h('button', {
            type: 'button', className: 'secondary', 'aria-label': 'Remove the provider sign-in at ' + host(identity.issuer),
            on: {click: () => act(slot, account, async () => {
              await call('DELETE', '/v1/me/identities/' + encodeURIComponent(identity.id));
              await refresh([notice('ok', 'The provider sign-in is removed.')]);
            })},
          }, 'Remove'))),
    ];
    return {slot, rows};
  }

  function passwordForm(account, refresh) {
    const slot = h('div', {});
    if (account.hasPassword) {
      const current = field('Current password', 'current', {type: 'password', autocomplete: 'current-password'});
      const next = field('New password', 'password', {type: 'password', autocomplete: 'new-password'}, 'At least 12 characters. Your other devices are signed out.');
      const node = form({
        fields: [current.node, next.node], secrets: [current.input, next.input], label: 'Change password', busy: 'Saving…',
        handle: error => {
          if (!(error instanceof ApiError) || error.code !== 'recent_signin') return false;
          confirm(slot, account, () => node.requestSubmit());
          return true;
        },
        run: async () => {
          const done = await call('PUT', '/v1/me/password', {current: current.input.value, password: next.input.value});
          await refresh([notice('ok', 'Your password is changed' + (done?.ended ? '. ' + done.ended + ' other ' + (done.ended === 1 ? 'device was' : 'devices were') + ' signed out.' : '.'))]);
        },
      });
      return {node, slot, title: 'Change password'};
    }
    if (!account.email || !account.emailVerified) {
      return {
        slot, title: 'Add a password',
        node: notice('info', account.email
          ? 'Your provider has not verified ' + account.email + ', so it cannot be your sign-in address. A password needs a verified email.'
          : 'Your account has no email address, so a password cannot be added.'),
      };
    }
    const next = field('New password', 'password', {type: 'password', autocomplete: 'new-password'}, 'At least 12 characters. Your other devices are signed out.');
    const node = form({
      fields: [h('p', {}, 'You will sign in with ', h('strong', {}, account.email), ' and this password, as well as with your provider.'), next.node],
      secrets: [next.input], label: 'Add password', busy: 'Saving…',
      handle: error => {
        if (!(error instanceof ApiError) || error.code !== 'recent_signin') return false;
        confirm(slot, account, () => node.requestSubmit());
        return true;
      },
      run: async () => {
        await call('POST', '/v1/me/password', {password: next.input.value});
        await refresh([notice('ok', 'Your password is added. Sign in with ' + account.email + ' and that password next time.')]);
      },
    });
    return {node, slot, title: 'Add a password'};
  }

  function methodsPart(account, refresh) {
    const {slot, rows} = methodRows(account, refresh);
    const password = passwordForm(account, refresh);
    const add = h('div', {});
    return part('Ways to sign in', 'account-methods',
      h('ul', {className: 'rows'}, ...rows), slot,
      h('h4', {}, password.title), password.node, password.slot,
      methods.oidc && h('div', {className: 'stack'}, h('h4', {}, 'Add a provider sign-in'),
        h('button', {
          type: 'button', className: 'secondary',
          on: {click: () => act(add, account, async () => {
            const started = await call('POST', '/v1/me/identities/link', {});
            if (typeof started?.url === 'string' && started.url.startsWith('http')) go(started.url);
          })},
        }, 'Add a provider sign-in'), add));
  }

  function sessionsPart(account, items, refresh) {
    const slot = h('div', {});
    const others = items.filter(item => !item.current).length;
    const row = item => h('li', {},
      h('span', {className: 'device'},
        item.current && h('span', {className: 'marked badge stored'}, h('span', {'aria-hidden': 'true'}, '◆ '), 'This device'),
        h('strong', {}, device(item.label)),
        h('span', {className: 'hint'}, (item.address || 'unknown address') + ' · last active ' + when(item.seenAt))),
      h('button', {
        type: 'button', className: 'secondary',
        'aria-label': (item.current ? 'Sign out this device' : 'Sign out the session last active ' + when(item.seenAt)),
        on: {click: async () => {
          slot.replaceChildren();
          try {
            await call('DELETE', '/v1/me/sessions/' + encodeURIComponent(item.id));
            if (item.current) await left();
            else await refresh([notice('ok', 'That device is signed out.')]);
          } catch (error) {
            slot.replaceChildren(notice('error', explain(error)));
          }
        }},
      }, item.current ? 'Sign out here' : 'Sign out'));
    return part('Where you are signed in', 'account-sessions',
      h('ul', {className: 'rows'}, ...items.map(row)),
      others > 0 && h('button', {
        type: 'button', className: 'secondary',
        on: {click: async () => {
          slot.replaceChildren();
          try {
            const done = await call('DELETE', '/v1/me/sessions');
            await refresh([notice('ok', done.ended + (done.ended === 1 ? ' other device is' : ' other devices are') + ' signed out.')]);
          } catch (error) {
            slot.replaceChildren(notice('error', explain(error)));
          }
        }},
      }, 'Sign out all other devices'),
      slot);
  }

  function themePart() {
    const current = savedTheme(storage);
    return h('fieldset', {className: 'part'}, h('legend', {}, 'Colour theme'),
      ...themes.map(choice => h('label', {className: 'choice'},
        h('input', {type: 'radio', name: 'theme', value: choice, checked: choice === current, on: {change: () => chooseTheme(choice)}}),
        themeNames[choice])),
      h('p', {className: 'hint'}, 'Saved in this browser only.'));
  }

  async function render(notes = [], focus = true) {
    let account;
    let items;
    try {
      [account, items] = await Promise.all([call('GET', '/v1/me'), call('GET', '/v1/me/sessions').then(result => result.items)]);
    } catch (error) {
      panel.replaceChildren(h('h2', {id: 'account-title', tabIndex: -1}, 'Your account'), notice('error', explain(error)));
      return;
    }
    const heading = h('h2', {id: 'account-title', tabIndex: -1}, 'Your account');
    panel.setAttribute('aria-labelledby', 'account-title');
    panel.replaceChildren(heading, h('p', {}, h('a', {href: '#/'}, 'Back to the report')), ...notes,
      profile(account, render), methodsPart(account, render), sessionsPart(account, items, render), themePart());
    if (focus) heading.focus();
  }

  return {
    /** Shows the panel. `result` is what a provider link attempt said (`done`, `taken` or `failed`), if anything. */
    show(result) {
      const [kind, text] = linkResults[result] ?? [];
      return render(kind ? [notice(kind, text)] : []);
    },
  };
}
