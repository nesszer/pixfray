// Viewer feedback (!feedback): text, limits and storage per channel. The tables live in the channel's Durable Object,
// outside the game state (/api/state) and outside the exports and backups, which copy named tables only.
// Never log the message text.
import type { ChannelRoom } from "./channel.ts";
import { DEFAULT_ORIGIN, feedbackEmbed, pingLimiter, sendFeedbackNotice } from "./discord.ts";
import { stripInvisible } from "./game.ts";

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
// Uses rows older than this are deleted on each save: enough for the UTC-day window and a little slack.
const USES_KEEP_MS = 2 * DAY_MS;
const DAY_LIMIT = 5;
const KEEP_ROWS = 200;
export const FEEDBACK_MAX = 400;

export function ensureFeedbackSchema(sql: SqlStorage) {
  sql.exec(
    "CREATE TABLE IF NOT EXISTS feedback (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, user_id TEXT NOT NULL, login TEXT NOT NULL, text TEXT NOT NULL, message_id TEXT NOT NULL UNIQUE)",
  );
  // Every accepted message id and its time: keeps dedupe and the per-user limits even after feedback rows are pruned.
  sql.exec(
    "CREATE TABLE IF NOT EXISTS feedback_uses (message_id TEXT PRIMARY KEY, user_id TEXT NOT NULL, at INTEGER NOT NULL)",
  );
}

/** The text after the command word, invisible characters stripped, whitespace collapsed, capped at 400 code points. */
export function cleanFeedback(raw: string): string {
  const s = stripInvisible(raw.trim().replace(/^\S+/, ""))
    .replace(/\s+/g, " ")
    .replace(/[\p{Cc}\p{Cf}\u115F\u1160\u3164\uFFA0\u2800]/gu, "")
    .replace(/ {2,}/g, " ")
    .trim();
  return Array.from(s).slice(0, FEEDBACK_MAX).join("").trim();
}

export type FeedbackEntry = { userId: string; login: string; text: string; messageId: string };
export type FeedbackSaveResult = "saved" | "duplicate" | "minute_limit" | "day_limit";

/**
 * Saves one feedback row if the message id is new and the user is under one per minute and 5 per UTC day, then trims
 * feedback to the newest 200 rows. Uses history lives in feedback_uses, so pruning never resets a limit or dedupe.
 */
export function saveFeedback(room: ChannelRoom, entry: FeedbackEntry, now: number): FeedbackSaveResult {
  return room.transaction(() => {
    const sql = room.ctx.storage.sql;
    sql.exec("DELETE FROM feedback_uses WHERE at < ?", now - USES_KEEP_MS);
    const duplicate = sql
      .exec(
        "SELECT 1 AS x FROM feedback_uses WHERE message_id = ? UNION ALL SELECT 1 AS x FROM feedback WHERE message_id = ? LIMIT 1",
        entry.messageId,
        entry.messageId,
      )
      .toArray();
    if (duplicate.length > 0) return "duplicate";
    const dayStart = now - (now % DAY_MS);
    const today = Number(
      sql
        .exec("SELECT COUNT(*) AS n FROM feedback_uses WHERE user_id = ? AND at >= ?", entry.userId, dayStart)
        .toArray()[0]?.n ?? 0,
    );
    if (today >= DAY_LIMIT) return "day_limit";
    const minute = sql
      .exec("SELECT 1 AS x FROM feedback_uses WHERE user_id = ? AND at > ? LIMIT 1", entry.userId, now - MINUTE_MS)
      .toArray();
    if (minute.length > 0) return "minute_limit";
    sql.exec(
      "INSERT INTO feedback (at, user_id, login, text, message_id) VALUES (?, ?, ?, ?, ?)",
      now,
      entry.userId,
      entry.login,
      entry.text,
      entry.messageId,
    );
    sql.exec(
      "INSERT INTO feedback_uses (message_id, user_id, at) VALUES (?, ?, ?)",
      entry.messageId,
      entry.userId,
      now,
    );
    sql.exec("DELETE FROM feedback WHERE id NOT IN (SELECT id FROM feedback ORDER BY id DESC LIMIT ?)", KEEP_ROWS);
    return "saved";
  });
}

/** Posts the feedback embed under waitUntil, at most 5 a minute per channel; the next ping says how many were held. */
export function pingFeedback(
  room: ChannelRoom,
  channel: string,
  origin: string,
  note: { login: string; text: string; at: number; test: boolean },
): void {
  const limiter = (room.feedbackLimiter ??= pingLimiter());
  if (!limiter.take(note.at)) return;
  const heldBack = limiter.drain();
  const send = async () => {
    try {
      if (
        await sendFeedbackNotice(
          room.env,
          feedbackEmbed(room.env.PUBLIC_ORIGIN || origin || DEFAULT_ORIGIN, channel, { ...note, heldBack }),
        )
      )
        return;
    } catch {
      // a throw counts as a failed send, same as false
    }
    limiter.giveBack(heldBack); // the post did not go out, so the held-back count waits for the next one
  };
  room.ctx.waitUntil(send());
}

/** The owner's view (GET /api/feedback/<channel>): the newest 200 rows, newest first, and the count stored. */
export function feedbackList(room: ChannelRoom) {
  const sql = room.ctx.storage.sql;
  const count = Number(sql.exec("SELECT COUNT(*) AS n FROM feedback").toArray()[0]?.n ?? 0);
  const items = sql
    .exec("SELECT id, at, user_id, login, text, message_id FROM feedback ORDER BY id DESC")
    .toArray()
    .map((r) => ({
      id: Number(r.id),
      at: Number(r.at),
      userId: String(r.user_id),
      login: String(r.login),
      text: String(r.text),
      messageId: String(r.message_id),
    }));
  return { count, items };
}
