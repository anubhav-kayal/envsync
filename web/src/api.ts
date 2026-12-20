/** A refused request: the status, the machine code the server gave, its title and any wait it asked for. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  readonly retry: number;
  constructor(status: number, code: string | undefined, title: string, retry = 0) {
    super(title);
    this.status = status;
    this.code = code;
    this.retry = retry;
  }
}

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
/** `headers` replace or add to the JSON defaults, for a route that wants a precondition or another media type. */
export type Call = <T = unknown>(method: string, path: string, body?: unknown, headers?: Record<string, string>) => Promise<T>;

/** Calls the server's JSON routes with the session cookie. Failures throw an ApiError. */
export function createCall(fetch: Fetch): Call {
  return async function call<T>(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
    let response: Response;
    try {
      response = await fetch(path, {
        method, cache: 'no-store', credentials: 'same-origin',
        ...(body === undefined ? {} : {headers: {'content-type': 'application/json', ...headers}, body: JSON.stringify(body)}),
        ...(body === undefined && headers ? {headers} : {}),
      });
    } catch {
      throw new ApiError(0, 'network', 'The server could not be reached. Check your connection and try again.');
    }
    let data: unknown = null;
    try {
      data = await response.json();
    } catch {
      // Some answers have no body.
    }
    if (response.ok) return data as T;
    const problem = (data ?? {}) as {code?: string; title?: string};
    throw new ApiError(response.status, problem.code, problem.title ?? 'The server could not complete this request.',
      Number(response.headers.get('retry-after')) || 0);
  };
}

/** The sentence to show for a failure. A wait the server asked for is said in seconds. */
export function explain(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Something went wrong. Try again.';
  const text = error.message.replace(/\.?$/, '.');
  return error.status === 429 && error.retry ? text + ' Try again in ' + error.retry + ' seconds.' : text;
}

/** A moment as exact text, so two people read the same time. */
export function when(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'unknown time' : date.toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
}

/** The words for a role, as the old dashboard said them. */
const roleNames: Record<string, string> = {owner: 'Owner', administrator: 'Administrator', member: 'Member', maintainer: 'Maintainer', consumer: 'Consumer', viewer: 'Viewer'};
export const roleName = (role: string): string => roleNames[role] ?? role;
