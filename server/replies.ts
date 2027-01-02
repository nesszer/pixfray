// Reply builders for the PixFray chat bot: the lines it posts for each command (server/room-bot.ts) and the
// command words it answers to (BOT_WORDS). Pure text; no storage and no requests.
import { platformTargetPattern } from "./platforms.ts";
import type { PlatformId } from "./platforms.ts";
import { hiddenResults, stripInvisible } from "./game.ts";
import { LATEST_RELEASE } from "./release.ts";
import type { Duel, GameLogEvent, GameResult, GameState, Player } from "./model.ts";
import { ordinal } from "./crown.ts";

// The PixFray bot's command words. They are fixed: no channel renames them. Chat, replies and the bot's lookups use these.
export const BOT_WORDS = {
  challenge: "!fight",
  accept: "!accept",
  decline: "!decline",
  rematch: "!rematch",
  top: "!ranks",
  help: "!fray",
  checkin: "!daily",
  wallet: "!wallet",
  give: "!give",
  changelog: "!new",
} as const; // hidden aliases (server/bot-words.ts BOT_ALIASES) still answer: !challenge, !duel; legacy words (!checkin, !changelog, !top) and !pay also answer
export const BOT_ACTIONS: string[] = Object.keys(BOT_WORDS); // quick duels need no attack commands
export type BotAction = keyof typeof BOT_WORDS;
// !feedback and its hidden alias !suggest (server/room-bot.ts). Not BOT_WORDS: a saved custom command with either name wins.
export const FEEDBACK_WORDS: readonly string[] = ["!feedback", "!suggest"];
const chatName = (action: BotAction): string => BOT_WORDS[action];
const MISSED_TEXT = "That move didn't land. Try again in a moment!";
const REACH_TWITCH_TEXT = "Couldn't reach Twitch to check the stream. Try again in a minute!";
const MAX_REPLY = 380; // the longest reply the chat line takes

// A command's target word -> a platform login, or '' ('-' = no argument). Invisible characters chat clients append
// (U+E0000, U+034F) are stripped first; extra @ and trailing punctuation ("@@bob", "bob!") still mean bob.
const bare = (text: string): string => stripInvisible(text).replace(/\s/g, "");
export function chatTarget(raw: unknown, platform: PlatformId = "twitch"): string {
  const m = platformTargetPattern(platform).exec(bare(String(raw || "")));
  // m[1]! : group 1 is not optional in the regex
  return m ? m[1]!.toLowerCase() : "";
}

