// Hats: original pixel art drawn in code (no image files), shared by the overlay and the dashboard preview.
// The list of hats and their unlocks lives in server/upgrades.ts; ids here must match it.
// Each hat is a grid ('.' = empty, letters = colors). span = the grid columns that cover the head's width;
// sink = how many grid rows the hat comes down over the top of the head (negative floats above it).
// Grids face right like the character sprites; the overlay mirrors both together.
import { drawGrid } from "./pixels.ts";
import type { Frame } from "./pixels.ts";
import { headFor } from "./steady-head.ts";
import type { Head } from "./steady-head.ts";
export { headFor, steadyHead } from "./steady-head.ts";
export type { Head } from "./steady-head.ts";
type Hat = { span: [number, number]; sink: number; colors: Record<string, string>; rows: string[] };

const HATS: Record<string, Hat> = {
  cap: {
    span: [1, 13],
    sink: 2,
    colors: { R: "#d63b3b", D: "#9e2424", W: "#ffffff" },
    rows: ["....RRRRR.....", "..RRRRRRRRR...", ".RRRRWRRRRRR..", ".RRRRRRRRRRR..", ".DDDDDDDDDDDDD"],
  },
  bandana: {
    span: [2, 14],
    sink: 4,
    colors: { K: "#2f6fd6", W: "#ffffff" },
    rows: ["..KKKKKKKKKKKK", "KKKWKKKWKKKWKK", "K.K..........."],
  },
  beanie: {
    span: [0, 12],
    sink: 3,
    colors: { G: "#2e9e5b", L: "#1f7a43", P: "#f1f1f1" },
    rows: [".....PP.....", "....PPPP....", "...GGGGGG...", "..GGGGGGGG..", ".GGGGGGGGGG.", "GLGLGLGLGLGL"],
  },
  wizard: {
    span: [2, 14],
    sink: 2,
    colors: { N: "#3157b8", B: "#22408a", Y: "#f5d142" },
    rows: [
      ".......N........",
      "......NNN.......",
      "......NYN.......",
      ".....NNNNN......",
      ".....NNNNN......",
      "....NNNNYNN.....",
      "....NNNNNNN.....",
      "...NNYNNNNNN....",
      "...NNNNNNNNN....",
      "..NNNNNNNNNNN...",
      "BBBBBBBBBBBBBBBB",
    ],
  },
  tophat: {
    span: [1, 11],
    sink: 2,
    colors: { K: "#1d1d22", H: "#4a4a55", R: "#c0392b" },
    rows: ["..HKKKKKKK..", "..HKKKKKKK..", "..HKKKKKKK..", "..HKKKKKKK..", "..RRRRRRRR..", "KKKKKKKKKKKK"],
  },
  horns: {
    span: [1, 11],
    sink: 2,
    colors: { W: "#e8e0cc", K: "#6b5b45" },
    rows: ["K..........K", "KW........WK", ".WW......WW.", "..WW....WW.."],
  },
  halo: {
    span: [1, 11],
    sink: -2,
    colors: { Y: "#ffd84a" },
    rows: ["..YYYYYYYY..", "YY........YY", "..YYYYYYYY.."],
  },
  crown: {
    span: [0, 11],
    sink: 2,
    colors: { Y: "#f2c230", R: "#d63b3b", B: "#3b82d6" },
    rows: ["Y....Y....Y", "YY..YYY..YY", "YYYYYYYYYYY", "YRYYYBYYYRY", "YYYYYYYYYYY"],
  },
};

/** The top pixel Y of hat `id` on a head at (dy, dw, dh) (dx mirrors drawHat but a top needs no x), or of the bare head. */
export function hatTopY(id: string, head: Head, dx: number, dy: number, dw: number, dh: number): number {
  void dx; // the top of the hat does not depend on where horizontally it is drawn
  const hat = HATS[id];
  const bareTop = dy + head.top * dh;
  if (!hat) return bareTop;
  const px = ((head.right - head.left) * dw) / (hat.span[1] - hat.span[0]);
  return bareTop + hat.sink * px - hat.rows.length * px;
}

// Draws hat `id` on a sprite frame drawn at (dx, dy, dw, dh) in the current transform. Unknown ids draw nothing.
export function drawHat(
  ctx: CanvasRenderingContext2D,
  id: string,
  image: CanvasImageSource | null | undefined,
  frame: Frame | null | undefined,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  headHint: Head | null = null,
) {
  const hat = HATS[id];
  if (!hat || !image || !frame) return;
  const head = headFor(image, frame, headHint);
  const px = ((head.right - head.left) * dw) / (hat.span[1] - hat.span[0]);
  const x0 = dx + head.left * dw - hat.span[0] * px;
  const y0 = dy + head.top * dh + hat.sink * px - hat.rows.length * px;
  drawGrid(ctx, hat.rows, hat.colors, x0, y0, px);
}
