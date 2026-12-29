// The weekly crown: a glowing pixel crown worn on the champion's head. It sits on the head the way a hat does (hats.ts)
// and takes the hat's place, so it walks, jumps and falls with the fighter. The glow is one offscreen canvas, only
// blitted per frame: no per-frame shadowBlur or filter.
import { headFor } from "./hats.ts";
import type { Head } from "./hats.ts";
import { blank, drawGrid } from "./pixels.ts";
import type { Frame } from "./pixels.ts";

const ROWS = [
  ".K.....K.....K.",
  "KYK...KYK...KYK",
  "KYYK.KYWYK.KYYK",
  "KYYYKYYYYYKYYYK",
  "KYYYYYYYYYYYYYK",
  "KYRYYYYBYYYYRYK",
  "KDDDDDDDDDDDDDK",
  ".KKKKKKKKKKKKK.",
];
const COLORS: Record<string, string> = {
  Y: "#f2c230",
  W: "#fff3b0",
  R: "#d63b3b",
  B: "#3b82d6",
  D: "#b9861a",
  K: "#1f1204",
};
/** The champion's name colour on the nameplate, and the tag line under it. */
export const CHAMPION_NAME = "#ffd75e";
/** The tag under the weekly champion's name, distinct from the buyable "Champion" title. */
export const CHAMPION_TITLE = "WEEKLY CHAMPION";
const GRID_W = 15;
const HEAD_COLS = 11; // the head's width in cells: the crown is two cells wider on each side
const SINK = 2; // rows the crown comes down over the top of the head
const GLOW_W = 24;
const GLOW_H = 28;

/**
 * The head at a fixed `width` (a fraction of the frame) about its centre. A pose measures wrong: raised arms make a far
 * wider head, and a fallen fighter's hair tip a tiny one.
 */
export function sizeHead(head: Head, width: number): Head {
  const mid = (head.left + head.right) / 2;
  return { top: head.top, left: mid - width / 2, right: mid + width / 2 };
}

/** Where the crown sits on a frame drawn at (dx, dy, dw, dh): its top-left corner and the size of one cell. */
export function crownPlace(head: Head, dx: number, dy: number, dw: number, dh: number) {
  const px = ((head.right - head.left) * dw) / HEAD_COLS;
  return { px, x: dx + head.left * dw - 2 * px, y: dy + head.top * dh - (ROWS.length - SINK) * px };
}

/** The top pixel Y of the weekly crown on a frame drawn at (dx, dy, dw, dh), sized from `standing` like drawCrown. */
export function crownTopY(
  image: CanvasImageSource,
  frame: Frame,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  headHint: Head | null | undefined,
  standing: { image: CanvasImageSource; frame: Frame },
): number {
  const still = headFor(standing.image, standing.frame, headHint);
  const width = ((still.right - still.left) * standing.frame.w * dh) / standing.frame.h / dw;
  return crownPlace(sizeHead(headFor(image, frame, headHint), width), dx, dy, dw, dh).y;
}

/** Clamps a label's centre x so a box `span` wide stays 4px inside the screen edges. */
export function clampLabelX(x: number, span: number, width: number): number {
  if (span + 8 >= width) return Math.round(width / 2);
  return Math.round(Math.max(span / 2 + 4, Math.min(width - span / 2 - 4, x)));
}

let glow: CanvasImageSource | null | undefined; // undefined: not drawn yet; null: the page has no canvas
function glowSprite() {
  if (glow !== undefined) return glow;
  const g = blank(GLOW_W, GLOW_H, true);
  if (!g) return (glow = null);
  for (let row = 0; row < GLOW_H; row++) {
    for (let col = 0; col < GLOW_W; col++) {
      const d = Math.hypot((col + 0.5 - 12) / 12, (row + 0.5 - 14) / 14);
      if (d > 1) continue;
      g.fillStyle =
        d <= 0.6
          ? "rgba(255, 246, 160, 0.94)"
          : d <= 0.78
            ? "rgba(255, 218, 46, 0.88)"
            : d <= 0.91
              ? "rgba(255, 194, 24, 0.56)"
              : "rgba(255, 212, 56, 0.24)";
      g.fillRect(col, row, 1, 1);
    }
  }
  return (glow = g.canvas);
}

/**
 * Draws the crown on a sprite frame drawn at (dx, dy, dw, dh) in the current transform, like drawHat. The "glow" layer
 * goes behind the body and pulses; the "crown" layer goes on the head. `standing` is the fighter's first frame: its head
 * sets the crown's size, so the crown stays one size in every pose.
 */
export function drawCrown(
  ctx: CanvasRenderingContext2D,
  layer: "glow" | "crown",
  image: CanvasImageSource,
  frame: Frame,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  headHint: Head | null | undefined,
  standing: { image: CanvasImageSource; frame: Frame },
  now: number,
) {
  const still = headFor(standing.image, standing.frame, headHint);
  // both frames are drawn dh tall, so widths compare through each frame's own shape
  const width = ((still.right - still.left) * standing.frame.w * dh) / standing.frame.h / dw;
  const { px, x, y } = crownPlace(sizeHead(headFor(image, frame, headHint), width), dx, dy, dw, dh);
  if (layer === "crown") return drawGrid(ctx, ROWS, COLORS, x, y, px);
  const sprite = glowSprite();
  if (!sprite) return;
  const cx = x + (GRID_W * px) / 2;
  const top = Math.min(y - 2 * px, dy + dh * 0.25);
  const bottom = dy + dh;
  const y0 = Math.round(Math.min(top, bottom - GRID_W * px));
  const h0 = Math.round(bottom) - y0;
  const rawW = Math.max(GRID_W * px * 1.5, Math.min(dw, dh) * 1.15);
  const w0 = Math.min(Math.max(1, Math.floor(h0 * 0.92)), Math.round(rawW));
  const x0 = Math.round(cx - w0 / 2);
  const alpha = ctx.globalAlpha;
  const smoothing = ctx.imageSmoothingEnabled;
  ctx.globalAlpha = alpha * (0.82 + 0.14 * Math.sin(now / 300));
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(sprite, x0, y0, w0, h0);
  ctx.imageSmoothingEnabled = smoothing;
  ctx.globalAlpha = alpha;
}
