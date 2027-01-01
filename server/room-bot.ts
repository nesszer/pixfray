import { NEW_ACCOUNT_MS, parseGameCommand, QUICK_ROLLS, reduceGame } from "./game.ts";
import { logRoomEvent } from "./developer.ts";
import { count, trace } from "./tracker.ts";
import { CHAT_BOTS } from "./chat-bots.ts";
import { botDropText } from "./eventsub.ts";
import { sendChatTo } from "./chat-adapter.ts";
import { channelPlatform, platformLoginPattern } from "./platforms.ts";
import type { PlatformId } from "./platforms.ts";
import {
  COMMAND_COOLDOWN_MS,
  COMMAND_USER_COOLDOWN_MS,
  commandName,
  commandReplyText,
  counterName,
  fitChatLine,
  MAX_BOT_COMMANDS,
  MAX_CHAT_LINE,
  MAX_COMMAND_REPLY,
  MAX_COUNTER,
  renderCommandReply,
  replyCounters,
  replyWorstCase,
} from "./botcommands.ts";
import {
  BOT_WORDS,
  BOT_ACTIONS,
  chatAmount,
  chatChangelogText,
  chatCheckinText,
  chatCommandText,
  chatEventText,
  chatFeedbackDayText,
  chatFeedbackMinuteText,
  chatFeedbackThanksText,
  chatFeedbackUsageText,
  chatGiveText,
  chatHelpText,
  chatNewWeekText,
  chatReplyText,
  chatResultText,
  chatTarget,
  chatTopText,
  chatWalletText,
  chatRetiredText,
  noFighter,
  twoAccountsText,
} from "./replies.ts";
import { cleanFeedback, pingFeedback, saveFeedback } from "./feedback.ts";
import type { BotAction } from "./replies.ts";
import type { ChatEvent, GameEvent, GameResult, GameState, LootShow, ReduceOutput, SendResult } from "./model.ts";
import {
  BOT_REPLIES_PER_30S,
  getProfile,
  getProfileByUsername,
  MAX_DOLLARS,
  normalizeUsername,
  errorText,
  randomHex,
  upsertProfile,
  validUserId,
} from "./room-shared.ts";
import { json } from "./http.ts";
import type { BotMessage, ChatOutcome, JsonObject, Profile, ProfileTable } from "./room-shared.ts";
import { leaderboard, spriteHooks } from "./room-routes.ts";
import { reviewSprite, SPRITE_LIMITS, type SpriteReview } from "./sprites.ts";
import { loginCount, spriteOfLogin, waitingLogins } from "./sprite-logins.ts";
import {
  botMayPost,
  checkin,
  customLoot,
  give,
  lootLive,
  owned,
  ownsItem,
  settleDuels,
  resetPair,
  streamNews,
  wallet,
} from "./room-economy.ts";
import { nextDropAt, nextReminderAt, timersParked } from "./room-parking.ts";
import { crownResult, sayNewWeek } from "./crown.ts";
import { cosmeticItem } from "./cosmetics.ts";
import { BOSS_OPEN_REFUSALS, BOSS_REFUSALS, bossRuns } from "./boss.ts";
import { bossHitCommand, bossHitCounts, bossPending, cancelBoss, deferLootForBoss, openBoss } from "./room-boss.ts";
import {
  LOOT_OPEN_STALE_MS,
  LOOT_SUMMARY_GIVE_UP_MS,
  LOOT_MARKERS,
  LOOT_SUMMARY_RETRY_MS,
  lootRuns,
  lootClaimText,
  lootClosedText,
  lootNewAccountText,
  lootOpenText,
  lootPrize,
  lootSummary,
  rollLoot,
} from "./loot.ts";
import { BOT_LEGACY_WORDS, legacyCommandReply, matchBotWord } from "./bot-words.ts";
import type { ChannelRoom } from "./channel.ts";

/** How a bot command reached the room, for its replies and the command log. */
type BotCtx = { origin: string; subscriptionId: string };
/** runCommand's answer: the chat line and the reason it logged. */
type CommandReply = { reply: string; reason: string };

const BOT_RESERVED_LINES = 4; // of BOT_REPLIES_PER_30S, kept for the bot's own result and expired-challenge lines
// Commands that refuse the bot account as their target, with the reply (outside the BOT_DEBUG test site).
const BOT_TARGET_ACTIONS: { [action: string]: string } = {
  give: "The bot doesn't take dollars. Give them to a rival!",
};
// !fray e2e (BOT_DEBUG): [who, action, target, expected reasons, gate]. B is the bot account, O the opponent. A gate step starts or answers a duel the next steps need, so the run stops when it fails.
const E2E_STEPS: [who: "B" | "O", action: string, target: "" | "O", want: string[], gate?: boolean][] = [
  ["B", "help", "", ["help"]],
  ["B", "changelog", "", ["changelog"]],
  ["B", "top", "", ["top"]],
  ["B", "wallet", "", ["wallet"]],
  ["B", "checkin", "", ["checked_in", "already_checked_in", "not_live"]],
  ["B", "challenge", "", ["target_required"]],
  ["B", "challenge", "O", ["challenge"], true],
  ["O", "decline", "", ["challenge_declined"], true],
  ["B", "challenge", "O", ["challenge"], true],
  ["O", "accept", "", ["quick_duel"], true],
  ["B", "rematch", "", ["challenge", "rematch_cooldown", "respawning", "result_hidden"]],
  ["B", "give", "O", ["given", "not_live", "too_few_duels", "not_enough", "give_off"]],
  ["B", "decline", "", ["challenge_not_found"]],
  ["B", "accept", "", ["challenge_not_found"]],
];
const MAX_E2E_LINE = 470; // under the bot's 480-character chat line
// Joins parts into as few lines as fit max characters each.
function chatLines(parts: string[], sep: string, max: number): string[] {
  const out: string[] = [];
  for (const part of parts) {
    const last = out.length ? (out[out.length - 1] as string) : null; // out has that many lines
    if (last !== null && last.length + sep.length + part.length <= max) out[out.length - 1] = last + sep + part;
    else out.push(part.slice(0, max));
  }
  return out;
}
const PRESENCE_REFRESH_MS = 30_000; // chat-only viewers refresh their arena presence at most this often
const LAST_SEEN_WRITE_MS = 60_000; // chat.lastSeen alone is persisted at most once a minute
const ACCOUNT_RETRY_MS = 3_600_000; // a failed Twitch account-age lookup is retried after an hour
// "45 s", "12 min", "3 h", "2 d": how long ago (or until) for the bot's one-line status.
function agoText(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 90) return s + " s";
  if (s < 5400) return Math.round(s / 60) + " min";
  return s < 172800 ? Math.round(s / 3600) + " h" : Math.round(s / 86400) + " d";
}

/** A read or wallet command's asker, as runCommand and the test site's /dev-chat hand it to QUICK_COMMANDS. */
type QuickAsk = {
  channel: string;
  userId: string;
  username: string;
  who: string; // the sender's name as sent
  target: string;
  amount: unknown;
  origin: string;
  now: number;
};
/** A quick command's bot line, its log reason and the fields /dev-chat answers with. */
type QuickAnswer = { reply: string; reason: string; extra?: JsonObject; data?: JsonObject };
const compactOn = (room: ChannelRoom, channel: string) => room.readState(channel).config.botCompact;
// Commands answered without the game reducer, so they work while duels are paused.
export const QUICK_COMMANDS: {
  [action: string]: (room: ChannelRoom, ask: QuickAsk) => QuickAnswer | Promise<QuickAnswer>;
} = {
  async checkin(room, { channel, userId, who, origin, now }) {
    const checked = await checkin(room, channel, { userId }, now);
    return {
      reply: chatCheckinText(checked, { who, origin, channel, compact: compactOn(room, channel) }),
      reason: checked.reason,
      extra: checked.reason === "checked_in" ? { streak: checked.streak, points: checked.points } : {},
      data: checked,
    };
  },
  wallet(room, { channel, userId, who, origin }) {
    const w = wallet(room, channel, userId);
    return {
      reply: chatWalletText(w, { who, origin, channel, compact: compactOn(room, channel) }),
      reason: w ? "wallet" : "no_fighter",
      data: { wallet: w },
    };
  },
  async give(room, { channel, userId, who, target, amount, origin, now }) {
    const given = await give(room, channel, { userId, target, amount: chatAmount(amount) }, now);
    return {
      reply: chatGiveText(given, { who, target, origin, channel }),
      reason: given.reason,
      extra: given.reason === "given" ? { amount: given.amount } : {},
      data: given,
    };
  },
  help: (room, { origin, channel }) => ({
    reply: chatHelpText({ origin, channel, loot: lootRuns(room.env, channel), compact: compactOn(room, channel) }),
    reason: "help",
  }),
  changelog: (_room, { origin }) => ({ reply: chatChangelogText({ origin }), reason: "changelog" }),
  top: (room, { channel, origin, now }) => ({
    reply: chatTopText(leaderboard(room, channel, now, { top: 5 }), { origin, channel }),
    reason: "top",
  }),
};

const CHARAC_USAGE =
  "Type !charac to list waiting characters, or !charac approve|reject|remove @name (approve can rename: !charac approve @name New name).";

