// Writes dotenv text. Plain JavaScript with no imports, so the server and the dashboard share it.

const escapes = {'\\': '\\\\', '"': '\\"', $: '\\$', '\n': '\\n', '\r': '\\r', '\t': '\\t'};

/** A value as one double-quoted dotenv string. `$` is escaped so no loader expands it, and line breaks and tabs become escapes. */
export const quoteDotenv = value => '"' + String(value).replace(/[\\"$\n\r\t]/g, character => escapes[character]) + '"';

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
