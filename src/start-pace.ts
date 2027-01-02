// How the 3D arena on /start (src/start-scene.ts) keeps up on a slower machine. Pure: no DOM, no clock.

/** The canvas resolution at each quality step, as a share of the screen's. */
export const QUALITY = [1, 1, 0.8, 0.65, 0.5] as const;
/** From this step on, edges aren't smoothed and shadows move every other frame: it costs less to look at than a smaller picture. */
export const PLAIN = 1;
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

/** Without a graphics card the browser draws WebGL on the processor, at seconds a frame: the names such a drawer goes by. */
export const softwareGl = (renderer: string) => /swiftshader|llvmpipe|softpipe|software|basic render/i.test(renderer);

const FROZEN = 250, // ms: a frame this long is a stop, not a slow frame
  FROZEN_FOR = 2500, // ms of such frames in a row, at least two, that end the arena even while it opens
  RESTED = 6, // smooth runs in a row before a smaller picture may grow one step back
  GAIN = 0.85; // a smaller picture must cut the frame time to this share, or the processor is what's slow

/** Follows one arena: feed it every frame's time, and it says when to draw at another size or to stop. */
export function pacer() {
  let quality = 0,
    frames: number[] = [],
    frozen: number[] = [],
    before = 0, // the middle frame time that made the picture smaller, until the next run judges it
    from = 0, // the step to go back to if smaller didn't help
    base = 0, // that step for the first smaller picture: plain edges if they helped, else smooth ones
    pinned = false, // a smaller picture didn't help: the size stays
    smooth = 0,
    grown = false; // it grew back once; the next drop is for good
  const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
  /** open: the opening flight is over, so these frames count toward the size. */
  return function frame(gap: number, open: boolean): number | "still" {
    // one long stop is a laptop that woke up, so it counts for at most half of what ends the arena
    frozen = gap > FROZEN ? [...frozen, Math.min(gap, FROZEN_FOR / 2)] : [];
    if (frozen.length > 1 && sum(frozen) >= FROZEN_FOR) return "still";
    if (!open) return quality;
    frames.push(gap);
    // about 40 frames, or 2.5 s of slow ones, say whether this machine keeps up
    if (frames.length < 40 && (frames.length < 8 || sum(frames) < 2500)) return quality;
    const run = frames,
      middle = [...run].sort((a, b) => a - b)[Math.floor(run.length / 2)]!; // in range: at least 8 frames
    frames = [];
    if (before && quality === PLAIN) {
      base = middle <= Math.max(SMOOTH, before * GAIN) ? PLAIN : 0;
      before = 0;
    }
    if (before) {
      if (middle > SMOOTH && middle > before * GAIN) {
        pinned = true;
        quality = from;
      }
      before = 0;
      if (pinned) return middle > TOO_SLOW ? "still" : quality;
    }
    if (pinned) return middle > TOO_SLOW ? "still" : quality;
    const next = nextQuality(run, quality);
    if (next === "still") return next;
    if (next !== quality) {
      before = middle; // of this very scene: the next one may be lighter or heavier
      from = quality === PLAIN ? base : quality;
      smooth = 0;
    } else if (middle > SMOOTH) {
      smooth = 0; // slow at the smallest size
    } else if (quality > 0 && !grown && ++smooth >= RESTED) {
      grown = true;
      return --quality;
    }
    return (quality = next);
  };
}

// The part of a WebGL2 context this needs, spelled out so unit tests load the file without browser types.
type Fenced = {
  readonly SYNC_GPU_COMMANDS_COMPLETE: number;
  readonly SYNC_STATUS: number;
  readonly UNSIGNALED: number;
  fenceSync(condition: number, flags: number): object | null;
  flush(): void;
  getSyncParameter(sync: object, name: number): unknown;
  deleteSync(sync: object): void;
};
/** Waits, at most `limit` ms, until the graphics card has done its work so far. Sizing the canvas or reading pixels
 * before that freezes the page instead. */
export async function drained(gl: Fenced | Pick<Fenced, "flush">, limit = 3000) {
  if (!("fenceSync" in gl)) return;
  const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0),
    until = performance.now() + limit;
  if (!fence) return; // the context is lost
  gl.flush();
  while (performance.now() < until && gl.getSyncParameter(fence, gl.SYNC_STATUS) === gl.UNSIGNALED)
    await new Promise((go) => setTimeout(go, 16));
  gl.deleteSync(fence);
}
