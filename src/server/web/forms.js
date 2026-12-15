import {explain} from './api.js';

/**
 * A form that disables its button while it waits and shows what went wrong. Typed passwords are cleared after a success, and after a failure unless `handle(error, form)` took it over (it returns true), for example to ask for a recent sign-in.
 * @param {{h: Function, notice: Function}} ui
 */
export function makeForm({h, notice}, {fields, secrets = [], label, busy, run, handle = undefined, className = 'stack'}) {
  const status = h('div', {});
  const button = h('button', {className: 'primary', type: 'submit'}, label);
  const node = h('form', {
    className,
    on: {
      async submit(event) {
        event.preventDefault();
        button.disabled = true;
        button.textContent = busy;
        status.replaceChildren();
        try {
          await run();
          // Whatever was typed is not kept once it has been used.
          for (const input of secrets) input.value = '';
        } catch (error) {
          if (!handle?.(error, node)) {
            status.replaceChildren(notice('error', explain(error)));
            for (const input of secrets) input.value = '';
          }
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
export function makeField({h}, text, name, props = {}, hint = undefined) {
  const input = h('input', {name, required: true, ...props});
  return {input, node: h('label', {}, text, input, hint && h('small', {className: 'hint'}, hint))};
}
