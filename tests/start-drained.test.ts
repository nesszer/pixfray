// The home page waits for the graphics card without blocking (src/start-pace.ts drained), and never for good.
import test from "node:test";
import assert from "node:assert/strict";
import { drained } from "../src/start-pace.ts";

function card(busyReads: number) {
  const seen = { reads: 0, deleted: 0 };
  const gl = {
    SYNC_GPU_COMMANDS_COMPLETE: 1,
    SYNC_STATUS: 2,
    UNSIGNALED: 3,
    fenceSync: () => ({}),
    flush() {},
    getSyncParameter: () => (++seen.reads > busyReads ? 4 : 3),
    deleteSync: () => void seen.deleted++,
  };
  return { gl, seen };
}

test("drained returns once the card is done and frees its fence", async () => {
  const { gl, seen } = card(2);
  await drained(gl);
  assert.deepEqual(seen, { reads: 3, deleted: 1 });
});

test("drained gives up on a card that never answers", async () => {
  const { gl, seen } = card(Infinity);
  await drained(gl, 60);
  assert.equal(seen.deleted, 1);
});
