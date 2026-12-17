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
  /** The knockout push-in zoom. */
  push: boolean;
};

/**
 * True when the last frame drew nothing that moves: no fighters (they always walk or play an idle animation), no
 * effects, trails, announcements, queued duel events, loot or zoom. Anything unknown keeps the loop running.
 */
export const sceneIdle = (s: Scene) =>
  !s.demo &&
  s.fighters === 0 &&
  s.trail === 0 &&
  s.effects === 0 &&
  s.announcements === 0 &&
  s.queued === 0 &&
  !s.loot &&
  !s.push;

/** The overlay's shared width cache (overlay-draw.ts nameplates, bubbles and announcements, overlay-fx.ts banners). */
export const textWidth = createTextWidths();
