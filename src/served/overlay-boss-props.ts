// Pixel grids, palettes and stateless prop painters for the chat boss entrances (boulders, frost, breath, roots,
// lanterns, water, steam, shouts). Positions come from elapsed time, so a silent close or reload leaves nothing.
import { ctx, height, size, switches, width } from "./overlay-stage.ts";
import { recoloredFrame } from "./recolor-cache.ts";
import type { Sprite } from "./overlay-sprites.ts";
import { drawGrid } from "./pixels.ts";
import type { Frame } from "./pixels.ts";
import {
  BEAT_SHADOW_A,
  BEAT_SHADOW_RAMP_MS,
  BEAT_SHADOW_W,
  BEAT_TIMES,
  FREEZE_END,
  SETTLE_END,
  clamp01,
  frac,
} from "./overlay-boss-rules.ts";

export const scaleK = () => Math.max(0.8, Math.min(1.3, size / 60));
export const cellPx = () => Math.max(2, Math.round(size / 16));

export type BossMetrics = {
  h0: number;
  rawW: number;
  cellW: number;
  cellH: number;
  centerX: number;
  bottomY: number;
  scale: number;
  bodyW: number;
  bodyH: number;
  top: number;
};

export type BodyGhost = { x: number; feetY: number; alpha: number };
export type BodyLayout = {
  draw: boolean;
  x: number;
  feetY: number;
  clipFloor: number | null;
  clipLens: { cx: number; halfW: number; top: number; bottom: number } | null;
  frame: Frame | null;
  tinted: boolean;
  alpha: number;
  ghosts: BodyGhost[];
};

// ---------- pixel grids (Taste Decision 3) ----------
export const BOULDER_ROWS = [
  "...KKKKKK...",
  "..KGGLLMMK..",
  ".KGGGLLMMMK.",
  "KLGLLLMMMMDK",
  "KLLLLMMMMMDK",
  "KLLMMMMKMMDK",
  "KMMMMMKMMDDK",
  ".KMMMMMMDDK.",
  "..KDDDDDDK..",
  "...KKKKKK...",
];
export const BOULDER_COLORS: Record<string, string> = {
  K: "#1c1917",
  L: "#a8a29e",
  M: "#78716c",
  D: "#57534e",
  G: "#65803a",
};
export const BULGE_ROWS = [
  "......KKKKKKKK......",
  "...KKKGGGGGGGGKKK...",
  "..KGGGLGGLGGLGGGGK..",
  ".KTTTTGGGGGGGGTTTTK.",
  "WTTWTTTTWTTTTWTTWTTW",
];
export const BULGE_COLORS: Record<string, string> = {
  K: "#052e2b",
  G: "#166534",
  L: "#4ade80",
  T: "#0f766e",
  W: "#ccfbf1",
};
export const LANTERN_ROWS = [
  "..KKK..",
  ".KRRRK.",
  "KRYYYRK",
  "KRYWYRK",
  "KDDDDDK",
  "KRYWYRK",
  "KRYYYRK",
  ".KRRRK.",
  "..KKK..",
  "...R...",
];
export const LANTERN_COLORS: Record<string, string> = {
  K: "#1c0a0a",
  R: "#dc2626",
  Y: "#fbbf24",
  W: "#fef3c7",
  D: "#991b1b",
};
export const ROOT_ROWS = [
  "....KK.",
  "...KLK.",
  "...KMK.",
  "..KLMK.",
  "..KLMK.",
  ".KLMMK.",
  ".KLMMDK",
  "KLMMDDK",
  "KLMMDDK",
  "KLMMDDK",
];
export const ROOT_COLORS: Record<string, string> = {
  K: "#17100c",
  L: "#8a6a4f",
  M: "#5c4332",
  D: "#3d2b20",
};
export const PUFF_ROWS = [".WWWW.", "WWWWWS", "WWWWSS", "WWSSSS", ".SSSS."];
export const PUFF_COLORS: Record<string, string> = {
  W: "#f1f5f9",
  S: "#cbd5e1",
};
export const LEAF_ROWS = ["LM.", ".MD"];
export const LEAF_COLORS: Record<string, string> = {
  L: "#a3e635",
  M: "#65a30d",
  D: "#3f6212",
};
export const CHUNK_PALETTES: Readonly<Record<string, Record<string, string>>> = {
  golem: { K: "#0f172a", L: "#a8a29e", M: "#78716c", D: "#65803a" },
  "frost-dragon": { K: "#0f172a", L: "#ffffff", M: "#bae6fd", D: "#38bdf8" },
  "ancient-treant": { K: "#0f172a", L: "#8a6a4f", M: "#5c4332", D: "#3d2b20" },
  "bronze-giant": { K: "#0f172a", L: "#fcd34d", M: "#b45309", D: "#57534e" },
};

