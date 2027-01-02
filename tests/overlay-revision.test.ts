// Repro for bug-38: acceptArenaSnapshot turns a missing revision into arena.revision 0.
import test from "node:test";
import assert from "node:assert/strict";

// any: the page globals are set by hand here and the snapshot literals are partial, so no fixed type fits.
type Loose = any;

// The overlay modules read the page when they load. These stubs let them load in Node; nothing is drawn.
const g = globalThis as Loose;
g.location ??= { search: "" };
g.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
g.document ??= { querySelector: () => null, createElement: () => ({ getContext: () => null }) };
g.window ??= g;

const { acceptArenaSnapshot } = await import("../src/served/overlay-sync.ts");
const { arena, profilesById, players } = await import("../src/served/overlay-stage.ts");

const bare = (): Loose => ({ paused: false, players: [], duels: [], events: [] });

test("a snapshot with revision 5 and metadata revision 5 sets arena.revision 5", () => {
  arena.revision = null;
  acceptArenaSnapshot({ ...bare(), revision: 5 }, { revision: 5 });
  assert.equal(arena.revision, 5);
});

test("no revision in the snapshot, metadata revision 7 gives 7", () => {
  arena.revision = null;
  acceptArenaSnapshot(bare(), { revision: 7 });
  assert.equal(arena.revision, 7);
});

test("bug-38: no revision in the snapshot and null metadata leaves arena.revision null, not 0", () => {
  arena.revision = null;
  acceptArenaSnapshot(bare(), { revision: null });
  assert.equal(arena.revision, null);
});

test("no metadata revision, snapshot revision 4 gives 4", () => {
  arena.revision = null;
  acceptArenaSnapshot({ ...bare(), revision: 4 }, { revision: null });
  assert.equal(arena.revision, 4);
});

test("a delta snapshot merges changed players, removes dropped ids and keeps the rest", () => {
  const now = Date.now();
  const profile = (userId: string, username: string, hp: number) => ({
    userId,
    username,
    displayName: username,
    registered: true,
    avatar: "",
    color: "#a78bfa",
    elo: 1000,
    wins: 0,
    losses: 0,
    lastSeen: now,
    respawnAt: 0,
    hp,
  });
  acceptArenaSnapshot({
    ...bare(),
    revision: 1,
    players: [profile("u1", "alice", 100), profile("u2", "bob", 100)],
  });
  assert.deepEqual([...profilesById.keys()].sort(), ["u1", "u2"]);
  assert.equal(profilesById.get("u2")?.hp, 100);
  acceptArenaSnapshot({
    ...bare(),
    revision: 2,
    delta: true,
    players: [profile("u1", "alice", 40)],
    removed: ["u2"],
    events: [],
  });
  assert.deepEqual([...profilesById.keys()], ["u1"]);
  assert.equal(profilesById.get("u1")?.hp, 40, "changed player merged");
  assert.ok(![...players.values()].some((p) => p.userId === "u2"), "removed player left the stage");
  // A full frame still replaces the list.
  acceptArenaSnapshot({ ...bare(), revision: 3, players: [profile("u3", "cara", 80)] });
  assert.deepEqual([...profilesById.keys()], ["u3"]);
});
