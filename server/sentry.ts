// Sentry mode, step 1: who chats in a sentry channel, and on how many of its live streams. Only the chatter's id, login
// and counts are kept, never message text. The table lives in the channel's Durable Object, outside the game state
// (/api/state) and outside the exports and backups, which copy named tables only (server/room-routes.ts, developer.ts).
import type { Env } from "./env.ts";
import type { ChannelRoom } from "./channel.ts";
import { currentStream } from "./room-economy.ts";

const LOGIN = /^[a-z0-9_]{1,25}$/;
// Lines counted per room before the oldest message ids are forgotten (a redelivery of a forgotten line would count again).
const SEEN_MAX = 1000;
// After a failed Twitch live lookup, lines go uncounted for this long instead of each asking Twitch again.
const LIVE_RETRY_MS = 60_000;

/** The sentry channels: SENTRY_CHANNELS (JSON array of logins, set from site.config.js), else none. */
export function sentryChannels(env: Pick<Env, "SENTRY_CHANNELS"> | undefined): string[] {
  let list: unknown;
  try {
    list = JSON.parse(env?.SENTRY_CHANNELS || "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  return list
    .filter((c): c is string => typeof c === "string")
    .map((c) => c.toLowerCase())
    .filter((c) => LOGIN.test(c));
}

export function ensureSentrySchema(sql: SqlStorage) {
  sql.exec(
    "CREATE TABLE IF NOT EXISTS sentry_chatters (user_id TEXT PRIMARY KEY, login TEXT NOT NULL, first_seen_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, streams_seen INTEGER NOT NULL, last_stream_id TEXT NOT NULL, messages INTEGER NOT NULL)",
  );
}

export type SentryLine = { messageId: string; userId: string; login: string };

/**
 * Counts one chat line of a sentry channel, while the channel is live. streams_seen goes up when the chatter's line is the
 * first in a stream the row hasn't seen yet. The stream id comes from currentStream (the same ids as streams.stream_id),
 * but the streams table itself is never written here: its seq drives check-in streaks. Returns whether the line counted.
 */
export async function recordSentryChat(
  room: ChannelRoom,
  channel: string,
  line: SentryLine,
  now = Date.now(),
): Promise<boolean> {
  if (!sentryChannels(room.env).includes(channel)) return false;
  const seen = (room.sentrySeen ??= new Map<string, number>());
  if (seen.has(line.messageId)) return false;
  seen.set(line.messageId, now); // claimed before the await, so a redelivery during the live check isn't counted twice
  const skip = () => (seen.delete(line.messageId), false);
  // the same live-check guard as streamNews: without a dev-live row or Twitch app there is no answer to ask for
  const dev =
    Boolean(room.env?.DEV_TOOLS_TOKEN) &&
    room.ctx.storage.sql.exec("SELECT 1 FROM dev_live WHERE id = 1").toArray().length > 0;
  if (!dev && !room.env?.TWITCH_CLIENT_ID) return skip();
  if (!dev && now - (room.sentryLiveFailedAt ?? -Infinity) < LIVE_RETRY_MS) return skip();
  let stream: { id: string; startedAt: number } | null;
  try {
    stream = await currentStream(room, channel, now);
  } catch {
    room.sentryLiveFailedAt = now; // Twitch didn't answer: lines aren't counted until the retry, and a redelivery may count
    return skip();
  }
  if (!stream) return skip();
  room.ctx.storage.sql.exec(
    `INSERT INTO sentry_chatters (user_id, login, first_seen_at, last_seen_at, streams_seen, last_stream_id, messages)
     VALUES (?, ?, ?, ?, 1, ?, 1)
     ON CONFLICT (user_id) DO UPDATE SET
       login = excluded.login,
       last_seen_at = excluded.last_seen_at,
       streams_seen = streams_seen + CASE WHEN last_stream_id = excluded.last_stream_id THEN 0 ELSE 1 END,
       last_stream_id = excluded.last_stream_id,
       messages = messages + 1`,
    line.userId,
    line.login,
    now,
    now,
    stream.id,
  );
  if (seen.size > SEEN_MAX) {
    const oldest = seen.keys().next().value;
    if (oldest !== undefined) seen.delete(oldest);
  }
  return true;
}

/** The owner's view (GET /api/sentry/<channel>): the newest 200 chatters by last_seen_at, and the count of every row. */
export function sentryList(room: ChannelRoom) {
  const sql = room.ctx.storage.sql;
  const count = Number(sql.exec("SELECT COUNT(*) AS n FROM sentry_chatters").toArray()[0]?.n ?? 0);
  const chatters = sql
    .exec(
      "SELECT login, first_seen_at, last_seen_at, streams_seen, messages FROM sentry_chatters ORDER BY last_seen_at DESC, login LIMIT 200",
    )
    .toArray()
    .map((r) => ({
      login: String(r.login),
      firstSeenAt: Number(r.first_seen_at),
      lastSeenAt: Number(r.last_seen_at),
      streamsSeen: Number(r.streams_seen),
      messages: Number(r.messages),
    }));
  return { count, chatters };
}

/** The owner's forget (POST /api/sentry/<channel>): deletes the row of one login (already lowercased by the parser). */
export function sentryForget(room: ChannelRoom, login: string) {
  const sql = room.ctx.storage.sql;
  const deleted = Number(
    sql.exec("SELECT COUNT(*) AS n FROM sentry_chatters WHERE login = ?", login).toArray()[0]?.n ?? 0,
  );
  sql.exec("DELETE FROM sentry_chatters WHERE login = ?", login);
  return { ok: true, deleted };
}
