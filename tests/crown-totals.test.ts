// The weekly crown race read from its saved totals (cheaper reads): every answer equals the full sum over crown_points,
// the totals are kept up to date instead of made again, and the public route keeps a short edge copy. Run with:
// node --import ./tests/register.ts --test tests/crown-totals.test.ts
import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import worker from "../server/worker.ts";
import {
  champion,
  crownBoard,
  crownCheckin,
  crownOut,
  crownResult,
  newWeek,
  recordCrown,
  setCrownOut,
  weekStart,
} from "../server/crown.ts";
import type { CrownRow } from "../server/crown.ts";
import type { Duel, Player } from "../server/model.ts";
import { room, type TestRoom } from "./channel-room.ts";
import { fakeCaches } from "./fake-edge-cache.ts";
import { asEnv, fakeCtx, must, type Loose } from "./fakes.ts";
import { namespace, ORIGIN, req, SECRETS, sqliteAuth } from "./worker-fakes.ts";

const CHANNEL = "nesszerra";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
const MONDAY = Date.UTC(2026, 11, 21); // 2026-12-21 is a Monday
const NOON = MONDAY + 2 * DAY + DAY / 2;
const MARK = 1000;

// ---------- the answer key: the race as a full sum over crown_points ----------

/** One week's race, best first, counting the fights shown by `through`. */
const fullSum = (r: TestRoom, week: number, through: number): CrownRow[] =>
  r.sql(
    `SELECT c.user_id AS userId, SUM(c.points) AS points, SUM(c.won) AS wins, SUM(1 - c.won) AS losses,
       MAX(c.shown_at) AS lastAt, p.username AS username, p.display_name AS displayName
     FROM crown_points c JOIN profiles p ON p.user_id = c.user_id
     WHERE c.shown_at >= ? AND c.shown_at < ? AND c.shown_at <= ?
       AND c.user_id NOT IN (SELECT user_id FROM crown_out)
     GROUP BY c.user_id
     ORDER BY points DESC, wins DESC, lastAt ASC, c.user_id ASC`,
    week,
    week + WEEK,
    through,
  );
/** The time through which fights are in the saved totals; undefined before the first one is. */
const cursor = (r: TestRoom): number | undefined => r.sql("SELECT through FROM crown_fold WHERE id = 1")[0]?.through;
/** The later of the asked time and the saved cursor: the moment an answer stands for. Asked after the answer was read. */
const asOf = (r: TestRoom, asked: number) => Math.max(asked, cursor(r) ?? asked);

const publicRow = ({ userId, username, displayName, points, wins, losses }: CrownRow) => ({
  userId,
  username,
  displayName,
  points,
  wins,
  losses,
});
const gap = (row: CrownRow, by: number) => ({ name: row.displayName, login: row.username, by });
const boardOf = (now: number, rows: CrownRow[], last: CrownRow[]) => ({
  week: weekStart(now),
  resetsAt: weekStart(now) + WEEK,
  champion: last[0] ? publicRow(last[0]) : null,
  rows: rows.slice(0, 100).map(publicRow),
});
function placeOf(rows: CrownRow[], userId: string) {
  const i = rows.findIndex((row) => row.userId === userId);
  const me = rows[i],
    above = rows[i - 1],
    second = rows[1];
  if (!me) return undefined;
  return {
    place: i + 1,
    points: me.points,
    ...(above ? { above: gap(above, above.points - me.points) } : {}),
    ...(i === 0 && second ? { second: gap(second, me.points - second.points) } : {}),
  };
}
const resultOf = (rows: CrownRow[], userId: string) => {
  const place = placeOf(rows, userId);
  return place && { ...place, won: 3 };
};
/** The board the full sum gives at `now`. */
const keyBoard = (r: TestRoom, now: number) =>
  boardOf(now, fullSum(r, weekStart(now), asOf(r, now)), fullSum(r, weekStart(now) - WEEK, asOf(r, now)));
/** As JSON carries it: a missing field and an undefined one are the same answer. */
const plain = (value: unknown): Loose => JSON.parse(JSON.stringify(value ?? null));
const same = (got: unknown, want: unknown, what: string) => assert.deepEqual(plain(got), plain(want), what);

/** Reads the board and holds it to the full sum, key order included. */
function rightBoard(r: TestRoom, now: number, what: string) {
  const got = crownBoard(r, now);
  assert.equal(JSON.stringify(got), JSON.stringify(keyBoard(r, now)), what);
  return got;
}

