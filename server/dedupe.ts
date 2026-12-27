// Durable EventSub dedupe. Twitch redelivers a message (same Twitch-Eventsub-Message-Id:
// https://dev.twitch.tv/docs/eventsub#handling-duplicate-events) when it didn't see a 2xx in time, possibly to another
// isolate or after the room restarted, so an in-memory Map alone can play a command twice or send the bot's reply
// twice. The room records the ids of command messages in its own SQLite (no extra Durable Object request). Plain chat
// lines are not recorded (nothing but presence depends on them, and a row write each would add up in a busy chat).
//
// The invariant: an id stays remembered at least as long as the Worker can still accept a redelivery of it. A row
// stores the message's own Twitch timestamp (`at`), the number server/eventsub.ts compares on, so both checks count
// from one value instead of from the room's arrival time - which sits between the Worker's clock read and the message
// stamp, and can move by whatever the two clocks and the Worker->room hop differ by. server/eventsub.ts accepts a
// timestamp EVENTSUB_MAX_AGE_MS old at most (and EVENTSUB_MAX_SKEW_MS in the future, which costs nothing here: a
// stamp ahead of the room's clock simply ages later). Both the takeover below and the sweep forget a row only past
// EVENTSUB_DEDUPE_MS = that age limit + EVENTSUB_CLOCK_MARGIN_MS, the margin covering the clock difference and the
// hop. The margin is a stated safety factor, not a measured one: a room that claims an id several seconds after the
// Worker checked it is still inside it, and one minute of extra rows in a table swept every minute costs nothing.
//
// One assumption, stated because nothing in the code enforces it: a redelivery carries the original
// Message-Timestamp and only Twitch's retry counters move. Twitch documents the id as reused
// (https://dev.twitch.tv/docs/eventsub#handling-duplicate-events) and the timestamp as when Twitch sent the
// notification
// (https://dev.twitch.tv/docs/eventsub/handling-webhook-events), without saying which of the two a retry restamps. A
// retry stamped fresh is acceptable however old the first delivery was, and no window keyed on the timestamp can
// cover it. What does is the game's own list of the command message ids it applied (server/game.ts,
// appliedMessageIds), and that covers only the commands that run through the game reducer (!fight, with its hidden
// aliases !challenge and !duel, plus !accept, !decline, !rematch). A QUICK_COMMANDS line - !fray, !give, !pay,
// !checkin, !wallet - never reaches that list or the reducer's own staleness check, so this window is its only defense
// against a fresh-stamped retry.
export const EVENTSUB_MAX_AGE_MS = 10 * 60_000;
export const EVENTSUB_MAX_SKEW_MS = 60_000;
/** How much longer than the Worker's age limit a row lives: the room's clock and hop against the Worker's. */
export const EVENTSUB_CLOCK_MARGIN_MS = 60_000;
export const EVENTSUB_DEDUPE_MS = EVENTSUB_MAX_AGE_MS + EVENTSUB_CLOCK_MARGIN_MS;
const SWEEP_MS = 60_000;
const DAY_MS = 86_400_000;
type Seen = { sweptAt: number; day: number; used: number };
const rooms = new WeakMap<SqlStorage, Seen>(); // sql handle -> its sweep time and today's count (the tables exist once it has an entry)

// Today's count is the ids still in eventsub_seen plus, in command_day, the ones today's sweeps already deleted. So a
// room that slept or restarted counts on exactly where it was, without a write per command.
function seenOf(sql: SqlStorage, now: number): Seen {
  const day = Math.floor(now / DAY_MS);
  let seen = rooms.get(sql);
  if (seen?.day === day) return seen;
  if (!seen) {
    sql.exec("CREATE TABLE IF NOT EXISTS eventsub_seen (id TEXT PRIMARY KEY, at INTEGER NOT NULL)");
    sql.exec(
      "CREATE TABLE IF NOT EXISTS command_day (id INTEGER PRIMARY KEY, day INTEGER NOT NULL, n INTEGER NOT NULL)",
    );
  }
  const kept = sql.exec<{ n: number }>("SELECT n FROM command_day WHERE id = 1 AND day = ?", day).toArray()[0]?.n || 0;
  const used = kept + idsSince(sql, day * DAY_MS, (day + 1) * DAY_MS);
  rooms.set(sql, (seen = { sweptAt: seen?.sweptAt || 0, day, used }));
  return seen;
}
const idsSince = (sql: SqlStorage, from: number, before: number): number =>
  sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM eventsub_seen WHERE at >= ? AND at < ?", from, before).toArray()[0]
    ?.n || 0;

/** Command messages this room has recorded since 00:00 UTC, when Cloudflare's daily limits reset. */
export const commandsToday = (sql: SqlStorage, now: number): number => seenOf(sql, now).used;

/** Records `id` with the message's own Twitch timestamp `at` (the room's arrival time when it has none). True when it
 *  is new (play it), false while the room remembers it, i.e. less than EVENTSUB_DEDUPE_MS past `at`. `now` is the
 *  room's clock and only ages the rows. */
export function claimMessage(sql: SqlStorage, id: string, at: number, now: number): boolean {
  const seen = seenOf(sql, now);
  const gone = now - EVENTSUB_DEDUPE_MS;
  // One statement, so it is atomic: a new id is inserted, one forgotten past the window is taken over, a live one returns nothing.
  const row = sql
    .exec(
      "INSERT INTO eventsub_seen (id, at) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET at = excluded.at WHERE eventsub_seen.at < ? RETURNING id",
      id,
      at,
      gone,
    )
    .toArray()[0];
  if (row && Math.floor(at / DAY_MS) === seen.day) seen.used++; // a line stamped across midnight belongs to its own day
  if (now - seen.sweptAt > SWEEP_MS) {
    seen.sweptAt = now;
    const today = idsSince(sql, seen.day * DAY_MS, gone);
    if (today)
      sql.exec(
        "INSERT INTO command_day (id, day, n) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET n = CASE WHEN day = excluded.day THEN n + excluded.n ELSE excluded.n END, day = excluded.day",
        seen.day,
        today,
      );
    sql.exec("DELETE FROM eventsub_seen WHERE at < ?", gone);
  }
  return Boolean(row);
}
// A message that failed before it was handled can be redelivered: forget it so the retry is not taken for a duplicate,
// and give back its command from today's count when it was stamped today (claimMessage counted it).
export function releaseMessage(sql: SqlStorage, id: string): void {
  const row = sql.exec<{ at: number }>("DELETE FROM eventsub_seen WHERE id = ? RETURNING at", id).toArray()[0];
  const seen = rooms.get(sql);
  if (row && seen && Math.floor(row.at / DAY_MS) === seen.day) seen.used--;
}
