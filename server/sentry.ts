// Sentry mode: who chats in a sentry channel, and on how many of its live streams. Step 1 keeps the chatter's id, login
// and counts; step 2 runs the rules on the features the Worker derived and pings the owner (checkRules). Never message
// text. The tables live in the channel's Durable Object, outside the game state
// (/api/state) and outside the exports and backups, which copy named tables only (server/room-routes.ts, developer.ts).
import type { Env } from "./env.ts";
import type { ChannelRoom } from "./channel.ts";
import { currentStream } from "./room-economy.ts";
import { getChatAdapter } from "./chat-adapter.ts";
import { channelPlatform } from "./platforms.ts";
import { pingLimiter, sendSentryPing } from "./discord.ts";
import { REPEAT_KEEP, sentryLevels, sentryRules } from "./sentry-rules.ts";
import type { SentryFeatures, SentryLevel } from "./sentry-rules.ts";

const DAY_MS = 86_400_000;
// Repeat detection: same-hash lines in the last minute, at most REPEAT_KEEP kept per chatter and 2000 chatters per room.
const REPEAT_MS = 60_000;
const REPEAT_USERS = 2000;
// Account-age lookups per room per minute; beyond that the account age is unknown for the line.
const LOOKUPS_PER_MINUTE = 20;
// A channel is warm (early links count) once it has this many recorded streams.
const WARM_STREAMS = 3;
// Ping rows (one per chatter per stream) are kept this long.
const PING_KEEP_MS = 30 * DAY_MS;

const LOGIN = /^[a-z0-9_]{1,25}$/;
// Lines counted per room before the oldest message ids are forgotten (a redelivery of a forgotten line would count again).
const SEEN_MAX = 1000;
// After a failed Twitch live lookup, lines go uncounted for this long instead of each asking Twitch again.
const LIVE_RETRY_MS = 60_000;

/** The SENTRY_CONFIG secret: `{"channels": [logins], "levels"?: {...}}`. Unset or not a JSON object: empty. */
function sentryConfig(env: Pick<Env, "SENTRY_CONFIG"> | undefined): { channels?: unknown; levels?: unknown } {
  try {
    const config: unknown = JSON.parse(env?.SENTRY_CONFIG || "{}");
    return typeof config === "object" && config !== null ? config : {};
  } catch {
    return {};
  }
}

/** The sentry channels: SENTRY_CONFIG `channels`, else none. */
export function sentryChannels(env: Pick<Env, "SENTRY_CONFIG"> | undefined): string[] {
  const { channels } = sentryConfig(env);
  if (!Array.isArray(channels)) return [];
  return channels
    .filter((c): c is string => typeof c === "string")
    .map((c) => c.toLowerCase())
    .filter((c) => LOGIN.test(c));
}

/** The site's own rule limits: SENTRY_CONFIG `levels`; null means the defaults (SENTRY_LEVELS) apply. */
const customLevels = (env: Pick<Env, "SENTRY_CONFIG"> | undefined) => sentryLevels(sentryConfig(env).levels);

export function ensureSentrySchema(sql: SqlStorage) {
  sql.exec(
    "CREATE TABLE IF NOT EXISTS sentry_chatters (user_id TEXT PRIMARY KEY, login TEXT NOT NULL, first_seen_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, streams_seen INTEGER NOT NULL, last_stream_id TEXT NOT NULL, messages INTEGER NOT NULL)",
  );
  // account_created_at: the Twitch account's creation time (ms), cached for the account-age rule; 0 = unknown
  const columns = sql
    .exec<{ name: string }>("PRAGMA table_info(sentry_chatters)")
    .toArray()
    .map((c) => c.name);
  if (!columns.includes("account_created_at"))
    sql.exec("ALTER TABLE sentry_chatters ADD COLUMN account_created_at INTEGER NOT NULL DEFAULT 0");
  sql.exec("CREATE TABLE IF NOT EXISTS sentry_streams (stream_id TEXT PRIMARY KEY, first_seen_at INTEGER NOT NULL)");
  sql.exec(
    "CREATE TABLE IF NOT EXISTS sentry_pings (user_id TEXT NOT NULL, stream_id TEXT NOT NULL, rules TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (user_id, stream_id))",
  );
  sql.exec(
    "CREATE TABLE IF NOT EXISTS sentry_settings (id INTEGER PRIMARY KEY CHECK (id = 1), enabled INTEGER NOT NULL, level INTEGER NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL)",
  );
}

