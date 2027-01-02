// Pure constants and layout math for the chat boss overlay (overlay-boss.ts, overlay-boss-paint.ts,
// overlay-boss-entrance.ts): timing, the drop-in entrance beats, the tomato grid, the whole-number scale and the
// right-side placement. No DOM, so tests read it directly.

export const FRESH_MS = 1500; // a fight seen this soon after it opened plays its entrance; a later one is already standing
export const SAME_FIGHT_MS = 10_000; // openedAt is shifted by a clock offset measured again on every snapshot, so one fight's value moves a little
export const ENTRANCE_MS = 4270; // warning, fall, slam, roar, big name and sign build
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

// ---------- drop-in entrance timeline (ms after openedAt) ----------
export const BEAT_TIMES = [150, 600, 1000, 1350];
export const BEAT_GRIT_COUNTS = [6, 10, 14, 18];
export const BEAT_GRIT_SPEEDS = [0.6, 0.8, 1, 1.25];
export const BEAT_HOP_VY = [-60, -80, -100, -130];
export const BEAT_SHADOW_W = [0.25, 0.45, 0.7, 1];
export const BEAT_SHADOW_A = [0.25, 0.35, 0.45, 0.6];
export const BEAT_SHADOW_RAMP_MS = 150;
export const HUSH_START = 1450;
export const FALL_START = 1700;
export const SLAM_AT = 2000;
export const SLAM_TINT_END = 2060;
export const JOLT_SWITCH_AT = 2080;
export const FREEZE_END = 2120;
export const JOLT_END = 2140;
export const SETTLE_END = 2350;
export const ROAR_START = 2350;
export const ROAR_LUNGE_AT = 2500;
export const ROAR_HOLD_AT = 2580;
export const ROAR_ARCS = [2500, 2630, 2760];
export const ROAR_ARC_LIFE_MS = 500;
export const NAME_AT = 2950;
export const NAME_SLAM_MS = 120;
export const ROAR_END = 3150;
export const NAME_HOLD_END = 3450;
export const SIGN_AT = 3650;
export const BAR_FILL_END = 4050;
export const POP_START = 4050;
export const POP_MS = 220;
export const LATE_SKIP_MS = 250;
export const EARLY_HIT_LAND_AT = 2900;
export const EARLY_HIT_GAP_MS = 50;
export const MAX_GRIT = 48;
export const MAX_ENTRANCE_DUST = 40;
export const MAX_CHUNKS = 14;
export const MAX_SHOUT_SQUARES = 21;
export const GRIT_COLORS = ["#e2e8f0", "#94a3b8", "#64748b"];
export const CHUNK_ROWS = [".KKK.", "KLMMK", "KMMDK", ".KKK."];
export const CHUNK_COLORS: Record<string, string> = {
  K: "#0f172a",
  L: "#cbd5e1",
  M: "#94a3b8",
  D: "#64748b",
};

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

// The catalog bosses, same ids and labels as server/boss.ts BOSSES, for the demo's boss=<id> link option.
export const DEMO_BOSSES: readonly (readonly [string, string])[] = [
  ["golem", "Golem"],
  ["frost-dragon", "Frost Dragon"],
  ["ancient-treant", "Ancient Treant"],
  ["shuten-oni", "Shuten Oni"],
  ["eight-head-serpent", "Eight Head Serpent"],
  ["bronze-giant", "Bronze Giant"],
  ["lava-colossus", "Lava Colossus"],
  ["thunder-titan", "Thunder Titan"],
  ["void-devourer", "Void Devourer"],
  ["seraph", "Seraph"],
  ["skeleton-lord", "Skeleton Lord"],
  ["stone-golem", "Stone Golem"],
  ["gashadokuro", "Gashadokuro"],
  ["fallen-immortal", "Fallen Immortal"],
  ["jiaolong", "Jiaolong"],
  ["nine-tail-spirit", "Nine Tail Spirit"],
  ["jade-golem", "Jade Golem"],
  ["jade-treant", "Jade Treant"],
];
/** The demo's boss=<id> value: null when absent or empty; a matching catalog boss; Frost Dragon for 1 or any other value. */
export function demoBossFor(param: string | null): { bossId: string; name: string } | null {
  const key = (param ?? "").trim().toLowerCase();
  if (!key) return null;
  const found = DEMO_BOSSES.find(([id]) => id === key);
  if (found) return { bossId: found[0], name: found[1] };
  return { bossId: "frost-dragon", name: "Frost Dragon" };
}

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
/** The lowest baseline of the damage numbers: level with the health bar, but above the tallest duelist (a pet overhead,
 * then the bar, its numbers and the die), who can outgrow a short boss at the small overlay sizes. */
export function numberBaseY(barBottom: number, floorY: number, fighterSize: number) {
  return Math.round(Math.min(barBottom, floorY - 110 - 2.5 * fighterSize));
}
/** Where the boss's opaque box is centered: always on the right side of the stage. */
export function bossPlaceX(cellW: number, scale: number, stageWidth: number) {
  return Math.max(stageWidth / 2, stageWidth - Math.max(0.2 * stageWidth, (cellW * scale) / 2));
}
