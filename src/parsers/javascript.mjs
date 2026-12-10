import ts from 'typescript';
import {keyPattern} from '../scan.mjs';

function access(node) {
  if (ts.isPropertyAccessExpression(node)) return {base: node.expression, key: node.name.text};
  if (ts.isElementAccessExpression(node)) {
    const arg = node.argumentExpression;
    return {base: node.expression, key: ts.isStringLiteralLike(arg) ? arg.text : undefined};
  }
  return {};
}

function isProcess(node, checker) {
  return ts.isIdentifier(node) && node.text === 'process' && !checker.getSymbolAtLocation(node);
}

// Returns the runtime when the expression is the environment object or a tracked alias of it.
function envKind(node, checker, aliases) {
  if (ts.isIdentifier(node)) return aliases.get(checker.getSymbolAtLocation(node));
  const {base, key} = access(node);
  if (!base || key !== 'env') return;
  if (ts.isMetaProperty(base) && base.keywordToken === ts.SyntaxKind.ImportKeyword && base.name.text === 'meta') return 'vite';
  if (isProcess(base, checker)) return 'node';
}

// The `env` element of `const {env} = process`, in any of its renamed forms.
function processEnvElements(node, checker) {
  if (!node.initializer || !ts.isObjectBindingPattern(node.name) || !isProcess(node.initializer, checker)) return [];
  return node.name.elements.filter(element => {
    const property = element.propertyName ?? element.name;
    return !element.dotDotDotToken && (ts.isIdentifier(property) || ts.isStringLiteralLike(property)) && property.text === 'env';
  });
}

// Depth-first in source order, without recursion so deeply nested input cannot overflow.
function walk(source, visit) {
  const stack = [source];
  while (stack.length) {
    const node = stack.pop();
    visit(node);
    const children = [];
    ts.forEachChild(node, child => { children.push(child); });
    for (let index = children.length - 1; index >= 0; index--) stack.push(children[index]);
  }
}

// Only const bindings are followed, since anything else can be reassigned.
function findAliases(source, checker) {
  const aliases = new Map();
  const declarations = new Set();
  function declare(name, kind) {
    const symbol = checker.getSymbolAtLocation(name);
    if (!symbol) return;
    aliases.set(symbol, kind);
    declarations.add(name);
  }
  walk(source, node => {
    if (!ts.isVariableDeclaration(node) || !node.initializer
      || !(ts.getCombinedNodeFlags(node) & ts.NodeFlags.Const)) return;
    if (ts.isIdentifier(node.name)) {
      const kind = envKind(node.initializer, checker, aliases);
      if (kind) declare(node.name, kind);
    }
    for (const element of processEnvElements(node, checker)) {
      if (ts.isIdentifier(element.name)) declare(element.name, 'node');
    }
  });
  return {aliases, declarations};
}

// The runtime when an alias is used as a whole object, so the keys read from it are unknown.
function escapedAlias(node, checker, {aliases, declarations}) {
  if (!aliases.size || !ts.isIdentifier(node) || declarations.has(node)) return;
  const parent = node.parent;
  let symbol;
  if (ts.isShorthandPropertyAssignment(parent) && parent.name === node) {
    symbol = checker.getShorthandAssignmentValueSymbol(parent);
  } else if (ts.isExportSpecifier(parent)) {
    if (node !== (parent.propertyName ?? parent.name)) return;
    symbol = checker.getExportSpecifierLocalTargetSymbol(parent);
  } else {
    symbol = checker.getSymbolAtLocation(node);
  }
  if ((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === node) return;
  if (ts.isVariableDeclaration(parent) && parent.initializer === node) return;
  if (ts.isTypeQueryNode(parent)) return;
  return aliases.get(symbol);
}

// An in-memory program, so the checker can resolve names without touching the disk.
function createProgram(parsed) {
  return ts.createProgram([...parsed.keys()], {
    allowJs: true, noLib: true, noResolve: true, types: [],
  }, {
    getSourceFile: file => parsed.get(file),
    getDefaultLibFileName: () => '',
    writeFile() {},
    getCurrentDirectory: () => '',
    getCanonicalFileName: file => file,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
    fileExists: file => parsed.has(file),
    readFile: file => parsed.get(file)?.text,
  });
}

function fileReferences(file, source, checker) {
  const references = [];
  function record(node, key, runtime) {
    const {line, character} = source.getLineAndCharacterOfPosition(node.getStart(source));
    const literal = typeof key === 'string' && keyPattern.test(key);
    references.push({
      file, line: line + 1, column: character + 1, runtime,
      confidence: literal ? 'confirmed' : 'unresolved',
      ...(literal ? {key} : {}),
    });
  }
  function recordBindings(pattern, runtime) {
    for (const element of pattern.elements) {
      const property = element.propertyName ?? element.name;
      const literal = ts.isIdentifier(property) || ts.isStringLiteralLike(property);
      record(element, literal && !element.dotDotDotToken ? property.text : undefined, runtime);
    }
  }
  const tracked = findAliases(source, checker);
  // An alias that leaves the file through an export can be read anywhere.
  const followed = (name, declaration) => tracked.declarations.has(name)
    && !(ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Export);
  walk(source, node => {
    const {base, key} = access(node);
    const runtime = base && envKind(base, checker, tracked.aliases);
    if (runtime) record(node, key, runtime);
    const escaped = escapedAlias(node, checker, tracked);
    if (escaped) record(node, undefined, escaped);
    if (!ts.isVariableDeclaration(node) || !node.initializer) return;
    const kind = envKind(node.initializer, checker, tracked.aliases);
    if (kind && ts.isObjectBindingPattern(node.name)) recordBindings(node.name, kind);
    else if (kind && !followed(node.name, node)) record(node, undefined, kind);
    for (const element of processEnvElements(node, checker)) {
      if (ts.isObjectBindingPattern(element.name)) recordBindings(element.name, 'node');
      else if (!followed(element.name, node)) record(element, undefined, 'node');
    }
  });
  return references;
}

export function scanJavaScript(files) {
  const parsed = new Map([...files].map(([file, content]) =>
    [file, ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true)]));
  const program = createProgram(parsed);
  const checker = program.getTypeChecker();
  const references = [];
  const skipped = [];
  for (const [file, source] of parsed) {
    if (program.getSyntacticDiagnostics(source).length) skipped.push({file, reason: 'syntax-error'});
    else for (const ref of fileReferences(file, source, checker)) references.push(ref);
  }
  return {references, skipped};
}
