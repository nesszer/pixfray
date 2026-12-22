// Rig for PixFray's "Add walk and strike moves": cuts 1x sprite art into torso/head and limb parts by a pose
// skeleton, rotates the parts into seven frames (0-3 walk, 4 wind-up, 5 hit, 6 recover) and outlines each. Pure
// TypeScript, no DOM, deterministic; the geometry comes from the still and the joints.
import { outline, outlineCells, type Img, type SpriteArt } from "./spritify.ts";

export const FRAMES = 7;
export const PAD = 16;

/** One pose landmark in picture pixels, as src/pose-worker.ts returns it. */
export type RigJoint = { x: number; y: number; z: number; visibility: number };
/** One person's landmarks (MediaPipe's 33-point order); rig takes the list of detected poses. */
export type RigPose = RigJoint[];
export type RigResult = { still: Img; frames: Img[] } | { reason: string };

// MediaPipe pose landmark indices.
const NOSE = 0,
  L_SHOULDER = 11,
  R_SHOULDER = 12,
  L_ELBOW = 13,
  R_ELBOW = 14,
  L_WRIST = 15,
  R_WRIST = 16,
  L_HIP = 23,
  R_HIP = 24,
  L_KNEE = 25,
  R_KNEE = 26,
  L_ANKLE = 27,
  R_ANKLE = 28;
const USED = [
  NOSE,
  L_SHOULDER,
  R_SHOULDER,
  L_ELBOW,
  R_ELBOW,
  L_WRIST,
  R_WRIST,
  L_HIP,
  R_HIP,
  L_KNEE,
  R_KNEE,
  L_ANKLE,
  R_ANKLE,
] as const;
// Shoulders, hips, knees and ankles must be clearly visible for the skeleton to be trusted.
const VISIBLE = [L_SHOULDER, R_SHOULDER, L_HIP, R_HIP, L_KNEE, R_KNEE, L_ANKLE, R_ANKLE] as const;

// Part ids: each opaque cell belongs to one bone and is drawn as part of that bone.
const P_HEAD = 0,
  P_TORSO = 1,
  P_ARM_LU = 2,
  P_ARM_LL = 3,
  P_ARM_RU = 4,
  P_ARM_RL = 5,
  P_LEG_LU = 6,
  P_LEG_LL = 7,
  P_LEG_RU = 8,
  P_LEG_RL = 9;
const ARM_OWNERS = [P_ARM_LU, P_ARM_LL, P_ARM_RU, P_ARM_RL] as const;

type Pt = { x: number; y: number };
type JointPt = Pt & { z: number; visibility: number };
type Cell = { x: number; y: number; c: number };
type LimbCell = { x: number; y: number };
type Side = "L" | "R";
type LimbKind = "arm" | "leg";
type DrawPart = {
  kind: LimbKind;
  source: Side;
  a: number;
  bend: number;
  scale: number;
  dark: boolean;
  dx?: number;
  dy?: number;
};
type FramePlan = { behind: DrawPart[]; front: DrawPart[]; bodyDx: number; bodyDy: number };

const rad = (deg: number) => (deg * Math.PI) / 180;
const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
const mid = (a: Pt, b: Pt): Pt => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

// Distance from (px, py) to the segment a-b.
function segDist(px: number, py: number, a: Pt, b: Pt) {
  const dx = b.x - a.x,
    dy = b.y - a.y,
    l2 = dx * dx + dy * dy,
    t = l2 ? Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / l2)) : 0;
  return Math.hypot(px - (a.x + t * dx), py - (a.y + t * dy));
}

function rotate(p: Pt, c: Pt, deg: number): Pt {
  const r = rad(deg),
    cos = Math.cos(r),
    sin = Math.sin(r),
    dx = p.x - c.x,
    dy = p.y - c.y;
  return { x: c.x + dx * cos - dy * sin, y: c.y + dx * sin + dy * cos };
}

