// Viewer sprite usage (table sprite_usage, keyed by user and day) is read by its key: no scan of the table, and one
// SUM per AI take. Run with: node --import ./tests/register.ts --test tests/sprite-usage-reads.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { SPRITE_LIMITS } from "../server/sprites.ts";
import { asEnv, fakeCtx, forgetSchemaVersion } from "./fakes.ts";
import type { FakeSql, Loose } from "./fakes.ts";
import { room, SECRET, TestRoom } from "./channel-room.ts";

const DAY = new Date().toISOString().slice(0, 10);
type Logged = { query: string; params: unknown[] };

/** Records each statement the room runs (query and parameters) from now on. */
function recordStatements(sql: FakeSql): Logged[] {
  const log: Logged[] = [];
  const exec = sql.exec;
  sql.exec = (query, ...params) => {
    log.push({ query, params });
    return exec(query, ...params);
  };
  return log;
}

/** The query plan details of each logged statement, read with the unrecorded exec. */
function plansOf(sql: FakeSql, log: Logged[]): string[] {
  const exec = sql.exec;
  return log.flatMap((l) =>
    // as: the same params the logged statement ran with
    exec("EXPLAIN QUERY PLAN " + l.query, ...(l.params as never[]))
      .toArray()
      .map((row: Loose) => String(row.detail)),
  );
}

test("the viewer's /sprites/mine read finds sprite_usage by its key, with no scan of the table", async () => {
  const r = room();
  const sql: FakeSql = r.ctx.storage.sql;
  const log = recordStatements(sql);
  const res = await r.call("/sprites/mine?userId=u1");
  assert.equal(res.status, 200);
  const usage = log.filter((l) => /sprite_usage/.test(l.query));
  assert.ok(usage.length > 0, "the read touches sprite_usage");
  const scans = plansOf(sql, usage).filter((d) => /SCAN sprite_usage/.test(d));
  assert.deepEqual(scans, [], "no full scan of sprite_usage");
});

test("an AI take by a viewer finds sprite_usage by its key, with no scan of the table", async () => {
  const r = room();
  const sql: FakeSql = r.ctx.storage.sql;
  const log = recordStatements(sql);
  await r.post("/sprites/ai", { userId: "u1", op: "take" });
  const usage = log.filter((l) => /sprite_usage/.test(l.query));
  const scans = plansOf(sql, usage).filter((d) => /SCAN sprite_usage/.test(d));
  assert.deepEqual(scans, [], "no full scan of sprite_usage");
});

test("one AI take runs one SUM over the day's AI redraws", async () => {
  const r = room();
  const sql: FakeSql = r.ctx.storage.sql;
  const log = recordStatements(sql);
  assert.equal((await r.post("/sprites/ai", { userId: "u1", op: "take" })).status, 200);
  const sums = log.filter((l) => /SUM\(/i.test(l.query));
  assert.equal(sums.length, 1, "SUM statements in one take");
});

test("AI redraws left follow SPRITE_LIMITS for one viewer and the channel", async () => {
  const r = room();
  const take = (userId: string) => r.post("/sprites/ai", { userId, op: "take" });
  assert.equal((await take("u1")).body.left, SPRITE_LIMITS.aiPerDay - 1);
  await take("u1");
  assert.equal((await take("u1")).body.left, 0);
  const over = await take("u1");
  assert.equal(over.body.reason, "ai_daily_limit");
  r.sql("INSERT INTO sprite_usage (user_id, day, ai) VALUES ('many', ?, ?)", DAY, SPRITE_LIMITS.aiChannelPerDay - 1);
  assert.equal((await take("u2")).body.reason, "ai_channel_limit");
});

test("a room with the older sprite_usage table (no ai_failed column) still answers after a reopen", async () => {
  const first = room();
  const sql: FakeSql = first.ctx.storage.sql;
  sql.exec("DROP TABLE sprite_usage");
  forgetSchemaVersion(sql);
  sql.exec(
    "CREATE TABLE sprite_usage (user_id TEXT NOT NULL, day TEXT NOT NULL, submits INTEGER NOT NULL DEFAULT 0, ai INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (user_id, day))",
  );
  sql.exec("INSERT INTO sprite_usage (user_id, day, ai) VALUES ('u1', ?, 1)", DAY);
  const reopened = new TestRoom(fakeCtx({ sql }), asEnv({ INTERNAL_SECRET: SECRET }));
  const res = await reopened.call("/sprites/mine?userId=u1");
  assert.equal(res.status, 200);
  assert.equal(res.body.aiLeft, SPRITE_LIMITS.aiPerDay - 1);
});