// !give's amount: a whole number of dollars ("20" or "$20"), "all" (every dollar the giver can spend), or null.
export function chatAmount(raw: unknown): number | "all" | null {
  const text = bare(String(raw ?? ""));
  if (text.toLowerCase() === "all") return "all";
  const m = /^\$?(\d{1,7})$/.exec(text);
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
// !charac when two viewer accounts share a login: nothing changes, so the mod picks on the mod page.
export const twoAccountsText = (login: string) =>
  `Two accounts used the name @${login}. Review them on the mod page's Characters tab.`;

export const noFighter = (who: string, self: boolean, origin: string, channel: string) =>
  self
    ? `@${who}, you have no fighter in the arena yet!${gearUp(origin, channel)}`
    : `@${who} has no fighter in the arena yet!${gearUp(origin, channel, "Send them to")}`;

/** What chat lines take: who asked and whom they named, origin and channel for links, and compact (config.botCompact) short lines. */
type ChatTextOptions = {
  who?: string | undefined;
  target?: string | undefined;
  origin?: string | undefined;
  channel?: string | undefined;
  compact?: boolean | undefined;
};

// !fray: an invitation to this page, by whether the asker has a fighter. People repeat it, so it stays short.
// The link goes last: Twitch takes punctuation right after a link into it, and the page then can't tell the channel.
export function chatHelpText({
  who = "",
  hasFighter = false,
  origin = "",
  channel = "",
  compact = false,
}: ChatTextOptions & { hasFighter?: boolean } = {}): string {
  const me = short(who) || "you",
    link = siteLink(origin, channel) || "the PixFray site";
  if (hasFighter) return `@${me}, ${compact ? "your fighter" : "back to the fray! Your fighter and gear"}: ${link}`;
  return `@${me}, ${compact ? "" : "the arena's missing you! Make your fighter and "}join the fray: ${link}`;
}

// The timed reminder (config.reminderMin): the !fray invitation to the whole chat. open: duels are on (config.enabled).
export function chatReminderText({
  origin = "",
  channel = "",
  compact = false,
  open = true,
}: ChatTextOptions & { open?: boolean } = {}): string {
  const link = siteLink(origin, channel) || "the PixFray site";
  if (compact) return `Join the fray: ${link}`;
  return `${open ? "The arena is open! " : ""}Make your fighter and join the fray: ${link}`;
}

// !new: the newest release and a link to every change. The link goes last, as in !fray.
export function chatChangelogText({ origin = "" }: ChatTextOptions = {}): string {
  const { version, name } = LATEST_RELEASE;
  return `PixFray ${version}: ${name}. Every change: ${origin ? origin + "/changelog/" : "the changelog on the PixFray site"}`;
}

// The bot's line when a challenge runs out unanswered.
export function chatExpiredText({
  a = "someone",
  b = "someone",
  timeoutMs = 60000,
  compact = false,
}: { a?: string | undefined; b?: string | undefined; timeoutMs?: number | undefined } & ChatTextOptions = {}): string {
  if (compact) return `@${b} didn't answer ${a} in ${secs(timeoutMs)} s.`;
  return `Challenge expired: @${b} didn't answer ${a} within ${secs(timeoutMs)} s. ${a}, try again with ${chatName("challenge")} @${b}`;
}

// The bot's line when a queued fight's turn opens: the opponent is called to answer.
export function chatQueueTurnText({
  a = "someone",
  b = "someone",
  timeoutMs = 60000,
  compact = false,
}: { a?: string | undefined; b?: string | undefined; timeoutMs?: number | undefined } & ChatTextOptions = {}): string {
  if (compact)
    return `@${b}, ${a}'s fight is up: ${chatName("accept")} or ${chatName("decline")} (${secs(timeoutMs)} s)`;
  return `@${b}, ${a}'s fight is up! Type ${chatName("accept")} to fight or ${chatName("decline")} to back out within ${secs(timeoutMs)} s.`;
}

// The bot's line when a queued fight runs out of time in line (QUEUE_TTL_MS in server/fight-queue.ts).
export function chatQueueExpiredText({
  a = "someone",
  b = "someone",
}: { a?: string | undefined; b?: string | undefined } & ChatTextOptions = {}): string {
  return `@${a}, your fight with ${b} timed out after 2 min in line. Try again with ${chatName("challenge")} @${b}`;
}

/** The line the bot posts by itself for a logged event, or "" for an event it doesn't say. `name` turns a user id into a name. */
export function chatEventText(
  e: GameLogEvent,
  name: (id: string) => string,
  timeoutMs: number,
  compact = false,
): string {
  const text =
    e.type === "challenge_expired"
      ? chatExpiredText
      : e.type === "queue_expired"
        ? chatQueueExpiredText
        : e.type === "challenge_created" && e.queued === true
          ? chatQueueTurnText
          : null;
  // these three events name both fighters' ids
  return text ? text({ a: name(e.a as string), b: name(e.b as string), timeoutMs, compact }) : "";
}

// Why a duel moved no rank (server/game.ts beginDuel), and what it still pays (finishDuel).
const UNRATED_TEXT: { [reason: string]: string } = {
  offline: "Just for fun (stream offline): no rank or dollars.",
  new_account: "Just for fun (a Twitch account under 7 days old): no Elo or dollars.",
  pair_cap: "Just for fun (ranked limit for this pair reached): no Elo, pays half, ranked again next stream.",
  bot: "Just for fun (PixFray bot): no Elo or dollars.",
};
const unratedText = (reason: string): string => (Object.hasOwn(UNRATED_TEXT, reason) && UNRATED_TEXT[reason]) || "";
// Short form for compact lines (config.botCompact): the same reasons, without the Elo and dollars detail.
const COMPACT_UNRATED_TEXT: { [reason: string]: string } = {
  offline: "Unranked: stream offline.",
  new_account: "Unranked: Twitch account under 7 days old.",
  pair_cap: "Unranked: ranked limit for this pair reached.",
  bot: "Unranked: PixFray bot.",
};
const compactUnratedText = (reason: string): string =>
  (Object.hasOwn(COMPACT_UNRATED_TEXT, reason) && COMPACT_UNRATED_TEXT[reason]) || "Unranked.";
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
    compact?: boolean | undefined;
    crown?: CrownResult | undefined;
  } = {},
): string {
  const { winner = "someone", loser = "someone", w = {}, l = {}, wPay = 0, lPay = 0 } = r;
  // The dollars each fighter got (duel.payout); a fighter paid nothing shows none.
  const pay = (dollars: number) => (dollars > 0 ? `, +$${dollars}` : "");
  // x as number: undefined < 0 is false, so a missing delta prints as +0
  const d = (x: number | undefined) => ((x as number) < 0 ? "-" : "+") + Math.abs(Number(x) || 0);
  if (r.compact) {
    if (r.unrated) return `${winner} beat ${loser}! ${compactUnratedText(r.unrated)}` + (wPay > 0 ? ` +$${wPay}` : "");
    const race = r.crown && r.crown !== "capped" ? `, ${ordinal(r.crown.place)} in the crown race` : "";
    return `${winner} beat ${loser}! ${d(w.delta)} Elo${pay(wPay)}${race}`;
  }
  const upset =
    !r.unrated && typeof w.before === "number" && typeof l.before === "number" && l.before - w.before >= UPSET_ELO;
  const head = resultHeadline(winner, loser, r, upset);
  if (r.unrated) {
    const paid = [wPay > 0 ? `${winner} +$${wPay}` : "", lPay > 0 ? `${loser} +$${lPay}` : ""].filter(Boolean);
    return `${head} ${unratedText(r.unrated)}` + (paid.length ? ` ${paid.join(", ")}.` : "");
  }
  return (
    `${head} ${winner} ${w.after} Elo (${d(w.delta)}${pay(wPay)}), ${loser} ${l.after} Elo (${d(l.delta)}${pay(lPay)}).` +
    (r.lastRanked ? " " + LAST_RANKED_TEXT : "") +
    crownResultText(r.crown)
  );
}

