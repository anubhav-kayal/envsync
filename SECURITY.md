# Security

Report security issues privately to the repository maintainers. Use GitHub's private vulnerability reporting once enabled. Avoid public issue comments containing credentials or affected private repository details.

EnvSync analyzes repository data and inventory metadata. Even without values, key names, paths, and deployment scopes can be sensitive. Review the audience before publishing reports.

Run validation that reads a dotenv file only in a trusted process. Keep fork PR jobs read-only and without provider credentials. Use an independently reviewed, pinned copy of EnvSync, and keep inventory production and deployment enforcement on trusted runners.

This alpha has no independent security review. It has no secret storage or runtime delivery service.
