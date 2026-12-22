// Builds the sprite off the page's main thread for src/sprite-maker.ts: finding the subject takes up to a second,
// which froze the fighter page.
import { spritify } from "./spritify.ts";
import type { Img } from "./spritify.ts";

// tap: the model's subject confidence for the viewer's tap (src/tap-worker.ts), used in place of the automatic
// cutout when removeBg is on
export type SpriteJob = { id: number; img: Img; removeBg: boolean; tap?: Float32Array };
export type SpriteDone = { id: number; sprite: Img | null };

// as: this file runs as a dedicated worker, whose postMessage takes no target origin (tsconfig.web.json has DOM types)
const scope = self as unknown as Worker;
scope.onmessage = ({ data }: MessageEvent<SpriteJob>) =>
  scope.postMessage({
    id: data.id,
    sprite: spritify(data.img, { removeBg: data.removeBg, ...(data.tap && { tap: data.tap }) }),
  } satisfies SpriteDone);