// !charac: the mod page's character review from chat. Logins only in the list: waiting names haven't been checked yet.
function characReply(room: ChannelRoom, channel: string, words: string[], actor: string): string {
  const verb = String(words[1] || "").toLowerCase();
  if (!verb) {
    const logins = waitingLogins(room);
    if (!logins.length) return "No characters waiting.";
    const line = (shown: number) =>
      `${logins.length} waiting: ${logins
        .slice(0, shown)
        .map((l) => "@" + l)
        .join(", ")}${shown < logins.length ? ` +${logins.length - shown} more` : ""}`;
    let shown = logins.length;
    while (shown > 1 && line(shown).length > MAX_CHAT_LINE) shown--;
    return line(shown);
  }
  if (verb !== "approve" && verb !== "reject" && verb !== "remove") return CHARAC_USAGE;
  const login = normalizeUsername(words[2], channelPlatform(channel) ?? "twitch");
  if (!login) return CHARAC_USAGE;
  if (loginCount(room, login, verb === "remove" ? "live" : "pending") > 1) return twoAccountsText(login);
  const id = spriteOfLogin(room, login, verb === "remove" ? "live" : "pending");
  if (!id) return verb === "remove" ? `@${login} has no approved character.` : `@${login} has no character waiting.`;
  const rename = verb === "approve" ? words.slice(3).join(" ") : "";
  const sprites = spriteHooks(room, channel);
  const review: SpriteReview = { id, action: verb, actor: actor || "mod", seenOnly: true };
  if (rename) review.label = rename;
  const out = reviewSprite(room, sprites.hooks, review, Date.now());
  const changed = sprites.changed();
  if (changed) room.broadcast(changed);
  if (!out.ok)
    return out.reason === "invalid_label"
      ? `Character names are 1-${SPRITE_LIMITS.maxLabel} characters.`
      : out.reason === "live_limit"
        ? `This channel has ${SPRITE_LIMITS.maxLive} approved characters; remove one first.`
        : out.reason === "walk_unseen"
          ? `@${login}'s character has a walk. Check and approve it on the mod page's Characters tab.`
          : out.reason === "unseen"
            ? `Open @${login}'s character on the mod page's Characters tab first, then approve it.`
            : `@${login}'s character was already reviewed.`;
  if (out.status === "rejected") return `Rejected @${login}'s character.`;
  if (out.status === "removed") return `Removed @${login}'s character; they're back to the default.`;
  // The viewer's own label stays out of chat unless the mod typed it.
  const what = rename ? out.row.label : "character";
  return out.worn
    ? `Approved @${login}'s ${what}; it's on their fighter now.`
    : `Approved @${login}'s ${what}; they can pick it on their fighter page.`;
}

// A chat line read by the PixFray bot: only the channel's command names get a reply, capped per 30 s. fake: a line from the test site's fake chat (room-routes.ts devChat). Its reply lines come back in the JSON like any other, and it posts nothing itself (no due results, no !drop line) and leaves the saved bot account (bot_reminder) alone.
export async function botCommand(
  room: ChannelRoom,
  channel: string,
  msg: BotMessage,
  origin: string,
  fake = false,
): Promise<Response> {
  const ev: Partial<ChatEvent> = msg.event && typeof msg.event === "object" ? msg.event : {};
  const match = matchBotWord(room, channel, ev.message?.text);
  if (!match) return json({ ok: true, reason: "not_command", reply: "" });
  // A !hit that can't count is plain chat: no row, no budget, no reply (checked before any status write).
  if (match.hitWord && !bossHitCounts(room, channel, ev, Date.now()))
    return json({ ok: true, reason: "not_command", reply: "" });
  const { words, first, action, custom, retired, pairReset, charac, feedbackWord, lootWord, dropWord } = match;
  const platform = channelPlatform(channel) ?? "twitch";
  const subscriptionId = String(msg.subscription?.id || "");
  const state = room.readState(channel);
  if (!subscriptionId || subscriptionId !== state.chat.subscriptionId) {
    noteBotHeld(room, channel, "unknown_subscription", { subscriptionId: subscriptionId.slice(0, 64) });
    return json({ ok: true, reason: "unknown_subscription", reply: "" });
  }
  const before = room.botStatus();
  const heard = `${normalizeUsername(ev.chatter_user_login, platform) || "?"} ${first}`.slice(0, 80);
  room.ctx.storage.sql.exec("UPDATE bot_status SET heard_at = ?, heard = ? WHERE id = 1", Date.now(), heard);
  if (!fake) rememberReminder(room, String(ev.broadcaster_user_id || ""), validUserId(msg.botId), origin);
  if (!fake && !state.chat.connected) {
    // Twitch only notifies enabled subscriptions, so this confirms a pending one
    const verified = room.advance(channel, { type: "chat_verified", subscriptionId }, Date.now());
    if (verified.visible) room.broadcast(verified.state);
    await room.scheduleAlarm(verified.state);
  }
  // "!fray off" / "!fray on" (broadcaster or a mod): while off, every other command gets no reply.
  const chatterId = validUserId(ev.chatter_user_id),
    boss = chatterId === validUserId(ev.broadcaster_user_id) || ev.mod === true;
  const say = (line: string) => json(sendBotLines(room, [line], channel));
  const sub = action === "help" ? String(words[1] || "").toLowerCase() : "",
    toggle = boss ? sub : "";
  const off = state.config.botEnabled === false;
  if (toggle === "on" || toggle === "off") {
    if (off !== (toggle === "off")) {
      const set = room.advance(
        channel,
        {
          type: "admin",
          actorId: chatterId,
          actorName: String(ev.chatter_user_login || "").slice(0, 48),
          action: "config",
          payload: { patch: { botEnabled: toggle === "on" } },
          note: "bot " + toggle + " (chat)",
        },
        Date.now(),
      );
      if (!set.result.ok) return json({ ok: false, reason: set.result.reason, reply: "" });
      if (toggle === "off") cancelBoss(room, channel);
      room.broadcast(set.state);
      await room.scheduleAlarm(set.state);
    }
    return say(
      toggle === "on"
        ? `PixFray bot is on. Type ${BOT_WORDS.help} to play.`
        : `PixFray bot is off: it ignores commands until the broadcaster or a mod types ${BOT_WORDS.help} on.`,
    );
  }
  if (off) return json({ ok: true, reason: "bot_off", reply: "" });
  const heardAt = Date.now();
  if (!fake) await postResults(room, channel, heardAt);
  if (feedbackWord) {
    // Every viewer, live or offline, with no saved fighter. The row is saved before say(), so a full reply cap still saves.
    const userId = validUserId(ev.chatter_user_id),
      login = normalizeUsername(ev.chatter_user_login, platform);
    if (!userId || !login) return json({ ok: true, reason: "no_user", reply: "" });
    const text = cleanFeedback(String(ev.message?.text || ""));
    if (!text) return say(chatFeedbackUsageText(login));
    const at = Date.now();
    const result = saveFeedback(
      room,
      { userId, login, text, messageId: String(ev.message_id || msg.messageId || "") },
      at,
    );
    if (result === "duplicate") return json({ ok: true, reason: "duplicate", reply: "" });
    if (result === "minute_limit") return say(chatFeedbackMinuteText(login));
    if (result === "day_limit") return say(chatFeedbackDayText(login));
    pingFeedback(room, channel, origin, { login, text, at, test: fake });
    return say(chatFeedbackThanksText(login));
  }
  if (retired) return say(chatRetiredText(first, { origin, channel }));
  if (lootWord) {
    // The bot's chat path doesn't look up account ages (checkAccountAge runs only for other chat lines), so this one does.
    await checkAccountAge(room, ev.chatter_user_id);
    return json(sendBotLines(room, [lootCommand(room, channel, ev, origin, Date.now())], channel));
  }
  if (match.hitWord) {
    await checkAccountAge(room, ev.chatter_user_id);
    await bossHitCommand(room, channel, ev, origin, heardAt, Math.random, fake);
    return json({ ok: true, reason: "boss_hit", reply: "", replies: [] });
  }
  if (match.bossWord) {
    if (!boss) return say(BOSS_REFUSALS.modOnly);
    const opened: string[] = [];
    const why = await openBoss(room, channel, heardAt, fake ? opened : null);
    if (!why) return json({ ok: true, reason: "boss_opened", reply: opened[0] || "", replies: opened });
    return say(BOSS_OPEN_REFUSALS[why] || BOSS_REFUSALS.notSent);
  }
  if (custom) {
    // A reply the cap would drop doesn't start the cooldown or add to its counters.
    if (!botReplyRoom(room, Date.now())) return say(custom.name);
    const line = customReply(room, custom, ev, words, Date.now(), platform);
    if (!line) noteBotHeld(room, channel, "cooldown", { command: custom.name }, false);
    return say(line);
  }
  if (pairReset) {
    const actor = String(ev.chatter_user_login || "").slice(0, 48);
    if (!boss) return say("Only the broadcaster or a mod can use !resetpair.");
    if (!words[1] || !words[2]) return say("Type !resetpair @name @name to reset a pair's ranked duels.");
    const out = resetPair(room, channel, words[1], words[2], chatterId, actor);
    return say(
      out.ok
        ? `Ranked duels reset for ${out.a} and ${out.b}: ${typeof out.left === "number" ? out.left + " left this stream" : "no limit on this channel"}.`
        : out.reason === "profile_not_found"
          ? `@${normalizeUsername(String(out.missing || "").replace(/^@/, ""), platform)} has no saved fighter on this channel.`
          : "Pick two different fighters: !resetpair @name @name",
    );
  }
  if (charac) {
    if (!boss) return say("Only the broadcaster or a mod can review characters.");
    return say(characReply(room, channel, words, String(ev.chatter_user_login || "")));
  }
  if (dropWord) {
    if (!boss) return say("Only the broadcaster or a mod can use !drop.");
    // Opens at once, whenever the last drop was, and leaves the automatic drop's timer alone. The window opens once Twitch takes its line (openLootDrop), as the automatic drop does. Fake chat gets the line back.
    const opened: string[] = [];
    const why = await openLootDrop(room, channel, Date.now(), fake ? opened : null);
    if (!why) return json({ ok: true, reason: "loot_opened", reply: opened[0] || "", replies: opened });
    return say(
      why === "offline"
        ? "A loot drop can't open while the stream is offline."
        : why === "boss_open"
          ? BOSS_REFUSALS.dropDuringBoss
          : why === "unavailable"
            ? "A loot drop is still going. Try !drop again once it flies away."
            : "The loot drop didn't open: its line wasn't sent. Try !drop again.",
    );
  }
  // "!fray debug" (broadcaster, mods or the bot account): the bot's health in one line, as the admin page shows it.
  if (sub === "debug")
    return say(
      boss || chatterId === validUserId(msg.botId)
        ? botStatusLine(room, state, before, Date.now())
        : "PixFray debug: only the broadcaster or a mod can use !fray debug.",
    );
  const input = {
    action,
    userId: ev.chatter_user_id,
    username: ev.chatter_user_login,
    displayName: ev.chatter_user_name,
    target: chatTarget(words[1], platform),
    targetRaw: words[1] || "",
    ...(action === "give" ? { amount: String(words[2] || "").slice(0, 16) } : {}),
    messageId: String(ev.message_id || msg.messageId || ""),
  };
  // BOT_DEBUG (test site): the bot account also plays. "!fray spar" and "!fray e2e" replace the help reply.
  const botId = room.env?.BOT_DEBUG === "1" ? validUserId(msg.botId) : "";
  const mode = botId ? sub : "";
  let lines: string[];
  if (mode === "spar" || mode === "e2e")
    lines = await botDebug(room, channel, mode, { ev, words, botId, origin, subscriptionId });
  else if (
    !botId &&
    BOT_TARGET_ACTIONS[action] &&
    input.target &&
    (getProfileByUsername(room, input.target, state.config, platform)?.userId === validUserId(msg.botId) ||
      normalizeUsername(input.target, platform) === normalizeUsername(room.env?.BOT_LOGIN, platform)) // no saved profile yet: the login still names the bot
  ) {
    // The bot takes no dollars (bot fights use its fixed fighter, game.ts ensureBotFighter); the test site's sparring bot still plays.
    lines = [BOT_TARGET_ACTIONS[action]!]; // checked in the condition above
  } else {
    const since = room.readState(channel).revision;
    const out = await runCommand(room, channel, input, origin, {
      kind: fake ? "dev" : "bot",
      subscriptionId,
      botId: validUserId(msg.botId),
    });
    const expired = expiredLines(room, room.readState(channel), since);
    lines = [
      ...expired,
      legacyCommandReply(first, action, out.reply),
      ...(botId && validUserId(input.userId) !== botId
        ? await botAnswer(room, channel, input, out, { botId, origin, subscriptionId })
        : []),
    ];
    return json(sendBotLines(room, lines, channel, expired.length));
  }
  return json(sendBotLines(room, lines, channel));
}

