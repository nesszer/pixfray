// The pure walk builder: one 1x sprite art and a tap cutout become a doubled still and a 4-frame walk sheet (frames
// side by side, then doubled), or the reason the rig refused. No DOM, so tests run it directly.
import { enlarge, removeBackground, spritifyArt, type Img } from "./spritify.ts";
import { rig, type RigPose } from "./rig.ts";

export const WALK_FRAMES = 4,
  WALK_FRAME_MS = 120;

/** The picture cut by the viewer's tap, with everything see-through (alpha < 128) turned opaque grey 128,128,128. */
export function grayCut(img: Img, tap: Float32Array): Img {
  const cut = removeBackground(img, tap),
    data = new Uint8ClampedArray(cut.data);
  for (let p = 0; p < img.width * img.height; p++) {
    const i = p * 4;
    if ((data[i + 3] ?? 0) < 128) {
      data[i] = 128;
      data[i + 1] = 128;
      data[i + 2] = 128;
      data[i + 3] = 255;
    }
  }
  return { width: img.width, height: img.height, data };
}

/** A walk needs the viewer's tap cutout (Amendment 1). cutPoses win over rawPoses; when both refuse, raw's reason.
 * art: spritifyArt(img, { tap }) when the caller has it already. */
export function buildWalk(
  img: Img,
  tap: Float32Array,
  rawPoses: RigPose[],
  cutPoses: RigPose[],
  art = spritifyArt(img, { tap }),
): { still: Img; sheet: Img } | { reason: string } {
  if (!art) return { reason: "no_art" };
  const r1 = rig(art, cutPoses),
    r2 = rig(art, rawPoses);
  let result: { still: Img; frames: Img[] };
  if ("frames" in r1) result = r1;
  else if ("frames" in r2) result = r2;
  else return { reason: r2.reason };
  const still = enlarge(result.still, 2),
    frames = result.frames;
  // Each rig frame is (still1x.width + 2 * PAD) x still1x.height; place all four in a row, then double.
  const first = frames[0];
  if (!first) return { reason: "empty_frame" };
  const sheet1 = {
    width: WALK_FRAMES * first.width,
    height: first.height,
    data: new Uint8ClampedArray(WALK_FRAMES * first.width * first.height * 4),
  };
  for (let f = 0; f < WALK_FRAMES; f++) {
    const frame = frames[f];
    if (!frame) return { reason: `empty_frame_${f}` };
    for (let y = 0; y < frame.height; y++) {
      const src = y * frame.width * 4,
        dst = (y * sheet1.width + f * frame.width) * 4;
      sheet1.data.set(frame.data.subarray(src, src + frame.width * 4), dst);
    }
  }
  return { still, sheet: enlarge(sheet1, 2) };
}
