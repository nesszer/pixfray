// Loot drops (chat only, version 1): the odds of one roll, the summary line and the channels that run drops.
// Pure: the roll takes its random source and the owned cosmetics as arguments; storage and chat live in room-bot.ts.
import { COSMETICS, cosmeticPrice } from "./cosmetics.ts";
import type { CosmeticKind } from "./cosmetics.ts";
import type { Env } from "./env.ts";

/** The shop prices (a tier's kinds with no price are never rolled) and the payouts for a fully owned tier. */
type LootConfig = NonNullable<Parameters<typeof cosmeticPrice>[1]> & { lootOwnedCommon: number; lootOwnedRare: number };
export type LootTier = "common" | "rare";
/** One roll: dollars, a cosmetic the fighter doesn't own yet, or (when the tier is all owned) the tier's owned payout. */
export type LootRoll =
  | { outcome: "dollars"; dollars: number }
  | { outcome: "cosmetic"; kind: CosmeticKind; id: string; tier: LootTier; price: number }
  | { outcome: "owned_all"; dollars: number; tier: LootTier };
/** One stored roll, as the summary reads it (kind and label are "" for dollars). */
export type LootRow = { login: string; outcome: string; kind: string; label: string; dollars: number };

export const COMMON_KINDS: CosmeticKind[] = ["taunt", "title", "recolor", "accessory"];
export const RARE_KINDS: CosmeticKind[] = ["trail", "effect"];
const LOGIN = /^[a-z0-9_]{1,25}$/;
const SUMMARY_MAX = 300; // the Twitch cap is 480; a summary this long still reads in one line
// Timing. A summary Twitch refuses is retried every LOOT_SUMMARY_RETRY_MS and dropped LOOT_SUMMARY_GIVE_UP_MS after the close.
// An open line older than LOOT_OPEN_STALE_MS (left by a restart) counts as cleared. A summary and an open line from one alarm
// are LOOT_LINE_GAP_MS apart (as sendChatMessages spaces the room's lines).
export const LOOT_SUMMARY_RETRY_MS = 15_000;
export const LOOT_SUMMARY_GIVE_UP_MS = 180_000;
export const LOOT_OPEN_STALE_MS = 30_000;
export const LOOT_LINE_GAP_MS = 1100;
// A manual !drop waits this long after the last window opened (automatic drops don't wait).
export const LOOT_DROP_COOLDOWN_MS = 5 * 60_000;

/** The loot channels: LOOT_CHANNELS (JSON array of logins, set from site.config.js), else none. */
export function lootChannels(env: Pick<Env, "LOOT_CHANNELS"> | undefined): string[] {
  let list: unknown;
  try {
    list = JSON.parse(env?.LOOT_CHANNELS || "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  return list
    .filter((c): c is string => typeof c === "string")
    .map((c) => c.toLowerCase())
    .filter((c) => LOGIN.test(c));
}

/** The line that opens a window (chat says it once per drop). */
export const lootOpenText = (windowSec: number): string =>
  `A loot drop appeared! Type !loot in the next ${windowSec} seconds.`;

/**
 * One roll. Odds in 10000ths: 75% $3-8, 18% $10-25, 4% $50, 2.5% a common cosmetic, 0.5% a rare one.
 * A tier pick is uniform over its items that are for sale and not owned; when none is left, it pays the tier's
 * set payout instead (lootOwnedCommon or lootOwnedRare), never a shop price. Pets and pet colors are never in a tier.
 */
export function rollLoot(
  rand: () => number,
  owned: Partial<Record<CosmeticKind, string[]>>,
  config: LootConfig,
): LootRoll {
  const n = Math.floor(rand() * 10000);
  if (n < 7500) return { outcome: "dollars", dollars: 3 + Math.floor(rand() * 6) };
  if (n < 9300) return { outcome: "dollars", dollars: 10 + Math.floor(rand() * 16) };
  if (n < 9700) return { outcome: "dollars", dollars: 50 };
  const tier: LootTier = n < 9950 ? "common" : "rare";
  const kinds = tier === "common" ? COMMON_KINDS : RARE_KINDS;
  const full: { kind: CosmeticKind; id: string; price: number }[] = [];
  for (const kind of kinds) {
    const price = cosmeticPrice(kind, config);
    if (price === null) continue;
    for (const item of COSMETICS[kind]) full.push({ kind, id: item.id, price });
  }
  const pool = full.filter((x) => !(owned[x.kind] || []).includes(x.id));
  if (pool.length) {
    const pick = pool[Math.floor(rand() * pool.length)]!; // rand() < 1, so the index is in range
    return { outcome: "cosmetic", kind: pick.kind, id: pick.id, tier, price: pick.price };
  }
  return { outcome: "owned_all", dollars: tier === "common" ? config.lootOwnedCommon : config.lootOwnedRare, tier };
}

/**
 * The line that closes a drop, or null with no rolls. Rare wins are named (up to five); the rest are grouped
 * as the dollars paid (the range of amounts) and the common cosmetics.
 */
export function lootSummary(rows: LootRow[]): string | null {
  if (!rows.length) return null;
  const rare = rows.filter((r) => r.outcome === "cosmetic" && RARE_KINDS.includes(r.kind as CosmeticKind));
  const rest = rows.filter((r) => !rare.includes(r));
  const named = rare
    .slice(0, 5)
    .map((r) => `@${r.login} got the ${r.label} ${r.kind === "trail" ? "trail" : "win effect"}!`);
  const sentences = ["Loot drop closed.", ...named];
  if (rare.length > named.length) sentences.push(`and ${rare.length - named.length} more got rare wins.`);
  const paid = rest.filter((r) => r.outcome !== "cosmetic").map((r) => r.dollars);
  const common = rest.length - paid.length;
  const grouped: string[] = [];
  if (paid.length) {
    const min = Math.min(...paid),
      max = Math.max(...paid);
    const range = min === max ? `$${min}` : `$${min}-${max}`;
    const who = named.length ? (paid.length === 1 ? "other" : "others") : paid.length === 1 ? "viewer" : "viewers";
    grouped.push(`${paid.length} ${who} got ${range}`);
  }
  if (common) grouped.push(`${common} got ${common === 1 ? "a common cosmetic" : "common cosmetics"}`);
  if (grouped.length) sentences.push(grouped.join(", and ") + ".");
  const text = sentences.join(" ");
  return text.length > SUMMARY_MAX ? text.slice(0, SUMMARY_MAX - 3) + "..." : text;
}
