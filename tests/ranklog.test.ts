// Rank history (server/ranklog.ts): the profiles triggers, the first-run backfill, pruning, and the two reads.
// Run with: node --import ./tests/register.ts --test tests/ranklog.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { ensureRankLogSchema, rankHistory, rankBefore, RANK_LOG_DAYS } from "../server/ranklog.ts";
import { PROFILES_TABLE } from "../server/channel.ts";
import { fakeSql } from "./fakes.ts";
import type { Loose } from "./fakes.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 17);

/** A database with the profiles table as server/channel.ts first creates it (its own statement, not a copy). */
function profilesDb() {
  const sql = fakeSql();
  sql.exec(PROFILES_TABLE);
  return sql;
}

function addProfile(sql: SqlStorage, id: string, username: string, elo = 1000, wins = 0, losses = 0) {
  sql.exec(
    "INSERT INTO profiles (user_id, username, display_name, avatar, color, default_ability, elo, wins, losses) VALUES (?, ?, ?, '', '', '', ?, ?, ?)",
    id,
    username,
    username,
    elo,
    wins,
    losses,
  );
}

function addLog(sql: SqlStorage, at: number, id: string, username: string, elo: number, wins = 0, losses = 0) {
  sql.exec(
    "INSERT INTO rank_log (at, user_id, username, elo, wins, losses) VALUES (?, ?, ?, ?, ?, ?)",
    at,
    id,
    username,
    elo,
    wins,
    losses,
  );
}

const logRows = (sql: SqlStorage): Loose[] =>
  sql.exec("SELECT at, user_id, username, elo, wins, losses FROM rank_log ORDER BY id").toArray();

test("a fresh rank_log backfills the existing profiles at `now`, once", () => {
  const sql = profilesDb();
  addProfile(sql, "1", "ann", 1040, 3, 1);
  addProfile(sql, "2", "bob", 980, 1, 2);
  ensureRankLogSchema(sql, NOW);
  assert.deepEqual(logRows(sql), [
    { at: NOW, user_id: "1", username: "ann", elo: 1040, wins: 3, losses: 1 },
    { at: NOW, user_id: "2", username: "bob", elo: 980, wins: 1, losses: 2 },
  ]);
  ensureRankLogSchema(sql, NOW + 1000);
  assert.equal(logRows(sql).length, 2, "a second start does not backfill again");
});

test("the triggers log a new profile and a change to elo, wins or losses, and nothing else", () => {
  const sql = profilesDb();
  ensureRankLogSchema(sql, Date.now());
  const before = Date.now();
  addProfile(sql, "1", "ann");
  const inserted = logRows(sql);
  assert.equal(inserted.length, 1);
  assert.deepEqual({ ...inserted[0], at: 0 }, { at: 0, user_id: "1", username: "ann", elo: 1000, wins: 0, losses: 0 });
  assert.ok(Math.abs(inserted[0].at - before) < 60_000, "trigger rows use the clock in milliseconds");

  sql.exec("UPDATE profiles SET elo = 1012, wins = 1 WHERE user_id = '1'");
  sql.exec("UPDATE profiles SET losses = 1 WHERE user_id = '1'");
  assert.deepEqual(
    logRows(sql).map((r) => [r.elo, r.wins, r.losses]),
    [
      [1000, 0, 0],
      [1012, 1, 0],
      [1012, 1, 1],
    ],
  );

  sql.exec("UPDATE profiles SET last_seen = 5, username = 'annie' WHERE user_id = '1'");
  sql.exec("UPDATE profiles SET elo = 1012 WHERE user_id = '1'");
  assert.equal(logRows(sql).length, 3, "other columns, or elo set to the same value, are not logged");
});

test("start prunes rows older than RANK_LOG_DAYS", () => {
  const sql = profilesDb();
  ensureRankLogSchema(sql, NOW);
  const cutoff = NOW - RANK_LOG_DAYS * DAY_MS;
  addLog(sql, cutoff - 1, "1", "ann", 900);
  addLog(sql, cutoff, "1", "ann", 950);
  addLog(sql, NOW - DAY_MS, "1", "ann", 1000);
  ensureRankLogSchema(sql, NOW);
  assert.deepEqual(
    logRows(sql).map((r) => r.elo),
    [950, 1000],
  );
});

