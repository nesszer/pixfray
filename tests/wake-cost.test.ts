// Saved rows survive a wake: a room that wakes over the same storage answers the leaderboard and the character list
// from its saved rows, and a write made before or after the wake still shows on the next read. Run with:
// node --import ./tests/register.ts --test tests/wake-cost.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { botRoom, fakeTwitch, room, TestRoom } from "./channel-room.ts";
import { makePng, b64 } from "./upload-helpers.ts";
import { leaderboard } from "../server/room-leaderboard.ts";
import { hiddenResults } from "../server/game.ts";
import { fakeCtx, must } from "./fakes.ts";
import type { Loose } from "./fakes.ts";

const CHANNEL = "nesszerra";
// The queries that read every profile, sprite or character row: what a saved row is there to avoid.
const BIG = [
  "FROM profiles ORDER BY elo DESC",
  "FROM viewer_sprites WHERE status = 'live'",
  "FROM custom_characters ORDER BY created_at",
];
const BALANCE_TRIGGERS = "('profiles_money_nonneg_update', 'profiles_money_nonneg_insert')";

/** A new room of the same class, over the same storage and env: what a Durable Object runs when it wakes after sleeping. */
function wake<T extends TestRoom>(r: T): T {
  // Why: the constructor is the room class itself; TypeScript types a class's constructor as a plain Function.
  const Room = r.constructor as new (ctx: ReturnType<typeof fakeCtx>, env: T["env"]) => T;
  return new Room(fakeCtx({ sql: r.ctx.storage.sql }), r.env);
}

/** Records every SQL text the room runs from now on. */
function recordQueries(r: TestRoom): string[] {
  const sql = r.ctx.storage.sql;
  const queries: string[] = [];
  const exec = sql.exec;
  Reflect.set(sql, "exec", (query: string, ...params: unknown[]) => {
    queries.push(query);
    return Reflect.apply(exec, sql, [query, ...params]);
  });
  return queries;
}
const bigRuns = (queries: string[]) => queries.filter((q) => BIG.some((big) => q.includes(big)));

/** The board the way a mod reads it (private=1), one comparable line per fighter. */
const shown = async (r: TestRoom) =>
  (await r.board(true)).map((p) => [p.userId, p.displayName, p.color, p.elo, p.wins, p.losses, p.dollars].join("|"));
/** The same board, straight from the profiles table in rank order. */
const truthBoard = (r: TestRoom) =>
  r
    .sql(
      "SELECT user_id, display_name, color, elo, wins, losses, dollars FROM profiles ORDER BY elo DESC, wins DESC, username COLLATE NOCASE ASC",
    )
    .map((p) => [p.user_id, p.display_name, p.color, p.elo, p.wins, p.losses, p.dollars].join("|"));
/** The top three as leaderboard() returns them to the bot and the overlay. */
const top3 = (r: TestRoom) => leaderboard(r, CHANNEL, Date.now(), { top: 3 }).map((p) => p.userId + "|" + p.elo);
const truthTop3 = (r: TestRoom) =>
  r
    .sql("SELECT user_id, elo FROM profiles ORDER BY elo DESC, wins DESC, username COLLATE NOCASE ASC LIMIT 3")
    .map((p) => p.user_id + "|" + p.elo);
/** The character list: custom characters first, then live sprites, as the room answers GET /catalog. */
// Loose (any) because the response body is untyped JSON here; only .id is read.
const catalog = async (r: TestRoom): Promise<string[]> =>
  (await r.call("/catalog")).body.map((entry: Loose) => entry.id);
const catalogTruth = (r: TestRoom) =>
  [
    ...r.sql("SELECT id FROM custom_characters ORDER BY created_at, id"),
    ...r.sql("SELECT id FROM viewer_sprites WHERE status = 'live' ORDER BY reviewed_at, id"),
  ].map((row) => row.id);

const strip = (w: number, h: number, n: number) => Array.from({ length: n }, (_, i) => ({ x: i * w, y: 0, w, h }));
const character = () => ({
  label: "Night Knight",
  mode: "frames",
  fps: 8,
  atlas: b64(makePng(256, 64)),
  frames: strip(64, 64, 4),
  animations: { idle: strip(64, 64, 1), walk: strip(64, 64, 4) },
});
const sprite = (name: string) => ({
  userId: "u1",
  username: "alice",
  displayName: name,
  label: name,
  image: b64(makePng(64, 96)),
});

