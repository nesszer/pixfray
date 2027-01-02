// How pets and worn things move with their fighter (src/served/pet-motion.ts): carried by the body, stepping with its
// walk, hopping off in a knockout and walking to a new place instead of jumping there.
import test from "node:test";
import assert from "node:assert/strict";
import {
  accessorySwing,
  blowReaction,
  carry,
  resetPetMotion,
  stepHopPx,
  stepPeriodMs,
  updatePetMotion,
} from "../src/served/pet-motion.ts";
import type { PetMotionInput } from "../src/served/pet-motion.ts";
import { petSpotLayout } from "../src/served/pet-spots.ts";
import { drawPet } from "../src/served/pets.ts";
import { drawAccessory } from "../src/served/cosmetics.ts";

const S = 60,
  WIDTH = 1000,
  GROUND = 500,
  HEAD_TOP = GROUND - 60;
const near = (actual: number, expected: number, tol: number, what: string) =>
  assert.ok(Math.abs(actual - expected) <= tol, what + ": " + actual + " is not " + expected + " within " + tol);
function must<T>(value: T | null | undefined, message?: string): T {
  assert.ok(value !== undefined && value !== null, message ?? "expected a value");
  return value;
}

type Scene = Partial<PetMotionInput> & { spots?: string[]; topY?: number };
/** One frame of a fighter with a pet on each of `spots`. */
function frame(key: object, over: Scene = {}) {
  const { spots = ["behind"], topY = HEAD_TOP, ...more } = over;
  const x = more.x ?? 500,
    direction = more.direction ?? 1;
  const layout = petSpotLayout(spots.length, {
    x,
    y: GROUND,
    direction,
    size: S,
    width: WIDTH,
    spots,
    head: { cx: more.feetX ?? x, w: 20, neckY: topY + 20 },
    topClearY: topY,
  });
  const out = updatePetMotion({
    key,
    layout,
    petIds: ["fox", "owl", "cat"].slice(0, spots.length),
    x,
    groundY: GROUND,
    jumpY: 0,
    feetX: x,
    feetY: GROUND,
    theta: 0,
    direction,
    size: S,
    width: WIDTH,
    topClearY: topY,
    clock: 1000,
    ac: 1000,
    phase: 0,
    moving: false,
    stepMs: 240,
    anim: null,
    ko: false,
    koStart: 0,
    still: false,
    ...more,
  });
  const pets = [...out.back, ...out.front].map((p) => ({ ...p })).sort((a, b) => a.slot - b.slot); // copies: the module reuses its records
  return { pets, lift: out.overheadLift, first: must(pets[0]) };
}
/** Runs frames every `ms` from `from` (not included) to `to`; returns the last. */
function run(key: object, from: number, to: number, over: Scene, ms = 1000 / 60) {
  let last = frame(key, { ...over, clock: from + ms, ac: from + ms });
  for (let t = from + ms * 2; t < to; t += ms) last = frame(key, { ...over, clock: t, ac: t });
  return to > from + ms ? frame(key, { ...over, clock: to, ac: to }) : last;
}

test("carry turns a point around the feet as the canvas does, on whole pixels", () => {
  const feet = { x: 100, y: 200 };
  assert.deepEqual(carry({ x: 100, y: 100 }, feet, 0), { x: 100, y: 100 });
  assert.deepEqual(carry({ x: 100, y: 100 }, feet, Math.PI / 2), { x: 200, y: 200 });
  assert.deepEqual(carry({ x: 100, y: 100 }, feet, -Math.PI / 2), { x: 0, y: 200 });
  for (const theta of [-0.24, 0.16, 1.2]) {
    const p = carry({ x: 110, y: 130 }, feet, theta);
    near(p.x, 100 + 10 * Math.cos(theta) + 70 * Math.sin(theta), 0.5, "x");
    near(p.y, 200 + 10 * Math.sin(theta) - 70 * Math.cos(theta), 0.5, "y");
    assert.ok(Number.isInteger(p.x) && Number.isInteger(p.y));
  }
  assert.equal(Object.is(carry(feet, feet, 0).y - 200, -0), false);
});

