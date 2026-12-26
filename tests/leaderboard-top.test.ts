// The short leaderboard (?top=N, and the !top chat reply) must give exactly the first N rows of the full board, after
// the same ranked filter. Run with: node --import ./tests/register.ts --test tests/leaderboard-top.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { ChannelRoom } from "../server/channel.ts";
import { leaderboard } from "../server/room-leaderboard.ts";
import { asEnv, fakeCtx, fakeSql } from "./fakes.ts";
import type { FakeSql, Loose } from "./fakes.ts";
import { room } from "./channel-room.ts";
import type { Duel } from "../server/model.ts";

const CHANNEL = "nesszerra";

// A seeded generator, so a failing board can be replayed.
function random(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seedBoard(sql: FakeSql, seed: number, count: number) {
  const next = random(seed);
  const pick = <T>(xs: T[]) => xs[Math.floor(next() * xs.length)] as T; // xs is never empty: every caller passes a fixed list
  const names = ["bob", "Bob", "BOB", "alice", "Alice", "carol", "Dave", "erin"];
  for (let i = 0; i < count; i++) {
    const unranked = next() < 0.2;
    // unranked fighters sometimes sit above the ranked ones, to test the filter after the cut
    const elo = unranked && next() < 0.5 ? 1600 : pick([900, 1000, 1000, 1100, 1200]);
    const wins = unranked ? 0 : Math.floor(next() * 4);
    const losses = unranked ? 0 : Math.floor(next() * 3);
    sql.exec(
      "INSERT INTO profiles (user_id, username, display_name, avatar, color, default_ability, elo, wins, losses) VALUES (?, ?, ?, '', '#fff', 'punch', ?, ?, ?)",
      "u" + i,
      pick(names) + i,
      "d" + i,
      elo,
      wins,
      losses,
    );
    if (next() < 0.15) {
      sql.exec(
        "INSERT INTO custom_pets (id, label, tier, stat, stat2, png, bytes, width, height, created_by, created_at) VALUES (?, 'Pet', 'gold', 'atk', '', x'00', 1, 1, 1, 'u' || ?, 0)",
        "pet" + i,
        i,
      );
      sql.exec("UPDATE profiles SET pet = ? WHERE user_id = ?", "pet" + i, "u" + i);
    }
  }
}

test("the short board equals the first N rows of the full board, ranked or not, on random boards", () => {
  for (let seed = 1; seed <= 40; seed++) {
    const r = new ChannelRoom(fakeCtx({ sql: fakeSql() }), asEnv({}));
    const count = [0, 3, 20, 120, 160][seed % 5] ?? 0;
    seedBoard(r.ctx.storage.sql, seed, count);
    const full = leaderboard(r, CHANNEL, Date.now());
    for (const top of [1, 3, 5, 100]) {
      assert.deepEqual(
        leaderboard(r, CHANNEL, Date.now(), { top, ranked: true }),
        full.filter((p: Loose) => p.wins + p.losses > 0).slice(0, top),
        "ranked seed " + seed + " top " + top,
      );
      assert.deepEqual(
        leaderboard(r, CHANNEL, Date.now(), { top }),
        full.slice(0, top),
        "unranked seed " + seed + " top " + top,
      );
    }
  }
});

test("a bad top value gives the full board", async () => {
  const r = room();
  seedBoard(r.ctx.storage.sql, 7, 30);
  const full = (await r.call("/leaderboard")).body;
  for (const bad of ["0", "-1", "101", "1.5", "abc", ""]) {
    assert.deepEqual((await r.call("/leaderboard?top=" + bad)).body, full, "top=" + JSON.stringify(bad));
  }
});

test("an unrevealed duel shows its pre-duel numbers and order on the short board, then the new ones after reveal", () => {
  const r = room();
  const sql = r.ctx.storage.sql;
  sql.exec(
    "INSERT INTO profiles (user_id, username, display_name, avatar, color, default_ability, elo, wins, losses) VALUES ('a', 'ann', 'ann', '', '#fff', 'punch', 1120, 6, 2)",
  );
  sql.exec(
    "INSERT INTO profiles (user_id, username, display_name, avatar, color, default_ability, elo, wins, losses) VALUES ('b', 'ben', 'ben', '', '#fff', 'punch', 980, 2, 3)",
  );
  sql.exec(
    "INSERT INTO profiles (user_id, username, display_name, avatar, color, default_ability, elo, wins, losses) VALUES ('c', 'cy', 'cy', '', '#fff', 'punch', 1050, 4, 4)",
  );
  const now = Date.now();
  const state = r.readState(CHANNEL);
  const duel = {
    id: "d1",
    a: "a",
    b: "b",
    status: "completed",
    winnerId: "a",
    createdAt: now,
    expiresAt: now,
    endedAt: now,
    revealAt: now + 60000,
    hp: {},
    ratings: { a: { before: 1100, after: 1120, delta: 20 }, b: { before: 1060, after: 980, delta: -80 } },
    payout: {},
  } as Duel; // only the fields the board reads; the rest of a duel is not used here
  r.writeState({ ...state, duels: [...state.duels, duel] });
  const full = leaderboard(r, CHANNEL, Date.now());
  const shortBoard = leaderboard(r, CHANNEL, Date.now(), { top: 2, ranked: true });
  assert.deepEqual(shortBoard, full.filter((p: Loose) => p.wins + p.losses > 0).slice(0, 2));
  assert.deepEqual(
    shortBoard.map((p: Loose) => p.username),
    ["ann", "ben"],
    "ann shows 1100 and ben 1060 before the duel, so both sit above cy at 1050; stored order would put cy second",
  );
  const annShown = shortBoard.filter((p: Loose) => p.username === "ann");
  assert.deepEqual(
    annShown.map((p: Loose) => [p.elo, p.wins]),
    [[1100, 5]],
    "ann shows her pre-duel elo and one win fewer",
  );
  // the reveal time passes: the new numbers show
  const later = r.readState(CHANNEL);
  r.writeState({
    ...later,
    duels: later.duels.map((d) => (d.id === "d1" ? { ...d, revealAt: now - 1 } : d)),
  });
  const revealed = leaderboard(r, CHANNEL, Date.now(), { top: 2, ranked: true });
  assert.deepEqual(
    revealed.filter((p: Loose) => p.username === "ann").map((p: Loose) => p.elo),
    [1120],
  );
  assert.deepEqual(revealed, leaderboard(r, CHANNEL, Date.now(), { ranked: true }).slice(0, 2));
});

test("the short board reads only its own rows, and the full 100 only when an unranked fighter is among them", () => {
  const sql: FakeSql = fakeSql();
  const limits: unknown[] = [];
  const exec = sql.exec;
  sql.exec = (query, ...params) => {
    if (query.includes("FROM profiles ORDER BY elo")) limits.push(params[0]);
    return exec(query, ...params);
  };
  const r = new ChannelRoom(fakeCtx({ sql }), asEnv({}));
  const add = (id: string, elo: number, wins: number) =>
    sql.exec(
      "INSERT INTO profiles (user_id, username, display_name, avatar, color, default_ability, elo, wins, losses) VALUES (?, ?, ?, '', '#fff', 'punch', ?, ?, 0)",
      id,
      id,
      id,
      elo,
      wins,
    );
  const read = (ranked: boolean) => {
    limits.length = 0;
    const names = leaderboard(r, CHANNEL, Date.now(), { top: 3, ranked }).map((p: Loose) => p.username);
    return { names, limits: [...limits] };
  };
  for (const [i, id] of ["a", "b", "c", "d"].entries()) add(id, 1400 - i, 1);
  assert.deepEqual(read(true), { names: ["a", "b", "c"], limits: [3] });
  add("new", 1500, 0);
  assert.deepEqual(read(true), { names: ["a", "b", "c"], limits: [3, 100] });
  // The top-3 rows read just before (no write since) are kept, so this read runs no query.
  assert.deepEqual(read(false), { names: ["new", "a", "b"], limits: [] });
});
