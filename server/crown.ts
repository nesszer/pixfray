import type { ChannelRoom } from "./channel.ts";
import { logRoomEvent } from "./developer.ts";
import type { Duel, GameState } from "./model.ts";
import type { CheckinCrown, CrownPlace, CrownResult, CrownWeek } from "./replies.ts";
import { currentRows, keptRows, queryTag, writeTransaction } from "./room-kept.ts";
import { errorText, getProfileByUsername } from "./room-shared.ts";
import { channelPlatform } from "./platforms.ts";

// Weekly crown race: a ranked win is 3 points, a ranked loss 1. A week runs Monday 00:00 UTC to the next Monday.
// Last week's first place is the champion for the current week. Elo, dollars, pets and items never change with it.
const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
const WIN_POINTS = 3;
const LOSS_POINTS = 1;
// The same pair counts at most this many fights per UTC day; more are played out but score nothing.
export const PAIR_FIGHTS_PER_DAY = 3;
const BOARD_ROWS = 100;

export type CrownRow = {
  userId: string;
  username: string;
  displayName: string;
  points: number;
  wins: number;
  losses: number;
  lastAt: number;
};

// Monday 00:00 UTC at or before ms. Day 0 (1970-01-01) was a Thursday, so (days + 3) % 7 is 0 on Mondays.
export function weekStart(ms: number): number {
  const days = Math.floor(ms / DAY_MS);
  return (days - ((((days + 3) % 7) + 7) % 7)) * DAY_MS;
}

// 1st, 2nd, 3rd, 4th, 11th, 12th, 13th, 21st.
export function ordinal(n: number): string {
  const teen = n % 100 >= 11 && n % 100 <= 13;
  const suffix = teen ? "th" : ["th", "st", "nd", "rd"][n % 10] || "th";
  return n + suffix;
}

// weekStart(column) in SQL, for the whole ms since 1970 the race stores.
const weekSql = (column: string): string => `((${column} / ${DAY_MS} + 3) / 7 * 7 - 3) * ${DAY_MS}`;
// The time up to which fights are counted in crown_totals; NULL before the first count.
const CURSOR = "(SELECT through FROM crown_fold WHERE id = 1)";
const ADD_TO_TOTALS = `ON CONFLICT (user_id, week) DO UPDATE SET points = points + excluded.points,
  wins = wins + excluded.wins, losses = losses + excluded.losses, last_at = MAX(last_at, excluded.last_at)`;