function fillSquare(x: number, y: number, w: number, h: number, color: string, alpha = 1) {
  ctx.save();
  if (alpha !== 1) ctx.globalAlpha *= alpha;
  ctx.fillStyle = color;
  ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
  ctx.restore();
}

/** The fallback drop's growing three-row shadow. */
export function drawDropShadow(m: BossMetrics, place: number, floorY: number, elapsed: number) {
  if (elapsed < (BEAT_TIMES[0] ?? 0) || elapsed >= SETTLE_END) return;
  let fracW = 0;
  let alpha = 0;
  for (let i = 0; i < BEAT_TIMES.length; i++) {
    const at = BEAT_TIMES[i] ?? 0;
    const prevW = i === 0 ? 0 : (BEAT_SHADOW_W[i - 1] ?? 0);
    const prevA = i === 0 ? 0 : (BEAT_SHADOW_A[i - 1] ?? 0);
    const targetW = BEAT_SHADOW_W[i] ?? 0;
    const targetA = BEAT_SHADOW_A[i] ?? 0;
    if (elapsed < at) break;
    const t = clamp01((elapsed - at) / BEAT_SHADOW_RAMP_MS);
    fracW = prevW + (targetW - prevW) * t;
    alpha = prevA + (targetA - prevA) * t;
    if (t >= 1) {
      fracW = targetW;
      alpha = targetA;
    }
  }
  if (elapsed >= FREEZE_END) alpha *= 1 - clamp01((elapsed - FREEZE_END) / (SETTLE_END - FREEZE_END));
  if (alpha <= 0 || fracW <= 0) return;
  const c = cellPx();
  const snap2 = (v: number) => Math.round(v / (2 * c)) * (2 * c);
  const fullW = snap2(fracW * m.bodyW);
  const sideW = snap2(fullW * 0.7);
  const top = Math.round(floorY - 2 * c);
  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.fillStyle = "rgb(9,12,18)";
  const rows: [number, number][] = [
    [top, sideW],
    [top + c, fullW],
    [top + 2 * c, sideW],
  ];
  for (const [y, w] of rows) ctx.fillRect(Math.round(place - w / 2), y, w, c);
  ctx.restore();
}

// ---------- golem ----------
export const GOLEM_BOULDER_SPECS: readonly { cellMul: number; xOff: number; hAbove: number; at: number }[] = [
  { cellMul: 1.5, xOff: -0.28, hAbove: 0, at: 300 },
  { cellMul: 1.5, xOff: 0.3, hAbove: 0, at: 800 },
  { cellMul: 2, xOff: 0, hAbove: 0, at: 1250 },
  { cellMul: 2, xOff: -0.14, hAbove: 0.2, at: 1650 },
  { cellMul: 2.5, xOff: 0.08, hAbove: 0.34, at: 2000 },
];

export type BoulderPlacement = { cell: number; cx: number; underside: number; top: number; left: number };

/** Where the five golem boulders sit at rest (the heap): cell, center x, underside y, top y, left x. */
export function golemHeap(m: BossMetrics, place: number, floorY: number): BoulderPlacement[] {
  const c = cellPx();
  return GOLEM_BOULDER_SPECS.map((spec) => {
    const cell = Math.round(spec.cellMul * c);
    const cx = Math.round(place + spec.xOff * m.bodyW);
    const underside = Math.round(floorY - spec.hAbove * m.bodyH);
    return { cell, cx, underside, top: underside - BOULDER_ROWS.length * cell, left: cx - 6 * cell };
  });
}