// How many more command replies fit under the cap right now.
export function botReplyRoom(room: ChannelRoom, now: number): number {
  return Math.max(
    0,
    BOT_REPLIES_PER_30S - BOT_RESERVED_LINES - (room.botReplies || []).filter((at) => now - at < 30000).length,
  );
}

// The bot's reply lines that fit under BOT_REPLIES_PER_30S, as the Worker expects them: { reply, replies }. Replies to commands stop BOT_RESERVED_LINES short of the cap; the bot's own lines (results, expired challenges; the first `system` lines) may use the rest, so a chatter spamming commands can't crowd out who won.
export function sendBotLines(room: ChannelRoom, lines: string[], channel: string, system = 0) {
  const now = Date.now(),
    sent: string[] = [];
  room.botReplies = (room.botReplies || []).filter((at) => now - at < 30000);
  for (const [i, line] of lines.entries()) {
    if (!line) continue;
    if (room.botReplies.length >= BOT_REPLIES_PER_30S - (i < system ? 0 : BOT_RESERVED_LINES)) {
      if (i < system) continue;
      break;
    }
    room.botReplies.push(now);
    sent.push(line);
  }
  const cut = lines.filter(Boolean).length - sent.length;
  if (cut) noteBotHeld(room, channel, "reply_limit", { cut });
  if (!sent.length)
    return { ok: true, reason: lines.some(Boolean) ? "reply_limit" : "no_reply", reply: "", replies: sent };
  return { ok: true, reply: sent[0], replies: sent };
}

// One command played by the bot account (BOT_DEBUG), through the same path as a chat line.
export function botPlays(
  room: ChannelRoom,
  channel: string,
  bot: Profile,
  action: string,
  target: string,
  { origin, subscriptionId, kind = "bot", amount }: BotCtx & { kind?: string; amount?: unknown },
): Promise<CommandReply> {
  const input = {
    action,
    userId: bot.userId,
    username: bot.username,
    displayName: bot.displayName || bot.username,
    target,
    targetRaw: target ? "@" + target : "",
    ...(amount !== undefined ? { amount: String(amount) } : {}),
  };
  return runCommand(room, channel, input, origin, { kind, subscriptionId, botPlays: true, botId: bot.userId });
}

// Sparring partner (BOT_DEBUG): a challenge or rematch aimed at the bot is accepted, and dollars paid to it are paid back.
async function botAnswer(
  room: ChannelRoom,
  channel: string,
  input: JsonObject,
  out: CommandReply,
  ctx: BotCtx & { botId: string },
): Promise<string[]> {
  const bot = getProfile(room, ctx.botId, room.readState(channel).config);
  if (!bot) return [];
  const userId = validUserId(input.userId),
    platform = channelPlatform(channel) ?? "twitch";
  if (room.readState(channel).duels.some((d) => d.status === "pending" && d.a === userId && d.b === ctx.botId))
    return [(await botPlays(room, channel, bot, "accept", "", ctx)).reply];
  if (input.action === "give" && out.reason === "given" && normalizeUsername(input.target, platform) === bot.username) {
    const who = normalizeUsername(input.username, platform);
    return [(await botPlays(room, channel, bot, "give", who, { ...ctx, amount: input.amount })).reply];
  }
  return [];
}

// "!fray spar": the bot challenges whoever asked. "!fray e2e [@name]" (broadcaster, mods or the bot account): the bot plays every chat command once against @name (default: whoever asked) and posts which steps passed.
async function botDebug(
  room: ChannelRoom,
  channel: string,
  mode: string,
  { ev, words, botId, ...ctx }: BotCtx & { ev: Partial<ChatEvent>; words: string[]; botId: string },
): Promise<string[]> {
  const { origin } = ctx;
  const config = room.readState(channel).config,
    bot = getProfile(room, botId, config);
  const userId = validUserId(ev.chatter_user_id),
    username = normalizeUsername(ev.chatter_user_login, channelPlatform(channel) ?? "twitch");
  if (!bot)
    return [
      `PixFray debug: the bot account has no saved fighter here yet. Sign in as the bot at ${origin}/?channel=${channel} and save one.`,
    ];
  if (mode === "spar") {
    if (userId === botId)
      return ["PixFray debug: the bot can't spar with itself. Type !fray spar from another account."];
    return [(await botPlays(room, channel, bot, "challenge", username, ctx)).reply];
  }
  const allowed = userId === botId || userId === validUserId(ev.broadcaster_user_id) || ev.mod === true;
  if (!allowed) return ["PixFray debug: only the broadcaster or a mod can run !fray e2e."];
  const named = chatTarget(words[2], channelPlatform(channel) ?? "twitch");
  const opponent = named
    ? getProfileByUsername(room, named, config, channelPlatform(channel) ?? "twitch")
    : userId === botId
      ? null
      : getProfile(room, userId, config);
  if (!opponent)
    return [
      named
        ? `PixFray debug: @${named} has no saved fighter here.`
        : userId === botId
          ? "PixFray debug: name the opponent: !fray e2e @name"
          : `PixFray debug: @${username} has no saved fighter here. Save one at ${origin}/?channel=${channel}`,
    ];
  if (opponent.userId === botId) return ["PixFray debug: the opponent can't be the bot itself."];
  const e2e = { ...ctx, kind: "e2e" },
    results: { label: string; action: string; ok: boolean; reason: string; want: string[] }[] = [];
  const player = { B: bot, O: opponent };
  for (const [who, action, target, want, gate] of E2E_STEPS) {
    const actor = player[who],
      aimed = target ? player[target].username : "";
    const out = await botPlays(room, channel, actor, action, aimed, {
      ...e2e,
      amount: action === "give" ? 1 : undefined,
    });
    const ok = Boolean(out.reply) && want.includes(out.reason);
    const label =
      String(BOT_WORDS[action as BotAction] || action).replace(/^!/, "") +
      (aimed ? " @" + aimed : "") +
      (who === "O" ? " by " + opponent.username : "");
    results.push({ label, action, ok, reason: out.reason, want });
    // A rematch the game allowed leaves a challenge open; the opponent declines it so the run ends clean.
    if (action === "rematch" && out.reason === "challenge") await botPlays(room, channel, opponent, "decline", "", e2e);
    if (!ok && gate) break; // the steps after this one need its duel
  }
  const passed = results.filter((r) => r.ok).length,
    stopped = results.length < E2E_STEPS.length;
  const head =
    `PixFray e2e, ${bot.username} vs ${opponent.username}: ${passed} of ${E2E_STEPS.length} steps passed` +
    (stopped ? `, stopped early (a duel or cooldown between them is still running; try again in 30 s).` : ".");
  const parts = results.map((r) =>
    r.ok
      ? `${r.label} ok${r.reason !== r.action ? " (" + r.reason + ")" : ""}`
      : `FAIL ${r.label}: got ${r.reason || "no reply"}, want ${r.want.join("|")}`,
  );
  logRoomEvent(room, "command", `e2e ${bot.username} vs ${opponent.username}: ${passed}/${E2E_STEPS.length}`, {
    channel,
    via: "e2e",
    passed,
    steps: E2E_STEPS.length,
    results,
  });
  return [head, ...chatLines(parts, " · ", MAX_E2E_LINE)];
}

