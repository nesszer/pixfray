import assert from "node:assert/strict";
import test from "node:test";
import {
  FIGHTER_SPACE,
  STAGE_SPACE,
  TURN_EVERY,
  floorGap,
  keepOnStage,
  openSpot,
  ownFloor,
  roomGap,
  separate,
  stageFit,
  stillWalking,
  walkStep,
} from "../src/served/crowd.ts";
import type { Pacer, Spaced, Stroll, Walker } from "../src/served/crowd.ts";

test("stageFit: fighters that fit with room to stroll at this size, at least one", () => {
  assert.equal(STAGE_SPACE, 1.1);
  assert.equal(stageFit(1920, 60), 29);
  assert.equal(stageFit(1920, 96), 18);
  assert.equal(stageFit(1280, 64), 18, "the arena browser test's cap=8 at size 64 still fits its window");
  assert.equal(stageFit(10, 60), 1);
  assert.equal(stageFit(1, 96), 1);
});

test("floorGap, roomGap: wide on a quiet stage, down to the body's width on a full one", () => {
  assert.equal(roomGap(1920, 60, 2), 180);
  assert.equal(roomGap(1920, 60, 8), 120);
  assert.equal(roomGap(1920, 60, 29), 60 * FIGHTER_SPACE);
  assert.equal(floorGap(1920, 60, 2), 72);
  assert.equal(floorGap(1920, 60, 29), 60 * FIGHTER_SPACE);
  for (let n = 1; n <= 100; n++) assert.ok(floorGap(1920, 60, n) <= roomGap(1920, 60, n), n + " fighters");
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

const opts = { minGap: 45, step: 0.1, left: 30, right: 1890 };
const fighter = (x: number, fixed = false): Spaced => ({ x, fixed });

test("separate: a pile at a wall comes apart, though the wall takes back half of each push", () => {
  const pile = [0, 0, 0].map(() => ({ x: opts.left, fixed: false }));
  for (let i = 0; i < 300; i++) separate(pile, opts);
  const xs = pile.map((p) => p.x).sort((a, b) => a - b);
  for (const [i, x] of xs.entries()) assert.ok(i === 0 || x - (xs[i - 1] ?? x) > opts.minGap - 1, xs.join(" "));
});

test("separate: two free fighters drift apart, then stand minGap apart", () => {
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
  const duelist = fighter(700, true),
    walker = fighter(690);
  separate([duelist, walker], { ...opts, step: 1 });
  assert.equal(duelist.x, 700);
  assert.equal(walker.x, 700 - opts.minGap);
  const both = [fighter(300, true), fighter(305, true)];
  separate(both, { ...opts, step: 1 });
  assert.deepEqual(
    both.map((f) => f.x),
    [300, 305],
    "two fixed fighters stay",
  );
});

test("separate: everyone stays on stage", () => {
  const list = [fighter(30), fighter(31), fighter(1889), fighter(1890)];
  for (let i = 0; i < 20; i++) separate(list, { ...opts, step: 1 });
  for (const f of list) assert.ok(f.x >= 30 && f.x <= 1890, `${f.x} on stage`);
  assert.ok((list[1]?.x ?? 0) - (list[0]?.x ?? 0) > 1, "wall pairs still part");
});

test("separate: a crowd of 100 for 1000 frames stays on stage and spreads out", () => {
  const list = Array.from({ length: 100 }, (_, i) => fighter(900 + (i % 10), i % 13 === 0));
  for (let i = 0; i < 1000; i++) separate(list, opts);
  for (const f of list) assert.ok(f.x >= 30 && f.x <= 1890 && Number.isFinite(f.x));
  const xs = list.map((f) => f.x);
  assert.ok(Math.max(...xs) - Math.min(...xs) > 500, "the clump spread out");
});

const stroll: Stroll = { gap: 100, left: 30, right: 1890, rand: () => 0.5 };
const at = (x: number, more: Partial<Walker> = {}): Walker => ({ x, direction: 1, speed: 20, ...more });

test("ownFloor: up to the gap short of the neighbours, the walls and the duels", () => {
  const me = at(500);
  assert.deepEqual(ownFloor(me, [me], stroll), { lo: 30, hi: 1890 });
  assert.deepEqual(ownFloor(me, [at(200), me, at(900), at(1200)], stroll), { lo: 300, hi: 800 });
  assert.deepEqual(ownFloor(me, [me], { ...stroll, zones: [{ lo: 700, hi: 1000 }] }), { lo: 30, hi: 700 });
  assert.deepEqual(ownFloor(me, [me], { ...stroll, zones: [{ lo: 100, hi: 400 }] }), { lo: 400, hi: 1890 });
});

test("walkStep: walks to its own spot, rests there, then goes on", () => {
  const p = at(900);
  let clock = 0,
    spot = 0.5;
  const step = () => walkStep(p, [p], (clock += 100), 0.1, { ...stroll, rand: () => spot });
  while (step()) assert.equal(p.direction, 1);
  assert.ok(Math.abs(p.x - 960) < 2, "the middle of its floor: " + p.x);
  const arrived = clock;
  spot = 0.9;
  while (!step() && clock < 10_000);
  assert.ok(clock - arrived >= 700 && clock - arrived <= 3400, "rested " + (clock - arrived) + " ms");
});

test("walkStep: boxed in beside a duel, it never heads into the duel", () => {
  const p = { ...at(600), direction: 1 };
  const zones = [{ lo: 450, hi: 600 }];
  walkStep(p, [at(425), p, at(700)], 10_000, 0.1, { ...stroll, gap: 180, zones });
  assert.equal(p.x, 600);
  assert.equal(p.direction, 1, "still faces away from the duel");
});

test("walkStep: never falls in behind a neighbour, whichever way that one walks", () => {
  for (const direction of [-1, 1]) {
    const p = at(500, { goal: 900 }),
      ahead = at(560, { direction });
    walkStep(p, [p, ahead], 5000, 1 / 30, stroll);
    assert.equal(p.direction, -1, "turns away from one 60 px ahead facing " + direction);
    assert.ok(p.x < 500);
  }
});

test("walkStep: stands out the turn cooldown instead of flipping back", () => {
  const p = at(500, { goal: 300, turnedAt: 1000 });
  assert.equal(walkStep(p, [p], 1000 + TURN_EVERY - 1, 1 / 30, stroll), false);
  assert.deepEqual([p.x, p.direction], [500, 1]);
  assert.equal(walkStep(p, [p], 1000 + TURN_EVERY, 1 / 30, stroll), true);
  assert.equal(p.direction, -1);
});

test("stillWalking: walks at its speed, stands when pushed back to where it was, follows a real push", () => {
  const p: Pacer = { speed: 20 };
  for (let i = 0; i < 30; i++) stillWalking(p, 20 / 30, 1 / 30);
  assert.ok(stillWalking(p, 20 / 30, 1 / 30), "walking freely");
  for (let i = 0; i < 15; i++) stillWalking(p, 0, 1 / 30);
  assert.ok(!stillWalking(p, 0, 1 / 30), "held in place for half a second: standing");
  assert.equal(stillWalking({ speed: 20 }, 0, 0), false, "a zero-length first frame keeps it standing");
  const q: Pacer = { speed: 20 };
  for (let i = 0; i < 30; i++) stillWalking(q, i % 2 ? 1 : -1, 1 / 30);
  assert.ok(!stillWalking(q, 1, 1 / 30), "rocking 1 px a frame on the spot reads as standing");
  assert.ok(!stillWalking(q, -1, 1 / 30), "both ways");
});

// A stage run through the draw loop's frame at 30 fps: every free fighter takes moveFighter's step (walkStep,
// keepOnStage), then separate() and stillWalking() decide what draws; fixed fighters (knocked out, held) stand and
// still push. `tick` lets fighters join and leave.
type Sim = Walker & Spaced & Pacer;
const seeded = (seed: number) => () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const spawnAt = (x: number, rand: () => number): Sim => ({
  x,
  direction: rand() < 0.5 ? -1 : 1,
  speed: 14 + rand() * 20,
  fixed: false,
});
const joining = (list: Sim[], left: number, right: number, rand: () => number) =>
  spawnAt(
    openSpot(
      list.map((p) => p.x),
      left,
      right,
      rand,
    ),
    rand,
  );
type Run = {
  seed: number;
  count: number;
  size?: number;
  width?: number;
  secs?: number;
  setup?: (list: Sim[]) => void;
  tick?: (clock: number, list: Sim[], join: () => void, rand: () => number) => void;
};
function runStage({ seed, count, size = 60, width = 1920, secs = 120, setup, tick }: Run) {
  const dt = 1 / 30,
    left = size / 2,
    right = width - size / 2,
    rand = seeded(seed),
    list: Sim[] = [];
  const join = () => void list.push(joining(list, left, right, rand));
  while (list.length < count) join();
  setup?.(list);
  const seen = new Map<Sim, number[]>(),
    roamed = new Map<Sim, { lo: number; hi: number }>();
  const out = { walkedOnTheSpot: 0, offStage: 0, passed: 0, sameWay: 0, walked: 0, trains: 0, pairs: 0 };
  const gaps: number[] = [];
  let walkingFrames = 0;
  for (let f = 1; f <= secs * 30; f++) {
    const clock = f * dt * 1000;
    tick?.(clock, list, join, rand);
    const from = new Map(list.map((p) => [p, p.x]));
    const order = [...list].sort((a, b) => a.x - b.x);
    const walks = new Map<Sim, boolean>();
    const room = { gap: roomGap(width, size, list.length), left, right, rand };
    for (const p of list) {
      walks.set(p, !p.fixed && walkStep(p, list, clock, dt, room));
      if (!p.fixed) keepOnStage(p, left, right);
    }
    separate(list, { minGap: floorGap(width, size, list.length), step: Math.min(1, dt * 6), left, right });
    for (const p of list) {
      if (p.x < left || p.x > right) out.offStage++;
      if (stillWalking(p, p.x - (from.get(p) ?? p.x), dt) === false) walks.set(p, false);
      const xs = seen.get(p) ?? [];
      seen.set(p, xs);
      xs.push(p.x);
      if (xs.length > 15) xs.shift();
      if (walks.get(p) && xs.length === 15 && Math.max(...xs) - Math.min(...xs) < 2) out.walkedOnTheSpot++;
      const r = roamed.get(p) ?? { lo: p.x, hi: p.x };
      roamed.set(p, { lo: Math.min(r.lo, p.x), hi: Math.max(r.hi, p.x) });
    }
    for (let i = 1; i < order.length; i++) {
      const a = order[i - 1],
        b = order[i];
      if (!a || !b) continue;
      if (b.x < a.x) out.passed++;
      if (clock < 30_000) continue; // the walk-on spread wears off first
      gaps.push(b.x - a.x);
      out.pairs++;
      if (b.x - a.x < 100 && walks.get(a) && walks.get(b) && a.direction === b.direction) out.trains++;
    }
    const walkers = list.filter((p) => walks.get(p));
    out.walked += walkers.length / Math.max(1, list.length);
    if (walkers.length > 1) {
      walkingFrames++;
      out.sameWay += Math.abs(walkers.reduce((sum, p) => sum + p.direction, 0)) / walkers.length;
    }
  }
  gaps.sort((a, b) => a - b);
  return {
    ...out,
    sameWay: out.sameWay / Math.max(1, walkingFrames),
    walked: out.walked / (secs * 30),
    trains: out.trains / Math.max(1, out.pairs),
    gap: gaps[Math.floor(gaps.length / 2)] ?? 0,
    roamed: list
      .filter((p) => !p.fixed)
      .map((p) => {
        const r = roamed.get(p);
        return r ? r.hi - r.lo : 0;
      }),
  };
}
const SEEDS = [1, 2, 3, 4, 5];
// The same seed and count give the same run, so the two tests below share it.
const openRuns = new Map<string, ReturnType<typeof runStage>>();
const openRun = (seed: number, count: number) => {
  const key = seed + " " + count;
  const run = openRuns.get(key) ?? runStage({ seed, count });
  openRuns.set(key, run);
  return run;
};
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

// Before walkers had spots of their own they followed a neighbour going their way: 8 fighters spent 92% of the time
// all going one way, 72% of neighbours marched in a train, and the median gap was 57 px of the 240 there was.
test("nobody herds: each fighter goes its own way with room around it", () => {
  for (const [count, gap] of [
    [8, 180],
    [16, 90],
    [29, 50],
  ] as const) {
    const runs = SEEDS.map((seed) => openRun(seed, count));
    const say = (what: string, n: number) => count + " fighters: " + what + " " + n.toFixed(2);
    const sameWay = mean(runs.map((r) => r.sameWay)),
      trains = mean(runs.map((r) => r.trains)),
      median = mean(runs.map((r) => r.gap));
    assert.ok(sameWay < 0.65, say("one-way share", sameWay));
    assert.ok(trains < 0.08, say("neighbours marching together", trains));
    assert.ok(median >= gap, say("median gap", median));
  }
});

const clean = (r: ReturnType<typeof runStage>, name: string) => {
  assert.equal(r.offStage, 0, name + ": off the stage");
  assert.equal(r.passed, 0, name + ": walked or was pushed through a neighbour");
  assert.equal(r.walkedOnTheSpot, 0, name + ": drew the walk cycle standing still");
};

test("a quiet stage stays lively, and on a full one everybody still gets about", () => {
  for (const seed of SEEDS) {
    const quiet = openRun(seed, 8),
      full = openRun(seed, stageFit(1920, 60));
    clean(quiet, "quiet, seed " + seed);
    clean(full, "full, seed " + seed);
    assert.ok(quiet.walked > 0.4, "walking " + quiet.walked.toFixed(2) + " of the time");
    assert.ok(Math.min(...full.roamed) > 10, "the stillest roamed " + Math.min(...full.roamed).toFixed(0) + " px");
  }
});

test("full stage with knocked-out and held fighters: nobody goes through one", () => {
  for (const seed of SEEDS)
    clean(
      runStage({
        seed,
        count: stageFit(1920, 60),
        setup: (list) => [5, 6, 20, 21, 27].forEach((i) => (list[i]!.fixed = true)), // !: 29 on stage
      }),
      "seed " + seed,
    );
});

test("fighters joining up to the cap and leaving at it: everyone on stage, nobody walks on the spot", () => {
  for (const seed of SEEDS) {
    let next = 0;
    const r = runStage({
      seed,
      count: 0,
      tick: (clock, list, join, rand) => {
        if (clock < next) return;
        if (list.length < stageFit(1920, 60)) join();
        else list.splice(Math.floor(rand() * list.length), 1);
        next = clock + (list.length < stageFit(1920, 60) ? 500 : 3000);
      },
    });
    clean(r, "seed " + seed);
  }
});

test("small stages at their caps", () => {
  for (const [width, size] of [
    [400, 64],
    [640, 60],
    [215, 60],
  ] as const)
    for (const seed of SEEDS)
      clean(runStage({ seed, count: stageFit(width, size), width, size }), width + " px, seed " + seed);
});