// ---------- the room and its clock ----------

/** Date.now() under the test's control, so a snapshot sent on the side reads the same clock as the test. */
function clock(t: TestContext, start: number) {
  let now = start;
  t.mock.timers.enable({ apis: ["Date"], now });
  return {
    get now() {
      return now;
    },
    set(ms: number) {
      assert.ok(ms >= now, "the clock only moves forward");
      now = ms;
      t.mock.timers.setTime(ms);
    },
  };
}
type Clock = ReturnType<typeof clock>;

/** A new room over the same storage and env: what runs when a room wakes after sleeping. */
function wake(r: TestRoom): TestRoom {
  // Why: the constructor is the room class itself; TypeScript types a class's constructor as a plain Function.
  const Room = r.constructor as new (ctx: ReturnType<typeof fakeCtx>, env: TestRoom["env"]) => TestRoom;
  return new Room(fakeCtx({ sql: r.ctx.storage.sql }), r.env);
}
/** Fighters alice, bob, cara and dan under the ids u1 to u4, at `start`. */
async function arena(t: TestContext, start: number) {
  const time = clock(t, start);
  const r = room({}, { quick: true });
  await r.saveAll("alice", "bob", "cara", "dan");
  return { r, time };
}

let duels = 0;
/** Ends a duel now and scores it, shown on stream at `shownAt` (null: at once, with no reveal time). Partial on purpose: the race reads only these fields. */
function fight(r: TestRoom, time: Clock, winner: string, loser: string, shownAt: number | null = time.now): Duel {
  const duel = {
    id: "f" + ++duels,
    a: loser,
    b: winner,
    status: "completed",
    winnerId: winner,
    endedAt: time.now,
    revealAt: shownAt ?? undefined,
  } as Duel; // partial on purpose, see above
  const s = r.state();
  // as: recordCrown reads only the id and whether the fighter is saved and no bot
  s.players = r.sql("SELECT user_id FROM profiles").map((p) => ({ userId: p.user_id, registered: true }) as Player);
  s.duels = [duel];
  r.transaction(() => recordCrown(r, s, time.now));
  return duel;
}
/** A counted duel won by `userId`, to ask its result line's crown part at `revealAt`. */
const wonAt = (userId: string, revealAt: number) =>
  ({ id: "asked", winnerId: userId, crown: "counted", revealAt }) as Duel; // partial: crownResult reads only these

const totals = (r: TestRoom) => r.sql("SELECT * FROM crown_totals ORDER BY week, user_id");
const saved = (r: TestRoom) => ({ totals: totals(r), fold: r.sql("SELECT * FROM crown_fold") });
const totalPoints = (r: TestRoom, userId: string, week: number): number | undefined =>
  r.sql("SELECT points FROM crown_totals WHERE user_id = ? AND week = ?", userId, week)[0]?.points;
/** Adds MARK points to a fighter's saved total only. Totals made again from crown_points would lose them. */
function mark(r: TestRoom, userId: string, week: number) {
  const before = must(totalPoints(r, userId, week), "the fighter's points are in crown_totals after a read");
  r.sql("UPDATE crown_totals SET points = points + ? WHERE user_id = ? AND week = ?", MARK, userId, week);
  assert.equal(totalPoints(r, userId, week), before + MARK);
}
const changes = (r: TestRoom): number => r.sql("SELECT total_changes() AS n")[0].n;

// ---------- 1: the same answers as the full sum ----------

/** Numbers from 0 to 1, the same ones for the same seed (mulberry32). */
function seeded(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4_294_967_296;
  };
}

