// A viewer's saved fighter look on their other channels (GET /api/profile/:channel/others).
// AuthStore `fighters:<userId>` lists the channels a viewer saved one on, newest first, so a channel where they have
// none yet can offer the look they use elsewhere. The index is rewritten on every save, so its expiry moves with it.
import { CHANNELS, record } from "./auth.ts";
import { channelState, channelsGeneration, isOn } from "./channels.ts";
import { channelPlatform, isValidChannelKey, userPlatform } from "./platforms.ts";
import type { Env } from "./env.ts";
import type { TwitchUser } from "./auth.ts";

export const FIGHTER_INDEX_MAX = 8,
  FIGHTER_INDEX_MS = 90 * 86400000;
const OTHERS_MAX = 5;
/** A saved profile row as the room answers it (only the fields read here). */
type SavedLook = { avatar?: unknown; color?: unknown; defaultAbility?: unknown; lastSeen?: unknown } | null;
export type Fighter = {
  channel: string;
  avatar: string;
  color: unknown;
  defaultAbility: unknown;
  lastSeen: number;
};

export const fighterIndex = async (env: Env, userId: string) =>
  (await record<{ channels?: string[] } | null>(env, "fighters:" + userId))?.channels || [];

// The offer is cosmetic and changes only when the viewer saves a fighter, so one lookup per viewer a minute is enough:
// repeated GETs from the same account are answered from this isolate's copy without asking any room or AuthStore.
const OTHERS_TTL_MS = 60_000,
  OTHERS_CACHE_MAX = 2000;
const othersCache = new Map<string, { at: number; gen: number; fighters: Fighter[] }>();
/** Drops a viewer's cached look after a profile save, so the next request sees the new fighter. */
export function forgetOthers(userId: string): void {
  othersCache.delete(userId);
}

/** The viewer's base look (character, color, ability) on their other channels, newest save first. The built-in channels
 * are always checked, since fighters saved before the index existed aren't in it. Gear stays per channel. */
export async function fightersElsewhere(
  env: Env,
  user: TwitchUser,
  channel: string,
  fetchProfile: (channel: string, userId: string) => Promise<Response>,
): Promise<Fighter[]> {
  const cached = othersCache.get(user.id);
  if (cached && cached.gen === channelsGeneration() && Date.now() - cached.at < OTHERS_TTL_MS)
    return cached.fighters.filter((f) => f.channel !== channel).slice(0, OTHERS_MAX);
  const indexed = await fighterIndex(env, user.id);
  // One extra candidate: the channel being asked about may be among the viewer's own channels and is left out below.
  const candidates = [...new Set([...indexed, ...CHANNELS])]
    .filter((c) => isValidChannelKey(c) && channelPlatform(c) === userPlatform(user))
    .slice(0, OTHERS_MAX + 1);
  const found = await Promise.all(
    candidates.map(async (c) => {
      try {
        const st = await channelState(env, c);
        if (!isOn(st) && st !== "paused") return null;
        const r = await fetchProfile(c, user.id);
        if (!r.ok) return null;
        const p = await r.json<SavedLook>();
        if (!p || typeof p.avatar !== "string") return null;
        return {
          channel: c,
          avatar: p.avatar,
          color: p.color,
          defaultAbility: p.defaultAbility,
          lastSeen: Number(p.lastSeen) || 0,
        };
      } catch {
        return null;
      }
    }),
  );
  // filter(Boolean) drops the nulls
  const fighters = (found.filter(Boolean) as Fighter[]).sort((a, b) => b.lastSeen - a.lastSeen);
  if (othersCache.size >= OTHERS_CACHE_MAX) othersCache.clear();
  othersCache.set(user.id, { at: Date.now(), gen: channelsGeneration(), fighters });
  return fighters.filter((f) => f.channel !== channel).slice(0, OTHERS_MAX);
}
