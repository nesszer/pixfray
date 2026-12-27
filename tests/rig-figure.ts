// The synthetic front-facing figure and its pose, shared by the walk and rig tests (tests/walk.test.ts, tests/rig.test.ts).
import type { RigJoint, RigPose } from "../src/rig.ts";

export type SetCell = (x: number, y: number, c: number) => void;
export type JointSpec = [x: number, y: number, z?: number];

export const JOINT = {
  nose: 0,
  lSh: 11,
  rSh: 12,
  lEl: 13,
  rEl: 14,
  lWr: 15,
  rWr: 16,
  lHip: 23,
  rHip: 24,
  lKn: 25,
  rKn: 26,
  lAn: 27,
  rAn: 28,
} as const;

// Palette: head skin, torso blue, arms green, legs red, shoes white. Centers are only for the outline shade.
export const RGB: [number, number, number][] = [
  [220, 170, 120],
  [60, 90, 200],
  [40, 170, 90],
  [200, 50, 50],
  [240, 240, 240],
];

export function makePose(joints: Record<string, JointSpec>): RigPose {
  const pose: RigJoint[] = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0, visibility: 0 }));
  for (const [name, spec] of Object.entries(joints)) {
    const index = JOINT[name as keyof typeof JOINT]; // the tests name joints only from JOINT
    pose[index] = { x: spec[0], y: spec[1], z: spec[2] ?? 0, visibility: 1 };
  }
  return pose;
}

export function line(set: SetCell, x0: number, y0: number, x1: number, y1: number, c: number, thick = 1) {
  const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
  for (let i = 0; i <= steps; i++) {
    const x = Math.round(x0 + ((x1 - x0) * i) / steps),
      y = Math.round(y0 + ((y1 - y0) * i) / steps);
    for (let dy = 0; dy < thick; dy++) for (let dx = 0; dx < thick; dx++) set(x + dx, y + dy, c);
  }
}

export function rect(set: SetCell, x0: number, y0: number, x1: number, y1: number, c: number) {
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) set(x, y, c);
}

// A front-facing figure (wide shoulders): 28 x 42.
export const FRONT = {
  w: 28,
  h: 42,
  draw: (set: SetCell) => {
    rect(set, 12, 2, 16, 6, 0); // head
    rect(set, 11, 7, 17, 22, 1); // torso
    line(set, 10, 8, 7, 15, 2, 2);
    line(set, 7, 15, 5, 22, 2, 2);
    line(set, 18, 8, 21, 15, 2, 2);
    line(set, 21, 15, 23, 22, 2, 2);
    line(set, 12, 23, 12, 31, 3, 2);
    line(set, 12, 31, 12, 39, 3, 2);
    line(set, 16, 23, 16, 31, 3, 2);
    line(set, 16, 31, 16, 39, 3, 2);
  },
  pose: (): RigPose =>
    makePose({
      nose: [14, 4],
      lSh: [10, 8],
      rSh: [18, 8],
      lEl: [7, 15],
      rEl: [21, 15],
      lWr: [5, 22],
      rWr: [23, 22],
      lHip: [12, 23],
      rHip: [16, 23],
      lKn: [12, 31],
      rKn: [16, 31],
      lAn: [12, 39],
      rAn: [16, 39],
    }),
};