test("a long random run: board, champion, places and new-week line equal the full sum", async (t) => {
  const SEED = 20261221,
    STEPS = 1300;
  const random = seeded(SEED);
  const upTo = (n: number) => Math.floor(random() * n);
  const pick = <T>(list: readonly T[]): T => list[upTo(list.length)] as T; // as: every list picked from has an entry
  const time = clock(t, MONDAY + HOUR);
  let r = room({}, { quick: true });

  const everyone = Array.from({ length: 8 }, (_, i) => "p" + i);
  const alive = new Set<string>();
  let names = 0;
  const save = async (id: string) => {
    const name = `${id}n${++names}`;
    assert.equal((await r.save(id, name, { displayName: name.toUpperCase() })).status, 200);
    alive.add(id);
  };
  for (const id of everyone) await save(id);

  let hidden: Duel[] = [];
  const seen = { nextWeek: 0, atCursor: 0, behindCursor: 0, asleep: 0, out: 0, deleted: 0, futureAsk: 0 };

  const duel = (shownAt: number | null) => {
    if (alive.size < 2) return;
    const a = pick([...alive]);
    const b = pick([...alive].filter((id) => id !== a));
    const through = cursor(r);
    if (shownAt !== null && shownAt === through) seen.atCursor++;
    if (shownAt !== null && through !== undefined && shownAt < through) seen.behindCursor++;
    const made = fight(r, time, a, b, shownAt);
    if (made.crown !== "counted" || shownAt === null || shownAt <= time.now) return;
    hidden.push(made);
    if (weekStart(shownAt) > weekStart(time.now)) seen.nextWeek++;
  };
  const steps: Record<string, () => void | Promise<void>> = {
    duel: () => duel(pick([time.now, null])),
    "duel shown later": () => {
      // in a week's last hours, more often than not in the next week
      const next = weekStart(time.now) + WEEK;
      const over = next - time.now < 15 * HOUR && random() < 0.7;
      duel(over ? next + upTo(HOUR) : time.now + 1 + upTo(pick([9000, 9 * HOUR])));
    },
    "duel shown at the cursor or just before": () => duel((cursor(r) ?? time.now) - pick([0, 0, 1, 5000])),
    "out or back": () => {
      const id = pick([...alive]);
      const [row] = r.sql(
        "SELECT username, user_id IN (SELECT user_id FROM crown_out) AS o FROM profiles WHERE user_id = ?",
        id,
      );
      assert.equal(setCrownOut(r, CHANNEL, { username: row.username, out: !row.o }, "mod1", "mod").ok, true);
      seen.out++;
    },
    delete: () => {
      if (alive.size < 4) return;
      const id = pick([...alive]);
      r.deleteProfile(id);
      alive.delete(id);
      seen.deleted++;
    },
    "save a new or renamed fighter": () => save(pick(everyone)),
    restart: () => {
      r = wake(r);
      seen.asleep++;
    },
    wait: () => {},
  };
  const odds = [
    ...Array<string>(9).fill("duel"),
    ...Array<string>(6).fill("duel shown later"),
    ...Array<string>(3).fill("duel shown at the cursor or just before"),
    "out or back",
    "delete",
    "save a new or renamed fighter",
    "save a new or renamed fighter",
    "restart",
    "wait",
  ];

  let sums = new Map<string, CrownRow[]>();
  // The points don't change while one step's answers are read, so each sum is made once a step.
  const key = (week: number, asked: number) => {
    const through = asOf(r, asked),
      name = week + ":" + through;
    const rows = sums.get(name) ?? fullSum(r, week, through);
    sums.set(name, rows);
    return rows;
  };
  const reads: Record<string, (now: number, week: number) => void | Promise<void>> = {
    board: (now, week) => {
      const got = crownBoard(r, now);
      assert.equal(JSON.stringify(got), JSON.stringify(boardOf(now, key(week, now), key(week - WEEK, now))), "board");
    },
    "GET /crown": async (now, week) => {
      const got = await r.call("/crown");
      same(got, { status: 200, body: boardOf(now, key(week, now), key(week - WEEK, now)) }, "GET /crown");
    },
    champion: (now, week) => same(champion(r, now), key(week - WEEK, now)[0], "champion"),
    snapshot: (now, week) => {
      const got = r.publicState(r.state()).crown;
      same(got, { championId: key(week - WEEK, now)[0]?.userId ?? "" }, "the snapshot's champion");
    },
    "new-week line": (now, week) => {
      const got = newWeek(r, now);
      const [first, second] = key(week - WEEK, now);
      const line = first && {
        winner: first.displayName,
        points: first.points,
        ...(second ? { second: gap(second, first.points - second.points) } : {}),
      };
      same(got, line, "new-week line");
    },
    "check-in places": (now, week) => {
      const out = new Set(r.sql("SELECT user_id FROM crown_out").map((row) => row.user_id));
      for (const id of everyone) {
        const got = crownCheckin(r, id, now);
        const rows = key(week, now),
          leader = rows[0];
        const want = !leader || out.has(id) ? undefined : (placeOf(rows, id) ?? { leader: gap(leader, leader.points) });
        same(got, want, "check-in of " + id);
      }
    },
    "result places": (now, week) => {
      // this week a little while ago, and last week as its last fights are said after Monday 00:00
      for (const at of [Math.max(week, now - upTo(6 * HOUR)), week - 1 - upTo(HOUR)]) {
        for (const id of everyone) {
          const before = cursor(r);
          const got = crownResult(r, wonAt(id, at), now);
          const rows = key(weekStart(at), at);
          same(got, resultOf(rows, id), `result place of ${id} at ${at}, now ${now}`);
          if (before !== undefined) assert.ok((cursor(r) ?? before) >= before, "the cursor doesn't go back");
        }
      }
    },
    "result of a hidden fight": (now) => {
      const next = hidden[0];
      if (!next) return;
      const at = must(next.revealAt);
      seen.futureAsk++;
      same(
        crownResult(r, next, now),
        resultOf(key(weekStart(at), at), String(next.winnerId)),
        "result asked before its reveal",
      );
    },
  };

  let doing = "";
  let step = 0;
  try {
    for (; step < STEPS; step++) {
      if (random() < 0.85) time.set(time.now + upTo(pick([3, 20 * 60_000, 3 * HOUR])));
      const now = time.now,
        week = weekStart(now);
      doing = pick(odds);
      await must(steps[doing])();
      sums = new Map();
      hidden = hidden.filter((d) => must(d.revealAt) > now).toSorted((a, b) => must(a.revealAt) - must(b.revealAt));
      // Every read comes first in some step, and some steps leave the new fights for a later one to add.
      const order = Object.keys(reads),
        first = upTo(order.length),
        count = random() < 0.4 ? upTo(2) : order.length;
      for (const name of [...order.slice(first), ...order.slice(0, first)].slice(0, count)) {
        await must(reads[name])(now, week);
        assert.ok((cursor(r) ?? now) <= now, `after ${name} the saved cursor is not past now`);
      }
    }
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    throw new Error(`seed ${SEED}, step ${step} (${doing}), clock ${time.now}: ${why}`, { cause: error });
  }
  assert.ok(time.now >= MONDAY + 3 * WEEK, "the run covers three weeks");
  for (const [what, times] of Object.entries(seen)) assert.ok(times > 2, `the run had only ${times} of: ${what}`);
});