/**
 * Two orders, each on its own room. First: a read on a room saves its answer, a write follows, then a woken room
 * must read the new rows. Second: a woken room saves its answer, a write on that same room, then its next read.
 */
async function freshAfterWake<T, R extends TestRoom>(
  setup: () => Promise<R>,
  read: (r: R) => Promise<T> | T,
  truth: (r: R) => T,
  write: (r: R) => unknown,
): Promise<void> {
  const first = await setup();
  const before = await read(first);
  await write(first);
  const woken = wake(first);
  const after = await read(woken);
  assert.notDeepEqual(after, before, "the write changes what is read");
  assert.deepEqual(after, truth(woken));

  const second = wake(await setup());
  const warm = await read(second);
  await write(second);
  const later = await read(second);
  assert.notDeepEqual(later, warm, "the write changes what is read");
  assert.deepEqual(later, truth(second));
}

/** A room with two fighters, a live sprite and a custom character, answered once so its rows are saved. */
async function answeredRoom(): Promise<TestRoom> {
  const r = room();
  await r.saveAll("alice", "bob");
  await r.post("/asset", { ...character(), createdBy: "u1" });
  const sent = await r.post("/sprites", sprite("Ghost"));
  await r.post("/sprites/review", { id: sent.body.pending.id, action: "approve", actorId: "mod1", actorName: "Mod" });
  await shown(r);
  top3(r);
  await catalog(r);
  return r;
}

test("a woken room answers the leaderboard and character list without the big queries", async () => {
  const r = await answeredRoom();
  const w = wake(r);
  const queries = recordQueries(w);
  const board = await shown(w);
  const top = top3(w);
  const characters = await catalog(w);
  // Snapshot before the truth queries below, which read the same tables on purpose.
  assert.deepEqual(bigRuns(queries), [], "a woken room reads its saved rows instead of the tables");
  assert.deepEqual(board, truthBoard(w));
  assert.deepEqual(top, truthTop3(w));
  assert.deepEqual(characters, catalogTruth(w));
});

test("(wake) a duel result shows on the next board read once the reveal alarm has run", async (t) => {
  const tw = fakeTwitch(t);
  await freshAfterWake(
    () => botRoom(tw.env, "alice", "bob"),
    shown,
    truthBoard,
    async (r) => {
      await r.say("u1", "alice", "!challenge @bob");
      await r.say("u2", "bob", "!accept");
      const duel = r.completed();
      r.edit((s) => (must(s.duels.find((d) => d.id === duel.id)).revealAt = Date.now() - 1));
      await r.alarm();
    },
  );
});

test("(wake) a profile save shows on the next board read", async () => {
  await freshAfterWake(
    async () => {
      const r = room();
      await r.saveAll("alice", "bob");
      return r;
    },
    shown,
    truthBoard,
    (r) => r.save("u1", "alice", { color: "#abcdef" }),
  );
});

test("(wake) a channel reset of the ranks shows on the next board read", async () => {
  await freshAfterWake(
    async () => {
      const r = room();
      await r.saveAll("alice", "bob");
      // raw SQL seed, before any read: gives the reset a rank to change
      r.ctx.storage.sql.exec("UPDATE profiles SET elo = 1400, wins = 3 WHERE user_id = 'u1'");
      return r;
    },
    shown,
    truthBoard,
    (r) => r.admin("resetAllRanks"),
  );
});

