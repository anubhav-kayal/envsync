import {EnvSyncError} from './errors.mjs';
import ts from 'typescript';
import {readGitBlobs} from './git-blobs.mjs';
import {scanPrisma} from './parsers/prisma.mjs';
import {scanWorkflow} from './parsers/workflows.mjs';
import {scanJava} from './parsers/java.mjs';
import {scanGo} from './parsers/go.mjs';
import {scanPython} from './parsers/python.mjs';
import { execFileSync } from 'node:child_process';
import { lstatSync, realpathSync, readFileSync } from 'node:fs';
import path from 'node:path';

const MAX_FILE = 1024 * 1024;
const MAX_SCAN = 32 * MAX_FILE;
export const keyPattern = /^[A-Za-z_][A-Za-z0-9_]*$/;
const workflowPattern = /^\.github\/workflows\/[^/]+\.ya?ml$/;
const sourcePattern = /\.(?:[cm]?[jt]sx?|py|go|java|prisma)$/;
const ignored = /(^|\/)(node_modules|vendor|dist|build|coverage|\.next|\.git)(\/|$)/;

function git(args, maxBuffer = MAX_FILE * 4) {
  return execFileSync('git', args, {
    maxBuffer, timeout: 15000, stdio: ['ignore', 'pipe', 'ignore'],
  }).toString('utf8');
}

function unavailable(file) {
  return new EnvSyncError('Repository file ' + JSON.stringify(file) + ' is missing, oversized, or not a regular file.');
}

export function checkout(ref) {
  let root;
  try {
    root = realpathSync(git(['rev-parse', '--show-toplevel']).trim());
  } catch {
    throw new EnvSyncError('Run from the Git repository root.');
  }
  if (root !== realpathSync('.')) throw new EnvSyncError('Run from the Git repository root.');
  let revision = null;
  if (ref) {
    try {
      revision = git(['rev-parse', '--verify', '--end-of-options', ref + '^{commit}']).trim();
    } catch {
      throw new EnvSyncError('Unknown Git revision ' + JSON.stringify(ref) + '. Fetch the commit and check the ref.');
    }
  }
  const files = new Set();
  const blobs = new Map();
  const cache = new Map();
  if (revision) {
    for (const entry of git(['ls-tree', '-rlz', revision]).split('\0').filter(Boolean)) {
      const tab = entry.indexOf('\t');
      const [mode, type, object, size] = entry.slice(0, tab).trim().split(/\s+/);
      const file = entry.slice(tab + 1);
      if (type === 'blob' && /^100(644|755)$/.test(mode)) blobs.set(file, {id: object, size: Number(size)});
      files.add(file);
    }
  } else {
    for (const file of git(['ls-files', '-z', '--cached', '--others', '--exclude-standard']).split('\0').filter(Boolean)) files.add(file);
  }

  function read(file) {
    if (typeof file !== 'string' || file.includes('\\') || file.split('/').some(part => !part || part === '..' || part === '.')) {
      throw new EnvSyncError('Invalid repository path.');
    }
    if (revision) {
      const blob = blobs.get(file);
      if (!blob || blob.size > MAX_FILE) throw unavailable(file);
      return cache.get(blob.id) ?? git(['cat-file', 'blob', blob.id], MAX_FILE + 1);
    }
    let info;
    try {
      info = lstatSync(file);
    } catch {
      throw unavailable(file);
    }
    if (!info.isFile() || info.size > MAX_FILE || realpathSync(file) !== path.join(root, file)) {
      throw unavailable(file);
    }
    return readFileSync(file, 'utf8');
  }
  function prefetch(names) {
    if (!revision) return;
    const batch = [];
    let size = 0;
    for (const file of names.slice(0, 10000)) {
      const blob = blobs.get(file);
      if (!blob || blob.size > MAX_FILE || cache.has(blob.id)) continue;
      size += blob.size;
      if (size > MAX_SCAN) break;
      batch.push(blob);
    }
    for (const [id, contents] of readGitBlobs(batch)) cache.set(id, contents);
  }

  return {files: [...files].sort(), read, revision, prefetch};
}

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

export function scan(tree) {
  const references = [];
  const skipped = [];
  const parsed = new Map();
  const python = new Map();
  const go = new Map();
  const java = new Map();
  let collected = 0;
  let bytes = 0;
  const candidates = tree.files.filter(file => (sourcePattern.test(file) || workflowPattern.test(file)) && !ignored.test(file));
  try {
    tree.prefetch?.(candidates);
  } catch {
    // Fall back to per-file reads when Git cannot service a batch.
  }
  for (const file of candidates) {
    const workflow = workflowPattern.test(file);
    try {
      if (collected >= 10000 || bytes >= MAX_SCAN) throw new Error();
      collected++;
      const content = tree.read(file);
      bytes += Buffer.byteLength(content);
      if (bytes > MAX_SCAN || content.includes('\0')) throw new Error();
      const prisma = file.endsWith('.prisma');
      if (workflow || prisma) {
        const facts = workflow ? scanWorkflow(file, content) : scanPrisma(file, content);
        if (facts.reason) skipped.push({file, reason: facts.reason});
        else for (const ref of facts.references) references.push(ref);
      } else if (file.endsWith('.py')) python.set(file, content);
      else if (file.endsWith('.go')) go.set(file, content);
      else if (file.endsWith('.java')) java.set(file, content);
      else parsed.set(file, ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true));
    } catch {
      skipped.push({file, reason: 'unavailable-or-input-limit'});
    }
  }
  const program = ts.createProgram([...parsed.keys()], {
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
  const checker = program.getTypeChecker();
  for (const [file, source] of parsed) {
    if (program.getSyntacticDiagnostics(source).length) {
      skipped.push({file, reason: 'syntax-error'});
      continue;
    }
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
  }
  for (const facts of [scanPython(python), scanGo(go), scanJava(java)]) {
    for (const ref of facts.references) references.push(ref);
    for (const skip of facts.skipped) skipped.push(skip);
  }
  references.sort((a, b) => a.file.localeCompare(b.file, 'en') || a.line - b.line || a.column - b.column);
  return {revision: tree.revision, references, skipped};
}
