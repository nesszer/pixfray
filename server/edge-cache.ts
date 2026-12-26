// Public reads kept a few seconds in the colo's cache (caches.default), so a cold isolate, a burst of OBS overlays
// reconnecting, a busy /play/ page or a repeat view of a character picture answers without waking every channel's
// Durable Object (docs/CONTRACTS.md §2). Only 200 answers without Set-Cookie are stored, and the caller says whether
// the answer is the same for every viewer (store false otherwise). Without caches (unit tests, Node) every read is produced.

/** Seconds a public read stays in caches.default. */
export const EDGE_TTL = { picker: 30, catalog: 10, state: 2, looks: 2, image: 60 };
/** On every answer from caches.default (the tests and the owner can tell). */
export const EDGE_HIT_HEADER = "X-PixFray-Edge";
/** On a stored copy only, the Cache-Control the browser should get; never sent out. */
const KEPT_CACHE_CONTROL = "X-PixFray-Cache-Control";
/** On a stored copy only: when its read began (ms epoch); never sent out. */
const KEPT_STARTED = "X-PixFray-Started";
/** A fresh read may use a stored copy whose read began less than this long ago. */
const FRESH_MS = 1000;
// A copy with no readable time counts as old.
const justRead = (copy: Response): boolean => {
  const age = Date.now() - Number(copy.headers.get(KEPT_STARTED));
  return age >= 0 && age < FRESH_MS;
};

type Waiter = { waitUntil?(promise: Promise<unknown>): void } | undefined;
type EdgeOptions = {
  /** False: answer from the cache if it has a copy, but don't store this one (it may differ per viewer). */
  store?: boolean;
  /** Rewrites a cached answer before it goes out (the state's serverNow). */
  restamp?: (cached: Response) => Promise<Response>;
  /** True: skip a cached copy older than FRESH_MS and produce the answer, then store it for the next reader (a client that knows the
   * cached one may be out of date, such as the overlay after seeing a sprite id it doesn't know). */
  fresh?: boolean;
  /** True: a cached answer goes out with the Cache-Control produce() gave it, not no-store (pictures, which browsers may keep). */
  keepCacheControl?: boolean;
};

// caches.default, or null where there is none (Node; the type says it always exists, the runtime check is the point)
function edgeCache(): Cache | null {
  return typeof caches === "undefined" || !caches?.default ? null : caches.default;
}

/**
 * The cached answer for `key` (a URL; only looks has a query, its normalised login list), else `produce()`, stored for `ttl` seconds when it is a 200 with
 * no Set-Cookie. The put runs under waitUntil when there is a ctx and is awaited otherwise. A cache error never fails
 * the read.
 */
export async function edgeCached(
  key: string,
  ttl: number,
  waiter: Waiter,
  produce: () => Promise<Response>,
  { store = true, restamp, fresh = false, keepCacheControl = false }: EdgeOptions = {},
): Promise<Response> {
  const cache = edgeCache();
  if (!cache) return produce();
  const keyRequest = new Request(key);
  const hit = await cache.match(keyRequest).catch(() => undefined);
  if (hit && (!fresh || justRead(hit))) {
    const out = new Response(hit.body, hit);
    // what json() sends: the browser must not keep it beyond this answer; a picture keeps the Cache-Control it was made with
    const kept = hit.headers.get(KEPT_CACHE_CONTROL);
    out.headers.delete(KEPT_CACHE_CONTROL);
    out.headers.delete(KEPT_STARTED);
    out.headers.set("Cache-Control", keepCacheControl && kept ? kept : "no-store");
    // the colo's age must not count against the browser's own time
    if (keepCacheControl) out.headers.delete("Age");
    out.headers.set(EDGE_HIT_HEADER, "hit");
    return restamp ? restamp(out) : out;
  }
  const started = Date.now();
  const r = await produce();
  if (!store || r.status !== 200 || r.headers.has("Set-Cookie") || r.webSocket) return r;
  const copy = new Response(r.clone().body, r);
  const produced = r.headers.get("Cache-Control");
  if (keepCacheControl && produced) copy.headers.set(KEPT_CACHE_CONTROL, produced);
  copy.headers.set(KEPT_STARTED, String(started));
  copy.headers.set("Cache-Control", `public, max-age=${ttl}`);
  const put = cache.put(keyRequest, copy).catch((e) => console.warn("edge cache put failed", e?.message));
  if (waiter?.waitUntil) waiter.waitUntil(put);
  else await put;
  return r;
}

/**
 * A public picture (GET with an id) is kept 60 s in the colo; other methods and listings go straight to produce().
 * share false (the dev token, or a channel the site owner turned off): the answer is produced but not stored.
 */
export function pictureCached(
  a: { request: Request; url: URL; id: string; share: boolean; ctx: Waiter },
  produce: () => Promise<Response>,
): Promise<Response> {
  if (a.request.method !== "GET" || !a.id) return produce();
  return edgeCached(a.url.origin + a.url.pathname, EDGE_TTL.image, a.ctx, produce, {
    store: a.share,
    keepCacheControl: true,
  });
}

/** A cached /api/state answer with serverNow set to now, so the overlay's clock offset ignores the cache age. */
export async function restampState(cached: Response): Promise<Response> {
  try {
    // json() is typed unknown; only a JSON object with a numeric serverNow is changed
    const body = await cached.clone().json<{ serverNow?: unknown }>();
    if (!body || typeof body !== "object" || typeof body.serverNow !== "number") return cached;
    body.serverNow = Date.now();
    return new Response(JSON.stringify(body), cached);
  } catch {
    return cached;
  }
}
