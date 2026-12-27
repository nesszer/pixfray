// The weekly crown: a pixel crown over the channel champion. Each size's crown and glow are drawn once into offscreen
// canvases; a frame only blits them, so there is no per-frame shadowBlur or filter.
import { blank, drawGrid } from "./pixels.ts";

const ROWS = ["Y.....Y.....Y", "YY...YWY...YY", "YYY.YYYYY.YYY", "YYYYYYYYYYYYY", "YRYYYYBYYYYRY", "DDDDDDDDDDDDD"];
const COLORS: Record<string, string> = { Y: "#f2c230", W: "#fff3b0", R: "#d63b3b", B: "#3b82d6", D: "#b9861a" };
const GLOW = "#ffcf40";
/** The champion's name colour on the nameplate, and the title line above it. */
export const CHAMPION_NAME = "#ffd75e";
const GRID_W = 13;
const GRID_H = ROWS.length;

type Sprite = {
  crown: CanvasImageSource;
  glow: CanvasImageSource;
  w: number;
  h: number;
  pad: number;
};
type Box = { lo: number; hi: number; top: number; bottom: number };

// Sprites by pixel size (rounded to a tenth), so each fighter size is built once.
const sprites = new Map<number, Sprite | null>();

/** The pixel size of one crown cell: 3.2 px at a 60 px fighter, never under 2 px. */
export function crownPixel(size: number): number {
  return Math.max(2, (size / 60) * 3.2);
}

/** How far the die and floating text over the wearer move up, so they land above the crown and not on it. */
export const crownLift = (size: number) => Math.ceil(GRID_H * crownPixel(size)) + 8;

function spriteAt(px: number): Sprite | null {
  const key = Math.round(px * 10);
  const cached = sprites.get(key);
  if (cached !== undefined) return cached;
  const w = Math.ceil(GRID_W * px);
  const h = Math.ceil(GRID_H * px);
  const pad = Math.ceil(px * 4);
  const crownCtx = blank(w, h);
  const glowCtx = blank(w + pad * 2, h + pad * 2);
  if (!crownCtx || !glowCtx) {
    sprites.set(key, null);
    return null;
  }
  drawGrid(crownCtx, ROWS, COLORS, 0, 0, px);
  const radius = Math.max(w, h) / 2 + pad;
  const cx = w / 2 + pad;
  const cy = h / 2 + pad;
  const gradient = glowCtx.createRadialGradient(cx, cy, 0, cx, cy, radius);
  gradient.addColorStop(0, GLOW);
  gradient.addColorStop(1, "rgba(255, 207, 64, 0)");
  glowCtx.fillStyle = gradient;
  glowCtx.fillRect(0, 0, w + pad * 2, h + pad * 2);
  const sprite: Sprite = { crown: crownCtx.canvas, glow: glowCtx.canvas, w, h, pad };
  sprites.set(key, sprite);
  return sprite;
}

/**
 * Draws the crown centred on cx, resting on bottom (the top of the nameplate space above the fighter). It rises and
 * falls a few pixels and its glow pulses. Returns the box it covers, so nameplates and bubbles keep clear of it.
 */
export function drawCrown(
  ctx: CanvasRenderingContext2D,
  cx: number,
  bottom: number,
  size: number,
  now: number,
): Box | null {
  const sprite = spriteAt(crownPixel(size));
  if (!sprite) return null;
  const lift = Math.round((1 - Math.cos(now / 450)) * 1.5); // 0 to 3 px up, never down into the bar below
  const x = Math.round(cx - sprite.w / 2);
  const y = Math.round(bottom - sprite.h - lift);
  const pulse = 0.6 + 0.3 * Math.sin(now / 300);
  ctx.save();
  ctx.globalAlpha = pulse;
  ctx.drawImage(sprite.glow, x - sprite.pad, y - sprite.pad);
  ctx.globalAlpha = 1;
  ctx.drawImage(sprite.crown, x, y);
  ctx.restore();
  return { lo: x, hi: x + sprite.w, top: y, bottom: y + sprite.h };
}