// The command itself, shared by the bot's chat path and the test site. source: { kind, subscriptionId }.
export async function runCommand(
  room: ChannelRoom,
  channel: string,
  input: JsonObject,
  origin: string,
  source: { kind: string; subscriptionId: string; botPlays?: boolean; botId?: string },
): Promise<CommandReply> {
  // includes() is true only for one of those strings
  const action = BOT_ACTIONS.includes(input.action as string) ? (input.action as string) : "";
  const userId = validUserId(input.userId),
    platform = channelPlatform(channel) ?? "twitch",
    username = normalizeUsername(input.username, platform),
    target = normalizeUsername(input.target, platform);
  const now = Date.now();
  const state0 = room.readState(channel);
  // Every command is logged with what came in, what the game decided and what the bot said.
  const done = (reply: string, reason: string, extra: JsonObject = {}): CommandReply => {
    logRoomEvent(
      room,
      "command",
      // the action as sent, whatever its type, reads as text in the log
      `${username || "?"} ${(input.action as string) || "?"}${target ? " @" + target : ""} -> ${reason}`,
      {
        channel,
        via: source.kind,
        user: username,
        userId,
        action: input.action,
        t: String(input.targetRaw || "").slice(0, 80),
        target,
        reason,
        reply,
        ...extra,
      },
    );
    return { reply, reason };
  };
  const answer = (result: GameResult, state: GameState, actorRegistered = true) =>
    chatReplyText({ result, state, actorId: userId, action, target, origin, now, actorRegistered });
  if (!action) return done(`Lost in the arena? Type ${BOT_WORDS.help}`, "unknown_action");
  if (!userId || !username)
    return done(
      "PixFray: this command is missing sender details. Copy it again from the admin page.",
      "missing_sender",
    );
  const quick = QUICK_COMMANDS[action];
  if (quick) {
    // the sender's name as sent; short() reads it through String()
    const who = (input.displayName as string) || username;
    const out = await quick(room, { channel, userId, username, who, target, amount: input.amount, origin, now });
    return done(out.reply, out.reason, out.extra);
  }
  if (!state0.chat.connected || state0.chat.subscriptionId !== source.subscriptionId)
    return done(answer({ ok: false, reason: "chat_offline" }, state0), "chat_offline");
  if (action === "challenge" && !target)
    return done(answer({ ok: false, reason: "target_required" }, state0), "target_required");
  const messageId = source.kind + ":" + (String(input.messageId || "").slice(0, 60) || randomHex().slice(0, 24));
  const msg: BotMessage = {
    messageId,
    timestamp: now,
    quick: true,
    // The test site's bot account plays its own commands although its login is a known chat bot.
    ...(room.env?.BOT_DEBUG === "1" && source.botPlays ? { botPlays: true } : {}),
    ...(source.botId ? { botId: source.botId } : {}),
    subscription: { id: source.subscriptionId },
    event: {
      chatter_user_id: userId,
      chatter_user_login: username,
      chatter_user_name: String(input.displayName || username).slice(0, 48),
      message_id: messageId,
      message: { text: chatCommandText(action, target) },
    },
  };
  await checkAccountAge(room, userId);
  const result = processChatMessage(
    room,
    channel,
    msg,
    Date.now(),
    await streamNews(room, channel, msg.event?.message?.text, now),
  );
  if (result.visible) room.broadcast(result.state);
  if (result.changed) await room.scheduleAlarm(result.state);
  const r = result.result || ({} as GameResult); // processChatMessage always has a result; {} only guards against none
  if (r.reason === "quick_duel" || r.reason === "duel_completed") room.checkSavedProfiles(result.state, r.duelId);
  const actorRegistered =
    r.reason !== "ranked_sign_in_required" ||
    room.ctx.storage.sql.exec("SELECT 1 FROM profiles WHERE user_id = ?", userId).toArray().length > 0;
  const reply =
    r.reason === "duel_limit" && !duelLimitNoticeDue(room, now) ? "" : answer(r, result.state, actorRegistered);
  return done(
    reply,
    r.reason || (r.ok ? action : "error"),
    r.swings
      ? {
          duelId: r.duelId,
          // a crit is "x", other outcomes their first letter (each outcome is a non-empty word)
          swings: r.swings.map((s) => s.die + (s.outcome === "crit" ? "x" : s.outcome[0]!)).join(" "),
        }
      : {},
  );
}

// The duel-limit line goes out at most once every 10 minutes per room. The time is kept in bot_status (not memory), so a room that hibernates still counts it; the refusals in between stay silent and don't write it.
function duelLimitNoticeDue(room: ChannelRoom, now: number): boolean {
  const sql = room.ctx.storage.sql;
  const last = sql.exec<{ duel_limit_at: number }>("SELECT duel_limit_at FROM bot_status WHERE id = 1").toArray()[0];
  if (now - (last?.duel_limit_at ?? 0) < 600_000) return false;
  sql.exec("UPDATE bot_status SET duel_limit_at = ? WHERE id = 1", now);
  return true;
}

// A reply the room didn't send. Logged as a warning at most once a minute per reason (cooldowns aren't logged).
function noteBotHeld(room: ChannelRoom, channel: string, reason: string, context: JsonObject = {}, log = true): void {
  const now = Date.now(),
    last = (room.heldLogged ||= {});
  room.ctx.storage.sql.exec("UPDATE bot_status SET held_at = ?, held_reason = ? WHERE id = 1", now, reason);
  count(room, "bot_held");
  count(room, "bot_held_" + reason);
  trace(room, "chat", "bot held: " + reason, { channel, reason, ...context }, false);
  if (!log || now - (last[reason] || 0) < 60_000) return;
  last[reason] = now;
  logRoomEvent(room, "warn", "bot reply held back: " + reason, { channel, via: "bot", reason, ...context });
}

// What Twitch said about the bot's lines ({sent, reason} each, from sendChatMessage). A dropped or failed line is logged as a warning with Twitch's reason; sent lines only update the status.
export function noteBotSent(
  room: ChannelRoom,
  channel: string,
  results: (Partial<SendResult> | null | undefined)[],
  via = "reply",
): void {
  const sql = room.ctx.storage.sql,
    now = Date.now();
  for (const r of results) {
    if (r?.sent === true) {
      sql.exec("UPDATE bot_status SET sent_at = ?, sent_total = sent_total + 1 WHERE id = 1", now);
      count(room, "bot_sent");
      trace(room, "chat", "bot " + via + " sent", { channel, via });
      continue;
    }
    count(room, "bot_failed");
    const reason = String(r?.reason || "unknown").slice(0, 200);
    sql.exec(
      "UPDATE bot_status SET failed_at = ?, failed_total = failed_total + 1, failed_reason = ? WHERE id = 1",
      now,
      reason,
    );
    logRoomEvent(room, "warn", "bot " + via + " dropped: " + botDropText(reason), { channel, via: "bot", reason });
  }
}

// "!fray debug": the health line, from the status before this command was heard.
function botStatusLine(
  room: ChannelRoom,
  state: GameState,
  s: ReturnType<ChannelRoom["botStatus"]>,
  now: number,
): string {
  const ago = (at: number) => (at ? agoText(now - at) : "never");
  const every = Number(state.config.reminderMin) || 0,
    due = nextReminderAt(room);
  const next = due ? `, next in ${agoText(Math.max(0, due - now))}` : "";
  return [
    "PixFray debug: chat " + (state.chat.connected ? "connected" : "not connected"),
    "last command " + (s.heard ? s.heard + " " + ago(s.heardAt) : "never"),
    `replies ${s.sent} sent, ${s.failed} dropped` +
      (s.failedAt ? ` (last drop ${ago(s.failedAt)}: ${botDropText(s.failedReason)})` : ""),
    `${s.recent}/${s.cap} replies in 30 s`,
    s.heldAt ? `last held back ${ago(s.heldAt)}: ${s.heldReason}` : "",
    "reminder " +
      (every ? `every ${every} min` + (timersParked(room) ? ", waits until the stream is live" : next) : "off"),
  ]
    .filter(Boolean)
    .join(" · ");
}