export function drawGolemProps(m: BossMetrics, place: number, floorY: number, elapsed: number) {
  if (elapsed >= 2600) return;
  const c = cellPx();
  const heap = golemHeap(m, place, floorY);
  const shake =
    switches.overlayFx && elapsed >= 2400 && elapsed < 2600
      ? Math.floor((elapsed - 2400) / 50) % 2 === 0
        ? -c
        : c
      : 0;
  // Crack glow behind and between the boulders, five 100 ms steps during the hush.
  if (switches.overlayFx && elapsed >= 2060) {
    const step = Math.min(4, Math.floor((elapsed - 2060) / 100));
    const shown = step + 1;
    const glowC = 2 * c;
    for (let i = 0; i < 7; i++) {
      if (i >= shown) break;
      const bx = place + (-0.42 + (0.84 * i) / 6) * m.bodyW;
      const by = floorY - 0.5 * c - (i % 2) * 2 * c - 3 * c;
      fillSquare(bx - c, by - c, glowC, glowC, "#f97316");
      fillSquare(bx - c / 2, by - c / 2, c, c, "#fde047");
    }
    const lightW = 1.2 * m.bodyW;
    const lightH = 3 * c;
    const a = 0.35 * ((step + 1) / 5);
    fillSquare(place - lightW / 2, floorY - lightH, lightW, lightH, "#f97316", a);
  }
  for (let i = 0; i < GOLEM_BOULDER_SPECS.length; i++) {
    const spec = GOLEM_BOULDER_SPECS[i];
    const hp = heap[i];
    if (!spec || !hp) continue;
    const startAt = spec.at - 250;
    if (elapsed < startAt) continue;
    const startUnderside = -BOULDER_ROWS.length * hp.cell;
    let underside = hp.underside;
    if (elapsed < spec.at) {
      const t = clamp01((elapsed - startAt) / 250);
      underside = Math.round(startUnderside + (hp.underside - startUnderside) * t * t);
    }
    drawGrid(
      ctx,
      BOULDER_ROWS,
      BOULDER_COLORS,
      Math.round(hp.left + shake),
      Math.round(underside - BOULDER_ROWS.length * hp.cell),
      hp.cell,
    );
  }
}

// ---------- frost dragon ----------
const FLYOVER_START = 250;
const FLYOVER_END = 1250;

export function drawDragonFlyover(sprite: Sprite | undefined, m: BossMetrics, elapsed: number) {
  if (!switches.overlayFx || elapsed < FLYOVER_START || elapsed >= FLYOVER_END) return;
  if (!sprite?.loaded) return;
  const walk = sprite.animations.walk?.length ? sprite.animations.walk : sprite.frames;
  const frame = walk[Math.floor(elapsed / 120) % walk.length];
  if (!frame) return;
  const img = recoloredFrame(sprite.image, frame, "", "brightness(0.15)");
  if (!img) return;
  const p = clamp01((elapsed - FLYOVER_START) / (FLYOVER_END - FLYOVER_START));
  const half = m.bodyW;
  const cx = -half + p * (width + 2 * half);
  const feetY = Math.round(0.44 * height);
  const scale = 2 * m.scale;
  ctx.save();
  ctx.globalAlpha *= 0.7;
  ctx.imageSmoothingEnabled = false;
  ctx.translate(Math.round(cx), feetY);
  ctx.scale(scale, scale);
  ctx.drawImage(img, 0, 0, img.width, img.height, -m.centerX, -m.bottomY, frame.w, frame.h);
  ctx.restore();
}

export function drawDragonFrost(m: BossMetrics, place: number, floorY: number, elapsed: number) {
  if (!switches.overlayFx || elapsed < 900 || elapsed >= 4750) return;
  const c = cellPx();
  const grow = clamp01((elapsed - 900) / 1000);
  const cols = Math.min(160, Math.max(1, Math.ceil(width / c)));
  const colW = width / cols;
  const leftReach = place * grow;
  const rightReach = place + (width - place) * grow;
  const melt = elapsed >= 4250 ? clamp01((elapsed - 4250) / 500) : 0;
  if (melt >= 1) return;
  const topRowY = floorY - 2 * c + melt * c;
  const lowRowY = floorY - c + melt * c;
  for (let i = 0; i < cols; i++) {
    const x = i * colW;
    const center = x + colW / 2;
    const leftSide = center < place;
    const reach = leftSide ? leftReach : rightReach;
    if (leftSide ? x >= reach && center > reach : x > reach) continue;
    const cx = Math.round(x);
    const w = Math.max(1, Math.round(colW));
    if (melt < 0.5) fillSquare(cx, topRowY, w, c, "#e0f2fe", 1 - melt * 2);
    fillSquare(cx, lowRowY, w, c, "#7dd3fc", 1 - melt);
    if (i % 3 === 0) {
      const spikeH = (1 + ((i / 3) % 4)) * c;
      fillSquare(cx, topRowY - spikeH, w, spikeH, "#bae6fd");
    }
  }
}

