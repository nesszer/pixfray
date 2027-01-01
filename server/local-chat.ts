// Local bridge chat (server/ingest.ts): runs one forwarded '!' line through the same room path as the test site's
// fake chat, returning the bot's reply lines in the JSON synchronously and posting nothing to Twitch.
import { parseGameCommand, realChatSubscription } from "./game.ts";
import { channelPlatform } from "./platforms.ts";
import { chatReplyText } from "./replies.ts";
import { legacyCommandReply } from "./bot-words.ts";
import { admitCommand, releaseCommand } from "./chat-budget.ts";
import { json } from "./http.ts";
import type { RoomEventsub } from "./parse.ts";
import type { GameEvent } from "./model.ts";
import type { BotMessage } from "./room-shared.ts";
import { normalizeUsername, randomHex, validUserId } from "./room-shared.ts";
import { botCommand, checkAccountAge, processChatMessage, QUICK_COMMANDS } from "./room-bot.ts";
import { botTargetRefusal } from "./bot-target.ts";
import { streamNews } from "./room-economy.ts";
import type { ChannelRoom } from "./channel.ts";

export type LocalChatInput = {
  userId: string;
  username: string;
  displayName: string;
  text: string;
  mod?: boolean;
  color?: string;
  broadcasterId?: string;
  messageId?: string;
  source: "dev" | "ingest";
};