// The largest 8-connected blob's share of the opaque pixels.
function largestBlobFraction(img: Img) {
  const { width: w, height: h, data } = img,
    seen = new Uint8Array(w * h),
    stack: number[] = [];
  let total = 0,
    largest = 0;
  for (let p = 0; p < w * h; p++) if ((data[p * 4 + 3] ?? 0) >= 128) total++;
  if (!total) return 0;
  for (let p = 0; p < w * h; p++) {
    if (seen[p] || (data[p * 4 + 3] ?? 0) < 128) continue;
    let size = 0;
    seen[p] = 1;
    stack.push(p);
    while (stack.length) {
      const q = stack.pop();
      if (q === undefined) break;
      size++;
      const qx = q % w,
        qy = Math.floor(q / w);
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nx = qx + dx,
            ny = qy + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const n = ny * w + nx;
          if (seen[n] || (data[n * 4 + 3] ?? 0) < 128) continue;
          seen[n] = 1;
          stack.push(n);
        }
    }
    if (size > largest) largest = size;
  }
  return largest / total;
}

// True when an opaque pixel touches the cell's left, right or top edge (the bottom edge is the floor).
function touchesForbiddenEdge(img: Img) {
  const { width: w, height: h, data } = img,
    opaque = (p: number) => (data[p * 4 + 3] ?? 0) >= 128;
  for (let x = 0; x < w; x++) if (opaque(x)) return true;
  for (let y = 0; y < h; y++) {
    if (opaque(y * w)) return true;
    if (opaque(y * w + w - 1)) return true;
  }
  return false;
}

// Share of pixels (over the opaque union) whose color or opacity differs between two same-size frames.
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