export function drawDragonJet(m: BossMetrics, place: number, floorY: number, elapsed: number) {
  if (!switches.overlayFx || elapsed < 3250 || elapsed >= 4000) return;
  const c = cellPx();
  const fade = elapsed >= 3850 ? 1 - clamp01((elapsed - 3850) / 150) : 1;
  if (fade <= 0) return;
  const cutX = place - 0.5 * m.bodyW;
  const cutY = floorY - 0.385 * m.bodyH;
  const floorX = place - 0.85 * m.bodyW;
  const frontP = clamp01((elapsed - 3250) / 450);
  const frontX = floorX * (1 - frontP);
  const step = 2 * c;
  // Stepped diagonal from the sprite's cut edge down to the floor.
  const diagSteps = Math.max(1, Math.ceil((cutX - floorX) / step));
  for (let i = 0; i <= diagSteps; i++) {
    const t = i / diagSteps;
    const x = cutX + (floorX - cutX) * t;
    const y = cutY + (floorY - cutY) * t;
    const sx = Math.round(x - step / 2);
    const sy = Math.round(y - step / 2);
    fillSquare(sx, sy - c, step, step, "#38bdf8", fade * 0.9);
    fillSquare(sx, sy, step, c, "#bae6fd", fade);
    fillSquare(sx + c / 2, sy, c, c, "#ffffff", fade);
  }
  // Horizontal breath along the floor, tapering from 10c near the dragon to 4c at the far edge.
  const span = Math.max(1, floorX - frontX);
  const segs = Math.min(40, Math.max(1, Math.ceil(span / (2 * c))));
  for (let i = 0; i < segs; i++) {
    const t = i / Math.max(1, segs - 1);
    const x = frontX + span * t;
    const w = Math.max(c, span / segs + 1);
    const h = Math.round((4 * c + 6 * c * ((x - 0) / Math.max(1, floorX))) / c) * c;
    fillSquare(x, floorY - 2 * c, w, 2 * c, "#ffffff", fade);
    fillSquare(x, floorY - 4 * c, w, 2 * c, "#bae6fd", fade);
    if (h >= 6 * c) fillSquare(x, floorY - 6 * c, w, 2 * c, "#bae6fd", fade);
    if (i % 2 === 0) {
      const outerH = Math.max(c, h - 6 * c);
      fillSquare(x, floorY - 6 * c - outerH, w, outerH, "#38bdf8", fade * 0.85);
    }
  }
}

// ---------- shared shout arcs ----------
export type ShoutArcSpec = {
  elapsed: number;
  starts: readonly number[];
  color: string;
  cx: number;
  cy: number | readonly number[];
  k: number;
  c: number;
  lifeMs?: number;
  maxSquares?: number;
};

export function drawShoutArcs(spec: ShoutArcSpec) {
  const life = spec.lifeMs ?? 500;
  const max = spec.maxSquares ?? 21;
  let drawn = 0;
  for (let a = 0; a < spec.starts.length; a++) {
    const start = spec.starts[a] ?? 0;
    const age = spec.elapsed - start;
    if (age < 0 || age >= life) continue;
    const p = age / life;
    const radius = (40 + 220 * p) * spec.k;
    const alpha = 0.9 * (1 - p);
    // as: when cy is a plain number the Array.isArray branch is false
    const cy = Array.isArray(spec.cy) ? (spec.cy[a] ?? spec.cy[spec.cy.length - 1] ?? 0) : (spec.cy as number);
    for (let i = 0; i < 7; i++) {
      if (drawn >= max) break;
      const deg = 150 + (60 * i) / 6;
      const rad = (deg * Math.PI) / 180;
      const x = Math.round((spec.cx + Math.cos(rad) * radius) / spec.c) * spec.c;
      const y = Math.round((cy + Math.sin(rad) * radius) / spec.c) * spec.c;
      fillSquare(x - spec.c, y - spec.c, 2 * spec.c, 2 * spec.c, spec.color, alpha);
      drawn++;
    }
  }
}

// ---------- ancient treant ----------
export function drawTreantCracks(place: number, floorY: number, elapsed: number) {
  if (!switches.overlayFx || elapsed < 0 || elapsed > 1000) return;
  const c = cellPx();
  const p = clamp01(elapsed / 1000);
  const cells = Math.min(120, Math.max(2, Math.floor(width / c)));
  const half = Math.floor(cells / 2);
  for (let i = 0; i < half; i++) {
    const leftX = i * c;
    const rightX = width - (i + 1) * c;
    if (leftX > place * p) continue;
    if (rightX < place + (width - place) * (1 - p)) continue;
    const step = i % 3 === 0 ? 0 : i % 3 === 1 ? c : 2 * c;
    const colorL = i % 4 === 0 ? "#84cc16" : "#1c1410";
    const colorR = (half - 1 - i) % 4 === 0 ? "#84cc16" : "#1c1410";
    fillSquare(leftX, floorY + step, c, c, colorL);
    fillSquare(rightX, floorY + step, c, c, colorR);
  }
}

