// The leaderboard's order is served by the profiles_rank index: the query walks it and stops at LIMIT 100, with no
// sort step. The rows and their order (ties included) must not change. Run with:
// node --import ./tests/register.ts --test tests/leaderboard-index.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { ChannelRoom } from "../server/channel.ts";
import { leaderboard } from "../server/room-leaderboard.ts";
import { asEnv, fakeCtx, fakeSql } from "./fakes.ts";
import type { FakeSql, Loose } from "./fakes.ts";

const CHANNEL = "nesszerra";

test("the leaderboard reads profiles in rank order from an index, with no sort step", () => {
  const sql: FakeSql = fakeSql();
  const queries: string[] = [];
  const exec = sql.exec;
  sql.exec = (query, ...params) => {
    queries.push(query);
    return exec(query, ...params);
  };
  const room = new ChannelRoom(fakeCtx({ sql }), asEnv({}));
  queries.length = 0;
  leaderboard(room, CHANNEL, Date.now());
  const ranked = queries.find((q) => q.includes("FROM profiles ORDER BY elo DESC"));
  assert.ok(ranked, "leaderboard() runs the rank query");
  const plan = sql
    .exec("EXPLAIN QUERY PLAN " + ranked)
    .toArray()
    .map((row: Loose) => String(row.detail));
  assert.ok(
    plan.some((line: string) => line.includes("SCAN profiles USING INDEX profiles_rank")),
    "plan walks profiles_rank: " + plan.join(" | "),
  );
  assert.ok(!plan.some((line: string) => line.includes("TEMP B-TREE")), "plan has no sort step: " + plan.join(" | "));
});

test("the leaderboard keeps the old order: elo, then wins, then name ignoring case, ties included", () => {
  const room = new ChannelRoom(fakeCtx({ sql: fakeSql() }), asEnv({}));
  const sql = room.ctx.storage.sql;
  const names = ["bob", "Alice", "carol", "DAVE", "erin", "Frank"];
  const rows: { id: string; name: string; elo: number; wins: number }[] = [];
  for (let i = 0; i < 160; i++) {
    const base = names[i % names.length] ?? "";
    rows.push({ id: "u" + i, name: base + i, elo: 1000 + ((i * 37) % 5) * 10, wins: i % 4 });
  }
  for (const r of rows) {
    sql.exec(
      "INSERT INTO profiles (user_id, username, display_name, avatar, color, default_ability, elo, wins, losses) VALUES (?, ?, ?, '', '#fff', 'punch', ?, ?, 0)",
      r.id,
      r.name,
      r.name,
      r.elo,
      r.wins,
    );
  }
  const expected = [...rows]
    .sort(
      (a, b) =>
        b.elo - a.elo ||
        b.wins - a.wins ||
        (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name.toLowerCase() > b.name.toLowerCase() ? 1 : 0),
    )
    .slice(0, 100)
    .map((r) => r.name);
  const board = leaderboard(room, CHANNEL, Date.now());
  assert.equal(board.length, 100);
  assert.deepEqual(
    board.map((p: Loose) => p.username),
    expected,
  );
});

test("a refused index build is logged, the room still starts, and the next start builds it", (t) => {
  const errors = t.mock.method(console, "error", () => {});
  const sql: FakeSql = fakeSql();
  const exec = sql.exec;
  sql.exec = (query, ...params) => {
    if (query.includes("profiles_rank")) throw new Error("rows written limit");
    return exec(query, ...params);
  };
  const built = () => exec("SELECT 1 FROM sqlite_master WHERE name = 'profiles_rank'").toArray().length;
  assert.deepEqual(leaderboard(new ChannelRoom(fakeCtx({ sql }), asEnv({})), CHANNEL, Date.now()), []);
  assert.equal(built(), 0);
  assert.match(String(errors.mock.calls[0]?.arguments[0]), /leaderboard index not built.*rows written limit/);
  sql.exec = exec;
  new ChannelRoom(fakeCtx({ sql }), asEnv({}));
  assert.equal(built(), 1);
});
