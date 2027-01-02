// Cosmetics drawn on stream (overlay.ts) and in the website preview (src/ui.ts). Looks only, no stat changes.
// The lists, prices and ownership live in server/cosmetics.ts; the ids here must match (tests/cosmetics.test.ts).
// Accessory, trail and win-effect drawing live in their own modules and are re-exported here.
import { ACCESSORY_IDS } from "./cosmetics-accessories.ts";
import { TRAIL_IDS } from "./cosmetics-trails.ts";
import { WIN_EFFECT_IDS } from "./cosmetics-effects.ts";
export { drawAccessory } from "./cosmetics-accessories.ts";
export { createTrail, drawTrailSample, coin } from "./cosmetics-trails.ts";
export { WIN_EFFECT_MS, drawChest, drawWinEffect } from "./cosmetics-effects.ts";

// Preset lines only: nothing a viewer types reaches the stream.
export const TAUNTS: Record<string, string> = {
  gg: "GG!",
  next: "Who's next?",
  easy: "Too easy.",
  rematch: "Rematch? Any time.",
  bow: "Take a bow.",
  nap: "That was my warm-up.",
  luck: "Better luck next time!",
  chat: "Chat, did you see that?",
  box: "Found this in a box.",
  finders: "Finders keepers!",
  lootskill: "Loot beats skill.",
  wellplayed: "Well played!",
  another: "Another one!",
  bringit: "Bring it on!",
};
export const TITLES: Record<string, string> = {
  rookie: "Rookie",
  brawler: "Brawler",
  lucky: "Lucky Star",
  wall: "Iron Wall",
  cannon: "Glass Cannon",
  owl: "Night Owl",
  menace: "Chat Menace",
  champion: "Champion",
  legend: "Legend",
  goblin: "Loot Goblin",
  hunter: "Treasure Hunter",
  chaser: "Drop Chaser",
  grab: "Lucky Grab",
  slayer: "Boss Slayer",
  challenger: "Challenger",
  underdog: "Underdog",
  veteran: "Veteran",
};

// Recolors are canvas filters on the body only (hats and accessories keep their colors). Sepia first evens out
// the source colors, so every character ends up in the same tint. Pet colors use the same list.
const RECOLORS: Record<string, string> = {
  crimson: "sepia(1) saturate(4) hue-rotate(-45deg) brightness(.92)",
  ocean: "sepia(1) saturate(3.2) hue-rotate(165deg) brightness(.95)",
  forest: "sepia(1) saturate(3) hue-rotate(55deg) brightness(.88)",
  violet: "sepia(1) saturate(3) hue-rotate(225deg) brightness(.95)",
  gold: "sepia(1) saturate(5) brightness(1.12)",
  ghost: "grayscale(1) brightness(1.7) opacity(.72)",
  shadow: "grayscale(.6) brightness(.38)",
  negative: "invert(1) hue-rotate(180deg)",
  ice: "sepia(1) saturate(1.6) hue-rotate(160deg) brightness(1.3)",
  toxic: "sepia(1) saturate(8) hue-rotate(45deg) brightness(1.15)",
  rose: "sepia(1) saturate(2.6) hue-rotate(295deg) brightness(1.12)",
  sunset: "sepia(1) saturate(3.8) hue-rotate(-20deg) brightness(1.05)",
  midnight: "sepia(1) saturate(2.2) hue-rotate(205deg) brightness(.55)",
  aqua: "sepia(1) saturate(2.8) hue-rotate(140deg) brightness(1.05)",
  amber: "sepia(1) saturate(4.5) hue-rotate(15deg) brightness(1.08)",
  sepia: "sepia(1) saturate(1.3) brightness(.95)",
  rainbow: "sepia(1) saturate(4) brightness(1.05)", // the hue turns with the clock (recolorFilter)
};
// Rainbow steps through RAINBOW_STEPS hues, one every RAINBOW_STEP_MS, so recoloredFrame caches a few frames, not one per tick.
const RAINBOW_STEPS = 12,
  RAINBOW_STEP_MS = 140;
export const recolorFilter = (id: string, now = Date.now()) =>
  id === "rainbow"
    ? `${RECOLORS.rainbow} hue-rotate(${(Math.floor(now / RAINBOW_STEP_MS) % RAINBOW_STEPS) * (360 / RAINBOW_STEPS)}deg)`
    : RECOLORS[id] || "";

// The ids of each kind, in the server's order (server/cosmetics.ts; tests/cosmetics.test.ts).
export const COSMETIC_IDS = {
  recolor: Object.keys(RECOLORS),
  petcolor: Object.keys(RECOLORS).filter((id) => id !== "rainbow"), // Rainbow is for fighters only
  accessory: ACCESSORY_IDS,
  trail: TRAIL_IDS,
  effect: WIN_EFFECT_IDS,
  taunt: Object.keys(TAUNTS),
  title: Object.keys(TITLES),
};
