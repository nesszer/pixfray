// Config keys a channel moderator may not change: dollar/point payouts, prices and loot timing let a mod mint or drain
// the channel economy, so only the channel's broadcaster or the site owner may edit them.
import { isObject } from "./parse.ts";

export const BROADCASTER_CONFIG_KEYS: readonly string[] = [
  "initialElo",
  "eloK",
  "pairRankedPerStream",
  "checkinPoints",
  "streakBonus",
  "winDollars",
  "lossDollars",
  "giveEnabled",
  "giveMinDuels",
  "lootEveryMin",
  "lootWindowSec",
  "lootNothingPct",
  "lootStreamerLuck",
  "lootOwnedCommon",
  "lootOwnedRare",
  "bossWinDollars",
  "bossLossDollars",
  "petPriceCommon",
  "petPriceUncommon",
  "petPriceRare",
  "petPriceEpic",
  "petPriceLegendary",
  "hatPricePerWin",
  "recolorPrice",
  "petColorPrice",
  "accessoryPrice",
  "trailPrice",
  "effectPrice",
  "tauntPrice",
  "titlePrice",
  "buildSlotPrice",
  "buildSlotPriceMore",
  "petSlotPrice",
  "petSlotPriceMore",
];
const RESTRICTED = new Set(BROADCASTER_CONFIG_KEYS);
/** The restricted keys present in a config payload ({patch} or {config} or the fields themselves). */
export function restrictedConfigKeys(payload: unknown): string[] {
  if (!isObject(payload)) return [];
  const patch = isObject(payload.patch) ? payload.patch : isObject(payload.config) ? payload.config : payload;
  return Object.keys(patch).filter((key) => RESTRICTED.has(key));
}
