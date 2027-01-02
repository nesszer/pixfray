// Loot drops (chat only, version 1): the odds of one roll, the summary line and the channels that run drops.
// Pure: the roll takes its random source and the owned cosmetics as arguments; storage and chat live in room-bot.ts.
import { COSMETIC_KINDS, COSMETICS, cosmeticPrice } from "./cosmetics.ts";
import type { CosmeticKind } from "./cosmetics.ts";
import type { Env } from "./env.ts";

/** The shop prices (a tier's kinds with no price are never rolled) and the payouts for a fully owned tier. */
type LootConfig = NonNullable<Parameters<typeof cosmeticPrice>[1]> & {
  lootOwnedCommon: number;
  lootOwnedRare: number;
  lootNothingPct: number;
};
/** loot: the loot-only items (COSMETICS entries with loot set), which the shop never sells. */
export type LootTier = "common" | "rare" | "loot";
/** One roll: nothing, dollars, a cosmetic the fighter doesn't own yet, or (when the tier is all owned) the tier's owned payout. */
export type LootRoll =
  | { outcome: "nothing" }
  | { outcome: "dollars"; dollars: number }
  | { outcome: "cosmetic"; kind: CosmeticKind; id: string; tier: LootTier; price: number }
  | { outcome: "owned_all"; dollars: number; tier: LootTier };
/** One stored roll, as the summary reads it (kind and label are "" for dollars; loot marks a loot-only item). */
export type LootRow = { login: string; outcome: string; kind: string; label: string; dollars: number; loot?: boolean };

/** loot_roll outcomes that pay nothing and stay out of the summary: each marks the one reply a viewer got. */
export const LOOT_MARKERS = ["no_fighter", "new_account", "nothing"] as const;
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

