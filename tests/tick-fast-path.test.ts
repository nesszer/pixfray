// The idle tick fast path: tickSettlesNothing agrees with the normal tick path, and idle ticks run no SQL.
import test from "node:test";
import assert from "node:assert/strict";
import { ChannelRoom } from "../server/channel.ts";
import { createInitialState, normalizeGameState, reduceGame } from "../server/game.ts";
import { tickSettlesNothing } from "../server/tick.ts";
import { settleDuels } from "../server/room-economy.ts";
import { asEnv, fakeCtx, fullStats, must } from "./fakes.ts";
import type { Duel, GameState, Player } from "../server/model.ts";
import type { FakeSql } from "./fakes.ts";

const CHANNEL = "nesszerra";
const T0 = 1_800_000_000_000;
const ENV = asEnv({ INTERNAL_SECRET: "test-only-internal-key-0123456789" });
// paid is the room's own mark on a finished duel, kept outside the game's Duel type (server/room-economy.ts).
type StoredDuel = Duel & { paid?: boolean };

function mkPlayer(i: number, now = T0): Player {
  return {
    userId: "u" + i,
    username: "user" + i,
    displayName: "User" + i,
    avatar: "player",
    color: "#A78BFA",
    defaultAbility: "strike",
    hp: 100,
    elo: 1000 + (i % 300),
    wins: i % 20,
    losses: i % 13,
    lastSeen: now,
    registered: true,
    respawnAt: 0,
    stats: fullStats({}),
    hat: "",
    bonus: 0,
    pet: "",
    petTier: "",
    morePets: [],
    petSpots: [],
    morePetTiers: [],
    petBoost: fullStats({}),
    recolor: "",
    petColor: "",
    accessory: "",
    trail: "",
    winEffect: "",
    taunt: "",
    title: "",
  };
}

function mkDuel(id: string, status: Duel["status"], over: Partial<StoredDuel> = {}): StoredDuel {
  return {
    id,
    a: "u0",
    b: "u1",
    status,
    createdAt: T0 - 10_000,
    expiresAt: T0 + 600_000,
    hp: {},
    winnerId: null,
    ...over,
  };
}

function baseState(): GameState {
  const state = createInitialState(CHANNEL);
  state.chat = { ...state.chat, connected: true, subscriptionId: "sub-1", status: "enabled", checkedAt: T0 };
  state.config.quickDuel = false;
  state.revision = 10;
  return normalizeGameState(state);
}

function newRoom(state: GameState): ChannelRoom {
  const room = new ChannelRoom(fakeCtx(), ENV);
  room.writeState(normalizeGameState(state));
  for (const p of state.players)
    room.ctx.storage.sql.exec(
      "INSERT OR IGNORE INTO profiles (user_id, username, display_name, avatar, color, default_ability, elo, wins, losses, last_seen, dollars) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      p.userId,
      p.username,
      p.displayName,
      p.avatar,
      p.color,
      p.defaultAbility,
      p.elo,
      p.wins,
      p.losses,
      p.lastSeen,
      20,
    );
  return room;
}

/** The old advance body for a tick, without the fast path. */
function normalAdvance(room: ChannelRoom, now: number) {
  let since = 0;
  const out = room.transaction(() => {
    const state = room.readState(CHANNEL);
    since = state.revision;
    const result = reduceGame(state, { type: "tick" }, now);
    if (settleDuels(room, result.state, now) || result.changed) room.writeState(result.state);
    return result;
  });
  room.traceEvents(CHANNEL, out.state, since);
  return out;
}

function dbSnapshot(room: ChannelRoom): string {
  const sql = room.ctx.storage.sql;
  const rows = (q: string) => sql.exec(q).toArray();
  return JSON.stringify({
    game: rows("SELECT channel, document FROM game_state"),
    profiles: rows("SELECT user_id, elo, wins, losses, dollars FROM profiles ORDER BY user_id"),
    points: rows(
      "SELECT user_id, opponent_id, duel_id, points, won, shown_at FROM crown_points ORDER BY duel_id, user_id",
    ),
    totals: rows("SELECT user_id, week, points, wins, losses, last_at FROM crown_totals ORDER BY user_id, week"),
  });
}