test("(wake) a restored rank shows on the next board read, and a restore clears the saved rows", async () => {
  await freshAfterWake(
    async () => {
      const r = room();
      await r.saveAll("alice", "bob");
      // as in tests/channel.test.ts: an active fighter's rank is kept in memory, so the restore needs them offline
      r.edit((s) => (s.players = s.players.filter((p) => p.userId !== "u1")));
      return r;
    },
    shown,
    truthBoard,
    async (r) => {
      await r.admin(
        "restoreRank",
        { userId: "u1", elo: 1250, wins: 4, losses: 1 },
        { actorId: "1", actorName: "owner" },
      );
    },
  );
  // a point-in-time restore: the source rows go back to older values, then the room is told it was restored
  await freshAfterWake(
    async () => {
      const r = room();
      await r.saveAll("alice", "bob");
      r.ctx.storage.sql.exec("UPDATE profiles SET elo = 1100, wins = 2 WHERE user_id = 'u1'");
      return r;
    },
    shown,
    truthBoard,
    async (r) => {
      r.ctx.storage.sql.exec("UPDATE profiles SET elo = 1000, wins = 0, losses = 0 WHERE user_id = 'u1'");
      const restored = await r.call("/dev/restored", { method: "POST", body: { revision: 1 } });
      assert.equal(restored.status, 200, JSON.stringify(restored.body));
      assert.equal(r.sql("SELECT COUNT(*) AS n FROM kept_rows")[0].n, 0, "the restore leaves no saved rows");
    },
  );
});

test("(wake) a sprite approved or removed shows on the next character list", async () => {
  const pending = async () => {
    const r = room();
    await r.saveAll("alice");
    await r.post("/sprites", sprite("Ghost"));
    return r;
  };
  const latestSprite = (r: TestRoom): string =>
    r.sql("SELECT id FROM viewer_sprites ORDER BY created_at DESC, id DESC LIMIT 1")[0].id;
  await freshAfterWake(pending, catalog, catalogTruth, (r) =>
    r.post("/sprites/review", { id: latestSprite(r), action: "approve", actorId: "mod1", actorName: "Mod" }),
  );
  await freshAfterWake(
    async () => {
      const r = await pending();
      await r.post("/sprites/review", { id: latestSprite(r), action: "approve", actorId: "mod1", actorName: "Mod" });
      return r;
    },
    catalog,
    catalogTruth,
    (r) => r.post("/sprites/review", { id: latestSprite(r), action: "remove", actorId: "mod1", actorName: "Mod" }),
  );
});

test("(wake) a custom character uploaded or deleted shows on the next character list", async () => {
  const idOf = (r: TestRoom): string => r.sql("SELECT id FROM custom_characters LIMIT 1")[0].id;
  await freshAfterWake(
    async () => room(),
    catalog,
    catalogTruth,
    async (r) => {
      const res = await r.post("/asset", { ...character(), createdBy: "u1" });
      assert.equal(res.status, 201, JSON.stringify(res.body));
    },
  );
  await freshAfterWake(
    async () => {
      const r = room();
      await r.post("/asset", { ...character(), createdBy: "u1" });
      return r;
    },
    catalog,
    catalogTruth,
    (r) => r.call("/asset/" + idOf(r), { method: "DELETE" }),
  );
});

test("(wake) a read inside a transaction that throws leaves the right answer before and after a wake", async () => {
  const r = room();
  await r.saveAll("alice", "bob");
  const before = await shown(r);
  let inside: string[] = [];
  assert.throws(
    () =>
      r.transaction(() => {
        r.ctx.storage.sql.exec("UPDATE profiles SET elo = 9999 WHERE user_id = 'u1'");
        inside = leaderboard(r, CHANNEL, Date.now(), {}).map((p) => p.userId + "|" + p.elo);
        throw new Error("rolled back on purpose");
      }),
    /rolled back on purpose/,
  );
  assert.ok(inside.includes("u1|9999"), "the read inside the transaction saw its own write");
  assert.deepEqual(await shown(r), before, "the next read shows the committed rows");
  const woken = wake(r);
  assert.deepEqual(await shown(woken), before, "the woken room shows the committed rows");
  assert.deepEqual(await shown(woken), truthBoard(woken));
});

test("(wake) a changed tag, a corrupt saved row and an oversized answer each fall back to the query", async () => {
  const r = room();
  await r.saveAll("alice", "bob");
  await shown(r);
  const sql = r.ctx.storage.sql;

  sql.exec("UPDATE kept_rows SET rows = 'not json' WHERE key = 'board'");
  const corrupt = wake(r);
  const corruptQueries = recordQueries(corrupt);
  assert.deepEqual(await shown(corrupt), truthBoard(corrupt));
  assert.ok(bigRuns(corruptQueries).length > 0, "a corrupt saved row runs the query");
  const replaced = wake(corrupt);
  const replacedQueries = recordQueries(replaced);
  const replacedBoard = await shown(replaced);
  assert.deepEqual(bigRuns(replacedQueries), [], "the query's answer replaces the corrupt row");
  assert.deepEqual(replacedBoard, truthBoard(replaced));

  sql.exec("UPDATE kept_rows SET tag = 'other' WHERE key = 'board'");
  const retagged = wake(replaced);
  const retaggedQueries = recordQueries(retagged);
  assert.deepEqual(await shown(retagged), truthBoard(retagged));
  assert.ok(bigRuns(retaggedQueries).length > 0, "a changed tag runs the query");
});

