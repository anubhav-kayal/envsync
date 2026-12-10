# Scanner coverage

`envsync scan` and `envsync trace KEY` run locally and report recognized references with their source locations.

| Source | Supported patterns |
| --- | --- |
| JavaScript and TypeScript | Literal `process.env` and `import.meta.env` reads, including supported destructuring |
| Python | `os.getenv`, `os.environ.get`, and `os.environ[...]`, including explicit top-level import aliases |
| Go | Literal and dynamic calls to imported `os.Getenv` and `os.LookupEnv` |
| Java and Spring | Explicit `System.getenv` calls and simple Spring `@Value` environment placeholders |
| Docker Compose | Explicit service environment bindings when the target declares a Compose file and service |
| Kubernetes | Explicit Deployment container references to Secrets and ConfigMaps |

The Python parser uses the standard library AST. Install Python 3.10 or later to enable it. On Windows, EnvSync uses the `py` launcher. Set `ENVSYNC_PYTHON` to select a trusted interpreter explicitly. An unavailable interpreter appears as a coverage gap. JavaScript and TypeScript analysis need only Node.js and Git.

Python results are inferred from syntax. The parser does not import application modules or execute repository code. It excludes environment assignments and names with ambiguous bindings and reports dynamic keys as unresolved. Python source columns are measured in UTF-8 bytes. JS and TS columns are measured in UTF-16 code units.

Review skipped files and unresolved references alongside findings. A source reference establishes where a key is read. Application execution and deployment readiness need additional evidence.

The Go scanner uses the installed Go toolchain to compile EnvSync's own standard-library parser. The input repository is sent as text and is never built. Use `ENVSYNC_GO_PARSER` to point at a prebuilt parser when toolchain startup is undesirable. The first run can take longer while Go builds its standard-library cache. Go source columns are measured in UTF-8 bytes. Cross-package bindings and runtime assignments are beyond the current scanner.

Java scanning uses a local JDK 17 or later. Set `ENVSYNC_JAVA` to select a trusted executable. The scanner parses syntax without resolving application dependencies or invoking annotation processors. Results are inferred, including the Spring placeholder namespace where property precedence may differ at runtime.

To test a new Java pattern, add a fixture with the expected key and a nearby unsupported expression.

Java scanning reads only repository text passed through the scanner protocol.

GitHub Actions workflow YAML recognizes exact `secrets`, `vars`, and `env` lookups and marks dynamic indexes unresolved. Those references are available to Trace and Graph without becoming application contract assertions. Supported workflow locations are `.github/workflows/*.yml` and `.github/workflows/*.yaml`.

Prisma schemas recognize direct `env("KEY")` assignments in datasource and generator blocks. The scanner reports these as inferred from syntax and leaves runtime version differences to Prisma.
