import {keyPattern} from '../scan.mjs';

// Keep comments and quoted strings intact so their contents are never parsed as calls.
const tokenPattern = /\/\/[^\r\n]*|"(?:[^"\\\r\n]|\\.)*"|[A-Za-z_]\w*|\S/g;

export function scanPrisma(file, source) {
  const references = [];
  const tokens = [...source.matchAll(tokenPattern)].filter(([token]) => !token.startsWith('//'));
  const lines = [0];
  for (let i = 0; i < source.length; i++) {
    if (source[i] === '\n') lines.push(i + 1);
  }
  let settings = false;
  let depth = 0;
  let line = 0;
  for (const [index, token] of tokens.entries()) {
    const [text] = token;
    if (text === '{') {
      if (depth === 0) settings = ['datasource', 'generator'].includes(tokens[index - 2]?.[0]);
      depth++;
      continue;
    }
    if (text === '}') {
      depth--;
      if (depth < 0) return {reason: 'prisma-unbalanced-block'};
      if (depth === 0) settings = false;
      continue;
    }
    if (!settings || depth !== 1 || text !== 'env' || tokens[index + 1]?.[0] !== '(') continue;
    if (tokens[index - 1]?.[0] !== '=') continue;
    while (line + 1 < lines.length && lines[line + 1] <= token.index) line++;
    const argument = tokens[index + 2]?.[0] ?? '';
    let key;
    if (argument.startsWith('"') && tokens[index + 3]?.[0] === ')') {
      try {
        const value = JSON.parse(argument);
        if (typeof value === 'string' && keyPattern.test(value)) key = value;
      } catch {
        // Prisma and JSON do not accept exactly the same escape syntax.
      }
    }
    references.push({
      file, line: line + 1, column: token.index - lines[line] + 1,
      runtime: 'prisma', confidence: key ? 'inferred' : 'unresolved',
      ...(key ? {key} : {}),
    });
  }
  if (depth !== 0) return {reason: 'prisma-unbalanced-block'};
  return {references};
}