/** Runs the fast path and the normal path on identical rooms and asserts every result and saved row matches. */
function sameBothWays(state: GameState, now: number, label: string): { fast: boolean; changed: boolean } {
  const normalized = normalizeGameState(state);
  const fastRoom = newRoom(normalized);
  const normalRoom = newRoom(normalized);
  const fastCacheBefore = JSON.stringify(fastRoom.stateCache?.state?.value);
  const fast = tickSettlesNothing(must(fastRoom.stateCache?.state?.value), now);
  const fastOut = fastRoom.advance(CHANNEL, { type: "tick" }, now);
  const normalOut = normalAdvance(normalRoom, now);
  if (fast)
    assert.equal(JSON.stringify(fastRoom.stateCache?.state?.value), fastCacheBefore, label + ": no cache mutation");
  assert.deepEqual(
    JSON.parse(JSON.stringify(fastOut.state)),
    JSON.parse(JSON.stringify(normalOut.state)),
    label + ": state",
  );
  assert.deepEqual(fastOut.result, normalOut.result, label + ": result");
  assert.equal(fastOut.changed, normalOut.changed, label + ": changed");
  assert.equal(fastOut.visible, normalOut.visible, label + ": visible");
  assert.deepEqual(fastOut.dirtyProfileIds, normalOut.dirtyProfileIds, label + ": dirty profiles");
  assert.deepEqual(fastOut.deletedProfileIds, normalOut.deletedProfileIds, label + ": deleted profiles");
  assert.deepEqual(fastOut.rankResetIds, normalOut.rankResetIds, label + ": reset ranks");
  assert.equal(fastOut.resetAllRanks, normalOut.resetAllRanks, label + ": reset all ranks");
  assert.equal(dbSnapshot(fastRoom), dbSnapshot(normalRoom), label + ": saved rows");
  assert.equal(fast && fastOut.changed, false, label + ": fast means no change");
  return { fast, changed: fastOut.changed };
}