/** The crown race beside a fighter: another one, and how many points lie between them. */
type CrownGap = { name: string; login: string; by: number };
/** A fighter's place this week, with the fighter above, or for first place the runner-up. */
export type CrownPlace = { place: number; points: number; above?: CrownGap; second?: CrownGap };
/** A result line's crown part: the winner's place and the points just won, or a duel past the pair's daily limit. */
export type CrownResult = (CrownPlace & { won: number }) | "capped";
/** Last week's race, for the new-week line. */
export type CrownWeek = { winner: string; points: number; second?: CrownGap };

const aheadOf = (second: CrownGap | undefined) =>
  second ? (second.by ? `, ${second.by} ahead of ${second.name}` : `, level with ${second.name}`) : "";
function crownResultText(crown: CrownResult | undefined): string {
  if (!crown) return "";
  if (crown === "capped") return " No crown points: only a pair's first 3 fights a day count.";
  const { above } = crown;
  const next = above ? (above.by ? `, ${above.by} behind ${above.name}` : `, level with ${above.name}`) : "";
  return ` +${crown.won} crown points, now ${ordinal(crown.place)}${next || aheadOf(crown.second)}.`;
}

// Once a week, right after a ranked result: who won the crown (server/crown.ts newWeek).
export function chatNewWeekText({ winner, points, second }: CrownWeek, compact = false): string {
  const won = `New week! ${winner} won the crown with ${plural(points, "point")}`;
  if (compact) return won + ".";
  const by = second && !second.by ? `, on a tiebreak with ${second.name}` : aheadOf(second);
  return `${won}${by}. Everyone is back to 0, so !fight to take it.`;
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

// Retired commands: one notice line instead of their old output. The link goes last, as in !fray.
export function chatRetiredText(word: string, { origin = "", channel = "" }: ChatTextOptions = {}): string {
  if (word === "!elo") return `!elo is retired. Use ${chatName("top")} for the leaderboard.`;
  const link = siteLink(origin, channel);
  return `${word} is retired. See your fighter on ${link || "the PixFray site"}`;
}

// !feedback: the reply lines. Never repeat the viewer's text in chat.
export const chatFeedbackUsageText = (login: string): string =>
  `@${login} type !feedback <your idea or request> to send it to the PixFray owner.`;
export const chatFeedbackThanksText = (login: string): string =>
  `@${login} thanks, your feedback was saved for the PixFray owner.`;
export const chatFeedbackMinuteText = (login: string): string =>
  `@${login} one !feedback a minute, please try again shortly.`;
export const chatFeedbackDayText = (login: string): string =>
  `@${login} that is 5 today, thank you! You can send more after midnight UTC.`;

/** !daily: checkin's answer (server/room-economy.ts); the fields beside `reason` depend on it. */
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
  /** The crown race after a real check-in; absent while nobody has points this week. */
  crown?: CheckinCrown | undefined;
};
/** The viewer's place, or the leader (by = the leader's points) when the viewer has none. */
export type CheckinCrown = CrownPlace | { leader: CrownGap };

