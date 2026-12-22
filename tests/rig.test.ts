// The pure rig (src/rig.ts) on synthetic stick figures and joints: sheet geometry, determinism, gates, mirroring,
// feet on the bottom row and the darkened reused far leg.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { FRAMES, PAD, rig, type RigJoint, type RigPose } from "../src/rig.ts";
import { outline, type Img, type SpriteArt } from "../src/spritify.ts";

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

// Palette: head skin, torso blue, arms green, legs red, shoes white. Centers are only for the outline shade.
const RGB: [number, number, number][] = [
  [220, 170, 120],
  [60, 90, 200],
  [40, 170, 90],
  [200, 50, 50],
  [240, 240, 240],
];
const DARK_LEG = RGB[3]!.map((v) => Math.round(v * 0.75));

function makeArt(w: number, h: number, draw: (set: SetCell) => void): SpriteArt {
  const cells = new Int32Array(w * h).fill(-1);
  const set: SetCell = (x, y, c) => {
    if (x >= 0 && y >= 0 && x < w && y < h) cells[y * w + x] = c;
  };
  draw(set);
  return {
    w,
    h,
    cells,
    rgb: RGB,
    centers: Array.from({ length: RGB.length * 3 }, () => 0),
    box: { x: 0, y: 0, width: w, height: h },
    k: 1,
    pad: 2,
  };
}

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

function makePose(joints: Record<string, JointSpec>): RigPose {
  const pose: RigJoint[] = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0, visibility: 0 }));
  for (const [name, spec] of Object.entries(joints)) {
    const index = JOINT[name as keyof typeof JOINT];
    pose[index] = { x: spec[0], y: spec[1], z: spec[2] ?? 0, visibility: 1 };
  }
  return pose;
}

