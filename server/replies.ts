// Reply builders for the PixFray chat bot: the lines it posts for each command (server/room-bot.ts) and the
// command words it answers to (BOT_WORDS). Pure text; no storage and no requests.
import { hiddenResults, stripInvisible } from "./game.ts";
import { boostText } from "./pets.ts";
import { LATEST_RELEASE } from "./release.ts";
import type { Duel, GameResult, GameState, Player } from "./model.ts";
import { STATS } from "./upgrades.ts";
import type { Stats } from "./upgrades.ts";

// The PixFray bot's command words. They are fixed: no channel renames them. Chat, replies and the bot's lookups use these.
export const BOT_WORDS = {
  challenge: "!fight",
  accept: "!accept",
  decline: "!decline",
  rematch: "!rematch",
  top: "!ranks",
  elo: "!elo",
  help: "!fray",
  look: "!look",
  checkin: "!checkin",
  wallet: "!wallet",
  give: "!give",
  pet: "!pet",
  stats: "!stats",
  changelog: "!changelog",
} as const; // hidden aliases (server/room-bot.ts BOT_ALIASES) still answer: !challenge, !duel, !top, and !pay for give
export const BOT_ACTIONS: string[] = Object.keys(BOT_WORDS); // quick duels need no attack commands
export type BotAction = keyof typeof BOT_WORDS;
const chatName = (action: BotAction): string => BOT_WORDS[action];
const MISSED_TEXT = "That move didn't land. Try again in a moment!";
const MAX_REPLY = 380; // the longest reply the chat line takes

// A command's target word -> a Twitch login, or '' ('-' = no argument). Invisible characters chat clients append
// (U+E0000, U+034F) are stripped first; extra @ and trailing punctuation ("@@bob", "bob!") still mean bob.
const bare = (text: string): string => stripInvisible(text).replace(/\s/g, "");
export function chatTarget(raw: unknown): string {
  const m = /^@*([a-z0-9_]{1,25})[,.!?;:]*$/i.exec(bare(String(raw || "")));
  // m[1]! : group 1 is not optional in the regex
  return m ? m[1]!.toLowerCase() : "";
}

// !give's amount: a whole number of dollars ("20" or "$20"), or null.
export function chatAmount(raw: unknown): number | null {
  const m = /^\$?(\d{1,7})$/.exec(bare(String(raw ?? "")));
  return m ? Number(m[1]) : null;
}

// Command → the chat text the game parser understands.
export function chatCommandText(action: string, target: string): string {
  const verb = action === "challenge" ? "duel" : action;
  return target ? `!${verb} @${target}` : `!${verb}`;
}

const secs = (ms: number) => Math.max(1, Math.ceil(ms / 1000));
const short = (s: string | undefined) => String(s || "").slice(0, 25);
const plural = (n: number | undefined, word: string, many = word + "s") => `${n} ${n === 1 ? word : many}`;
// Channel links name the channel so viewers land in the right room (/play/ would ask which stream).
const siteLink = (origin: string, channel: string, hash = "") =>
  origin ? `${origin}/${channel ? "?channel=" + channel : ""}${hash}` : "";
const gearUp = (origin: string, channel: string, lead = "Gear up at") => {
  const link = siteLink(origin, channel);
  return link ? ` ${lead} ${link}` : "";
};
export const noFighter = (who: string, self: boolean, origin: string, channel: string) =>
  self
    ? `@${who}, you have no fighter in the arena yet!${gearUp(origin, channel)}`
    : `@${who} has no fighter in the arena yet!${gearUp(origin, channel, "Send them to")}`;

/** What chat lines take: who asked and whom they named, and origin and channel for links. */
type ChatTextOptions = {
  who?: string | undefined;
  target?: string | undefined;
  origin?: string | undefined;
  channel?: string | undefined;
};

// !fray: how to join, naming the bot's command words; loot names !loot (the channels that run loot drops).
export function chatHelpText({
  origin = "",
  channel = "",
  loot = false,
}: ChatTextOptions & { loot?: boolean } = {}): string {
  const n = chatName;
  const link = siteLink(origin, channel);
  const more = `${n("checkin")} ${n("wallet")} ${n("top")} ${n("look")}${loot ? ", and !loot when a drop appears" : ""}`;
  // The link goes last: Twitch takes punctuation right after a link into it, and the page then can't tell the channel.
  return `PixFray duels: ${n("challenge")} @name, they answer ${n("accept")}. Again? ${n("rematch")}. Also: ${more}. Gear up ${link ? "at " + link : "on the PixFray site"}`;
}