// crown_totals is each fighter's week added up from crown_points, so a read adds only the fights shown since the last one
// (foldCrown). crown_fold.through is the time up to which fights are counted in it. No crown_fold row means crown_totals is
// empty and must be built. The triggers keep that true for a write to fights that are already counted.
// Run after ensureUploadSchema, which makes the kept_rows table.
export function createCrownTables(sql: SqlStorage): void {
  sql.exec(
    "CREATE TABLE IF NOT EXISTS crown_points (user_id TEXT NOT NULL, opponent_id TEXT NOT NULL, duel_id TEXT NOT NULL, points INTEGER NOT NULL, won INTEGER NOT NULL, shown_at INTEGER NOT NULL)",
  );
  sql.exec("CREATE INDEX IF NOT EXISTS crown_points_shown ON crown_points (shown_at)");
  sql.exec("CREATE TABLE IF NOT EXISTS crown_said (id INTEGER PRIMARY KEY CHECK (id = 1), week INTEGER NOT NULL)");
  sql.exec("CREATE TABLE IF NOT EXISTS crown_out (user_id TEXT PRIMARY KEY)");
  sql.exec("CREATE INDEX IF NOT EXISTS crown_points_pair ON crown_points (user_id, opponent_id, shown_at, won)");
  sql.exec(
    "CREATE TABLE IF NOT EXISTS crown_totals (user_id TEXT NOT NULL, week INTEGER NOT NULL, points INTEGER NOT NULL, wins INTEGER NOT NULL, losses INTEGER NOT NULL, last_at INTEGER NOT NULL, PRIMARY KEY (user_id, week)) WITHOUT ROWID",
  );
  sql.exec(
    "CREATE INDEX IF NOT EXISTS crown_totals_order ON crown_totals (week, points DESC, wins DESC, last_at, user_id, losses)",
  );
  sql.exec("CREATE TABLE IF NOT EXISTS crown_fold (id INTEGER PRIMARY KEY CHECK (id = 1), through INTEGER NOT NULL)");
  // A fight shown at or before the cursor is added at once.
  sql.exec(`CREATE TRIGGER IF NOT EXISTS crown_fold_insert AFTER INSERT ON crown_points
    WHEN NEW.shown_at <= ${CURSOR}
    BEGIN
      INSERT INTO crown_totals (user_id, week, points, wins, losses, last_at)
      VALUES (NEW.user_id, ${weekSql("NEW.shown_at")}, NEW.points, NEW.won, 1 - NEW.won, NEW.shown_at)
      ${ADD_TO_TOTALS};
    END`);
  // A counted fight that goes or changes on its own (a restore, an edit of the table) empties the totals: the next read
  // builds them again. forgetCrown and the weekly drop take their totals out first, so they don't set this off.
  const startOver = "BEGIN DELETE FROM crown_totals; DELETE FROM crown_fold; END";
  sql.exec(`CREATE TRIGGER IF NOT EXISTS crown_fold_delete AFTER DELETE ON crown_points
    WHEN OLD.shown_at <= ${CURSOR}
      AND EXISTS (SELECT 1 FROM crown_totals WHERE user_id = OLD.user_id AND week = ${weekSql("OLD.shown_at")})
    ${startOver}`);
  sql.exec(`CREATE TRIGGER IF NOT EXISTS crown_fold_update AFTER UPDATE OF user_id, points, won, shown_at ON crown_points
    WHEN (NEW.user_id IS NOT OLD.user_id OR NEW.points IS NOT OLD.points OR NEW.won IS NOT OLD.won
        OR NEW.shown_at IS NOT OLD.shown_at)
      AND MIN(OLD.shown_at, NEW.shown_at) <= ${CURSOR}
    ${startOver}`);
  createCrownKept(sql);
}

// Each write to a table the saved board is read from clears it (kept_rows, room-kept.ts). That table must exist first. A
// duel writes the fighters' names again unchanged, which clears nothing.
function createCrownKept(sql: SqlStorage): void {
  const named = ["user_id", "username", "display_name"];
  const changed = named.map((column) => `NEW.${column} IS NOT OLD.${column}`).join(" OR ");
  for (const [name, when] of [
    ["kept_crown_totals_insert", "AFTER INSERT ON crown_totals"],
    ["kept_crown_totals_update", "AFTER UPDATE ON crown_totals"],
    ["kept_crown_totals_delete", "AFTER DELETE ON crown_totals"],
    ["kept_crown_out_insert", "AFTER INSERT ON crown_out"],
    ["kept_crown_out_update", "AFTER UPDATE ON crown_out"],
    ["kept_crown_out_delete", "AFTER DELETE ON crown_out"],
    ["kept_crown_profiles_insert", "AFTER INSERT ON profiles"],
    ["kept_crown_profiles_update", `AFTER UPDATE OF ${named.join(", ")} ON profiles WHEN ${changed}`],
    ["kept_crown_profiles_delete", "AFTER DELETE ON profiles"],
  ]) {
    sql.exec(`CREATE TRIGGER IF NOT EXISTS ${name} ${when} BEGIN DELETE FROM kept_rows WHERE key = 'crown'; END`);
  }
}

const foldedThrough = (room: ChannelRoom): number | undefined =>
  room.ctx.storage.sql.exec<{ through: number }>("SELECT through FROM crown_fold WHERE id = 1").toArray()[0]?.through;