export const ROOT_STRIPS = 6;
/** Strip order: farthest from place first. */
export const treantStripOrder = (place: number) =>
  Array.from({ length: ROOT_STRIPS }, (_, i) => i).sort((a, b) => {
    const stripW = width / ROOT_STRIPS;
    const da = Math.abs((a + 0.5) * stripW - place);
    const db = Math.abs((b + 0.5) * stripW - place);
    return db - da;
  });
export const treantStripAt = (place: number, step: number) => treantStripOrder(place)[step] ?? 0;
export const treantStripMid = (idx: number) => ((idx + 0.5) * width) / ROOT_STRIPS;
type Root = { x: number; mirror: number; order: number };
const treantRoots: Root[] = [];
export function spawnTreantRoot(x: number, _strip: number, mirror: number, order: number) {
  if (treantRoots.length >= 12) return;
  treantRoots.push({ x, mirror, order });
}
export function clearProps() {
  treantRoots.length = 0;
}
export function drawTreantRoots(floorY: number, elapsed: number) {
  if (!switches.overlayFx || elapsed < 700 || elapsed >= 1900) return;
  const c = cellPx();
  const sink = elapsed >= 1750 ? clamp01((elapsed - 1750) / 150) : 0;
  for (const r of treantRoots) {
    const startAt = 700 + r.order * 180;
    if (elapsed < startAt) continue;
    const grow = clamp01((elapsed - startAt) / 120);
    if (grow <= 0) continue;
    const height = ROOT_ROWS.length * c * grow;
    const x = Math.round(r.x - 3.5 * c);
    const base = Math.round(floorY + sink * height);
    ctx.save();
    ctx.beginPath();
    ctx.rect(x - c, base - height - c, 9 * c, height + c);
    ctx.clip();
    ctx.translate(Math.round(x + 3.5 * c), Math.round(base));
    if (r.mirror) ctx.scale(-1, 1);
    drawGrid(ctx, ROOT_ROWS, ROOT_COLORS, Math.round(-3.5 * c), Math.round(-height), c);
    ctx.restore();
  }
}
export function drawTreantMound(m: BossMetrics, place: number, floorY: number, elapsed: number) {
  if (elapsed < 2300 || elapsed >= 4700) return;
  const c = cellPx();
  const w = 1.1 * m.bodyW;
  const h = 3 * c;
  fillSquare(place - w / 2, floorY - h, w, h, "#3d2b20");
  fillSquare(place - w * 0.35, floorY - h - c / 2, w * 0.7, c / 2, "#5c4332");
}
const TREANT_LEAF_FALL_START = 4650;
const TREANT_LEAF_FALL_MS = 500;
function drawTreantLeafHalf(m: BossMetrics, place: number, floorY: number, elapsed: number, front: boolean) {
  if (!switches.overlayFx || elapsed < 2300 || elapsed >= TREANT_LEAF_FALL_START + TREANT_LEAF_FALL_MS) return;
  const c = cellPx();
  const count = 24;
  const fallT =
    elapsed > TREANT_LEAF_FALL_START ? clamp01((elapsed - TREANT_LEAF_FALL_START) / TREANT_LEAF_FALL_MS) : 0;
  const alpha = 1 - fallT;
  for (let i = front ? 1 : 0; i < count; i += 2) {
    const phase = (elapsed - 2300) / 1400 + i / count;
    const angle = phase * Math.PI * 2;
    const spread = 0.75 * m.bodyW * 0.5;
    const heightFrac = (i + 0.5) / count;
    const cx = place + Math.cos(angle) * spread;
    const cy = floorY - heightFrac * m.bodyH + Math.sin(angle) * 0.06 * m.bodyH;
    const y = cy + fallT * fallT * Math.max(0, floorY - cy);
    drawLeaf(cx, y, c, alpha);
  }
}
export function drawTreantLeaves(m: BossMetrics, place: number, floorY: number, elapsed: number) {
  drawTreantLeafHalf(m, place, floorY, elapsed, false);
}
export function drawTreantLeavesFront(m: BossMetrics, place: number, floorY: number, elapsed: number) {
  drawTreantLeafHalf(m, place, floorY, elapsed, true);
}
function drawLeaf(cx: number, cy: number, c: number, alpha: number) {
  ctx.save();
  ctx.globalAlpha *= alpha;
  drawGrid(ctx, LEAF_ROWS, LEAF_COLORS, Math.round(cx), Math.round(cy), c);
  ctx.restore();
}
export function drawTreantSplinters(place: number, floorY: number, elapsed: number) {
  if (!switches.overlayFx || elapsed < 4230 || elapsed >= 4700) return;
  const c = cellPx();
  const p = clamp01((elapsed - 4230) / 470);
  for (let i = 0; i < 20; i++) {
    const vx = -220 - frac(i, 1) * 380;
    const vy = -180 - frac(i, 2) * 280;
    const x = place + (vx * p * 470) / 1000;
    const y = floorY - 0.3 * c + (vy * p * 470) / 1000 + 0.5 * 900 * (p * 0.47) * (p * 0.47);
    fillSquare(x, y, c, c, i % 2 ? "#8a6a4f" : "#d6b08c", 1 - p * 0.5);
  }
}