// ---------- 2 and 3: when the totals are made again ----------

test("a duel, a fight at the cursor, a fighter deleted twice and a new week keep the saved totals", async (t) => {
  const { r, time } = await arena(t, MONDAY - DAY);
  fight(r, time, "u3", "u4"); // the week before
  rightBoard(r, time.now, "the week before");
  time.set(NOON);
  fight(r, time, "u3", "u4");
  fight(r, time, "u1", "u2");
  rightBoard(r, time.now, "before the mark");
  mark(r, "u3", MONDAY);

  /** The board is the full sum with the mark on top, so nothing was made again and nothing was left out. */
  const kept = (what: string) => {
    const got = crownBoard(r, time.now);
    const want = keyBoard(r, time.now);
    const cara = must(want.rows.find((row) => row.userId === "u3"));
    const others = want.rows.filter((row) => row !== cara);
    same(got.rows, [{ ...cara, points: cara.points + MARK }, ...others], what);
  };
  kept("the mark shows");

  time.set(NOON + HOUR);
  const normal = fight(r, time, "u1", "u4");
  champion(r, time.now);
  assert.equal(normal.crown, "counted");
  same(
    crownResult(r, normal, time.now),
    { won: 3, place: 2, points: 6, above: { name: "cara", login: "cara", by: MARK + 3 - 6 } },
    "place after a normal duel",
  );
  kept("after a normal duel");

  for (const again of [1, 2]) {
    time.set(time.now + HOUR);
    const through = must(cursor(r));
    const before = must(totalPoints(r, "u1", MONDAY));
    assert.equal(fight(r, time, "u1", "u2", through).crown, "counted");
    kept("a fight at the cursor's own millisecond, time " + again);
    assert.equal(totalPoints(r, "u1", MONDAY), before + 3, "its points are added once");
    assert.ok(must(cursor(r)) >= through);
  }

  for (const again of [1, 2]) {
    time.set(time.now + DAY / 4);
    r.deleteProfile("u2");
    kept("bob deleted, time " + again);
    time.set(time.now + 1000);
    assert.equal((await r.save("u2", "bob")).status, 200);
    kept("bob saved again, time " + again);
    assert.equal(
      crownBoard(r, time.now).rows.some((row) => row.userId === "u2"),
      false,
      "he starts from nothing",
    );
    assert.equal(fight(r, time, "u2", "u4").crown, "counted");
    kept("bob fought again, time " + again);
  }
  r.deleteProfile("u2");
  kept("bob deleted for good");

  time.set(MONDAY + WEEK + HOUR);
  fight(r, time, "u1", "u4"); // the first fight of a week drops the rows from before last week
  const next = crownBoard(r, time.now);
  same(next.rows, keyBoard(r, time.now).rows, "the new week's rows");
  const last = must(fullSum(r, MONDAY, time.now).find((row) => row.userId === "u3"));
  same(
    next.champion,
    { ...publicRow(last), points: last.points + MARK },
    "last week's totals were kept, mark included",
  );
  assert.deepEqual(
    r.sql("SELECT DISTINCT week FROM crown_totals ORDER BY week").map((row) => row.week),
    [MONDAY, MONDAY + WEEK],
    "weeks before last week leave the totals",
  );
});

