// One AuthStore call for a signed-in request to a channel route: the session, the owner record, the channel record and the cached moderator verdict come back together and are used for that request only (docs/CONTRACTS.md §8).
import { BUILTIN_IDS, OWNER_KEY, authStub, readRecord, record, sessionKey } from "./auth.ts";
import type { Session } from "./auth.ts";
import type { Env } from "./env.ts";
import { PLATFORM_CAPS, channelPlatform, formatChannelKey, userPlatform } from "./platforms.ts";

/** Reads one AuthStore record by key, as record(env, key) does. */
export type Reads = <T>(key: string) => Promise<T>;
export const storeReads =
  (env: Env): Reads =>
  <T>(key: string) =>
    record<T>(env, key);

/** A GET whose answer is the same for everyone while the channel is on, so nobody is looked up for it. */
export function isPublicRead(request: Request, url: URL, route: string, id: string | undefined): boolean {
  if (request.method !== "GET") return false;
  if (["state", "live", "looks", "catalog", "pets"].includes(route)) return true;
  if (route === "leaderboard") return url.searchParams.get("private") !== "1";
  return route === "shop" ? !id : route === "assets" && !!id;
}

export function signedInRecords(read: (key: string) => unknown, key: string, channel: string): Record<string, unknown> {
  if (!key.startsWith("session:")) throw new Error("Invalid key");
  // as: AuthStore holds only Session values under session: keys
  const s = read(key) as Session | null;
  const out: Record<string, unknown> = { [key]: s, [OWNER_KEY]: read(OWNER_KEY) };
  const user = s?.user,
    of = channel || (user ? formatChannelKey(userPlatform(user), user.login) : "");
  if (!of) return out;
  // as: AuthStore holds only channel records under channel: keys
  const at = (out["channel:" + of] = read("channel:" + of) as { id?: string } | null);
  if (!user?.id) return out;
  const platform = channelPlatform(of) ?? "twitch",
    same = userPlatform(user) === platform;
  // as: AuthStore holds the owner's account record under owner: keys
  const owner = out[OWNER_KEY] as { id?: string } | null;
  let verdict: unknown = null;
  if (same) verdict = out["mod:" + of + ":" + user.id] = read("mod:" + of + ":" + user.id);
  // No kept verdict: access() asks Twitch with the broadcaster's token next, unless they are the site owner or it is their own channel.
  const own = owner?.id === user.id || at?.id === user.id || (platform === "twitch" && BUILTIN_IDS[of] === user.id);
  if (verdict === null && !own && same && PLATFORM_CAPS[platform].webModCheck)
    out["broadcaster:" + of] = read("broadcaster:" + of);
  return out;
}

/** `channel` "" is the signed-in account's own channel (the bare /admin/); undefined asks for no channel. */
export async function requestReads(request: Request, env: Env, channel: string | undefined): Promise<Reads> {
  const plain = storeReads(env);
  const key = channel === undefined ? null : await sessionKey(request);
  if (!key || channel === undefined) return plain;
  // An AuthStore from before readSignedIn (a gradual rollout) rejects: read one by one. One that is down rejects those too.
  const got = await (async () => authStub(env).readSignedIn(key, channel))().catch(() => null);
  if (!got) return plain;
  return <T>(k: string) => (Object.hasOwn(got, k) ? readRecord<T>(k, async () => got[k]) : record<T>(env, k));
}
