// Pure sound data for the six chat boss entrances: layers of one oscillator or one filtered noise burst each.
// No DOM or WebAudio here; overlay-fx.ts playSound plays them in one generic loop.
export type BossSoundKind =
  | "boulder"
  | "burst"
  | "golemRoar"
  | "wings"
  | "frost"
  | "dragonLand"
  | "breath"
  | "crack"
  | "groan"
  | "smash"
  | "lantern"
  | "slash"
  | "split"
  | "bulge"
  | "erupt"
  | "hiss"
  | "clank"
  | "hammer"
  | "steam";

// the four WebAudio waves, written out so a test without DOM types can read this file
export type BossWave = "sine" | "square" | "sawtooth" | "triangle";
export type BossSoundLayer =
  | { kind: "osc"; wave: BossWave; from: number; to: number; ms: number; vol: number }
  | { kind: "noise"; filter: "lowpass" | "highpass" | "bandpass"; from: number; to: number; ms: number; vol: number };

export const BOSS_SOUNDS: Readonly<Record<BossSoundKind, readonly BossSoundLayer[]>> = {
  boulder: [
    { kind: "osc", wave: "square", from: 110, to: 40, ms: 180, vol: 0.06 },
    { kind: "noise", filter: "lowpass", from: 600, to: 90, ms: 160, vol: 0.08 },
  ],
  burst: [
    { kind: "osc", wave: "square", from: 95, to: 24, ms: 600, vol: 0.08 },
    { kind: "noise", filter: "lowpass", from: 1400, to: 70, ms: 550, vol: 0.12 },
  ],
  golemRoar: [
    { kind: "osc", wave: "sawtooth", from: 90, to: 45, ms: 800, vol: 0.08 },
    { kind: "noise", filter: "bandpass", from: 260, to: 140, ms: 800, vol: 0.07 },
  ],
  wings: [{ kind: "noise", filter: "bandpass", from: 180, to: 520, ms: 900, vol: 0.07 }],
  frost: [{ kind: "osc", wave: "triangle", from: 1800, to: 2600, ms: 90, vol: 0.03 }],
  dragonLand: [
    { kind: "osc", wave: "square", from: 130, to: 30, ms: 450, vol: 0.08 },
    { kind: "noise", filter: "highpass", from: 3000, to: 1500, ms: 300, vol: 0.05 },
  ],
  breath: [{ kind: "noise", filter: "bandpass", from: 900, to: 2400, ms: 650, vol: 0.1 }],
  crack: [
    { kind: "noise", filter: "bandpass", from: 1200, to: 300, ms: 90, vol: 0.08 },
    { kind: "osc", wave: "sawtooth", from: 70, to: 150, ms: 180, vol: 0.05 },
  ],
  groan: [{ kind: "osc", wave: "sawtooth", from: 85, to: 55, ms: 420, vol: 0.07 }],
  smash: [
    { kind: "osc", wave: "square", from: 120, to: 28, ms: 500, vol: 0.08 },
    { kind: "noise", filter: "bandpass", from: 2200, to: 300, ms: 450, vol: 0.12 },
  ],
  lantern: [{ kind: "osc", wave: "triangle", from: 660, to: 640, ms: 250, vol: 0.05 }],
  slash: [
    { kind: "noise", filter: "highpass", from: 2500, to: 6000, ms: 140, vol: 0.08 },
    { kind: "osc", wave: "triangle", from: 2400, to: 900, ms: 300, vol: 0.05 },
  ],
  split: [
    { kind: "osc", wave: "sawtooth", from: 300, to: 40, ms: 500, vol: 0.08 },
    { kind: "noise", filter: "bandpass", from: 5000, to: 400, ms: 300, vol: 0.1 },
  ],
  bulge: [{ kind: "noise", filter: "lowpass", from: 160, to: 260, ms: 1700, vol: 0.07 }],
  erupt: [
    { kind: "noise", filter: "lowpass", from: 300, to: 1800, ms: 700, vol: 0.12 },
    { kind: "osc", wave: "square", from: 80, to: 30, ms: 500, vol: 0.07 },
  ],
  hiss: [
    { kind: "noise", filter: "highpass", from: 3500, to: 2500, ms: 220, vol: 0.07 },
    { kind: "osc", wave: "sawtooth", from: 220, to: 110, ms: 180, vol: 0.05 },
  ],
  clank: [
    { kind: "osc", wave: "square", from: 190, to: 60, ms: 160, vol: 0.05 },
    { kind: "osc", wave: "triangle", from: 820, to: 780, ms: 350, vol: 0.04 },
  ],
  hammer: [
    { kind: "osc", wave: "square", from: 140, to: 22, ms: 700, vol: 0.08 },
    { kind: "osc", wave: "triangle", from: 520, to: 500, ms: 900, vol: 0.06 },
    { kind: "noise", filter: "lowpass", from: 2000, to: 60, ms: 500, vol: 0.12 },
  ],
  steam: [{ kind: "noise", filter: "highpass", from: 2000, to: 4500, ms: 700, vol: 0.05 }],
};