const edits: Record<string, (r: TestRoom) => void> = {
  "points changed": (r) => r.sql("UPDATE crown_points SET points = 9 WHERE user_id = 'u1'"),
  "a fight moved to last week": (r) => r.sql("UPDATE crown_points SET shown_at = ? WHERE user_id = 'u1'", MONDAY - DAY),
  "a counted row deleted": (r) => r.sql("DELETE FROM crown_points WHERE user_id = 'u2'"),
  "every row replaced, as a restore does": (r) => {
    const rows = r.sql("SELECT * FROM crown_points");
    r.sql("DELETE FROM crown_points");
    const insert =
      "INSERT INTO crown_points (user_id, opponent_id, duel_id, points, won, shown_at) VALUES (?, ?, ?, ?, ?, ?)";
    for (const p of rows.filter((row) => row.user_id !== "u2"))
      r.sql(insert, p.user_id, p.opponent_id, p.duel_id, p.points, p.won, p.shown_at);
    r.sql(insert, "u2", "u1", "older", 3, 1, NOON - DAY);
    r.sql(insert, "u2", "u1", "last week", 3, 1, MONDAY - DAY);
  },
};
for (const [what, edit] of Object.entries(edits)) {
  test(`crown_points edited by hand (${what}): the totals are made again once`, async (t) => {
    const { r, time } = await arena(t, NOON);
    fight(r, time, "u1", "u2");
    fight(r, time, "u3", "u4");
    rightBoard(r, time.now, "before");
    mark(r, "u3", MONDAY);
    assert.equal(crownBoard(r, time.now).rows[0]?.points, MARK + 3, "the mark shows");

    time.set(NOON + HOUR);
    edit(r);
    rightBoard(r, time.now, "the next read is the full sum, without the mark");
    assert.equal(totalPoints(r, "u3", MONDAY), 3);
    same(crownResult(r, wonAt("u3", time.now), time.now), resultOf(fullSum(r, MONDAY, time.now), "u3"), "place");

    mark(r, "u3", MONDAY);
    for (const later of [0, 1, HOUR]) {
      time.set(time.now + later);
      assert.equal(crownBoard(r, time.now).rows[0]?.points, MARK + 3, "a later read makes nothing again");
      champion(r, time.now);
      crownResult(r, wonAt("u1", NOON), time.now);
    }
    fight(r, time, "u1", "u4");
    assert.equal(crownBoard(r, time.now).rows[0]?.points, MARK + 3, "nor does the next duel");
  });
}

// ---------- 4: a room from before the totals ----------