// !changelog: the newest release and a link to every change. The link goes last, as in !fray.
export function chatChangelogText({ origin = "" }: ChatTextOptions = {}): string {
  const { version, name } = LATEST_RELEASE;
  return `PixFray ${version}: ${name}. Every change: ${origin ? origin + "/changelog/" : "the changelog on the PixFray site"}`;
}

// The bot's timed reminder (config.reminderMin): the !fray line, which already lists the other commands.
export const chatReminderText = chatHelpText;

// The bot's line when a challenge runs out unanswered.
export function chatExpiredText({
  a = "someone",
  b = "someone",
  timeoutMs = 30000,
}: { a?: string | undefined; b?: string | undefined; timeoutMs?: number | undefined } & ChatTextOptions = {}): string {
  return `Challenge expired: @${b} didn't answer ${a} within ${secs(timeoutMs)} s. ${a}, try again with ${chatName("challenge")} @${b}`;
}

// Why a duel moved no rank (server/game.ts beginDuel), and what it still pays (finishDuel).
const UNRATED_TEXT: { [reason: string]: string } = {
  offline: "Just for fun (stream offline): no rank or dollars.",
  new_account: "Just for fun (a Twitch account under 7 days old): no Elo or dollars.",
  pair_cap: "Just for fun (ranked limit for this pair reached): no Elo, pays half, ranked again next stream.",
  bot: "Just for fun (PixFray bot): no Elo or dollars.",
};
const unratedText = (reason: string): string => (Object.hasOwn(UNRATED_TEXT, reason) && UNRATED_TEXT[reason]) || "";
const LAST_RANKED_TEXT = "Last ranked duel between them this stream.";

/** One fighter's Elo change, as in duel.ratings; missing fields print as "undefined" and +0. */
type ResultRating = { before?: number | undefined; after?: number | undefined; delta?: number | undefined } | undefined;
/** An upset: the winner was this much Elo or more below the loser before a ranked duel. */
const UPSET_ELO = 100;

// The result line's opening: the duel's most notable moment, in this order, then "Upset! " in front when it was one.
// A fighter's HP: wHp left of wMax.
function resultHeadline(
  winner: string,
  loser: string,
  r: Pick<Duel, "decision" | "flawless" | "play"> & { wHp?: number | undefined; wMax?: number | undefined },
  upset: boolean,
): string {
  const p = r.play,
    ko = !r.decision; // finishDuel keeps decision only when it wasn't a knockout
  const wHp = r.wHp ?? 0,
    wMax = r.wMax ?? 0;
  const line =
    r.decision === "sudden_death"
      ? `${winner} beat ${loser} in sudden death!`
      : p?.behindHp !== undefined
        ? `${winner} came back from ${p.behindHp} HP to beat ${loser}!`
        : ko && p?.finish === "counter"
          ? `${winner} countered ${loser} for the knockout!`
          : ko && p?.oneBlow
            ? `${winner} knocked out ${loser} in one blow!`
            : ko && p?.finish === "crit"
              ? `${winner} finished ${loser} with a critical hit!`
              : r.flawless
                ? `${winner} beat ${loser} without taking a hit!`
                : wHp > 0 && wMax > 0 && wHp <= wMax * 0.1
                  ? `${winner} beat ${loser} with just ${wHp} HP left!`
                  : r.decision === "hp"
                    ? `${winner} beat ${loser} on HP!`
                    : `${winner} beat ${loser}!`;
  return (upset ? "Upset! " : "") + line;
}