// ---------- shuten oni ----------
export const ONI_LANTERNS: readonly { at: number; xFrac: number; atPlace: boolean }[] = [
  { at: 300, xFrac: 0.12, atPlace: false },
  { at: 600, xFrac: 0.28, atPlace: false },
  { at: 900, xFrac: 0.44, atPlace: false },
  { at: 1200, xFrac: 0.6, atPlace: false },
  { at: 1500, xFrac: 0, atPlace: true },
];
export function drawOniProps(m: BossMetrics, place: number, floorY: number, elapsed: number) {
  const c = cellPx();
  const k = scaleK();
  for (const l of ONI_LANTERNS) {
    if (!switches.overlayFx) break;
    if (elapsed < l.at || elapsed >= 2000) continue;
    const age = elapsed - l.at;
    const step = age < 60 ? 1 : 2;
    const x = l.atPlace ? place : width * l.xFrac;
    const underside = l.atPlace ? m.top - 20 * k : floorY - 200 * k;
    if (step >= 2) {
      ctx.save();
      const baseAlpha = ctx.globalAlpha;
      ctx.fillStyle = "#f59e0b";
      ctx.globalAlpha = baseAlpha * 0.1;
      ctx.fillRect(Math.round(x - 9 * c), Math.round(underside - 5 * c), 18 * c, 18 * c);
      ctx.globalAlpha = baseAlpha * 0.18;
      ctx.fillRect(Math.round(x - 6 * c), Math.round(underside - 5 * c), 12 * c, 12 * c);
      ctx.restore();
      drawGrid(ctx, LANTERN_ROWS, LANTERN_COLORS, Math.round(x - 3.5 * c), Math.round(underside - 10 * c), c);
    } else {
      ctx.save();
      ctx.globalAlpha *= 0.18;
      ctx.fillStyle = "#f59e0b";
      ctx.fillRect(Math.round(x - 6 * c), Math.round(underside - 5 * c), 12 * c, 12 * c);
      ctx.restore();
      // First 60 ms: the lower half of the lantern shows, hanging from the same underside.
      ctx.save();
      ctx.beginPath();
      ctx.rect(Math.round(x - 3.5 * c), Math.round(underside - 5 * c), 7 * c, 5 * c);
      ctx.clip();
      drawGrid(ctx, LANTERN_ROWS, LANTERN_COLORS, Math.round(x - 3.5 * c), Math.round(underside - 10 * c), c);
      ctx.restore();
    }
  }
  // Slash line 1900-2500, then lens at place 2500-3000.
  if (elapsed >= 1900 && elapsed < 2500) {
    drawOniLine(m, place, floorY, elapsed);
  }
  if (elapsed >= 2500 && elapsed < 3000) {
    drawOniLens(m, place, floorY, elapsed);
    if (switches.overlayFx) drawOniSplits(place, floorY, m, elapsed);
  }
}
function oniLineY(m: BossMetrics, floorY: number, x: number) {
  const leftY = floorY - 0.1 * m.bodyH;
  const rightY = floorY - 0.6 * m.bodyH;
  const t = width > 0 ? clamp01(x / width) : 0;
  return leftY + (rightY - leftY) * t;
}
function drawOniLine(m: BossMetrics, place: number, floorY: number, elapsed: number) {
  const c = cellPx();
  const p = clamp01((elapsed - 1900) / 100);
  const headX = width - p * width;
  const core = elapsed < 2000;
  for (let x = Math.round(headX / c) * c; x < width; x += c) {
    const y = Math.round(oniLineY(m, floorY, x) / c) * c;
    fillSquare(x, y - c, c, c, "#ef4444");
    fillSquare(x, y, c, c, "#ef4444");
    if (core) fillSquare(x, y - c / 2, c, c, "#ffffff");
  }
  void place;
}
export function oniLensHalfWidth(m: BossMetrics, elapsed: number) {
  if (elapsed < 2500 || elapsed >= 3000) return 0;
  if (elapsed < 2580) return 0.75 * m.bodyW * clamp01((elapsed - 2500) / 80);
  if (elapsed < 2850) return 0.75 * m.bodyW;
  return 0.75 * m.bodyW * (1 - clamp01((elapsed - 2850) / 150));
}
function drawOniLens(m: BossMetrics, place: number, floorY: number, elapsed: number) {
  const c = cellPx();
  const half = oniLensHalfWidth(m, elapsed);
  if (half <= 0) {
    // after closing, a thin line remains until 3000
    if (elapsed < 3000) {
      const y = Math.round(oniLineY(m, floorY, place) / c) * c;
      fillSquare(place - 0.75 * m.bodyW, y - c, 1.5 * m.bodyW, 2 * c, "#ef4444");
    }
    return;
  }
  const top = m.top;
  const bottom = floorY;
  const cols = Math.max(1, Math.floor((half * 2) / (2 * c)));
  const colW = 2 * c;
  for (let i = 0; i < cols; i++) {
    const x = place - half + i * colW;
    const edge = i === 0 || i === cols - 1;
    fillSquare(x, top, colW, bottom - top, edge ? "#ef4444" : "#1c0508");
    if (edge && elapsed < 2580) fillSquare(x + c / 2, top, c, bottom - top, "#ffffff");
  }
}
export function drawOniSplits(place: number, floorY: number, m: BossMetrics, elapsed: number) {
  if (!switches.overlayFx || elapsed < 2500 || elapsed >= 3000) return;
  const c = cellPx();
  const p = clamp01((elapsed - 2500) / 500);
  for (let i = 0; i < 30; i++) {
    const dir = i % 2 === 0 ? -1 : 1;
    const sx = place + dir * (0.75 * m.bodyW + p * 300 * frac(i, 3));
    const sy = oniLineY(m, floorY, sx) + (frac(i, 4) - 0.5) * 4 * c;
    fillSquare(sx, sy, c, c, "#ef4444", 1 - p);
  }
}