test("a room with points and no totals yet is right on its first read, by board or by result line", async (t) => {
  const { r, time } = await arena(t, NOON);
  const row = "INSERT INTO crown_points VALUES (?, 'x', ?, ?, ?, ?)";
  const old = [
    ["u2", 3, 1, MONDAY - DAY],
    ["u1", 1, 0, MONDAY - DAY],
    ["u1", 3, 1, NOON - 3 * HOUR],
    ["u4", 1, 0, NOON - 3 * HOUR],
    ["u3", 3, 1, NOON - HOUR],
    ["u3", 3, 1, NOON - 1],
    ["u4", 3, 1, NOON + HOUR], // not shown yet
  ] as const;
  const older = () => {
    r.sql("DELETE FROM crown_points");
    for (const [i, [id, points, won, at]] of old.entries()) r.sql(row, id, "d" + i, points, won, at);
    r.sql("DELETE FROM crown_totals");
    r.sql("DELETE FROM crown_fold");
    r.sql("DELETE FROM kept_rows");
    return wake(r);
  };

  const byBoard = older();
  const board = rightBoard(byBoard, time.now, "first read: the board");
  same(
    board.rows.map((p) => [p.userId, p.points]),
    [
      ["u3", 6],
      ["u1", 3],
      ["u4", 1],
    ],
    "this week's points",
  );
  assert.equal(board.champion?.userId, "u2");

  for (const at of [NOON - 2 * HOUR, NOON, MONDAY - HOUR]) {
    const byResult = older();
    const got = crownResult(byResult, wonAt("u1", at), time.now);
    const rows = fullSum(byResult, weekStart(at), asOf(byResult, at));
    same(got, must(resultOf(rows, "u1")), "first read: a result shown at " + at);
    rightBoard(byResult, time.now, "and the board after it");
  }
});

// ---------- 5 and 6: fights and their reveal ----------

test("a fight not shown yet stays off the board, also after its result was asked for, and then counts once", async (t) => {
  const { r, time } = await arena(t, NOON);
  fight(r, time, "u1", "u2");
  const before = rightBoard(r, time.now, "before");
  const reveal = NOON + 5000;
  const late = fight(r, time, "u3", "u4", reveal);
  assert.equal(late.crown, "counted");
  const waits = (what: string) => {
    assert.deepEqual(rightBoard(r, time.now, what), before, what);
    assert.ok(must(cursor(r)) <= time.now, "the cursor never passes now");
  };
  waits("hidden");
  same(
    crownResult(r, late, time.now),
    resultOf(fullSum(r, MONDAY, reveal), "u3"),
    "the result line has its own points",
  );
  assert.ok(must(cursor(r)) <= time.now, "the cursor never passes now");
  waits("still hidden after its result was asked for");
  waits("and on the read after that");
  time.set(reveal - 1);
  waits("until its last hidden millisecond");
  const woken = wake(r);
  assert.deepEqual(crownBoard(woken, time.now), before, "also for a woken room");

  time.set(reveal);
  for (const later of [0, 1, HOUR]) {
    time.set(time.now + later);
    const { rows } = rightBoard(r, time.now, "shown");
    assert.equal(rows.find((row) => row.userId === "u3")?.points, 3, "counted once");
    assert.equal(rows.length, 4);
  }
});

test("a fight shown last week and said after Monday 00:00 gives last week's place and points", async (t) => {
  const next = MONDAY + WEEK;
  const { r, time } = await arena(t, NOON);
  fight(r, time, "u2", "u3");
  fight(r, time, "u2", "u4");
  rightBoard(r, time.now, "midweek");
  time.set(next - 10_000);
  const late = fight(r, time, "u1", "u2", next - 2000);
  time.set(next + 1000);
  fight(r, time, "u1", "u4");
  fight(r, time, "u1", "u3");
  time.set(next + 5000);
  assert.equal(rightBoard(r, time.now, "the new week").rows[0]?.userId, "u1");
  const through = must(cursor(r));
  same(
    crownResult(r, late, time.now),
    { won: 3, place: 2, points: 3, above: { name: "bob", login: "bob", by: 4 } }, // bob: 3 + 3 + 1
    "last week's race",
  );
  assert.ok(must(cursor(r)) >= through, "the cursor doesn't go back");
  assert.equal(rightBoard(r, time.now, "the new week, after it").champion?.userId, "u2");
});

// ---------- 7: a write that fails ----------