// The bot's text commands and counters, for the admin page.
export function botCommands(room: ChannelRoom) {
  const sql = room.ctx.storage.sql;
  return {
    commands: sql.exec<{ name: string; reply: string }>("SELECT name, reply FROM bot_commands ORDER BY name").toArray(),
    counters: sql.exec<{ name: string; value: number }>("SELECT name, value FROM bot_counters ORDER BY name").toArray(),
    max: MAX_BOT_COMMANDS,
  };
}

// Admin page: saveCommand {name, reply, oldName?}, deleteCommand {name}, setCounter {name, value}. A name can't be a PixFray command's (the bot's words, !challenge and !pay). A counter first used in a reply starts at 0.
export function editBotCommands(
  room: ChannelRoom,
  channel: string,
  action: string,
  payload: JsonObject,
  actorName: string,
) {
  const sql = room.ctx.storage.sql;
  if (action === "setCounter") {
    const name = counterName(payload.name),
      value = Number(payload.value);
    if (!name) return { ok: false, reason: "invalid_counter_name" };
    if (!Number.isInteger(value) || value < 0 || value > MAX_COUNTER)
      return { ok: false, reason: "invalid_counter_value" };
    sql.exec(
      "INSERT INTO bot_counters (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value",
      name,
      value,
    );
    logRoomEvent(room, "command", `${actorName} counter ${name} = ${value}`, { channel, action });
    return { ok: true, reason: "counter_saved" };
  }
  const name = commandName(payload.name);
  if (!name) return { ok: false, reason: "invalid_command_name" };
  if (action === "deleteCommand") {
    sql.exec("DELETE FROM bot_commands WHERE name = ?", name);
    logRoomEvent(room, "command", `${actorName} deleted ${name}`, { channel, action });
    return { ok: true, reason: "command_deleted" };
  }
  const reply = commandReplyText(payload.reply);
  if (!reply) return { ok: false, reason: "empty_command_reply" };
  if (reply.length > MAX_COMMAND_REPLY) return { ok: false, reason: "command_reply_too_long" };
  // !challenge was the old word for !fight, and the legacy words stay taken; retired words stay free.
  const taken = new Set([
    "!pay",
    "!challenge",
    "!feedback",
    ...Object.values(BOT_WORDS),
    ...Object.keys(BOT_LEGACY_WORDS),
  ]);
  const oldName = commandName(payload.oldName);
  const exists = sql.exec("SELECT 1 FROM bot_commands WHERE name = ?", name).toArray().length > 0;
  // !loot and !drop are PixFray's where loot drops run, but one saved before that still wins, so it stays editable.
  if (lootRuns(room.env, channel) && !exists) taken.add("!loot").add("!drop");
  if (bossRuns(room.env, channel) && !exists) taken.add("!boss").add("!hit");
  if (taken.has(name)) return { ok: false, reason: "command_name_taken" };
  if (exists && oldName !== name) return { ok: false, reason: "command_exists" };
  const total = sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM bot_commands").toArray()[0]!.n; // COUNT(*) always returns one row
  if (!exists && !oldName && total >= MAX_BOT_COMMANDS) return { ok: false, reason: "too_many_commands" };
  if (oldName && oldName !== name) sql.exec("DELETE FROM bot_commands WHERE name = ?", oldName);
  sql.exec(
    "INSERT INTO bot_commands (name, reply, updated_at, updated_by) VALUES (?, ?, ?, ?) ON CONFLICT(name) DO UPDATE SET reply = excluded.reply, updated_at = excluded.updated_at, updated_by = excluded.updated_by",
    name,
    reply,
    Date.now(),
    actorName,
  );
  for (const counter of replyCounters(reply))
    sql.exec("INSERT OR IGNORE INTO bot_counters (name, value) VALUES (?, 0)", counter);
  logRoomEvent(room, "command", `${actorName} saved ${name}`, { channel, action });
  const longest = replyWorstCase(reply);
  return {
    ok: true,
    reason: "command_saved",
    name,
    ...(longest > MAX_CHAT_LINE ? { warning: "reply_may_be_cut", longest, max: MAX_CHAT_LINE } : {}),
  };
}

// A text command's reply, or "" during its cooldown (COMMAND_COOLDOWN_MS for everyone, COMMAND_USER_COOLDOWN_MS per chatter). Counters change only when the reply is sent.
export function customReply(
  room: ChannelRoom,
  row: { name: string; reply: string },
  ev: Partial<ChatEvent>,
  words: string[],
  now: number,
  platform: PlatformId = "twitch",
): string {
  const user = String(ev.chatter_user_id || ""),
    cool = (room.commandCooldowns ||= new Map());
  if (now < (cool.get(row.name) || 0) || now < (cool.get(row.name + " " + user) || 0)) return "";
  if (cool.size > 500) for (const [key, until] of cool) if (until <= now) cool.delete(key);
  cool.set(row.name, now + COMMAND_COOLDOWN_MS);
  cool.set(row.name + " " + user, now + COMMAND_USER_COOLDOWN_MS);
  const sql = room.ctx.storage.sql;
  return fitChatLine(
    renderCommandReply(row.reply, {
      user: String(ev.chatter_user_name || ev.chatter_user_login || ""),
      toUser: words[1] || "",
      platform,
      count: (name, add) =>
        add
          ? sql
              .exec<{ value: number }>(
                "INSERT INTO bot_counters (name, value) VALUES (?, 1) ON CONFLICT(name) DO UPDATE SET value = MIN(value + 1, ?) RETURNING value",
                name,
                MAX_COUNTER,
              )
              .toArray()[0]!.value // RETURNING gives the upserted row
          : (sql.exec<{ value: number }>("SELECT value FROM bot_counters WHERE name = ?", name).toArray()[0]?.value ??
            0),
    }),
  );
}

// A saved fighter's Twitch account age, asked once (again after ACCOUNT_RETRY_MS while Twitch doesn't answer).
export async function checkAccountAge(room: ChannelRoom, userId: unknown): Promise<void> {
  const id = validUserId(userId),
    sql = room.ctx.storage.sql,
    now = Date.now();
  if (!id || !room.env?.TWITCH_CLIENT_ID) return;
  const row = sql
    .exec<Pick<ProfileTable, "account_created_at" | "account_checked_at">>(
      "SELECT account_created_at, account_checked_at FROM profiles WHERE user_id = ?",
      id,
    )
    .toArray()[0];
  if (!row || row.account_created_at > 0 || now - row.account_checked_at < ACCOUNT_RETRY_MS) return;
  sql.exec("UPDATE profiles SET account_checked_at = ? WHERE user_id = ?", now, id);
  try {
    const at = await room.lookupAccount(id);
    if (at > 0) sql.exec("UPDATE profiles SET account_created_at = ? WHERE user_id = ?", at, id);
  } catch (error) {
    // anything can be thrown
    logRoomEvent(room, "warn", `account age lookup failed: ${errorText(error, 80)}`, { userId: id });
  }
}

// Of these user ids, the ones whose Twitch account is younger than NEW_ACCOUNT_MS. Unknown ages count as old.
export function newAccounts(room: ChannelRoom, ids: unknown[], now: number): string[] {
  const list = [...new Set(ids.map(validUserId).filter(Boolean))];
  if (!list.length) return [];
  return room.ctx.storage.sql
    .exec<{ user_id: string }>(
      `SELECT user_id FROM profiles WHERE account_created_at > ? AND user_id IN (${list.map(() => "?").join(", ")})`,
      now - NEW_ACCOUNT_MS,
      ...list,
    )
    .toArray()
    .map((r) => r.user_id);
}

