// Procedural motion for single-frame sprites (src/served/overlay-motion.ts): breath, walk, strike, hit and afterimages.
import test from "node:test";
import assert from "node:assert/strict";
import {
  FLASH_FILTER,
  ghostTrail,
  showWalk,
  singlePose,
  walkIndex,
  walkSheetFits,
} from "../src/served/overlay-motion.ts";
import type { PoseInput } from "../src/served/overlay-motion.ts";

const base: PoseInput = { t: 0, phase: 0, moving: false, anim: null, progress: 0, direction: 1, s: 128, ko: false };
const pose = (over: Partial<PoseInput>) => singlePose({ ...base, ...over });
const degrees = (rad: number) => (rad * 180) / Math.PI;
const attack = (progress: number, direction = 1, heavy = false) =>
  pose({ anim: { kind: "attack", heavy }, progress, direction });
const hit = (progress: number, direction = 1, heavy = false) =>
  pose({ anim: { kind: "hit", heavy }, progress, direction });

test("the same input gives the same pose", () => {
  for (const over of [{ t: 1234 }, { moving: true, t: 777 }, { anim: { kind: "attack", heavy: true }, progress: 0.2 }])
    assert.deepEqual(pose(over), pose(over));
});

test("offsets stay on whole pixels", () => {
  for (let t = 0; t < 4000; t += 37)
    for (const moving of [true, false]) {
      const p = pose({ t, moving, phase: 311 });
      assert.ok(Number.isInteger(p.dx) && Number.isInteger(p.dy), `t=${t} moving=${moving}`);
    }
});

test("a standing fighter breathes by at most 2 px at 128 px", () => {
  const heights = new Set<number>();
  let low = Infinity,
    high = -Infinity;
  for (let t = 0; t <= 1800; t += 20) {
    const p = pose({ t });
    assert.equal(p.dy, 0);
    assert.equal(p.tilt, 0);
    const h = Math.round(128 * p.scaleY);
    heights.add(h);
    low = Math.min(low, p.scaleY);
    high = Math.max(high, p.scaleY);
  }
  assert.ok(high > 1 && low < 1, "scaleY rises and falls over one breath");
  assert.ok(heights.size > 1, "the drawn height changes");
  for (const h of heights) assert.ok(Math.abs(h - 128) <= 2, `height ${h}`);
});

test("a walking fighter bobs up with the old amplitude and squashes", () => {
  let top = 0;
  for (let t = 0; t < 2000; t += 5) {
    const p = pose({ t, moving: true });
    assert.ok(p.dy <= 0);
    top = Math.min(top, p.dy);
    assert.ok(Math.abs(p.scaleX * p.scaleY - 1) < 1e-9, "squash keeps the area");
  }
  assert.equal(top, -Math.round(128 * 0.06));
  assert.equal(pose({ t: 70 * (Math.PI / 2), moving: true }).scaleY, 1.04);
});

test("a knocked-out fighter takes the neutral pose", () => {
  const neutral = { dx: 0, dy: 0, scaleX: 1, scaleY: 1, tilt: 0, flash: "", ghosts: 0 };
  assert.deepEqual(pose({ ko: true, t: 400 }), neutral);
  assert.deepEqual(pose({ ko: true, moving: true, t: 400 }), neutral);
  assert.deepEqual(pose({ ko: true, anim: { kind: "attack", heavy: true }, progress: 0.3 }), neutral);
});

test("a strike leans toward the facing side and peaks mid-swing", () => {
  assert.ok(attack(0.5, 1).tilt > 0);
  assert.ok(attack(0.5, -1).tilt < 0);
  assert.equal(attack(0).tilt, 0);
  assert.equal(attack(1).tilt, 0);
  assert.equal(Math.round(degrees(attack(0.5).tilt)), 9);
  assert.ok(attack(0.5).tilt > attack(0.2).tilt && attack(0.5).tilt > attack(0.8).tilt);
  assert.ok(attack(0.5, 1, true).tilt > attack(0.5, 1, false).tilt);
  assert.ok(attack(0.5).scaleX > 1 && attack(0.5).scaleX <= 1.06 + 1e-9);
});

test("a strike flashes white early only", () => {
  assert.equal(attack(0.1).flash, "strike");
  assert.equal(attack(0.29).flash, "strike");
  assert.equal(attack(0.31).flash, "");
  assert.equal(attack(0).flash, "");
});

test("a hit rocks back away from facing and flashes before 0.6", () => {
  assert.ok(hit(0.5, 1).tilt < 0);
  assert.ok(hit(0.5, -1).tilt > 0);
  assert.equal(Math.round(degrees(hit(0.5).tilt)), -7);
  assert.ok(Math.abs(hit(0.5, 1, true).tilt) > Math.abs(hit(0.5).tilt));
  assert.equal(hit(0.5).flash, "hit");
  assert.equal(hit(0.61).flash, "");
  assert.equal(hit(0.5).ghosts, 0);
});

test("afterimages only on a heavy strike's first half", () => {
  assert.equal(attack(0.2, 1, true).ghosts, 2);
  assert.equal(attack(0.2, 1, false).ghosts, 0);
  assert.equal(attack(0.7, 1, true).ghosts, 0);
  assert.equal(hit(0.2, 1, true).ghosts, 0);
  assert.equal(pose({ anim: { kind: "dodge", heavy: true }, progress: 0.2 }).ghosts, 0);
});

test("other anims keep breathing or walking with no tilt", () => {
  for (const kind of ["dodge", "heal", "cheer", "respawn"]) {
    assert.deepEqual(pose({ anim: { kind }, progress: 0.5, t: 300 }), pose({ t: 300 }));
    assert.deepEqual(pose({ anim: { kind }, progress: 0.5, t: 300, moving: true }), pose({ t: 300, moving: true }));
  }
});

