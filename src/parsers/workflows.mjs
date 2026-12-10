import {isAlias, isScalar, LineCounter, parseDocument, visit} from 'yaml';
import {keyPattern} from '../scan.mjs';

const expression = /\$\{\{([\s\S]*?)\}\}/g;
const context = /^(?:secrets|vars|env)\b/i;
const attribute = /^(secrets|vars|env)\s*(?:\.\s*([A-Za-z_]\w*)|\[\s*'([A-Za-z_]\w*)'\s*\])/i;

export function scanWorkflow(file, source) {
  const lines = new LineCounter();
  const document = parseDocument(source, {lineCounter: lines, prettyErrors: false, merge: false});
  if (document.errors.length || document.warnings.length) return {reason: 'workflow-yaml-error'};
  const references = [];
  let aliased = false;
  visit(document, (_key, node) => {
    if (isAlias(node)) {
      aliased = true;
      return;
    }
    if (!isScalar(node) || typeof node.value !== 'string' || !node.range) return;
    // Point to the YAML scalar. Quoted escapes and block folding can change string offsets.
    const position = lines.linePos(node.range[0]);
    for (const [, raw] of node.value.matchAll(expression)) {
      const body = raw.trim();
      if (!context.test(body)) continue;
      const match = attribute.exec(body);
      const remainder = match ? body.slice(match[0].length).trim() : body;
      const candidate = match?.[2] ?? match?.[3];
      const literal = match && !remainder && keyPattern.test(candidate ?? '');
      const role = match?.[1].toLowerCase() ?? context.exec(body)[0].toLowerCase();
      references.push({
        file, line: position.line, column: position.col,
        runtime: 'github-' + role, confidence: literal ? 'confirmed' : 'unresolved',
        ...(literal ? {key: candidate.toUpperCase()} : {}),
      });
    }
  });
  if (aliased) return {reason: 'workflow-yaml-alias'};
  return {references};
}
