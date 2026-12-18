// Durable EventSub dedupe. Twitch redelivers a message (same Twitch-Eventsub-Message-Id) when it didn't see a 2xx in time,
// possibly to another isolate or after the room restarted, so an in-memory Map alone can play a command twice or send the
// bot's reply twice. The room records the ids of command messages in its own SQLite (no extra Durable Object request).
// Plain chat lines are not recorded (nothing but presence depends on them, and a row write each would add up in a busy
// chat).
//
// The invariant is one line: an id stays remembered at least as long as the Worker can still accept a redelivery of it.
// server/eventsub.ts accepts a message whose Twitch timestamp is EVENTSUB_MAX_AGE_MS old at most and EVENTSUB_MAX_SKEW_MS
// in the future at most, and the first delivery is recorded at its own arrival time, which can be up to the skew *before*
// that timestamp. So a redelivery the Worker still forwards can reach the room EVENTSUB_DEDUPE_MS after the first one did,
// and the window is exactly that. Both the takeover below and the sweep forget an id only past the window, so there is no
// millisecond in which a message still acceptable has already been forgotten; a window measured from the same numbers
// with the boundary the other way plays a still-valid command twice.
export const EVENTSUB_MAX_AGE_MS = 10 * 60_000;
export const EVENTSUB_MAX_SKEW_MS = 60_000;
export const EVENTSUB_DEDUPE_MS = EVENTSUB_MAX_AGE_MS + EVENTSUB_MAX_SKEW_MS;
const SWEEP_MS = 60_000;
const swept = new WeakMap<SqlStorage, number>(); // sql handle -> when it was last swept (the table exists once it has an entry)

// Records the id. True when it is new (play it), false when this room saw it within the last EVENTSUB_DEDUPE_MS.
export function claimMessage(sql: SqlStorage, id: string, now: number): boolean {
  if (!swept.has(sql)) {
    sql.exec("CREATE TABLE IF NOT EXISTS eventsub_seen (id TEXT PRIMARY KEY, at INTEGER NOT NULL)");
    swept.set(sql, 0);
  }
  // One statement, so it is atomic: a new id is inserted, one forgotten past the window is taken over, a live one returns nothing.
  const row = sql
    .exec(
      "INSERT INTO eventsub_seen (id, at) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET at = excluded.at WHERE eventsub_seen.at < ? RETURNING id",
      id,
      now,
      now - EVENTSUB_DEDUPE_MS,
    )
    .toArray()[0];
  // The first block of this function gave sql an entry
  if (now - swept.get(sql)! > SWEEP_MS) {
    swept.set(sql, now);
    sql.exec("DELETE FROM eventsub_seen WHERE at < ?", now - EVENTSUB_DEDUPE_MS);
  }
  return Boolean(row);
}
// A message that failed before it was handled can be redelivered: forget it so the retry is not taken for a duplicate.
export function releaseMessage(sql: SqlStorage, id: string): void {
  sql.exec("DELETE FROM eventsub_seen WHERE id = ?", id);
}