// One channel.chat.message: a presence update, plus a game command when it parses as one (no replies; rejects logged).
export function processChatMessage(
  room: ChannelRoom,
  channel: string,
  msg: BotMessage,
  now: number,
  stream?: { id: string; startedAt: number } | null,
): ChatOutcome {
  const ev: Partial<ChatEvent> = msg.event && typeof msg.event === "object" ? msg.event : {};
  const platform = channelPlatform(channel) ?? "twitch";
  const userId = validUserId(ev.chatter_user_id);
  const username = normalizeUsername(ev.chatter_user_login, platform);
  const displayName = String(ev.chatter_user_name || username)
    .trim()
    .slice(0, 48);
  const textValue = String(ev.message?.text || "").slice(0, 512);
  const color = /^#[0-9a-f]{6}$/i.test(ev.color || "") ? ev.color!.toUpperCase() : ""; // test() passed, so it is set
  const subscriptionId = String(msg.subscription?.id || "");
  let since = 0;
  const outcome = room.transaction((): ChatOutcome => {
    let state = room.readState(channel);
    since = state.revision;
    if (!subscriptionId || subscriptionId !== state.chat.subscriptionId)
      return { state, result: { ok: false, reason: "unknown_subscription" }, changed: false, visible: false };
    const steps: ReduceOutput[] = [];
    const step = (event: GameEvent) => {
      const r = reduceGame(state, event, now);
      state = r.state;
      steps.push(r);
      return r;
    };
    // Twitch only notifies enabled subscriptions, so a notification also confirms a pending one.
    if (!state.chat.connected) step({ type: "chat_verified", subscriptionId });
    let main: { result: GameResult } | null = null;
    if (!userId || !platformLoginPattern(platform).test(username) || !displayName)
      main = { result: { ok: false, reason: "invalid_event" } };
    else if (CHAT_BOTS.has(username) && msg.botPlays !== true) main = { result: { ok: false, reason: "chat_bot" } };
    else {
      const userProfile = getProfile(room, userId, state.config);
      // Registered players keep their saved look; other chatters take their Twitch name color.
      const profile = userProfile
        ? { ...userProfile, username, displayName }
        : { userId, username, displayName, ...(color ? { color } : {}) };
      const parsed = parseGameCommand(textValue, platform);
      if (parsed) {
        const lastId =
          parsed.action === "rematch"
            ? state.players.find((p) => p.userId === userId)?.lastOpponentId || userProfile?.lastOpponentId
            : "";
        // The PixFray bot (a bot delivery on a bot channel names its account): its fixed fighter comes from botFighter.
        const botId = validUserId(msg.botId);
        const botLogin = normalizeUsername(room.env?.BOT_LOGIN, platform);
        const botFighter =
          room.env?.CHAT_BOT === "1" && botId && botLogin ? { userId: botId, username: botLogin } : undefined;
        const found = parsed.target
          ? getProfileByUsername(room, parsed.target, state.config, platform)
          : lastId
            ? getProfile(room, lastId, state.config)
            : null;
        // The bot's saved profile never stands in for its fixed fighter (game.ts ensureBotFighter).
        const targetProfile = botFighter && found?.userId === botFighter.userId ? null : found;
        const challengers = state.duels.filter((d) => d.status === "pending" && d.b === userId).map((d) => d.a);
        const young = newAccounts(room, [userId, targetProfile?.userId, lastId, ...challengers], now);
        main = step({
          type: "command",
          platform,
          messageId: String(ev.message_id || msg.messageId).slice(0, 64),
          userId,
          username,
          displayName,
          text: textValue,
          timestamp: Number(msg.timestamp),
          profile,
          targetProfile,
          newAccounts: young,
          ...(botFighter ? { botFighter } : {}),
          quick: msg.quick === true,
          rolls: Array.from({ length: QUICK_ROLLS }, () => Math.random()), // 6 slots of 24 (settleQuickDuel)
          ...(stream !== undefined ? { stream } : {}),
        });
        if (!main.result.ok && main.result.reason !== "duplicate")
          step({
            type: "command_rejected",
            userId,
            command: parsed.action,
            reason: main.result.reason,
            retryAt: main.result.retryAt,
          });
      } else {
        const active = state.players.find((item) => item.userId === userId);
        const fresh =
          active &&
          now - active.lastSeen < PRESENCE_REFRESH_MS &&
          active.displayName === displayName &&
          (userProfile || !color || active.color === color);
        if (!fresh) main = step({ type: "presence", userId, username, displayName, profile });
      }
      const updated = state.players.find((item) => item.userId === userId);
      if (
        updated?.registered &&
        userProfile &&
        (updated.username !== userProfile.username || updated.displayName !== userProfile.displayName)
      )
        upsertProfile(room, updated);
      if (main?.result?.reason === "duel_completed" || main?.result?.reason === "quick_duel") {
        const duel = state.duels.find((item) => item.id === main!.result.duelId); // checked in the condition above
        for (const id of duel ? [duel.a, duel.b] : []) {
          const participant = state.players.find((item) => item.userId === id);
          if (participant?.registered && !participant.bot) upsertProfile(room, participant);
        }
      }
    }
    let changed = settleDuels(room, state, now) || steps.some((r) => r.changed);
    if (changed || now - (Number(state.chat.lastSeen) || 0) >= LAST_SEEN_WRITE_MS) {
      state.chat.lastSeen = now;
      room.writeState(state);
      changed = true;
    }
    return {
      state,
      result: main?.result || { ok: true, reason: "presence_fresh" },
      changed,
      visible: steps.some((r) => r.visible),
    };
  });
  if (outcome.changed) room.traceEvents(channel, outcome.state, since);
  return outcome;
}

// The lines the bot says by itself for events after revision `since` (chatEventText: an expired challenge, a fight that ran out of time in line, a queued fight's turn), on a channel the bot reads. Each is said once: the alarm and a later command can both notice the same one.
function expiredLines(room: ChannelRoom, state: GameState, since: number): string[] {
  since = Math.min(since, room.unsaidSince ?? since); // a page read can notice one first, and it says nothing itself
  room.unsaidSince = undefined;
  if (!room.botSource(state)) return [];
  room.expiredSaid ||= new Set();
  const lines: string[] = [];
  const name = (id: string) => fighterName(room, state, id);
  for (const e of state.events) {
    if (Number(e.id) <= since || room.expiredSaid.has(e.id)) continue;
    const line = chatEventText(e, name, state.config.challengeTimeoutMs, state.config.botCompact);
    if (!line) continue;
    room.expiredSaid.add(e.id);
    lines.push(line);
  }
  if (room.expiredSaid.size > 200) room.expiredSaid = new Set([...room.expiredSaid].slice(-100));
  return lines;
}

// Posts the expired-challenge lines from the alarm as the bot (there is no chat line to answer), under the reply cap.
export async function postExpired(room: ChannelRoom, channel: string, since: number): Promise<void> {
  const state = room.readState(channel),
    lines = expiredLines(room, state, since);
  if (!lines.length || state.config.botEnabled === false) return;
  const sender = botSender(room);
  if (!sender) return;
  for (const message of sendBotLines(room, lines, channel, lines.length).replies)
    noteBotSent(room, channel, [(await sendAsBot(room, sender, message, channel)).out]);
}

// A queued fight's turn waits while a result line is due or fewer than 2 bot replies fit under the cap.
export function queueHeld(room: ChannelRoom, state: GameState, now: number): boolean {
  return room.botSource(state) && (room.dueResults(state, now).length > 0 || botReplyRoom(room, now) < 2);
}

// Opens the next queued fight's turn from the alarm, after the result lines have gone out, and posts its call line.
export async function postQueueTurn(room: ChannelRoom, channel: string, now: number): Promise<void> {
  const state = room.readState(channel);
  if (!state.queue.length || queueHeld(room, state, now)) return;
  const since = state.revision;
  const out = room.advance(channel, { type: "tick", openQueue: true }, now);
  if (out.visible) room.broadcast(out.state);
  await postExpired(room, channel, since);
}

// Loot drops (server/loot.ts). One window at a time: lootOpen says whether one is open, openLootWindow opens one.
function lootOpen(room: ChannelRoom, now: number): boolean {
  const row = room.ctx.storage.sql
    .exec<{ closes_at: number }>("SELECT closes_at FROM loot_drop WHERE id = 1")
    .toArray()[0];
  return Boolean(row && row.closes_at > now);
}
// A new drop waits while a window is open or closed but not yet summed (closes_at), a summary is owed to chat, or an open line is in flight (opening_at; one older than LOOT_OPEN_STALE_MS was left by a restart and counts as cleared).
export function lootPending(room: ChannelRoom, now: number): boolean {
  const row = room.ctx.storage.sql
    .exec<{ closes_at: number; opening_at: number; summary: string | null }>(
      "SELECT closes_at, opening_at, summary FROM loot_drop WHERE id = 1",
    )
    .toArray()[0];
  return Boolean(
    row &&
    (row.closes_at !== 0 ||
      row.summary !== null ||
      (row.opening_at !== 0 && now - row.opening_at < LOOT_OPEN_STALE_MS)),
  );
}
// Reserves the open before its line goes out. Checked and set in one transaction, so a concurrent !drop or alarm refuses. "" when reserved, else "unavailable" (a window, summary or open line is pending).
function reserveLootOpen(room: ChannelRoom, now: number): string {
  return room.transaction((): string => {
    if (lootPending(room, now)) return "unavailable";
    if (bossPending(room, now)) return "boss_open";
    room.ctx.storage.sql.exec("UPDATE loot_drop SET opening_at = ? WHERE id = 1", now);
    return "";
  });
}
// Opens a window of config.lootWindowSec and empties the rolls of the drop before. Sync; the caller holds the reservation. fake: opened from the test site's fake chat, so its summary is never posted (postLootClose).
function openLootWindow(room: ChannelRoom, channel: string, now: number, fake: boolean): void {
  const sql = room.ctx.storage.sql;
  sql.exec(
    "UPDATE loot_drop SET closes_at = ?, opening_at = 0, opened_at = ?, fake = ? WHERE id = 1",
    now + room.readState(channel).config.lootWindowSec * 1000,
    now,
    fake ? 1 : 0,
  );
  sql.exec("DELETE FROM loot_roll");
  sql.exec("DELETE FROM loot_closed");
}

