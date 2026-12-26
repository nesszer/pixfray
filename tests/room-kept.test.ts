// The leaderboard and the character list answer from memory until a write changes what they read. Run with:
// node --import ./tests/register.ts --test tests/room-kept.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath, URL as NodeURL } from "node:url";
import { botRoom, fakeTwitch, room } from "./channel-room.ts";
import type { TestRoom } from "./channel-room.ts";
import { makePng, b64 } from "./upload-helpers.ts";
import { leaderboard } from "../server/room-leaderboard.ts";
import { spriteCatalog } from "../server/sprites.ts";
import { count, settleCounts } from "../server/tracker.ts";
import { ChannelRoom } from "../server/channel.ts";
import { asEnv, fakeCtx, fakeSql, must } from "./fakes.ts";
import type { Loose } from "./fakes.ts";

const CHANNEL = "nesszerra";
const SERVER = fileURLToPath(new NodeURL("../server", import.meta.url));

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

/** Reads, makes one write, reads again: the answer must change, and must match the rows. */
async function freshAfter<T>(read: () => Promise<T>, truth: () => T, write: () => Promise<unknown>) {
  const before = await read();
  await write();
  const after = await read();
  assert.notDeepEqual(after, before, "the write changes what is read");
  assert.deepEqual(after, truth());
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

test("(a) repeated leaderboard and character list reads run each big query once", async () => {
  const r = room();
  await r.saveAll("alice", "bob");
  const queries = recordQueries(r);
  for (let i = 0; i < 3; i++) {
    await r.board();
    await catalog(r);
  }
  const ran = (text: string) => queries.filter((q) => q.includes(text)).length;
  assert.equal(ran("FROM profiles ORDER BY elo DESC"), 1, "leaderboard query runs once for three reads");
  assert.equal(ran("FROM viewer_sprites WHERE status = 'live'"), 1, "sprite query runs once for three reads");
  assert.equal(ran("FROM custom_characters ORDER BY created_at"), 1, "custom query runs once for three reads");
});

test("(a) saving the daily counters keeps the rows, but never revives rows a real write made old", async () => {
  const r = room();
  await r.saveAll("alice", "bob");
  await r.board();
  await catalog(r);
  const queries = recordQueries(r);
  const ran = (text: string) => queries.filter((q) => q.includes(text)).length;
  const saveCounters = () => {
    count(r, "requests");
    settleCounts(r, true);
  };
  saveCounters();
  assert.equal(ran("INSERT INTO daily_stats"), 1, "the counters were saved");
  await r.board();
  await catalog(r);
  assert.equal(ran("FROM profiles ORDER BY elo DESC"), 0, "the board is still kept");
  assert.equal(ran("FROM viewer_sprites WHERE status = 'live'"), 0, "the character list is still kept");
  r.ctx.storage.sql.exec("UPDATE profiles SET elo = 1400 WHERE user_id = 'u1'");
  saveCounters();
  assert.equal(must((await r.board()).find((p) => p.userId === "u1")).elo, 1400);
});

test("(a) a room that wakes again looks through the whole schema at most once", () => {
  const sql = fakeSql();
  const wake = () => new ChannelRoom(fakeCtx({ sql }), asEnv({}));
  wake();
  const exec = sql.exec;
  let scans = 0;
  Reflect.set(sql, "exec", (query: string, ...params: unknown[]) => {
    if (query.includes("FROM sqlite_master")) scans++;
    return Reflect.apply(exec, sql, [query, ...params]);
  });
  wake();
  assert.ok(scans <= 1, scans + " scans");
});

test("(b) a duel result shows on the next board read once the reveal alarm has run", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob");
  await freshAfter(
    () => shown(r),
    () => truthBoard(r),
    async () => {
      await r.say("u1", "alice", "!challenge @bob");
      await r.say("u2", "bob", "!accept");
      const duel = r.completed();
      r.edit((s) => (must(s.duels.find((d) => d.id === duel.id)).revealAt = Date.now() - 1));
      await r.alarm();
    },
  );
});

test("(b) the reveal alarm's own write shows on the next board read", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob");
  await r.say("u1", "alice", "!challenge @bob");
  await r.say("u2", "bob", "!accept");
  const duel = r.completed();
  await freshAfter(
    () => shown(r),
    () => truthBoard(r),
    async () => {
      r.edit((s) => (must(s.duels.find((d) => d.id === duel.id)).revealAt = Date.now() - 1));
      await r.alarm();
    },
  );
});

test("(b) a profile save shows on the next board read", async () => {
  const r = room();
  await r.saveAll("alice", "bob");
  await freshAfter(
    () => shown(r),
    () => truthBoard(r),
    () => r.save("u1", "alice", { color: "#abcdef" }),
  );
});

test("(b) a channel reset of the ranks shows on the next board read", async () => {
  const r = room();
  await r.saveAll("alice", "bob");
  // raw SQL seed, before any read: gives the reset a rank to change
  r.ctx.storage.sql.exec("UPDATE profiles SET elo = 1400, wins = 3 WHERE user_id = 'u1'");
  await freshAfter(
    () => shown(r),
    () => truthBoard(r),
    () => r.admin("resetAllRanks"),
  );
});

