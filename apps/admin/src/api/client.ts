/** An error response from the API: `{ error, code, ... }` with its HTTP status. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    message: string,
  ) {
    super(message);
  }
}

interface HttpOptions extends RequestInit {
  /**
   * Default true: a 401 means "not logged in (any more)", so go to the login
   * page and come back here afterwards. Off for the auth calls themselves,
   * where 401 is a normal answer ("wrong password", "no session yet").
   */
  redirectOn401?: boolean;
}

/**
 * Every API call goes through here. The session cookie is sent automatically:
 * the API is on the SAME origin (Vite proxies /admin and /auth), and fetch
 * includes same-origin cookies by default. JavaScript never sees the cookie
 * itself (it's httpOnly).
 */
export async function http<T>(url: string, options: HttpOptions = {}): Promise<T> {
  return (await send(url, options)).json();
}

/** Sends the request; throws ApiError for any non-2xx answer (after the 401 redirect). */
async function send(url: string, { redirectOn401 = true, ...options }: HttpOptions = {}): Promise<Response> {
  const res = await fetch(url, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...options.headers },
  });

  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    if (res.status === 401 && redirectOn401) {
      const next = encodeURIComponent(window.location.pathname + window.location.search);
      window.location.assign(`/login?next=${next}`);
    }
    throw new ApiError(res.status, body.code, body.error ?? `Request failed: ${res.status}`);
  }

  return res;
}

/**
 * One page of a paginated list. The API sends the next page's URL in a
 * `Link: <url>; rel="next"` header (RFC 8288), and no header on the last page.
 */
export async function httpPage<T>(url: string): Promise<{ items: T[]; next?: string }> {
  const res = await send(url);
  const next = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get('Link') ?? '')?.[1];
  return { items: await res.json(), next };
}

/** Calls under /admin (campaigns). */
export function apiRequest<T>(path: string, options?: HttpOptions): Promise<T> {
  return http<T>(`/admin${path}`, options);
}