// The bot's line once the stream has played a duel (duel.revealAt): who won, how, both Elo changes and the dollars each
// fighter got (wPay, lPay). Never earlier, so
// chat doesn't spoil the stream. On a bot channel this line is the winner announcement (the overlay shows no banner).
export function chatResultText(
  r: Pick<Duel, "decision" | "flawless" | "unrated" | "lastRanked" | "play"> & {
    winner?: string;
    loser?: string;
    w?: ResultRating;
    l?: ResultRating;
    wPay?: number | undefined;
    lPay?: number | undefined;
    wHp?: number | undefined;
    wMax?: number | undefined;
  } = {},
): string {
  const { winner = "someone", loser = "someone", w = {}, l = {}, wPay = 0, lPay = 0 } = r;
  // The dollars each fighter got (duel.payout); a fighter paid nothing shows none.
  const pay = (dollars: number) => (dollars > 0 ? `, +$${dollars}` : "");
  // x as number: undefined < 0 is false, so a missing delta prints as +0
  const d = (x: number | undefined) => ((x as number) < 0 ? "-" : "+") + Math.abs(Number(x) || 0);
  const upset =
    !r.unrated && typeof w.before === "number" && typeof l.before === "number" && l.before - w.before >= UPSET_ELO;
  const head = resultHeadline(winner, loser, r, upset);
  if (r.unrated) {
    const paid = [wPay > 0 ? `${winner} +$${wPay}` : "", lPay > 0 ? `${loser} +$${lPay}` : ""].filter(Boolean);
    return `${head} ${unratedText(r.unrated)}` + (paid.length ? ` ${paid.join(", ")}.` : "");
  }
  return (
    `${head} ${winner} ${w.after} Elo (${d(w.delta)}${pay(wPay)}), ${loser} ${l.after} Elo (${d(l.delta)}${pay(lPay)}).` +
    (r.lastRanked ? " " + LAST_RANKED_TEXT : "")
  );
}

// !look: a link straight to the Fighter tab, where the sender picks or changes their fighter.
export function chatLookText({
  who = "",
  hasFighter = false,
  origin = "",
  channel = "",
}: { hasFighter?: boolean | undefined } & ChatTextOptions = {}): string {
  const link = siteLink(origin, channel, "#fighter");
  return `@${short(who)}, ${hasFighter ? "change your look" : "pick your fighter"}${link ? " here: " + link : " on the PixFray site"}`;
}

// !top: the first five of the leaderboard (rows in leaderboard order) on one line.
export function chatTopText(
  rows: Pick<Player, "displayName" | "username" | "elo">[],
  { origin = "", channel = "" }: ChatTextOptions = {},
): string {
  const link = siteLink(origin, channel, "#ranks");
  if (!rows.length) return `The arena has no champions yet!${gearUp(origin, channel)} and win a duel.`;
  const line =
    `Top ${Math.min(5, rows.length)}: ` +
    rows
      .slice(0, 5)
      .map((r, i) => `${i + 1}. ${short(r.displayName || r.username)} ${r.elo}`)
      .join(" · ") +
    ".";
  return link && line.length + link.length < MAX_REPLY - 12 ? `${line} Full list: ${link}` : line;
}

type ShownFighter = Pick<Player, "displayName" | "username" | "elo" | "wins" | "losses">;
// !elo [@name]: one fighter's rating and place, or the asker's or target's missing fighter (found = null).
export function chatEloText(
  found: { profile: ShownFighter; rank: number; total: number } | null,
  { who = "", target = "", origin = "", channel = "" }: ChatTextOptions = {},
): string {
  if (!found) return noFighter(target || short(who) || "you", !target, origin, channel);
  const { profile: p, rank, total } = found;
  return `${short(p.displayName || p.username)}: ${p.elo} Elo, rank ${rank} of ${total}, ${plural(p.wins, "win")} and ${plural(p.losses, "loss", "losses")}.`;
}
/** !checkin: checkin's answer (server/room-economy.ts); the fields beside `reason` depend on it. */
export type CheckinReply = {
  reason: string;
  streak?: number;
  points?: number;
  milestone?: boolean;
  freeMiss?: boolean;
  total?: number;
  /** Points not spent on stats yet. */
  unspent?: number;
  test?: boolean;
};

