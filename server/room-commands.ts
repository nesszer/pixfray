// A channel's own text commands and counters: the list and edits behind the mod page, and the reply a chat line gets.
import { BOT_LEGACY_WORDS } from "./bot-words.ts";
import { bossRuns } from "./boss.ts";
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
import { logRoomEvent } from "./developer.ts";
import { lootRuns } from "./loot.ts";
import { BOT_WORDS } from "./replies.ts";
import type { ChannelRoom } from "./channel.ts";
import type { ChatEvent } from "./model.ts";
import type { PlatformId } from "./platforms.ts";
import type { JsonObject } from "./parse.ts";

// The bot's text commands and counters, for the admin page.
export function botCommands(room: ChannelRoom) {
  const sql = room.ctx.storage.sql;
  return {
    commands: sql.exec<{ name: string; reply: string }>("SELECT name, reply FROM bot_commands ORDER BY name").toArray(),
    counters: sql.exec<{ name: string; value: number }>("SELECT name, value FROM bot_counters ORDER BY name").toArray(),
    max: MAX_BOT_COMMANDS,
  };
}

// Admin page: saveCommand {name, reply, oldName?}, deleteCommand {name}, setCounter {name, value}. A name can't be a
// PixFray command's (the bot's words, !challenge and !pay). A counter first used in a reply starts at 0.
export function editBotCommands(
  room: ChannelRoom,
  channel: string,
  action: string,
  payload: JsonObject,
  actorName: string,
  now: number,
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
  const oldExists =
    Boolean(oldName && oldName !== name) &&
    sql.exec("SELECT 1 FROM bot_commands WHERE name = ?", oldName).toArray().length > 0;
  const total = sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM bot_commands").toArray()[0]!.n; // COUNT(*) always returns one row
  if (!exists && !oldExists && total >= MAX_BOT_COMMANDS) return { ok: false, reason: "too_many_commands" };
  if (oldExists) sql.exec("DELETE FROM bot_commands WHERE name = ?", oldName);
  sql.exec(
    "INSERT INTO bot_commands (name, reply, updated_at, updated_by) VALUES (?, ?, ?, ?) ON CONFLICT(name) DO UPDATE SET reply = excluded.reply, updated_at = excluded.updated_at, updated_by = excluded.updated_by",
    name,
    reply,
    now,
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

// A text command's reply, or "" during its cooldown (COMMAND_COOLDOWN_MS for everyone, COMMAND_USER_COOLDOWN_MS per
// chatter). Counters change only when the reply is sent.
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
