import assert from "node:assert/strict";
import test from "node:test";
import { FIGHTER_SPACE, blocked, openSpot, separate, stageFit, stillWalking } from "../src/served/crowd.ts";
import type { Pacer, Spaced, Walker } from "../src/served/crowd.ts";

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

// The overlay's frame, cut to what spacing needs: each walker turns when blocked() (at most every 1.5 s) and walks,
// turning at the walls, then separate() runs with the draw loop's options. Returns each fighter's longest stretch, in
// seconds, of standing still while it should be walking (moved under 2 px in a whole second).
type Sim = Walker & Spaced & { speed: number; ko: boolean; turnedAt: number };
function longestStall(size: number, list: Sim[], secs = 20, fps = 30) {
  const dt = 1 / fps,
    band = 20,
    left = size / 2,
    right = 1920 - size / 2;
  const stall = list.map(() => 0),
    worst = list.map(() => 0);
  let marks = list.map((p) => p.x);
  for (let f = 1; f <= secs * fps; f++) {
    const clock = f * dt * 1000;
    for (const p of list) {
      if (p.ko) continue;
      if (clock - p.turnedAt > 1500 && blocked(p, list, size, band)) {
        p.direction = -p.direction;
        p.turnedAt = clock;
      }
      p.x += p.speed * p.direction * dt;
      if (p.x < left) [p.x, p.direction] = [left, 1];
      if (p.x > right) [p.x, p.direction] = [right, -1];
    }
    for (const p of list) p.fixed = p.ko;
    separate(list, { minGap: size * FIGHTER_SPACE, band, step: Math.min(1, dt * 6), left, right });
    if (f % fps) continue;
    list.forEach((p, i) => {
      stall[i] = !p.ko && Math.abs(p.x - (marks[i] ?? 0)) < 2 ? (stall[i] ?? 0) + 1 : 0;
      worst[i] = Math.max(worst[i] ?? 0, stall[i] ?? 0);
    });
    marks = list.map((p) => p.x);
  }
  return worst;
}
const sim = (x: number, direction: number, labelWidth: number, ko = false): Sim => ({
  x,
  lane: 10,
  direction,
  labelWidth,
  speed: 20,
  ko,
  fixed: ko,
  turnedAt: -1e9,
});

test("blocked + separate: a walker never stands pinned against a neighbour, walking in place", () => {
  const cases: [string, number, Sim[]][] = [
    ["walker into a knocked-out body, size 60", 60, [sim(900, 0, 80, true), sim(700, 1, 80)]],
    ["head-on at size 96, 45 px nameplates", 96, [sim(800, 1, 45), sim(1000, -1, 45)]],
    ["head-on at size 60, 25 px nameplates", 60, [sim(800, 1, 25), sim(1000, -1, 25)]],
    ["head-on at size 60, 60 px nameplates", 60, [sim(800, 1, 60), sim(1000, -1, 60)]],
  ];
  for (const [name, size, list] of cases) {
    const worst = longestStall(size, list);
    // a turn waits at most 1.5 s after the last one, so a walker may stand for one sampled second, never longer
    for (const [i, s] of worst.entries()) if (!list[i]?.ko) assert.ok(s <= 1, `${name}: stood still ${s} s`);
  }
});

test("blocked: turns for a same-band neighbour ahead, knocked out or not, within nameplates or floor space", () => {
  const me = { x: 500, lane: 10, direction: 1, labelWidth: 20 };
  assert.ok(blocked(me, [me, { x: 550, lane: 12, direction: -1, labelWidth: 20 }], 60, 20), "57 px of floor space");
  assert.ok(!blocked(me, [{ x: 450, lane: 10, direction: 1, labelWidth: 20 }], 60, 20), "behind it");
  assert.ok(!blocked(me, [{ x: 520, lane: 30, direction: 1, labelWidth: 20 }], 60, 20), "another lane band");
  assert.ok(blocked(me, [{ x: 600, lane: 10, direction: 1, labelWidth: 200 }], 60, 20), "a wide nameplate");
  assert.ok(!blocked(me, [{ x: 600, lane: 10, direction: 1, labelWidth: 20 }], 60, 20), "far enough");
});