/** One local chat line, answered in the JSON. A room with no chat subscription first gets a local one (local-<source>-…). */
export async function runLocalChat(room: ChannelRoom, channel: string, input: LocalChatInput): Promise<Response> {
  const chat = room.readState(channel).chat;
  // A room on a real Twitch subscription would post these duels' results to Twitch; local chat stays local.
  if (realChatSubscription(chat)) return json({ error: "real_chat_connected", reason: "real_chat_connected" }, 409);
  const { userId, username, displayName, text: line, mod } = input;
  const now = Date.now();
  const messageId = input.messageId || (input.source === "dev" ? "dev:" : "ingest:") + randomHex().slice(0, 24);
  const botId =
    room.ctx.storage.sql.exec<{ bot_id: string }>("SELECT bot_id FROM bot_reminder WHERE id = 1").toArray()[0]
      ?.bot_id || "";
  const msg: BotMessage = {
    messageId,
    timestamp: now,
    ...(botId ? { botId } : {}),
    subscription: { id: chat.subscriptionId || "" },
    event: {
      ...(input.broadcasterId ? { broadcaster_user_id: input.broadcasterId } : {}),
      ...(input.color ? { color: input.color } : {}),
      chatter_user_id: userId,
      chatter_user_login: username,
      chatter_user_name: displayName,
      message_id: messageId,
      message: { text: line },
      ...(mod ? { mod: true } : {}),
    },
  };
  // Bridge lines obey the same chat budget and durable dedupe as Twitch chat (server/chat-budget.ts): every line
  // that reaches the room starts with "!", so each is a command that can write rows.
  const admitId = "ingest:" + messageId,
    admitted = input.source === "ingest";
  if (admitted) {
    const refused = admitCommand(room, msg, admitId, now, now);
    if (refused) return json({ ok: false, accepted: false, reason: refused, reply: "", replies: [] });
  }
  try {
    let subscriptionId = chat.subscriptionId || "";
    if (!subscriptionId) {
      subscriptionId = (input.source === "dev" ? "local-dev-" : "local-ingest-") + randomHex().slice(0, 16);
      const event: GameEvent = { type: "chat_subscription", subscriptionId, status: "enabled", createdAt: now };
      const connected = room.advance(channel, event, now);
      if (connected.visible) room.broadcast(connected.state);
      await room.scheduleAlarm(connected.state);
      msg.subscription = { id: subscriptionId };
    }
    const quick =
      /^!(wallet|give|pay)(?:\s+(\S+))?(?:\s+(\S+))?\s*$/i.exec(line.trim()) ??
      /^!(checkin|daily)(?:\s|$)/i.exec(line.trim());
    const platform = channelPlatform(channel) ?? "twitch";
    const parsed = parseGameCommand(line, platform);
    const customCheckin =
      quick?.[1]?.toLowerCase() === "checkin" &&
      room.ctx.storage.sql.exec("SELECT 1 FROM bot_commands WHERE name = ?", "!checkin").toArray().length > 0;
    if ((!quick || customCheckin) && !parsed && line.trim().startsWith("!")) {
      const bot = await botCommand(room, channel, msg, "", true);
      // not_command: botCommand did nothing, so the line is plain chat below
      if ((await bot.clone().json<{ reason?: string }>()).reason !== "not_command") return bot;
    }
    // The "!fray off" / Rules switch silences quick and game commands on the bridge too, as it does on Twitch chat
    // (bot-word lines above already went through botCommand, which answers bot_off and still lets a mod type !fray on).
    if (input.source === "ingest" && room.readState(channel).config.botEnabled === false)
      return json({ ok: true, reason: "bot_off", reply: "" });
    if (quick) {
      const word = String(quick[1]).toLowerCase();
      const action = word === "daily" ? "checkin" : word === "pay" ? "give" : word;
      const refusal = botTargetRefusal(
        room,
        normalizeUsername(quick[2], platform),
        action,
        room.readState(channel).config,
        platform,
        validUserId(msg.botId),
        room.env?.BOT_DEBUG === "1",
      );
      if (refusal) return json({ ok: true, reason: "bot_target", reply: refusal, replies: [refusal] });
    }
    if (input.source === "dev" || /^\d+$/.test(validUserId(userId))) await checkAccountAge(room, userId);
    const result = processChatMessage(room, channel, msg, now, await streamNews(room, channel, line, now));
    if (result.visible) room.broadcast(result.state);
    if (result.changed) await room.scheduleAlarm(result.state);
    const r = result.result;
    if (r.reason === "quick_duel" || r.reason === "duel_completed") room.checkSavedProfiles(result.state, r.duelId);
    if (quick) {
      const word = String(quick[1]).toLowerCase();
      const action = word === "daily" ? "checkin" : word === "pay" ? "give" : word;
      const out = await QUICK_COMMANDS[action]?.(room, {
        channel,
        userId: validUserId(userId),
        username: normalizeUsername(username, platform),
        who: displayName || username,
        target: normalizeUsername(quick[2], platform),
        amount: quick[3],
        origin: "",
        now,
      });
      if (out) return json({ ...out.data, reply: legacyCommandReply("!" + word, action, out.reply) });
    }
    return json({
      ...r,
      revision: result.state.revision,
      reply: parsed
        ? chatReplyText({
            result: r,
            state: result.state,
            actorId: userId,
            action: parsed.action === "duel" ? "challenge" : parsed.action,
            target: parsed.target,
            origin: "",
            now,
          })
        : "",
    });
  } catch (error) {
    if (admitted) releaseCommand(room, msg, admitId, now);
    throw error;
  }
}

/** POST /ingest-chat (Worker-only): one normalized local-bridge message, answered with the bot's reply lines. */
export async function ingestChat(
  room: ChannelRoom,
  { channel }: { channel: string },
  msg: RoomEventsub,
): Promise<Response> {
  const ev = msg.event || {};
  const messageId = String(msg.messageId || ev.message_id || "").slice(0, 100);
  if (!messageId) return json({ error: "messageId required" }, 400);
  return runLocalChat(room, channel, {
    userId: String(ev.chatter_user_id || ""),
    username: String(ev.chatter_user_login || ""),
    displayName: String(ev.chatter_user_name || ev.chatter_user_login || ""),
    text: String(ev.message?.text || ""),
    mod: ev.mod === true,
    ...(ev.color ? { color: String(ev.color) } : {}),
    ...(ev.broadcaster_user_id ? { broadcasterId: String(ev.broadcaster_user_id) } : {}),
    messageId,
    source: "ingest",
  });
}
