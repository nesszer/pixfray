// Who may manage a channel: the site owner, its broadcaster, or a moderator Twitch confirmed in the last minute (docs/CONTRACTS.md §8).
import { answer, isOwner, openBroadcaster, record } from "./auth.ts";
import type { Access, TwitchUser } from "./auth.ts";
import { isBroadcaster } from "./channels.ts";
import type { Env } from "./env.ts";
import { parseModerators } from "./parse.ts";
import { storeReads } from "./request-auth.ts";
import type { Reads } from "./request-auth.ts";
import { resetWaitMs } from "./twitch-limit.ts";
import { PLATFORM_CAPS, channelPlatform, userPlatform } from "./platforms.ts";

// After Twitch answers 429 to a channel's moderator lookup, this isolate asks no more for that channel until the reset (at most 60 s; 5 s with no header).
const modLookupBlockedUntil = new Map<string, number>();
const MOD_BLOCK_MAX_MS = 60000,
  MOD_BLOCK_NO_HEADER_MS = 5000;
// One moderator lookup at a time per channel and user: concurrent requests share the Helix call and its verdict.
const modLookups = new Map<string, Promise<Access>>();

const verdict = (moderator: boolean, reason = moderator ? "" : "Current Twitch moderator role required"): Access => ({
  owner: false,
  moderator,
  canManage: moderator,
  reason,
});
export async function access(
  env: Env,
  user: TwitchUser | null | undefined,
  channel: string,
  read: Reads = storeReads(env),
  after?: (promise: Promise<unknown>) => void,
): Promise<Access> {
  const owner = await isOwner(env, user, read);
  if (owner) return { owner: true, moderator: false, canManage: true };
  if (!user) return { owner: false, moderator: false, canManage: false, reason: "Sign in with Twitch" };
  const platform = channelPlatform(channel) ?? "twitch";
  // A session from another platform never manages this channel, even with the same login.
  if (userPlatform(user) !== platform) return verdict(false, "This account cannot manage this channel");
  // The broadcaster manages their own channel; the login comes from the platform at sign-in, never from a form field.
  if (await isBroadcaster(env, user, channel, read))
    return { owner: false, broadcaster: true, moderator: false, canManage: true };
  if (!PLATFORM_CAPS[platform].webModCheck)
    return verdict(false, "Only the broadcaster can open mod controls on this platform");
  // The Helix verdict is cached for a minute so a raid of signed-in viewers can't exhaust the broadcaster's rate limit.
  const cacheKey = "mod:" + channel + ":" + user.id,
    cached = await read<boolean | null>(cacheKey);
  if (cached !== null) return verdict(cached === true);
  if ((modLookupBlockedUntil.get(channel) ?? 0) > Date.now())
    throw new Error("Current moderator role cannot be verified");
  const lookup = async (): Promise<Access> => {
    const broadcaster = await openBroadcaster(env, channel, read);
    if (!broadcaster) return verdict(false, "Broadcaster must connect moderator authorization");
    const helixPath =
      "/moderation/moderators?broadcaster_id=" + broadcaster.userId + "&user_id=" + encodeURIComponent(user.id);
    let r: Response;
    let validation: { scopes: string[]; checked: boolean };
    // The minute starts when Twitch is asked: a slow answer is kept for less time, and one older than a minute is used once, not kept.
    let asked: number;
    // The hourly token check runs beside the mod lookup when the stored scopes say it can only succeed; without that
    // scope the check runs first because it decides whether the lookup may run at all.
    if (broadcaster.scopes().includes("moderation:read")) {
      const check = broadcaster.validate();
      asked = Date.now();
      [r, validation] = await Promise.all([broadcaster.helix(helixPath), check]);
    } else {
      validation = await broadcaster.validate();
      asked = Date.now();
      r = await broadcaster.helix(helixPath);
    }
    if (validation.checked && !validation.scopes.includes("moderation:read"))
      throw new Error("Broadcaster authorization is invalid");
    if (r.status === 429) {
      const wait = resetWaitMs(r.headers.get("Ratelimit-Reset")) ?? MOD_BLOCK_NO_HEADER_MS;
      modLookupBlockedUntil.set(channel, Date.now() + Math.min(wait, MOD_BLOCK_MAX_MS));
    }
    const mods = await answer(r, parseModerators);
    if (!mods) throw new Error("Current moderator role cannot be verified");
    const moderator = mods.includes(user.id);
    const expires = asked + 60000;
    if (Date.now() < expires) {
      // The answer is known, so it doesn't wait for the write; whoever takes it in after() reports a failed one. The next request then asks Twitch again.
      const kept = record(env, cacheKey, moderator, expires);
      if (after) after(kept);
      else await kept;
    }
    return verdict(moderator);
  };
  let running = modLookups.get(cacheKey);
  if (!running) {
    running = lookup().finally(() => {
      if (modLookups.get(cacheKey) === running) modLookups.delete(cacheKey);
    });
    modLookups.set(cacheKey, running);
  }
  return await running;
}
