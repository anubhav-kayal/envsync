/** A refused request: the status, the machine code the server gave, its title and any wait it asked for. */
export class ApiError extends Error {
  constructor(status, code, title, retry = 0) {
    super(title);
    this.status = status;
    this.code = code;
    this.retry = retry;
  }
}

/** Calls the server's JSON routes with the session cookie. Failures throw an ApiError. */
export function api(fetch) {
  return async function call(method, path, body) {
    let response;
    try {
      response = await fetch(path, {
        method, cache: 'no-store', credentials: 'same-origin',
        ...(body === undefined ? {} : {headers: {'content-type': 'application/json'}, body: JSON.stringify(body)}),
      });
    } catch {
      throw new ApiError(0, 'network', 'The server could not be reached. Check your connection and try again.');
    }
    let data = null;
    try {
      data = await response.json();
    } catch {
      // Some answers have no body.
    }
    if (response.ok) return data;
    throw new ApiError(response.status, data?.code, data?.title ?? 'The server could not complete this request.',
      Number(response.headers.get('retry-after')) || 0);
  };
}

/** The sentence to show for a failure. A wait the server asked for is said in seconds. */
export function explain(error) {
  if (!(error instanceof ApiError)) return 'Something went wrong. Try again.';
  const text = error.message.replace(/\.?$/, '.');
  return error.status === 429 && error.retry ? text + ' Try again in ' + error.retry + ' seconds.' : text;
}
