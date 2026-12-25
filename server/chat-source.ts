import site from "../site.config.js";
import { record } from "./auth.ts";
import { BOT_LOGIN_URL, connectChat, disconnectChat, twitchUserId } from "./eventsub.ts";
import { httpError } from "./http.ts";
import type { ChatStatus } from "./game.ts";
import type { Env } from "./env.ts";
import type { JsonObject } from "./parse.ts";

/** The worker-local room call (worker.ts internal): this file takes it as a parameter, so it does not import worker.ts. */
export type RoomCall = (request: null, env: Env, channel: string, path: string, body?: JsonObject) => Promise<Response>;

// Chat source lifecycle (owner or mod via /api/admin, owner via /api/dev). The room only records the outcome.
export async function chatAction(
  internal: RoomCall,
  env: Env,
  url: URL,
  channel: string,
  action: string,
  { takeover = false }: { takeover?: boolean } = {},
): Promise<Response> {
  const room = (path: string, body?: JsonObject) => internal(null, env, channel, path, body);
  const current = await (await room("/chat")).json<ChatStatus>();
  if (action === "disconnectChat") {
    await disconnectChat(env, { subscriptionId: current.subscriptionId, url });
    return room("/chat", { action: "disconnected", reason: "disconnected" });
  }
  const origin = env.PUBLIC_ORIGIN || url.origin;
  // CHAT_BOT (test site): chat is read and answered by the PixFray bot account (bot:twitch, signed in at /auth/login?bot=1).
  if (env.CHAT_BOT === "1") {
    const bot = await record<{ id?: string } | null>(env, "bot:twitch");
    if (!bot?.id)
      throw httpError(`Sign in the PixFray bot account first at ${BOT_LOGIN_URL}`, 409, { reconnect: BOT_LOGIN_URL });
    const broadcasterId =
      (channel === site.defaultChannel && env.OWNER_TWITCH_ID) || (await twitchUserId(env, channel));
    if (!broadcasterId) throw httpError(`Twitch has no channel named ${channel}`, 404);
    const sub = await connectChat(env, { broadcasterId, userId: bot.id, channel, origin, url, takeover });
    return room("/chat", { action: "connected", ...sub });
  }
  const broadcasterId =
    env.OWNER_TWITCH_ID || (await record<{ id?: string } | null>(env, "owner:" + channel))?.id || "";
  const sub = await connectChat(env, { broadcasterId, origin, url, takeover });
  return room("/chat", { action: "connected", ...sub });
}