test("rankHistory is newest first, by user id or login in any case, and honours the limit", () => {
  const sql = profilesDb();
  ensureRankLogSchema(sql, NOW);
  addLog(sql, NOW - 3000, "1", "Ann", 1000);
  addLog(sql, NOW - 1000, "1", "Ann", 1024, 2);
  addLog(sql, NOW - 2000, "1", "Ann", 1012, 1);
  addLog(sql, NOW - 1500, "2", "bob", 990, 0, 1);
  addLog(sql, NOW - 1000, "1", "Ann", 1030, 3, 0); // same `at`: the later row comes first
  const byId = rankHistory(sql, "1", 10);
  assert.deepEqual(
    byId.map((r) => r.elo),
    [1030, 1024, 1012, 1000],
  );
  assert.deepEqual(byId[0], { at: NOW - 1000, userId: "1", username: "Ann", elo: 1030, wins: 3, losses: 0 });
  assert.deepEqual(rankHistory(sql, "ANN", 10), byId);
  assert.deepEqual(
    rankHistory(sql, "ann", 2).map((r) => r.elo),
    [1030, 1024],
  );
  assert.deepEqual(
    rankHistory(sql, "bob", 10).map((r) => r.userId),
    ["2"],
  );
  assert.deepEqual(rankHistory(sql, "nobody", 10), []);
});

test("rankBefore gives the last rank strictly before `at`, as numbers, or null", () => {
  const sql = profilesDb();
  ensureRankLogSchema(sql, NOW);
  addLog(sql, NOW - 3000, "1", "ann", 1000);
  addLog(sql, NOW - 2000, "1", "ann", 1012, 1, 0);
  addLog(sql, NOW - 2000, "1", "ann", 1020, 2, 0);
  addLog(sql, NOW - 1000, "1", "ann", 990, 2, 1);
  addLog(sql, NOW - 1500, "2", "bob", 1500, 9, 9);
  assert.deepEqual(rankBefore(sql, "1", NOW - 1000), { elo: 1020, wins: 2, losses: 0 });
  assert.deepEqual(rankBefore(sql, "1", NOW), { elo: 990, wins: 2, losses: 1 });
  assert.deepEqual(rankBefore(sql, "1", NOW - 2999), { elo: 1000, wins: 0, losses: 0 });
  assert.equal(rankBefore(sql, "1", NOW - 3000), null);
  assert.equal(rankBefore(sql, "3", NOW), null);
  const rank = rankBefore(sql, "2", NOW);
  assert.equal(typeof rank?.elo, "number");
  assert.equal(typeof rank?.wins, "number");
  assert.equal(typeof rank?.losses, "number");
});

test("rankHistory by login shows only the account that holds it now, not the one that lost it", () => {
  const sql = profilesDb();
  ensureRankLogSchema(sql, NOW);
  addProfile(sql, "id-old", "alice", 1200, 5, 2);
  sql.exec("UPDATE profiles SET elo = 1250, wins = 6 WHERE user_id = 'id-old'");
  sql.exec("UPDATE profiles SET username = '~' || user_id WHERE user_id = 'id-old'"); // the login is freed, as on a move
  addProfile(sql, "id-new", "alice", 1000);
  sql.exec("UPDATE profiles SET last_seen = ? WHERE user_id = 'id-new'", NOW);
  assert.deepEqual(
    rankHistory(sql, "alice", 10).map((r) => r.userId),
    ["id-new"],
  );
  assert.deepEqual(
    rankHistory(sql, "id-old", 10).map((r) => r.elo),
    [1250, 1200],
    "the old account's history is still there by its user id",
  );
});

test("rankHistory login lookup uses rank_log_username and keeps newest-at then newest-id ties in any case", () => {
  const sql = profilesDb();
  ensureRankLogSchema(sql, NOW);
  // A freed login (no profile holds it) falls back to the newest rank_log row for the login.
  addLog(sql, NOW - 2000, "id-old", "Alice", 1000);
  addLog(sql, NOW - 1000, "id-old", "ALICE", 1010); // same at as the next row, lower id: comes second
  addLog(sql, NOW - 1000, "id-old", "alice", 1020);
  addLog(sql, NOW - 3000, "id-old", "aLiCe", 990);
  addLog(sql, NOW - 1000, "id-other", "bob", 1500);
  assert.deepEqual(
    rankHistory(sql, "aLiCe", 10).map((r) => r.elo),
    [1020, 1010, 1000, 990],
  );
  assert.deepEqual(
    rankHistory(sql, "ALICE", 2).map((r) => r.elo),
    [1020, 1010],
  );
  const plan = sql
    .exec(
      "EXPLAIN QUERY PLAN SELECT user_id AS userId FROM rank_log WHERE username = ? COLLATE NOCASE ORDER BY at DESC, id DESC LIMIT 1",
      "alice",
    )
    .toArray()
    .map((r) => String(r.detail))
    .join(" | ");
  assert.match(plan, /USING INDEX rank_log_username/);
  assert.doesNotMatch(plan, /USE TEMP B-TREE/);
});
