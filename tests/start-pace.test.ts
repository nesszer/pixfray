// What the 3D arena on /start does on a slower machine: a smaller picture first, stills when that can't help.
import test from "node:test";
import assert from "node:assert/strict";
import { nextQuality, QUALITY } from "../src/start-pace.ts";

const run = (ms: number, count = 40) => Array.from({ length: count }, () => ms);
const last = QUALITY.length - 1;

test("nextQuality keeps a smooth picture, shrinks a slow one, and gives up only when nothing helps", () => {
  assert.equal(nextQuality([], 0), 0, "nothing measured yet");
  for (const ms of [7, 16.7, 22]) assert.equal(nextQuality(run(ms), 0), 0, ms + " ms is smooth");
  assert.equal(nextQuality(run(33), 0), 1, "one step down");
  assert.equal(nextQuality(run(70), 0), 2, "far off: two steps");
  assert.equal(nextQuality(run(70), last - 1), last, "never past the last step");
  assert.equal(nextQuality(run(70), last), last, "14 frames a second at the smallest size still plays");
  assert.equal(nextQuality(run(120), last), "still");
  assert.equal(nextQuality(run(250, 8), 0), "still", "hopeless at any size");
});

test("nextQuality ignores a few long frames in a smooth run", () => {
  assert.equal(nextQuality([...run(16), ...run(900, 5)], 0), 0);
});

test("a steady machine settles: from any speed the steps end in at most four rounds", () => {
  for (let ms = 5; ms < 400; ms += 5) {
    let quality = 0,
      rounds = 0;
    for (;;) {
      const next = nextQuality(run(ms), quality);
      if (next === "still" || next === quality) break;
      assert.ok(next > quality, "it only goes down");
      quality = next;
      assert.ok(++rounds <= 4, ms + " ms keeps changing");
    }
  }
});
