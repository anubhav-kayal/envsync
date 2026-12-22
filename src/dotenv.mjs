// Writes dotenv text. Plain JavaScript with no imports, so the server and the dashboard share it.

const escapes = {'\\': '\\\\', '"': '\\"', $: '\\$', '\n': '\\n', '\r': '\\r', '\t': '\\t'};

/**
 * A value as one dotenv string that Node's own `--env-file`, `util.parseEnv`, the common dotenv loaders and `parseDotenv`
 * all read back the same. The quoting depends on what the value holds:
 * - ordinary text: double quotes, with a line break written as `\n` (every loader expands that inside double quotes);
 * - a `\`, `"` or `$` and no `'`: single quotes, raw, because no loader expands anything inside them (a line break stays raw);
 * - a `\`, `"` or `$` together with a `'`: backticks, raw, which Node and the dotenv loaders read literally;
 * - what no single form carries: a carriage return (Node drops it from raw text and does not expand `\r`), or a `'` and a
 *   backtick next to a `\`, `"` or `$`. These keep the escaped double-quoted form, which `parseDotenv` reads back
 *   exactly and Node does not, so `util.parseEnv` returns them changed.
 * @param {string} value
 */
export function quoteDotenv(value) {
  const text = String(value);
  const escaped = () => '"' + text.replace(/[\\"$\n\r\t]/g, character => escapes[character]) + '"';
  if (text.includes('\r')) return escaped();
  if (!/[\\"$]/.test(text)) return '"' + text.replace(/\n/g, '\\n') + '"';
  if (!text.includes("'")) return "'" + text + "'";
  return text.includes('`') ? escaped() : '`' + text + '`';
}

/** Whether `quoteDotenv` writes the value in a form Node's own loader reads back exactly (see the last case there). */
export const readsBackInNode = value => {
  const text = String(value);
  return !text.includes('\r') && !(/[\\"$]/.test(text) && text.includes("'") && text.includes('`'));
};

/**
 * The text of a dotenv file, one `NAME="value"` line each in the order given, ending in a newline (empty for no entries).
 * A multi-line value stays on one line, with `\n`.
 * @param {Iterable<[string, string]>} entries
 */
export function formatDotenv(entries) {
  let text = '';
  for (const [name, value] of entries) text += name + '=' + quoteDotenv(value) + '\n';
  return text;
}

const interpolation = /\$[{(A-Za-z_]/;
const unescapes = {'"': '"', '\\': '\\', $: '$', n: '\n', r: '\r', t: '\t'};
const doubleQuoted = /^"((?:[^"\\]|\\[\s\S])*)"(?:[^\S\n]*#.*)?$/;
const singleQuoted = /^'([^']*)'(?:[^\S\n]*#.*)?$/;
const backticked = /^`([^`]*)`(?:[^\S\n]*#.*)?$/;

// Returns undefined for syntax whose value would depend on the shell or loader.
function dotenvValue(raw, backticks) {
  if (raw.startsWith("'")) return singleQuoted.exec(raw)?.[1];
  if (backticks && raw.startsWith('`')) return backticked.exec(raw)?.[1];
  if (raw.startsWith('"')) {
    const quoted = doubleQuoted.exec(raw);
    if (!quoted) return;
    let supported = true;
    const value = quoted[1].replace(/\\([\s\S])|\$(?=[{(A-Za-z_])/g, (match, escaped) => {
      if (escaped !== undefined && Object.hasOwn(unescapes, escaped)) return unescapes[escaped];
      supported = false;
      return match;
    });
    return supported ? value : undefined;
  }
  const bare = /^([^"'#`]*?)(?:\s*#.*)?$/.exec(raw)?.[1];
  return bare === undefined || interpolation.test(bare) ? undefined : bare.trim();
}

/**
 * Reads dotenv text. A quoted value may run over several lines. A line whose value depends on the shell (`$NAME`, an
 * unknown escape, an unclosed quote) is reported, not guessed. With `flagHash`, an unquoted `#` that no space
 * separates from the value (`a#b`) is reported as `unquoted-hash`, because loaders differ on whether it starts a comment.
 * Findings carry line numbers and names, never values. A backtick-quoted value is read literally only with `backticks`
 * (what `quoteDotenv` writes for a few values, so the vault's own files and the dashboard import turn it on); without it
 * such a line is reported like any ambiguous one, as in a loader that does not know backticks.
 * @param {string} text
 * @param {{flagHash?: boolean, backticks?: boolean}} [options]
 * @returns {{values: Map<string, string>, findings: {rule: string, key?: string, line: number}[]}}
 */
export function parseDotenv(text, {flagHash = false, backticks = false} = {}) {
  /** @type {Map<string, string>} */
  const values = new Map();
  const findings = [];
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? '';
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const match = /^\s*(?:export\s+)?([A-Za-z_][\w.-]*)\s*=\s*([\s\S]*)$/.exec(line);
    let raw = match ? (match[2] ?? '').trimEnd() : '';
    const start = index;
    const structure = raw.startsWith('"') ? doubleQuoted : raw.startsWith("'") ? singleQuoted : backticks && raw.startsWith('`') ? backticked : undefined;
    if (match && structure && !structure.test(raw)) {
      let joined = match[2] ?? '';
      for (let next = index + 1; next < lines.length; next++) {
        joined += '\n' + lines[next];
        if (structure.test(joined.trimEnd())) {
          raw = joined.trimEnd();
          index = next;
          break;
        }
      }
    }
    const value = match ? dotenvValue(raw, backticks) : undefined;
    if (match === null || value === undefined) {
      findings.push({rule: 'unsupported-dotenv-line', ...(match && {key: match[1]}), line: start + 1});
      continue;
    }
    const key = match[1] ?? '';
    if (flagHash && !structure && /(^|\S)#/.test(raw)) findings.push({rule: 'unquoted-hash', key, line: start + 1});
    if (values.has(key)) findings.push({rule: 'duplicate-key', key, line: start + 1});
    values.set(key, value);
  }
  return {values, findings};
}