test("riding pets lean and fall with the body, both ways, with no sideways lag", () => {
  for (const direction of [1, -1]) {
    for (const spot of ["head", "shoulder", "above"]) {
      const key = {};
      const rest = frame(key, { spots: [spot], direction }).first;
      for (const theta of [0.24, -0.2]) {
        const at = frame(key, { spots: [spot], direction, theta, clock: 1016, ac: 1016 }).first;
        const want = carry({ x: rest.x, y: rest.baseY }, { x: 500, y: GROUND }, theta);
        near(at.x, want.x, 2, spot + " x at " + theta);
        near(at.baseY, want.y, 2, spot + " y at " + theta);
      }
      const moved = frame(key, { spots: [spot], direction, x: 509, clock: 1032, ac: 1032 }).first;
      near(moved.x - rest.x, 9, 1, spot + " moves with the body at once");
    }
  }
});

test("a riding pet follows a nod with a short, small delay", () => {
  const key = {};
  const rest = frame(key, { spots: ["head"] }).first;
  const dip = frame(key, { spots: ["head"], topY: HEAD_TOP + 8, clock: 1016, ac: 1016 }).first;
  near(dip.baseY, rest.baseY + 8, 2, "never more than 2 px behind at 60 px");
  near(run(key, 1016, 1400, { spots: ["head"], topY: HEAD_TOP + 8 }).first.baseY, rest.baseY + 8, 1, "settles");
});

test("in a knockout a riding pet is carried, hops off and lands beside the fighter", () => {
  const key = {};
  const rest = frame(key, { spots: ["head"] });
  assert.ok(rest.lift > 0);
  const ko = { spots: ["head"], ko: true, koStart: 1000 };
  const early = run(key, 1000, 1060, ko);
  near(early.first.x, rest.first.x, 2, "still carried");
  assert.equal(early.first.grounded, false);
  const mid = run(key, 1060, 1230, ko);
  assert.equal(mid.first.grounded, false);
  assert.ok(mid.first.x > 505 && mid.first.x < 500 + 0.62 * S, "on its way");
  const landed = run(key, 1230, 1600, ko);
  near(landed.first.x, 500 + 0.62 * S, 1, "beside the fighter");
  assert.equal(landed.first.baseY, GROUND);
  assert.equal(landed.first.grounded, true);
  assert.equal(landed.first.facing, -1, "looks at the fighter");
  near(landed.lift, 0, 1, "the health bar came down");
  const up = run(key, 1600, 2200, { spots: ["head"] });
  near(up.first.x, rest.first.x, 1, "back on the head");
  near(up.first.baseY, rest.first.baseY, 1, "at its height");
  assert.equal(up.first.grounded, false);
});

test("two riders land apart, clear of the pet in front, and inside the stage", () => {
  const spots = ["head", "shoulder", "front"];
  const key = {};
  frame(key, { spots });
  const xs = run(key, 1000, 1700, { spots, ko: true, koStart: 1000 }).pets.map((p) => p.x);
  for (let i = 0; i < 3; i++)
    for (let j = i + 1; j < 3; j++) assert.ok(Math.abs(must(xs[i]) - must(xs[j])) >= 0.25 * S, xs.join(" "));
  const edge = {};
  frame(edge, { spots: ["head"], x: 970 });
  const at = run(edge, 1000, 1700, { spots: ["head"], x: 970, ko: true, koStart: 1000 }).first.x;
  assert.ok(at >= 0.25 * S && at <= WIDTH - 0.25 * S, "edge " + at);
});

test("beside a fallen fighter no two pets share a place, also at both edges", () => {
  for (const spots of [
    ["behind", "head"],
    ["behind", "far"],
    ["behind", "far", "head"],
    ["head", "shoulder", "above"],
    ["behind", "front", "shoulder"],
  ])
    for (const x of [35, 50, 500, 950, 965])
      for (const direction of [1, -1]) {
        const seen = frame({}, { spots, x, direction, ko: true, koStart: 900 });
        const xs = seen.pets.map((p) => p.x).sort((a, b) => a - b);
        const what = [spots, x, direction, xs].join(" ");
        xs.forEach((at, i) => {
          assert.ok(at >= 0.25 * S - 1 && at <= WIDTH - 0.25 * S + 1, "inside: " + what);
          if (i) assert.ok(at - must(xs[i - 1]) >= 0.28 * S - 1, "apart: " + what);
        });
      }
});

