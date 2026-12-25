// One AuthStore call for a signed-in request to a channel route: the session, the owner record, the channel record and the cached moderator verdict come back together and are used for that request only (docs/CONTRACTS.md §8).
import { OWNER_KEY, authStub, readRecord, record, sessionKey } from "./auth.ts";
import type { Session } from "./auth.ts";
import type { Env } from "./env.ts";

/** Reads one AuthStore record by key, as record(env, key) does. */
export type Reads = <T>(key: string) => Promise<T>;
export const storeReads =
  (env: Env): Reads =>
  <T>(key: string) =>
    record<T>(env, key);

export function signedInRecords(read: (key: string) => unknown, key: string, channel: string): Record<string, unknown> {
  if (!key.startsWith("session:")) throw new Error("Invalid key");
  // as: AuthStore holds only Session values under session: keys
  const s = read(key) as Session | null;
  const keys = [OWNER_KEY, "channel:" + channel];
  if (s?.user?.id) keys.push("mod:" + channel + ":" + s.user.id);
  const out: Record<string, unknown> = { [key]: s };
  for (const k of keys) out[k] = read(k);
  return out;
}

export async function requestReads(request: Request, env: Env, channel: string | undefined): Promise<Reads> {
  const plain = storeReads(env);
  const key = channel ? await sessionKey(request) : null;
  if (!key || !channel) return plain;
  // An AuthStore from before readSignedIn (a gradual rollout) rejects: read one by one. One that is down rejects those too.
  const got = await (async () => authStub(env).readSignedIn(key, channel))().catch(() => null);
  if (!got) return plain;
  return <T>(k: string) => (Object.hasOwn(got, k) ? readRecord<T>(k, async () => got[k]) : record<T>(env, k));
}
