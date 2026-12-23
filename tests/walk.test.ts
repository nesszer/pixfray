// The pure walk builder (src/walk.ts) on a synthetic figure: sheet geometry, cut poses winning over raw, reasons and
// the grey cutout image for the pose model.
import test from "node:test";
import assert from "node:assert/strict";
import { WALK_FRAMES, WALK_FRAME_MS, buildWalk, grayCut } from "../src/walk.ts";
import type { RigJoint, RigPose } from "../src/rig.ts";
import type { Img } from "../src/spritify.ts";

type SetCell = (x: number, y: number, c: number) => void;
type JointSpec = [x: number, y: number, z?: number];

const JOINT = {
  nose: 0,
  lSh: 11,
  rSh: 12,
  lEl: 13,
  rEl: 14,
  lWr: 15,
  rWr: 16,
  lHip: 23,
  rHip: 24,
  lKn: 25,
  rKn: 26,
  lAn: 27,
  rAn: 28,
} as const;

const RGB: [number, number, number][] = [
  [220, 170, 120],
  [60, 90, 200],
  [40, 170, 90],
  [200, 50, 50],
  [240, 240, 240],
];

function makePose(joints: Record<string, JointSpec>): RigPose {
  const pose: RigJoint[] = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0, visibility: 0 }));
  for (const [name, spec] of Object.entries(joints)) {
    const index = JOINT[name as keyof typeof JOINT]; // the tests name joints only from JOINT
    pose[index] = { x: spec[0], y: spec[1], z: spec[2] ?? 0, visibility: 1 };
  }
  return pose;
}

// The front-facing synthetic figure from tests/rig.test.ts: 28 x 42.
const FRONT = {
  w: 28,
  h: 42,
  draw: (set: SetCell) => {
    rect(set, 12, 2, 16, 6, 0);
    rect(set, 11, 7, 17, 22, 1);
    line(set, 10, 8, 7, 15, 2, 2);
    line(set, 7, 15, 5, 22, 2, 2);
    line(set, 18, 8, 21, 15, 2, 2);
    line(set, 21, 15, 23, 22, 2, 2);
    line(set, 12, 23, 12, 31, 3, 2);
    line(set, 12, 31, 12, 39, 3, 2);
    line(set, 16, 23, 16, 31, 3, 2);
    line(set, 16, 31, 16, 39, 3, 2);
  },
  pose: (): RigPose =>
    makePose({
      nose: [14, 4],
      lSh: [10, 8],
      rSh: [18, 8],
      lEl: [7, 15],
      rEl: [21, 15],
      lWr: [5, 22],
      rWr: [23, 22],
      lHip: [12, 23],
      rHip: [16, 23],
      lKn: [12, 31],
      rKn: [16, 31],
      lAn: [12, 39],
      rAn: [16, 39],
    }),
};

function line(set: SetCell, x0: number, y0: number, x1: number, y1: number, c: number, thick = 1) {
  const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
  for (let i = 0; i <= steps; i++) {
    const x = Math.round(x0 + ((x1 - x0) * i) / steps),
      y = Math.round(y0 + ((y1 - y0) * i) / steps);
    for (let dy = 0; dy < thick; dy++) for (let dx = 0; dx < thick; dx++) set(x + dx, y + dy, c);
  }
}

function rect(set: SetCell, x0: number, y0: number, x1: number, y1: number, c: number) {
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) set(x, y, c);
}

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
  if (!("sheet" in result)) return;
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
  if (wrist) wrist.x = 1; // a clearly different arm angle from the cut pose
  const cutWins = buildWalk(img, tap, [rawPose], [cutPose]);
  const cutOnly = buildWalk(img, tap, [], [cutPose]);
  const rawOnly = buildWalk(img, tap, [rawPose], []);
  assert.ok("sheet" in cutWins, "reason" in cutWins ? cutWins.reason : "");
  assert.ok("sheet" in cutOnly, "reason" in cutOnly ? cutOnly.reason : "");
  assert.ok("sheet" in rawOnly, "reason" in rawOnly ? rawOnly.reason : "");
  if (!("sheet" in cutWins) || !("sheet" in cutOnly) || !("sheet" in rawOnly)) return;
  assert.deepEqual(cutWins.sheet, cutOnly.sheet);
  assert.notDeepEqual(rawOnly.sheet, cutOnly.sheet);
});

test("walk: empty poses give a reason", () => {
  const { img, tap } = figure();
  const result = buildWalk(img, tap, [], []);
  assert.ok(!("sheet" in result));
  if (!("sheet" in result)) assert.equal(result.reason, "pose_count");
  const noArt = buildWalk(img, new Float32Array(FRONT.w * FRONT.h), [], [FRONT.pose()]);
  assert.ok(!("sheet" in noArt));
  if (!("sheet" in noArt)) assert.equal(noArt.reason, "no_art");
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