test("(b) a restored rank shows on the next board read", async () => {
  const r = room();
  await r.saveAll("alice", "bob");
  await freshAfter(
    () => shown(r),
    () => truthBoard(r),
    () => r.admin("restoreRank", { userId: "u1", elo: 1250, wins: 4, losses: 1 }),
  );
});

test("(b) a sprite approved or removed shows on the next character list", async () => {
  const r = room();
  await r.saveAll("alice");
  const sent = await r.post("/sprites", sprite("Ghost"));
  const id: string = sent.body.pending.id;
  await freshAfter(
    () => catalog(r),
    () => catalogTruth(r),
    () => r.post("/sprites/review", { id, action: "approve", actorId: "mod1", actorName: "Mod" }),
  );
  await freshAfter(
    () => catalog(r),
    () => catalogTruth(r),
    () => r.post("/sprites/review", { id, action: "remove", actorId: "mod1", actorName: "Mod" }),
  );
});

test("(b) a custom character uploaded or deleted shows on the next character list", async () => {
  const r = room();
  let id = "";
  await freshAfter(
    () => catalog(r),
    () => catalogTruth(r),
    async () => {
      const res = await r.post("/asset", { ...character(), createdBy: "u1" });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      id = res.body.item.id;
    },
  );
  await freshAfter(
    () => catalog(r),
    () => catalogTruth(r),
    () => r.call("/asset/" + id, { method: "DELETE" }),
  );
});

test("(c) a read inside a transaction that throws leaves nothing behind", async () => {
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
  assert.deepEqual(await shown(r), truthBoard(r));
});

test("(d) two rooms never share rows", async () => {
  const a = room();
  const b = room();
  await a.saveAll("alice");
  await b.saveAll("bob");
  assert.deepEqual(
    (await a.board(true)).map((p) => p.userId),
    ["u1"],
  );
  assert.deepEqual(
    (await b.board(true)).map((p) => p.userId),
    ["u2"],
  );
  await a.post("/sprites", sprite("Ghost"));
  await a.post("/sprites/review", {
    id: a.sql("SELECT id FROM viewer_sprites")[0].id,
    action: "approve",
    actorId: "mod1",
    actorName: "Mod",
  });
  assert.equal((await catalog(a)).length, 1);
  assert.deepEqual(await catalog(b), []);
});

test("(d) a caller's edits to an answer it was given change nothing it reads next", async () => {
  const r = room();
  await r.saveAll("alice", "bob");
  await r.post("/sprites", sprite("Ghost"));
  await r.post("/sprites/review", {
    id: r.sql("SELECT id FROM viewer_sprites")[0].id,
    action: "approve",
    actorId: "mod1",
    actorName: "Mod",
  });
  const rows = leaderboard(r, CHANNEL, Date.now(), {});
  const ids = rows.map((p) => p.userId);
  must(rows[0]).elo = -1;
  rows.length = 0;
  const again = leaderboard(r, CHANNEL, Date.now(), {});
  assert.deepEqual(
    again.map((p) => p.userId),
    ids,
  );
  assert.notEqual(must(again[0]).elo, -1);
  const entries = spriteCatalog(r.ctx, CHANNEL);
  const labels = entries.map((e) => e.label);
  for (const entry of entries) Reflect.set(entry, "label", "hacked");
  Reflect.set(entries, "length", 0);
  assert.deepEqual(
    spriteCatalog(r.ctx, CHANNEL).map((e) => e.label),
    labels,
  );
});

test("(e) hidden results and hp on stage read live, with no profile write between reads", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob", "cara");
  await r.say("u1", "alice", "!challenge @bob");
  await r.say("u2", "bob", "!accept");
  const duel = r.completed();
  assert.ok(duel.revealAt > Date.now(), "the result is still hidden");
  const row = async (userId: string) => must((await r.board(true)).find((p) => p.userId === userId));
  const winnerWins = async () => (await row(must(duel.winnerId))).wins;
  assert.equal(await winnerWins(), 0, "a hidden win is not shown");
  const profilesBefore = r.sql("SELECT * FROM profiles ORDER BY user_id");
  const hpBefore = (await row("u3")).hp;
  const hpNow = hpBefore === 1 ? 2 : 1;
  r.edit((s) => (must(s.players.find((p) => p.userId === "u3")).hp = hpNow));
  assert.equal((await row("u3")).hp, hpNow, "hp on stage shows the live value");
  assert.deepEqual(r.sql("SELECT * FROM profiles ORDER BY user_id"), profilesBefore, "no profile was written");
  r.edit((s) => (must(s.duels.find((d) => d.id === duel.id)).revealAt = Date.now() - 1));
  await r.alarm();
  assert.equal(await winnerWins(), 1, "the win shows after the reveal");
});

test("(f) only channel.ts and room-kept.ts call transactionSync in server/", () => {
  const users = readdirSync(SERVER, { recursive: true })
    .map(String)
    .filter((file) => file.endsWith(".ts"))
    .filter((file) => /\.transactionSync\(/.test(readFileSync(SERVER + "/" + file, "utf8")))
    .sort();
  assert.deepEqual(users, ["channel.ts", "room-kept.ts"]);
});