test("while the totals can't be written they stay as they were, and the board and snapshot still answer", async (t) => {
  const { r, time } = await arena(t, MONDAY - DAY);
  fight(r, time, "u1", "u2");
  rightBoard(r, time.now, "the week before");
  time.set(NOON);
  fight(r, time, "u1", "u2");
  assert.equal(rightBoard(r, time.now, "before").rows.length, 2);

  time.set(NOON + HOUR);
  fight(r, time, "u1", "u2"); // two with points already, then one new to the race
  fight(r, time, "u3", "u1");
  const before = saved(r);
  r.sql("CREATE TRIGGER no_totals BEFORE INSERT ON crown_totals BEGIN SELECT RAISE(ABORT, 'no write'); END");
  const { rows } = crownBoard(r, time.now);
  assert.ok(rows.some((row) => row.userId === "u1") && rows.some((row) => row.userId === "u2"));
  assert.equal(r.publicState(r.state()).crown.championId, "u1");
  const answer = await r.call("/crown");
  assert.deepEqual([answer.status, answer.body.week, answer.body.champion.userId], [200, MONDAY, "u1"]);
  assert.deepEqual(saved(r), before, "the totals and the cursor are untouched");

  r.sql("DROP TRIGGER no_totals");
  assert.equal(rightBoard(r, time.now, "the next read is right").rows.length, 3);
  assert.equal(totalPoints(r, "u3", MONDAY), 3, "and saved");
});

// ---------- 8: what a read writes, and what the next read shows ----------

test("a read with nothing new to add writes nothing, also in a woken room", async (t) => {
  const { r, time } = await arena(t, NOON);
  crownBoard(r, time.now);
  const empty = changes(r);
  crownBoard(r, time.now);
  assert.equal(changes(r), empty, "a race without fights");

  fight(r, time, "u1", "u2");
  const w = wake(r);
  const first = rightBoard(w, time.now, "the first read adds the fight");
  assert.equal(w.sql("SELECT COUNT(*) AS n FROM kept_rows WHERE key = 'crown'")[0].n, 1, "and saves the answer");
  const count = changes(w);
  assert.deepEqual(crownBoard(w, time.now), first);
  time.set(NOON + HOUR);
  assert.deepEqual(crownBoard(w, time.now), first);
  assert.equal(changes(w), count, "nothing written");

  const again = wake(r);
  const woken = changes(again);
  assert.deepEqual(crownBoard(again, time.now), first);
  assert.equal(changes(again), woken, "nothing written after a wake");
});

const setOut = (r: TestRoom, out: boolean) =>
  assert.equal(setCrownOut(r, CHANNEL, { username: "alice", out }, "mod1", "mod").ok, true);
type Change = { before?: (r: TestRoom) => void; write: (r: TestRoom) => unknown };
const shownNext: Record<string, Change> = {
  "a rename": { write: (r) => r.save("u1", "alice2", { displayName: "Zoe" }) },
  "a fighter taken out": { write: (r) => setOut(r, true) },
  "a fighter put back": { before: (r) => setOut(r, true), write: (r) => setOut(r, false) },
  "a deleted profile": { write: (r) => r.deleteProfile("u1") },
  "a name restored in the table": {
    write: (r) => r.sql("UPDATE profiles SET display_name = 'Old' WHERE user_id = 'u1'"),
  },
  "the out list restored in the table": { write: (r) => r.sql("INSERT INTO crown_out (user_id) VALUES ('u1')") },
};
for (const [what, { before, write }] of Object.entries(shownNext)) {
  test(`${what} shows on the next read, in the same room and in a woken one`, async (t) => {
    const time = clock(t, MONDAY - DAY);
    // alice wears the crown and is in this week's race
    const setup = async () => {
      const r = room({}, { quick: true });
      await r.saveAll("alice", "bob", "cara");
      r.sql(
        "INSERT INTO crown_points VALUES ('u1', 'u2', 'w', 3, 1, ?), ('u2', 'u1', 'w', 1, 0, ?)",
        MONDAY - DAY,
        MONDAY - DAY,
      );
      r.sql("INSERT INTO crown_points VALUES ('u1', 'u3', 'n', 3, 1, ?), ('u3', 'u1', 'n', 1, 0, ?)", NOON, NOON);
      before?.(r);
      return r;
    };
    time.set(NOON);
    const shows = async (r: TestRoom, was: unknown, where: string) => {
      const now = rightBoard(r, time.now, where);
      assert.notDeepEqual(now, was, `${where}: the change shows`);
      same((await r.call("/crown")).body, now, `${where}: GET /crown`);
      const [first] = fullSum(r, MONDAY - WEEK, time.now);
      assert.equal(r.publicState(r.state()).crown.championId, must(first).userId, `${where}: the snapshot`);
      assert.equal(newWeek(r, time.now)?.winner, must(first).displayName, `${where}: the new-week line`);
    };

    const awake = await setup();
    const seen = rightBoard(awake, time.now, "first read");
    await write(awake);
    await shows(awake, seen, "same room");

    const slept = await setup();
    const kept = rightBoard(slept, time.now, "first read");
    await write(slept);
    await shows(wake(slept), kept, "woken after the change");

    const early = await setup();
    rightBoard(early, time.now, "first read");
    const woken = wake(early);
    const warm = rightBoard(woken, time.now, "read after waking");
    await write(woken);
    await shows(woken, warm, "changed after waking");
  });
}