test("a scheduled hit or strike keeps breathing or walking until it starts", () => {
  // A hit is queued IMPACT_MS behind the swing (more on a counter), so progress is negative until the blow lands.
  for (const kind of ["hit", "attack"])
    for (const heavy of [false, true])
      for (const progress of [-1.5, -0.4, 0]) {
        const anim = { kind, heavy };
        assert.deepEqual(pose({ anim, progress, t: 450 }), pose({ t: 450 }), `${kind} ${progress} standing`);
        assert.deepEqual(
          pose({ anim, progress, t: 220, moving: true }),
          pose({ t: 220, moving: true }),
          `${kind} ${progress} walking`,
        );
      }
  assert.notEqual(pose({ anim: { kind: "hit" }, progress: -0.4, t: 220, moving: true }).dy, 0, "the bob goes on");
});

test("afterimages stand on the floor behind the body in screen space", () => {
  // ghostTrail gives a horizontal screen offset only, so the draw puts them down before the lean: at a 14 degree heavy
  // lean they stay on the feet line instead of rising along the tilted axis.
  const lunge = 128 * 0.45;
  for (const direction of [1, -1]) {
    const trail = ghostTrail(2, lunge * direction, direction);
    assert.equal(trail.length, 2);
    for (const g of trail) {
      assert.deepEqual(Object.keys(g).sort(), ["alpha", "dx"], "no vertical offset or tilt");
      assert.ok(Number.isInteger(g.dx));
      assert.equal(Math.sign(g.dx), -direction, "behind the facing side");
    }
    assert.ok(Math.abs(trail[0]!.dx) > Math.abs(trail[1]!.dx), "farthest drawn first"); // !: length checked above
    assert.ok(trail[0]!.alpha < trail[1]!.alpha, "the far one is fainter"); // !: length checked above
    assert.equal(Math.abs(trail[0]!.dx), Math.round(lunge * 0.35 * 2)); // !: length checked above
  }
  assert.deepEqual(ghostTrail(0, 50, 1), []);
});

test("tilt lands on whole degrees", () => {
  for (let i = 0; i <= 100; i++)
    for (const p of [attack(i / 100), attack(i / 100, -1, true), hit(i / 100), hit(i / 100, -1, true)]) {
      const d = degrees(p.tilt);
      assert.ok(Math.abs(d - Math.round(d)) < 1e-9, `${d}`);
    }
});

test("flash filters are a fixed set of constant strings", () => {
  assert.deepEqual(Object.keys(FLASH_FILTER).sort(), ["hit", "strike"]);
  assert.equal(FLASH_FILTER.hit, "brightness(2.2) saturate(0.4)");
  assert.equal(FLASH_FILTER.strike, "brightness(0) invert(1)");
  assert.ok(Object.isFrozen(FLASH_FILTER));
});

test("walk frames: no bob or squash while moving", () => {
  for (let t = 0; t < 800; t += 37) {
    const p = pose({ t, moving: true, walkFrames: true });
    assert.deepEqual(p, { dx: 0, dy: 0, scaleX: 1, scaleY: 1, tilt: 0, flash: "", ghosts: 0 });
  }
  assert.notDeepEqual(
    pose({ t: 70 * (Math.PI / 2), moving: true }),
    pose({ t: 70 * (Math.PI / 2), moving: true, walkFrames: true }),
  );
});

test("a started hit or strike is the same pose with or without walk frames", () => {
  for (const kind of ["attack", "hit"])
    for (const progress of [0.1, 0.3, 0.7])
      for (const moving of [true, false]) {
        const anim = { kind, heavy: true };
        assert.deepEqual(
          pose({ anim, progress, moving, t: 300, walkFrames: true }),
          pose({ anim, progress, moving, t: 300 }),
          `${kind} ${progress} moving=${moving}`,
        );
      }
  // a queued anim (progress <= 0) still takes the neutral walk pose while moving
  assert.deepEqual(pose({ anim: { kind: "hit" }, progress: -0.4, moving: true, t: 220, walkFrames: true }), {
    dx: 0,
    dy: 0,
    scaleX: 1,
    scaleY: 1,
    tilt: 0,
    flash: "",
    ghosts: 0,
  });
});

test("walkIndex cycles 0 to 3", () => {
  assert.deepEqual([0, 119, 120, 239, 240, 359, 360, 479, 480].map(walkIndex), [0, 0, 1, 1, 2, 2, 3, 3, 0]);
  assert.equal(walkIndex(120 * 1000 + 5), 0);
});

test("showWalk: true only while ready, moving, standing, not striking and on stage", () => {
  const base = { ready: true, moving: true, ko: false, striking: false, y: 0 };
  assert.equal(showWalk(base), true);
  assert.equal(showWalk({ ...base, ready: false }), false);
  assert.equal(showWalk({ ...base, moving: false }), false);
  assert.equal(showWalk({ ...base, ko: true }), false);
  assert.equal(showWalk({ ...base, striking: true }), false);
  assert.equal(showWalk({ ...base, y: -1 }), false);
  assert.equal(showWalk({ ...base, y: 40 }), true);
});

test("walkSheetFits: exact 4-frame sheet size", () => {
  const frame = { w: 16, h: 24 };
  assert.equal(walkSheetFits(64, 24, frame), true);
  assert.equal(walkSheetFits(63, 24, frame), false);
  assert.equal(walkSheetFits(64, 25, frame), false);
  assert.equal(walkSheetFits(0, 0, frame), false);
});
