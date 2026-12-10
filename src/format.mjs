// File names and keys come from the repository, so control and text-direction
// characters are escaped before they reach a terminal.
const unsafe = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

export function printable(value) {
  return String(value).replace(unsafe, character => '<U+' + character.codePointAt(0).toString(16).toUpperCase().padStart(4, '0') + '>');
}

function position(ref) {
  return ref.line ? ref.file + ':' + ref.line + ':' + ref.column : ref.file;
}

function cells(item) {
  const location = item.file ? position(item) : item.line && 'line ' + item.line;
  return [item.rule, item.key, item.target, item.status, item.confidence, location, item.reason,
    item.detector, item.remediation, item.occurredAt, item.changes?.join(', ')]
    .map(value => value ? printable(value) : '');
}

export function formatSection(name, items) {
  const rows = items.map(cells);
  const columns = (rows[0] ?? []).map((_, index) => index).filter(index => rows.some(row => row[index]));
  const widths = columns.map(index => rows.reduce((width, row) => Math.max(width, row[index].length), 1));
  const lines = [name + ' (' + items.length + ')'];
  for (const [number, row] of rows.entries()) {
    lines.push('  ' + columns.map((index, at) => (row[index] || '-').padEnd(widths[at])).join('  ').trimEnd());
    for (const ref of items[number].evidence ?? []) lines.push('    ' + printable(position(ref)));
  }
  return lines;
}
