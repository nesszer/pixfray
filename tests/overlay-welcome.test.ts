// The welcome fight: its HP adds up, and its sample fighters come and go with the real stage.
import test from "node:test";
import assert from "node:assert/strict";
import type { ArenaProfile, ArenaSnapshot } from "../src/served/parse.ts";

// overlay-stage and the welcome path read only these page globals at import time; stubs are enough here
Object.assign(globalThis, {
  location: { search: "" },
  document: {
    querySelector: () => ({
      getContext: () => ({ canvas: { style: {}, width: 0, height: 0 }, setTransform: () => {} }),
    }),
  },
  innerHeight: 900,
  innerWidth: 1600,
  devicePixelRatio: 1,
  localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
});
import type * as Welcome from "../src/served/overlay-welcome.ts";
const WELCOME_PATH = "../src/served/overlay-welcome.ts";
const { endWelcome, script, startWelcome, welcomeMerge }: typeof Welcome = await import(WELCOME_PATH);

const PIX = "welcome-pix";
const FRAY = "welcome-fray";

const realPlayer: ArenaProfile = {
  userId: "u1",
  username: "alice",
  displayName: "alice",
  registered: true,
  avatar: "player",
  color: "#123456",
  defaultAbility: "strike",
  hp: 100,
  elo: 1000,
  wins: 0,
  losses: 0,
  lastSeen: Date.now(),
  respawnAt: 0,
};

test("welcome: the scripted hits add up to the HP each fighter starts with", () => {
  const events = script();
  const taken = (target: string) =>
    events
      .filter((e) => e.type === "duel_action" && e.targetId === target && !e.miss)
      .reduce((sum, e) => sum + (e.amount ?? 0), 0);
  assert.equal(taken(FRAY), 100, "Fray's 100 HP go down to 0");
  assert.equal(taken(PIX), 32, "Pix's 100 HP go down to 68");
  const last = events.at(-1);
  assert.deepEqual(last?.type === "duel_completed" && last.hp, { [PIX]: 68, [FRAY]: 0 });
  const winner = events.find((e) => e.type === "duel_completed");
  assert.equal(winner?.type === "duel_completed" && winner.winnerId, PIX);
});

test("welcome: starts once per page load, keeps an empty stage, and ends for a real player", () => {
  const sent: ArenaSnapshot[] = [];
  const accept = (snapshot: ArenaSnapshot) => sent.push(snapshot);
  startWelcome(accept);
  assert.deepEqual(
    sent[0]?.players?.map((p) => p.userId),
    [PIX, FRAY],
  );
  startWelcome(accept);
  assert.equal(sent.length, 1, "a second start on the same page does nothing");

  const empty: ArenaSnapshot = { players: [], duels: [], events: [] };
  assert.deepEqual(
    welcomeMerge(empty).players?.map((p) => p.userId),
    [PIX, FRAY],
    "an ordinary empty snapshot keeps the fight",
  );

  const merged = welcomeMerge({ players: [realPlayer], duels: [], events: [] });
  assert.deepEqual(
    merged.players?.map((p) => p.userId),
    ["u1"],
    "a real player ends the welcome and removes its fighters",
  );
  endWelcome();
});

test("welcome: a pending or open duel on the real stage ends the welcome at once", async () => {
  // a fresh module instance, so the once-per-page mark starts clean
  const fresh: typeof Welcome = await import(`${WELCOME_PATH}?duel=1`);
  const sent: ArenaSnapshot[] = [];
  fresh.startWelcome((s) => sent.push(s));
  assert.equal(sent.length, 1, "the welcome is on before the duel arrives");
  const duel = (status: "pending" | "active"): ArenaSnapshot => ({
    players: [],
    events: [],
    duels: [{ id: "d1", status, challengerId: "u1", opponentId: "u2" } as never], // a snapshot stub: only status matters here
  });
  const merged = fresh.welcomeMerge(duel("pending"));
  assert.equal(
    merged.players?.some((p) => p.userId === PIX),
    false,
    "the welcome fighters leave",
  );
  fresh.endWelcome();
});

test("welcome: never starts over a chatter who is already on stage", async () => {
  const { players } = await import("../src/served/overlay-stage.ts");
  const late: typeof Welcome = await import(`${WELCOME_PATH}?late=1`);
  const sent: ArenaSnapshot[] = [];
  players.set("u1", {} as never); // only the count is read
  late.startWelcome((s) => sent.push(s));
  players.delete("u1");
  late.endWelcome();
  assert.equal(sent.length, 0);
});

test("welcome: plays before chat is connected, and stays away from a channel that is turned off", async () => {
  const { arena } = await import("../src/served/overlay-stage.ts");
  const early: typeof Welcome = await import(`${WELCOME_PATH}?paused=1`);
  const sent: ArenaSnapshot[] = [];
  arena.paused = true; // what a snapshot says while chat isn't connected
  early.startWelcome((s) => sent.push(s));
  early.endWelcome();
  assert.equal(sent.length, 1);

  const off: typeof Welcome = await import(`${WELCOME_PATH}?off=1`);
  const config = arena.config;
  arena.config = { ...config, enabled: false };
  off.startWelcome((s) => sent.push(s));
  arena.config = config;
  arena.paused = false;
  assert.equal(sent.length, 1);
});
