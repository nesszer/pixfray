// How many chat commands a room plays. Every command writes rows, and Cloudflare's Free plan gives all channels
// together 100,000 a day, so a line that is no command is handled as plain chat (no row), and commands have a limit per
// chatter and per channel. A refused line is dropped before anything is written. Limits: docs/CONTRACTS.md §4.
import { matchBotWord } from "./bot-words.ts";
import { claimMessage, commandsToday, releaseMessage } from "./dedupe.ts";
import { logRoomEvent } from "./developer.ts";
import { parseGameCommand } from "./game.ts";
import { channelPlatform } from "./platforms.ts";
import { normalizeUsername, validUserId } from "./room-shared.ts";
import { bossHitCounts } from "./room-boss.ts";
import { count } from "./tracker.ts";
import type { BotMessage } from "./room-shared.ts";
import type { ChannelRoom } from "./channel.ts";

/** Commands one chatter can play in a minute and in an hour. */
export const CHATTER_PER_MINUTE = 20;
export const CHATTER_PER_HOUR = 300;
/** Commands one channel plays in a UTC day; the broadcaster and mods get MOD_RESERVE more, so !fray off still works. */
export const CHANNEL_PER_DAY = 5_000;
export const MOD_RESERVE = 200;
/** Chatters remembered per room; past it the one quiet the longest is forgotten. */
export const MAX_CHATTERS = 2_000;
const MINUTE = 60_000,
  HOUR = 60 * MINUTE;

type Chatter = { minute: number; inMinute: number; hour: number; inHour: number }; // when each window began, and its count
const chatters = new WeakMap<ChannelRoom, Map<string, Chatter>>();

/** Whether this chat message is a command the room would act on. Anything else needs no durable record. A !hit that
 * can't count (no boss open, 5 hits used, still inside the 4 s) is plain chat, checked before admitCommand. */
export function isCommand(room: ChannelRoom, channel: string, msg: BotMessage, now = Date.now()): boolean {
  const text = msg.event?.message?.text;
  const platform = channelPlatform(channel) ?? "twitch";
  if (msg.bot !== true) return parseGameCommand(text, platform) !== null;
  const match = matchBotWord(room, channel, text);
  if (!match) return false;
  if (match.hitWord) return bossHitCounts(room, channel, msg.event, now);
  return true;
}

/** The key a chatter's limits are kept under: their user id, or else their login (lines with no usable id share it). */
function chatterKey(msg: BotMessage): string {
  const ev = msg.event;
  return validUserId(ev?.chatter_user_id) || "@" + normalizeUsername(ev?.chatter_user_login);
}

/** Takes back a command admitted at `now` that the room failed to handle: its dedupe row and its chatter's count in the
 *  same minute or hour window (a window that has already rolled over is left alone). */
export function releaseCommand(room: ChannelRoom, msg: BotMessage, id: string, now: number): void {
  releaseMessage(room.ctx.storage.sql, id);
  const c = chatters.get(room)?.get(chatterKey(msg));
  if (!c) return;
  if (now >= c.minute && now - c.minute < MINUTE && c.inMinute > 0) c.inMinute--;
  if (now >= c.hour && now - c.hour < HOUR && c.inHour > 0) c.inHour--;
}

/** Records a command message as played. "" when it is new and within the limits, else why the room drops it. */
export function admitCommand(
  room: ChannelRoom,
  msg: BotMessage,
  id: string,
  at: number,
  now: number,
): "" | "duplicate" | "chatter_limit" | "channel_limit" {
  const sql = room.ctx.storage.sql;
  const ev = msg.event;
  const userId = validUserId(ev?.chatter_user_id);
  const who = chatterKey(msg);
  let known = chatters.get(room);
  if (!known) chatters.set(room, (known = new Map()));
  const c = known.get(who) || { minute: now, inMinute: 0, hour: now, inHour: 0 };
  if (now - c.minute >= MINUTE || now < c.minute) Object.assign(c, { minute: now, inMinute: 0 });
  if (now - c.hour >= HOUR || now < c.hour) Object.assign(c, { hour: now, inHour: 0 });
  const mod = ev?.mod === true || (userId !== "" && userId === validUserId(ev?.broadcaster_user_id));
  const refused =
    c.inMinute >= CHATTER_PER_MINUTE || c.inHour >= CHATTER_PER_HOUR
      ? "chatter_limit"
      : commandsToday(sql, now) >= CHANNEL_PER_DAY + (mod ? MOD_RESERVE : 0)
        ? "channel_limit"
        : "";
  if (refused) {
    count(room, "commands_" + refused);
    return refused;
  }
  if (!claimMessage(sql, id, at, now)) return "duplicate";
  c.inMinute++;
  c.inHour++;
  known.delete(who); // set again below, so the map runs from the longest quiet to the latest
  known.set(who, c);
  if (known.size > MAX_CHATTERS) known.delete(known.keys().next().value || "");
  // a new command takes the count past this number once a day, so the warning is stored once
  if (commandsToday(sql, now) === CHANNEL_PER_DAY)
    logRoomEvent(room, "warn", `chat commands reached today's limit of ${CHANNEL_PER_DAY}`, {});
  return "";
}
