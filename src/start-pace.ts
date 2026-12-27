// How the 3D arena on /start (src/start-scene.ts) keeps up on a slower machine. Pure: no DOM, no clock.

/** The canvas resolution at each quality step, as a share of the screen's. */
export const QUALITY = [1, 0.8, 0.65, 0.5] as const;
const SMOOTH = 22, // ms a frame may take before the picture gets smaller: about 45 frames a second
  HOPELESS = 200, // ms a frame at any size: a smaller picture won't save it
  TOO_SLOW = 100; // ms a frame at the smallest size

/** What to do after a run of frames: the quality step to draw at next, or "still" when pictures serve the visitor better. */
export function nextQuality(frames: readonly number[], quality: number): number | "still" {
  if (!frames.length) return quality;
  const middle = [...frames].sort((a, b) => a - b)[Math.floor(frames.length / 2)]!; // in range: the list isn't empty
  const last = QUALITY.length - 1;
  if (middle > HOPELESS || (quality >= last && middle > TOO_SLOW)) return "still";
  if (middle <= SMOOTH || quality >= last) return quality;
  return Math.min(last, quality + (middle > 2 * SMOOTH ? 2 : 1));
}