// ---------- eight head serpent ----------
export function serpentBulgeX(place: number, elapsed: number) {
  const leftX = 0.06 * width;
  if (elapsed < 200 || elapsed >= 2500) return null;
  if (elapsed >= 2000) return place;
  if (elapsed < 1300) {
    const t = clamp01((elapsed - 200) / 1100);
    const ease = t * t * (3 - 2 * t);
    return width + (leftX - width) * ease;
  }
  const t = clamp01((elapsed - 1300) / 700);
  const ease = t * t * (3 - 2 * t);
  return leftX + (place - leftX) * ease;
}
export function drawSerpentProps(m: BossMetrics, place: number, floorY: number, elapsed: number) {
  const c = cellPx();
  const cell = 2 * c;
  const bx = serpentBulgeX(place, elapsed);
  if (bx !== null) {
    const hush = elapsed >= 2000 && elapsed < 2500;
    const bob = hush ? 0 : Math.floor(elapsed / 120) % 2 === 0 ? -c : c;
    const rows = hush ? 2 : BULGE_ROWS.length;
    const rowsShown = BULGE_ROWS.slice(BULGE_ROWS.length - rows);
    const w = BULGE_ROWS[0]?.length ?? 20;
    const left = Math.round(bx - (w * cell) / 2);
    const top = Math.round(floorY - rows * cell + bob);
    ctx.save();
    ctx.beginPath();
    ctx.rect(left - cell, top - cell, w * cell + 2 * cell, rows * cell + 2 * cell);
    ctx.clip();
    drawGrid(ctx, rowsShown, BULGE_COLORS, left, top, cell);
    ctx.restore();
    if (hush && switches.overlayFx) {
      for (let i = 0; i < 6; i++) {
        const deg = (i / 6) * Math.PI * 2;
        const rx = bx + Math.cos(deg) * 2.5 * cell;
        const ry = floorY + Math.sin(deg) * c;
        fillSquare(rx, ry, c, c, "#ccfbf1", 0.8);
      }
    }
  }
  // puddle after the eruption
  if (switches.overlayFx && elapsed >= 2500 && elapsed < 4750) {
    const dry = elapsed > 4250 ? clamp01((elapsed - 4250) / 500) : 0;
    const w = 1.2 * m.bodyW;
    fillSquare(place - w / 2, floorY - 2 * c, w, 2 * c * (1 - dry), "#2dd4bf", 0.5);
  }
  // water column 2500-3300
  if (switches.overlayFx && elapsed >= 2500 && elapsed < 3300) {
    let heightFrac: number;
    if (elapsed < 2680) heightFrac = 1.35 * clamp01((elapsed - 2500) / 180);
    else if (elapsed <= 3000) heightFrac = 1.35;
    else heightFrac = 1.35 * (1 - clamp01((elapsed - 3000) / 300));
    const colH = Math.max(0, heightFrac * m.bodyH);
    if (colH > 0) {
      const colW = 0.8 * m.bodyW;
      const cols = Math.max(1, Math.floor(colW / (2 * c)));
      const colCell = 2 * c;
      const left = place - colW / 2;
      const tick = Math.floor(elapsed / 60);
      for (let i = 0; i < cols; i++) {
        const x = left + i * colCell;
        const edge = i === 0 || i === cols - 1;
        const topOff = (frac(i + tick, 7) * 4 * c) | 0;
        const h = Math.max(0, colH - topOff);
        if (h <= 0) continue;
        const mid = i > 0 && i < cols - 1;
        fillSquare(x, floorY - h, colCell, h, edge ? "#0f766e" : "#2dd4bf", 0.85);
        if (mid) fillSquare(x, floorY - h, colCell, Math.min(2 * c, h), "#ccfbf1", 0.85);
      }
    }
  }
}
export function drawSerpentFoam(m: BossMetrics, place: number, floorY: number, elapsed: number) {
  if (!switches.overlayFx || elapsed < 2580 || elapsed >= 3300) return;
  const c = cellPx();
  const colH = Math.min(1.35 * m.bodyH, ((elapsed - 2580) / 420) * 1.35 * m.bodyH);
  const colW = 0.8 * m.bodyW;
  for (let i = 0; i < 10; i++) {
    const x = place - colW / 2 + frac(i, 11) * colW;
    const y = floorY - frac(i, 12) * colH;
    fillSquare(x, y, 2 * c, 2 * c, "#ccfbf1", 0.85);
  }
}

