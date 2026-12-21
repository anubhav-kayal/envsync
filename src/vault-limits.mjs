// The limits of the vault. One place, so the server, the CLI and the dashboard agree on what fits.

/** Environments in one project. */
export const maxEnvironments = 20;
/** Variables in one environment. */
export const maxKeys = 1000;
/** Characters in one value. */
export const maxValueLength = 32768;
/** Bytes of one environment, measured as the JSON that holds every name and value. */
export const maxEnvironmentBytes = 4 * 1024 * 1024;

/** The shape of a variable name the vault stores. Dots and hyphens are stored but not portable (see `portableName`). */
export const nameShape = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
/** Whether a stored name is an ordinary environment variable name, which contracts, scans and inventories understand. */
export const portableName = name => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name);

/** Bytes one variable adds to its environment's size: its name and value as JSON, the colon and a comma. The braces add one more byte in all. */
export const entryBytes = (name, value) => Buffer.byteLength(JSON.stringify(name)) + Buffer.byteLength(JSON.stringify(value)) + 2;

/** Bytes of an answer the CLI reads from a vault route: a whole environment at its limit, and a little over for the wrapper around it. */
export const maxResponseBytes = maxEnvironmentBytes + 64 * 1024;
/** Bytes of a dotenv file `push` reads. Quoting can write a character as two, so this is twice an environment. */
export const maxDotenvBytes = 2 * maxEnvironmentBytes;