test("tickSettlesNothing matches the normal path for every kind of due work", () => {
  const now = T0 + 10_000;

  const idle = baseState();
  idle.players = [mkPlayer(0), mkPlayer(1)];
  idle.duels = [
    mkDuel("p", "pending", { expiresAt: now + 1 }),
    mkDuel("a", "active", {
      lastActionAt: now - 1,
      rules: {
        maxHp: 100,
        inactivityMs: 45_000,
        respawnMs: 3_000,
        rematchDelayMs: 30_000,
        sharedCooldownMs: 1_000,
        abilities: idle.config.abilities,
      },
    }),
    mkDuel("c", "completed", {
      endedAt: now - 1,
      winnerId: "u0",
      revealAt: now - 1,
      crown: "counted",
      paid: true,
      payout: { u0: 5 },
    }),
  ];
  idle.rematchLocks = [{ pair: "u0:u1", until: now + 1 }];
  idle.queue = [{ a: "u0", b: "u1", expiresAt: now + 1 }];
  assert.deepEqual(sameBothWays(idle, now, "idle"), { fast: true, changed: false });

  const expiring = baseState();
  expiring.players = [mkPlayer(0), mkPlayer(1)];
  expiring.duels = [mkDuel("p", "pending", { expiresAt: now })];
  assert.deepEqual(sameBothWays(expiring, now, "pending expiry"), { fast: false, changed: true });

  const inactive = baseState();
  inactive.players = [mkPlayer(0), mkPlayer(1)];
  inactive.duels = [
    mkDuel("a", "active", {
      lastActionAt: now - inactive.config.inactivityMs,
      rules: {
        maxHp: 100,
        inactivityMs: inactive.config.inactivityMs,
        respawnMs: 3_000,
        rematchDelayMs: 30_000,
        sharedCooldownMs: 1_000,
        abilities: inactive.config.abilities,
      },
    }),
  ];
  assert.deepEqual(sameBothWays(inactive, now, "inactivity"), { fast: false, changed: true });

  const respawning = baseState();
  respawning.players = [mkPlayer(0), mkPlayer(1)];
  must(respawning.players[0]).respawnAt = now;
  assert.deepEqual(sameBothWays(respawning, now, "respawn"), { fast: false, changed: true });

  const stale = baseState();
  stale.players = [mkPlayer(0), mkPlayer(1)];
  must(stale.players[0]).lastSeen = now - 10 * 60_000 - 1;
  assert.deepEqual(sameBothWays(stale, now, "stale player"), { fast: false, changed: true });

  const staleLock = baseState();
  staleLock.players = [mkPlayer(0)];
  staleLock.rematchLocks = [{ pair: "u0:u1", until: now }];
  assert.deepEqual(sameBothWays(staleLock, now, "stale lock"), { fast: false, changed: true });

  const deadQueue = baseState();
  deadQueue.players = [mkPlayer(0), mkPlayer(1)];
  deadQueue.queue = [{ a: "u0", b: "u1", expiresAt: now }];
  assert.deepEqual(sameBothWays(deadQueue, now, "expired queue"), { fast: false, changed: true });

  const offQueue = baseState();
  offQueue.players = [mkPlayer(0), mkPlayer(1)];
  offQueue.chat.connected = false;
  offQueue.queue = [{ a: "u0", b: "u1", expiresAt: now + 100_000 }];
  assert.deepEqual(sameBothWays(offQueue, now, "queue off"), { fast: false, changed: true });

  const fullDay = baseState();
  fullDay.players = [mkPlayer(0), mkPlayer(1)];
  fullDay.duelDay = { day: Math.floor(now / 86_400_000), n: 500 };
  fullDay.queue = [{ a: "u0", b: "u1", expiresAt: now + 100_000 }];
  assert.deepEqual(sameBothWays(fullDay, now, "queue day full"), { fast: false, changed: true });

  const manyTerminal = baseState();
  manyTerminal.players = [mkPlayer(0)];
  manyTerminal.duels = Array.from({ length: 26 }, (_, i) =>
    mkDuel("c" + i, "completed", {
      endedAt: now - 1000 - i,
      winnerId: "u0",
      revealAt: now - 1000,
      crown: "counted",
      paid: true,
    }),
  );
  assert.deepEqual(sameBothWays(manyTerminal, now, "terminal history"), { fast: false, changed: true });

  const exactly25 = baseState();
  exactly25.players = [mkPlayer(0)];
  exactly25.duels = Array.from({ length: 25 }, (_, i) =>
    mkDuel("c" + i, "completed", {
      endedAt: now - 1000 - i,
      winnerId: "u0",
      revealAt: now - 1000,
      crown: "counted",
      paid: true,
    }),
  );
  assert.deepEqual(sameBothWays(exactly25, now, "25 terminal"), { fast: true, changed: false });

  const unpaid = baseState();
  unpaid.players = [mkPlayer(0), mkPlayer(1)];
  unpaid.duels = [
    mkDuel("c", "completed", {
      endedAt: now - 1000,
      winnerId: "u0",
      revealAt: now - 1000,
      crown: "counted",
      payout: { u0: 5 },
      paid: false,
    }),
  ];
  // payDuels writes the paid mark but reduceGame reports no visible change
  assert.deepEqual(sameBothWays(unpaid, now, "unpaid payout"), { fast: false, changed: false });

  const crownDue = baseState();
  crownDue.players = [mkPlayer(0), mkPlayer(1)];
  crownDue.duels = [mkDuel("c", "completed", { endedAt: now, winnerId: "u0", revealAt: now })];
  // recordCrown writes the crown mark and points; reduceGame reports no visible change
  assert.deepEqual(sameBothWays(crownDue, now, "crown due"), { fast: false, changed: false });

  const crownOld = baseState();
  crownOld.players = [mkPlayer(0), mkPlayer(1)];
  crownOld.duels = [mkDuel("c", "completed", { endedAt: now - 1, winnerId: "u0", revealAt: now - 1 })];
  assert.deepEqual(sameBothWays(crownOld, now, "old completed"), { fast: true, changed: false });

  const crownUnrated = baseState();
  crownUnrated.players = [mkPlayer(0), mkPlayer(1)];
  crownUnrated.duels = [mkDuel("c", "completed", { endedAt: now, winnerId: "u0", revealAt: now, unrated: "bot" })];
  assert.deepEqual(sameBothWays(crownUnrated, now, "unrated completed"), { fast: true, changed: false });
});

test("idle ticks run no SQL transaction or statements; due ticks still do", () => {
  const now = T0 + 10_000;
  const state = baseState();
  state.players = [mkPlayer(0), mkPlayer(1)];
  state.duels = [mkDuel("p", "pending", { expiresAt: now + 60_000 })];
  const room = newRoom(state);
  const storage = room.ctx.storage;
  const sql = storage.sql;
  let transactions = 0;
  let statements = 0;
  const origTransaction = storage.transactionSync.bind(storage);
  storage.transactionSync = <T>(fn: () => T): T => {
    transactions++;
    return origTransaction(fn);
  };
  // as: the fake implements the one SqlStorage call the room makes (tests/fakes.ts)
  const rawSql = sql as FakeSql;
  const origExec = rawSql.exec.bind(rawSql);
  rawSql.exec = (q, ...params) => {
    statements++;
    return origExec(q, ...params);
  };
  const cached = must(room.stateCache?.state?.value);
  for (let i = 0; i < 5; i++) {
    const out = room.advance(CHANNEL, { type: "tick" }, now + i);
    assert.equal(out.changed, false);
    assert.equal(out.result.reason, "no_change");
    assert.equal(out.state, cached, "fast path returns the cached state");
  }
  assert.deepEqual([transactions, statements], [0, 0], "no SQL on idle ticks");

  // A tick with due work still enters the transaction and saves the expiry.
  const due = room.advance(CHANNEL, { type: "tick" }, now + 60_000);
  assert.equal(due.changed, true);
  assert.ok(transactions >= 1, "due tick enters a transaction");
  assert.ok(statements >= 2, "due tick runs SQL");
});

