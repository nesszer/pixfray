// A Chrome for page tests that asks less of a machine without a GPU. There (a Linux box) every WebGL picture is
// drawn on the CPU: the 3D pages of tests/ui.ts kept 8 cores busy at 1 to 4 frames a second. launchLight() keeps the
// pages' code, timing and layout as they are and draws less. With a real GPU it is launchChrome(), unchanged.
// Not for a test that measures speed, or one that needs the 2D canvas on the GPU (tests/overlay-gpu-restart.ts).
import type { Browser, BrowserContextOptions } from "@playwright/test";
import { launchChrome, SOFTWARE_GL } from "./chrome.ts";

// 2D canvases and page tiles paint on the CPU directly instead of through the software WebGL driver.
const CPU_PAINT = ["--disable-accelerated-2d-canvas", "--disable-gpu-rasterization"];

// fps: how often animation frames run. The overlay steps at most 50 ms a frame, so 20 keeps its clock in real time.
// everyMs: a page that draws WebGL in a loop gets one frame drawn this often. loopMs: draws closer together than this are
// a loop; one frame can take 2 s on a busy box.
export const PACE = { fps: 20, everyMs: 5000, loopMs: 3000 };

// What the page script touches, typed here because this file is checked without the DOM types.
type Frame = (now: number) => void;
type Canvas = { width: number; height: number; isConnected?: boolean };
type Gl = { canvas: Canvas };
type PageGlobals = {
  requestAnimationFrame: (frame: Frame) => number;
  cancelAnimationFrame: (id: number) => void;
  reportError: (error: unknown) => void;
  HTMLCanvasElement?: { prototype: Canvas };
  WebGL2RenderingContext?: { prototype: Record<string, (this: Gl, ...args: unknown[]) => unknown> };
};

// Runs in the page before its own scripts, so it uses nothing from this file but its argument.
export function lighten({ fps, everyMs, loopMs }: typeof PACE) {
  const page = globalThis as unknown as PageGlobals; // as: the page's globals, as typed above
  const nextFrame = page.requestAnimationFrame.bind(page);
  const gap = 1000 / fps;
  let waiting = new Map<number, Frame>(),
    due = new Map<number, Frame>(),
    ids = 0,
    ranAt = -Infinity,
    stamp = -Infinity, // the frame time the last callbacks were given
    armed = false,
    skipped = false, // the running callback had a draw skipped
    lastFrame = false; // the running callback is run again to draw the frame its loop ended on
  const run = (now: number) => {
    // A frame's time can lag the clock, so two frames may look closer than they ran. src/fighter3d.ts goes to its slow
    // mode when frames average over 45 ms: frames always 47 ms apart or more get it there at once, not at a random moment.
    if (now - stamp < gap - 3) return void nextFrame(run);
    armed = false;
    stamp = now;
    ranAt = performance.now();
    due = waiting;
    waiting = new Map();
    for (const [id, frame] of due) {
      due.delete(id);
      const asked = ids;
      skipped = false;
      try {
        frame(now);
        // it asked for no next frame, so its loop ended on a skipped one: draw that one, or the old picture stays
        if (skipped && ids === asked) {
          lastFrame = true;
          frame(now);
        }
      } catch (error) {
        page.reportError(error); // like the browser: one failing callback doesn't stop the others
      } finally {
        lastFrame = false;
      }
    }
  };
  page.requestAnimationFrame = (frame) => {
    waiting.set(++ids, frame);
    if (!armed) {
      armed = true;
      const wait = ranAt + gap - performance.now() - 8; // 8: half a 60 Hz frame, so the next one isn't missed
      if (wait > 1) setTimeout(() => nextFrame(run), wait);
      else nextFrame(run);
    }
    return ids;
  };
  page.cancelAnimationFrame = (id) => {
    waiting.delete(id);
    due.delete(id);
  };

  // Setting a canvas's width or height clears it, even to the size it had, so its next draw is never skipped.
  const cleared = new WeakSet<Canvas>();
  const canvases = page.HTMLCanvasElement?.prototype;
  for (const side of ["width", "height"] as const) {
    const own = canvases && Object.getOwnPropertyDescriptor(canvases, side);
    const set = own?.set;
    if (!set) continue;
    Object.defineProperty(canvases, side, {
      ...own,
      set(this: Canvas, value: number) {
        cleared.add(this);
        Reflect.apply(set, this, [value]);
      },
    });
  }

  // A skipped frame issues no draw call, so the canvas keeps its last picture. A first draw, a draw after a pause, a
  // resized canvas, the frame a loop ends on and a canvas outside the page (its pixels are read back) are always drawn.
  type Pace = { drawnAt: number; lastAt: number; width: number; height: number; deciding: boolean; skip: boolean };
  const paces = new WeakMap<Gl, Pace>();
  const skips = (gl: Gl) => {
    const { canvas } = gl;
    if (!canvas.isConnected) return false;
    let pace = paces.get(gl);
    if (!pace) {
      pace = { drawnAt: -Infinity, lastAt: -Infinity, width: 0, height: 0, deciding: false, skip: false };
      paces.set(gl, pace);
    }
    const must = lastFrame || cleared.delete(canvas);
    if (pace.deciding && !must) return pace.skip;
    // one answer for the whole frame: a page draws a frame in one go, before any microtask
    const made = pace;
    made.deciding = true;
    queueMicrotask(() => (made.deciding = false));
    const now = performance.now();
    const sameSize = made.width === canvas.width && made.height === canvas.height;
    made.skip = !must && sameSize && now - made.lastAt < loopMs && now - made.drawnAt < everyMs;
    made.lastAt = now;
    if (!made.skip) {
      made.drawnAt = now;
      made.width = canvas.width;
      made.height = canvas.height;
    }
    return made.skip;
  };
  const calls = page.WebGL2RenderingContext?.prototype;
  if (!calls) return;
  for (const name of [
    "clear",
    "drawArrays",
    "drawElements",
    "drawArraysInstanced",
    "drawElementsInstanced",
    "blitFramebuffer",
  ]) {
    const draw = calls[name];
    if (!draw) continue;
    calls[name] = function (...args) {
      if (skips(this)) skipped = true;
      else Reflect.apply(draw, this, args);
    };
  }
}

export async function launchLight(extra: string[] = []): Promise<Browser> {
  if (!SOFTWARE_GL) return launchChrome(extra);
  const browser = await launchChrome([...CPU_PAINT, ...extra]);
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (options?: BrowserContextOptions) => {
    const context = await newContext(options);
    await context.addInitScript(lighten, PACE);
    return context;
  };
  return browser;
}
