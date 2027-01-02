// Which command a chat line read by the PixFray bot is. One matcher for the bot's handler (room-bot.ts botCommand) and
// the room's command limits (chat-budget.ts), so both always agree on what counts as a command.
import { BOT_ACTIONS, BOT_WORDS, FEEDBACK_WORDS } from "./replies.ts";
import { lootRuns } from "./loot.ts";
import { bossRuns } from "./boss.ts";
import type { BotAction } from "./replies.ts";
import type { ChannelRoom } from "./channel.ts";

// Hidden bot-channel aliases: !challenge (the old word for !fight) and !duel.
const BOT_ALIASES: { [word: string]: string } = { "!challenge": "challenge", "!duel": "challenge" };
// Legacy words: they run the current action once and prefix its normal reply with the hint, unless a custom row wins.
export const BOT_LEGACY_WORDS: Record<string, { action: BotAction; hint: string }> = {
  "!checkin": { action: "checkin", hint: "!checkin is now !daily. " },
  "!changelog": { action: "changelog", hint: "!changelog is now !new. " },
  "!top": { action: "top", hint: "Use !ranks instead of !top. " },
};
export function legacyCommandReply(word: string, action: string, reply: string): string {
  const legacy = BOT_LEGACY_WORDS[word];
  return reply && legacy?.action === action && word !== BOT_WORDS[legacy.action] ? `${legacy.hint}${reply}` : reply;
}
// Retired commands: one notice line, no old output. A saved custom row with the name still wins; these names stay free.
const BOT_RETIRED_WORDS = new Set(["!pet", "!stats", "!look", "!elo"]);
// Typos of !loot that roll like it (chat typed !loor three times in one stream on 2026-12-06), unless a custom command has the name.
const LOOT_TYPOS = new Set(["!loor", "!lot", "!lott"]);

/** The command in a chat line, or null when the bot has nothing to do with it. */
export function matchBotWord(room: ChannelRoom, channel: string, text: unknown) {
  const words = String(text || "")
    .trim()
    .split(/\s+/);
  const first = (words[0] || "").toLowerCase();
  if (!first.startsWith("!")) return null;
  // "!pay" stays an alias of !give.
  // the cast only widens the lookup: BOT_ACTIONS lists the keys of BOT_WORDS
  let action: string = BOT_ACTIONS.find((a) => BOT_WORDS[a as BotAction] === first) || (first === "!pay" ? "give" : "");
  const custom = action
    ? null
    : room.ctx.storage.sql
        .exec<{ name: string; reply: string }>("SELECT name, reply FROM bot_commands WHERE name = ?", first)
        .toArray()[0];
  // Words new viewers guess (!challenge, !duel) work as hidden aliases, unless a custom command has the name.
  // Legacy words (!checkin, !changelog, !top) run their current action once with a hint; retired words answer a notice.
  if (!action && !custom) action = BOT_LEGACY_WORDS[first]?.action || BOT_ALIASES[first] || "";
  const free = !action && !custom,
    retired = free && BOT_RETIRED_WORDS.has(first);
  // !resetpair @a @b and !charac (broadcaster or a mod) have fixed names, like !fray debug.
  const pairReset = free && first === "!resetpair",
    charac = free && first === "!charac",
    feedbackWord = free && FEEDBACK_WORDS.includes(first);
  // !loot and !drop (fixed names, like !resetpair), in the channels that run loot drops (server/loot.ts) only.
  const lootOn = free && lootRuns(room.env, channel),
    lootWord = lootOn && (first === "!loot" || LOOT_TYPOS.has(first)),
    dropWord = lootOn && first === "!drop";
  // !boss and !hit, in the channels that run chat bosses (server/boss.ts) only.
  const bossOn = free && bossRuns(room.env, channel),
    bossWord = bossOn && first === "!boss",
    hitWord = bossOn && first === "!hit";
  if (free && !pairReset && !charac && !feedbackWord && !lootWord && !dropWord && !bossWord && !hitWord && !retired)
    return null;
  return {
    words,
    first,
    action,
    custom,
    retired,
    pairReset,
    charac,
    feedbackWord,
    lootWord,
    dropWord,
    bossWord,
    hitWord,
  };
}
