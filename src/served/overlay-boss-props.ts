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
  clipLens: { columns: { x: number; top: number; w: number; h: number }[] } | null;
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
export const BOULDER_GLOW_ROWS = [
  "............",
  "............",
  ".....F......",
  "....FY......",
  ".....FY..F..",
  "...F..YFY...",
  "..FYF.FY....",
  "....YF......",
  ".....F......",
  "............",
];
export const BOULDER_GLOW_COLORS: Record<string, string> = {
  F: "#f97316",
  Y: "#fde047",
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
  "ancient-treant": { K: "#3d2b20", L: "#d6b08c", M: "#8a6a4f", D: "#5c4332" },
  "bronze-giant": { K: "#0f172a", L: "#fcd34d", M: "#b45309", D: "#57534e" },
};

export function fillSquare(x: number, y: number, w: number, h: number, color: string, alpha = 1) {
  ctx.save();
  if (alpha !== 1) ctx.globalAlpha *= alpha;
  ctx.fillStyle = color;
  ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
  ctx.restore();
}

export type PixelGlowRing = readonly [share: number, color: string, alpha: number];

/** Stepped round pixel light: one rectangle per row, no gradient, blur or shadow. */
export function drawPixelGlow(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  cell: number,
  rings: readonly PixelGlowRing[],
  strength = 1,
  floorY?: number,
) {
  if (strength <= 0 || cell <= 0 || rx <= 0 || ry <= 0) return;
  ctx.save();
  const baseAlpha = ctx.globalAlpha;
  const cy0 = Math.round(cy);
  const floor = floorY === undefined ? undefined : Math.round(floorY);
  for (const ring of rings) {
    const [share, color, alpha] = ring;
    const rrx = rx * share;
    const rry = ry * share;
    const ringAlpha = alpha * strength;
    if (ringAlpha <= 0 || rrx <= 0 || rry <= 0) continue;
    const nRows = Math.ceil(rry / cell);
    for (let r = -nRows; r < nRows; r++) {
      const rowTop = cy0 + r * cell;
      const rowBot = rowTop + cell;
      if (floor !== undefined && rowTop >= floor) continue;
      const h = floor !== undefined ? Math.min(rowBot, floor) - rowTop : cell;
      if (h <= 0) continue;
      const v = (rowTop + cell / 2 - cy) / rry;
      if (Math.abs(v) >= 1) continue;
      const halfCells = Math.round((rrx * Math.sqrt(1 - v * v)) / cell);
      if (halfCells <= 0) continue;
      ctx.fillStyle = color;
      ctx.globalAlpha = baseAlpha * ringAlpha;
      ctx.fillRect(Math.round(cx - halfCells * cell), rowTop, halfCells * 2 * cell, h);
    }
  }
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
  { cellMul: 2, xOff: -0.16, hAbove: 0.2, at: 1650 },
  { cellMul: 2.5, xOff: 0.1, hAbove: 0.24, at: 2000 },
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
  const step = switches.overlayFx && elapsed >= 2060 ? Math.min(4, Math.floor((elapsed - 2060) / 100)) : -1;
  if (step >= 0) {
    const lightMul = (step + 1) / 5;
    drawPixelGlow(
      place,
      floorY - 20 * c,
      0.66 * m.bodyW,
      30 * c,
      2 * c,
      [
        [1, "#f97316", 0.15],
        [0.8, "#fb923c", 0.22],
        [0.64, "#fde047", 0.28],
      ],
      lightMul,
      floorY,
    );
    drawPixelGlow(
      place,
      floorY,
      0.8 * m.bodyW,
      4 * c,
      c,
      [
        [1, "#f97316", 0.2],
        [0.7, "#fb923c", 0.26],
      ],
      lightMul,
      floorY,
    );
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
    const left = Math.round(hp.left + shake);
    const top = Math.round(underside - BOULDER_ROWS.length * hp.cell);
    drawGrid(ctx, BOULDER_ROWS, BOULDER_COLORS, left, top, hp.cell);
    if (switches.overlayFx && elapsed >= 2060 + 100 * i) {
      drawGrid(ctx, BOULDER_GLOW_ROWS, BOULDER_GLOW_COLORS, left, top, hp.cell);
    }
  }
}

// ---------- frost dragon ----------
const FLYOVER_START = 250;
const FLYOVER_END = 1250;