test("fuzz: random states and times agree between the fast path and the normal path", () => {
  let seed = 0x9e3779b9;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x1_0000_0000;
  };
  const pick = <T>(items: T[]): T => must(items[Math.floor(rand() * items.length)]);
  const statuses: Duel["status"][] = ["pending", "active", "completed", "cancelled", "expired", "declined"];
  let fastCount = 0;
  let changedCount = 0;
  for (let n = 0; n < 200; n++) {
    const state = baseState();
    const now = T0 + 10_000 + Math.floor(rand() * 200_000);
    const idleCase = n % 3 === 0;
    const playerCount = Math.floor(rand() * 6);
    state.players = Array.from({ length: playerCount }, (_, i) => {
      const p = mkPlayer(i, now - Math.floor(rand() * (idleCase ? 5_000 : 20_000)));
      if (rand() < (idleCase ? 0.1 : 0.15))
        p.respawnAt = idleCase ? now + 1 + Math.floor(rand() * 10_000) : now + Math.floor(rand() * 10_000) - 2_000;
      if (rand() < (idleCase ? 0.05 : 0.15)) p.lastSeen = now - 10 * 60_000 - Math.floor(rand() * 10_000);
      return p;
    });
    const duelCount = Math.floor(rand() * (idleCase ? 8 : 28));
    state.duels = Array.from({ length: duelCount }, (_, i) => {
      const status = pick(statuses);
      const a = playerCount ? "u" + Math.floor(rand() * playerCount) : "u0";
      const b = playerCount ? "u" + Math.floor(rand() * playerCount) : "u1";
      const d = mkDuel("d" + i, status, {
        a,
        b,
        expiresAt: idleCase ? now + 10_000 + Math.floor(rand() * 50_000) : now + Math.floor(rand() * 20_000) - 5_000,
        createdAt: now - 30_000,
      });
      if (status === "active") {
        d.lastActionAt = now - Math.floor(rand() * (idleCase ? 40_000 : 60_000));
        if (rand() < 0.5)
          d.rules = {
            maxHp: 100,
            inactivityMs: 45_000,
            respawnMs: 3_000,
            rematchDelayMs: 30_000,
            sharedCooldownMs: 1_000,
            abilities: state.config.abilities,
          };
      }
      if (status === "completed" || status === "cancelled" || status === "expired" || status === "declined") {
        d.endedAt = idleCase ? now - 1_000 - Math.floor(rand() * 100_000) : now + pick([-10_000, -1, 0, 0, 1_000]);
        d.winnerId = rand() < 0.7 ? a : null;
        if (rand() < 0.2) d.unrated = pick(["bot", "offline", "new_account", "pair_cap"]);
        if (rand() < 0.4) d.crown = pick(["counted", "capped"]);
        if (rand() < 0.3) d.revealAt = d.endedAt;
        if (rand() < 0.2) d.payout = { [a]: 5 };
        if (rand() < (idleCase ? 0.9 : 0.5)) d.paid = true;
      }
      return d;
    });
    const lockCount = Math.floor(rand() * 3);
    state.rematchLocks = Array.from({ length: lockCount }, (_, i) => ({
      pair: "p" + i,
      until: idleCase ? now + 1 + Math.floor(rand() * 10_000) : now + Math.floor(rand() * 10_000) - 5_000,
    }));
    const queueCount = Math.floor(rand() * 4);
    state.queue = Array.from({ length: queueCount }, () => ({
      a: playerCount ? "u" + Math.floor(rand() * playerCount) : "u0",
      b: playerCount ? "u" + Math.floor(rand() * playerCount) : "u1",
      expiresAt: idleCase ? now + 1 + Math.floor(rand() * 20_000) : now + Math.floor(rand() * 20_000) - 5_000,
    }));
    if (rand() < 0.1) state.chat.connected = false;
    if (rand() < 0.1) state.duelDay = { day: Math.floor(now / 86_400_000), n: rand() < 0.5 ? 500 : 3 };
    const out = sameBothWays(state, now, "fuzz " + n);
    if (out.fast) fastCount++;
    if (out.changed) changedCount++;
  }
  assert.ok(fastCount > 10, "fuzz covered idle ticks");
  assert.ok(changedCount > 10, "fuzz covered due ticks");
});
