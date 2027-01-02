// Fighter page load helpers: start the signed-in reads beside the channel reads, and skip a second identical grid build.
import type { Session } from "../parse.ts";

/** Starts the signed-in reads as soon as the session answers; a signed-out visitor starts none. */
export function startSignedInLoads<P, A>(
  session: Promise<{ ok: boolean; data?: Session | null }>,
  start: () => { profile: Promise<P>; access: Promise<A> },
): Promise<{ profile: Promise<P>; access: Promise<A> } | null> {
  return session.then((r) => (r.ok && r.data?.user ? start() : null));
}

/** True when the channel catalog lists exactly the entries already drawn from the static list. */
export function sameCatalog(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && JSON.stringify(a) === JSON.stringify(b);
}

/** The channel catalog, or the static character list when the channel catalog failed or came back empty. */
export async function catalogOrStatic<T = unknown>(
  catalog: { ok: boolean; data?: unknown } | Promise<{ ok: boolean; data?: unknown }>,
  staticList: () => Promise<{ ok: boolean; data?: unknown }>,
): Promise<T[] | null> {
  const c = await catalog;
  // as T[]: callers name the catalog entry shape; both endpoints return that same list
  if (c.ok && Array.isArray(c.data) && c.data.length) return c.data as T[];
  const s = await staticList();
  // as T[]: as above
  return s.ok && Array.isArray(s.data) && s.data.length ? (s.data as T[]) : null;
}

/** Shows or hides #admin-link when the access check arrives, without holding back the page. */
export function applyAccessLater(
  access: Promise<{ ok: boolean; data?: { canManage?: boolean } | null }>,
  link: { hidden: boolean | string },
): Promise<void> {
  return access.then((a) => {
    link.hidden = !(a.ok && a.data?.canManage);
  });
}