export function chatCheckinText(
  r: CheckinReply | null | undefined,
  { who = "", origin = "", channel = "" }: ChatTextOptions = {},
): string {
  const me = short(who) || "you";
  switch (r?.reason) {
    case "checked_in": {
      const streak = r.streak || 0;
      const head = `@${me} ${r.test ? "would check in" : "checked in"}${streak > 1 ? `, ${streak} streams in a row!` : "!"}`;
      const gain = r.points
        ? `+${plural(r.points, "point")}${r.milestone ? " with a streak bonus" : ""}${r.freeMiss ? " (free miss used)" : ""}`
        : r.freeMiss
          ? "Free miss used"
          : "";
      const unspent = r.unspent || 0;
      const link = r.test ? "" : siteLink(origin, channel, "#upgrades");
      const spend = unspent ? `${plural(unspent, "point")} to spend${link ? " at " + link : ""}` : "";
      const body = [gain, spend].filter(Boolean).join(", ");
      // The link goes last with nothing after it (Twitch would take the punctuation into the link).
      const line = `${head}${body ? " " + body + (link && spend ? "" : ".") : ""}`;
      return r.test ? `[Test, not saved] ${line}` : line;
    }
    case "already_checked_in":
      return `@${me}, you already checked in this stream (${r.streak}-stream streak). Come back next stream!`;
    case "not_live":
      return `Check-ins open while ${channel || "the stream"} is live. See you next stream!`;
    case "no_fighter":
      return noFighter(me, true, origin, channel);
    default:
      return "Couldn't reach Twitch to check the stream. Try again in a minute!";
  }
}
// !wallet: w = wallet() (server/room-economy.ts), or null (no fighter). Style dollars show only when there are some; the
// rank by dollars on the channel only with some dollars.
export function chatWalletText(
  w: { dollars: number; style?: number; points: number; streak: number; rank?: number } | null | undefined,
  { who = "", origin = "", channel = "" }: ChatTextOptions = {},
): string {
  const me = short(who) || "you";
  if (!w) return noFighter(me, true, origin, channel);
  const style = w.style ? `, $${w.style} style dollars` : "";
  const rank = w.dollars > 0 && w.rank ? ` (#${w.rank} richest here)` : "";
  return `@${me}: $${w.dollars} PixFray dollars${rank}${style}, ${plural(w.points, "upgrade point")}, ${w.streak}-stream streak.`;
}

// !pet [@name]: p = petInfo() -> { name, pet: {label, tier, boost} | null }, or null (no fighter).
export function chatPetText(
  p: { name: string; pet: { label: string; tier: string; boost: Stats } | null } | null | undefined,
  { who = "", target = "", origin = "", channel = "" }: ChatTextOptions = {},
): string {
  const me = short(who) || "you";
  if (!p) return noFighter(target || me, !target, origin, channel);
  if (!p.pet) {
    if (target) return `@${short(p.name)} has no pet yet.`;
    const link = siteLink(origin, channel, "#pets");
    return `@${me}, you have no pet yet. Buy one with PixFray dollars${link ? " at " + link : " on the PixFray site."}`;
  }
  return `@${target ? short(p.name) : me}'s pet: ${p.pet.label} (${p.pet.tier}), ${boostText(p.pet.boost)}.`;
}

// !stats [@name]: "@x: Power 10, Guard 8, Crit 4. 12 points unspent. Pet: +2 power." s = statsInfo(), or null (no
// fighter). For someone else, `rankedLeft` (ranked duels left between the two this stream; missing: no limit) follows.
export function chatStatsText(
  s: { name: string; stats: Stats; unspent: number; petBoost: Stats; rankedLeft?: number | null } | null | undefined,
  { who = "", target = "", origin = "", channel = "" }: ChatTextOptions = {},
): string {
  const me = short(who) || "you";
  if (!s) return noFighter(target || me, !target, origin, channel);
  const levels = STATS.filter((k) => s.stats[k] > 0).map((k) => k[0]!.toUpperCase() + k.slice(1) + " " + s.stats[k]); // k[0]!: stat names aren't empty
  const pet = boostText(s.petBoost);
  return (
    `@${target ? short(s.name) : me}: ${levels.length ? levels.join(", ") : "no upgrades yet"}. ` +
    `${plural(s.unspent, "point")} unspent.${pet ? " Pet: " + pet + "." : ""}` +
    (target && typeof s.rankedLeft === "number"
      ? ` ${plural(s.rankedLeft, "ranked duel")} left between you this stream.`
      : "")
  );
}