export type SentrySettings = { enabled: boolean; level: SentryLevel };
const SENTRY_DEFAULTS: SentrySettings = { enabled: true, level: 3 };

/** The channel's sentry settings: the stored row, else on at level 3. */
export function sentrySettings(room: ChannelRoom): SentrySettings {
  const row = room.ctx.storage.sql.exec("SELECT enabled, level FROM sentry_settings WHERE id = 1").toArray()[0];
  if (!row) return { ...SENTRY_DEFAULTS };
  return { enabled: Number(row.enabled) === 1, level: Number(row.level) as SentryLevel };
}

/** Sets enabled and/or level, for by (a login). An empty patch writes nothing and answers the current settings. */
export function setSentrySettings(
  room: ChannelRoom,
  patch: { enabled?: boolean; level?: SentryLevel },
  by: string,
  now: number,
): SentrySettings {
  const current = sentrySettings(room);
  if (patch.enabled === undefined && patch.level === undefined) return current;
  const next = { enabled: patch.enabled ?? current.enabled, level: patch.level ?? current.level };
  room.ctx.storage.sql.exec(
    "INSERT INTO sentry_settings (id, enabled, level, updated_at, updated_by) VALUES (1, ?, ?, ?, ?) " +
      "ON CONFLICT (id) DO UPDATE SET enabled = excluded.enabled, level = excluded.level, updated_at = excluded.updated_at, updated_by = excluded.updated_by",
    next.enabled ? 1 : 0,
    next.level,
    now,
    by,
  );
  return next;
}

export type SentryLine = { messageId: string; userId: string; login: string; features?: SentryFeatures };

/**
 * Counts one chat line of a sentry channel, while the channel is live. streams_seen goes up when the chatter's line is the
 * first in a stream the row hasn't seen yet. The stream id comes from currentStream (the same ids as streams.stream_id),
 * but the streams table itself is never written here: its seq drives check-in streaks. A counted line with features also
 * runs the rules (checkRules), which never change the answer. Returns whether the line counted.
 */