// A stage full at its cap: stageFit(1920, 60) = 42 fighters spread evenly, spawned like spawn() (lanes 0-28, speeds
// 14-34, nameplates 40-120 px) from a seeded random, run through the draw loop's frame for 30 s at 30 fps: blocked()
// turns, walk, walls, separate(), then stillWalking() decides what draws. A walker counts as held on a frame when its x
// stayed within 2 px over the last 0.5 s. Returns, in frames, the longest held stretch and the held frames drawn with
// the walk cycle under `walks` (the draw loop's rule by default).
type Packed = Walker & Spaced & Pacer & { turnedAt: number };
function fullStage(seed: number, walks = (p: Packed, step: number, dt: number) => stillWalking(p, step, dt)) {
  const size = 60,
    n = stageFit(1920, size),
    fps = 30,
    dt = 1 / fps,
    band = 20,
    left = size / 2,
    right = 1920 - size / 2,
    window = fps / 2;
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const list: Packed[] = Array.from({ length: n }, (_, i) => ({
    x: left + ((i + 0.5) / n) * (right - left),
    lane: rand() * 28,
    direction: rand() < 0.5 ? -1 : 1,
    labelWidth: 40 + rand() * 80,
    speed: 14 + rand() * 20,
    turnedAt: -1e9,
    fixed: false,
  }));
  const seen = list.map(() => [] as number[]),
    run = list.map(() => 0);
  let held = 0,
    walkingHeld = 0;
  for (let f = 1; f <= 30 * fps; f++) {
    const clock = f * dt * 1000,
      from = list.map((p) => p.x);
    for (const p of list) {
      if (clock - p.turnedAt > 1500 && blocked(p, list, size, band)) {
        p.direction = -p.direction;
        p.turnedAt = clock;
      }
      p.x += p.speed * p.direction * dt;
      if (p.x < left) [p.x, p.direction] = [left, 1];
      if (p.x > right) [p.x, p.direction] = [right, -1];
    }
    separate(list, { minGap: size * FIGHTER_SPACE, band, step: Math.min(1, dt * 6), left, right });
    list.forEach((p, i) => {
      const walking = walks(p, p.x - (from[i] ?? 0), dt),
        xs = seen[i] ?? [];
      xs.push(p.x);
      if (xs.length > window) xs.shift();
      const still = xs.length === window && Math.max(...xs) - Math.min(...xs) < 2;
      run[i] = still ? (run[i] ?? 0) + 1 : 0;
      held = Math.max(held, run[i] ?? 0);
      if (still && walking) walkingHeld++;
    });
  }
  return { held, walkingHeld };
}

test("full stage at the cap: a walker the crowd holds in place draws standing, never walking on the spot", () => {
  let held = 0;
  for (const seed of [1, 2, 3, 4, 5]) {
    const run = fullStage(seed);
    held = Math.max(held, run.held);
    assert.equal(run.walkingHeld, 0, `seed ${seed}: ${run.walkingHeld} held frames drew the walk cycle`);
  }
  // the case is real: moveFighter's own answer (always walking for a free walker) plays the walk cycle while held
  assert.ok(held > 0, "the packed stage holds someone in place");
  assert.ok(fullStage(4, () => true).walkingHeld > 0, "the old rule walks on the spot");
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

// Known limit (todo, reported to the owner): at the cap the stage has no slack (42 x 45 px > the 1860 px between the
// walls), so a walker boxed in on both sides can stand for seconds (up to 6.1 s on these seeds, 25 s on the
// review's repro). Bound: the 1.5 s turn cooldown plus the 0.5 s held
// window, 2 s.
test(
  "full stage at the cap: nobody is held in place over 2 s",
  { todo: "boxed-in walkers still stand for seconds" },
  () => {
    const held = [1, 2, 3, 4, 5].map((seed) => fullStage(seed).held / 30);
    assert.ok(Math.max(...held) <= 2, `held in place up to ${held.map((s) => s.toFixed(1)).join(", ")} s by seed`);
  },
);
