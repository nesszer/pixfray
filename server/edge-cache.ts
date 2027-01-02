// Public reads kept a few seconds in the colo's cache (caches.default), so a cold isolate, a burst of OBS overlays
// reconnecting, a busy /play/ page or a repeat view of a character picture answers without waking every channel's
// Durable Object (docs/CONTRACTS.md §2). Only 200 answers without Set-Cookie are stored, and the caller says whether
// the answer is the same for every viewer (store false otherwise). Without caches (unit tests, Node) every read is produced.

/** Seconds a public read stays in caches.default. */
export const EDGE_TTL = { picker: 30, catalog: 10, crown: 10, state: 2, looks: 2, image: 60 };
/** Seconds after its read began that a copy past its EDGE_TTL may still be served, while one refresh runs behind it. */
export const EDGE_STALE = { picker: 120 };
/** On every answer from caches.default (the tests and the owner can tell). */
export const EDGE_HIT_HEADER = "X-PixFray-Edge";
/** On a stored copy only, the Cache-Control the browser should get; never sent out. */
const KEPT_CACHE_CONTROL = "X-PixFray-Cache-Control";
/** On a stored copy only: when its read began (ms epoch); never sent out. */
const KEPT_STARTED = "X-PixFray-Started";
/** A fresh read may use a stored copy whose read began less than this long ago. */
const FRESH_MS = 1000;
/** Milliseconds since the copy's read began; Infinity when it carries no usable time. */
const ageOf = (copy: Response): number => {
  const age = Date.now() - Number(copy.headers.get(KEPT_STARTED) || NaN);
  return age >= 0 ? age : Infinity;
};
/** When each key's background refresh began (ms epoch), in this isolate. */
const refreshing = new Map<string, number>();
/** The runtime cuts waitUntil work off 30 s after the answer and it then never settles, so it stops holding back the next refresh. */
const REFRESH_MS = 30_000;

type Waiter = { waitUntil?(promise: Promise<unknown>): void } | undefined;
type EdgeOptions = {
  /** False: answer from the cache if it has a copy, but don't store this one (it may differ per viewer). A function is asked
   * after produce() ran, so the answer it gave can decide (a degraded one is not kept). */
  store?: boolean | (() => boolean);
  /** Rewrites a cached answer before it goes out (the state's serverNow). */
  restamp?: (cached: Response) => Promise<Response>;
  /** True: skip a cached copy older than FRESH_MS and produce the answer, then store it for the next reader (a client that knows the
   * cached one may be out of date, such as the overlay after seeing a sprite id it doesn't know). */
  fresh?: boolean;
  /** True: a cached answer goes out with the Cache-Control produce() gave it, not no-store (pictures, which browsers may keep). */
  keepCacheControl?: boolean;
  /** Seconds after its read began that a copy past ttl is still served, with one refresh behind it. 0, or no waitUntil to run
   * the refresh under: the copy is kept for ttl only and the next reader waits. */
  stale?: number;
};

// caches.default, or null where there is none (Node; the type says it always exists, the runtime check is the point)
function edgeCache(): Cache | null {
  return typeof caches === "undefined" || !caches?.default ? null : caches.default;
}

/**
 * The cached answer for `key` (a URL; only looks has a query, its normalised login list), else `produce()`, stored for `ttl` seconds when it is a 200 with
 * no Set-Cookie. The put runs under waitUntil when there is a ctx and is awaited otherwise. A cache error never fails
 * the read. With `stale` the copy is stored that long instead, and a failed refresh is logged and leaves it as it was.
 */
export async function edgeCached(
  key: string,
  ttl: number,
  waiter: Waiter,
  produce: () => Promise<Response>,
  { store = true, restamp, fresh = false, keepCacheControl = false, stale = 0 }: EdgeOptions = {},
): Promise<Response> {
  const cache = edgeCache();
  if (!cache) return produce();
  const keyRequest = new Request(key);
  // How long the colo keeps the copy. When that is past ttl, the copy's own read time decides what may be served.
  const keep = waiter?.waitUntil ? Math.max(ttl, stale) : ttl;
  // behind: a refresh nobody waits for, so its body goes only to the copy and an answer that can't be stored is a failure
  const read = async (behind = false): Promise<Response> => {
    const started = Date.now();
    const r = await produce();
    const storable = typeof store === "function" ? store() : store;
    if (!storable || r.status !== 200 || r.headers.has("Set-Cookie") || r.webSocket) {
      if (behind) throw new Error("answer not storable, status " + r.status);
      return r;
    }
    const copy = new Response(behind ? r.body : r.clone().body, r);
    const produced = r.headers.get("Cache-Control");
    if (keepCacheControl && produced) copy.headers.set(KEPT_CACHE_CONTROL, produced);
    copy.headers.set(KEPT_STARTED, String(started));
    copy.headers.set("Cache-Control", `public, max-age=${keep}`);
    const put = cache.put(keyRequest, copy).catch((e) => console.warn("edge cache put failed", e?.message));
    if (waiter?.waitUntil && !behind) waiter.waitUntil(put);
    else await put;
    return r;
  };
  const hit = await cache.match(keyRequest).catch(() => undefined);
  const age = hit ? ageOf(hit) : Infinity;
  if (hit && (fresh ? age < FRESH_MS : keep === ttl || age < keep * 1000)) {
    const now = Date.now();
    if (keep > ttl && age >= ttl * 1000 && now - (refreshing.get(key) ?? -Infinity) >= REFRESH_MS) {
      refreshing.set(key, now);
      const refresh = read(true)
        .catch((e) => console.warn("edge cache refresh failed", e?.message))
        .finally(() => {
          if (refreshing.get(key) === now) refreshing.delete(key);
        });
      waiter?.waitUntil?.(refresh);
    }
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
  return read();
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
    // The cached body is a JSON object with one numeric serverNow; replace those digits in place instead of parsing and
    // stringifying the whole snapshot (hundreds of KB on a busy channel).
    const text = await cached.text();
    const restamped = /^\s*\{/.test(text) ? text.replace(/("serverNow"\s*:\s*)\d+/, `$1${Date.now()}`) : text;
    return new Response(restamped, cached);
  } catch {
    return cached;
  }
}