test("a pack walking at the edge stays inside the picture", () => {
  const key = {},
    scene = { spots: ["behind", "front"], x: 50, moving: true };
  frame(key, scene);
  for (const p of run(key, 1000, 1700, scene).pets) assert.ok(p.x >= 0.25 * S, "x " + p.x);
});

test("a fighter first seen knocked out has its pets on the floor already", () => {
  const seen = frame({}, { spots: ["head"], ko: true, koStart: 900, clock: 1000, ac: 1000 });
  assert.equal(seen.first.grounded, true);
  assert.equal(seen.first.baseY, GROUND);
  near(seen.lift, 0, 0, "no lift");
});

test("a lone pet behind rests exactly where it always has, at the edge too", () => {
  for (const [x, direction] of [
    [500, 1],
    [500, -1],
    [20, 1],
  ] as const) {
    near(frame({}, { x, direction }).first.x, x - direction * 0.55 * S, 0.5, "x " + x);
    assert.equal(frame({}, { x, direction }).first.baseY, GROUND);
  }
  const key = {};
  frame(key);
  const down = run(key, 1000, 1700, { ko: true, koStart: 1000 }).first;
  near(down.x, 500 - 1.1 * S, 1, "steps clear of the lying body");
  assert.equal(down.grounded, true);
  near(run(key, 1700, 2300, {}).first.x, 500 - 0.55 * S, 1, "and comes back");
});

test("the walk sets the step: period, whole pixels, and no lockstep", () => {
  assert.equal(stepPeriodMs({ walkSheet: true, walkFrames: 8, fps: 8 }), 240);
  assert.equal(stepPeriodMs({ walkSheet: false, walkFrames: 8, fps: 10 }), 400);
  near(stepPeriodMs({ walkSheet: false, walkFrames: 0, fps: 8 }), Math.PI * 140, 1e-9, "bob");
  assert.equal(stepHopPx(0, 0, 240, 0, 60, 1), 0);
  assert.equal(stepHopPx(120, 0, 240, 0, 60, 1), 11);
  assert.equal(stepHopPx(120, 0, 240, 0, 60, 0), 0, "standing");
  assert.notEqual(stepHopPx(120, 0, 240, 1, 60, 1), stepHopPx(120, 0, 240, 0, 60, 1));
  assert.notEqual(stepHopPx(120, 0, 240, 2, 60, 1), stepHopPx(120, 0, 240, 0, 60, 1));
});

test("a floor pet starts, trails and stops with the fighter, and hops when it jumps", () => {
  const key = {};
  const rest = frame(key).first;
  assert.ok(!rest.hop, "still at rest");
  const walking = run(key, 1000, 1700, { moving: true }).first;
  near(walking.x, rest.x - 0.08 * S, 1, "trails a little");
  const stopped = run(key, 1700, 2500, {}).first;
  assert.equal(stopped.x, rest.x);
  assert.ok(!stopped.hop, "stands again");
  near(run(key, 2500, 2900, { jumpY: -40 }).first.baseY, GROUND - 24, 1, "jumps along");
});

test("floor pets react to blows, one after the other, and not when still", () => {
  const hit = { kind: "hit", start: 0, until: 400 };
  assert.ok(blowReaction(hit, 200, 0, 1, S).dx < 0, "knocked back");
  assert.ok(blowReaction(hit, 200, 0, -1, S).dx > 0, "the other way");
  assert.deepEqual(blowReaction(hit, 50, 1, 1, S), { dx: 0, hop: 0 }, "the second pet waits");
  assert.deepEqual(blowReaction(hit, 400, 0, 1, S), { dx: 0, hop: 0 }, "over");
  assert.deepEqual(blowReaction(hit, 200, 0, 1, S, true), { dx: 0, hop: 0 }, "still");
  assert.deepEqual(blowReaction(null, 200, 0, 1, S), { dx: 0, hop: 0 });
  const swing = { kind: "attack", start: 0, until: 400 };
  const light = blowReaction(swing, 200, 0, 1, S).hop,
    heavy = blowReaction({ ...swing, heavy: true }, 200, 0, 1, S).hop;
  assert.ok(light > 0 && heavy > light);
});