// A front-facing figure (wide shoulders): 28 x 42.
const FRONT = {
  w: 28,
  h: 42,
  draw: (set: SetCell) => {
    rect(set, 12, 2, 16, 6, 0); // head
    rect(set, 11, 7, 17, 22, 1); // torso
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

// A right-facing side figure (narrow shoulders), legs apart: 24 x 42.
const SIDE = {
  w: 24,
  h: 42,
  draw: (set: SetCell, overlapping = false) => {
    rect(set, 12, 2, 16, 6, 0); // head
    rect(set, 10, 7, 13, 22, 1); // torso
    line(set, 11, 8, 9, 15, 2, 2);
    line(set, 9, 15, 8, 22, 2, 2);
    line(set, 12, 8, 14, 15, 2, 2);
    line(set, 14, 15, 15, 22, 2, 2);
    if (overlapping) {
      line(set, 11, 23, 11, 31, 3, 2);
      line(set, 11, 31, 11, 39, 3, 2);
      line(set, 12, 23, 12, 31, 3, 2);
      line(set, 12, 31, 12, 39, 3, 2);
    } else {
      line(set, 11, 23, 7, 31, 3, 2);
      line(set, 7, 31, 5, 39, 3, 2);
      line(set, 12, 23, 16, 31, 3, 2);
      line(set, 16, 31, 19, 39, 3, 2);
    }
  },
  pose: (overlapping = false): RigPose =>
    makePose({
      nose: [14, 4],
      lSh: [11, 8, -0.2],
      rSh: [12, 8, 0.2],
      lEl: [9, 15, -0.2],
      rEl: [14, 15, 0.2],
      lWr: [8, 22, -0.2],
      rWr: [15, 22, 0.2],
      lHip: [11, 23, -0.2],
      rHip: [12, 23, 0.2],
      lKn: [overlapping ? 11 : 7, 31, -0.2],
      rKn: [overlapping ? 12 : 16, 31, 0.2],
      lAn: [overlapping ? 11 : 5, 39, -0.2],
      rAn: [overlapping ? 12 : 19, 39, 0.2],
    }),
};

function hasColor(img: Img, rgb: readonly number[]) {
  for (let p = 0; p < img.width * img.height; p++) {
    const i = p * 4;
    if (img.data[i + 3] === 255 && img.data[i] === rgb[0] && img.data[i + 1] === rgb[1] && img.data[i + 2] === rgb[2])
      return true;
  }
  return false;
}

test("rig: a front figure gets seven cw x ch frames, feet on the bottom row, and is deterministic", () => {
  const art = makeArt(FRONT.w, FRONT.h, FRONT.draw),
    result = rig(art, [FRONT.pose()]);
  assert.ok("frames" in result, "reason" in result ? result.reason : "");
  if (!("frames" in result)) return;
  const still = result.still;
  assert.equal(still.width, art.w + art.pad);
  assert.equal(still.height, art.h + art.pad);
  assert.equal(result.frames.length, FRAMES);
  for (const frame of result.frames) {
    assert.equal(frame.width, still.width + 2 * PAD);
    assert.equal(frame.height, still.height);
    let bottom = 0;
    for (let x = 0; x < frame.width; x++)
      if ((frame.data[((frame.height - 1) * frame.width + x) * 4 + 3] ?? 0) >= 128) bottom++;
    assert.ok(bottom > 0, "a frame stands on the bottom row");
  }
  const again = rig(art, [FRONT.pose()]);
  assert.ok("frames" in again);
  if (!("frames" in again)) return;
  assert.deepEqual(again.still, result.still);
  assert.deepEqual(again.frames, result.frames);
});

test("rig: gates return their reasons in order", () => {
  const art = makeArt(FRONT.w, FRONT.h, FRONT.draw);
  const noPose = rig(art, []);
  assert.ok(!("frames" in noPose));
  if (!("frames" in noPose)) assert.equal(noPose.reason, "pose_count");
  const two = rig(art, [FRONT.pose(), FRONT.pose()]);
  assert.ok(!("frames" in two));
  if (!("frames" in two)) assert.equal(two.reason, "pose_count");

  const hidden = FRONT.pose();
  const shoulder = hidden[11];
  assert.ok(shoulder);
  if (shoulder) shoulder.visibility = 0.4;
  const lowVis = rig(art, [hidden]);
  assert.ok(!("frames" in lowVis));
  if (!("frames" in lowVis)) assert.equal(lowVis.reason, "low_visibility");

  const upside = FRONT.pose();
  const shL = upside[11],
    shR = upside[12],
    hip = upside[23];
  assert.ok(shL && shR && hip);
  if (shL && shR && hip) {
    shL.y = 30;
    shR.y = 30;
    hip.y = 23;
  }
  const notUp = rig(art, [upside]);
  assert.ok(!("frames" in notUp));
  if (!("frames" in notUp)) assert.equal(notUp.reason, "not_upright");

  const short = FRONT.pose();
  const hipS = short[23],
    hipS2 = short[24],
    knS = short[25],
    knS2 = short[26];
  assert.ok(hipS && hipS2 && knS && knS2);
  if (hipS && hipS2 && knS && knS2) {
    hipS.y = 32;
    hipS2.y = 32;
    knS.y = 35;
    knS2.y = 35;
  }
  const shortLegs = rig(art, [short]);
  assert.ok(!("frames" in shortLegs));
  if (!("frames" in shortLegs)) assert.equal(shortLegs.reason, "short_legs");

  const off = FRONT.pose();
  for (const p of off) if (p.visibility) p.x += 100;
  const few = rig(art, [off]);
  assert.ok(!("frames" in few));
  if (!("frames" in few)) assert.equal(few.reason, "few_joints");
});

test("rig: frame gates return their reasons (detached blob, edge, too-still walk)", () => {
  const gap = makeArt(FRONT.w, FRONT.h, (set) => {
    rect(set, 12, 2, 16, 4, 0);
    rect(set, 11, 8, 17, 22, 1);
    line(set, 10, 8, 7, 15, 2, 2);
    line(set, 7, 15, 5, 22, 2, 2);
    line(set, 18, 8, 21, 15, 2, 2);
    line(set, 21, 15, 23, 22, 2, 2);
    line(set, 12, 23, 12, 31, 3, 2);
    line(set, 12, 31, 12, 39, 3, 2);
    line(set, 16, 23, 16, 31, 3, 2);
    line(set, 16, 31, 16, 39, 3, 2);
  });
  const blob = rig(gap, [FRONT.pose()]);
  assert.ok(!("frames" in blob));
  if (!("frames" in blob)) assert.ok(blob.reason.startsWith("frame_detached_"), blob.reason);

  // A tall, narrow figure whose strike arm reaches past the cell's right edge.
  const edge = makeArt(30, 90, (set) => {
    rect(set, 10, 10, 19, 40, 1);
    rect(set, 11, 2, 18, 9, 0);
    line(set, 5, 12, 10, 12, 2);
    line(set, 19, 12, 25, 12, 2);
    line(set, 5, 12, 5, 62, 2);
    line(set, 25, 12, 25, 62, 2);
    line(set, 12, 40, 12, 85, 3);
    line(set, 17, 40, 17, 85, 3);
  });
  const edgePose = makePose({
    nose: [14, 5],
    lSh: [5, 12],
    rSh: [25, 12],
    lEl: [5, 37],
    rEl: [25, 37],
    lWr: [5, 62],
    rWr: [25, 62],
    lHip: [12, 40],
    rHip: [17, 40],
    lKn: [12, 62],
    rKn: [17, 62],
    lAn: [12, 85],
    rAn: [17, 85],
  });
  const edgeResult = rig(edge, [edgePose]);
  assert.ok(!("frames" in edgeResult));
  if (!("frames" in edgeResult)) assert.ok(edgeResult.reason.startsWith("frame_edge_"), edgeResult.reason);

  // A giant head with small limbs: the walk moves under 3% of the opaque pixels.
  const stillish = makeArt(420, 600, (set) => {
    rect(set, 20, 20, 400, 420, 0);
    rect(set, 190, 421, 230, 450, 1);
    line(set, 185, 425, 185, 460, 2);
    line(set, 235, 425, 235, 460, 2);
    line(set, 195, 450, 195, 595, 3);
    line(set, 225, 450, 225, 595, 3);
  });
  const stillPose = makePose({
    nose: [210, 220],
    lSh: [185, 425],
    rSh: [235, 425],
    lEl: [185, 445],
    rEl: [235, 445],
    lWr: [185, 460],
    rWr: [235, 460],
    lHip: [195, 450],
    rHip: [225, 450],
    lKn: [195, 520],
    rKn: [225, 520],
    lAn: [195, 595],
    rAn: [225, 595],
  });
  const stillResult = rig(stillish, [stillPose]);
  assert.ok(!("frames" in stillResult));
  if (!("frames" in stillResult)) assert.equal(stillResult.reason, "walk_diff_0");
});

test("rig: a mirrored left-facing figure gives the same right-facing still", () => {
  const rightArt = makeArt(SIDE.w, SIDE.h, (set) => SIDE.draw(set, false));
  const leftArt = makeArt(SIDE.w, SIDE.h, (set) => {
    // mirror the right-facing cells left to right
    for (let y = 0; y < SIDE.h; y++)
      for (let x = 0; x < SIDE.w; x++) {
        const c = rightArt.cells[y * SIDE.w + x] ?? -1;
        if (c >= 0) set(SIDE.w - 1 - x, y, c);
      }
  });
  const rightPose = SIDE.pose(false);
  const leftPose = rightPose.map((p) => ({ ...p, x: SIDE.w - 1 - p.x }));
  const right = rig(rightArt, [rightPose]),
    left = rig(leftArt, [leftPose]);
  assert.ok("frames" in right, "reason" in right ? right.reason : "");
  assert.ok("frames" in left, "reason" in left ? left.reason : "");
  if (!("frames" in right) || !("frames" in left)) return;
  assert.deepEqual(left.still, right.still);
  assert.deepEqual(left.frames, right.frames);
});

test("rig: side-view overlapping legs reuse the near leg darkened 25%, legs apart do not", () => {
  const overlapArt = makeArt(SIDE.w, SIDE.h, (set) => SIDE.draw(set, true));
  const overlap = rig(overlapArt, [SIDE.pose(true)]);
  assert.ok("frames" in overlap, "reason" in overlap ? overlap.reason : "");
  if (!("frames" in overlap)) return;
  assert.ok(
    overlap.frames.some((f) => hasColor(f, DARK_LEG)),
    "the reused far leg is drawn in the darkened palette",
  );
  const apartArt = makeArt(SIDE.w, SIDE.h, (set) => SIDE.draw(set, false));
  const apart = rig(apartArt, [SIDE.pose(false)]);
  assert.ok("frames" in apart, "reason" in apart ? apart.reason : "");
  if (!("frames" in apart)) return;
  assert.ok(!apart.frames.some((f) => hasColor(f, DARK_LEG)), "separate legs keep their normal palette");
});

test("rig: the still is the 1x outlined art", () => {
  const art = makeArt(FRONT.w, FRONT.h, FRONT.draw);
  const result = rig(art, [FRONT.pose()]);
  assert.ok("frames" in result);
  if (!("frames" in result)) return;
  assert.deepEqual(result.still, outline(art));
});

// Same measure as rig.ts diffFraction: share of opaque-union pixels whose color or opacity differs.
function diffFraction(a: Img, b: Img) {
  let diff = 0,
    opaque = 0;
  for (let p = 0; p < a.width * a.height; p++) {
    const i = p * 4,
      aa = (a.data[i + 3] ?? 0) >= 128,
      ba = (b.data[i + 3] ?? 0) >= 128;
    if (!aa && !ba) continue;
    opaque++;
    if (aa !== ba) diff++;
    else if (
      aa &&
      ((a.data[i] ?? 0) !== (b.data[i] ?? 0) ||
        (a.data[i + 1] ?? 0) !== (b.data[i + 1] ?? 0) ||
        (a.data[i + 2] ?? 0) !== (b.data[i + 2] ?? 0))
    )
      diff++;
  }
  return opaque ? diff / opaque : 0;
}

test("rig: hand-joints fixture has 13 joints inside each picture", () => {
  const rigDir = path.join(import.meta.dirname, "fixtures", "rig");
  const cutoutDir = path.join(import.meta.dirname, "fixtures", "cutout");
  const all = JSON.parse(readFileSync(path.join(rigDir, "hand-joints.json"), "utf8")) as Record<
    string,
    Record<string, [number, number, number]>
  >;
  const names = Object.keys(all);
  assert.equal(names.length, 6);
  for (const name of names) {
    const joints = all[name];
    assert.ok(joints);
    if (!joints) continue;
    const entries = Object.entries(joints);
    assert.equal(entries.length, 13, name);
    const inRig = path.join(rigDir, `${name}.png`),
      file = existsSync(inRig) ? inRig : path.join(cutoutDir, `${name}.png`);
    const png = readFileSync(file);
    assert.equal(png.subarray(1, 4).toString(), "PNG", file);
    const view = new DataView(png.buffer, png.byteOffset, png.byteLength),
      width = view.getUint32(16),
      height = view.getUint32(20);
    for (const [joint, [x, y, z]] of entries) {
      assert.ok(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z), `${name}.${joint}`);
      assert.ok(x >= 0 && x < width && y >= 0 && y < height, `${name}.${joint} (${x},${y}) outside ${width}x${height}`);
    }
  }
});

test("rig: front walk frame 0 differs from the still by at least 0.08", () => {
  const art = makeArt(FRONT.w, FRONT.h, FRONT.draw),
    result = rig(art, [FRONT.pose()]);
  assert.ok("frames" in result, "reason" in result ? result.reason : "");
  if (!("frames" in result)) return;
  const still = result.frames[3],
    walk = result.frames[0];
  assert.ok(still && walk);
  if (!still || !walk) return;
  assert.ok(diffFraction(walk, still) >= 0.08, `frame 0 differs by ${diffFraction(walk, still)}`);
});

test("rig: a long strike arm is scaled to stay inside the cell", () => {
  // The right arm is long enough to cross the cell's right edge in the straight strike frame without scaling.
  const art = makeArt(30, 90, (set) => {
    rect(set, 10, 10, 19, 40, 1);
    rect(set, 11, 2, 18, 9, 0);
    line(set, 5, 12, 10, 12, 2);
    line(set, 19, 12, 25, 12, 2);
    line(set, 5, 12, 5, 34, 2);
    line(set, 25, 12, 25, 34, 2);
    line(set, 12, 40, 12, 85, 3);
    line(set, 17, 40, 17, 85, 3);
  });
  const pose = makePose({
    nose: [14, 5],
    lSh: [5, 12],
    rSh: [25, 12],
    lEl: [5, 23],
    rEl: [25, 23],
    lWr: [5, 34],
    rWr: [25, 34],
    lHip: [12, 40],
    rHip: [17, 40],
    lKn: [12, 62],
    rKn: [17, 62],
    lAn: [12, 85],
    rAn: [17, 85],
  });
  const result = rig(art, [pose]);
  assert.ok("frames" in result, "reason" in result ? result.reason : "");
});

test("rig: minLegs changes only the short_legs decision", () => {
  const art = makeArt(FRONT.w, FRONT.h, FRONT.draw);
  const ok = FRONT.pose();
  const base = rig(art, [ok]);
  assert.ok("frames" in base, "reason" in base ? base.reason : "");
  if (!("frames" in base)) return;
  assert.deepEqual(rig(art, [ok], { minLegs: 0.1 }), base);

  const short = FRONT.pose();
  const hipL = short[23],
    hipR = short[24],
    kneeL = short[25],
    kneeR = short[26];
  assert.ok(hipL && hipR && kneeL && kneeR);
  if (!hipL || !hipR || !kneeL || !kneeR) return;
  hipL.y = 32;
  hipR.y = 32;
  kneeL.y = 35;
  kneeR.y = 35;
  const shortDefault = rig(art, [short]);
  assert.ok(!("frames" in shortDefault));
  if (!("frames" in shortDefault)) assert.equal(shortDefault.reason, "short_legs");
  assert.ok("frames" in rig(art, [short], { minLegs: 0.1 }));

  const hidden = FRONT.pose();
  const shoulder = hidden[11];
  assert.ok(shoulder);
  if (shoulder) shoulder.visibility = 0.4;
  const hiddenDefault = rig(art, [hidden]),
    hiddenRelaxed = rig(art, [hidden], { minLegs: 0.1 });
  assert.ok(!("frames" in hiddenDefault) && !("frames" in hiddenRelaxed));
  if (!("frames" in hiddenDefault) && !("frames" in hiddenRelaxed))
    assert.equal(hiddenRelaxed.reason, hiddenDefault.reason);

  const off = FRONT.pose();
  for (const p of off) if (p.visibility) p.x += 100;
  const offDefault = rig(art, [off]),
    offRelaxed = rig(art, [off], { minLegs: 0.1 });
  assert.ok(!("frames" in offDefault) && !("frames" in offRelaxed));
  if (!("frames" in offDefault) && !("frames" in offRelaxed)) assert.equal(offRelaxed.reason, offDefault.reason);
});