export async function recordSentryChat(
  room: ChannelRoom,
  channel: string,
  line: SentryLine,
  now = Date.now(),
): Promise<boolean> {
  if (!sentryChannels(room.env).includes(channel)) return false;
  // sentry mode off: the line is not counted, so nothing is claimed, looked up or ruled on
  const settings = sentrySettings(room);
  if (!settings.enabled) return false;
  const seen = (room.sentrySeen ??= new Map<string, number>());
  if (seen.has(line.messageId)) return false;
  seen.set(line.messageId, now); // claimed before the await, so a redelivery during the live check isn't counted twice
  const skip = () => (seen.delete(line.messageId), false);
  // the same live-check guard as streamNews: without a dev-live row or Twitch app there is no answer to ask for
  const dev =
    Boolean(room.env?.DEV_TOOLS_TOKEN) &&
    room.ctx.storage.sql.exec("SELECT 1 FROM dev_live WHERE id = 1").toArray().length > 0;
  const platform = channelPlatform(channel) ?? "twitch";
  const adapter = getChatAdapter(platform);
  const canAsk = adapter.caps.liveCheck && Boolean(adapter.liveStream);
  if (!dev && (platform === "twitch" ? !room.env?.TWITCH_CLIENT_ID : !canAsk)) return skip();
  if (!dev && now - (room.sentryLiveFailedAt ?? -Infinity) < LIVE_RETRY_MS) return skip();
  let stream: { id: string; startedAt: number } | null;
  try {
    stream = await currentStream(room, channel, now);
  } catch {
    room.sentryLiveFailedAt = now; // Twitch didn't answer: lines aren't counted until the retry, and a redelivery may count
    return skip();
  }
  if (!stream) return skip();
  const sql = room.ctx.storage.sql;
  // One upsert, read back with RETURNING. messages is this line's count, so the lines this chatter had counted before
  // this one (the rules' linesEver) is messages - 1. account_created_at is the cached account creation time (0 = unknown).
  // An upsert with RETURNING always gives one row, so the `!` holds (as in server/room-bot.ts).
  const counted = sql
    .exec<{ messages: number; account_created_at: number }>(
      `INSERT INTO sentry_chatters (user_id, login, first_seen_at, last_seen_at, streams_seen, last_stream_id, messages)
     VALUES (?, ?, ?, ?, 1, ?, 1)
     ON CONFLICT (user_id) DO UPDATE SET
       login = excluded.login,
       last_seen_at = excluded.last_seen_at,
       streams_seen = streams_seen + CASE WHEN last_stream_id = excluded.last_stream_id THEN 0 ELSE 1 END,
       last_stream_id = excluded.last_stream_id,
       messages = messages + 1
     RETURNING messages, account_created_at`,
      line.userId,
      line.login,
      now,
      now,
      stream.id,
    )
    .toArray()[0]!; // RETURNING gives the upserted row
  const linesEver = Number(counted.messages) - 1;
  const created = Number(counted.account_created_at);
  if (seen.size > SEEN_MAX) {
    const oldest = seen.keys().next().value;
    if (oldest !== undefined) seen.delete(oldest);
  }
  sql.exec("INSERT OR IGNORE INTO sentry_streams (stream_id, first_seen_at) VALUES (?, ?)", stream.id, now);
  if (line.features) {
    // Rules run only for a counted line, and never change the count: a failure is logged and the line stays counted.
    try {
      await checkRules(room, channel, line, line.features, linesEver, created, stream.id, now, settings.level);
    } catch (e) {
      console.warn("sentry rules failed", (e as Error)?.message);
    }
  }
  return true;
}

/** Same-hash lines from this chatter in the last minute, this one included. Updates the in-memory window. */
function repeatCount(room: ChannelRoom, userId: string, hash: string, now: number): number {
  const map = (room.sentryRepeats ??= new Map<string, { hash: string; at: number }[]>());
  const recent = (map.get(userId) ?? []).filter((r) => now - r.at < REPEAT_MS);
  recent.push({ hash, at: now });
  if (recent.length > REPEAT_KEEP) recent.splice(0, recent.length - REPEAT_KEEP);
  map.delete(userId); // re-inserted last, so the oldest chatter is the first key
  map.set(userId, recent);
  if (map.size > REPEAT_USERS) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  return recent.filter((r) => r.hash === hash).length;
}

/** The account's age in whole days, or null. Looked up only for a link or a new chatter, cached in the row (0 = unknown). */
async function accountAgeDays(
  room: ChannelRoom,
  line: SentryLine,
  features: SentryFeatures,
  linesEver: number,
  storedCreated: number,
  now: number,
): Promise<number | null> {
  const sql = room.ctx.storage.sql;
  let created = storedCreated;
  if (created === 0 && (features.link || linesEver === 0)) {
    const lookups = (room.sentryLookups ?? []).filter((t) => now - t < 60_000);
    room.sentryLookups = lookups;
    if (lookups.length >= LOOKUPS_PER_MINUTE) return null;
    lookups.push(now);
    try {
      created = await room.lookupAccount(line.userId);
    } catch {
      return null; // Twitch not configured or not answering: unknown for this line
    }
    if (created > 0)
      sql.exec("UPDATE sentry_chatters SET account_created_at = ? WHERE user_id = ?", created, line.userId);
  }
  if (created <= 0) return null;
  return Math.max(0, Math.floor((now - created) / DAY_MS));
}