function crownCheckinText(crown: CheckinCrown, compact = false): string {
  const at = ({ name, login }: CrownGap) => `type !fight @${name.toLowerCase() === login ? name : login}`;
  if ("leader" in crown) {
    const lead = `Crown race: ${crown.leader.name} leads with ${crown.leader.by}`;
    return compact ? lead + "." : `${lead}, ${at(crown.leader)}.`;
  }
  const { above } = crown;
  const mine = `Crown race: ${ordinal(crown.place)} with ${crown.points}`;
  if (compact) return mine + ".";
  if (!above) return `${mine}${aheadOf(crown.second)}.`;
  return `${mine}. ${above.name} is ${above.by ? above.by + " ahead" : "level with you"}, ${at(above)}.`;
}

export function chatCheckinText(
  r: CheckinReply | null | undefined,
  { who = "", origin = "", channel = "", compact = false }: ChatTextOptions = {},
): string {
  const me = short(who) || "you";
  switch (r?.reason) {
    case "checked_in": {
      const streak = r.streak || 0;
      if (compact) {
        const compactHead = `@${me} ${r.test ? "would check in" : "checked in"}${streak > 1 ? `, ${streak} in a row!` : "!"}`;
        const compactGain = r.points
          ? `+${plural(r.points, "point")}${r.freeMiss ? " (free miss used)" : ""}`
          : r.freeMiss
            ? "Free miss used"
            : "";
        const compactLine = compactGain ? `${compactHead} ${compactGain}` : compactHead;
        if (r.test) return `[Test, not saved] ${compactLine}`;
        return r.crown ? `${compactLine}${compactGain ? "." : ""} ${crownCheckinText(r.crown, true)}` : compactLine;
      }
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
      if (r.test) return `[Test, not saved] ${line}`;
      if (!r.crown) return line;
      const race = [`${head}${gain ? ` ${gain}.` : ""}`, crownCheckinText(r.crown), spend && spend + (link ? "" : ".")];
      const full = race.filter(Boolean).join(" ");
      return full.length <= MAX_REPLY ? full : line;
    }
    case "already_checked_in":
      return `@${me}, you already checked in this stream (${r.streak}-stream streak). Come back next stream!`;
    case "not_live":
      return `Check-ins open while ${channel || "the stream"} is live. See you next stream!`;
    case "no_fighter":
      return noFighter(me, true, origin, channel);
    default:
      return REACH_TWITCH_TEXT;
  }
}
// !wallet: w = wallet() (server/room-economy.ts), or null (no fighter). Style dollars show only when there are some; the
// rank by dollars on the channel only with some dollars.
export function chatWalletText(
  w: { dollars: number; style?: number; points: number; streak: number; rank?: number } | null | undefined,
  { who = "", origin = "", channel = "", compact = false }: ChatTextOptions = {},
): string {
  const me = short(who) || "you";
  if (!w) return noFighter(me, true, origin, channel);
  if (compact) {
    const compactStyle = w.style ? `, $${w.style} style` : "";
    return `@${me}: $${w.dollars}${compactStyle}, ${plural(w.points, "point")}, ${w.streak}-stream streak`;
  }
  const style = w.style ? `, $${w.style} style dollars` : "";
  const rank = w.dollars > 0 && w.rank ? ` (#${w.rank} richest here)` : "";
  return `@${me}: $${w.dollars} PixFray dollars${rank}${style}, ${plural(w.points, "upgrade point")}, ${w.streak}-stream streak.`;
}

