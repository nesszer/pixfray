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

export const HATS: Record<string, Hat> = {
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
  party: {
    span: [1, 11],
    sink: 2,
    colors: { P: "#ec4899", C: "#67e8f9", Y: "#fde047" },
    rows: [
      "....YYYY....",
      ".....YY.....",
      ".....PP.....",
      "....PPCP....",
      "....CPPP....",
      "...PPPPCP...",
      "...PCPPPP...",
      "..PPPPCPPP..",
      "..CCCCCCCC..",
    ],
  },
  sprout: {
    span: [1, 11],
    sink: 1,
    colors: { G: "#4ade80", L: "#bbf7d0", S: "#15803d" },
    rows: [".GGG....GGG.", "GLLGG..GGLLG", ".GGGGSSGGGG.", ".....SS.....", ".....SS....."],
  },
  bucket: {
    span: [2, 12],
    sink: 2,
    colors: { G: "#14b8a6", D: "#0f766e" },
    rows: ["...GGGGGGGG...", "...GGGGGGGG...", "..GGGGGGGGGG..", "..DDDDDDDDDD..", ".GGGGGGGGGGGG.", "GGGGGGGGGGGGGG"],
  },
  chef: {
    span: [2, 12],
    sink: 2,
    colors: { W: "#ffffff", S: "#cbd5e1" },
    rows: [
      "...WWW.WWWW...",
      ".WWWWWWWWWWWW.",
      "WWWWWSWWWWSWWW",
      "WWWWWSWWWWSWWW",
      ".WWWWSWWWWSWW.",
      "..WWWWWWWWWW..",
      "..SSSSSSSSSS..",
      "..WWWWWWWWWW..",
    ],
  },
  hardhat: {
    span: [1, 12],
    sink: 2,
    colors: { Y: "#facc15", L: "#fef08a", O: "#d99a06" },
    rows: [".....YLLY.....", "...YYYLLYYY...", "..YYYYLLYYYY..", ".YYYYYLLYYYYY.", ".YYYYYLLYYYYY.", ".OOOOOOOOOOOOO"],
  },
  beret: {
    span: [1, 12],
    sink: 2,
    colors: { M: "#9f1239", L: "#e11d48", D: "#5f0d24" },
    rows: ["......D.......", "..MMMMMMMM....", ".MLLMMMMMMMMM.", "MMLMMMMMMMMMMM", "MMMMMMMMMMMMM.", ".DDDDDDDDDDD.."],
  },
  sailor: {
    span: [1, 13],
    sink: 2,
    colors: { W: "#ffffff", B: "#2563eb", S: "#cbd5e1" },
    rows: ["....WWWWWW....", "...WWWWWWWW...", ".WWWWWWWWWWWW.", ".BBBBBBBBBBBB.", ".WSWWWWWWWWSW.", ".SSSSSSSSSSSS."],
  },
  cone: {
    span: [1, 11],
    sink: 1,
    colors: { O: "#f97316", W: "#ffffff", D: "#c2410c" },
    rows: [
      ".....OO.....",
      "....OOOO....",
      "....WWWW....",
      "...WWWWWW...",
      "...OOOOOO...",
      "..OOOOOOOO..",
      "..WWWWWWWW..",
      ".OOOOOOOOOO.",
      "DDDDDDDDDDDD",
    ],
  },
  catears: {
    span: [1, 11],
    sink: 2,
    colors: { K: "#3f3f4d", P: "#f9a8d4" },
    rows: [".K........K.", ".KK......KK.", ".KPK....KPK.", "KKPPK..KPPKK", "KKKKK..KKKKK"],
  },
  bunnyears: {
    span: [1, 11],
    sink: 1,
    colors: { W: "#f8fafc", P: "#f9a8d4", S: "#cbd5e1" },
    rows: [
      "..WW....WW..",
      ".WWWW..WWWW.",
      ".WPPW..WPPW.",
      ".WPPW..WPPW.",
      ".WPPW..WPPW.",
      ".WPPW..WPPW.",
      "..WWS..SWW..",
    ],
  },
  cowboy: {
    span: [2, 14],
    sink: 2,
    colors: { B: "#a16207", D: "#4a2c0a" },
    rows: [
      "....BBB..BBB....",
      "....BBBBBBBB....",
      "...BBBBBBBBBB...",
      "...DDDDDDDDDD...",
      "BB.BBBBBBBBBB.BB",
      "BBBBBBBBBBBBBBBB",
      ".BBBBBBBBBBBBBB.",
    ],
  },
  boater: {
    span: [3, 15],
    sink: 2,
    colors: { S: "#ecd08a", L: "#cfa95a", N: "#1e3a8a" },
    rows: [
      "....SSSSSSSSSS....",
      "....SLSLSLSLSL....",
      "....NNNNNNNNNN....",
      "....NNNNNNNNNN....",
      "SSSSSSSSSSSSSSSSSS",
      "LLLLLLLLLLLLLLLLLL",
    ],
  },
  propeller: {
    span: [2, 12],
    sink: 2,
    colors: { C: "#22d3ee", R: "#ef4444", Y: "#facc15", B: "#3b82f6", K: "#475569" },
    rows: [".CCCCC..CCCCC.", "......KK......", "....RRYYBB....", "...RRRYYBBB...", "..RRRRYYBBBB..", "..RRRRYYBBBBRR"],
  },
  fez: {
    span: [1, 11],
    sink: 2,
    colors: { R: "#b91c1c", D: "#7f1d1d", K: "#fbbf24" },
    rows: [
      ".....KK.....",
      "..RRRRKKKK..",
      "..RRRRRRRK..",
      "..RRRRRRRK..",
      ".RRRRRRRRKK.",
      ".RRRRRRRRKK.",
      ".DDDDDDDDDD.",
    ],
  },
  police: {
    span: [1, 12],
    sink: 2,
    colors: { N: "#1e3a8a", Y: "#fbbf24", K: "#111827" },
    rows: ["...NNNNNNNN...", ".NNNNNYYNNNNN.", ".NNNNNYYNNNNN.", "..NNNNNNNNNN..", "..KKKKKKKKKK..", "......KKKKKKKK"],
  },
  ushanka: {
    span: [2, 12],
    sink: 4,
    colors: { B: "#78350f", F: "#c8a27a", R: "#dc2626" },
    rows: [
      "...BBBBBBBB...",
      "..BBBBRRBBBB..",
      ".FFFFFRRFFFFF.",
      ".FFFFFFFFFFFF.",
      "FFF........FFF",
      "FFF........FFF",
      ".FF........FF.",
    ],
  },
  santa: {
    span: [2, 14],
    sink: 2,
    colors: { R: "#dc2626", D: "#991b1b", W: "#ffffff" },
    rows: [
      ".....RRRR.....",
      "...RRRRRRRR...",
      "..RRRRRRRRRR..",
      ".RRDRRRRRRRR..",
      "RR.DRRRRRRRRR.",
      "WW.RRRRRRRRRR.",
      "WW.WWWWWWWWWWW",
      "...WWWWWWWWWWW",
    ],
  },
  pumpkin: {
    span: [2, 12],
    sink: 3,
    colors: { O: "#f97316", D: "#c2570c", G: "#3f6212" },
    rows: [
      ".......GG.....",
      "......GG......",
      "...OOODDOOO...",
      ".OOODOOOODOOO.",
      "OOODOOOOOODOOO",
      "OOODOOOOOODOOO",
      ".OODOOOOOODOO.",
    ],
  },
  mushroom: {
    span: [2, 12],
    sink: 2,
    colors: { M: "#7c3aed", W: "#ede9fe", C: "#f5e6c8" },
    rows: [
      "....MMMMMM....",
      "..MMWWMMMMMM..",
      ".MMMWWMMMWWMM.",
      "MMMMMMMMMWWMMM",
      "MWWMMMMMMMMMMM",
      "MWWMMMWWMMMMWM",
      "..CCCCCCCCCC..",
    ],
  },
  antennae: {
    span: [1, 11],
    sink: 1,
    colors: { G: "#a3e635", K: "#4d7c0f" },
    rows: ["GG........GG", "GG........GG", ".K........K.", ".KK......KK.", "..KK....KK..", "...K....K..."],
  },
  foil: {
    span: [1, 11],
    sink: 2,
    colors: { L: "#f1f5f9", S: "#b6c2d1", D: "#7b8a9e" },
    rows: [
      ".....LS.....",
      "....LSSD....",
      "....SLSD....",
      "...LSSDSS...",
      "..SSLSSDSS..",
      "..LSSSDSSD..",
      ".SSDLSSSLSD.",
      "LSSSSDSSSSSD",
    ],
  },
  frog: {
    span: [0, 12],
    sink: 3,
    colors: { G: "#65a30d", D: "#3f6212", W: "#ffffff", K: "#111827", P: "#fda4af" },
    rows: ["..GGG..GGG..", "..GWK..GWK..", ".GGGGGGGGGG.", "GGGGGGGGGGGG", "GGPGGGGGGPGG", "GDDDDDDDDDDG"],
  },
  graduate: {
    span: [3, 13],
    sink: 2,
    colors: { K: "#1f2937", H: "#4b5563", Y: "#facc15" },
    rows: [
      ".......KK.......",
      "....KKKKKKKK....",
      ".KKKKKKKYYYYYYY.",
      "....KKKKKKKK..Y.",
      "...KKKKKKKKKK.Y.",
      "...HHHHHHHHHH.YY",
    ],
  },
  detective: {
    span: [1, 11],
    sink: 2,
    colors: { B: "#b08d57", D: "#6f4e2a" },
    rows: [
      ".....DD.....",
      "...BDBBDB...",
      "..BBDBBDBB..",
      "..DDDDDDDD..",
      "..BBDBBDBB..",
      ".BBBDBBDBBB.",
      "DDDDDDDDDDDD",
    ],
  },
  cake: {
    span: [1, 11],
    sink: 1,
    colors: { F: "#fb923c", C: "#60a5fa", W: "#fff7ed", P: "#f472b6" },
    rows: [
      "..F..FF..F..",
      "..C..CC..C..",
      ".WWWWWWWWWW.",
      ".PWPPWPPWPP.",
      ".PPPPPPPPPP.",
      ".WWWWWWWWWW.",
      ".PPPPPPPPPP.",
    ],
  },
  sombrero: {
    span: [4, 16],
    sink: 2,
    colors: { Y: "#eab308", R: "#dc2626", G: "#16a34a" },
    rows: [
      ".......YYYYYY.......",
      "......YYYYYYYY......",
      "......YYYYYYYY......",
      ".....GRGRGRGRGR.....",
      "R..YYYYYYYYYYYYYY..R",
      "YYYYYYYYYYYYYYYYYYYY",
      ".RGRGRGRGRGRGRGRGRG.",
    ],
  },
  pirate: {
    span: [2, 14],
    sink: 2,
    colors: { K: "#1c1917", W: "#ffffff", G: "#d4a017" },
    rows: [
      "......KKKK......",
      "....KKWWWWKK....",
      "...KKWKWWKWKK...",
      "..KKKWWWWWWKKK..",
      ".KKKKKWKKWKKKKK.",
      "GKKKKKKKKKKKKKKG",
      "GGGGGGGGGGGGGGGG",
    ],
  },
  jester: {
    span: [3, 13],
    sink: 2,
    colors: { P: "#9333ea", R: "#16a34a", Y: "#facc15" },
    rows: [
      ".......YY.......",
      ".......RR.......",
      "..PPP.RRRR.PPP..",
      ".PPPPPRRRRPPPPP.",
      "PP.PPPRRRRPPP.PP",
      "PP..PPRRRRPP..PP",
      "YY.PPPRRRRPPP.YY",
      "...YYYYYYYYYY...",
    ],
  },
  shark: {
    span: [0, 12],
    sink: 4,
    colors: { S: "#64748b", W: "#ffffff", R: "#be123c", K: "#0f172a" },
    rows: [
      "...SS.......",
      "...SSSS.....",
      "...SSSSS....",
      ".SSSSSSSSSS.",
      "SSSSSSSSKSSS",
      "SSSSSSSSSSSS",
      "WRWRWRWRWRWR",
    ],
  },
  knight: {
    span: [1, 12],
    sink: 4,
    colors: { R: "#dc2626", S: "#94a3b8", L: "#e2e8f0", K: "#1e293b" },
    rows: [
      "..RRRR......",
      ".RRRRRRR....",
      "RRR.SSSSSS..",
      "RR.SSLLSSSS.",
      "R.SSSLLSSSSS",
      ".SSSSSSSSSSS",
      ".SSSSKKKKKKK",
      ".SSSSSKSKSKS",
    ],
  },
  laurel: {
    span: [0, 12],
    sink: 3,
    colors: { G: "#4d9b2f", L: "#a3d977", Y: "#f2c230" },
    rows: [".L........L.", "GG.L....L.GG", "LGGGGYYGGGGL", ".GGGGYYGGGG."],
  },
  samurai: {
    span: [2, 14],
    sink: 4,
    colors: { Y: "#f2c230", K: "#7f1d1d", R: "#2b2b33" },
    rows: [
      ".Y............Y.",
      ".YY..........YY.",
      "..YY........YY..",
      "...YYKKKKKKYY...",
      "....KYYYYYYK....",
      "...KKKKYYKKKK...",
      "..RRRRRRRRRRRR..",
      ".RRR........RRR.",
    ],
  },
  winged: {
    span: [3, 13],
    sink: 3,
    colors: { W: "#f8fafc", S: "#94a3b8", L: "#e2e8f0", G: "#d4a017" },
    rows: [
      "WW............WW",
      "WWW...SSSS...WWW",
      ".WWW.SSLLSS.WWW.",
      ".WWWSSSLLSSSWWW.",
      "..WWSSSLLSSSWW..",
      "...GGGGGGGGGG...",
      "...SSSSSSSSSS...",
    ],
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
