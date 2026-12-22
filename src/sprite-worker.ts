// Builds sprites and walk sheets off the page's main thread for src/sprite-maker.ts: finding the subject takes up to
// a second, which froze the fighter page.
import { spritify } from "./spritify.ts";
import type { Img } from "./spritify.ts";
import { buildWalk, grayCut } from "./walk.ts";
import type { RigPose } from "./rig.ts";

// tap: the model's subject confidence for the viewer's tap (src/tap-worker.ts), used in place of the automatic
// cutout when removeBg is on. A walk job always carries the tap (Amendment 1).
export type SpriteJob =
  | { kind: "sprite"; id: number; img: Img; removeBg: boolean; tap?: Float32Array; wantCut?: boolean }
  | { kind: "walk"; id: number; img: Img; tap: Float32Array; raw: RigPose[]; cut: RigPose[] };
export type SpriteDone = { kind: "sprite"; id: number; sprite: Img | null; cut?: Img };
export type WalkDone = { kind: "walk"; id: number; walk: { still: Img; sheet: Img } | null };
export type SpriteReply = SpriteDone | WalkDone;

// as: this file runs as a dedicated worker, whose postMessage takes no target origin (tsconfig.web.json has DOM types)
const scope = self as unknown as Worker;
scope.onmessage = ({ data }: MessageEvent<SpriteJob>) => {
  if (data.kind === "walk") {
    const walk = buildWalk(data.img, data.tap, data.raw, data.cut);
    scope.postMessage({
      kind: "walk",
      id: data.id,
      walk: "sheet" in walk ? { still: walk.still, sheet: walk.sheet } : null,
    } satisfies WalkDone);
    return;
  }
  const cut = data.wantCut && data.tap ? grayCut(data.img, data.tap) : undefined;
  scope.postMessage({
    kind: "sprite",
    id: data.id,
    sprite: spritify(data.img, { removeBg: data.removeBg, ...(data.tap && { tap: data.tap }) }),
    ...(cut && { cut }),
  } satisfies SpriteDone);
};