test("the list of fighters out of the race looks up only their own profiles", async () => {
  const r = room();
  await r.saveAll("alice", "bob", "cara");
  for (const username of ["cara", "Alice"])
    assert.equal(setCrownOut(r, CHANNEL, { username, out: true }, "m", "m").ok, true);
  const sql = r.ctx.storage.sql;
  const exec = sql.exec;
  const asked: string[] = [];
  sql.exec = ((query: string, ...params: unknown[]) => {
    asked.push(query);
    return exec(query, ...params);
  }) as typeof exec; // exec's overloads reject a plain rest-args wrapper; the cast keeps its signature
  const names = crownOut(r).map((row) => row.username);
  sql.exec = exec;
  assert.deepEqual(names, ["alice", "cara"], "by name");
  const plan = r.sql("EXPLAIN QUERY PLAN " + must(asked[0])).map((row) => String(row.detail));
  assert.ok(
    plan.some((line) => /^SEARCH p\b.*user_id=\?/.test(line)),
    plan.join(" | "),
  );
  assert.ok(!plan.some((line) => /^SCAN p\b/.test(line)), plan.join(" | "));
});

// ---------- 9: the public route ----------

const PATH = "/api/crown/nesszerra";
const DEV_TOKEN = "x".repeat(40);
/** The Worker over a room that numbers its answers to GET /crown. */
function site() {
  const asked = { crown: 0 };
  const env = asEnv({
    ...SECRETS,
    DEV_TOOLS_TOKEN: DEV_TOKEN,
    AUTH: sqliteAuth().AUTH,
    ROOMS: namespace(async (_channel, url) => {
      if (new URL(url).pathname !== "/crown") return Response.json([]);
      return Response.json({ week: MONDAY, answer: ++asked.crown });
    }),
    ASSETS: { fetch: async () => Response.json([]) },
  });
  return { env, asked };
}

test("GET /api/crown is kept 10 seconds at the edge and a second read answers from the copy", async (t) => {
  const stored = fakeCaches(t);
  const { env, asked } = site();
  const first = await worker.fetch(req(PATH), env);
  assert.deepEqual([first.status, await first.json()], [200, { week: MONDAY, answer: 1 }]);
  assert.equal(stored.get(ORIGIN + PATH)?.headers.get("Cache-Control"), "public, max-age=10");
  const second = await worker.fetch(req(PATH), env);
  assert.deepEqual([second.status, await second.json()], [200, { week: MONDAY, answer: 1 }]);
  assert.equal(second.headers.get("X-PixFray-Edge"), "hit");
  assert.equal(second.headers.get("Cache-Control"), "no-store", "the browser doesn't keep it");
  assert.equal(asked.crown, 1, "the room was asked once");
});

test("a crown answer made for the dev token is not kept at the edge", async (t) => {
  const stored = fakeCaches(t);
  const { env, asked } = site();
  const dev = req(PATH, "GET", undefined, undefined, { Authorization: "Bearer " + DEV_TOKEN });
  assert.equal((await worker.fetch(dev, env)).status, 200);
  assert.equal(asked.crown, 1);
  assert.equal(stored.has(ORIGIN + PATH), false);
  // the same read without the token is kept, so it was the token that made the difference
  assert.equal((await worker.fetch(req(PATH), env)).status, 200);
  assert.equal(stored.has(ORIGIN + PATH), true);
});

test("each public read keeps one copy per channel, whatever follows the channel in the path", async (t) => {
  const stored = fakeCaches(t);
  const { env, asked } = site();
  for (const read of ["crown", "state", "looks", "catalog"]) {
    const path = `/api/${read}/nesszerra`;
    for (const end of ["", "/a1", "/b2"])
      assert.equal((await worker.fetch(req(path + end), env)).status, 200, path + end);
    const kept = [...stored.keys()].filter((key) => key.includes(`/api/${read}/`));
    assert.deepEqual(kept, [ORIGIN + path + (read === "looks" ? "?u=" : "")]);
  }
  assert.equal(asked.crown, 1, "the room was asked once");
});
