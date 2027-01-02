// Per-channel overlay keys: the admin view creates one lazily for the channel's broadcaster/owner; a role=overlay
// socket with a matching ?key is trusted for one of the 8 protected slots. Kept in AuthStore as overlaykey:<channelKey>
// (server/auth.ts accepts the ~20 year expiry). A short per-isolate cache keeps anonymous live upgrades from reading
// AuthStore on every attempt (a missing key is cached briefly, a present key for longer).
import { authStub, record, randomToken } from "./auth.ts";
import { ingestSecretAction } from "./ingest.ts";
import { json } from "./http.ts";
import { timingSafeEqual } from "./room-shared.ts";
import type { Env } from "./env.ts";

const OVERLAY_KEY_MS = 20 * 365 * 86400000;
/** Keys are 32 random bytes as lowercase hex; anything else is rejected before any AuthStore read. */
const KEY_SHAPE = /^[0-9a-f]{64}$/i;
const PRESENT_MS = 5 * 60_000,
  ABSENT_MS = 30_000,
  CACHE_MAX = 1000;
type Entry = { value: string | null; at: number };
const caches = new WeakMap<object, Map<string, Entry>>();
const cacheOf = (env: Env): Map<string, Entry> => {
  const id = env.AUTH ?? env;
  let map = caches.get(id);
  if (!map) caches.set(id, (map = new Map()));
  return map;
};
function cached(env: Env, channel: string): Entry | null {
  const entry = cacheOf(env).get(channel);
  if (!entry) return null;
  const ttl = entry.value === null ? ABSENT_MS : PRESENT_MS;
  return Date.now() - entry.at < ttl ? entry : null;
}
function remember(env: Env, channel: string, value: string | null): void {
  const map = cacheOf(env);
  if (map.size >= CACHE_MAX) map.clear();
  map.set(channel, { value, at: Date.now() });
}
async function readKey(env: Env, channel: string): Promise<string | null> {
  const hit = cached(env, channel);
  if (hit) return hit.value;
  const stored = await record<string | null>(env, "overlaykey:" + channel);
  const value = typeof stored === "string" && stored ? stored : null;
  remember(env, channel, value);
  return value;
}

/** The channel's overlay key, created on first read (the admin view); reads AuthStore directly so a rotated key is
 * returned at once even by an isolate whose live cache still holds the old one. A race with another view keeps the
 * stored key. */
export async function overlayKeyFor(env: Env, channel: string): Promise<string> {
  const stored = await record<string | null>(env, "overlaykey:" + channel);
  if (typeof stored === "string" && stored) {
    remember(env, channel, stored);
    return stored;
  }
  const key = randomToken();
  const done = await authStub(env).write("overlaykey:" + channel, key, Date.now() + OVERLAY_KEY_MS, null);
  if (done.ok) {
    remember(env, channel, key);
    return key;
  }
  if (done.status === 409) {
    const again = await record<string | null>(env, "overlaykey:" + channel);
    if (typeof again === "string" && again) {
      remember(env, channel, again);
      return again;
    }
  }
  throw new Error("Auth storage unavailable");
}

/** Replaces the channel's overlay key: every old copied OBS link stops being trusted at once. */
export async function rotateOverlayKey(env: Env, channel: string): Promise<string> {
  const key = randomToken();
  await record(env, "overlaykey:" + channel, key, Date.now() + OVERLAY_KEY_MS);
  remember(env, channel, key);
  return key;
}

/** The room path for a live upgrade: role=overlay only when asked, trusted=1 only when ?key matches the stored key. */
export async function livePath(env: Env, channel: string, url: URL): Promise<string> {
  const loot = url.searchParams.get("loot") === "delta" ? "loot=delta" : ""; // this client takes new grabs only
  if (url.searchParams.get("role") !== "overlay") return "/live" + (loot && "?" + loot);
  const key = url.searchParams.get("key") || "",
    path = "/live?role=overlay" + (loot && "&" + loot);
  if (!KEY_SHAPE.test(key)) return path;
  const stored = await readKey(env, channel);
  const trusted = stored !== null && timingSafeEqual(stored, key);
  return path + (trusted ? "&trusted=1" : "");
}

/** Admin actions for the channel's overlay key (and the bridge secret beside it): broadcaster/owner gated by the Worker. */
export async function keyAdminAction(env: Env, url: URL, channel: string, action: string): Promise<Response> {
  if (action === "ingestSecret") return ingestSecretAction(env, url, channel);
  return json({ ok: true, overlayKey: await rotateOverlayKey(env, channel) });
}
