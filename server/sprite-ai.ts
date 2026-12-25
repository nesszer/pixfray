// A viewer's daily counters in the room (table sprite_usage, one row per viewer and UTC day): sends, AI redraws and failed AI redraws. server/sprites.ts calls it.
import { json, refuse } from "./http.ts";
import { SPRITE_LIMITS } from "./sprites.ts";

/** After this many failed AI redraws in one channel and UTC day, the viewer gets no more AI redraws there that day. */
const AI_FAILS_PER_DAY = 3;

/** One viewer's counters for a UTC day: sends, AI redraws and failed AI redraws (zeros without a row). */
export function usage(sql: SqlStorage, userId: string, day: string): { submits: number; ai: number; failed: number } {
  const query = "SELECT submits, ai, ai_failed AS failed FROM sprite_usage WHERE user_id = ? AND day = ?";
  return (
    sql.exec<{ submits: number; ai: number; failed: number }>(query, userId, day).toArray()[0] ?? {
      submits: 0,
      ai: 0,
      failed: 0,
    }
  );
}

/** The channel's AI redraws for a UTC day, summed over its rows (the sprite_usage_day index). */
function channelAi(sql: SqlStorage, day: string): number {
  const [sum] = sql
    .exec<{ n: number }>("SELECT COALESCE(SUM(ai), 0) AS n FROM sprite_usage WHERE day = ?", day)
    .toArray();
  // COALESCE(SUM) always returns one row
  return sum!.n;
}

/** AI redraws left from a row already read and the channel's count: the daily cap and the channel's cap, whichever is lower; 0 once they failed too often. */
function leftFrom(mine: { ai: number; failed: number }, channel: number): number {
  if (mine.failed >= AI_FAILS_PER_DAY) return 0;
  return Math.max(0, Math.min(SPRITE_LIMITS.aiPerDay - mine.ai, SPRITE_LIMITS.aiChannelPerDay - channel));
}

/** AI redraws this viewer has left today: the daily cap and the channel's cap, whichever is lower; 0 once they failed too often. */
export function aiLeft(sql: SqlStorage, userId: string, day: string): number {
  const mine = usage(sql, userId, day);
  // A viewer who failed too often gets 0 without the channel sum.
  return leftFrom(mine, mine.failed >= AI_FAILS_PER_DAY ? 0 : channelAi(sql, day));
}

export const aiFailedLimit = (): Response =>
  refuse(429, "ai_failed_limit", "AI redraw failed 3 times today. Try again tomorrow, or use the pixel version.");

/** Takes one AI redraw for a viewer. Call inside transactionSync. */
export function takeAi(sql: SqlStorage, userId: string, day: string): Response {
  const mine = usage(sql, userId, day);
  if (mine.failed >= AI_FAILS_PER_DAY) return aiFailedLimit();
  const { aiPerDay } = SPRITE_LIMITS;
  if (mine.ai >= aiPerDay) {
    const error = `You've used your ${aiPerDay} AI redraws today. The pixel version still works.`;
    return refuse(429, "ai_daily_limit", error);
  }
  const left = leftFrom(mine, channelAi(sql, day));
  const spent = "This channel has used today's AI redraws. The pixel version still works.";
  if (left <= 0) return refuse(429, "ai_channel_limit", spent);
  const bump =
    "INSERT INTO sprite_usage (user_id, day, ai) VALUES (?, ?, 1) ON CONFLICT(user_id, day) DO UPDATE SET ai = ai + 1";
  sql.exec(bump, userId, day);
  // left was read before the insert, and the insert adds exactly this take, so no second read is needed.
  return json({ ok: true, left: left - 1 });
}

/** Gives back an AI redraw. A failed one also counts toward the day's failure limit; blocked says whether that stops the viewer. */
export function refundAi(sql: SqlStorage, userId: string, day: string, failed: boolean): Response {
  if (!failed) {
    sql.exec("UPDATE sprite_usage SET ai = MAX(0, ai - 1) WHERE user_id = ? AND day = ?", userId, day);
    return json({ ok: true });
  }
  sql.exec(
    "INSERT INTO sprite_usage (user_id, day, ai_failed) VALUES (?, ?, 1) ON CONFLICT(user_id, day) DO UPDATE SET ai = MAX(0, ai - 1), ai_failed = ai_failed + 1",
    userId,
    day,
  );
  return json({ ok: true, blocked: usage(sql, userId, day).failed >= AI_FAILS_PER_DAY });
}