// ---------- bronze giant ----------
export function drawBronzeShock(m: BossMetrics, place: number, floorY: number, elapsed: number) {
  if (!switches.overlayFx || elapsed < 3230 || elapsed >= 3730) return;
  const c = cellPx();
  const originX = place - 0.7 * m.bodyW;
  const p = clamp01((elapsed - 3230) / 500);
  const leftFront = originX * (1 - p);
  const rightFront = originX + (width - originX) * p;
  const segW = 2 * c;
  for (let x = 0; x < width; x += segW) {
    if (x < leftFront || x > rightFront) continue;
    const farLeft = clamp01(x / Math.max(1, originX));
    const farRight = clamp01((width - x) / Math.max(1, width - originX));
    const far = Math.max(x < originX ? farLeft : 0, x > originX ? farRight : 0);
    const h = Math.round((8 * c + (3 * c - 8 * c) * far) / c) * c;
    fillSquare(x, floorY - h, segW, h, "#f97316", 0.55);
    if ((Math.floor(x / segW) + Math.floor(elapsed / 60)) % 2 === 0) {
      fillSquare(x, floorY - h, c, c, "#fbbf24");
      fillSquare(x + c, floorY - h + c, c, c, "#fed7aa");
    }
  }
}
export function drawBronzeSteam(m: BossMetrics, place: number, floorY: number, elapsed: number) {
  if (!switches.overlayFx || elapsed < 3300 || elapsed >= 4250) return;
  const c = cellPx();
  const bx = place + 0.3 * m.bodyW;
  const by = floorY - 0.7 * m.bodyH;
  for (let i = 0; i < 10; i++) {
    const born = 3300 + i * 95;
    const age = elapsed - born;
    if (age < 0 || age >= 950) continue;
    const p = age / 950;
    const cell = i % 2 === 0 ? c : 2 * c;
    const x = bx + (frac(i, 21) - 0.5) * 3 * c;
    const y = by - p * 90 * scaleK();
    ctx.save();
    ctx.globalAlpha *= 0.7 * (1 - p);
    drawGrid(ctx, PUFF_ROWS, PUFF_COLORS, Math.round(x), Math.round(y), cell);
    ctx.restore();
  }
}