/** Rigs one 1x sprite art from the pose list (exactly one pose): the still and its seven sheet frames, or why not. */
export function rig(art: SpriteArt, poses: RigPose[], opts: { minLegs?: number } = {}): RigResult {
  if (!Array.isArray(poses) || poses.length !== 1) return { reason: "pose_count" };
  const pose = poses[0];
  if (!pose) return { reason: "pose_count" };
  for (const i of USED) if (!pose[i]) return { reason: "missing_joints" };
  const rj = (i: number): RigJoint => {
    const v = pose[i];
    if (!v) throw new Error("pose joint missing"); // unreachable after the check above
    return v;
  };
  for (const i of VISIBLE) if (rj(i).visibility < 0.5) return { reason: "low_visibility" };

  const { box, k, pad } = art,
    p0 = pad / 2,
    OW = art.w + pad,
    OH = art.h + pad,
    H = OH;
  // Image-space joints mapped to art space: (x - box.x) * k + pad/2.
  const artJoint = (i: number): JointPt => {
    const r = rj(i);
    return { x: (r.x - box.x) * k + p0, y: (r.y - box.y) * k + p0, z: r.z, visibility: r.visibility };
  };
  const A = {
    nose: artJoint(NOSE),
    lSh: artJoint(L_SHOULDER),
    rSh: artJoint(R_SHOULDER),
    lEl: artJoint(L_ELBOW),
    rEl: artJoint(R_ELBOW),
    lWr: artJoint(L_WRIST),
    rWr: artJoint(R_WRIST),
    lHip: artJoint(L_HIP),
    rHip: artJoint(R_HIP),
    lKn: artJoint(L_KNEE),
    rKn: artJoint(R_KNEE),
    lAn: artJoint(L_ANKLE),
    rAn: artJoint(R_ANKLE),
  };
  const sh0 = mid(A.lSh, A.rSh),
    hip0 = mid(A.lHip, A.rHip),
    an0 = mid(A.lAn, A.rAn);
  // Upright: shoulders above hips above ankles (image y grows downward).
  if (!(sh0.y < hip0.y && hip0.y < an0.y)) return { reason: "not_upright" };
  const minLegs = opts.minLegs ?? 0.2;
  if (dist(hip0, an0) < minLegs * H) return { reason: "short_legs" };

  // At least 10 of the 13 used joints must sit on the art (within 3 art px of an opaque cell).
  const opaque: Cell[] = [];
  for (let y = 0; y < art.h; y++)
    for (let x = 0; x < art.w; x++) {
      const c = art.cells[y * art.w + x] ?? -1;
      if (c >= 0) opaque.push({ x: x + p0, y: y + p0, c });
    }
  let onArt = 0;
  for (const j of Object.values(A)) {
    for (const o of opaque)
      if (Math.hypot(o.x - j.x, o.y - j.y) <= 3) {
        onArt++;
        break;
      }
  }
  if (onArt < 10) return { reason: "few_joints" };

  // Side view when the shoulders nearly coincide horizontally; a left-facing side view is mirrored to face right.
  const torsoLen = dist(sh0, hip0),
    side = Math.abs(A.lSh.x - A.rSh.x) < 0.35 * torsoLen;
  let cells = art.cells,
    J = A;
  if (side && A.nose.x < sh0.x) {
    const m = new Int32Array(art.w * art.h);
    for (let y = 0; y < art.h; y++)
      for (let x = 0; x < art.w; x++) m[y * art.w + (art.w - 1 - x)] = art.cells[y * art.w + x] ?? -1;
    cells = m;
    const mx = (p: JointPt): JointPt => ({ ...p, x: OW - 1 - p.x });
    J = {
      nose: mx(A.nose),
      lSh: mx(A.lSh),
      rSh: mx(A.rSh),
      lEl: mx(A.lEl),
      rEl: mx(A.rEl),
      lWr: mx(A.lWr),
      rWr: mx(A.rWr),
      lHip: mx(A.lHip),
      rHip: mx(A.rHip),
      lKn: mx(A.lKn),
      rKn: mx(A.rKn),
      lAn: mx(A.lAn),
      rAn: mx(A.rAn),
    };
  }
  const still = outline(cells === art.cells ? art : { ...art, cells });

  // Canvas is the cw x ch sheet cell; the still sits centred horizontally, art rows at the top.
  const cw = OW + 2 * PAD,
    ch = OH;
  const cp = (p: JointPt): JointPt => ({ ...p, x: PAD + p.x });
  const Jc = {
    nose: cp(J.nose),
    lSh: cp(J.lSh),
    rSh: cp(J.rSh),
    lEl: cp(J.lEl),
    rEl: cp(J.rEl),
    lWr: cp(J.lWr),
    rWr: cp(J.rWr),
    lHip: cp(J.lHip),
    rHip: cp(J.rHip),
    lKn: cp(J.lKn),
    rKn: cp(J.rKn),
    lAn: cp(J.lAn),
    rAn: cp(J.rAn),
  };
  const sh = mid(Jc.lSh, Jc.rSh),
    hip = mid(Jc.lHip, Jc.rHip);

  // Assign every opaque cell to its nearest bone by distance / radius.
  const basePal = new Int32Array(cw * ch).fill(-1),
    owner = new Int32Array(cw * ch).fill(-1);
  const rHead = 0.16 * H,
    rTorso = 0.18 * H,
    rArm = 0.06 * H,
    rLeg = 0.08 * H;
  for (let y = 0; y < art.h; y++)
    for (let x = 0; x < art.w; x++) {
      const c = cells[y * art.w + x] ?? -1;
      if (c < 0) continue;
      const px = PAD + x + p0,
        py = y + p0;
      let best = -1,
        bestScore = Infinity;
      const consider = (part: number, d: number, r: number) => {
        const score = d / r;
        if (score < bestScore) {
          bestScore = score;
          best = part;
        }
      };
      consider(P_HEAD, Math.hypot(px - Jc.nose.x, py - Jc.nose.y), rHead);
      consider(P_TORSO, segDist(px, py, sh, hip), rTorso);
      consider(P_ARM_LU, segDist(px, py, Jc.lSh, Jc.lEl), rArm);
      consider(P_ARM_LL, segDist(px, py, Jc.lEl, Jc.lWr), rArm);
      consider(P_ARM_RU, segDist(px, py, Jc.rSh, Jc.rEl), rArm);
      consider(P_ARM_RL, segDist(px, py, Jc.rEl, Jc.rWr), rArm);
      consider(P_LEG_LU, segDist(px, py, Jc.lHip, Jc.lKn), rLeg);
      consider(P_LEG_LL, segDist(px, py, Jc.lKn, Jc.lAn), rLeg);
      consider(P_LEG_RU, segDist(px, py, Jc.rHip, Jc.rKn), rLeg);
      consider(P_LEG_RL, segDist(px, py, Jc.rKn, Jc.rAn), rLeg);
      const i = py * cw + px;
      basePal[i] = c;
      owner[i] = best;
    }

  const torsoCells: Cell[] = [],
    legL: LimbCell[] = [],
    legR: LimbCell[] = [],
    armL: LimbCell[] = [],
    armR: LimbCell[] = [];
  for (let y = 0; y < ch; y++)
    for (let x = 0; x < cw; x++) {
      const i = y * cw + x,
        o = owner[i] ?? -1;
      if (o < 0) continue;
      const c = basePal[i] ?? -1;
      if (o === P_TORSO) torsoCells.push({ x, y, c });
      else if (o === P_LEG_LU || o === P_LEG_LL) legL.push({ x, y });
      else if (o === P_LEG_RU || o === P_LEG_RL) legR.push({ x, y });
      else if (o === P_ARM_LU || o === P_ARM_LL) armL.push({ x, y });
      else if (o === P_ARM_RU || o === P_ARM_RL) armR.push({ x, y });
    }

  // Over 60% on top of each other: the two sides' cells are mostly within two pixels of the other side.
  const overlap60 = (a: LimbCell[], b: LimbCell[]) => {
    if (!a.length || !b.length) return true;
    const setA = new Set(a.map((c) => c.y * cw + c.x)),
      setB = new Set(b.map((c) => c.y * cw + c.x));
    const near = (cells: LimbCell[], other: Set<number>) => {
      let n = 0;
      for (const c of cells) {
        let hit = false;
        for (let dy = -2; dy <= 2 && !hit; dy++)
          for (let dx = -2; dx <= 2; dx++) {
            if (!dx && !dy) continue;
            if (other.has((c.y + dy) * cw + c.x + dx)) {
              hit = true;
              break;
            }
          }
        if (hit) n++;
      }
      return n;
    };
    return (near(a, setB) + near(b, setA)) / (a.length + b.length) >= 0.6;
  };
  const avgZ = (...ps: JointPt[]) => ps.reduce((s, p) => s + p.z, 0) / ps.length;
  const legNear: Side = avgZ(Jc.lHip, Jc.lKn, Jc.lAn) <= avgZ(Jc.rHip, Jc.rKn, Jc.rAn) ? "L" : "R";
  const armNear: Side = avgZ(Jc.lSh, Jc.lEl, Jc.lWr) <= avgZ(Jc.rSh, Jc.rEl, Jc.rWr) ? "L" : "R";
  const other = (s: Side): Side => (s === "L" ? "R" : "L");
  const legOverlap = side && overlap60(legL, legR),
    armOverlap = side && overlap60(armL, armR);
  const farLeg: Side = legOverlap ? legNear : other(legNear),
    farLegDark = legOverlap;
  const farArm: Side = armOverlap ? armNear : other(armNear),
    farArmDark = armOverlap;

  // Darkened palette entries (25% darker) for the reused far limb.
  const K = art.rgb.length,
    rgbExt: [number, number, number][] = [
      ...art.rgb,
      ...art.rgb.map(([r, g, b]): [number, number, number] => [
        Math.round(r * 0.75),
        Math.round(g * 0.75),
        Math.round(b * 0.75),
      ]),
    ],
    centersExt = [...art.centers, ...art.centers];

  const drawPart = (pal: Int32Array, part: DrawPart) => {
    const isArm = part.kind === "arm",
      src = part.source,
      prox = isArm ? (src === "L" ? Jc.lSh : Jc.rSh) : src === "L" ? Jc.lHip : Jc.rHip,
      distal = isArm ? (src === "L" ? Jc.lEl : Jc.rEl) : src === "L" ? Jc.lKn : Jc.rKn,
      uOwner = isArm ? (src === "L" ? P_ARM_LU : P_ARM_RU) : src === "L" ? P_LEG_LU : P_LEG_RU,
      lOwner = isArm ? (src === "L" ? P_ARM_LL : P_ARM_RL) : src === "L" ? P_LEG_LL : P_LEG_RL,
      a = rad(part.a),
      b = rad(part.bend),
      cosA = Math.cos(a),
      sinA = Math.sin(a),
      cosB = Math.cos(b),
      sinB = Math.sin(b),
      distal1 = rotate(distal, prox, part.a),
      scale = part.scale,
      darkAdd = part.dark ? K : 0,
      ox = part.dx ?? 0,
      oy = part.dy ?? 0,
      ax = prox.x + ox,
      ay = prox.y + oy,
      d1x = distal1.x + ox,
      d1y = distal1.y + oy;
    const sample = (sx: number, sy: number, ownerId: number, x: number, y: number) => {
      const ix = Math.round(sx),
        iy = Math.round(sy);
      if (ix < 0 || iy < 0 || ix >= cw || iy >= ch) return;
      const si = iy * cw + ix;
      if (owner[si] !== ownerId) return;
      const c = basePal[si] ?? -1;
      if (c >= 0) pal[y * cw + x] = c + darkAdd;
    };
    for (let y = 0; y < ch; y++)
      for (let x = 0; x < cw; x++) {
        // Upper segment: inverse rotation about the proximal joint (the part may be shifted with the body).
        const dx = x - ax,
          dy = y - ay,
          rx = dx * cosA + dy * sinA,
          ry = -dx * sinA + dy * cosA,
          sx = prox.x + rx / scale,
          sy = prox.y + ry / scale;
        sample(sx, sy, uOwner, x, y);
        // Lower segment: undo the bend about the moved distal joint, then the upper rotation, then the scale.
        const dx1 = x - d1x,
          dy1 = y - d1y,
          p1x = d1x + dx1 * cosB + dy1 * sinB,
          p1y = d1y - dx1 * sinB + dy1 * cosB,
          dx2 = p1x - ox - prox.x,
          dy2 = p1y - oy - prox.y,
          rx2 = dx2 * cosA + dy2 * sinA,
          ry2 = -dx2 * sinA + dy2 * cosA,
          sx2 = prox.x + rx2 / scale,
          sy2 = prox.y + ry2 / scale;
        sample(sx2, sy2, lOwner, x, y);
      }
  };

  const renderPlan = (plan: FramePlan): Img | null => {
    const pal = new Int32Array(cw * ch).fill(-1);
    for (const p of plan.behind) drawPart(pal, p);
    // Torso and head shift by the body offset; walk arms carry the same offset, strike limbs keep their anchors.
    const bodyDx = Math.round(plan.bodyDx),
      bodyDy = Math.round(plan.bodyDy);
    for (let i = 0; i < cw * ch; i++) {
      const o = owner[i] ?? -1;
      if (o !== P_TORSO && o !== P_HEAD) continue;
      const x = (i % cw) + bodyDx,
        y = Math.floor(i / cw) + bodyDy;
      if (x < 0 || x >= cw || y < 0 || y >= ch) continue;
      pal[y * cw + x] = basePal[i] ?? -1;
    }
    for (const p of plan.front) drawPart(pal, p);
    // Cells a moved arm uncovered inside the torso capsule take the nearest torso colour.
    if (torsoCells.length)
      for (let y = 0; y < ch; y++)
        for (let x = 0; x < cw; x++) {
          const i = y * cw + x;
          if ((pal[i] ?? -1) >= 0) continue;
          if (!(ARM_OWNERS as readonly number[]).includes(owner[i] ?? -1)) continue;
          if (segDist(x, y, sh, hip) > rTorso) continue;
          let best = -1,
            bd = Infinity;
          for (const t of torsoCells) {
            const d = (t.x - x) ** 2 + (t.y - y) ** 2;
            if (d < bd) {
              bd = d;
              best = t.c;
            }
          }
          if (best >= 0) pal[i] = best;
        }
    const grid = pal;
    // Shift down so the lowest pixel is on the bottom row, then outline.
    let maxY = -1;
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) if ((grid[y * cw + x] ?? -1) >= 0 && y > maxY) maxY = y;
    if (maxY < 0) return null;
    const dy = ch - 1 - maxY,
      placed = new Int32Array(cw * ch).fill(-1);
    for (let y = 0; y < ch; y++) {
      const ny = y + dy;
      if (ny < 0 || ny >= ch) continue; // clipped content leaves a top-edge pixel for the gate to catch
      for (let x = 0; x < cw; x++) {
        const c = grid[y * cw + x] ?? -1;
        if (c >= 0) placed[ny * cw + x] = c;
      }
    }
    return outlineCells(placed, cw, ch, rgbExt, centersExt, true);
  };

  // Side walk/strike parts; a reused far limb keeps its dark palette and is drawn behind the torso.
  const sideLeg = (near: boolean, a: number, bend: number): DrawPart => ({
    kind: "leg",
    source: near ? legNear : farLeg,
    a,
    bend,
    scale: 1,
    dark: near ? false : farLegDark,
  });
  const sideArm = (near: boolean, a: number, bend: number, scale = 1): DrawPart => ({
    kind: "arm",
    source: near ? armNear : farArm,
    a,
    bend,
    scale,
    dark: near ? false : farArmDark,
  });
  // Front-view parts (no depth order): legs behind torso, arms in front.
  const legLen = (s: Side) => dist(s === "L" ? Jc.lHip : Jc.rHip, s === "L" ? Jc.lAn : Jc.rAn);
  const legScale = (s: Side, lift: number) => {
    const len = legLen(s);
    return len > 0 ? Math.max(0.1, 1 - lift / len) : 1;
  };
  const frontLeg = (s: Side, lift = 0): DrawPart => ({
    kind: "leg",
    source: s,
    a: 0,
    bend: 0,
    scale: lift ? legScale(s, lift) : 1,
    dark: false,
  });
  const frontArm = (s: Side, a = 0, bend = 0, scale = 1, dx = 0, dy = 0): DrawPart => ({
    kind: "arm",
    source: s,
    a,
    bend,
    scale,
    dark: false,
    dx,
    dy,
  });
  const outward = (s: Side) => {
    const own = s === "L" ? Jc.lSh : Jc.rSh,
      otherSh = s === "L" ? Jc.rSh : Jc.lSh;
    return own.x > otherSh.x ? -8 : 8;
  };
  const frontNearArm: Side = Jc.lSh.x > Jc.rSh.x ? "L" : "R";
  const frontOtherArm = other(frontNearArm);
  // 1 px toward the planted foot, decided from joint x positions (a back view swaps the picture sides).
  const toward = (s: Side) => {
    const footX = s === "L" ? Jc.lAn.x : Jc.rAn.x;
    const d = footX - hip.x;
    if (d !== 0) return d > 0 ? 1 : -1;
    const otherX = s === "L" ? Jc.rAn.x : Jc.lAn.x;
    return otherX > footX ? -1 : 1;
  };
  // Strike arm aims are absolute in screen degrees (down = 90, +x = 0): the strike is the same pose whatever the
  // picture's arms were doing, so the delta from the arm's current direction is what the rig rotates by.
  const armAim = (s: Side, targetDeg: number) => {
    const prox = s === "L" ? Jc.lSh : Jc.rSh,
      distal = s === "L" ? Jc.lWr : Jc.rWr;
    return targetDeg - (Math.atan2(distal.y - prox.y, distal.x - prox.x) * 180) / Math.PI;
  };
  // Scale the aimed strike arm so the wrist plus a 0.06*H hand allowance stays 2 px inside the cell's side edge.
  const strikeArmScale = (s: Side, targetDeg: number) => {
    const prox = s === "L" ? Jc.lSh : Jc.rSh,
      distal = s === "L" ? Jc.lWr : Jc.rWr,
      len = dist(prox, distal) + 0.06 * H,
      dx = Math.cos(rad(targetDeg));
    if (!dx) return 1;
    const limit = dx > 0 ? cw - 2 : 2,
      ex = prox.x + dx * len;
    if (dx > 0 ? ex <= limit : ex >= limit) return 1;
    const scale = (limit - prox.x) / (dx * len);
    return scale < 0.7 ? 1 : scale;
  };

  const plans: FramePlan[] = [];
  if (side) {
    // Walk: hips near/far +28/-28; 0/0 far knee bent 40; -28/+28; 0/0 near knee bent 40. Arms opposite, 22.
    // The trailing knee bends 15 in frames 0 and 2; the passing frames keep their 40 degree knee bend.
    plans.push(
      {
        behind: [sideLeg(false, -28, 0), sideArm(false, 22, 0)],
        front: [sideLeg(true, 28, 15), sideArm(true, -22, 0)],
        bodyDx: 0,
        bodyDy: 0,
      },
      {
        behind: [sideLeg(false, 0, 40), sideArm(false, 0, 0)],
        front: [sideLeg(true, 0, 0), sideArm(true, 0, 0)],
        bodyDx: 0,
        bodyDy: 0,
      },
      {
        behind: [sideLeg(false, 28, 15), sideArm(false, -22, 0)],
        front: [sideLeg(true, -28, 0), sideArm(true, 22, 0)],
        bodyDx: 0,
        bodyDy: 0,
      },
      {
        behind: [sideLeg(false, 0, 0), sideArm(false, 0, 0)],
        front: [sideLeg(true, 0, 40), sideArm(true, 0, 0)],
        bodyDx: 0,
        bodyDy: 0,
      },
    );
    // Strike, near arm: 35 back with elbow 70; straight horizontal toward +x, body 1 px forward; 45.
    const strike = (target: number, bend: number, bodyDx: number): FramePlan => ({
      behind: [sideLeg(false, 0, 0), sideArm(false, 0, 0)],
      front: [sideLeg(true, 0, 0), sideArm(true, armAim(armNear, target), bend, strikeArmScale(armNear, target))],
      bodyDx,
      bodyDy: 0,
    });
    plans.push(strike(125, -70, 0), strike(0, 0, 1), strike(45, 0, 0));
  } else {
    // Front walk: one leg lifted, body 1 px toward the planted foot and 1 px down, opposite arm scaled 0.85;
    // neutral, mirrored, neutral. Arms carry the body offset so the shoulders stay attached; feet stay planted.
    const neutralWalk = (): FramePlan => ({
      behind: [frontLeg("L"), frontLeg("R")],
      front: [frontArm("L", outward("L")), frontArm("R", outward("R"))],
      bodyDx: 0,
      bodyDy: 0,
    });
    const walk = (lifted: Side): FramePlan => {
      const planted = other(lifted),
        dx = toward(planted),
        dy = 1,
        lift = Math.round(Math.max(4, 0.22 * legLen(lifted))),
        arm = (s: Side) => frontArm(s, outward(s), 0, s === planted ? 0.85 : 1, dx, dy);
      return {
        behind: [frontLeg("L", lifted === "L" ? lift : 0), frontLeg("R", lifted === "R" ? lift : 0)],
        front: [arm("L"), arm("R")],
        bodyDx: dx,
        bodyDy: dy,
      };
    };
    plans.push(walk("L"), neutralWalk(), walk("R"), neutralWalk());
    // Strike, near arm (front view: the arm on the +x side).
    const strike = (target: number, bend: number, bodyDx: number): FramePlan => ({
      behind: [frontLeg("L"), frontLeg("R")],
      front: [
        frontArm(frontOtherArm, 0, 0),
        frontArm(frontNearArm, armAim(frontNearArm, target), bend, strikeArmScale(frontNearArm, target)),
      ],
      bodyDx,
      bodyDy: 0,
    });
    plans.push(strike(125, -70, 0), strike(0, 0, 1), strike(45, 0, 0));
  }
  // The still in a cell, placed the same way, for the walk-difference gate.
  const neutralPlan: FramePlan = side
    ? {
        behind: [sideLeg(false, 0, 0), sideArm(false, 0, 0)],
        front: [sideLeg(true, 0, 0), sideArm(true, 0, 0)],
        bodyDx: 0,
        bodyDy: 0,
      }
    : {
        behind: [frontLeg("L"), frontLeg("R")],
        front: [frontArm("L"), frontArm("R")],
        bodyDx: 0,
        bodyDy: 0,
      };
  const stillCell = renderPlan(neutralPlan);
  if (!stillCell) return { reason: "empty_frame" };

  const frames: Img[] = [];
  for (let i = 0; i < FRAMES; i++) {
    const plan = plans[i];
    if (!plan) return { reason: "empty_frame" };
    const frame = renderPlan(plan);
    if (!frame) return { reason: `empty_frame_${i}` };
    if (largestBlobFraction(frame) < 0.95) return { reason: `frame_detached_${i}` };
    if (touchesForbiddenEdge(frame)) return { reason: `frame_edge_${i}` };
    frames.push(frame);
  }
  for (const i of [0, 2] as const) {
    const frame = frames[i];
    if (!frame || diffFraction(frame, stillCell) < 0.03) return { reason: `walk_diff_${i}` };
  }
  return { still, frames };
}