export function drawDragonFlyover(sprite: Sprite | undefined, m: BossMetrics, elapsed: number) {
  if (!switches.overlayFx || elapsed < FLYOVER_START || elapsed >= FLYOVER_END) return;
  if (!sprite?.loaded) return;
  const attack = sprite.animations.attack?.length ? sprite.animations.attack : sprite.frames;
  const useFour = Math.floor(elapsed / 200) % 2 === 1;
  const frame = attack[Math.min(attack.length - 1, useFour ? 4 : 3)] ?? attack[0];
  if (!frame) return;
  const img = recoloredFrame(sprite.imageFor ? sprite.imageFor(frame) : sprite.image, frame, "", "brightness(0.15)");
  if (!img) return;
  const c = cellPx();
  const p = clamp01((elapsed - FLYOVER_START) / (FLYOVER_END - FLYOVER_START));
  const half = m.bodyW;
  const cx = -half + p * (width + 2 * half);
  const feetY = Math.round(0.44 * height - (useFour ? 3 * c : 0));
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
  const rightFront = width - (width - place) * grow;
  const melt = elapsed >= 4250 ? clamp01((elapsed - 4250) / 500) : 0;
  if (melt >= 1) return;
  const topRowY = floorY - 2 * c + melt * c;
  const lowRowY = floorY - c + melt * c;
  for (let i = 0; i < cols; i++) {
    const x = i * colW;
    const center = x + colW / 2;
    const leftSide = center < place;
    if (leftSide ? x >= leftReach && center > leftReach : x + colW <= rightFront) continue;
    const cx = Math.round(x);
    const w = Math.max(1, Math.round(x + colW) - cx);
    if (melt < 0.5) fillSquare(cx, topRowY, w, c, "#e0f2fe", 1 - melt * 2);
    fillSquare(cx, lowRowY, w, c, "#7dd3fc", 1 - melt);
    if (frac(i, 61) > 0.45) {
      const spikeH = (1 + Math.floor(frac(i, 62) * 6)) * c * (1 - melt);
      if (spikeH < 1) continue;
      fillSquare(cx, topRowY - spikeH / 2, w, spikeH / 2, "#bae6fd");
      fillSquare(center - c / 2, topRowY - spikeH, c, spikeH, "#bae6fd");
    }
  }
}

export function drawDragonJet(m: BossMetrics, place: number, floorY: number, elapsed: number) {
  if (!switches.overlayFx || elapsed < 3250 || elapsed >= 4000) return;
  const c = cellPx();
  const fade = elapsed >= 3850 ? 1 - clamp01((elapsed - 3850) / 150) : 1;
  if (fade <= 0) return;
  const F = Math.round(place - 0.85 * m.bodyW);
  const joinX = place - 0.51 * m.bodyW;
  const endX = Math.round(place - 0.47 * m.bodyW);
  if (elapsed < 3850) {
    for (let i = 0; F + i * c < endX; i++) {
      const x0 = F + i * c;
      const x1 = Math.min(endX, x0 + c);
      const w = x1 - x0;
      const xm = (x0 + x1) / 2;
      const u = joinX > F ? clamp01((xm - F) / (joinX - F)) : 1;
      const top = Math.round(floorY - 10 * c + (floorY - 0.5 * m.bodyH - (floorY - 10 * c)) * u);
      const bottom = Math.round(floorY + (floorY - 0.2 * m.bodyH - floorY) * u);
      if (bottom <= top) continue;
      fillSquare(x0, top, w, bottom - top, "#bae6fd", fade);
      const midTop = Math.round(top + (bottom - top) * (0.25 - 0.05 * u));
      const midBot = Math.round(top + (bottom - top) * (0.75 + 0.2 * u));
      if (midBot > midTop) fillSquare(x0, midTop, w, midBot - midTop, "#ffffff", fade);
      if (x1 <= joinX - 4 * c && frac(i + Math.floor(elapsed / 60), 63) > 0.5) {
        fillSquare(x0, top - c, w, c, "#38bdf8", fade);
        if (bottom + c <= floorY) fillSquare(x0, bottom, w, c, "#38bdf8", fade);
      }
    }
  }
  const frontP = clamp01((elapsed - 3250) / 450);
  const frontX = F * (1 - frontP);
  if (F > 0 && frontX < F) {
    const n = Math.max(1, Math.min(120, Math.ceil(F / (2 * c))));
    const frontIdx = Math.floor((frontX * n) / F);
    for (let i = 0; i < n; i++) {
      const x0 = Math.round((i * F) / n);
      const x1 = Math.round(((i + 1) * F) / n);
      if (x1 <= frontX) continue;
      const dist = i - frontIdx;
      const cut = dist === 0 ? 6 * c : dist === 1 ? 4 * c : dist === 2 ? 2 * c : 0;
      const xc = ((i + 0.5) * F) / n;
      const baseH = Math.round(4 * c + 6 * c * (xc / Math.max(1, F)));
      const h = Math.max(2 * c, baseH - cut);
      const drawX = Math.max(x0, Math.round(frontX));
      const w = x1 - drawX;
      if (w <= 0) continue;
      fillSquare(drawX, floorY - h, w, h, "#bae6fd", fade);
      const whiteTop = Math.round(floorY - 0.75 * h);
      const whiteBot = Math.round(floorY - 0.25 * h);
      if (whiteBot > whiteTop) fillSquare(drawX, whiteTop, w, whiteBot - whiteTop, "#ffffff", fade);
      if (frac(i, 65) > 0.35) {
        const capH = (1 + Math.floor(frac(i + Math.floor(elapsed / 60), 64) * 3)) * c;
        fillSquare(drawX, floorY - h - capH, w, capH, "#38bdf8", fade);
      }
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
