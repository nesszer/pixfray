// Builds the sprite off the page's main thread for src/sprite-maker.ts: finding the subject takes up to a second,
// which froze the fighter page.
import { spritify } from "./spritify.ts";
import type { Img } from "./spritify.ts";
import type { TapHint } from "./autosprite.ts";

// hint: the viewer tapped the subject (only used when removeBg is on)
export type SpriteJob = { id: number; img: Img; removeBg: boolean; hint?: TapHint };
export type SpriteDone = { id: number; sprite: Img | null };

// as: this file runs as a dedicated worker, whose postMessage takes no target origin (tsconfig.web.json has DOM types)
const scope = self as unknown as Worker;
scope.onmessage = ({ data }: MessageEvent<SpriteJob>) =>
  scope.postMessage({
    id: data.id,
    sprite: spritify(data.img, { removeBg: data.removeBg, ...(data.hint && { hint: data.hint }) }),
  } satisfies SpriteDone);
