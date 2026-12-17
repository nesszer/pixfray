import assert from "node:assert/strict";
import test from "node:test";
import { FIGHTER_SPACE, openSpot, separate, stageFit } from "../src/served/crowd.ts";
import type { Spaced } from "../src/served/crowd.ts";

test("stageFit: fighters that fit side by side at this size, at least one", () => {
  assert.equal(FIGHTER_SPACE, 0.75);
  assert.equal(stageFit(1920, 60), 42);
  assert.equal(stageFit(1920, 96), 26);
  assert.equal(stageFit(400, 64), 8, "the arena browser test's cap=8 at size 64 still fits a 400 px window");
  assert.equal(stageFit(10, 60), 1);
  assert.equal(stageFit(1, 96), 1);
});

test("openSpot: an empty stage uses the random pick", () => {
  assert.equal(
    openSpot([], 30, 1890, () => 0),
    30,
  );
  assert.equal(
    openSpot([], 30, 1890, () => 0.5),
    960,
  );
});

test("openSpot: walks on at the most open spot, never off the stage", () => {
  const never = () => {
    throw new Error("rand is only for an empty stage");
  };
  assert.equal(openSpot([960], 30, 1890, never), 30, "one fighter in the middle: a wall (ties take the left)");
  assert.equal(openSpot([100], 30, 1890, never), 1890, "one fighter near the left: the far wall");
  assert.equal(openSpot([30, 1890], 30, 1890, never), 960, "fighters at both walls: the middle");
  assert.equal(openSpot([30, 600, 1890], 30, 1890, never), 1245, "the middle of the widest gap");
  for (const xs of [[-500], [5000], [-1, 3000], [30, 30, 30]]) {
    const x = openSpot(xs, 30, 1890, never);
    assert.ok(x >= 30 && x <= 1890, `${x} stays on stage for ${xs.join(",")}`);
  }
});

test("openSpot: 50 walk-ons into 1920 px end evenly spread", () => {
  const left = 30,
    right = 1890,
    xs: number[] = [];
  for (let i = 0; i < 50; i++) xs.push(openSpot(xs, left, right, () => 0.5));
  xs.sort((a, b) => a - b);
  let closest = Infinity;
  for (let i = 1; i < xs.length; i++) closest = Math.min(closest, (xs[i] ?? 0) - (xs[i - 1] ?? 0));
  assert.ok(closest >= (right - left) / 64 - 1e-9, `closest pair ${closest} px apart`);
});

const opts = { minGap: 45, band: 20, step: 0.1, left: 30, right: 1890 };
const fighter = (x: number, lane = 10, fixed = false): Spaced => ({ x, lane, fixed });

test("separate: two free fighters in one lane band drift apart, then stand minGap apart", () => {
  const a = fighter(500),
    b = fighter(510);
  separate([a, b], opts);
  assert.ok(b.x - a.x > 10, "farther apart after one frame");
  assert.ok(a.x < 500 && b.x > 510, "both share the push");
  assert.ok(Math.abs(a.x + b.x - 1010) < 1e-9, "around the same middle");
  for (let i = 0; i < 200; i++) separate([a, b], opts);
  assert.ok(Math.abs(b.x - a.x - opts.minGap) < 0.5, `${b.x - a.x} px apart after many frames`);
});

test("separate: same x parts in list order", () => {
  const a = fighter(800),
    b = fighter(800);
  separate([a, b], opts);
  assert.ok(a.x < b.x, "the first in the list goes left");
});

test("separate: a fixed fighter never moves and its free neighbour takes the whole push", () => {
  const duelist = fighter(700, 10, true),
    walker = fighter(690);
  separate([duelist, walker], { ...opts, step: 1 });
  assert.equal(duelist.x, 700);
  assert.equal(walker.x, 700 - opts.minGap);
  const both = [fighter(300, 10, true), fighter(305, 12, true)];
  separate(both, { ...opts, step: 1 });
  assert.deepEqual(
    both.map((f) => f.x),
    [300, 305],
    "two fixed fighters stay",
  );
});

test("separate: fighters in different lane bands pass each other untouched", () => {
  const front = fighter(500, 2),
    back = fighter(505, 25);
  separate([front, back], { ...opts, step: 1 });
  assert.equal(front.x, 500);
  assert.equal(back.x, 505);
});

test("separate: everyone stays on stage", () => {
  const list = [fighter(30), fighter(31), fighter(1889), fighter(1890)];
  for (let i = 0; i < 20; i++) separate(list, { ...opts, step: 1 });
  for (const f of list) assert.ok(f.x >= 30 && f.x <= 1890, `${f.x} on stage`);
  assert.ok((list[1]?.x ?? 0) - (list[0]?.x ?? 0) > 1, "wall pairs still part");
});

test("separate: a crowd of 100 for 1000 frames stays on stage and spreads out", () => {
  const list = Array.from({ length: 100 }, (_, i) => fighter(900 + (i % 10), (i * 7) % 28, i % 13 === 0));
  for (let i = 0; i < 1000; i++) separate(list, opts);
  for (const f of list) assert.ok(f.x >= 30 && f.x <= 1890 && Number.isFinite(f.x));
  const xs = list.map((f) => f.x);
  assert.ok(Math.max(...xs) - Math.min(...xs) > 500, "the clump spread out");
});
