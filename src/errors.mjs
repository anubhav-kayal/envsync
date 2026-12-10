// The CLI prints these messages as written. Build them from fixed text, file paths,
// and key names only, never from file contents or configuration values.
export class EnvSyncError extends Error {}

// Replaces a native error, whose text may quote sensitive input, with a printable one.
export function attempt(action, message) {
  try {
    return action();
  } catch {
    throw new EnvSyncError(message);
  }
}

export function parseJson(text, label) {
  return attempt(() => JSON.parse(text), label + ' is not valid JSON.');
}
