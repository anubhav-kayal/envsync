// The CLI prints these messages as written. Build them from fixed text, file paths,
// and key names only, never from file contents or configuration values.
export class EnvSyncError extends Error {}

export function parseJson(text, label) {
  try {
    return JSON.parse(text);
  } catch {
    // The native parse error quotes its input, which may hold sensitive text.
    throw new EnvSyncError(label + ' is not valid JSON.');
  }
}
