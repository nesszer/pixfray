import type { ChannelRoom } from "./channel.ts";
import { logRoomEvent } from "./developer.ts";
import type { Duel, GameState } from "./model.ts";
import type { CheckinCrown, CrownPlace, CrownResult, CrownWeek } from "./replies.ts";
import { getProfileByUsername } from "./room-shared.ts";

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

// Champions are cached per room, keyed by the week they reign over; a newly scored duel, a deleted profile or a
// fighter taken out of the race clears it.
const championCache = new WeakMap<ChannelRoom, { week: number; row: CrownRow | null }>();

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

export function createCrownTables(sql: SqlStorage): void {
  sql.exec(
    "CREATE TABLE IF NOT EXISTS crown_points (user_id TEXT NOT NULL, opponent_id TEXT NOT NULL, duel_id TEXT NOT NULL, points INTEGER NOT NULL, won INTEGER NOT NULL, shown_at INTEGER NOT NULL)",
  );
  sql.exec("CREATE INDEX IF NOT EXISTS crown_points_shown ON crown_points (shown_at)");
  sql.exec("CREATE TABLE IF NOT EXISTS crown_said (id INTEGER PRIMARY KEY CHECK (id = 1), week INTEGER NOT NULL)");
  sql.exec("CREATE TABLE IF NOT EXISTS crown_out (user_id TEXT PRIMARY KEY)");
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
        "SELECT COUNT(*) AS fights FROM crown_points WHERE won = 1 AND ((user_id = ? AND opponent_id = ?) OR (user_id = ? AND opponent_id = ?)) AND shown_at >= ? AND shown_at < ?",
        winner,
        loser,
        loser,
        winner,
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
    // Last week's rows stay: they name the champion.
    sql.exec("DELETE FROM crown_points WHERE shown_at < ?", weekStart(now) - WEEK_MS);
    championCache.delete(room);
  }
  return marked;
}

// One week's race, best first, without fighters taken out, counting only fights chat has seen by "through". Ties: more wins, then who got there first.
export function standings(room: ChannelRoom, week: number, through: number): CrownRow[] {
  return room.ctx.storage.sql
    .exec<CrownRow>(
      `SELECT c.user_id AS userId, SUM(c.points) AS points, SUM(c.won) AS wins, SUM(1 - c.won) AS losses,
         MAX(c.shown_at) AS lastAt, p.username AS username, p.display_name AS displayName
       FROM crown_points c JOIN profiles p ON p.user_id = c.user_id
       WHERE c.shown_at >= ? AND c.shown_at < ? AND c.shown_at <= ?
         AND c.user_id NOT IN (SELECT user_id FROM crown_out)
       GROUP BY c.user_id
       ORDER BY points DESC, wins DESC, lastAt ASC, c.user_id ASC`,
      week,
      week + WEEK_MS,
      through,
    )
    .toArray();
}

// Last week's first place, or null. Cached per room for the week it reigns over.
export function champion(room: ChannelRoom, now: number): CrownRow | null {
  const week = weekStart(now);
  const cached = championCache.get(room);
  if (cached?.week === week) return cached.row;
  const row = standings(room, week - WEEK_MS, now)[0] ?? null;
  championCache.set(room, { week, row });
  return row;
}

// A deleted profile leaves the race; their opponents keep their points. Being out of the race outlasts it: a new fighter
// on the same account is still out.
export function forgetCrown(room: ChannelRoom, userId: string): void {
  const sql = room.ctx.storage.sql;
  sql.exec("DELETE FROM crown_points WHERE user_id = ?", userId);
  sql.exec("UPDATE crown_points SET opponent_id = '' WHERE opponent_id = ?", userId);
  championCache.delete(room);
}

// The fighters out of the race, for the mod page.
export type CrownOut = { userId: string; username: string; displayName: string };
export const crownOut = (room: ChannelRoom): CrownOut[] =>
  room.ctx.storage.sql
    .exec<CrownOut>(
      `SELECT p.user_id AS userId, p.username AS username, p.display_name AS displayName
       FROM crown_out o JOIN profiles p ON p.user_id = o.user_id ORDER BY p.username COLLATE NOCASE`,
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
    profile = getProfileByUsername(room, username, state.config);
  if (!profile) return { ok: false, reason: "profile_not_found" };
  room.ctx.storage.sql.exec(
    out ? "INSERT OR IGNORE INTO crown_out (user_id) VALUES (?)" : "DELETE FROM crown_out WHERE user_id = ?",
    profile.userId,
  );
  championCache.delete(room);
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
  const holder = champion(room, now);
  return {
    week,
    resetsAt: week + WEEK_MS,
    champion: holder && publicRow(holder),
    rows: standings(room, week, now).slice(0, BOARD_ROWS).map(publicRow),
  };
}

const gap = (other: CrownRow, by: number) => ({ name: other.displayName, login: other.username, by });
// A fighter's place, with the fighter above, or for first place the runner-up.
function placeOf(rows: CrownRow[], userId: string): CrownPlace | null {
  const i = rows.findIndex((row) => row.userId === userId);
  const me = rows[i];
  if (!me) return null;
  const above = rows[i - 1],
    second = rows[1];
  return {
    place: i + 1,
    points: me.points,
    ...(above ? { above: gap(above, above.points - me.points) } : {}),
    ...(i === 0 && second ? { second: gap(second, me.points - second.points) } : {}),
  };
}

// The crown part of a duel's result line: the winner's place at the reveal, "capped" past the pair's daily limit, or
// undefined for a duel outside the race.
export function crownResult(room: ChannelRoom, duel: Duel, now: number): CrownResult | undefined {
  if (duel.crown !== "counted") return duel.crown;
  const through = duel.revealAt ?? now;
  const place = placeOf(standings(room, weekStart(through), through), String(duel.winnerId));
  return place ? { ...place, won: WIN_POINTS } : undefined;
}

// The race as !daily tells it: the viewer's place, or the leader when they have no points. Undefined while nobody has any,
// and for a fighter out of the race.
export function crownCheckin(room: ChannelRoom, userId: string, now: number): CheckinCrown | undefined {
  const rows = standings(room, weekStart(now), now);
  const leader = rows[0];
  if (!leader || isOut(room, userId)) return undefined;
  return placeOf(rows, userId) ?? { leader: gap(leader, leader.points) };
}

// Last week's result for the new-week line, or null when it was said this week or nobody scored last week.
export function newWeek(room: ChannelRoom, now: number): CrownWeek | null {
  const week = weekStart(now);
  const said = room.ctx.storage.sql.exec<{ week: number }>("SELECT week FROM crown_said WHERE id = 1").toArray()[0];
  if (said && said.week >= week) return null;
  const [first, second] = standings(room, week - WEEK_MS, now);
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