test("on a turn a pet walks across in 260 ms, the same at 30 and 60 frames a second", () => {
  const mid: number[] = [];
  for (const ms of [1000 / 30, 1000 / 60]) {
    const key = {};
    const rest = frame(key).first;
    const turned = { direction: -1 };
    frame(key, { ...turned, clock: 1000.001, ac: 1000.001 });
    const half = run(key, 1000.001, 1130, turned, ms).first;
    mid.push(half.x);
    near(half.x, 500, 4, "halfway at half the time");
    assert.ok(half.baseY < GROUND, "in a small arc");
    assert.equal(half.layer, "back", "behind the fighter");
    const done = run(key, 1130, 1320, turned, ms).first;
    near(done.x, 500 + 0.55 * S, 1, "on the other side");
    near(done.x - 500, 500 - rest.x, 1, "mirrored");
  }
  near(must(mid[0]), must(mid[1]), 1, "frame rate");
});

test("a new place eases the health bar's lift too", () => {
  const key = {};
  frame(key, { spots: ["behind"] });
  frame(key, { spots: ["head"], clock: 1001, ac: 1001 });
  const half = run(key, 1001, 1130, { spots: ["head"] });
  const done = run(key, 1130, 1400, { spots: ["head"] });
  assert.ok(half.lift > 0 && half.lift < done.lift, half.lift + " of " + done.lift);
});

test("nothing slides in on a first look, a new pet, a long pause, a reset or when still", () => {
  const there = 500 + 0.55 * S;
  near(frame({}, { direction: -1 }).first.x, there, 0.5, "first look");
  const paused = {};
  frame(paused);
  near(frame(paused, { direction: -1, clock: 1600, ac: 1600 }).first.x, there, 0.5, "after a pause");
  const reset = {};
  frame(reset);
  resetPetMotion();
  near(frame(reset, { direction: -1, clock: 1016, ac: 1016 }).first.x, there, 0.5, "after a reset");
  const still = {};
  frame(still);
  near(frame(still, { direction: -1, clock: 1016, ac: 1016, still: true }).first.x, there, 0.5, "still");
  const swapped = {};
  frame(swapped);
  near(frame(swapped, { direction: -1, clock: 1016, ac: 1016, petIds: ["bear"] }).first.x, there, 0.5, "another pet");
});

test("a shoulder pet rides a heavy strike lunge with the body, both ways, and stays off the head line", () => {
  const ms = 1000 / 60;
  for (const direction of [1, -1]) {
    const key = {};
    const rest = frame(key, { spots: ["shoulder"], direction }).first;
    const anim = { kind: "attack", start: 1000, until: 1400, heavy: true };
    for (let t = 1000 + ms; t <= 1400; t += ms) {
      const p = Math.min(1, (t - 1000) / 400);
      const lean = Math.sin(Math.PI * p);
      const feetX = 500 + direction * 0.45 * S * lean;
      const theta = direction * 0.24 * lean;
      const at = frame(key, { spots: ["shoulder"], direction, feetX, theta, clock: t, ac: t, anim }).first;
      const want = carry({ x: feetX + (rest.x - 500), y: rest.baseY }, { x: feetX, y: GROUND }, theta);
      near(at.x, want.x, 2, "x at " + t + " facing " + direction);
      near(at.baseY, want.y, 2, "y at " + t + " facing " + direction);
      assert.ok(at.baseY >= HEAD_TOP - 2, "arcs above the head line at " + t);
    }
  }
});

test("a turn under way snaps at once on a reset or a new pet, and stays snapped", () => {
  const there = 500 + 0.55 * S;
  for (const how of ["reset", "pet"] as const) {
    const key = {};
    frame(key, { clock: 1000, ac: 1000 });
    frame(key, { direction: -1, clock: 1016, ac: 1016 });
    const mid = frame(key, { direction: -1, clock: 1040, ac: 1040 }).first;
    assert.ok(Math.abs(mid.x - there) > 5, how + " is caught mid-walk");
    const petIds = how === "pet" ? ["bear"] : ["fox"];
    if (how === "reset") resetPetMotion();
    near(frame(key, { direction: -1, clock: 1050, ac: 1050, petIds }).first.x, there, 0.5, how + " snaps");
    near(frame(key, { direction: -1, clock: 1066, ac: 1066, petIds }).first.x, there, 0.5, how + " stays at 1066");
    near(frame(key, { direction: -1, clock: 1082, ac: 1082, petIds }).first.x, there, 0.5, how + " stays at 1082");
  }
});

