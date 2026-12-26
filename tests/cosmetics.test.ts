// Cosmetic ids shared by the Worker (server/cosmetics.ts) and the overlay drawings (src/served/cosmetics.ts). Its own
// file because it imports both a Worker module and a DOM module (tsconfig.node-all.json).
import test from "node:test";
import assert from "node:assert/strict";

test("recolored frames: a sprite not drawn for 30 s leaves the cache, the others stay", async () => {
  const { recoloredFrame, recoloredCount, sweepRecolored } = await import("../src/served/recolor-cache.ts");
  const frame = { x: 0, y: 0, w: 8, h: 8 };
  // Node has no canvas, so each entry holds null; the count is what the cache keeps.
  const a = {} as CanvasImageSource,
    b = {} as CanvasImageSource; // opaque keys
  recoloredFrame(a, frame, "gold", "", 0);
  recoloredFrame(b, frame, "gold", "", 0);
  assert.equal(recoloredCount(), 2);
  recoloredFrame(a, frame, "gold", "", 20000);
  sweepRecolored(31000);
  assert.equal(recoloredCount(), 1, "b was idle 31 s");
  sweepRecolored(55000);
  assert.equal(recoloredCount(), 0, "a was idle 35 s");
  recoloredFrame(b, frame, "gold", "", 60000);
  assert.equal(recoloredCount(), 1, "b came back and is cached again");
  sweepRecolored(60000);
  recoloredFrame(a, frame, "gold", "", 1000); // the computer's clock was set back
  sweepRecolored(2000);
  sweepRecolored(33000);
  assert.equal(recoloredCount(), 0, "sweeps go on after the clock steps back");
});

test("cosmetic ids: the overlay drawings (src/served/cosmetics.ts) match the server lists", async () => {
  const server = await import("../server/cosmetics.ts");
  const client = await import("../src/served/cosmetics.ts");
  for (const kind of server.COSMETIC_KINDS) {
    const ids = server.COSMETICS[kind].map((x) => x.id);
    assert.deepEqual(client.COSMETIC_IDS[kind], ids, kind);
  }
  const taunts = server.COSMETICS.taunt.map((x) => x.id);
  const titles = server.COSMETICS.title.map((x) => x.label);
  assert.deepEqual(Object.keys(client.TAUNTS), taunts);
  assert.deepEqual(Object.values(client.TITLES), titles);
});
