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

function envKind(node, checker) {
  const {base, key} = access(node);
  if (!base || key !== 'env') return;
  if (ts.isMetaProperty(base) && base.keywordToken === ts.SyntaxKind.ImportKeyword && base.name.text === 'meta') return 'vite';
  if (ts.isIdentifier(base) && base.text === 'process' && !checker.getSymbolAtLocation(base)) return 'node';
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
    const stack = [source];
    function record(node, key, runtime) {
      const {line, character} = source.getLineAndCharacterOfPosition(node.getStart(source));
      const literal = typeof key === 'string' && keyPattern.test(key);
      references.push({
        file, line: line + 1, column: character + 1, runtime,
        confidence: literal ? 'confirmed' : 'unresolved',
        ...(literal ? {key} : {}),
      });
    }
    while (stack.length) {
      const node = stack.pop();
      const {base, key} = access(node);
      const runtime = base && envKind(base, checker);
      if (runtime) record(node, key, runtime);
      if (ts.isVariableDeclaration(node) && node.initializer) {
        const kind = envKind(node.initializer, checker);
        if (kind && ts.isObjectBindingPattern(node.name)) {
          for (const element of node.name.elements) {
            const property = element.propertyName ?? element.name;
            const literal = ts.isIdentifier(property) || ts.isStringLiteralLike(property);
            record(element, literal && !element.dotDotDotToken ? property.text : undefined, kind);
          }
        } else if (kind) {
          record(node, undefined, kind);
        }
      }
      ts.forEachChild(node, child => { stack.push(child); });
    }
  }
  for (const facts of [scanPython(python), scanGo(go), scanJava(java)]) {
    for (const ref of facts.references) references.push(ref);
    for (const skip of facts.skipped) skipped.push(skip);
  }
  references.sort((a, b) => a.file.localeCompare(b.file, 'en') || a.line - b.line || a.column - b.column);
  return {revision: tree.revision, references, skipped};
}
