// Procedural motion for single-frame sprites (viewer sprites): walk bob and squash, an idle breath, a strike lean with a
// white flash, a hit tilt and heavy-strike afterimages. A pure function of the frame's clock and the fighter's anim,
// with no DOM at load, so Node tests import it and every frame time gives the same pose. Drawn by overlay-draw.ts.

/** How a single-frame body is drawn this frame, relative to its feet. */
export type Pose = {
  /** Feet offset in whole pixels (screen space, before the mirror). */
  dx: number;
  dy: number;
  /** Box scale: overlay-draw.ts folds it into whole-pixel widths and heights, never a fractional canvas scale. */
  scaleX: number;
  scaleY: number;
  /** Rotation around the feet in radians, whole degrees; positive leans right. */
  tilt: number;
  /** Which FLASH_FILTER tints the body, "" for none. */
  flash: "" | "strike" | "hit";
  /** Afterimages behind the body; the caller draws them only with fx on. */
  ghosts: number;
};

export type PoseInput = {
  /** The hit-stop clock (animClock), so breath and walk freeze with the strike. */
  t: number;
  phase: number;
  moving: boolean;
  anim: { kind: string; heavy?: boolean | undefined } | null;
  /** 0..1 through the anim. */
  progress: number;
  /** +1 facing right, -1 facing left (sources face right). */
  direction: number;
  /** Fighter size in pixels. */
  s: number;
  ko: boolean;
  /** A ready walk sheet replaces the bob and squash with its own frames. */
  walkFrames?: boolean;
};

const WALK_FRAME_MS = 120; // each walk sheet frame lasts this long
/** Which of the 4 walk sheet frames shows at clock t. */
export function walkIndex(t: number) {
  return Math.floor(t / WALK_FRAME_MS) % 4;
}
/** A walk sheet shows only while ready, moving, standing, not striking and on stage. */
export function showWalk({
  ready,
  moving,
  ko,
  striking,
  y,
}: {
  ready: boolean;
  moving: boolean;
  ko: boolean;
  striking: boolean;
  y: number;
}) {
  return ready && moving && !ko && !striking && y >= 0;
}
/** A walk sheet is exactly four frames wide and one frame high. */
export function walkSheetFits(naturalWidth: number, naturalHeight: number, frame: { w: number; h: number }) {
  return naturalWidth === 4 * frame.w && naturalHeight === frame.h;
}
const WALK_BOB_MS = 140; // the walk bob's sine divisor: one hop per step
const WALK_BOB = 0.06; // walk bob height as a share of the size
const WALK_SQUASH_MS = 70; // the walk squash's sine divisor: twice the bob rate
const WALK_SQUASH = 0.04; // walk squash depth
const BREATH_MS = 1800; // one breath while standing
const BREATH = 0.015; // breath depth: under 2 px of height at a 128 px fighter
const BREATH_WIDE = 0.5; // the body narrows by this share of the breath as it stretches
const STRIKE_TILT: [number, number] = [9, 14]; // strike lean toward the target in degrees [normal, heavy]
const STRIKE_STRETCH = 0.06; // forward stretch at the peak of a strike (scaleX up to 1.06)
const STRIKE_FLASH = 0.3; // the white flash lasts the first 30% of a strike
const HIT_TILT: [number, number] = [7, 12]; // hit rock-back away from facing in degrees [normal, heavy]
const HIT_FLASH = 0.6; // the hit flash lasts the first 60% of a hit, as for every sprite
const HEAVY_GHOSTS = 2; // afterimages behind a heavy strike
const GHOST_PART = 0.5; // afterimages show in the first half of the strike
const DEG = Math.PI / 180;
const GHOST_ALPHA = [0.35, 0.18]; // afterimage opacity, nearest first
const GHOST_FAINT = 0.18; // any afterimage past the list
const GHOST_STEP = 0.35; // each afterimage sits this share of the lunge further back

/** One afterimage: its feet offset from the body's feet, in screen pixels, and its opacity. */
export type Ghost = { dx: number; alpha: number };

/**
 * Where a heavy strike's afterimages stand, farthest first (the draw order). The offset is horizontal in screen space,
 * so overlay-draw.ts draws them before the lean: they stay on the floor line and upright whatever the body's tilt.
 * Behind is away from the facing side.
 */
export function ghostTrail(ghosts: number, lunge: number, direction: number): Ghost[] {
  const out: Ghost[] = [];
  for (let i = ghosts; i >= 1; i--)
    out.push({
      dx: snapPx(-direction * Math.abs(lunge) * GHOST_STEP * i),
      alpha: GHOST_ALPHA[i - 1] ?? GHOST_FAINT,
    });
  return out;
}

/**
 * The body tints: fixed strings, because recoloredFrame (cosmetics.ts) caches one canvas per filter string and frame.
 * Never build one from per-frame values. "strike" is a white silhouette that keeps the sprite's transparency.
 */
export const FLASH_FILTER: Readonly<Record<"strike" | "hit", string>> = Object.freeze({
  strike: "brightness(0) invert(1)",
  hit: "brightness(2.2) saturate(0.4)",
});

/** Whole degrees in radians, so a rotated pixel sprite keeps a stable stair pattern from frame to frame. */
const wholeDegrees = (deg: number) => Math.round(deg) * DEG;
/** Rounds to a whole pixel without a negative zero (deepEqual tells them apart). */
export const snapPx = (n: number) => Math.round(n) + 0;

const NEUTRAL: Pose = Object.freeze({
  dx: 0,
  dy: 0,
  scaleX: 1,
  scaleY: 1,
  tilt: 0,
  flash: "",
  ghosts: 0,
});

export function singlePose({ t, phase, moving, anim, progress, direction, s, ko, walkFrames }: PoseInput): Pose {
  if (ko) return { ...NEUTRAL };
  const arc = Math.sin(Math.max(0, Math.min(1, progress)) * Math.PI);
  const live = progress > 0 && progress < 1;
  // A scheduled anim that hasn't started yet (a hit queued behind the swing, progress <= 0) keeps the walk or breath.
  const started = anim && progress > 0 ? anim : null;
  if (started?.kind === "attack") {
    const stretch = 1 + STRIKE_STRETCH * arc;
    return {
      dx: 0,
      dy: 0,
      scaleX: stretch,
      scaleY: 1 / stretch,
      tilt: wholeDegrees(direction * arc * STRIKE_TILT[started.heavy ? 1 : 0]),
      flash: live && progress < STRIKE_FLASH ? "strike" : "",
      ghosts: started.heavy && live && progress < GHOST_PART ? HEAVY_GHOSTS : 0,
    };
  }
  if (started?.kind === "hit") {
    return {
      ...NEUTRAL,
      tilt: wholeDegrees(-direction * arc * HIT_TILT[started.heavy ? 1 : 0]),
      flash: live && progress < HIT_FLASH ? "hit" : "",
    };
  }
  if (moving && walkFrames) return { ...NEUTRAL };
  if (moving) {
    const squash = 1 + Math.sin((t + phase) / WALK_SQUASH_MS) * WALK_SQUASH;
    return {
      ...NEUTRAL,
      dy: snapPx(-Math.abs(Math.sin((t + phase) / WALK_BOB_MS)) * s * WALK_BOB),
      scaleX: 1 / squash,
      scaleY: squash,
    };
  }
  const breath = Math.sin(((t + phase) / BREATH_MS) * 2 * Math.PI);
  return {
    ...NEUTRAL,
    scaleX: 1 - BREATH * BREATH_WIDE * breath,
    scaleY: 1 + BREATH * breath,
  };
}