// Adds the fights shown since the last count, up to "through" (never past now, or a hidden fight would show), to the
// totals. The first count takes in this week and the last. Writes nothing when no new fight was shown.
function foldCrown(room: ChannelRoom, through: number): void {
  const sql = room.ctx.storage.sql;
  const cursor = foldedThrough(room);
  if (cursor !== undefined && cursor >= through) return;
  const after = cursor ?? weekStart(through) - WEEK_MS - 1;
  const fresh = "FROM crown_points WHERE shown_at > ? AND shown_at <= ?";
  if (!sql.exec(`SELECT 1 ${fresh} LIMIT 1`, after, through).toArray().length) return;
  writeTransaction(room.ctx, () => {
    sql.exec(
      `INSERT INTO crown_totals (user_id, week, points, wins, losses, last_at)
       SELECT user_id, ${weekSql("shown_at")} AS w, SUM(points), SUM(won), SUM(1 - won), MAX(shown_at) ${fresh}
       GROUP BY user_id, w ${ADD_TO_TOTALS}`,
      after,
      through,
    );
    sql.exec(
      "INSERT INTO crown_fold (id, through) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET through = excluded.through",
      through,
    );
  });
}

// foldCrown for a read. False when the totals couldn't be written: the read then answers from the totals as they are, and
// that answer is not kept.
function tryFold(room: ChannelRoom, through: number): boolean {
  try {
    foldCrown(room, through);
    return true;
  } catch (error) {
    console.warn("crown totals not updated", errorText(error));
    return false;
  }
}

// Fighters a mod took out of the race (setCrownOut). Their points stay saved but hidden, so putting them back restores them.
const isOut = (room: ChannelRoom, userId: string): boolean =>
  room.ctx.storage.sql.exec("SELECT 1 FROM crown_out WHERE user_id = ?", userId).toArray().length > 0;

// Scores the ranked duels that end at now, once each (the duel's crown mark). An older finished duel never scores: one from
// before the race existed could change the champion mid-week. settleDuels (room-economy.ts) runs it in the transaction that
// ends a duel; the caller writes state when this returns true. A fight with someone out of the race scores for neither side.
export function recordCrown(room: ChannelRoom, state: GameState, now: number): boolean {
  const sql = room.ctx.storage.sql;
  const fighters = new Map(state.players.map((player) => [player.userId, player]));
  const saved = (userId: string) => {
    const player = fighters.get(userId);
    return Boolean(player?.registered && !player.bot);
  };
  let marked = false;
  for (const duel of state.duels) {
    if (duel.status !== "completed" || duel.endedAt !== now || !duel.winnerId || duel.unrated || duel.crown) continue;
    const winner = duel.winnerId;
    const loser = duel.a === winner ? duel.b : duel.a;
    if (!saved(winner) || !saved(loser) || isOut(room, winner) || isOut(room, loser)) continue;
    const shownAt = duel.revealAt || now;
    const day = Math.floor(shownAt / DAY_MS) * DAY_MS;
    // One won=1 row per counted fight, so this counts the pair's fights on that day in either direction.
    const played = sql
      .exec<{ fights: number }>(
        "SELECT COUNT(*) AS fights FROM crown_points WHERE user_id IN (?, ?) AND opponent_id IN (?, ?) AND won = 1 AND shown_at >= ? AND shown_at < ?",
        winner,
        loser,
        winner,
        loser,
        day,
        day + DAY_MS,
      )
      .toArray()[0]?.fights;
    if ((played ?? 0) >= PAIR_FIGHTS_PER_DAY) {
      duel.crown = "capped";
    } else {
      const insert =
        "INSERT INTO crown_points (user_id, opponent_id, duel_id, points, won, shown_at) VALUES (?, ?, ?, ?, ?, ?)";
      sql.exec(insert, winner, loser, duel.id, WIN_POINTS, 1, shownAt);
      sql.exec(insert, loser, winner, duel.id, LOSS_POINTS, 0, shownAt);
      duel.crown = "counted";
    }
    marked = true;
  }
  if (marked) {
    // Last week's rows stay: they name the champion. Totals go first, so the trigger on crown_points finds none to empty.
    const lastWeek = weekStart(now) - WEEK_MS;
    sql.exec("DELETE FROM crown_totals WHERE week < ?", lastWeek);
    sql.exec("DELETE FROM crown_points WHERE shown_at < ?", lastWeek);
  }
  return marked;
}

