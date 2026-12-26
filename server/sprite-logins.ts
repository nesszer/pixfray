// Viewer sprites looked up by Twitch login, for the !charac chat command (server/room-bot.ts).
/** The first row of a query, or undefined. */
const first = <T extends Record<string, SqlStorageValue>>(sql: SqlStorage, query: string, ...args: SqlStorageValue[]) =>
  sql.exec<T>(query, ...args).toArray()[0];

// The newest sprite of a viewer (by Twitch login, as stored) in one status, for !charac.
export function spriteOfLogin(room: { ctx: DurableObjectState }, login: string, status: "pending" | "live"): string {
  const query =
    "SELECT id FROM viewer_sprites WHERE lower(username) = ? AND status = ? ORDER BY created_at DESC, id LIMIT 1";
  return first<{ id: string }>(room.ctx.storage.sql, query, login, status)?.id || "";
}

// How many viewer accounts (user ids) have a sprite under this login in one status. Above 1, !charac can't pick one.
export function loginCount(room: { ctx: DurableObjectState }, login: string, status: "pending" | "live"): number {
  const query = "SELECT COUNT(DISTINCT user_id) AS n FROM viewer_sprites WHERE lower(username) = ? AND status = ?";
  return first<{ n: number }>(room.ctx.storage.sql, query, login, status)?.n || 0;
}

// The logins with a sprite waiting, oldest first (labels stay out of chat: nobody has checked them yet).
export function waitingLogins(room: { ctx: DurableObjectState }): string[] {
  return room.ctx.storage.sql
    .exec<{ username: string }>(
      "SELECT username FROM viewer_sprites WHERE status = 'pending' ORDER BY created_at, rowid",
    ) // rowid: send order when two land in one ms
    .toArray()
    .map((r) => r.username);
}
