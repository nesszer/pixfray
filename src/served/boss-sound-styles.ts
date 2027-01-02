// The chat boss's sound styles: config bossSounds, picked on the Rules tab, or the overlay link's bosssounds= option. Pure
// data: each style is the classic sounds (overlay-boss-sounds.ts) reshaped, so a new boss sound has every style at once.
// The mod page reads the list too. No DOM or WebAudio here.
import { BOSS_SOUNDS } from "./overlay-boss-sounds.ts";
import type { BossSoundLayer, BossWave } from "./overlay-boss-sounds.ts";

/** A style's id. Written out again in types/boss-sounds.ts for the server, since a served module can't import it
 * (tests/boss-sound-styles.test.ts holds the two together). */
export type BossSoundStyle = "classic" | "deep" | "arcade" | "soft" | "off";
/** Each style with its name on the Rules tab. */
export const BOSS_SOUND_STYLES: readonly (readonly [BossSoundStyle, string])[] = [
  ["classic", "Classic"],
  ["deep", "Deep: low and heavy"],
  ["arcade", "Arcade: short and bright"],
  ["soft", "Soft: quiet and rounded"],
  ["off", "Off: the boss makes no sounds"],
];

const isBossSoundStyle = (v: unknown): v is BossSoundStyle => BOSS_SOUND_STYLES.some(([id]) => id === v);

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
// tone: the oscillators' pitch, loudness and wave; hiss: the noise filter's pitch and loudness; length: both
type Shape = {
  length: number;
  tone: { pitch: number; vol: number; wave?: BossWave };
  hiss: { pitch: number; vol: number };
};
const SHAPES: Readonly<Record<Exclude<BossSoundStyle, "classic" | "off">, Shape>> = {
  deep: { length: 1.7, tone: { pitch: 0.8, vol: 1.5 }, hiss: { pitch: 0.4, vol: 1.5 } },
  arcade: { length: 0.55, tone: { pitch: 2.8, vol: 0.8, wave: "square" }, hiss: { pitch: 1.6, vol: 0.2 } },
  soft: { length: 1.1, tone: { pitch: 1.1, vol: 0.6, wave: "triangle" }, hiss: { pitch: 0.7, vol: 0.35 } },
};

/** The layers a boss sound plays in a style; [] is silence, and null means overlay-fx.ts plays it its own way (every
 * sound that isn't the boss's, and the three shared ones in the classic style). */
export function bossLayers(kind: string, style: BossSoundStyle): readonly BossSoundLayer[] | null {
  const own = Object.hasOwn(BOSS_SOUNDS, kind) ? BOSS_SOUNDS[kind as keyof typeof BOSS_SOUNDS] : null; // as: just checked
  const layers = own ?? (Object.hasOwn(SHARED, kind) ? SHARED[kind] : null);
  if (!layers) return null;
  if (style === "off") return [];
  if (style === "classic") return own;
  const { length, tone, hiss } = SHAPES[style];
  return layers.map((l) => {
    const by = l.kind === "osc" ? tone : hiss;
    const shaped = { from: l.from * by.pitch, to: l.to * by.pitch, ms: l.ms * length, vol: l.vol * by.vol };
    return l.kind === "osc" ? { ...l, ...shaped, wave: tone.wave ?? l.wave } : { ...l, ...shaped };
  });
}