// One week's race, best first, without fighters taken out, counting only fights chat has seen by "through" (or by the
// last count, when that is later). Adds the whole week up and saves nothing: it is for tests, and for a result asked
// before its fight is shown.
export function standings(room: ChannelRoom, week: number, through: number): CrownRow[] {
  const cursor = foldedThrough(room) ?? week - 1;
  return room.ctx.storage.sql
    .exec<CrownRow>(
      `SELECT c.user_id AS userId, SUM(c.points) AS points, SUM(c.wins) AS wins, SUM(c.losses) AS losses,
         MAX(c.last_at) AS lastAt, p.username AS username, p.display_name AS displayName
       FROM (
         SELECT user_id, points, wins, losses, last_at FROM crown_totals WHERE week = ?
         UNION ALL
         SELECT user_id, points, won, 1 - won, shown_at FROM crown_points
         WHERE shown_at > ? AND shown_at < ? AND shown_at <= ?
       ) c JOIN profiles p ON p.user_id = c.user_id
       WHERE c.user_id NOT IN (SELECT user_id FROM crown_out)
       GROUP BY c.user_id
       ORDER BY points DESC, wins DESC, lastAt ASC, c.user_id ASC`,
      week,
      Math.max(cursor, week - 1),
      week + WEEK_MS,
      through,
    )
    .toArray();
}

const ROW_FIELDS = `t.user_id AS userId, p.username AS username, p.display_name AS displayName, t.points AS points,
  t.wins AS wins, t.losses AS losses, t.last_at AS lastAt`;
// A week's saved totals in race order (the index and the fixed join order need no sort), without fighters taken out.
const IN_RACE = `FROM crown_totals t INDEXED BY crown_totals_order CROSS JOIN profiles p ON p.user_id = t.user_id
  WHERE t.week = ? AND NOT EXISTS (SELECT 1 FROM crown_out o WHERE o.user_id = t.user_id)`;

// The first fighters of a week, from the saved totals.
const topRows = (room: ChannelRoom, week: number, limit: number): CrownRow[] =>
  room.ctx.storage.sql
    .exec<CrownRow>(
      `SELECT ${ROW_FIELDS} ${IN_RACE} ORDER BY t.points DESC, t.wins DESC, t.last_at, t.user_id LIMIT ?`,
      week,
      limit,
    )
    .toArray();

// Last week's first place, or null. Kept in memory: every snapshot asks, and an unchanged room reads no table for it.
export function champion(room: ChannelRoom, now: number): CrownRow | null {
  const week = weekStart(now);
  const key = "crownChampion",
    tag = queryTag(key, [week]);
  const hit = currentRows<CrownRow>(room.ctx, key, tag, { saved: false });
  if (hit) return hit[0] ?? null;
  const read = () => topRows(room, week - WEEK_MS, 1);
  // Last week is complete once the count has reached this one.
  if ((foldedThrough(room) ?? -Infinity) < week && !tryFold(room, now)) return read()[0] ?? null;
  return keptRows(room.ctx, key, tag, read, { saved: false, now })[0] ?? null;
}

// A deleted profile leaves the race; their opponents keep their points. Being out of the race outlasts it: a new fighter
// on the same account is still out.
export function forgetCrown(room: ChannelRoom, userId: string): void {
  const sql = room.ctx.storage.sql;
  // In this order: with their totals gone first, the trigger on crown_points leaves everyone else's as they are, and their
  // own rows still name the opponents to update.
  writeTransaction(room.ctx, () => {
    sql.exec("DELETE FROM crown_totals WHERE user_id = ?", userId);
    sql.exec(
      "UPDATE crown_points SET opponent_id = '' WHERE opponent_id = ? AND user_id IN (SELECT opponent_id FROM crown_points WHERE user_id = ?)",
      userId,
      userId,
    );
    sql.exec("DELETE FROM crown_points WHERE user_id = ?", userId);
  });
}

