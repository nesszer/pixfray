// Per-frame savings for the overlay's draw loop (overlay-draw.ts): text widths measured once per font and text, the
// canvas font set only when it changes, and when an empty stage may stop asking for frames. No DOM at load, so tests
// import it in Node.

type TextCanvas = { font: string; measureText(text: string): { width: number } };

/** Sets the canvas font only when it differs: assigning one makes the browser parse it again, even the same string. */
export function setFont(ctx: TextCanvas, font: string) {
  if (ctx.font !== font) ctx.font = font;
}

/**
 * A width lookup by (font, text). The first ask for a pair sets the font and measures; later asks only read the copy.
 * A full cache starts over, so viewers' chat lines can't grow it without bound.
 */
export function createTextWidths(limit = 2000) {
  const widths = new Map<string, number>();
  return (ctx: TextCanvas, font: string, text: string) => {
    const key = font + "\n" + text;
    let width = widths.get(key);
    if (width === undefined) {
      if (widths.size >= limit) widths.clear();
      setFont(ctx, font);
      width = ctx.measureText(text).width;
      widths.set(key, width);
    }
    return width;
  };
}

/** What is on stage after a frame: counts of everything that still moves or fades. */
export type Scene = {
  /** The demo draws its own scripted fighters and never stops. */
  demo: boolean;
  fighters: number;
  /** Walking-trail particles, which outlive the fighter who left them. */
  trail: number;
  /** Particles, glows, sparks and banners. */
  effects: number;
  announcements: number;
  /** Duels whose events are still queued to play. */
  queued: number;
  /** A loot chest, coin or prize still showing. */
  loot: boolean;
  /** The chat boss, its throws, numbers, coins or ending text still showing. */
  boss: boolean;
  /** The knockout push-in zoom. */
  push: boolean;
};

/**
 * True when the last frame drew nothing that moves: no fighters (they always walk or play an idle animation), no
 * effects, trails, announcements, queued duel events, loot or zoom. Anything unknown keeps the loop running.
 * A standing single-frame fighter breathes (overlay-motion.ts), which is one more reason any fighter keeps it drawing.
 */
export const sceneIdle = (s: Scene) =>
  !s.demo &&
  s.fighters === 0 &&
  s.trail === 0 &&
  s.effects === 0 &&
  s.announcements === 0 &&
  s.queued === 0 &&
  !s.loot &&
  !s.boss &&
  !s.push;

/** The overlay's shared width cache (overlay-draw.ts nameplates, bubbles and announcements, overlay-fx.ts banners). */
export const textWidth = createTextWidths();

/** What the draw loop needs from the page (overlay-draw.ts passes requestAnimationFrame and setTimeout; tests fakes). */
type LoopHooks<T> = {
  /** Draws one frame and ends it with the loop's next(). */
  draw: (now: number) => void;
  /** The stage after the last frame is empty and still (sceneIdle). */
  idle: () => boolean;
  /** The demo is scrolled out of view: wake() does nothing. */
  paused: () => boolean;
  frame: (draw: (now: number) => void) => unknown;
  later: (check: () => void, ms: number) => T;
  cancel: (timer: T | undefined) => void;
  /** Runs as the loop starts again (the frame clock resets, so the first dt isn't the whole idle time). */
  onWake: () => void;
  /** Runs on each check while stopped (the status line still updates). */
  onIdleCheck: () => void;
  /** How often a stopped loop looks for anything that should start it again. */
  checkMs: number;
};

/**
 * The overlay draw loop's start and stop. A frame that leaves the stage idle stops asking for frames and checks every
 * checkMs instead; wake() (called by whatever puts something on stage) or a check that finds the stage busy starts it
 * again with one frame. The loop starts out drawing.
 */
export function createDrawLoop<T>(h: LoopHooks<T>) {
  let drawing = true,
    timer: T | undefined;
  const check = () => {
    timer = undefined;
    if (drawing) return;
    if (!h.idle()) return wake();
    h.onIdleCheck();
    timer = h.later(check, h.checkMs);
  };
  const wake = () => {
    if (drawing || h.paused()) return;
    h.cancel(timer);
    timer = undefined;
    drawing = true;
    h.onWake();
    h.frame(h.draw);
  };
  return {
    wake,
    /** The end of a drawn frame: ask for the next one, or stop while the stage is idle. */
    next() {
      if (!h.idle()) return void h.frame(h.draw);
      drawing = false;
      timer = h.later(check, h.checkMs);
    },
    /** No more frames until wake() (the paused demo or a hidden overlay). */
    stop() {
      h.cancel(timer);
      timer = undefined;
      drawing = false;
    },
    get drawing() {
      return drawing;
    },
  };
}
