// Procedural motion for single-frame sprites (src/served/overlay-motion.ts): breath, walk, strike, hit and afterimages.
import test from "node:test";
import assert from "node:assert/strict";
import { FLASH_FILTER, singlePose } from "../src/served/overlay-motion.ts";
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
