// Chat boss (version 1): the catalog bosses, the health and damage rolls, the exact chat lines and the channels
// that run bosses. Pure: the roll takes its random source; storage and chat live in room-boss.ts.
import { BOSS_SOUND_IDS, isBossSoundStyle } from "../types/boss-sounds.ts";
import { intIn, lootRuns, parseChannelList } from "./loot.ts";
import type { Env } from "./env.ts";

/** The bosses from public/assets/characters.json: id and the label chat and the overlay show. Viewers can also pick the
 * first six as fighters; the rest are marked `boss: true` there, so only a boss fight shows them. */
export const BOSSES: readonly (readonly [string, string])[] = [
  ["golem", "Golem"],
  ["frost-dragon", "Frost Dragon"],
  ["ancient-treant", "Ancient Treant"],
  ["shuten-oni", "Shuten Oni"],
  ["eight-head-serpent", "Eight Head Serpent"],
  ["bronze-giant", "Bronze Giant"],
  ["lava-colossus", "Lava Colossus"],
  ["thunder-titan", "Thunder Titan"],
  ["void-devourer", "Void Devourer"],
  ["seraph", "Seraph"],
  ["skeleton-lord", "Skeleton Lord"],
  ["stone-golem", "Stone Golem"],
  ["gashadokuro", "Gashadokuro"],
  ["fallen-immortal", "Fallen Immortal"],
  ["jiaolong", "Jiaolong"],
  ["nine-tail-spirit", "Nine Tail Spirit"],
  ["jade-golem", "Jade Golem"],
  ["jade-treant", "Jade Treant"],
];

// One !hit joins the fight; from then on the fighter attacks by itself every round until the boss falls or leaves.
export const BOSS_ROUND_MS = 4000;
// The boss strikes back every 2nd round, every round under 30% health. A struck fighter is down for this long, so it
// misses the next round and is back for the one after.
export const BOSS_DOWN_MS = 7500;
export const BOSS_RAGE_SHARE = 0.3;
export const BOSS_DMG_MIN = 10;
export const BOSS_DMG_MAX = 30;
export const BOSS_HP_PER_HITTER = 220; // per 90 s of fight
export const BOSS_MIN_HITTERS = 2;
export const BOSS_MAX_HITTERS = 100;
export const BOSS_MAX_PER_DAY = 5;
export const BOSS_TITLE_ID = "slayer";
export const BOSS_TITLE_LABEL = "Boss Slayer";
export const BOSS_PAID_CAP = 100;
// Automatic bosses (config bossAuto): a random wait between two, and how many must be watching for one to come.
export const BOSS_AUTO_MIN_MS = 45 * 60_000;
export const BOSS_AUTO_MAX_MS = 60 * 60_000;
export const BOSS_AUTO_VIEWERS = 3;
export const BOSS_AUTO_QUIET_RETRY_MS = 5 * 60_000;

/** The boss config checks (server/game.ts CONFIG_CHECKS): whole numbers in range. */
export const BOSS_CONFIG_CHECKS = {
  bossSec: intIn(30, 300),
  bossWinDollars: intIn(0, 500),
  bossLossDollars: intIn(0, 500),
  bossAuto: (value: unknown) => typeof value === "boolean",
  bossSounds: isBossSoundStyle,
};

/** A stored bossSounds value, or classic when it isn't one of the styles. */
export const cleanBossSounds = (value: unknown) => (isBossSoundStyle(value) ? value : BOSS_SOUND_IDS[0]);

/** The boss channels: BOSS_CHANNELS (JSON array of logins or "*" for every channel, set from site.config.js), else none. */
export function bossChannels(env: Pick<Env, "BOSS_CHANNELS"> | undefined): string[] {
  return parseChannelList(env?.BOSS_CHANNELS);
}

/** Whether a channel runs chat bosses: "*" in the list means every channel. */
export function bossRuns(env: Pick<Env, "BOSS_CHANNELS"> | undefined, channel: string): boolean {
  const list = bossChannels(env);
  return list.includes("*") || list.includes(channel);
}

/** How long until the next automatic boss: a random 45 to 60 minutes. */
export const bossAutoWait = (rand: () => number): number =>
  BOSS_AUTO_MIN_MS + Math.floor(rand() * (BOSS_AUTO_MAX_MS - BOSS_AUTO_MIN_MS + 1));

/** A UTC day number, for the five-bosses-a-day cap. */
export const utcDay = (now: number): number => Math.floor(now / 86_400_000);

/** The boss's health when it opens: 220 x the last fight's distinct hitters (2 to 100), scaled to the fight's length. */
export function bossMaxHp(lastDistinctHitters: number, sec = 90): number {
  const hitters = Math.min(BOSS_MAX_HITTERS, Math.max(BOSS_MIN_HITTERS, Math.floor(lastDistinctHitters) || 0));
  return Math.round((BOSS_HP_PER_HITTER * hitters * sec) / 90);
}

/** Whether the boss strikes in this round (counted from 1), by its health after the round's attacks. */
export const bossStrikes = (round: number, hp: number, maxHp: number): boolean =>
  hp > 0 && (round % 2 === 0 || hp < maxHp * BOSS_RAGE_SHARE);

/** Who a strike knocks out: a quarter of everyone fighting (at least 1), picked from those still standing. */
export function bossTargets(standing: readonly string[], fighting: number, rand: () => number): string[] {
  const pool = [...standing];
  const out: string[] = [];
  const want = Math.max(1, Math.floor(fighting / 4));
  while (out.length < want && pool.length)
    out.push(...pool.splice(Math.min(pool.length - 1, Math.floor(rand() * pool.length)), 1));
  return out;
}