// The fighters out of the race, for the mod page.
export type CrownOut = { userId: string; username: string; displayName: string };
export const crownOut = (room: ChannelRoom): CrownOut[] =>
  // CROSS JOIN: start from the few fighters out, or SQLite reads every profile in name order to skip the sort.
  room.ctx.storage.sql
    .exec<CrownOut>(
      `SELECT p.user_id AS userId, p.username AS username, p.display_name AS displayName
       FROM crown_out o CROSS JOIN profiles p ON p.user_id = o.user_id ORDER BY p.username COLLATE NOCASE`,
    )
    .toArray();

// A mod takes a saved fighter out of the race, or puts them back, by Twitch login. A champion taken out passes the crown to
// last week's runner-up. The fighter, their rank, dollars and items don't change.
export function setCrownOut(
  room: ChannelRoom,
  channel: string,
  { username, out }: { username?: unknown; out?: unknown },
  actorId: string,
  actorName: string,
) {
  if (typeof out !== "boolean") return { ok: false, reason: "invalid_out" };
  const state = room.readState(channel),
    profile = getProfileByUsername(room, username, state.config, channelPlatform(channel) ?? "twitch");
  if (!profile) return { ok: false, reason: "profile_not_found" };
  room.ctx.storage.sql.exec(
    out ? "INSERT OR IGNORE INTO crown_out (user_id) VALUES (?)" : "DELETE FROM crown_out WHERE user_id = ?",
    profile.userId,
  );
  room.broadcast(state); // overlays move the crown at once
  const did = out ? "took" : "put",
    where = out ? "out of the crown race" : "back in the crown race";
  logRoomEvent(room, "command", `${actorName || actorId} ${did} ${profile.username} ${where}`, {
    channel,
    action: "crownOut",
    actorId,
    actorName,
    username: profile.username,
    out,
  });
  return {
    ok: true,
    reason: out ? "crown_out" : "crown_in",
    displayName: profile.displayName || profile.username,
    crownOut: crownOut(room),
  };
}

type PublicRow = Omit<CrownRow, "lastAt">;
export type CrownBoard = { week: number; resetsAt: number; champion: PublicRow | null; rows: PublicRow[] };

const publicRow = ({ userId, username, displayName, points, wins, losses }: CrownRow) => ({
  userId,
  username,
  displayName,
  points,
  wins,
  losses,
});
export function crownBoard(room: ChannelRoom, now = Date.now()): CrownBoard {
  const week = weekStart(now);
  // Last week's first place (holder 1), then this week's rows.
  const read = () => [
    ...topRows(room, week - WEEK_MS, 1).map((row) => ({ ...row, holder: 1 })),
    ...topRows(room, week, BOARD_ROWS).map((row) => ({ ...row, holder: 0 })),
  ];
  const rows = tryFold(room, now)
    ? keptRows(room.ctx, "crown", queryTag("crown board 1", [week]), read, { now })
    : read();
  const holder = rows.find((row) => row.holder);
  return {
    week,
    resetsAt: week + WEEK_MS,
    champion: holder ? publicRow(holder) : null,
    rows: rows.filter((row) => !row.holder).map(publicRow),
  };
}

