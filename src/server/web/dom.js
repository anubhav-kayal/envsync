/**
 * Small helpers over a document that the caller passes in. Modules never read globals, so a test can
 * give them a stub document and nothing else.
 */
export function dom(document) {
  const byId = id => document.getElementById(id);

  /** An element with text only. */
  function element(tag, value) {
    const node = document.createElement(tag);
    node.textContent = value;
    return node;
  }

  /**
   * Builds an element. `props` become properties, except `on` (event handlers), `for`, and `aria-*`,
   * `data-*` and `role`, which become attributes. Children that are null, undefined or false are skipped.
   */
  function h(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null) continue;
      if (key === 'on') for (const [name, handler] of Object.entries(value)) node.addEventListener(name, handler);
      else if (key === 'for') node.htmlFor = value;
      else if (key === 'role' || key.startsWith('aria-') || key.startsWith('data-')) node.setAttribute(key, value);
      else node[key] = value;
    }
    node.append(...children.flat().filter(child => child !== null && child !== undefined && child !== false));
    return node;
  }

  function list(id, items, empty) {
    byId(id).replaceChildren(...(items.length ? items : [empty]).map(value => element('li', value)));
  }

  function message(id, text) {
    const region = byId(id);
    region.hidden = !text;
    region.textContent = text;
  }

  const marks = {error: ['✕', 'Problem'], ok: ['✓', 'Done'], info: ['◆', 'Note']};

  /** A message with a shape and a word as well as a colour. Errors interrupt a screen reader; the rest wait. */
  function notice(kind, text) {
    const [shape, word] = marks[kind];
    return h('p', {className: 'notice ' + kind, role: kind === 'error' ? 'alert' : 'status'},
      h('span', {className: 'mark', 'aria-hidden': 'true'}, shape), h('strong', {}, word + '. '), text);
  }

  return {byId, element, h, list, message, notice};
}