// !loot: one roll per fighter per open window, answered with what it won. With no drop open, each viewer is told so once until the next drop opens (loot_closed), whether or not they rolled in the last one. In a window, a viewer who can't roll (a new account, no fighter) is told why once (a marker row, LOOT_MARKERS). Any further !loot is silent. The roll, the reward and the roll row commit together.
function lootCommand(room: ChannelRoom, channel: string, ev: Partial<ChatEvent>, origin: string, now: number): string {
  const userId = validUserId(ev.chatter_user_id),
    username = normalizeUsername(ev.chatter_user_login, channelPlatform(channel) ?? "twitch");
  if (!userId || !username) return "";
  const sql = room.ctx.storage.sql;
  // outcome: why a !loot paid nothing, logged after the transaction (a paid roll logs itself, with what it paid).
  type Said = { line: string; outcome: string };
  const said = room.transaction((): Said => {
    if (!lootOpen(room, now)) {
      if (sql.exec("SELECT 1 FROM loot_closed WHERE user_id = ?", userId).toArray().length)
        return { line: "", outcome: "closed_again" };
      sql.exec("INSERT INTO loot_closed (user_id) VALUES (?)", userId);
      return { line: lootClosedText(username), outcome: "closed" };
    }
    if (sql.exec("SELECT 1 FROM loot_roll WHERE user_id = ?", userId).toArray().length)
      return { line: "", outcome: "already_rolled" };
    // The viewer's one reply for this drop: a marker row that pays nothing and is left out of the summary, so their next !loot in it is silent (the check above).
    const mark = (outcome: (typeof LOOT_MARKERS)[number], line: string): Said => {
      sql.exec(
        "INSERT INTO loot_roll (user_id, login, outcome, kind, item_id, dollars, rolled_at) VALUES (?, ?, ?, '', '', 0, ?)",
        userId,
        username,
        outcome,
        now,
      );
      return { line, outcome };
    };
    const config = room.readState(channel).config;
    // A Twitch account younger than NEW_ACCOUNT_MS rolls nothing (duels pay it nothing either).
    if (newAccounts(room, [userId], now).length) return mark("new_account", lootNewAccountText(username));
    if (!getProfile(room, userId, config)) return mark("no_fighter", noFighter(username, true, origin, channel));
    // The broadcaster's own !loot rolls with the channel's streamer luck.
    const luck = userId === validUserId(ev.broadcaster_user_id) ? config.lootStreamerLuck : 0;
    const roll = rollLoot(Math.random, owned(room, userId), config, luck);
    const kind = roll.outcome === "cosmetic" ? roll.kind : "",
      id = roll.outcome === "cosmetic" ? roll.id : "",
      dollars = roll.outcome === "cosmetic" ? 0 : roll.dollars;
    let credited = 0; // the dollars the wallet gained, after MAX_DOLLARS (logged)
    if (roll.outcome === "cosmetic") {
      if (ownsItem(room, userId, kind, id)) return { line: "", outcome: "owned_item" };
      sql.exec(
        "INSERT INTO owned_items (user_id, kind, item_id, price, bought_at, roll) VALUES (?, ?, ?, ?, ?, '')",
        userId,
        kind,
        id,
        roll.price,
        now,
      );
    } else {
      const before =
        sql.exec<{ dollars: number }>("SELECT dollars FROM profiles WHERE user_id = ?", userId).toArray()[0]?.dollars ??
        0;
      sql.exec("UPDATE profiles SET dollars = MIN(?, dollars + ?) WHERE user_id = ?", MAX_DOLLARS, dollars, userId);
      const after =
        sql.exec<{ dollars: number }>("SELECT dollars FROM profiles WHERE user_id = ?", userId).toArray()[0]?.dollars ??
        before;
      credited = Math.max(0, after - before);
    }
    sql.exec(
      "INSERT INTO loot_roll (user_id, login, outcome, kind, item_id, dollars, rolled_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      userId,
      username,
      roll.outcome,
      kind,
      id,
      dollars,
      now,
    );
    logRoomEvent(room, "command", username + " loot -> " + roll.outcome, {
      channel,
      action: "loot",
      userId,
      outcome: roll.outcome,
      kind,
      id,
      dollars: credited,
      ...(luck ? { luck } : {}),
    });
    const label = roll.outcome === "cosmetic" ? (cosmeticItem(kind, id)?.label ?? id) : "";
    return { line: lootClaimText(username, roll, label, config.botCompact), outcome: "" };
  });
  if (said.outcome)
    logRoomEvent(room, "command", username + " loot -> " + said.outcome, {
      channel,
      action: "loot",
      userId,
      outcome: said.outcome,
    });
  else sendLootShow(room, channel); // a paying roll: open overlays show the grab
  return said.line;
}

// The rolls of the last drop that paid (markers left out), oldest first, with each cosmetic's label.
function paidRolls(room: ChannelRoom) {
  return room.ctx.storage.sql
    .exec<{ user_id: string; login: string; outcome: string; kind: string; item_id: string; dollars: number }>(
      `SELECT user_id, login, outcome, kind, item_id, dollars FROM loot_roll WHERE outcome NOT IN (${LOOT_MARKERS.map((m) => `'${m}'`).join(", ")}) ORDER BY rolled_at, rowid`,
    )
    .toArray()
    .map((r) => {
      const item = cosmeticItem(r.kind, r.item_id);
      return { ...r, label: item?.label ?? r.item_id, loot: Boolean(item?.loot) };
    });
}

// The drop as overlays show it (LootShow): nothing while no window is open or when the channel's lootOverlay is off.
export function lootShow(room: ChannelRoom, config: GameState["config"]): LootShow {
  const row = room.ctx.storage.sql
    .exec<{ closes_at: number; opened_at: number }>("SELECT closes_at, opened_at FROM loot_drop WHERE id = 1")
    .toArray()[0];
  if (!row?.closes_at || config.lootOverlay === false) return { openedAt: 0, closesAt: 0, grabs: [] };
  const grabs = paidRolls(room).map((r) => ({ userId: r.user_id, login: r.login, prize: lootPrize(r) }));
  return { openedAt: row.opened_at, closesAt: row.closes_at, grabs };
}
function sendLootShow(room: ChannelRoom, channel: string): void {
  room.sendLive({ type: "loot", ...lootShow(room, room.readState(channel).config) });
}

// Closes an open window: its summary becomes owed to chat (kept in loot_drop.summary until Twitch takes it), then posts what is due. Returns true when a summary line went out. closes_at clears in the same transaction, so the close runs once.
export async function postLootClose(room: ChannelRoom, channel: string, now: number): Promise<boolean> {
  const sql = room.ctx.storage.sql;
  const drop = sql
    .exec<{ closes_at: number; fake: number }>("SELECT closes_at, fake FROM loot_drop WHERE id = 1")
    .toArray()[0];
  const closesAt = drop?.closes_at ?? 0;
  if (closesAt && now >= closesAt) {
    // First, as before: a throw while the summary is built can't leave the window due (the alarm would re-arm at once).
    sql.exec("UPDATE loot_drop SET closes_at = 0 WHERE id = 1");
    sendLootShow(room, channel); // overlays: the chest flies away
    const rows = paidRolls(room);
    // When the next automatic drop is due, in whole minutes (at least 1); none when no timer is set or it is parked.
    const nextAt = nextDropAt(room);
    const backIn = nextAt ? Math.max(1, Math.ceil((nextAt - now) / 60_000)) : null;
    // As postExpired: with the bot off it posts nothing.
    const summary = room.readState(channel).config.botEnabled === false ? null : lootSummary(rows, backIn);
    // A drop opened from fake chat: its summary goes to the room log only, never to Twitch.
    if (summary && drop?.fake)
      logRoomEvent(room, "command", "fake chat loot summary (not posted): " + summary, { channel, via: "loot" });
    else if (summary)
      sql.exec("UPDATE loot_drop SET summary = ?, summary_since = ?, summary_next = ? WHERE id = 1", summary, now, now);
  }
  return postLootSummary(room, channel, now);
}

// Posts the owed summary once it is due. Twitch takes it, or it is tried again every LOOT_SUMMARY_RETRY_MS until LOOT_SUMMARY_GIVE_UP_MS after the close, then it is dropped with a warning. Returns true when the line went out.
async function postLootSummary(room: ChannelRoom, channel: string, now: number): Promise<boolean> {
  const sql = room.ctx.storage.sql;
  const owed = sql
    .exec<{ summary: string | null; summary_since: number; summary_next: number }>(
      "SELECT summary, summary_since, summary_next FROM loot_drop WHERE id = 1",
    )
    .toArray()[0];
  if (!owed || owed.summary === null || now < owed.summary_next) return false;
  const clear = (): void => {
    sql.exec("UPDATE loot_drop SET summary = NULL, summary_since = 0, summary_next = 0 WHERE id = 1");
  };
  // The channel or its bot was turned off since the drop opened: nothing posts.
  if (!(await botMayPost(room, channel)) || room.readState(channel).config.botEnabled === false) {
    clear();
    return false;
  }
  const sender = botSender(room);
  let sent = false;
  if (sender) {
    const { replies } = sendBotLines(room, [owed.summary], channel, 1);
    for (const message of replies) {
      const { out } = await sendAsBot(room, sender, message, channel);
      noteBotSent(room, channel, [out], "loot");
      if (out.sent) sent = true;
    }
  }
  if (sent) {
    clear();
    return true;
  }
  if (now - owed.summary_since >= LOOT_SUMMARY_GIVE_UP_MS) {
    clear();
    logRoomEvent(room, "warn", "loot summary dropped: not sent after 3 minutes", { channel, via: "loot" });
    return false;
  }
  sql.exec("UPDATE loot_drop SET summary_next = ? WHERE id = 1", now + LOOT_SUMMARY_RETRY_MS);
  return false;
}

