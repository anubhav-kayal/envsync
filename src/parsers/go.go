// Extract configuration references from Go syntax without building the input repository.
package main

import (
	"encoding/json"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"regexp"
	"strconv"
)

var keyPattern = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)

type reference struct {
	Key        string `json:"key,omitempty"`
	Line       int    `json:"line"`
	Column     int    `json:"column"`
	Runtime    string `json:"runtime"`
	Confidence string `json:"confidence"`
}

type result struct {
	References []reference `json:"references"`
	Reason     string      `json:"reason,omitempty"`
}

func scan(source string) result {
	files := token.NewFileSet()
	file, err := parser.ParseFile(files, "source.go", source, 0)
	if err != nil {
		return result{Reason: "go-syntax-error"}
	}
	imports := make(map[string]bool)
	for _, item := range file.Imports {
		if item.Path.Value != `"os"` && item.Path.Value != "`os`" {
			continue
		}
		name := "os"
		if item.Name != nil {
			name = item.Name.Name
		}
		if name != "_" && name != "." {
			imports[name] = true
		}
	}

	found := make([]reference, 0)
	ast.Inspect(file, func(node ast.Node) bool {
		call, ok := node.(*ast.CallExpr)
		if !ok {
			return true
		}
		selector, ok := call.Fun.(*ast.SelectorExpr)
		if !ok || (selector.Sel.Name != "Getenv" && selector.Sel.Name != "LookupEnv") {
			return true
		}
		packageName, ok := selector.X.(*ast.Ident)
		if !ok || packageName.Obj != nil || !imports[packageName.Name] {
			return true
		}
		position := files.PositionFor(call.Pos(), false)
		match := reference{Line: position.Line, Column: position.Column, Runtime: "go", Confidence: "unresolved"}
		if len(call.Args) == 1 {
			if literal, ok := call.Args[0].(*ast.BasicLit); ok && literal.Kind == token.STRING {
				key, err := strconv.Unquote(literal.Value)
				if err == nil && keyPattern.MatchString(key) {
					match.Key = key
					match.Confidence = "inferred"
				}
			}
		}
		found = append(found, match)
		return true
	})
	return result{References: found}
}

func main() {
	var sources []string
	if err := json.NewDecoder(os.Stdin).Decode(&sources); err != nil {
		os.Exit(2)
	}
	results := make([]result, 0, len(sources))
	for _, source := range sources {
		results = append(results, scan(source))
	}
	if err := json.NewEncoder(os.Stdout).Encode(results); err != nil {
		os.Exit(2)
	}
}
