// The chat boss's sound styles: config bossSounds, picked on the Rules tab, or the overlay link's bosssounds= option. Pure
// data: each style is the classic sounds (overlay-boss-sounds.ts) reshaped, so a new boss sound has every style at once.
// The mod page reads the list too. No DOM or WebAudio here.
import { BOSS_SOUNDS } from "./overlay-boss-sounds.ts";
import { isBossSoundStyle } from "../../types/boss-sounds.ts";
import type { BossSoundStyle } from "../../types/boss-sounds.ts";
import type { BossSoundLayer, BossWave } from "./overlay-boss-sounds.ts";

/** Each style with its name on the Rules tab. */
export const BOSS_SOUND_STYLES: readonly (readonly [BossSoundStyle, string])[] = [
  ["classic", "Classic"],
  ["deep", "Deep: low and heavy"],
  ["arcade", "Arcade: short and bright"],
  ["soft", "Soft: quiet and rounded"],
  ["off", "Off: the boss makes no sounds"],
];

/** The link's style, else the channel's, else classic. */
export const bossSoundStyle = (link: unknown, setting: unknown): BossSoundStyle =>
  isBossSoundStyle(link) ? link : isBossSoundStyle(setting) ? setting : "classic";

// overlay-fx.ts plays these three its own way in the classic style; every other style starts from these layers.
const SHARED: Readonly<Record<string, readonly BossSoundLayer[]>> = {
  rumble: [{ kind: "noise", filter: "lowpass", from: 120, to: 320, ms: 1400, vol: 0.09 }],
  slam: [
    { kind: "osc", wave: "square", from: 120, to: 28, ms: 450, vol: 0.08 },
    { kind: "noise", filter: "lowpass", from: 900, to: 80, ms: 350, vol: 0.12 },
  ],
  roar: [
    { kind: "osc", wave: "sawtooth", from: 150, to: 60, ms: 650, vol: 0.08 },
    { kind: "noise", filter: "bandpass", from: 500, to: 250, ms: 650, vol: 0.07 },
  ],
};
type Shape = { pitch: number; length: number; vol: number; noise: number; wave: BossWave };
const SHAPES: Readonly<Record<Exclude<BossSoundStyle, "classic" | "off">, Shape>> = {
  deep: { pitch: 0.6, length: 1.5, vol: 1.3, noise: 1, wave: "sawtooth" },
  arcade: { pitch: 2.2, length: 0.55, vol: 0.7, noise: 0.25, wave: "square" },
  soft: { pitch: 0.9, length: 1.1, vol: 0.6, noise: 0.45, wave: "sine" },
};

/** The layers a boss sound plays in a style; [] is silence, and null means overlay-fx.ts plays it its own way (every
 * sound that isn't the boss's, and the three shared ones in the classic style). */
export function bossLayers(kind: string, style: BossSoundStyle): readonly BossSoundLayer[] | null {
  const own = Object.hasOwn(BOSS_SOUNDS, kind) ? BOSS_SOUNDS[kind as keyof typeof BOSS_SOUNDS] : null; // as: just checked
  const layers = own ?? (Object.hasOwn(SHARED, kind) ? SHARED[kind] : null);
  if (!layers) return null;
  if (style === "off") return [];
  if (style === "classic") return own;
  const s = SHAPES[style];
  return layers.map((l) => {
    const shared = { from: l.from * s.pitch, to: l.to * s.pitch, ms: l.ms * s.length };
    return l.kind === "osc"
      ? { ...l, ...shared, wave: s.wave, vol: l.vol * s.vol }
      : { ...l, ...shared, vol: l.vol * s.noise };
  });
}