/** !give @name amount: give's answer (server/room-economy.ts); the fields beside `reason` depend on it. */
export type GiveReply = {
  reason: string;
  amount?: number;
  to?: string;
  dollars?: number;
  duels?: number;
  need?: number;
  max?: number;
  left?: number;
  room?: number;
};

export function chatGiveText(
  r: GiveReply | null | undefined,
  { who = "", target = "", origin = "", channel = "" }: ChatTextOptions = {},
): string {
  const me = short(who) || "you";
  switch (r?.reason) {
    case "given":
      return `@${me} gave $${r.amount} to @${short(r.to)}. You have $${r.dollars} left.`;
    case "give_off":
      return "Giving dollars is off on this channel.";
    case "no_fighter":
      return noFighter(me, true, origin, channel);
    case "give_usage":
      return `Give who, and how much? Type ${chatName("give")} @name 10`;
    case "target_not_found":
      return noFighter(target, false, origin, channel);
    case "self_give":
      return `@${me}, you can't give dollars to yourself!`;
    case "not_live":
      return `Giving opens while ${channel || "the stream"} is live. See you next stream!`;
    case "too_few_duels":
      return `@${me}, finish ${r.need} duels before giving dollars. You have ${r.duels} so far.`;
    case "give_cap":
      return `@${me}, you gave the most for this stream ($${r.max}). Give more next stream!`;
    case "over_cap":
      return `@${me}, you can give $${r.left} more this stream.`;
    case "not_enough":
      return `@${me}, you only have $${r.dollars}.`;
    case "target_full":
      // room! : give always sends it with target_full
      return r.room! > 0
        ? `@${short(r.to)} can hold only $${r.room} more.`
        : `@${short(r.to)} already holds the most dollars a fighter can.`;
    default:
      return "Couldn't reach Twitch to check the stream. Try again in a minute!";
  }
}
const nameOf = (state: GameState, id: string) => {
  const p = state.players.find((x) => x.userId === id);
  return p?.displayName || p?.username || "someone";
};

