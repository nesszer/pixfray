// Rank history: SQLite triggers on profiles write a rank_log row whenever elo, wins or losses change, so every path is
// recorded without remembering to call anything. Pruned past RANK_LOG_DAYS on start; owner routes in docs/CONTRACTS.md.

export const RANK_LOG_DAYS = 365;
const DAY_MS = 24 * 60 * 60 * 1000;
const NOW_MS = "CAST(unixepoch('subsec') * 1000 AS INTEGER)";
const ROW = `INSERT INTO rank_log (at, user_id, username, elo, wins, losses)
  VALUES (${NOW_MS}, NEW.user_id, NEW.username, NEW.elo, NEW.wins, NEW.losses)`;

/** One rank_log row as rankHistory returns it (GET /api/dev/ranks). */
export type RankRow = { at: number; userId: string; username: string; elo: number; wins: number; losses: number };
/** A fighter's rank: what rankBefore returns and restoreRank puts back. */
export type Rank = { elo: number; wins: number; losses: number };

/** Called from ChannelRoom's constructor, after the profiles table exists. */
export function ensureRankLogSchema(sql: SqlStorage, now: number): void {
  // table_info, not sqlite_master: that scan reads one row per table, index and trigger each time a room wakes
  const fresh = !sql.exec("PRAGMA table_info(rank_log)").toArray().length;
  // The leaderboard reads profiles in this order (room-leaderboard.ts leaderboard) and stops at 100 rows. The first build
  // writes one row per profile; if that is refused (the daily write limit), the room still starts, the leaderboard
  // sorts as before, and the next start tries again.
  try {
    sql.exec("CREATE INDEX IF NOT EXISTS profiles_rank ON profiles(elo DESC, wins DESC, username COLLATE NOCASE ASC)");
  } catch (e) {
    console.error(JSON.stringify({ log: "room", message: "leaderboard index not built", error: String(e) }));
  }
  sql.exec(
    "CREATE TABLE IF NOT EXISTS rank_log (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, user_id TEXT NOT NULL, username TEXT NOT NULL, elo INTEGER NOT NULL, wins INTEGER NOT NULL, losses INTEGER NOT NULL)",
  );
  sql.exec("CREATE INDEX IF NOT EXISTS rank_log_user ON rank_log(user_id, at)");
  sql.exec("CREATE INDEX IF NOT EXISTS rank_log_at ON rank_log(at)");
  // currentUserId's login fallback reads the newest row for a username (ORDER BY at DESC, id DESC LIMIT 1). Like
  // profiles_rank, a daily-write-limit refusal leaves the room starting with the old scan, and the next start retries.
  try {
    sql.exec("CREATE INDEX IF NOT EXISTS rank_log_username ON rank_log(username COLLATE NOCASE, at DESC, id DESC)");
  } catch (e) {
    console.error(JSON.stringify({ log: "room", message: "rank log username index not built", error: String(e) }));
  }
  sql.exec(`CREATE TRIGGER IF NOT EXISTS rank_log_insert AFTER INSERT ON profiles BEGIN ${ROW}; END`);
  sql.exec(
    `CREATE TRIGGER IF NOT EXISTS rank_log_update AFTER UPDATE OF elo, wins, losses ON profiles
     WHEN NEW.elo IS NOT OLD.elo OR NEW.wins IS NOT OLD.wins OR NEW.losses IS NOT OLD.losses BEGIN ${ROW}; END`,
  );
  // A room that had fighters before rank_log existed starts its history from their current ranks.
  if (fresh)
    sql.exec(
      "INSERT INTO rank_log (at, user_id, username, elo, wins, losses) SELECT ?, user_id, username, elo, wins, losses FROM profiles",
      now,
    );
  sql.exec("DELETE FROM rank_log WHERE at < ?", now - RANK_LOG_DAYS * DAY_MS);
}

/** Newest first. `user` is a user id, or a login: a login means the account that holds it now (see currentUserId). */
export function rankHistory(sql: SqlStorage, user: string, limit: number): RankRow[] {
  return sql
    .exec<RankRow>(
      "SELECT at, user_id AS userId, username, elo, wins, losses FROM rank_log WHERE user_id = ? ORDER BY at DESC, id DESC LIMIT ?",
      currentUserId(sql, user),
      limit,
    )
    .toArray();
}

/**
 * A user id stays itself. A login is the user id of the profile holding it (most recently seen), else of the newest
 * rank_log row under it, since a freed login has no profile.
 */
function currentUserId(sql: SqlStorage, user: string): string {
  const isId = sql
    .exec("SELECT 1 FROM profiles WHERE user_id = ? UNION SELECT 1 FROM rank_log WHERE user_id = ?", user, user)
    .toArray().length;
  if (isId) return user;
  const holder = sql
    .exec<{ userId: string }>(
      "SELECT user_id AS userId FROM profiles WHERE username = ? COLLATE NOCASE ORDER BY last_seen DESC, user_id LIMIT 1",
      user,
    )
    .toArray()[0];
  const lastLogged = sql
    .exec<{ userId: string }>(
      "SELECT user_id AS userId FROM rank_log WHERE username = ? COLLATE NOCASE ORDER BY at DESC, id DESC LIMIT 1",
      user,
    )
    .toArray()[0];
  return holder?.userId ?? lastLogged?.userId ?? user;
}

/** The fighter's last recorded rank strictly before `at`, or null. */
export function rankBefore(sql: SqlStorage, userId: string, at: number): Rank | null {
  const row = sql
    .exec<Rank>(
      "SELECT elo, wins, losses FROM rank_log WHERE user_id = ? AND at < ? ORDER BY at DESC, id DESC LIMIT 1",
      userId,
      at,
    )
    .toArray()[0];
  return row ? { elo: Number(row.elo), wins: Number(row.wins), losses: Number(row.losses) } : null;
}