const gap = (other: CrownRow, by: number) => ({ name: other.displayName, login: other.username, by });
const placeWith = (place: number, me: CrownRow, above?: CrownRow, second?: CrownRow): CrownPlace => ({
  place,
  points: me.points,
  ...(above ? { above: gap(above, above.points - me.points) } : {}),
  ...(place === 1 && second ? { second: gap(second, me.points - second.points) } : {}),
});
// A fighter's place, with the fighter above, or for first place the runner-up.
function placeOf(rows: CrownRow[], userId: string): CrownPlace | null {
  const i = rows.findIndex((row) => row.userId === userId);
  const me = rows[i];
  return me ? placeWith(i + 1, me, rows[i - 1], rows[1]) : null;
}
// placeOf from a week's saved totals, reading only the rows ahead.
function placeIn(room: ChannelRoom, week: number, userId: string): CrownPlace | null {
  const sql = room.ctx.storage.sql;
  const me = sql
    .exec<CrownRow>(
      `SELECT ${ROW_FIELDS} FROM crown_totals t JOIN profiles p ON p.user_id = t.user_id
       WHERE t.user_id = ? AND t.week = ? AND NOT EXISTS (SELECT 1 FROM crown_out o WHERE o.user_id = t.user_id)`,
      userId,
      week,
    )
    .toArray()[0];
  if (!me) return null;
  const ahead = `${IN_RACE} AND t.points >= ? AND (t.points > ? OR (t.points = ? AND (t.wins > ? OR (t.wins = ?
    AND (t.last_at < ? OR (t.last_at = ? AND t.user_id < ?))))))`;
  const mine = [week, me.points, me.points, me.points, me.wins, me.wins, me.lastAt, me.lastAt, me.userId];
  const place = (sql.exec<{ n: number }>(`SELECT COUNT(*) AS n ${ahead}`, ...mine).toArray()[0]?.n ?? 0) + 1;
  if (place === 1) return placeWith(place, me, undefined, topRows(room, week, 2)[1]);
  const [above] = sql
    .exec<CrownRow>(
      `SELECT ${ROW_FIELDS} ${ahead} ORDER BY t.points, t.wins, t.last_at DESC, t.user_id DESC LIMIT 1`,
      ...mine,
    )
    .toArray();
  return placeWith(place, me, above);
}

// The crown part of a duel's result line: the winner's place at the reveal, "capped" past the pair's daily limit, or
// undefined for a duel outside the race.
export function crownResult(room: ChannelRoom, duel: Duel, now: number): CrownResult | undefined {
  if (duel.crown !== "counted") return duel.crown;
  const through = duel.revealAt ?? now;
  const week = weekStart(through),
    winner = String(duel.winnerId);
  tryFold(room, Math.min(through, now));
  // Asked before its fight is shown: added up on the side, so the fight stays off the board until then.
  const hidden =
    through > now &&
    room.ctx.storage.sql
      .exec(
        `SELECT 1 FROM crown_points WHERE shown_at > COALESCE(${CURSOR}, ?) AND shown_at <= ? LIMIT 1`,
        week - 1,
        through,
      )
      .toArray().length > 0;
  const place = hidden ? placeOf(standings(room, week, through), winner) : placeIn(room, week, winner);
  return place ? { ...place, won: WIN_POINTS } : undefined;
}

// The race as !daily tells it: the viewer's place, or the leader when they have no points. Undefined while nobody has any,
// and for a fighter out of the race.
export function crownCheckin(room: ChannelRoom, userId: string, now: number): CheckinCrown | undefined {
  const week = weekStart(now);
  foldCrown(room, now); // inside the check-in's transaction, so a failed write fails with it
  const leader = topRows(room, week, 1)[0];
  if (!leader || isOut(room, userId)) return undefined;
  return placeIn(room, week, userId) ?? { leader: gap(leader, leader.points) };
}

// Last week's result for the new-week line, or null when it was said this week or nobody scored last week.
export function newWeek(room: ChannelRoom, now: number): CrownWeek | null {
  const week = weekStart(now);
  const said = room.ctx.storage.sql.exec<{ week: number }>("SELECT week FROM crown_said WHERE id = 1").toArray()[0];
  if (said && said.week >= week) return null;
  if ((foldedThrough(room) ?? -Infinity) < week) tryFold(room, now);
  const [first, second] = topRows(room, week - WEEK_MS, 2);
  if (!first) return null;
  return {
    winner: first.displayName,
    points: first.points,
    ...(second ? { second: gap(second, first.points - second.points) } : {}),
  };
}

// Says the new-week line once a week through post, which answers whether it went out. Marked as said before the send, so
// two at once say it once; the mark comes off when it didn't go out, so the next chance posts it.
export async function sayNewWeek(
  room: ChannelRoom,
  now: number,
  post: (won: CrownWeek) => Promise<boolean>,
): Promise<void> {
  const won = newWeek(room, now);
  if (!won) return;
  const mark = (week: number) =>
    room.ctx.storage.sql.exec(
      "INSERT INTO crown_said (id, week) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET week = excluded.week",
      week,
    );
  mark(weekStart(now));
  if (!(await post(won))) mark(0);
}
