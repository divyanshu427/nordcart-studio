/**
 * Only same-app paths: never redirect to another site after login ("open redirect").
 * Don't pattern-match strings: browsers read "/\evil.com" as "//evil.com". Resolve it
 * the way the browser will and keep it only if it is still on our own origin.
 */
export function safeNext(next: string | null, origin = window.location.origin): string {
  if (!next) return '/';
  try {
    const url = new URL(next, origin);
    return url.origin === origin ? url.pathname + url.search + url.hash : '/';
  } catch {
    return '/';
  }
}