/** !give @name amount: give's answer (server/room-economy.ts); the fields beside `reason` depend on it. */
export type GiveReply = {
  reason: string;
  amount?: number;
  to?: string;
  dollars?: number;
  duels?: number;
  need?: number;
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
      return `Give who, and how much? Type ${chatName("give")} @name 10, or ${chatName("give")} @name all`;
    case "target_not_found":
      return noFighter(target, false, origin, channel);
    case "self_give":
      return `@${me}, you can't give dollars to yourself!`;
    case "not_live":
      return `Giving opens while ${channel || "the stream"} is live. See you next stream!`;
    case "too_few_duels":
      return `@${me}, finish ${r.need} duels before giving dollars. You have ${r.duels} so far.`;
    case "not_enough":
      return `@${me}, you only have $${r.dollars}.`;
    case "target_full":
      // room! : give always sends it with target_full
      return r.room! > 0
        ? `@${short(r.to)} can hold only $${r.room} more.`
        : `@${short(r.to)} already holds the most dollars a fighter can.`;
    default:
      return REACH_TWITCH_TEXT;
  }
}
const nameOf = (state: GameState, id: string) => {
  const p = state.players.find((x) => x.userId === id);
  return p?.displayName || p?.username || "someone";
};

// The short fight line (config.botCompact): both names, no Elo, no winner hint.
function compactFightLine(state: GameState, a: string, b: string, unrated?: string): string {
  return `Fight on: ${nameOf(state, a)} vs ${nameOf(state, b)}!` + (unrated ? " " + compactUnratedText(unrated) : "");
}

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
  const compact = Boolean(state.config.botCompact);
  if (result?.ok) {
    if (reason === "queued" && result.queued)
      return `${nameOf(state, result.queued.a)} is in line to fight ${nameOf(state, result.queued.b)}. The challenge goes out when the arena is ready (held 2 min). ${n("decline")} leaves the line.`;
    if (reason === "queue_left") return `${me} is out of the fight line.`;
    const duel = state.duels.find((d) => d.id === result.duelId);
    const other = duel ? (duel.a === actorId ? duel.b : duel.a) : "";
    if (reason === "quick_duel") {
      // No result here: chat is ahead of the stream, so the overlay shows the winner first. Challenger first,
      // never winner first, so the order gives nothing away.
      const [a, b] = duel ? [duel.a, duel.b] : [actorId, other];
      if (compact) return compactFightLine(state, a, b, duel?.unrated);
      // A ranked duel shows both Elo from before it (the duel has settled; the new ones stay hidden until the reveal).
      const elo = (id: string) => (duel && !duel.unrated && duel.ratings?.[id] ? ` (${duel.ratings[id].before})` : "");
      return (
        `Fight on: ${nameOf(state, a)}${elo(a)} vs ${nameOf(state, b)}${elo(b)}! Watch the stream for the winner.` +
        (duel?.unrated ? " " + unratedText(duel.unrated) : duel?.lastRanked ? " " + LAST_RANKED_TEXT : "")
      );
    }
    if (!duel) return MISSED_TEXT; // ok but no duel = the text didn't parse as a command
    if (action === "accept" || reason === "duel_started") {
      if (compact) return compactFightLine(state, duel.a, duel.b, duel.unrated);
      const elo = (id: string) => {
        const p = duel.unrated ? null : state.players.find((x) => x.userId === id);
        return p ? ` (${p.elo})` : "";
      };
      return `Duel on: ${nameOf(state, duel.a)}${elo(duel.a)} vs ${nameOf(state, duel.b)}${elo(duel.b)}!`;
    }
    if (action === "rematch") {
      const o = nameOf(state, other);
      if (compact)
        return `@${o}, ${me} wants a rematch: ${n("accept")} or ${n("decline")} (${secs(state.config.challengeTimeoutMs || 60000)} s)`;
      return `${me} wants a rematch with @${o}! @${o}, type ${n("rematch")} or ${n("accept")} to fight, or ${n("decline")} to back out within ${secs(state.config.challengeTimeoutMs || 60000)} s.`;
    }
    if (action === "challenge" && compact)
      return `@${target}, ${me} wants a fight: ${n("accept")} or ${n("decline")} (${secs(state.config.challengeTimeoutMs || 60000)} s)`;
    if (action === "challenge")
      return `${me} challenges @${target}! @${target}, type ${n("accept")} to fight or ${n("decline")} to back out within ${secs(state.config.challengeTimeoutMs || 60000)} s.`;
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
    case "duel_limit":
      return "PixFray duels are done for today here. More after midnight UTC.";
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
