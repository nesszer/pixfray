// The other four bosses' prop painters (Ancient Treant, Shuten Oni, Eight Head Serpent, Bronze Giant) and prop cleanup.
import { ctx, switches, width } from "./overlay-stage.ts";
import { drawGrid } from "./pixels.ts";
import { clamp01, frac } from "./overlay-boss-rules.ts";
import {
  BULGE_COLORS,
  BULGE_ROWS,
  LANTERN_COLORS,
  LANTERN_ROWS,
  LEAF_COLORS,
  LEAF_ROWS,
  PUFF_COLORS,
  PUFF_ROWS,
  ROOT_COLORS,
  ROOT_ROWS,
  cellPx,
  drawPixelGlow,
  fillSquare,
  scaleK,
} from "./overlay-boss-props.ts";
import type { BossMetrics } from "./overlay-boss-props.ts";

// ---------- ancient treant ----------
export function treantRise(elapsed: number) {
  if (elapsed < 2300) return 0;
  if (elapsed < 2650) {
    const t = clamp01((elapsed - 2300) / 350);
    return 0.35 * (1 - (1 - t) * (1 - t));
  }
  if (elapsed < 2800) return 0.35;
  if (elapsed < 3150) {
    const t = clamp01((elapsed - 2800) / 350);
    return 0.35 + 0.3 * (1 - (1 - t) * (1 - t));
  }
  if (elapsed < 3300) return 0.65;
  if (elapsed < 3650) {
    const t = clamp01((elapsed - 3300) / 350);
    return 0.65 + 0.35 * (1 - (1 - t) * (1 - t));
  }
  return 1;
}
const TREANT_CRACK_ROWS = [0, 1, 2, 1, 1, 0, 1, 2, 2, 1, 0, 0, 1];
export function drawTreantCracks(place: number, floorY: number, elapsed: number) {
  if (!switches.overlayFx || elapsed < 0 || elapsed >= 2300) return;
  const c = cellPx();
  const nL = Math.max(1, Math.round((84 * place) / width));
  const nR = Math.max(1, 84 - nL);
  const pitchL = place / nL;
  const pitchR = (width - place) / nR;
  const grow = clamp01(elapsed / 1000);
  const drawSide = (n: number, pitch: number, mirrored: boolean) => {
    const maxI = Math.min(n - 1, Math.floor(grow * n));
    for (let i = 0; i <= maxI; i++) {
      const d0 = Math.round(i * pitch);
      const d1 = Math.round((i + 1) * pitch);
      const x0 = mirrored ? width - d1 : d0;
      const x1 = mirrored ? width - d0 : d1;
      const w = x1 - x0;
      if (w <= 0) continue;
      const top = Math.round(floorY - c + (TREANT_CRACK_ROWS[i % 13] ?? 0) * c);
      const tip = elapsed < 1000 && i >= maxI - 2;
      fillSquare(x0, top, w, 2 * c, tip ? "#84cc16" : "#1c1410");
      if (i % 6 === 3) {
        const cx = (x0 + x1) / 2;
        fillSquare(Math.round(cx - c), top + 2 * c, 2 * c, 2 * c, "#1c1410");
      }
      if (i % 5 === 2) {
        const cx = (x0 + x1) / 2;
        fillSquare(Math.round(cx - c), top + Math.round(c / 2), 2 * c, c, "#84cc16");
      }
    }
  };
  drawSide(nL, pitchL, false);
  drawSide(nR, pitchR, true);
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
  const cell = Math.round(1.5 * c);
  const sink = elapsed >= 1750 ? clamp01((elapsed - 1750) / 150) : 0;
  for (const r of treantRoots) {
    const startAt = 700 + r.order * 180;
    if (elapsed < startAt) continue;
    const grow = clamp01((elapsed - startAt) / 120);
    if (grow <= 0) continue;
    const height = ROOT_ROWS.length * cell * grow;
    const x = Math.round(r.x - 3.5 * cell);
    const base = Math.round(floorY + sink * height);
    ctx.save();
    ctx.beginPath();
    ctx.rect(x - cell, base - height - cell, 9 * cell, height + cell);
    ctx.clip();
    ctx.translate(Math.round(x + 3.5 * cell), Math.round(base));
    if (r.mirror) ctx.scale(-1, 1);
    drawGrid(ctx, ROOT_ROWS, ROOT_COLORS, Math.round(-3.5 * cell), Math.round(-height), cell);
    ctx.restore();
  }
}
export function drawTreantMound(m: BossMetrics, place: number, floorY: number, elapsed: number) {
  if (elapsed < 2300 || elapsed >= 4700) return;
  const c = cellPx();
  const bottomW = 1.1 * m.bodyW;
  const midW = 0.85 * m.bodyW;
  const topW = 0.55 * m.bodyW;
  fillSquare(place - bottomW / 2, floorY - c, bottomW, c, "#3d2b20");
  fillSquare(place - midW / 2, floorY - 2 * c, midW, c, "#5c4332");
  fillSquare(place - topW / 2, floorY - 3 * c, topW, c, "#3d2b20");
  for (let i = 0; i < 8; i++) {
    const x = place - midW / 2 + frac(i, 75) * (midW - c);
    fillSquare(x, floorY - 3 * c, c, c, "#5c4332");
  }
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
  const rise = treantRise(elapsed);
  for (let i = 0; i < count; i++) {
    const angle = ((elapsed - 2300) / (1100 + 600 * frac(i, 71)) + frac(i, 72)) * Math.PI * 2;
    if (Math.sin(angle) < 0 !== front) continue;
    const radius = (0.35 + 0.3 * frac(i, 73)) * m.bodyW;
    const heightAbove = (0.05 + 0.95 * frac(i, 74)) * rise * m.bodyH;
    const cx = place + Math.cos(angle) * radius;
    const cy = floorY - heightAbove + Math.sin(angle) * 0.06 * m.bodyH;
    const y = cy + fallT * fallT * Math.max(0, floorY - cy);
    const cell = i % 3 === 0 ? Math.round(1.5 * c) : c;
    drawLeaf(cx, Math.min(y, floorY - 2 * c), cell, alpha);
  }
}
export function drawTreantLeaves(m: BossMetrics, place: number, floorY: number, elapsed: number) {
  drawTreantLeafHalf(m, place, floorY, elapsed, false);
}
export function drawTreantLeavesFront(m: BossMetrics, place: number, floorY: number, elapsed: number) {
  drawTreantLeafHalf(m, place, floorY, elapsed, true);
}
function drawLeaf(cx: number, cy: number, cell: number, alpha: number) {
  ctx.save();
  ctx.globalAlpha *= alpha;
  drawGrid(ctx, LEAF_ROWS, LEAF_COLORS, Math.round(cx), Math.round(cy), cell);
  ctx.restore();
}
export function drawTreantSplinters(m: BossMetrics, place: number, floorY: number, elapsed: number) {
  if (!switches.overlayFx || elapsed < 4230 || elapsed >= 4700) return;
  const c = cellPx();
  const p = clamp01((elapsed - 4230) / 470);
  for (let i = 0; i < 20; i++) {
    const vx = -220 - frac(i, 1) * 380;
    const vy = -180 - frac(i, 2) * 280;
    const x = place - 0.3 * m.bodyW + (vx * p * 470) / 1000;
    const y = floorY - 0.35 * m.bodyH + (vy * p * 470) / 1000 + 0.5 * 900 * (p * 0.47) * (p * 0.47);
    fillSquare(x, y, 2 * c, 2 * c, i % 2 ? "#8a6a4f" : "#d6b08c", 1 - p * 0.5);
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
  const n = Math.round(1.5 * c);
  for (const l of ONI_LANTERNS) {
    if (!switches.overlayFx) break;
    if (elapsed < l.at || elapsed >= 2000) continue;
    const age = elapsed - l.at;
    const step = age < 60 ? 1 : 2;
    const x = l.atPlace ? place : width * l.xFrac;
    const underside = l.atPlace ? m.top - 20 * k : floorY - 200 * k;
    const midY = underside - 5 * n;
    const r = step >= 2 ? 9.6 * n : 7.4 * n;
    drawPixelGlow(
      x,
      midY,
      r,
      r,
      2 * n,
      [
        [1, "#f59e0b", 0.12],
        [0.8, "#f59e0b", 0.12],
        [0.55, "#f59e0b", 0.12],
      ],
      1,
    );
    if (step >= 2) {
      drawGrid(ctx, LANTERN_ROWS, LANTERN_COLORS, Math.round(x - 3.5 * n), Math.round(underside - 10 * n), n);
    } else {
      // First 60 ms: the lower half of the lantern shows, hanging from the same underside.
      ctx.save();
      ctx.beginPath();
      ctx.rect(Math.round(x - 3.5 * n), Math.round(underside - 5 * n), 7 * n, 5 * n);
      ctx.clip();
      drawGrid(ctx, LANTERN_ROWS, LANTERN_COLORS, Math.round(x - 3.5 * n), Math.round(underside - 10 * n), n);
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
export type OniLensColumn = { x: number; top: number; w: number; h: number };
export function oniLensColumns(m: BossMetrics, place: number, floorY: number, elapsed: number): OniLensColumn[] {
  const c = cellPx();
  if (elapsed < 2500 || elapsed >= 3000) return [];
  const half = Math.max(2 * c, oniLensHalfWidth(m, elapsed));
  const n = Math.max(1, Math.round(half / c));
  const cols: OniLensColumn[] = [];
  for (let i = 0; i < n; i++) {
    const x = Math.round(place - n * c + i * 2 * c);
    const mx = x + c;
    const u = (mx - place) / half;
    const full = 1.2 * m.bodyH * (1 - u * u);
    const middle = floorY - 0.52 * m.bodyH - ((mx - place) * 0.5 * m.bodyH) / width;
    const top = middle - full / 2;
    const bottom = Math.min(floorY, middle + full / 2);
    if (bottom - top < 1) continue;
    cols.push({ x, top: Math.round(top), w: 2 * c, h: Math.round(bottom - top) });
  }
  return cols;
}
function drawOniLens(m: BossMetrics, place: number, floorY: number, elapsed: number) {
  const c = cellPx();
  const cols = oniLensColumns(m, place, floorY, elapsed);
  const rim = elapsed < 2580;
  for (const col of cols) {
    const redTop = col.top - 2 * c;
    const redBottom = Math.min(floorY, col.top + col.h + 2 * c);
    fillSquare(col.x, redTop, col.w, redBottom - redTop, "#ef4444");
    fillSquare(col.x, col.top, col.w, col.h, "#1c0508");
    if (rim) {
      const rimH = Math.min(c, col.h);
      fillSquare(col.x, col.top, col.w, rimH, "#ffffff");
      fillSquare(col.x, col.top + col.h - rimH, col.w, rimH, "#ffffff");
    }
  }
}
export function drawOniSplits(place: number, floorY: number, m: BossMetrics, elapsed: number) {
  if (!switches.overlayFx || elapsed < 2500 || elapsed >= 3000) return;
  const c = cellPx();
  const p = clamp01((elapsed - 2500) / 500);
  for (let i = 0; i < 30; i++) {
    const dir = i % 2 === 0 ? -1 : 1;
    const sx = place + dir * (0.75 * m.bodyW + p * 600 * scaleK() * frac(i, 3));
    const sy = oniLineY(m, floorY, sx) + (frac(i, 4) - 0.5) * 4 * c;
    fillSquare(sx, sy, 2 * c, 2 * c, "#ef4444", 1 - p);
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
    const rowsShown = hush ? BULGE_ROWS.slice(0, rows) : BULGE_ROWS;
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
      const p = clamp01((elapsed - 2000) / 500);
      const rx = (2 + 20 * p) * c;
      for (let i = 0; i < 6; i++) {
        const deg = (i / 6) * Math.PI * 2;
        const x = bx + Math.cos(deg) * rx;
        const y = floorY + Math.sin(deg) * c - c / 2;
        fillSquare(x, y, c, c, "#ccfbf1", 1 - 0.7 * p);
      }
    }
  }
  // puddle after the eruption: two stepped rows that shrink as it dries
  if (switches.overlayFx && elapsed >= 2500 && elapsed < 4750) {
    const dry = elapsed > 4250 ? clamp01((elapsed - 4250) / 500) : 0;
    const shrink = 1 - dry;
    const lowerW = 1.2 * m.bodyW * shrink;
    const upperW = 0.9 * m.bodyW * shrink;
    if (lowerW > 0) fillSquare(place - lowerW / 2, floorY - c, lowerW, c, "#2dd4bf", 0.5);
    if (upperW > 0) fillSquare(place - upperW / 2, floorY - 2 * c, upperW, c, "#2dd4bf", 0.5);
  }
  // water column 2500-3300: a dome with scrolling streaks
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
      const left = Math.round(place - (cols * colCell) / 2);
      const tick = Math.floor(elapsed / 60);
      const k = scaleK();
      const denom = (cols - 1) / 2;
      for (let i = 0; i < cols; i++) {
        const x = left + i * colCell;
        const u = denom > 0 ? Math.abs(i - denom) / denom : 0;
        const topOff = u * u * 0.5 * colH + Math.floor(frac(i + tick, 7) * 5) * 2 * c;
        const h = Math.max(0, colH - topOff);
        if (h <= 0) continue;
        const top = Math.round(floorY - h);
        const color = u > 0.85 || i % 5 === 0 ? "#0f766e" : "#2dd4bf";
        fillSquare(x, top, colCell, Math.round(h), color, 0.85);
        fillSquare(x, top, colCell, Math.min(2 * c, Math.round(h)), "#ccfbf1", 0.85);
        if (i % 2 === 0) {
          for (let s = 0; s < 2; s++) {
            const offset = (elapsed * 0.9 * k + frac(i, 8) * h + (s * h) / 2) % h;
            const bottom = floorY - offset;
            const y0 = Math.max(top, bottom - 6 * c);
            const y1 = Math.min(floorY, bottom);
            if (y1 > y0) fillSquare(x, Math.round(y0), colCell, Math.round(y1 - y0), "#5eead4", 0.85);
          }
        }
      }
    }
  }
}
export function drawSerpentFoam(m: BossMetrics, place: number, floorY: number, elapsed: number) {
  if (!switches.overlayFx || elapsed < 2500 || elapsed >= 3300) return;
  const c = cellPx();
  const tick = Math.floor(elapsed / 60);
  const span = 1.1 * m.bodyW;
  const left = place - span / 2;
  for (let i = 0; i < 14; i++) {
    const x = left + frac(i, 9) * (span - 2 * c);
    const raise = Math.floor(frac(i + tick, 10) * 2) * 2 * c;
    fillSquare(x, floorY - raise - 2 * c, 2 * c, 2 * c, "#ccfbf1", 0.85);
  }
}

// ---------- bronze giant ----------
export function drawBronzeHeat(floorY: number, elapsed: number) {
  if (!switches.overlayFx || elapsed >= 2150) return;
  const c = cellPx();
  const times = [200, 750, 1250, 1700, 2100];
  for (const time of times) {
    const age = elapsed - time;
    if (age < 0 || age >= 400) continue;
    const strength = age < 120 ? 1 : 1 - (age - 120) / 280;
    drawPixelGlow(
      width,
      floorY + 3 * c,
      44 * c,
      34 * c,
      2 * c,
      [
        [1, "#f97316", 0.16],
        [0.72, "#fb923c", 0.24],
        [0.46, "#fde047", 0.34],
      ],
      strength,
      floorY,
    );
  }
}
const BRONZE_SHOCK_GROUND: readonly { color: string; slot: number; size: number }[] = Array.from(
  { length: 18 },
  (_, j) => {
    if (j <= 4) return { color: "#ffffff", slot: 4, size: 3 };
    if (j <= 10) return { color: "#fde047", slot: 4, size: 3 };
    if (j <= 14) return { color: "#f97316", slot: 5, size: 3 };
    return { color: "#b45309", slot: 6, size: 2 };
  },
);
const BRONZE_SHOCK_SLOT_OFFSETS: readonly number[] = (() => {
  const offsets: number[] = [];
  let at = 0;
  for (const g of BRONZE_SHOCK_GROUND) {
    offsets.push(at);
    at += g.slot;
  }
  return offsets;
})();
export function drawBronzeShock(m: BossMetrics, place: number, floorY: number, elapsed: number) {
  if (!switches.overlayFx || elapsed < 3230 || elapsed >= 3730) return;
  const c = cellPx();
  const originX = place - 0.7 * m.bodyW;
  const p = clamp01((elapsed - 3230) / 500);
  const sides = [
    { dir: -1, front: originX * (1 - p), full: originX },
    { dir: 1, front: originX + (width - originX) * p, full: width - originX },
  ];
  const crestColors = [
    "#ffffff",
    "#fde047",
    "#ffffff",
    "#ffffff",
    "#fde047",
    "#f97316",
    "#fde047",
    "#f97316",
    "#fde047",
    "#f97316",
    "#f97316",
    "#f97316",
  ];
  const crestHeights = [24, 32, 20, 37, 28, 22, 34, 26, 20, 30, 23, 20];
  for (const side of sides) {
    if (side.full <= 0) continue;
    const frontSnap = Math.round(side.front / c) * c;
    for (let j = 0; j < 18; j++) {
      const g = BRONZE_SHOCK_GROUND[j];
      const slotOff = BRONZE_SHOCK_SLOT_OFFSETS[j];
      if (!g || slotOff === undefined) continue;
      if (j >= 6 && p > 0.55 + 1.5 * frac(j, 114)) continue;
      const sz = Math.max(1, g.size - (p > 0.9 ? 1 : 0)) * c;
      const x = side.dir < 0 ? frontSnap + slotOff * c : frontSnap - slotOff * c - sz;
      if (side.dir < 0 ? x + sz > originX : x < originX) continue;
      const lift =
        Math.round(
          (16 - (10 * j) / 17) *
            (0.35 + 0.65 * frac(j, 110)) *
            (1 - 0.5 * p) *
            Math.abs(Math.sin(Math.PI * (elapsed / (160 + 120 * frac(j, 111)) + frac(j, 112)))),
        ) * c;
      let alpha = j <= 10 ? 1 : j <= 14 ? 0.95 : 0.8;
      if (p > 0.8) alpha *= (1 - p) / 0.2;
      fillSquare(x, floorY - lift - sz, sz, sz, g.color, alpha);
    }
    for (let k = 0; k < 12; k++) {
      const color = crestColors[k] ?? "#f97316";
      const height = crestHeights[k] ?? 20;
      const baseSize = k <= 3 ? 3 : 2;
      const sz = Math.max(1, baseSize - (p > 0.9 ? 1 : 0)) * c;
      const slotOff = k * 4;
      const x = side.dir < 0 ? frontSnap + slotOff * c : frontSnap - slotOff * c - sz;
      if (side.dir < 0 ? x + sz > originX : x < originX) continue;
      const bottom =
        floorY -
        Math.round((height + 3 * Math.abs(Math.sin(Math.PI * (elapsed / 220 + frac(k, 113))))) * (1 - 0.4 * p)) * c;
      const alpha = p > 0.8 ? (1 - p) / 0.2 : 1;
      fillSquare(x, bottom - sz, sz, sz, color, alpha);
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
    const k = scaleK();
    const x = bx + (frac(i, 21) - 0.5) * 3 * c + p * (20 + 60 * frac(i, 22)) * k;
    const y = by - p * 90 * k;
    ctx.save();
    ctx.globalAlpha *= 0.7 * (1 - p);
    drawGrid(ctx, PUFF_ROWS, PUFF_COLORS, Math.round(x), Math.round(y), cell);
    ctx.restore();
  }
}
