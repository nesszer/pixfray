// Plays a walk sheet (4 frames in a row) on a small canvas for the mod page's review list.
import { WALK_FRAME_MS, WALK_FRAMES } from "./walk.ts";

export function playWalk(
  canvas: HTMLCanvasElement,
  image: CanvasImageSource,
  frameW: number,
  frameH: number,
): () => void {
  canvas.width = frameW;
  canvas.height = frameH;
  const ctx = canvas.getContext("2d");
  if (!ctx) return () => {};
  ctx.imageSmoothingEnabled = false;
  const draw = (frame: number) => {
    ctx.clearRect(0, 0, frameW, frameH);
    ctx.drawImage(image, frame * frameW, 0, frameW, frameH, 0, 0, frameW, frameH);
  };
  draw(0);
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return () => {};
  let frame = 0;
  const timer = setInterval(() => {
    if (!canvas.isConnected) {
      clearInterval(timer);
      return;
    }
    frame = (frame + 1) % WALK_FRAMES;
    draw(frame);
  }, WALK_FRAME_MS);
  return () => clearInterval(timer);
}