test("a new pet set drops the health bar's lift at once, even while it is moving", () => {
  const key = {};
  const up = frame(key, { spots: ["head"], clock: 1000, ac: 1000 });
  assert.ok(up.lift > 0);
  const moving = frame(key, { spots: ["behind"], clock: 1016, ac: 1016 });
  assert.ok(moving.lift > 0, "still easing down");
  const swapped = frame(key, { spots: ["behind"], petIds: ["bear"], clock: 1032, ac: 1032 });
  assert.equal(swapped.lift, 0, "snapped to the new place");
});

const swing = (id: string, over: Partial<Parameters<typeof accessorySwing>[1]> = {}) =>
  accessorySwing(id, {
    ac: 0,
    clock: 0,
    phase: 0,
    stepMs: 240,
    moving: false,
    anim: null,
    progress: 0,
    ko: false,
    ...over,
  });
test("capes, scarves and wings swing with steps and blows; other accessories don't", () => {
  assert.equal(swing("glasses", { moving: true }), undefined);
  near(must(swing("cape", { moving: true, ac: 120 })), 0.16, 1e-9, "a step");
  const attack = { anim: { kind: "attack" }, progress: 0.5 };
  near(must(swing("cape", attack)), 0.3, 1e-9, "strike");
  near(must(swing("cape", { ...attack, anim: { kind: "attack", heavy: true } })), 0.45, 1e-9, "heavy strike");
  near(must(swing("scarf", { ...attack, anim: { kind: "hit" } })), -0.25, 1e-9, "hit");
  assert.equal(swing("cape", { ko: true }), 0);
  assert.equal(swing("wings", { ko: true }), -0.4);
  assert.equal(swing("cape", { moving: true, ac: 120, still: true }), 0);
});

// A 2D context that records its calls: enough for the drawing code, which only calls methods and sets fields.
function recorder() {
  const calls: { name: string; args: unknown[] }[] = [];
  const fields = new Map<string | symbol, unknown>();
  const ctx = new Proxy(
    {},
    {
      get: (_t, name) =>
        fields.has(name)
          ? fields.get(name)
          : (...args: unknown[]) => {
              calls.push({ name: String(name), args });
              return { addColorStop() {} };
            },
      set: (_t, name, value) => {
        fields.set(name, value);
        return true;
      },
    },
  ) as unknown as CanvasRenderingContext2D; // reason: see above
  return { ctx, calls };
}
const lifted = (options: Parameters<typeof drawPet>[5]) => {
  const { ctx, calls } = recorder();
  drawPet(ctx, "pup", 500, 600, 50, options);
  return 600 - Number(must(calls.find((c) => c.name === "translate")).args[1]);
};

test("every pet the server sells has a drawing", async () => {
  // a computed import: this file is type-checked with DOM types, which the Worker's modules don't fit
  const load = (m: string) => import("../server/" + m + ".ts");
  const { PETS }: { PETS: { id: string }[] } = await load("pets");
  const drawn = (id: string) => {
    const { ctx, calls } = recorder();
    drawPet(ctx, id, 500, 600, 50);
    return calls.length;
  };
  assert.equal(drawn("no-such-pet"), 0);
  for (const { id } of PETS) assert.ok(drawn(id) > 0, id + " has no drawing in src/served/pets.ts");
});

test("drawPet and drawAccessory take the motion they are given and draw as before without it", () => {
  assert.equal(lifted({ moving: true, t: 55, hop: 7 }), 7);
  assert.equal(lifted({ moving: true, t: 55, lift: 12 }), 12);
  near(lifted({ moving: true, t: 55 }), Math.sin(0.5) * 9, 1e-6, "its own hop");
  const image = {} as unknown as CanvasImageSource; // reason: the head hint keeps its pixels unread
  const shape = (over: object) => {
    const { ctx, calls } = recorder();
    drawAccessory(ctx, "cape", image, { x: 0, y: 0, w: 64, h: 64 }, 0, 0, 64, 64, {
      headHint: { top: 0.1, left: 0.3, right: 0.7 },
      layer: "back",
      t: 0,
      moving: false,
      ...over,
    });
    return JSON.stringify(calls);
  };
  assert.ok(shape({}).length > 100);
  assert.equal(shape({ swing: 0 }), shape({}), "no swing at t 0 is the old rest pose");
  assert.notEqual(shape({ swing: 0.3 }), shape({}));
});
