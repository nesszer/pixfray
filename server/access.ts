// Who may manage a channel: the site owner, its broadcaster, or a moderator Twitch confirmed in the last minute (docs/CONTRACTS.md §8).
import { answer, isOwner, openBroadcaster, record } from "./auth.ts";
import type { Access, TwitchUser } from "./auth.ts";
import { isBroadcaster } from "./channels.ts";
import type { Env } from "./env.ts";
import { parseModerators } from "./parse.ts";
import { storeReads } from "./request-auth.ts";
import type { Reads } from "./request-auth.ts";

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
  // The broadcaster manages their own channel; the login comes from Twitch at sign-in, never from a form field.
  if (await isBroadcaster(env, user, channel, read))
    return { owner: false, broadcaster: true, moderator: false, canManage: true };
  // The Helix verdict is cached for a minute so a raid of signed-in viewers can't exhaust the broadcaster's rate limit.
  const cacheKey = "mod:" + channel + ":" + user.id,
    cached = await read<boolean | null>(cacheKey);
  if (cached !== null) return verdict(cached === true);
  const broadcaster = await openBroadcaster(env, channel, read);
  if (!broadcaster) return verdict(false, "Broadcaster must connect moderator authorization");
  const { scopes, checked } = await broadcaster.validate();
  if (checked && !scopes.includes("moderation:read")) throw new Error("Broadcaster authorization is invalid");
  const r = await broadcaster.helix(
    "/moderation/moderators?broadcaster_id=" + broadcaster.userId + "&user_id=" + encodeURIComponent(user.id),
  );
  const mods = await answer(r, parseModerators);
  if (!mods) throw new Error("Current moderator role cannot be verified");
  const moderator = mods.includes(user.id);
  // The answer is known, so it doesn't wait for the write; whoever takes it in after() reports a failed one. The next request then asks Twitch again.
  const kept = record(env, cacheKey, moderator, Date.now() + 60000);
  if (after) after(kept);
  else await kept;
  return verdict(moderator);
}