/** One hit's damage: a whole number from 10 to 30. */
export function rollBossDamage(rand: () => number): number {
  return BOSS_DMG_MIN + Math.floor(rand() * (BOSS_DMG_MAX - BOSS_DMG_MIN + 1));
}

/** A uniform pick from the bosses, never the same id twice in a row. */
export function pickBoss(rand: () => number, lastBossId: string): { id: string; name: string } {
  const pool = BOSSES.filter(([id]) => id !== lastBossId);
  const pick = pool[Math.min(pool.length - 1, Math.floor(rand() * pool.length))] ?? BOSSES[0];
  return pick ? { id: pick[0], name: pick[1] } : { id: "golem", name: "Golem" };
}

/** The line that opens a fight (one line, no reply to any !hit). */
export const bossOpenText = (name: string, sec: number, compact = false): string =>
  compact
    ? `${name} is here. Type !hit once to fight (${sec} s)`
    : `${name} is on stream. Type !hit once and your fighter keeps attacking. Beat it in ${sec} seconds, and watch out: it hits back.`;

/** The fighter page link chat points a viewer at (origin/channel as replies.ts siteLink builds it). */
const fighterLink = (origin: string, channel: string): string =>
  origin ? `${origin}/${channel ? "?channel=" + channel : ""}` : "";

/** What the ending line needs to know about a finished fight. */
export type BossEndInput = {
  name: string;
  won: boolean;
  hitters: number;
  top: { login: string; damage: number } | null;
  /** The payout each saved hitter got (0 when nobody was paid or the config says 0). */
  pay: number;
  paidCount: number;
  /** Health left at the end (timeout only) and the boss's starting health, for the rounded-up percent. */
  hp: number;
  maxHp: number;
  /** The login newly given the Boss Slayer title, or "" when none was. */
  titleLogin?: string;
  compact?: boolean;
  /** True when at least one hitter had no saved fighter: one short invite ends the line. */
  invite?: boolean;
  origin?: string;
  channel?: string;
};

/** The one line that ends a fight: boss, outcome, how many fought, top hitter, pay, new title, then the invite. */
export function bossEndText(o: BossEndInput): string {
  if (!o.top || o.hitters === 0) return `Nobody hit ${o.name} and it left bored.`;
  const viewers = o.hitters === 1 ? "viewer" : "viewers";
  const dollars = o.pay === 1 ? "PixFray dollar" : "PixFray dollars";
  const payClause = o.pay > 0 && o.paidCount > 0 ? ` Saved fighters got ${o.pay} ${dollars} each.` : "";
  const compactPay = o.pay > 0 && o.paidCount > 0 ? ` ${o.pay} ${dollars} each.` : "";
  const pct = Math.max(1, Math.ceil((o.hp * 100) / o.maxHp));
  const top = `@${o.top.login} (${o.top.damage})`;
  let text: string;
  if (o.compact) {
    text = o.won
      ? `${o.name} is down. ${o.hitters} fought, top ${top}.${compactPay}`
      : `${o.name} got away. ${o.hitters} fought, top ${top}.${compactPay}`;
  } else {
    const head = o.won
      ? `${o.name} is down. ${o.hitters} ${viewers} fought it.`
      : `${o.name} got away with ${pct}% health left. ${o.hitters} ${viewers} fought it.`;
    const title = o.won && o.titleLogin ? ` @${o.titleLogin} takes the "${BOSS_TITLE_LABEL}" title.` : "";
    text = `${head} Top hitter: @${o.top.login} with ${o.top.damage} damage.${payClause}${title}`;
  }
  const invite = o.invite ? ` No fighter yet? Make one: ${fighterLink(o.origin || "", o.channel || "")}` : "";
  const out = text + invite;
  if (out.length <= 480) return out;
  if (invite) return text.slice(0, Math.max(0, 480 - invite.length)) + invite;
  return out.slice(0, 480);
}

/** The openBoss refusal code -> chat line for !boss (one plain line each). */
export const BOSS_OPEN_REFUSALS: { [why: string]: string } = {
  offline: "A boss can't come while the stream is offline.",
  paused: "Duels are paused, so a boss can't come. Turn them back on first.",
  already_open: "A boss is already here. Type !hit to fight it.",
  loot_open: "A loot drop is still going. Try !boss again once it flies away.",
  leaving: "The last boss is still leaving. Try !boss again in a minute.",
  daily_cap: "That was the 5th boss today. The next one can come after 00:00 UTC.",
};

/** The !boss refusals and the !drop refusal during a boss (one plain line each). */
export const BOSS_REFUSALS = {
  modOnly: "Only the broadcaster or a mod can use !boss.",
  offline: "A boss can't come while the stream is offline.",
  alreadyOpen: "A boss is already here. Type !hit to fight it.",
  lootOpen: "A loot drop is still going. Try !boss again once it flies away.",
  leaving: "The last boss is still leaving. Try !boss again in a minute.",
  dailyCap: "That was the 5th boss today. The next one can come after 00:00 UTC.",
  notSent: "The boss didn't come: its line wasn't sent. Try !boss again.",
  dropDuringBoss: "A boss is on stream. Try !drop again once it is gone.",
};

/** Which of the chat's shared games this channel runs, as the mod page reads them. */
export const chatGames = (env: Pick<Env, "BOSS_CHANNELS" | "LOOT_CHANNELS"> | undefined, channel: string) => ({
  lootOn: lootRuns(env, channel),
  bossOn: bossRuns(env, channel),
});