test("(wake) an oversized character list answer is never saved, and reads run the query", async () => {
  const r = room();
  await r.post("/asset", { ...character(), createdBy: "u1" });
  await catalog(r);
  const meta = JSON.parse(r.sql("SELECT meta FROM custom_characters LIMIT 1")[0].meta);
  r.ctx.storage.sql.exec(
    "UPDATE custom_characters SET meta = ?",
    JSON.stringify({ ...meta, pad: "x".repeat(600_000) }),
  );
  const big = wake(r);
  const queries = recordQueries(big);
  assert.deepEqual(await catalog(big), catalogTruth(big));
  assert.ok(
    bigRuns(queries).some((q) => q.includes("FROM custom_characters")),
    "the oversized answer runs the query",
  );
  assert.equal(big.sql("SELECT COUNT(*) AS n FROM kept_rows WHERE key = 'custom'")[0].n, 0, "nothing is saved");
});

test("(wake) two rooms never share saved rows", async () => {
  const a = room();
  await a.saveAll("alice");
  const b = room();
  await b.saveAll("bob");
  await shown(a);
  await shown(b);
  assert.deepEqual(await shown(wake(a)), truthBoard(a));
  assert.deepEqual(await shown(wake(b)), truthBoard(b));
  assert.notDeepEqual(truthBoard(a), truthBoard(b));
});

test("(wake) a room with negative balances and no triggers is repaired on wake, and a second wake changes nothing", async () => {
  const r = room();
  await r.saveAll("alice");
  const sql = r.ctx.storage.sql;
  sql.exec("DROP TRIGGER profiles_money_nonneg_update");
  sql.exec("DROP TRIGGER profiles_money_nonneg_insert");
  sql.exec("UPDATE profiles SET dollars = -50 WHERE user_id = 'u1'");
  // a room from before the balance marker existed
  sql.exec("DELETE FROM room_marks");

  const first = wake(r);
  assert.equal(
    first.sql("SELECT MIN(dollars) AS low FROM profiles")[0].low,
    0,
    "the negative balance is clamped to zero",
  );
  assert.equal(
    first.sql(`SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name IN ${BALANCE_TRIGGERS}`)[0].n,
    2,
    "both balance triggers exist again",
  );

  const queries = recordQueries(first);
  const second = wake(first);
  assert.deepEqual(
    queries.filter((q) => q.includes("SET dollars") || q.includes("profiles_money_nonneg")),
    [],
    "a second wake repairs nothing",
  );
  assert.equal(second.sql("SELECT MIN(dollars) AS low FROM profiles")[0].low, 0);
});

const savedKeys = (r: TestRoom) => r.sql("SELECT key FROM kept_rows ORDER BY key").map((row) => row.key);
const savedCount = (r: TestRoom) => r.sql("SELECT COUNT(*) AS n FROM kept_rows")[0].n;
const insertsIntoKept = (queries: string[]) => queries.filter((q) => q.includes("INSERT OR REPLACE INTO kept_rows"));

/** Made-up fighters with varied ranks; every fourth has no games, so the ranked filter drops it. */
function addFighters(r: TestRoom, count: number): void {
  for (let i = 0; i < count; i++) {
    const games = i % 4 !== 0;
    r.ctx.storage.sql.exec(
      "INSERT INTO profiles (user_id, username, display_name, avatar, color, default_ability, elo, wins, losses) VALUES (?, ?, ?, '', '#fff', 'punch', ?, ?, ?)",
      "p" + i,
      "fighter" + i,
      "Fighter " + i,
      1000 + ((i * 37) % 5) * 10,
      games ? i % 9 : 0,
      games ? i % 6 : 0,
    );
  }
}

