"""Extract environment references from Python syntax without importing application code."""

import ast
from collections import Counter
import json
import re
import sys

KEY = re.compile(r"[A-Za-z_][A-Za-z0-9_]*\Z")


def bindings(tree, nodes):
    candidates = {}
    counts = Counter()
    module_nodes = {id(node) for node in tree.body}
    for node in nodes:
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            if isinstance(node, ast.ImportFrom) and any(alias.name == "*" for alias in node.names):
                return {}
            for alias in node.names:
                local = alias.asname or alias.name.split(".", 1)[0]
                counts[local] += 1
                if id(node) not in module_nodes:
                    continue
                if isinstance(node, ast.Import) and alias.name == "os":
                    candidates[local] = "os"
                if isinstance(node, ast.ImportFrom) and node.module == "os" and node.level == 0:
                    if alias.name in {"getenv", "environ"}:
                        candidates[local] = alias.name
        elif isinstance(node, ast.Name) and isinstance(node.ctx, (ast.Store, ast.Del)):
            counts[node.id] += 1
        elif isinstance(node, ast.arg):
            counts[node.arg] += 1
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            counts[node.name] += 1
        elif isinstance(node, (ast.ExceptHandler, ast.MatchAs, ast.MatchStar)) and node.name:
            counts[node.name] += 1
        elif isinstance(node, ast.MatchMapping) and node.rest:
            counts[node.rest] += 1
    return {name: kind for name, kind in candidates.items() if counts[name] == 1}


def kind(node, names):
    if isinstance(node, ast.Name):
        return names.get(node.id)
    if isinstance(node, ast.Attribute):
        if node.attr in {"environ", "getenv"} and kind(node.value, names) == "os":
            return node.attr
        if node.attr == "get" and kind(node.value, names) == "environ":
            return "getenv"
    return None


def scan_source(source):
    tree = ast.parse(source)
    nodes = list(ast.walk(tree))
    names = bindings(tree, nodes)
    references = []
    for node in nodes:
        argument = None
        if isinstance(node, ast.Call) and kind(node.func, names) == "getenv":
            argument = node.args[0] if node.args else next(
                (item.value for item in node.keywords if item.arg == "key"), None
            )
        elif (
            isinstance(node, ast.Subscript)
            and isinstance(node.ctx, ast.Load)
            and kind(node.value, names) == "environ"
        ):
            argument = node.slice
        else:
            continue
        value = argument.value if isinstance(argument, ast.Constant) else None
        literal = isinstance(value, str) and KEY.fullmatch(value)
        reference = {
            "line": node.lineno,
            "column": node.col_offset + 1,
            "runtime": "python",
            "confidence": "inferred" if literal else "unresolved",
        }
        if literal:
            reference["key"] = value
        references.append(reference)
    return references


def main():
    results = []
    for source in json.load(sys.stdin):
        try:
            results.append({"references": scan_source(source)})
        except (SyntaxError, ValueError, RecursionError, MemoryError):
            results.append({"reason": "python-syntax-or-parser-limit"})
    json.dump(results, sys.stdout)


if __name__ == "__main__":
    main()
