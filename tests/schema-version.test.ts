// Schema init fast path (server/channel.ts): a current schema_version skips the full DDL, while legacy rooms migrate,
// an older version reruns it, and the runtime side effects (rank_log prune, legendary pet roll) still run.
// Run with: node --import ./tests/register.ts --test tests/schema-version.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import type { SQLInputValue } from "node:sqlite";
import { ChannelRoom } from "../server/channel.ts";
import { SCHEMA_VERSION } from "../server/schema-version.ts";
import { RANK_LOG_DAYS } from "../server/ranklog.ts";
import { asEnv, fakeCtx, fakeSql, forgetSchemaVersion, must } from "./fakes.ts";
import type { FakeSql } from "./fakes.ts";
import { room, SECRET } from "./channel-room.ts";

const ENV = asEnv({ INTERNAL_SECRET: SECRET });
const DAY_MS = 24 * 60 * 60 * 1000;

function record(sql: FakeSql): string[] {
  const queries: string[] = [];
  const exec = sql.exec.bind(sql);
  // Why: exec's overloads reject a plain rest-args wrapper; the cast keeps its signature.
  sql.exec = ((query: string, ...params: SQLInputValue[]) => {
    queries.push(query);
    return exec(query, ...params);
    // Why: exec's overloads reject a plain rest-args wrapper; the cast keeps its signature.
  }) as typeof sql.exec;
  return queries;
}

test("the schema fast path skips the DDL when schema_version is current", () => {
  const sql = fakeSql();
  new ChannelRoom(fakeCtx({ sql }), ENV);
  const queries = record(sql);
  new ChannelRoom(fakeCtx({ sql }), ENV);
  assert.equal(queries.length, 3, "version check, rank_log prune and unrolled pet lookup: " + queries.join(" | "));
  assert.ok(must(queries[0]).includes("schema_version"));
  assert.ok(!queries.some((q) => /^\s*(CREATE|ALTER|PRAGMA|DROP|INSERT OR IGNORE)/i.test(q)), queries.join(" | "));
});

test("a legacy room without schema_version migrates and writes the current version", () => {
  const sql = fakeSql();
  new ChannelRoom(fakeCtx({ sql }), ENV);
  forgetSchemaVersion(sql);
  const queries = record(sql);
  new ChannelRoom(fakeCtx({ sql }), ENV);
  assert.equal(must(sql.exec("SELECT v FROM schema_version WHERE id = 1").toArray()[0]).v, SCHEMA_VERSION);
  assert.ok(
    queries.some((q) => q.startsWith("CREATE TABLE IF NOT EXISTS game_state")),
    "DDL ran",
  );
});

test("an older schema_version reruns the DDL and updates the row", () => {
  const r = room();
  r.sql("UPDATE schema_version SET v = ? WHERE id = 1", SCHEMA_VERSION - 1);
  const queries = record(r.ctx.storage.sql);
  new ChannelRoom(fakeCtx({ sql: r.ctx.storage.sql }), ENV);
  assert.ok(
    queries.some((q) => q.startsWith("CREATE TABLE IF NOT EXISTS game_state")),
    "DDL ran on a bump",
  );
  assert.equal(must(r.sql("SELECT v FROM schema_version WHERE id = 1")[0]).v, SCHEMA_VERSION);
});

test("the fast path still prunes old rank_log rows", () => {
  const r = room();
  const cutoff = Date.now() - RANK_LOG_DAYS * DAY_MS;
  r.sql(
    "INSERT INTO rank_log (at, user_id, username, elo, wins, losses) VALUES (?, 'old', 'old', 1000, 0, 0)",
    cutoff - 1000,
  );
  r.sql(
    "INSERT INTO rank_log (at, user_id, username, elo, wins, losses) VALUES (?, 'new', 'new', 1000, 0, 0)",
    cutoff + 1000,
  );
  new ChannelRoom(fakeCtx({ sql: r.ctx.storage.sql }), ENV);
  assert.deepEqual(
    r.sql("SELECT user_id FROM rank_log ORDER BY id").map((row) => row.user_id),
    ["new"],
  );
});

test("the fast path still rolls unrolled legendary pets and leaves other pets alone", () => {
  const r = room();
  r.sql(
    "INSERT INTO owned_items (user_id, kind, item_id, price, bought_at) VALUES ('u1', 'pet', 'phoenix', 900, 1), ('u1', 'pet', 'fox', 60, 2)",
  );
  new ChannelRoom(fakeCtx({ sql: r.ctx.storage.sql }), ENV);
  const rows = Object.fromEntries(r.sql("SELECT item_id, roll FROM owned_items").map((x) => [x.item_id, x.roll]));
  assert.equal(String(rows.phoenix).split(",").length, 4, "legendary rolled");
  assert.equal(rows.fox, "", "non-legendary untouched");
});
