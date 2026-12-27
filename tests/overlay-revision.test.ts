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
const { arena } = await import("../src/served/overlay-stage.ts");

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