// Opens a drop's window with its line, posted as the bot (the automatic drop and !drop). The open is reserved before the line
// goes out (reserveLootOpen); the window opens only once Twitch accepts the line, and the alarm is set for its close. Returns
// "" when it opened, else "offline" (Twitch says the channel isn't live), "unavailable" (a window, summary or open line is
// pending) or "not_sent" (no reply slot, or Twitch refused the line). fake (a !drop from the test site's fake chat): the open line is pushed onto it
// instead of going to Twitch, and the window opens as fake.
// Whether this open still holds its reservation (stamp), rather than one a later open took over after it went stale.
function ownsLootOpen(room: ChannelRoom, stamp: number): boolean {
  return (
    room.ctx.storage.sql.exec<{ opening_at: number }>("SELECT opening_at FROM loot_drop WHERE id = 1").toArray()[0]
      ?.opening_at === stamp
  );
}
// Exported for tests: `clock` stamps the reservation and, after the line is sent, opens the window; `now` is the caller's time.
export async function openLootDrop(
  room: ChannelRoom,
  channel: string,
  now: number,
  fake: string[] | null = null,
  clock: () => number = Date.now,
): Promise<string> {
  const sender = fake ? null : botSender(room);
  if (!fake && !sender) return "unavailable";
  if (!(await lootLive(room, channel, now))) return "offline";
  if (!fake && !(await botMayPost(room, channel))) return "unavailable";
  // The bot can go off during the lookups. A saved custom !loot answers instead of the claim, so nobody could take a drop.
  const botOn = fake || (botSender(room) && room.readState(channel).config.botEnabled !== false);
  if (!botOn || customLoot(room)) return "unavailable";
  // Read after the live lookup: an older stamp would look stale early and let a later open take this one over.
  const stamp = clock();
  const refused = reserveLootOpen(room, stamp);
  if (refused) return refused;
  let why = "not_sent";
  try {
    const openConfig = room.readState(channel).config;
    const { replies } = sendBotLines(room, [lootOpenText(openConfig.lootWindowSec, openConfig.botCompact)], channel, 1);
    if (replies.length && sender) {
      const { out, failed } = await sendAsBot(room, sender, replies[0]!, channel); // checked non-empty above
      noteBotSent(room, channel, [out], "loot");
      if (!failed && out.sent) why = "";
    } else if (replies.length && fake) {
      fake.push(replies[0]!); // checked non-empty above
      why = "";
    }
    if (!why) {
      // A send slower than LOOT_OPEN_STALE_MS can see its reservation taken by a later open: then this one opens nothing.
      if (ownsLootOpen(room, stamp)) {
        openLootWindow(room, channel, clock(), Boolean(fake));
        sendLootShow(room, channel);
      } else why = "unavailable";
    }
  } finally {
    if (why) room.ctx.storage.sql.exec("UPDATE loot_drop SET opening_at = 0 WHERE id = 1 AND opening_at = ?", stamp);
  }
  if (why) return why;
  await room.scheduleAlarm(room.readState(channel));
  return "";
}

// The automatic drop, when it's due (channel.ts postLoot, which has already set next_at a full interval on); true when it opened. When a mod's !drop is still open or not yet summed, the automatic one comes right after it instead of being lost.
export async function postLootOpen(room: ChannelRoom, channel: string, now: number): Promise<boolean> {
  const why = await openLootDrop(room, channel, now);
  if (why === "boss_open") deferLootForBoss(room, now);
  else if (why === "unavailable" && lootPending(room, now))
    room.ctx.storage.sql.exec(
      "UPDATE loot_drop SET next_at = MAX(closes_at, ?) + ? WHERE id = 1",
      now,
      LOOT_SUMMARY_RETRY_MS,
    );
  return !why;
}

// The result of each duel the stream has now played (revealAt in the last 2 minutes), once, so chat never spoils the replay. A line held back or refused stays due (the alarm wakes every RESULT_RETRY_MS) until it is 2 minutes old; a bot command also posts due results first, in case the alarm missed one.
export async function postResults(room: ChannelRoom, channel: string, now: number): Promise<void> {
  if (room.postingResults) return room.postingResults; // the alarm and a command at once: post each line once
  room.postingResults = postResultsOnce(room, channel, now).finally(() => {
    room.postingResults = null;
  });
  return room.postingResults;
}

async function postResultsOnce(room: ChannelRoom, channel: string, now: number): Promise<void> {
  const state = room.readState(channel),
    due = room.dueResults(state, now);
  if (!due.length) return;
  const sender = botSender(room);
  if (!sender) return;
  const name = (id: string) => fighterName(room, state, id);
  for (const d of due) {
    // in reveal order; one that can't go out now stops the rest, so chat keeps the order
    const loser = d.winnerId === d.a ? d.b : d.a;
    const line = chatResultText({
      ...d,
      winner: name(d.winnerId as string), // a completed duel has a winner
      loser: name(loser),
      compact: state.config.botCompact,
      w: d.ratings[d.winnerId as string], // as above
      l: d.ratings[loser],
      wPay: d.payout?.[d.winnerId as string],
      lPay: d.payout?.[loser],
      wHp: d.hp[d.winnerId as string],
      wMax: d.maxHp?.[d.winnerId as string] ?? d.rules?.maxHp,
      crown: crownResult(room, d, now),
    });
    const { replies } = sendBotLines(room, [line], channel, 1);
    if (!replies.length) return;
    // A failed call is retried; a line Twitch dropped (AutoMod, chat settings) would drop again, so it counts as done.
    const { out, failed } = await sendAsBot(room, sender, replies[0]!, channel); // checked non-empty above
    noteBotSent(room, channel, [out]);
    // A line the shared budget refused is not done: the next alarm posts it again.
    if (failed || out.reason === "bot_busy") return;
    room.ctx.storage.sql.exec(
      "UPDATE bot_reminder SET results_through = MAX(results_through, ?) WHERE id = 1",
      d.revealAt,
    );
  }
  const ranked = due.findLast((d) => !d.unrated);
  if (ranked) await postNewWeek(room, channel, ranked.revealAt ?? now);
}

// Last week's winner (sayNewWeek), only after every due result went out, so it never takes a result's place under a cap.
// Takes no reserved line; when it can't go out, the next ranked result brings it.
const postNewWeek = (room: ChannelRoom, channel: string, now: number): Promise<void> =>
  sayNewWeek(room, now, async (won) => {
    const text = chatNewWeekText(won, room.readState(channel).config.botCompact);
    const sender = botSender(room),
      line = sender && sendBotLines(room, [text], channel).replies[0];
    if (!line) return false;
    const { out, failed } = await sendAsBot(room, sender, line, channel);
    noteBotSent(room, channel, [out]);
    return !failed && out.reason !== "bot_busy"; // bot_busy: the bot's shared budget was full
  });

type BotSender = { broadcaster_id: string; bot_id: string; origin: string };
// Who the bot posts as, in which channel and for which site, saved from a bot command (bot_reminder); null before one.
export function botSender(room: ChannelRoom): BotSender | null {
  const row = room.ctx.storage.sql
    .exec<BotSender>("SELECT broadcaster_id, bot_id, origin FROM bot_reminder WHERE id = 1")
    .toArray()[0];
  return row?.broadcaster_id && row.bot_id ? row : null;
}
// One line posted as the bot. A call that throws (network, Twitch 5xx or 429 after its retries) comes back `failed`.
// Every caller posts one of the room's own lines, so the line is a system line for the bot's shared budget.
export async function sendAsBot(
  room: ChannelRoom,
  to: BotSender,
  message: string,
  channel = "",
): Promise<{ out: SendResult; failed: boolean }> {
  try {
    const sent = sendChatTo(room.env, channel, to.broadcaster_id, { senderId: to.bot_id, message, system: true });
    return sent
      ? { out: await sent, failed: false }
      : { out: { sent: false, reason: "platform_unsupported" }, failed: true };
  } catch (error) {
    return { out: { sent: false, reason: errorText(error) }, failed: true };
  }
}
// A fighter's shown name, from the arena or the saved profiles.
function fighterName(room: ChannelRoom, state: GameState, id: string): string {
  const p = state.players.find((x) => x.userId === id) || getProfile(room, id, state.config);
  return p?.displayName || p?.username || "someone";
}

// Saves who the reminder posts as (the bot) and in which channel, from a bot command. Writes only when something changed.
function rememberReminder(room: ChannelRoom, broadcasterId: unknown, botId: string, origin: unknown): void {
  broadcasterId = validUserId(broadcasterId);
  if (!broadcasterId || !botId) return;
  origin = String(origin || "").slice(0, 200);
  const row = botSender(room);
  if (row?.broadcaster_id === broadcasterId && row.bot_id === botId && row.origin === origin) return;
  room.ctx.storage.sql.exec(
    "INSERT INTO bot_reminder (id, broadcaster_id, bot_id, origin) VALUES (1, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET broadcaster_id = excluded.broadcaster_id, bot_id = excluded.bot_id, origin = excluded.origin",
    broadcasterId,
    botId,
    origin,
  );
}