/** A channel list binding (JSON array of logins or "*" for every channel), lowercased and checked; anything else is empty. */
export function parseChannelList(raw: string | undefined): string[] {
  let list: unknown;
  try {
    list = JSON.parse(raw || "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  return list
    .filter((c): c is string => typeof c === "string")
    .map((c) => c.toLowerCase())
    .filter((c) => c === "*" || LOGIN.test(c));
}

/** A config check: a whole number in range. */
export const intIn =
  (min: number, max: number) =>
  (value: unknown): boolean =>
    typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
/** The loot config checks besides lootEveryMin and lootOverlay (server/game.ts CONFIG_CHECKS). */
export const LOOT_CONFIG_CHECKS = {
  lootWindowSec: intIn(10, 300),
  lootNothingPct: intIn(0, 100),
  lootStreamerLuck: intIn(0, 100),
  lootOwnedCommon: intIn(1, 500),
  lootOwnedRare: intIn(1, 500),
};

/** The loot channels: LOOT_CHANNELS (JSON array of logins or "*" for every channel, set from site.config.js), else none. */
export function lootChannels(env: Pick<Env, "LOOT_CHANNELS"> | undefined): string[] {
  return parseChannelList(env?.LOOT_CHANNELS);
}

/** Whether a channel runs loot drops: "*" in the list means every channel. */
export function lootRuns(env: Pick<Env, "LOOT_CHANNELS"> | undefined, channel: string): boolean {
  const list = lootChannels(env);
  return list.includes("*") || list.includes(channel);
}

/** The line that opens a window (chat says it once per drop). */
export const lootOpenText = (windowSec: number, compact = false): string =>
  compact
    ? `Loot drop! Type !loot (${windowSec} s)`
    : `A loot drop appeared! Type !loot in the next ${windowSec} seconds before it flies away.`;

// The good bands in 10000ths, after $3-8 (which takes the rest): $10-25, $50, a loot-only item, a common cosmetic, a
// rare one.
const GOOD_BANDS = [1800, 400, 100, 250, 50];

/**
 * One roll. Odds in 10000ths: lootNothingPct% nothing, then the rest is 74% $3-8, 18% $10-25, 4% $50, 1% a loot-only
 * item, 2.5% a common cosmetic, 0.5% a rare one before the nothing band (with the default 25: 25% nothing, 49% $3-8,
 * then the same good bands). luck (0 to 100, the channel's lootStreamerLuck for its broadcaster) makes each good band
 * that many percent wider, out of $3-8; the nothing band stays as set (capped so the good bands still fit). A common or
 * rare pick is uniform over the tier's items that are for sale and not owned; a loot pick over the loot-only items not
 * owned (price 0: never sold). When none is left, it pays the tier's set payout instead (lootOwnedCommon, or
 * lootOwnedRare for rare and loot), never a shop price. Pets and pet colors are never in a tier.
 */
export function rollLoot(
  rand: () => number,
  owned: Partial<Record<CosmeticKind, string[]>>,
  config: LootConfig,
  luck = 0,
): LootRoll {
  const n = Math.floor(rand() * 10000);
  const good = GOOD_BANDS.map((w) => (w * (100 + luck)) / 100);
  const goodTotal = good.reduce((a, b) => a + b, 0);
  const nothing = Math.min(Math.max(0, config.lootNothingPct) * 100, 10000 - goodTotal);
  if (n < nothing) return { outcome: "nothing" };
  const edges: number[] = [];
  let edge = 10000 - goodTotal;
  for (const w of good) edges.push((edge += w) - w); // each good band's start
  const [two = 0, fifty = 0, only = 0, common = 0, rare = 0] = edges;
  if (n < two) return { outcome: "dollars", dollars: 3 + Math.floor(rand() * 6) };
  if (n < fifty) return { outcome: "dollars", dollars: 10 + Math.floor(rand() * 16) };
  if (n < only) return { outcome: "dollars", dollars: 50 };
  const tier: LootTier = n < common ? "loot" : n < rare ? "common" : "rare";
  const full: { kind: CosmeticKind; id: string; price: number }[] = [];
  if (tier === "loot") {
    for (const kind of COSMETIC_KINDS)
      for (const item of COSMETICS[kind]) if (item.loot) full.push({ kind, id: item.id, price: 0 });
  } else
    for (const kind of tier === "common" ? COMMON_KINDS : RARE_KINDS) {
      const price = cosmeticPrice(kind, config);
      if (price === null) continue;
      for (const item of COSMETICS[kind]) if (!item.loot && !item.boss) full.push({ kind, id: item.id, price });
    }
  const pool = full.filter((x) => !(owned[x.kind] || []).includes(x.id));
  if (pool.length) {
    const pick = pool[Math.floor(rand() * pool.length)]!; // rand() < 1, so the index is in range
    return { outcome: "cosmetic", kind: pick.kind, id: pick.id, tier, price: pick.price };
  }
  return { outcome: "owned_all", dollars: tier === "common" ? config.lootOwnedCommon : config.lootOwnedRare, tier };
}

// Chat's words for each cosmetic kind; taunts and titles are lines, so they're quoted.
const KIND_WORD: Record<CosmeticKind, string> = {
  recolor: "recolor",
  petcolor: "pet color",
  accessory: "accessory",
  trail: "trail",
  effect: "win effect",
  taunt: "taunt",
  title: "title",
};

/** What a roll won, as chat reads it: "$7", "the Flames trail", or 'the loot-only "Loot Goblin" title'. */
export function lootPrize(r: Pick<LootRow, "outcome" | "kind" | "label" | "dollars" | "loot">): string {
  if (r.outcome === "nothing") return "nothing";
  if (r.outcome !== "cosmetic") return `$${r.dollars}`;
  const label = r.kind === "taunt" || r.kind === "title" ? `"${r.label}"` : r.label;
  return `the ${r.loot ? "loot-only " : ""}${label} ${KIND_WORD[r.kind as CosmeticKind] ?? r.kind}`;
}
const TIER_WORD: Record<LootTier, string> = { common: "common", rare: "rare", loot: "loot-only" };

/** The reply to a !loot that rolled; label is the cosmetic's (unused for dollars). */
export function lootClaimText(login: string, roll: LootRoll, label: string, compact = false): string {
  if (roll.outcome === "nothing")
    return compact ? `@${login} found an empty chest!` : `@${login} opened the chest and found... nothing!`;
  if (compact) {
    const won =
      roll.outcome === "cosmetic"
        ? lootPrize({ outcome: "cosmetic", kind: roll.kind, label, dollars: 0, loot: roll.tier === "loot" })
        : `$${roll.dollars}`;
    return `@${login} got ${won}!`;
  }
  if (roll.outcome === "owned_all")
    return `@${login} already owns every ${TIER_WORD[roll.tier]} cosmetic, so the loot drop paid $${roll.dollars}!`;
  const prize =
    roll.outcome === "cosmetic"
      ? lootPrize({ outcome: "cosmetic", kind: roll.kind, label, dollars: 0, loot: roll.tier === "loot" })
      : lootPrize({ outcome: "dollars", kind: "", label: "", dollars: roll.dollars });
  return `@${login} grabbed ${prize} from the loot drop!`;
}

/** The one reply a viewer gets for a !loot with no drop open, until the next drop opens (loot_closed). */
export const lootClosedText = (login: string): string =>
  `@${login}, no loot drop is open right now. Watch chat for the next one.`;

/** The one reply per drop for a Twitch account under NEW_ACCOUNT_MS old (server/game.ts). */
export const lootNewAccountText = (login: string): string =>
  `@${login}, Twitch accounts under 7 days old can't claim loot yet.`;

/**
 * The line that closes a drop: every winner by name with what they got, in roll order, then "and N more" for those past
 * SUMMARY_MAX; with no winners, that it flew away unclaimed, or empty when `empty` viewers rolled and found nothing. backInMin (when the next automatic drop is due, null when none
 * is set) ends the line.
 */
export function lootSummary(rows: LootRow[], backInMin: number | null, empty = 0): string {
  const back = backInMin ? ` Back in about ${backInMin} min.` : "";
  if (!rows.length && empty) return `The loot drop flew away. Everyone who opened the chest found nothing.${back}`;
  if (!rows.length) return `Nobody grabbed the loot drop and it flew away.${back}`;
  const max = SUMMARY_MAX - back.length;
  let text = "The loot drop flew away.";
  for (let i = 0; i < rows.length; i++) {
    const next = text + (i ? ", " : " ") + `@${rows[i]!.login} got ${lootPrize(rows[i]!)}`;
    const left = rows.length - i - 1;
    // Each name keeps room for the "and N more" of the rest, so the line can always end there.
    if ((next + (left ? `, and ${left} more.` : ".")).length > max)
      return (
        (i ? `${text}, and ${rows.length - i} more.` : `The loot drop flew away. ${rows.length} viewers got loot.`) +
        back
      );
    text = next;
  }
  return text + "." + back;
}

/** How many on-demand !drop drops a moderator may open per channel per UTC day (the broadcaster is not limited). */
export const MOD_DROPS_PER_DAY = 10;
const DAY_MS = 86400000;
/** The room's database, all the gate needs: naming ChannelRoom here pulls the whole Worker into the page tests' types. */
type SqlRoom = { ctx: { storage: { sql: SqlStorage } } };
/** Gate for a mod's !drop: "check" returns the refusal text (or "" when allowed); "count" records one opened drop. */
export function modDropGate(room: SqlRoom, now: number, mode: "check" | "count"): string {
  const day = Math.floor(now / DAY_MS);
  if (mode === "count") {
    room.ctx.storage.sql.exec(
      "INSERT INTO loot_manual (day, n) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET n = n + 1",
      day,
    );
    return "";
  }
  const row = room.ctx.storage.sql.exec<{ n: number }>("SELECT n FROM loot_manual WHERE day = ?", day).toArray()[0];
  return (row?.n ?? 0) >= MOD_DROPS_PER_DAY
    ? `Mods can open ${MOD_DROPS_PER_DAY} loot drops a day. Try again after 00:00 UTC.`
    : "";
}
