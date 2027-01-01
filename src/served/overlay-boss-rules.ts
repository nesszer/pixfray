// Pure constants and layout math for the chat boss overlay (overlay-boss.ts, overlay-boss-paint.ts): timing, the
// tomato grid, the whole-number scale and the right-side placement. No DOM, so tests read it directly.

export const FRESH_MS = 5000; // a fight seen this soon after it opened plays its entrance; a later one is already standing
export const WALK_MS = 1800; // walking in from the right edge
export const ROAR_MS = 900; // the attack frames once, after the walk
export const ENTRANCE_MS = WALK_MS + ROAR_MS;
export const LAUNCH_MS = 180; // a hit's tomato leaves this long after the message
export const FLIGHT_MS = 550;
export const HIT_ANIM_MS = 450;
export const TINT_MS = 90;
export const SHIFT_MS = 180;
export const SHIFT_PX = 3;
export const SPLAT_LIFE_MS = 400;
export const NUMBER_LIFE_MS = 1200;
export const NAME_ROW_LIFE_MS = 1600;
export const NAME_ROW_H = 24;
export const COIN_FLIGHT_MS = 750;
export const WIN_FALL_MS = 260;
export const WIN_KO_MS = 900;
export const WIN_THUD_MS = 1160;
export const WIN_TEXT_MS = 4700;
export const WIN_TOTAL_MS = 5500;
export const TIMEOUT_MS = 4000;
export const TIMEOUT_LAUGH_MS = 800;
export const TIMEOUT_WALK_MS = 2000;
export const TIMEOUT_TEXT_HOLD_MS = 3400;
export const SILENT_MS = 2000;
export const DUST_LIFE_MS = 600;
export const DUST_COUNT = 24;
export const COIN_MAX = 30;

export const TOMATO_ROWS = [
  "...KGK...",
  ".KKGGGKK.",
  "KRRRGRRRK",
  "KRWRRRRRK",
  "KRWRRRRDK",
  "KRRRRRRDK",
  "KRRRRRDDK",
  ".KRRDDDK.",
  "..KKKKK..",
];
export const TOMATO_COLORS: Record<string, string> = {
  K: "#1a0a0a",
  R: "#ef4444",
  D: "#b91c1c",
  G: "#4ade80",
  W: "#fecaca",
};
export const LABEL_OFFSETS = [-0.3, 0.3, 0, -0.42, 0.42, 0.14];

export const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
/** A stable 0..1 value from a hit number and a salt, so every overlay aims at the same spot. */
export function frac(n: number, salt: number) {
  const x = Math.sin(n * 127.1 + salt * 311.7) * 43758.5453;
  return x - Math.floor(x);
}
/** Whole-number sprite scale: about 4.5 fighters tall, never over 45% of the stage height. */
export function bossScale(h0: number, fighterSize: number, stageHeight: number) {
  let scale = Math.max(1, Math.round((4.5 * fighterSize) / Math.max(1, h0)));
  while (scale > 1 && h0 * scale > 0.45 * stageHeight) scale--;
  return scale;
}
/** Where the boss's opaque box is centered: always on the right side of the stage. */
export function bossPlaceX(cellW: number, scale: number, stageWidth: number) {
  return Math.max(stageWidth / 2, stageWidth - Math.max(0.2 * stageWidth, (cellW * scale) / 2));
}
