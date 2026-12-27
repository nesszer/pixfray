// The pure walk builder (src/walk.ts) on a synthetic figure: sheet geometry, cut poses winning over raw, reasons and
// the grey cutout image for the pose model.
import test from "node:test";
import assert from "node:assert/strict";
import { WALK_FRAMES, WALK_FRAME_MS, buildWalk, grayCut } from "../src/walk.ts";
import type { Img } from "../src/spritify.ts";
import { FRONT, RGB, type SetCell } from "./rig-figure.ts";

function figure(): { img: Img; tap: Float32Array } {
  const img: Img = { width: FRONT.w, height: FRONT.h, data: new Uint8ClampedArray(FRONT.w * FRONT.h * 4) };
  const set: SetCell = (x, y, c) => {
    if (x < 0 || y < 0 || x >= FRONT.w || y >= FRONT.h) return;
    const i = (y * FRONT.w + x) * 4;
    img.data.set(RGB[c]!, i); // !: c is a palette index
    img.data[i + 3] = 255;
  };
  FRONT.draw(set);
  return { img, tap: new Float32Array(FRONT.w * FRONT.h).fill(1) };
}

test("walk: sheet is 4*(still.width+64) by still.height", () => {
  assert.equal(WALK_FRAMES, 4);
  assert.equal(WALK_FRAME_MS, 120);
  const { img, tap } = figure();
  const result = buildWalk(img, tap, [], [FRONT.pose()]);
  assert.ok("sheet" in result, "reason" in result ? result.reason : "");
  assert.equal(result.sheet.width, 4 * (result.still.width + 64));
  assert.equal(result.sheet.height, result.still.height);
  // The still is the rig's 1x still doubled, so both sides are even.
  assert.equal(result.still.width % 2, 0);
  assert.equal(result.still.height % 2, 0);
});

test("walk: cut poses win over raw", () => {
  const { img, tap } = figure();
  const cutPose = FRONT.pose(),
    rawPose = FRONT.pose();
  const wrist = rawPose[15];
  assert.ok(wrist);
  wrist.x = 1; // a clearly different arm angle from the cut pose
  const cutWins = buildWalk(img, tap, [rawPose], [cutPose]);
  const cutOnly = buildWalk(img, tap, [], [cutPose]);
  const rawOnly = buildWalk(img, tap, [rawPose], []);
  assert.ok("sheet" in cutWins, "reason" in cutWins ? cutWins.reason : "");
  assert.ok("sheet" in cutOnly, "reason" in cutOnly ? cutOnly.reason : "");
  assert.ok("sheet" in rawOnly, "reason" in rawOnly ? rawOnly.reason : "");
  assert.deepEqual(cutWins.sheet, cutOnly.sheet);
  assert.notDeepEqual(rawOnly.sheet, cutOnly.sheet);
});

test("walk: empty poses give a reason", () => {
  const { img, tap } = figure();
  const result = buildWalk(img, tap, [], []);
  assert.ok(!("sheet" in result));
  assert.equal(result.reason, "pose_count");
  const noArt = buildWalk(img, new Float32Array(FRONT.w * FRONT.h), [], [FRONT.pose()]);
  assert.ok(!("sheet" in noArt));
  assert.equal(noArt.reason, "no_art");
});

test("walk: grayCut greys transparent pixels only", () => {
  const img: Img = {
    width: 3,
    height: 1,
    data: new Uint8ClampedArray([10, 20, 30, 255, 40, 50, 60, 255, 70, 80, 90, 0]),
  };
  const tap = new Float32Array([1, 0, 0]);
  const before = new Uint8ClampedArray(img.data);
  const cut = grayCut(img, tap);
  assert.deepEqual([...cut.data.subarray(0, 4)], [10, 20, 30, 255]);
  assert.deepEqual([...cut.data.subarray(4, 8)], [128, 128, 128, 255]);
  assert.deepEqual([...cut.data.subarray(8, 12)], [128, 128, 128, 255]);
  assert.deepEqual(img.data, before, "the source image is not mutated");
});