// One short chat line for the bot to post, built from the reducer result and the state after it.
// actorRegistered: whether the sender has a saved fighter, so a sign-in refusal can say who is missing one.
export function chatReplyText(o: {
  result: GameResult;
  /** The state after the command. */
  state: GameState;
  actorId: string;
  /** The command (challenge, accept...). */
  action: string;
  target: string;
  origin: string;
  now?: number | undefined;
  actorRegistered?: boolean | undefined;
}): string {
  const { result, state, actorId, action, target, origin, now = Date.now(), actorRegistered = true } = o;
  const n = chatName;
  const me = nameOf(state, actorId);
  const reason = result?.reason || "";
  if (result?.ok) {
    const duel = state.duels.find((d) => d.id === result.duelId);
    const other = duel ? (duel.a === actorId ? duel.b : duel.a) : "";
    if (reason === "quick_duel") {
      // No result here: chat is ahead of the stream, so the overlay shows the winner first. Challenger first,
      // never winner first, so the order gives nothing away.
      const [a, b] = duel ? [duel.a, duel.b] : [actorId, other];
      // A ranked duel shows both Elo from before it (the duel has settled; the new ones stay hidden until the reveal).
      const elo = (id: string) => (duel && !duel.unrated && duel.ratings?.[id] ? ` (${duel.ratings[id].before})` : "");
      return (
        `Fight on: ${nameOf(state, a)}${elo(a)} vs ${nameOf(state, b)}${elo(b)}! Watch the stream for the winner.` +
        (duel?.unrated ? " " + unratedText(duel.unrated) : duel?.lastRanked ? " " + LAST_RANKED_TEXT : "")
      );
    }
    if (!duel) return MISSED_TEXT; // ok but no duel = the text didn't parse as a command
    if (action === "accept" || reason === "duel_started") {
      const elo = (id: string) => {
        const p = duel.unrated ? null : state.players.find((x) => x.userId === id);
        return p ? ` (${p.elo})` : "";
      };
      return `Duel on: ${nameOf(state, duel.a)}${elo(duel.a)} vs ${nameOf(state, duel.b)}${elo(duel.b)}!`;
    }
    if (action === "rematch") {
      const o = nameOf(state, other);
      return `${me} wants a rematch with @${o}! @${o}, type ${n("rematch")} or ${n("accept")} to fight, or ${n("decline")} to back out within ${secs(state.config.challengeTimeoutMs || 30000)} s.`;
    }
    if (action === "challenge")
      return `${me} challenges @${target}! @${target}, type ${n("accept")} to fight or ${n("decline")} to back out within ${secs(state.config.challengeTimeoutMs || 30000)} s.`;
    if (reason === "challenge_declined") return `${me} backs out of the duel.`;
    if (reason === "duel_completed") {
      const w = state.players.find((p) => p.userId === actorId),
        l = state.players.find((p) => p.userId === other);
      return (
        `${me} knocked out ${nameOf(state, other)} and wins.` +
        (w && l ? ` Elo: ${me} ${w.elo}, ${nameOf(state, other)} ${l.elo}.` : "")
      );
    }
    if (reason === "action_applied") {
      if (result.ability === "heal") return `${me} heals ${result.amount} HP (${duel?.hp?.[actorId] ?? "?"} HP).`;
      return `${me} hits ${nameOf(state, other)} for ${result.amount} (${nameOf(state, other)} ${duel?.hp?.[other] ?? "?"} HP).`;
    }
    return `${me}: done.`;
  }
  // Every channel has its own profiles, so the link must name it.
  const ch = state.channel;
  switch (reason) {
    case "chat_offline":
    case "duels_disabled":
      return "The arena is closed right now. Come back soon!";
    case "ranked_sign_in_required":
      if (!actorRegistered) return noFighter(me, true, origin, ch);
      return target
        ? noFighter(target, false, origin, ch)
        : `Your rival has no fighter in the arena yet!${gearUp(origin, ch, "Send them to")}`;
    case "target_required": {
      // A bare !fight while someone's challenge to this viewer is waiting: point at the answer. It never accepts.
      const incoming = state.duels.find((d) => d.status === "pending" && d.b === actorId && d.expiresAt > now);
      if (incoming)
        return `@${me}, type ${n("accept")} to fight ${nameOf(state, incoming.a)} or ${n("decline")} to back out.`;
      return `Challenge who? Name your rival: ${n("challenge")} @name`;
    }
    case "target_not_found":
      return noFighter(target, false, origin, ch);
    case "self_duel":
      return `${me}, you can't fight your own shadow! Name a rival: ${n("challenge")} @name`;
    case "player_busy":
      return "One of you is already fighting! Wait for the bell, then try again.";
    case "result_hidden":
      return "That fight is still playing on stream. Give it a few seconds!";
    case "respawning": {
      const down = result.userId || actorId;
      // The loser of a quick duel is down before the stream has shown the fight, so don't name them yet.
      if (hiddenResults(state, now).has(down)) return "That fight is still playing on stream. Give it a few seconds!";
      return `${nameOf(state, down)} is still seeing stars. Give it a few seconds!`;
    }
    case "channel_full":
      return "Every ring is taken! Try again in a moment.";
    case "rematch_cooldown":
      return `Rematch in ${secs((result.retryAt || now) - now)} s! Catch your breath first.`;
    case "bot_cooldown":
      return `Rest a moment: you can fight the PixFray bot again in ${secs((result.retryAt || now) - now)} s.`;
    case "bot_busy":
      return `The PixFray bot is mid-fight on stream. Try again in ${secs((result.retryAt || now) - now)} s.`;
    case "no_previous_opponent":
      return `${me}, you have nobody to rematch yet. Start one: ${n("challenge")} @name`;
    case "challenge_not_found":
      return `${me}, nobody has challenged you yet. Start one: ${n("challenge")} @name`;
    case "not_in_active_duel":
    case "not_in_duel":
      return `${me}, you're not in a fight. Start one: ${n("challenge")} @name`;
    case "wrong_opponent":
      return `${me}, that's not your rival!`;
    case "duplicate":
      return "";
    case "active_player_cap":
      return "The arena is packed! Try again soon.";
    default:
      return MISSED_TEXT; // the reason code stays in the command log
  }
}