/** The answer built straight from the query: no saved rows and no memory, the full board cut to `top`. */
function queryAnswer(r: TestRoom, top: number | undefined, ranked: boolean): string[] {
  r.ctx.storage.sql.exec("DELETE FROM kept_rows");
  const full = leaderboard(wake(r), CHANNEL, Date.now(), { ranked });
  return (top === undefined ? full : full.slice(0, top)).map((p) => JSON.stringify(p));
}

test("(wake) top=1 to 99 keeps at most three saved rows, and one profile write deletes at most one of them", async () => {
  const r = await answeredRoom();
  for (let top = 1; top <= 99; top++) leaderboard(r, CHANNEL, Date.now(), { top, ranked: top % 2 === 0 });
  assert.ok(savedCount(r) <= 3, "at most three saved rows, got " + savedCount(r));
  assert.deepEqual(
    savedKeys(r).filter((key) => !["board", "sprites", "custom"].includes(key)),
    [],
    "top answers are never saved",
  );

  const before = savedCount(r);
  await r.save("u1", "alice", { color: "#abcdef" });
  assert.ok(before - savedCount(r) <= 1, "one profile write deletes at most one saved row");
});

test("(wake) fifty profile writes, each followed by a board read inside a minute, save the board at most once", async () => {
  const r = room();
  await r.saveAll("alice", "bob");
  const queries = recordQueries(r);
  for (let i = 0; i < 50; i++) {
    await r.save("u1", "alice", { color: "#" + (i + 1).toString(16).padStart(6, "0") });
    assert.deepEqual(await shown(r), truthBoard(r), "round " + i + " reads the current board");
  }
  assert.ok(insertsIntoKept(queries).length <= 1, "board saves: " + insertsIntoKept(queries).length);
  assert.deepEqual(await shown(wake(r)), truthBoard(r), "after a wake the board is still correct");
});

test("(wake) a failed write to saved rows does not break a read", async () => {
  const r = room();
  await r.saveAll("alice", "bob");
  // Why: stands in for the daily write limit. Blocks only inserts, so the clearing triggers can still delete.
  r.ctx.storage.sql.exec("DELETE FROM kept_rows");
  r.ctx.storage.sql.exec("CREATE TRIGGER kept_block BEFORE INSERT ON kept_rows BEGIN SELECT RAISE(ABORT, 'full'); END");
  assert.deepEqual(await shown(r), truthBoard(r));
  assert.deepEqual(top3(r), truthTop3(r));
  assert.deepEqual(await catalog(r), catalogTruth(r));
  await r.save("u1", "alice", { color: "#abcdef" });
  assert.deepEqual(await shown(r), truthBoard(r), "a write after the failed save reads correctly");
  assert.deepEqual(await shown(wake(r)), truthBoard(r), "a woken room reads correctly");
  assert.equal(savedCount(r), 0, "no saved row was written");
});

test("(wake) top=1,3,5,10,11,50,99,100, ranked or not, with or without a hidden result, equal the answer from the query", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob");
  addFighters(r, 160);
  await r.say("u1", "alice", "!challenge @bob");
  await r.say("u2", "bob", "!accept");
  const duel = r.completed();
  for (const hidden of [false, true]) {
    r.edit(
      (s) => (must(s.duels.find((d) => d.id === duel.id)).revealAt = hidden ? Date.now() + 60_000 : Date.now() - 1),
    );
    assert.equal(hiddenResults(r.readState(CHANNEL), Date.now()).size > 0, hidden, "hidden result is " + hidden);
    for (const ranked of [false, true]) {
      for (const top of [1, 3, 5, 10, 11, 50, 99, 100]) {
        const label = "top=" + top + " ranked=" + ranked + " hidden=" + hidden;
        // Why: the answers come before the truth, because the truth clears saved rows and would hide the saved path.
        const awake = leaderboard(r, CHANNEL, Date.now(), { top, ranked }).map((p) => JSON.stringify(p));
        const woken = leaderboard(wake(r), CHANNEL, Date.now(), { top, ranked }).map((p) => JSON.stringify(p));
        const want = queryAnswer(r, top, ranked);
        assert.deepEqual(awake, want, "awake " + label);
        assert.deepEqual(woken, want, "woken " + label);
      }
    }
  }
});
