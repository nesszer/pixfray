// Per-channel overlay keys: the admin view creates one lazily; a role=overlay socket with a matching ?key is trusted for
// one of the 8 protected slots. Kept in AuthStore as overlaykey:<channelKey> (server/auth.ts accepts the ~20 year expiry).
import { record, randomToken } from "./auth.ts";
import { timingSafeEqual } from "./room-shared.ts";
import type { Env } from "./env.ts";

const OVERLAY_KEY_MS = 20 * 365 * 86400000;

/** The channel's overlay key, created on first read (the admin view). */
export async function overlayKeyFor(env: Env, channel: string): Promise<string> {
  const stored = await record<string>(env, "overlaykey:" + channel);
  if (typeof stored === "string" && stored) return stored;
  const key = randomToken();
  await record(env, "overlaykey:" + channel, key, Date.now() + OVERLAY_KEY_MS);
  return key;
}

/** The room path for a live upgrade: role=overlay only when asked, trusted=1 only when ?key matches the stored key. */
export async function livePath(env: Env, channel: string, url: URL): Promise<string> {
  if (url.searchParams.get("role") !== "overlay") return "/live";
  const key = url.searchParams.get("key") || "";
  const stored = key ? await record<string>(env, "overlaykey:" + channel) : null;
  const trusted = typeof stored === "string" && timingSafeEqual(stored, key);
  return "/live?role=overlay" + (trusted ? "&trusted=1" : "");
}
