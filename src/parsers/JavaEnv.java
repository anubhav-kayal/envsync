import com.sun.source.tree.AnnotationTree;
import com.sun.source.tree.CompilationUnitTree;
import com.sun.source.tree.LiteralTree;
import com.sun.source.tree.MethodInvocationTree;
import com.sun.source.util.JavacTask;
import com.sun.source.util.SourcePositions;
import com.sun.source.util.TreeScanner;
import com.sun.source.util.Trees;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.regex.Pattern;
import javax.tools.Diagnostic;
import javax.tools.DiagnosticCollector;
import javax.tools.JavaFileObject;
import javax.tools.SimpleJavaFileObject;
import javax.tools.ToolProvider;

class JavaEnv {
    private static final Pattern KEY = Pattern.compile("[A-Za-z_][A-Za-z0-9_]*");
    private static final Pattern SPRING = Pattern.compile("\\$\\{([A-Za-z_][A-Za-z0-9_]*)(?::[^}]*)?}");
    private static final String FAILURE = "{\"reason\":\"java-syntax-or-parser-limit\"}";

    private static String scan(String source) {
        var compiler = ToolProvider.getSystemJavaCompiler();
        var diagnostics = new DiagnosticCollector<JavaFileObject>();
        var input = new SimpleJavaFileObject(URI.create("string:///Input.java"), JavaFileObject.Kind.SOURCE) {
            @Override
            public CharSequence getCharContent(boolean ignoreEncodingErrors) {
                return source;
            }
        };
        try (var manager = compiler.getStandardFileManager(diagnostics, null, StandardCharsets.UTF_8)) {
            var task = (JavacTask) compiler.getTask(null, manager, diagnostics,
                List.of("-proc:none"), null, List.of(input));
            var units = task.parse();
            if (diagnostics.getDiagnostics().stream().anyMatch(item -> item.getKind() == Diagnostic.Kind.ERROR)) {
                return FAILURE;
            }
            var references = new ArrayList<String>();
            var positions = Trees.instance(task).getSourcePositions();
            for (var unit : units) {
                collect(unit, positions, references);
            }
            return "{\"references\":[" + String.join(",", references) + "]}";
        } catch (Exception | StackOverflowError error) {
            return FAILURE;
        }
    }

    private static void collect(CompilationUnitTree unit, SourcePositions positions, List<String> references) {
        boolean importsSpring = unit.getImports().stream().anyMatch(item ->
            item.getQualifiedIdentifier().toString().equals("org.springframework.beans.factory.annotation.Value"));
        new TreeScanner<Void, Void>() {
            private void record(com.sun.source.tree.Tree node, String runtime, String key) {
                var offset = positions.getStartPosition(unit, node);
                if (offset < 0) return;
                var span = unit.getLineMap();
                references.add("{\"line\":" + span.getLineNumber(offset)
                    + ",\"column\":" + span.getColumnNumber(offset) + ",\"runtime\":\"" + runtime + "\""
                    + ",\"confidence\":\"" + (key == null ? "unresolved" : "inferred") + "\""
                    + (key == null ? "" : ",\"key\":\"" + key + "\"") + "}");
            }

            @Override
            public Void visitMethodInvocation(MethodInvocationTree node, Void unused) {
                var selector = node.getMethodSelect().toString();
                if (selector.equals("System.getenv") || selector.equals("java.lang.System.getenv")) {
                    var arguments = node.getArguments();
                    String key = null;
                    if (arguments.size() == 1 && arguments.get(0) instanceof LiteralTree literal
                        && literal.getValue() instanceof String value && KEY.matcher(value).matches()) {
                        key = value;
                    }
                    record(node, "java", key);
                }
                return super.visitMethodInvocation(node, unused);
            }

            @Override
            public Void visitAnnotation(AnnotationTree node, Void unused) {
                var name = node.getAnnotationType().toString();
                var arguments = node.getArguments();
                if ((name.equals("Value") && importsSpring || name.equals("org.springframework.beans.factory.annotation.Value"))
                    && arguments.size() == 1 && arguments.get(0) instanceof LiteralTree literal
                    && literal.getValue() instanceof String value) {
                    var match = SPRING.matcher(value);
                    if (match.matches()) record(node, "spring", match.group(1));
                }
                return super.visitAnnotation(node, unused);
            }
        }.scan(unit, null);
    }

    public static void main(String[] args) throws Exception {
        var reader = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        var results = new ArrayList<String>();
        for (String line; (line = reader.readLine()) != null;) {
            var bytes = Base64.getDecoder().decode(line);
            results.add(scan(new String(bytes, StandardCharsets.UTF_8)));
        }
        System.out.println("[" + String.join(",", results) + "]");
    }
}