/** Runs the rules on a counted line; when one trips and this stream has no ping row yet, writes the row and pings (or holds it back). */
async function checkRules(
  room: ChannelRoom,
  channel: string,
  line: SentryLine,
  features: SentryFeatures,
  linesEver: number,
  created: number,
  streamId: string,
  now: number,
  level: SentryLevel,
) {
  // mods and VIPs are exempt: no lookups, no rules, no ping
  if (features.badge === "mod" || features.badge === "vip") return;
  const sql = room.ctx.storage.sql;
  const repeats = repeatCount(room, line.userId, features.hash, now);
  // capped, so a line costs the same however many streams are on record
  const warm =
    Number(
      sql.exec("SELECT COUNT(*) AS n FROM (SELECT 1 FROM sentry_streams LIMIT ?)", WARM_STREAMS).toArray()[0]?.n ?? 0,
    ) >= WARM_STREAMS;
  const age = await accountAgeDays(room, line, features, linesEver, created, now);
  const input = { ...features, linesEver, accountAgeDays: age, warm, repeats };
  const rules = sentryRules(input, level, customLevels(room.env) ?? undefined);
  if (rules.length === 0) return;
  const pinged =
    sql.exec("SELECT 1 AS x FROM sentry_pings WHERE user_id = ? AND stream_id = ?", line.userId, streamId).toArray()
      .length > 0;
  if (pinged) return;
  sql.exec("DELETE FROM sentry_pings WHERE at < ?", now - PING_KEEP_MS);
  sql.exec(
    "INSERT INTO sentry_pings (user_id, stream_id, rules, at) VALUES (?, ?, ?, ?)",
    line.userId,
    streamId,
    rules.join(","),
    now,
  );
  // streams_seen is read after the upsert, so it counts this stream too ("seen on N streams")
  const streamsSeen = Number(
    sql.exec("SELECT streams_seen AS n FROM sentry_chatters WHERE user_id = ?", line.userId).toArray()[0]?.n ?? 0,
  );
  const limiter = (room.sentryLimiter ??= pingLimiter());
  if (!limiter.take(now)) return; // held back: the row is written, the next ping that goes out says so
  const heldBack = limiter.drain();
  try {
    const sent = await sendSentryPing(room.env, channel, {
      login: line.login,
      rules,
      accountAgeDays: age,
      streamsSeen,
      firstTime: linesEver === 0,
      heldBack,
      level,
      at: now,
    });
    if (!sent) limiter.giveBack(heldBack); // the post did not go out: the count waits for the next ping
  } catch {
    limiter.giveBack(heldBack);
  }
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
  const pings = sql
    .exec(
      "SELECT c.login AS login, p.rules AS rules, p.at AS at, p.stream_id AS stream_id FROM sentry_pings p JOIN sentry_chatters c ON c.user_id = p.user_id ORDER BY p.at DESC, c.login LIMIT 100",
    )
    .toArray()
    .map((r) => ({
      login: String(r.login),
      rules: String(r.rules).split(",").filter(Boolean),
      at: Number(r.at),
      streamId: String(r.stream_id),
    }));
  // customLevels says whether the secret's limits are in use: a mistake in them falls back to the defaults
  return { count, chatters, pings, settings: sentrySettings(room), customLevels: customLevels(room.env) !== null };
}

/** The owner's forget (POST /api/sentry/<channel>): deletes the row of one login (already lowercased by the parser). */
export function sentryForget(room: ChannelRoom, login: string) {
  const sql = room.ctx.storage.sql;
  const deleted = Number(
    sql.exec("SELECT COUNT(*) AS n FROM sentry_chatters WHERE login = ?", login).toArray()[0]?.n ?? 0,
  );
  sql.exec("DELETE FROM sentry_pings WHERE user_id IN (SELECT user_id FROM sentry_chatters WHERE login = ?)", login);
  sql.exec("DELETE FROM sentry_chatters WHERE login = ?", login);
  return { ok: true, deleted };
}
